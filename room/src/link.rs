//! Session encryption and version negotiation for loopback and relayed sockets.
use crate::{
    Faults,
    version::{Build, Mismatch, Network, ROOM},
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use crossbeam_channel::{Receiver, Sender, bounded};
use rand::{RngCore, rngs::OsRng};
use selecta_engine::{Change, Event, Id};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    io::ErrorKind,
    net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tungstenite::{Error, Message, WebSocket, protocol::WebSocketConfig};

#[derive(Debug, Serialize, Deserialize)]
pub enum Wire {
    State {
        now: Event,
        pending: Vec<Event>,
        ticket: u64,
    },
    Request {
        ticket: u64,
        change: Change,
        at: Option<u64>,
    },
    Commit(Event),
    Ready {
        side: usize,
        id: Id,
        rev: u64,
        len: usize,
    },
    Error(String),
    Clock(u64),
    Echo(u64, u64, u64),
    Heartbeat,
}
pub enum Incoming {
    Connected(bool),
    Lost,
    Packet(Box<Wire>),
    Fault(String),
}
pub struct Pipe {
    pub inbox: Receiver<Incoming>,
    pub out: Sender<Wire>,
    pub invite: String,
    pub cut: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
}
impl Drop for Pipe {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release)
    }
}

pub(crate) fn private(ip: Ipv4Addr) -> bool {
    ip.is_private() || ip.is_loopback() || ip.is_link_local()
}
pub(crate) fn random<const N: usize>() -> [u8; N] {
    let mut x = [0; N];
    OsRng.fill_bytes(&mut x);
    x
}
const TIMEOUT: Duration = Duration::from_secs(3);
pub(crate) const PACKET_LIMIT: usize = 2 * 1024 * 1024;
pub(crate) fn config() -> WebSocketConfig {
    WebSocketConfig::default()
        .max_message_size(Some(PACKET_LIMIT))
        .max_frame_size(Some(PACKET_LIMIT))
}
pub(crate) struct Cipher {
    pub(crate) handshake_ms: u64,
    cipher: XChaCha20Poly1305,
    challenge: [u8; 32],
    host: bool,
    sent: u64,
    received: u64,
}
impl Cipher {
    /// A guest lane driven one packet at a time by a caller that owns the
    /// socket, such as a web page. `authenticate` remains the reference.
    pub(crate) fn guest(key: [u8; 32], challenge: [u8; 32]) -> Self {
        Self {
            handshake_ms: 0,
            cipher: XChaCha20Poly1305::new(&key.into()),
            challenge,
            host: false,
            sent: 0,
            received: 0,
        }
    }
    #[cfg(test)]
    pub(crate) fn host(key: [u8; 32], challenge: [u8; 32]) -> Self {
        Self {
            host: true,
            ..Self::guest(key, challenge)
        }
    }
    /// Go on with another key.
    pub(crate) fn rekey(&mut self, key: [u8; 32]) {
        self.cipher = XChaCha20Poly1305::new(&key.into());
    }
    fn aad(&self, host: bool, seq: u64) -> [u8; 41] {
        let mut ad = [0; 41];
        ad[..32].copy_from_slice(&self.challenge);
        ad[32] = host as u8;
        ad[33..].copy_from_slice(&seq.to_le_bytes());
        ad
    }
    pub(crate) fn seal(&mut self, plain: &[u8]) -> Result<Message> {
        // The 24-byte nonce and 16-byte authentication tag travel in the frame.
        ensure!(plain.len() <= PACKET_LIMIT - 40, "Room packet is too large");
        let nonce = random::<24>();
        let mut buf = nonce.to_vec();
        let ad = self.aad(self.host, self.sent);
        let encrypted = self
            .cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: plain,
                    aad: &ad,
                },
            )
            .map_err(|_| anyhow!("Encryption failed"))?;
        self.sent += 1;
        buf.extend(encrypted);
        Ok(Message::Binary(buf.into()))
    }
    pub(crate) fn open(&mut self, msg: Message) -> Result<Vec<u8>> {
        let Message::Binary(buf) = msg else {
            bail!("Expected private binary packet")
        };
        ensure!(buf.len() >= 40, "Truncated packet");
        let ad = self.aad(!self.host, self.received);
        let plain = self
            .cipher
            .decrypt(
                XNonce::from_slice(&buf[..24]),
                Payload {
                    msg: &buf[24..],
                    aad: &ad,
                },
            )
            .map_err(|_| anyhow!("Invite or packet rejected"))?;
        self.received += 1;
        Ok(plain)
    }
}
pub(crate) fn connect(
    s: TcpStream,
    host: bool,
    addr: SocketAddrV4,
    key: [u8; 32],
) -> Result<(WebSocket<TcpStream>, Cipher, Build)> {
    connect_version(s, host, addr, &[key], &Build::default()).map(|(ws, c, b, _)| (ws, c, b))
}
pub(crate) fn connect_version(
    s: TcpStream,
    host: bool,
    addr: SocketAddrV4,
    keys: &[[u8; 32]],
    build: &Build,
) -> Result<(WebSocket<TcpStream>, Cipher, Build, usize)> {
    // Accepted sockets may inherit nonblocking mode from the listener on Windows.
    s.set_nonblocking(false)?;
    s.set_read_timeout(Some(TIMEOUT))?;
    s.set_write_timeout(Some(TIMEOUT))?;
    s.set_nodelay(true)?;

    let ws = if host {
        tungstenite::accept_with_config(s, Some(config()))
            .map_err(|_| anyhow!("WebSocket handshake failed"))?
    } else {
        tungstenite::client::client_with_config(format!("ws://{}/selecta", addr), s, Some(config()))
            .map_err(|_| anyhow!("Host unavailable"))?
            .0
    };
    authenticate_any(ws, host, keys, build)
}

/// The encrypted session, including the version check, is identical over
/// a loopback WebSocket and the two outward TLS connections through a relay.
pub(crate) fn authenticate<S: std::io::Read + std::io::Write>(
    ws: WebSocket<S>,
    host: bool,
    key: [u8; 32],
    build: &Build,
) -> Result<(WebSocket<S>, Cipher, Build)> {
    authenticate_any(ws, host, &[key], build).map(|(ws, c, b, _)| (ws, c, b))
}
/// A host can accept several keys, such as a DJ key and a listener key.
/// It reports which one the guest proved.
pub(crate) fn authenticate_any<S: std::io::Read + std::io::Write>(
    mut ws: WebSocket<S>,
    host: bool,
    keys: &[[u8; 32]],
    build: &Build,
) -> Result<(WebSocket<S>, Cipher, Build, usize)> {
    let (mut auth, used) = prove(&mut ws, host, keys)?;
    let other = agree(&mut ws, &mut auth, build)?;
    Ok((ws, auth, other, used))
}
/// Prove both ends hold a key. Each protocol then checks its own version.
pub(crate) fn prove<S: std::io::Read + std::io::Write>(
    ws: &mut WebSocket<S>,
    host: bool,
    keys: &[[u8; 32]],
) -> Result<(Cipher, usize)> {
    let challenge = random();
    let cipher = |key: [u8; 32]| Cipher {
        handshake_ms: 0,
        cipher: XChaCha20Poly1305::new(&key.into()),
        challenge,
        host,
        sent: 0,
        received: 0,
    };
    let mut auth = cipher(keys[0]);
    let mut used = 0;
    if host {
        ws.send(Message::Binary(challenge.to_vec().into()))?;
        let msg = ws.read()?;
        let mut peer = auth.open(msg.clone());
        for (i, key) in keys.iter().enumerate().skip(1) {
            if peer.is_ok() {
                break;
            }
            auth = cipher(*key);
            peer = auth.open(msg.clone());
            used = i;
        }
        let peer = peer?;
        ensure!(peer.len() == 32, "Invalid invitation");
        ws.send(auth.seal(&peer)?)?;
    } else {
        let bytes = ws.read()?.into_data();
        ensure!(bytes.len() == 32, "Invalid challenge");
        auth.challenge.copy_from_slice(&bytes);
        let nonce = random::<32>();
        let before = Instant::now();
        ws.send(auth.seal(&nonce)?)?;
        ensure!(
            auth.open(ws.read()?)? == nonce,
            "Host authentication failed"
        );
        auth.handshake_ms = before.elapsed().as_millis() as u64;
    }
    Ok((auth, used))
}
fn agree<S: std::io::Read + std::io::Write>(
    ws: &mut WebSocket<S>,
    auth: &mut Cipher,
    build: &Build,
) -> Result<Build> {
    // Every lane, including reconnects and standby clocks, exchanges the
    // version after proving the invitation and before opening a mixer.
    ws.send(auth.seal(&serde_json::to_vec(build)?)?)?;
    let response = auth.open(ws.read()?)?;
    let other: Build = serde_json::from_slice(&response).map_err(|_| Mismatch::Invalid)?;
    build.check(&other, auth.host)?;
    Ok(other)
}
struct Worker {
    host: Option<TcpListener>,
    addr: SocketAddrV4,
    key: [u8; 32],
    rx: Receiver<Wire>,
    tx: Sender<Incoming>,
    cut: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    faults: Faults,
}
impl Pipe {
    pub fn host(ip: Ipv4Addr, port: u16, faults: Faults) -> Result<Self> {
        ensure!(
            private(ip),
            "Choose a private IPv4 address on this computer"
        );
        let listener = TcpListener::bind((ip, port))?;
        listener.set_nonblocking(true)?;
        let addr = SocketAddrV4::new(ip, listener.local_addr()?.port());
        Self::start(Some(listener), addr, random(), faults)
    }
    pub fn join(token: &str, faults: Faults) -> Result<Self> {
        let (s, key) = token
            .trim()
            .strip_prefix("selecta1/")
            .context("Paste the full private invitation")?
            .split_once('/')
            .context("Incomplete invitation")?;
        let addr: SocketAddrV4 = s.parse()?;
        ensure!(
            private(*addr.ip()) && addr.port() != 0,
            "Private IPv4 invitations only"
        );
        let (key, _) = Network::invitation(key)?;
        let mut secret = [0; 32];
        hex::decode_to_slice(key, &mut secret)?;
        Self::start(None, addr, secret, faults)
    }
    fn start(
        host: Option<TcpListener>,
        addr: SocketAddrV4,
        key: [u8; 32],
        faults: Faults,
    ) -> Result<Self> {
        let (tx, inbox) = bounded(2048);
        let (out, rx) = bounded(2048);
        let stop = Arc::new(AtomicBool::new(false));
        let cut = Arc::new(AtomicBool::new(false));
        let invite = if host.is_some() {
            format!("selecta1/{addr}/{}/{}", hex::encode(key), ROOM.stamp())
        } else {
            String::new()
        };
        let worker = Worker {
            host,
            addr,
            key,
            rx,
            tx,
            cut: cut.clone(),
            stop: stop.clone(),
            faults,
        };
        thread::Builder::new()
            .name("private-websocket".into())
            .spawn(move || worker.run())?;
        Ok(Self {
            inbox,
            out,
            invite,
            stop,
            cut,
        })
    }
}
impl Worker {
    fn run(&self) {
        while !self.stop.load(Ordering::Acquire) {
            let stream = if let Some(server) = &self.host {
                match server.accept() {
                    Ok((s, addr)) if matches!(addr.ip(),std::net::IpAddr::V4(ip) if private(ip)) => {
                        Ok(s)
                    }
                    _ => {
                        thread::sleep(Duration::from_millis(20));
                        continue;
                    }
                }
            } else {
                TcpStream::connect_timeout(&self.addr.into(), Duration::from_secs(2))
            };
            let res = stream
                .map_err(anyhow::Error::from)
                .and_then(|s| self.session(s));
            let _ = self.tx.try_send(Incoming::Lost);
            if let Err(e) = res {
                let _ = self.tx.try_send(Incoming::Fault(format!("{e:#}")));
                if self.host.is_none() && e.is::<Mismatch>() {
                    break;
                }
            }
            thread::sleep(Duration::from_millis(350));
        }
    }
    fn session(&self, s: TcpStream) -> Result<()> {
        let (ws, auth, _) = connect(s, self.host.is_some(), self.addr, self.key)?;
        self.connected(ws, auth).context("Active session")
    }
    fn connected(&self, mut ws: WebSocket<TcpStream>, mut auth: Cipher) -> Result<()> {
        while self.rx.try_recv().is_ok() {}
        ws.get_mut().set_read_timeout(None)?;
        ws.get_mut().set_write_timeout(None)?;
        ws.get_mut().set_nonblocking(true)?;
        let mut pending_write = false;
        self.tx
            .try_send(Incoming::Connected(crate::scheduler::playback()))
            .map_err(|_| anyhow!("Inbox full"))?;
        let mut last = Instant::now();
        let mut sent = last;
        let mut queue = VecDeque::new();
        while !self.stop.load(Ordering::Acquire) && !self.cut.swap(false, Ordering::AcqRel) {
            if sent.elapsed() >= Duration::from_millis(450) {
                queue.push_back((Instant::now() + self.faults.delay, Wire::Heartbeat));
                sent = Instant::now();
            }
            for m in self.rx.try_iter() {
                queue.push_back((Instant::now() + self.faults.delay, m))
            }
            ensure!(queue.len() <= 2048, "Connection back pressure");
            if pending_write {
                match ws.flush() {
                    Ok(()) => pending_write = false,
                    Err(Error::Io(e)) if e.kind() == ErrorKind::WouldBlock => {}
                    Err(e) => return Err(e.into()),
                }
            }
            while !pending_write && queue.front().is_some_and(|(t, _)| *t <= Instant::now()) {
                let (_, m) = queue.pop_front().unwrap();
                match ws.send(auth.seal(&serde_json::to_vec(&m)?)?) {
                    Ok(()) => {}
                    Err(Error::Io(e)) if e.kind() == ErrorKind::WouldBlock => pending_write = true,
                    Err(e) => return Err(e.into()),
                }
            }
            match ws.read() {
                Ok(Message::Close(_)) => break,
                Ok(m) => {
                    let payload = auth.open(m)?;
                    let item: Wire = serde_json::from_slice(&payload)?;
                    last = Instant::now();
                    if !matches!(item, Wire::Heartbeat) {
                        self.tx
                            .try_send(Incoming::Packet(Box::new(item)))
                            .map_err(|_| anyhow!("Control inbox full"))?;
                    }
                }
                Err(Error::Io(e))
                    if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
                {
                    // Wake promptly on new outgoing controls. A fixed sleep can
                    // cost a whole scheduler tick on Windows. Preserve the
                    // original deadline of the oldest delayed test packet.
                    let mut wait = Duration::from_millis(2);
                    if !pending_write && let Some((deadline, _)) = queue.front() {
                        wait = wait.min(deadline.saturating_duration_since(Instant::now()));
                    }
                    if let Ok(m) = self.rx.recv_timeout(wait) {
                        queue.push_back((Instant::now() + self.faults.delay, m))
                    }
                }
                Err(e) => return Err(e.into()),
            }
            ensure!(last.elapsed() < TIMEOUT, "Link timed out");
        }
        let _ = ws.close(None);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // Two real private WebSocket peers with different compiled capabilities.
    // Neither side should have to decode an unknown control to find a mismatch.
    fn probe(host: Build, guest: Build, expect: std::result::Result<u16, Mismatch>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = SocketAddrV4::new(Ipv4Addr::LOCALHOST, listener.local_addr().unwrap().port());
        let key = random();
        let test = move |s: TcpStream, is_host: bool, offered: &Build| match connect_version(
            s,
            is_host,
            addr,
            &[key],
            offered,
        ) {
            Ok((_, _, peer, _)) => offered.check(&peer, is_host),
            Err(e) => Err(*e.downcast_ref::<Mismatch>().expect("version outcome")),
        };
        let server = thread::spawn(move || test(listener.accept().unwrap().0, true, &host));
        let outcome = test(TcpStream::connect(addr).unwrap(), false, &guest);
        assert_eq!(outcome, expect);
        assert_eq!(server.join().unwrap(), expect);
    }
    #[test]
    fn compatible_and_incompatible_versions_over_tcp() {
        let mut other = Build {
            app: "7.12.3".into(),
            ..Build::default()
        };
        let mut older = other.clone();
        older.network.minor = 2;
        older.network.min_minor = 2;
        probe(Build::default(), older.clone(), Err(Mismatch::GuestTooOld));
        probe(older, Build::default(), Err(Mismatch::RoomTooOld));
        probe(Build::default(), other.clone(), Ok(other.network.minor));
        other.network.minor = Build::default().network.minor + 1;
        probe(
            Build::default(),
            other.clone(),
            Ok(Build::default().network.minor),
        );
        other.network.major = Build::default().network.major + 1;
        probe(Build::default(), other.clone(), Err(Mismatch::RoomTooOld));
        probe(other.clone(), Build::default(), Err(Mismatch::GuestTooOld));
        other.network.major = Build::default().network.major;
        other.network.min_minor = Build::default().network.minor + 1;
        probe(other, Build::default(), Err(Mismatch::GuestTooOld));
    }
    #[test]
    fn encrypted_sequence_is_bound_to_peer_and_connection() {
        let mut host = Cipher {
            handshake_ms: 0,
            cipher: XChaCha20Poly1305::new(&[42; 32].into()),
            challenge: [12; 32],
            host: true,
            sent: 0,
            received: 0,
        };
        let mut peer = Cipher {
            handshake_ms: 0,
            cipher: host.cipher.clone(),
            challenge: host.challenge,
            host: false,
            sent: 0,
            received: 0,
        };
        let packet = host.seal(b"beat").unwrap();
        assert!(host.open(packet.clone()).is_err());
        assert_eq!(peer.open(packet.clone()).unwrap(), b"beat");
        assert!(peer.open(packet.clone()).is_err());
        peer.received = 0;
        peer.challenge[0] = 0;
        assert!(peer.open(packet).is_err());
    }
}
