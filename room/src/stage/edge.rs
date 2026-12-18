//! Outbound room sockets. Neither the TLS endpoint nor any HTTP header
//! contains the code or the derived key for the encrypted desktop session.
#![cfg_attr(target_arch = "wasm32", allow(unused_imports, dead_code))]
use super::*;
use crate::link;
use sha2::{Digest, Sha256};
use std::{
    io::ErrorKind,
    net::{TcpStream, ToSocketAddrs},
};
use tungstenite::{
    Error, HandshakeError, Message, WebSocket, client::IntoClientRequest, stream::MaybeTlsStream,
};

const HOST: &str = "selecta-rooms.perkcord-trials.workers.dev";
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DIGITS: usize = 20;
pub(super) type Socket = WebSocket<MaybeTlsStream<TcpStream>>;

// Five groups of four symbols encode 100 random bits. The unused high
// bits must be zero even after a moderator rotates the admission ticket.
pub(super) fn ticket() -> Cookie {
    (u128::from_be_bytes(random()) >> (128 - 5 * DIGITS)).to_be_bytes()
}

pub(super) fn code(admission: Cookie) -> String {
    let bits = u128::from_be_bytes(admission);
    let mut s = String::with_capacity(DIGITS + 4);
    for i in 0..DIGITS {
        if i != 0 && i % 4 == 0 {
            s.push('-');
        }
        s.push(ALPHABET[((bits >> (5 * (DIGITS - i - 1))) & 31) as usize] as char);
    }
    s
}

pub(super) fn route(text: &str) -> Result<Route> {
    let mut bits = 0u128;
    let mut count = 0;
    const PROMPT: &str = "Enter all 20 characters of the room code";
    for ch in text
        .bytes()
        .filter(|c| !c.is_ascii_whitespace() && *c != b'-')
    {
        let canonical = match ch.to_ascii_uppercase() {
            b'I' | b'L' => b'1',
            b'O' => b'0',
            ch => ch,
        };
        let index = ALPHABET
            .iter()
            .position(|c| *c == canonical)
            .context(PROMPT)?;
        ensure!(count < DIGITS, PROMPT);
        bits = bits << 5 | index as u128;
        count += 1;
    }
    ensure!(count == DIGITS, PROMPT);
    let admission = bits.to_be_bytes();
    Ok(Route {
        coded: true,
        admission,
        key: secret(admission),
        network: ROOM,
        addr: SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0),
    })
}

pub(super) fn secret(admission: Cookie) -> [u8; 32] {
    Sha256::new()
        .chain_update(b"selecta/rooms/key/v1")
        .chain_update(admission)
        .finalize()
        .into()
}
pub(super) fn lookup(admission: Cookie) -> String {
    hex::encode(
        Sha256::new()
            .chain_update(b"selecta/rooms/id/v1")
            .chain_update(admission)
            .finalize(),
    )
}

#[derive(Debug)]
pub(super) struct Missing;
impl std::fmt::Display for Missing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Room unavailable. Check the code or ask for a new one")
    }
}
impl std::error::Error for Missing {}

// The browser build reuses the code, key and room lookup above. Its page
// opens the relay socket itself, so only the desktop dials TLS here.
#[cfg(target_arch = "wasm32")]
fn tls(_: &str, _: Cookie, _: Option<&str>, _: Option<&str>) -> Result<Socket> {
    bail!("The page opens the room socket")
}
#[cfg(not(target_arch = "wasm32"))]
fn tls(role: &str, id: Cookie, owner: Option<&str>, lane: Option<&str>) -> Result<Socket> {
    const TIME: Duration = Duration::from_secs(6);
    const DOWN: &str = "Could not reach the room service. Check your internet connection";
    let mut request = format!("wss://{HOST}/v1").into_client_request()?;
    let h = request.headers_mut();
    h.insert("x-selecta-role", role.parse()?);
    h.insert("x-selecta-room", lookup(id).parse()?);
    if let Some(owner) = owner {
        h.insert("x-selecta-owner", owner.parse()?);
    }
    if let Some(lane) = lane {
        h.insert("x-selecta-ticket", lane.parse()?);
    }
    let started = Instant::now();
    let stream = (HOST, 443)
        .to_socket_addrs()
        .context(DOWN)?
        .find_map(|addr| {
            TcpStream::connect_timeout(
                &addr,
                TIME.saturating_sub(started.elapsed())
                    .min(Duration::from_secs(2)),
            )
            .ok()
        })
        .context(DOWN)?;
    stream.set_nodelay(true)?;
    stream.set_read_timeout(Some(TIME))?;
    stream.set_write_timeout(Some(TIME))?;
    match tungstenite::client_tls_with_config(request, stream, Some(link::config()), None) {
        Ok((mut socket, _)) => {
            let MaybeTlsStream::Rustls(tls) = socket.get_mut() else {
                bail!(DOWN);
            };
            configure_sender(&mut tls.conn);
            Ok(socket)
        }
        Err(HandshakeError::Failure(Error::Http(response))) => match response.status().as_u16() {
            404 | 410 => Err(Missing.into()),
            429 => bail!("Too many room connections. Try again shortly"),
            _ => bail!("The room service is temporarily unavailable"),
        },
        _ => bail!(DOWN),
    }
}

// The pump flushes one message before sending another. A partial write can
// fill the default 64 KiB TLS buffer mid-frame, returning zero to WebSocket
// (which means disconnect). Let one bounded frame fit, including its mask.
// A slow socket then returns WouldBlock on flush, which the pump retries.
#[cfg(not(target_arch = "wasm32"))]
fn configure_sender(tls: &mut rustls::ClientConnection) {
    const MAX_CLIENT_HEADER: usize = 14;
    tls.set_buffer_limit(Some(link::PACKET_LIMIT + MAX_CLIENT_HEADER));
}

pub(super) fn guest(id: Cookie) -> Result<Socket> {
    tls("guest", id, None, None)
}

pub(super) struct Listener {
    admission: Cookie,
    owner: String,
    socket: Socket,
}

pub(super) struct Registration {
    change: Sender<Cookie>,
}
impl Registration {
    pub(super) fn rotate(&self, admission: Cookie) {
        let _ = self.change.send(admission);
    }
}

impl Listener {
    pub(super) fn register(admission: Cookie) -> Result<Self> {
        let owner = hex::encode(random::<32>());
        let socket = Self::open(admission, &owner)?;
        Ok(Self {
            admission,
            owner,
            socket,
        })
    }
    fn open(admission: Cookie, owner: &str) -> Result<Socket> {
        let mut ws = tls("lead", admission, Some(owner), None)?;
        ensure!(
            ws.read()? == Message::text("ready"),
            "Room service is starting. Try again"
        );
        #[cfg(not(target_arch = "wasm32"))]
        if let MaybeTlsStream::Rustls(tls) = ws.get_ref() {
            tls.sock
                .set_read_timeout(Some(Duration::from_millis(200)))?;
        }
        Ok(ws)
    }
    pub(super) fn listen(mut self, tx: Sender<socket::Input>) -> Result<Registration> {
        let (change, rx) = crossbeam_channel::unbounded::<Cookie>();
        thread::Builder::new()
            .name("room-door".into())
            .spawn(move || {
                let mut backoff = Duration::ZERO;
                loop {
                    let next = self.accept(&rx, &tx);
                    let _ = self.socket.close(None);
                    if let Ok(Some(next)) = next {
                        self.admission = next;
                        self.owner = hex::encode(random::<32>());
                        backoff = Duration::ZERO;
                    } else if matches!(next, Ok(None)) {
                        break;
                    } else {
                        backoff =
                            (backoff * 2).clamp(Duration::from_millis(800), Duration::from_secs(8));
                    }
                    loop {
                        match rx.recv_timeout(backoff) {
                            Ok(id) => {
                                self.admission = id;
                                self.owner = hex::encode(random::<32>());
                            }
                            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => return,
                            Err(crossbeam_channel::RecvTimeoutError::Timeout) => (),
                        }
                        if let Ok(socket) = Self::open(self.admission, &self.owner) {
                            self.socket = socket;
                            break;
                        }
                        backoff =
                            (backoff * 2).clamp(Duration::from_millis(800), Duration::from_secs(8));
                    }
                }
            })?;
        Ok(Registration { change })
    }
    fn accept(
        &mut self,
        rx: &Receiver<Cookie>,
        tx: &Sender<socket::Input>,
    ) -> Result<Option<Cookie>> {
        let mut sent = Instant::now();
        let mut heard = sent;
        loop {
            match rx.try_recv() {
                Ok(ticket) => return Ok(Some(ticket)),
                Err(crossbeam_channel::TryRecvError::Disconnected) => return Ok(None),
                Err(crossbeam_channel::TryRecvError::Empty) => (),
            }
            if sent.elapsed() >= Duration::from_secs(10) {
                self.socket.send(Message::text("ping"))?;
                sent = Instant::now();
            }
            ensure!(
                heard.elapsed() < Duration::from_secs(30),
                "Room service paused"
            );
            let lane = match self.socket.read() {
                Ok(Message::Text(msg)) => msg,
                Err(Error::Io(e))
                    if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
                {
                    continue;
                }
                _ => bail!("Reopening room"),
            };
            heard = Instant::now();
            if lane == "pong" {
                continue;
            }
            ensure!(
                lane.len() == 32 && lane.bytes().all(|x| x.is_ascii_hexdigit()),
                "Invalid connection"
            );
            let (admission, owner, tx) = (self.admission, self.owner.clone(), tx.clone());
            thread::Builder::new()
                .name("room-return".into())
                .spawn(move || {
                    if let Ok(ws) = tls("peer", admission, Some(&owner), Some(&lane)) {
                        let _ = socket::accept_relay(ws, secret(admission), tx);
                    }
                })?;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slow_upload_keeps_one_complete_websocket_frame() {
        // Exercise the real Rustls writer and WebSocket framing without a
        // network. Before the handshake no buffered record can drain.
        use std::io::{self, Read, Write};
        use tungstenite::protocol::Role;
        struct Stalled {
            tls: rustls::ClientConnection,
            accepted: usize,
            blocked: bool,
        }
        impl Read for Stalled {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(ErrorKind::WouldBlock.into())
            }
        }
        impl Write for Stalled {
            fn write(&mut self, data: &[u8]) -> io::Result<usize> {
                let n = self.tls.writer().write(data)?;
                self.accepted += n;
                Ok(n)
            }
            fn flush(&mut self) -> io::Result<()> {
                if self.blocked {
                    Err(ErrorKind::WouldBlock.into())
                } else {
                    Ok(())
                }
            }
        }
        #[expect(
            deprecated,
            reason = "Match the pinned WebSocket provider in this pre-handshake test"
        )]
        let provider = rustls::crypto::ring::default_provider();
        let config = std::sync::Arc::new(
            rustls::ClientConfig::builder_with_provider(provider.into())
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_root_certificates(rustls::RootCertStore::empty())
                .with_no_client_auth(),
        );
        for size in [PAGE * 8 + 13 + 40, link::PACKET_LIMIT] {
            let mut tls =
                rustls::ClientConnection::new(config.clone(), HOST.try_into().unwrap()).unwrap();
            configure_sender(&mut tls);
            let mut ws = WebSocket::from_raw_socket(
                Stalled {
                    tls,
                    accepted: 0,
                    blocked: true,
                },
                Role::Client,
                Some(link::config()),
            );
            let err = ws.send(Message::Binary(vec![0; size].into())).unwrap_err();
            assert!(
                matches!(&err, Error::Io(e) if e.kind()==ErrorKind::WouldBlock),
                "{err}"
            );
            assert_eq!(ws.get_ref().accepted, size + 14);
            ws.get_mut().blocked = false;
            ws.flush().unwrap();
            assert_eq!(
                ws.get_ref().accepted,
                size + 14,
                "Resent part of an audio page"
            );
        }
    }

    #[test]
    fn code_round_trip_hides_route_and_separates_keys() {
        for _ in 0..100 {
            let old = ticket();
            let text = code(old);
            assert_eq!(text.len(), 24);
            let mut a = Route::parse(&text.to_lowercase().replace('-', " ")).unwrap();
            assert_eq!(a.invite(), text);
            assert!(a.remote());
            assert_eq!(a.admission, old);
            assert_ne!(lookup(old), hex::encode(a.key));
            let new = ticket();
            a.refresh(new);
            assert_eq!(a.key, secret(new));
            assert_ne!(a.invite(), text);
            assert_ne!(a.key, secret(old));
            assert!(route(&text[1..]).is_err());
            assert!(route(&(text + "A")).is_err());
        }
        assert!(route("selecta2/127.0.0.1:5000").is_err());
    }
}
