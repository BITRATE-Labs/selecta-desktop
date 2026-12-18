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

/// The relay. Override it at build time with SELECTA_ROOMS_HOST. Selecta
/// 0.6.x and earlier used selecta-rooms.perkcord-trials.workers.dev.
pub const HOST: &str = match option_env!("SELECTA_ROOMS_HOST") {
    Some(host) => host,
    None => "selecta-rooms.basicbit.net",
};
/// Tests may point a build at a local `wrangler dev` relay on this computer.
/// Only a loopback address is accepted, and that connection has no TLS.
fn host() -> (String, bool) {
    match std::env::var("SELECTA_ROOMS_LOCAL") {
        Ok(local)
            if local
                .parse::<std::net::SocketAddrV4>()
                .is_ok_and(|a| a.ip().is_loopback()) =>
        {
            (local, false)
        }
        _ => (HOST.to_string(), true),
    }
}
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
        room: None,
        admission,
        key: secret(admission),
        network: ROOM,
        addr: SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0),
    })
}

/// Everyone who reads a public listing knows this key, including the relay.
/// It admits a listener, never a DJ.
pub(super) fn listen_key(admission: Cookie) -> [u8; 32] {
    Sha256::new()
        .chain_update(b"selecta/rooms/listen/v1")
        .chain_update(admission)
        .finalize()
        .into()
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

fn tls(role: &str, room: &str, owner: Option<&str>, lane: Option<&str>) -> Result<Socket> {
    let mut request = dial_request("/v1")?;
    let h = request.headers_mut();
    h.insert("x-selecta-role", role.parse()?);
    h.insert("x-selecta-room", room.parse()?);
    if let Some(owner) = owner {
        h.insert("x-selecta-owner", owner.parse()?);
    }
    if let Some(lane) = lane {
        h.insert("x-selecta-ticket", lane.parse()?);
    }
    open(request)
}
const DOWN: &str = "Could not reach the room service. Check your internet connection";
fn dial_request(path: &str) -> Result<tungstenite::handshake::client::Request> {
    let (host, secure) = host();
    let scheme = if secure { "wss" } else { "ws" };
    Ok(format!("{scheme}://{host}{path}").into_client_request()?)
}
// The browser build reuses the code, key and room lookup above. Its page
// opens the relay socket itself, so only the desktop dials here.
#[cfg(target_arch = "wasm32")]
fn open(_: tungstenite::handshake::client::Request) -> Result<Socket> {
    bail!("The page opens the room socket")
}
#[cfg(not(target_arch = "wasm32"))]
fn open(request: tungstenite::handshake::client::Request) -> Result<Socket> {
    const TIME: Duration = Duration::from_secs(6);
    let (host, secure) = host();
    let started = Instant::now();
    let target = if secure { format!("{host}:443") } else { host };
    let stream = target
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
            match socket.get_mut() {
                MaybeTlsStream::Rustls(tls) => configure_sender(&mut tls.conn),
                MaybeTlsStream::Plain(_) if !secure => {}
                _ => bail!(DOWN),
            }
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

pub(super) fn guest(room: &str) -> Result<Socket> {
    tls("guest", room, None, None)
}

/// One entry of the public room list. `room` and `key` let anyone join as a
/// listener; see docs/Rooms.md.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PublicRoom {
    pub room: String,
    pub key: String,
    pub name: String,
    pub dj: String,
    pub listeners: usize,
    pub started: u64,
    pub app: String,
    pub network: String,
    pub requests: bool,
}
impl PublicRoom {
    /// Pass this to the join command instead of a room code.
    pub fn invite(&self) -> String {
        format!("listen/{}/{}", self.room, self.key)
    }
    /// Why this app can't join the room, from the same check a join runs.
    pub fn problem(&self) -> Option<String> {
        crate::version::Network::read(&self.network)
            .and_then(|room| ROOM.negotiate(room))
            .err()
            .map(|e| e.to_string())
    }
}
pub fn public_rooms() -> Result<Vec<PublicRoom>> {
    #[derive(Deserialize)]
    struct List {
        rooms: Vec<PublicRoom>,
    }
    let mut ws = open(dial_request("/v1/rooms")?)?;
    let text = ws.read()?.into_text()?;
    let _ = ws.close(None);
    let list: List = serde_json::from_str(&text).context("Unexpected room list")?;
    Ok(list
        .rooms
        .into_iter()
        .filter(|r| {
            r.room.len() == 64
                && r.key.len() == 64
                && (r.room.clone() + &r.key)
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
        .collect())
}

/// What the room clock asks the relay to show in the public list.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub(super) struct Listing {
    pub name: String,
    pub dj: String,
    pub listeners: usize,
    pub requests: bool,
}
pub(super) enum Door {
    Rotate(Cookie),
    List(Option<Listing>),
}

pub(super) struct Listener {
    admission: Cookie,
    owner: String,
    socket: Socket,
    listing: Option<Listing>,
    shown: Option<Listing>,
    status: Arc<Mutex<String>>,
}

pub(super) struct Registration {
    change: Sender<Door>,
    /// The relay's answer to the latest listing, for the room panel.
    pub status: Arc<Mutex<String>>,
}
impl Registration {
    pub(super) fn rotate(&self, admission: Cookie) {
        let _ = self.change.send(Door::Rotate(admission));
    }
    pub(super) fn list(&self, listing: Option<Listing>) {
        let _ = self.change.send(Door::List(listing));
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
            listing: None,
            shown: None,
            status: Default::default(),
        })
    }
    fn open(admission: Cookie, owner: &str) -> Result<Socket> {
        let mut ws = tls("lead", &lookup(admission), Some(owner), None)?;
        ensure!(
            ws.read()? == Message::text("ready"),
            "Room service is starting. Try again"
        );
        let short = Some(Duration::from_millis(200));
        match ws.get_ref() {
            #[cfg(not(target_arch = "wasm32"))]
            MaybeTlsStream::Rustls(tls) => tls.sock.set_read_timeout(short)?,
            MaybeTlsStream::Plain(s) => s.set_read_timeout(short)?,
            _ => {}
        }
        Ok(ws)
    }
    pub(super) fn listen(mut self, tx: Sender<socket::Input>) -> Result<Registration> {
        let (change, rx) = crossbeam_channel::unbounded::<Door>();
        let status = self.status.clone();
        thread::Builder::new()
            .name("room-door".into())
            .spawn(move || {
                let mut backoff = Duration::ZERO;
                loop {
                    let next = self.accept(&rx, &tx);
                    let _ = self.socket.close(None);
                    self.shown = None;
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
                            Ok(Door::Rotate(id)) => {
                                self.admission = id;
                                self.owner = hex::encode(random::<32>());
                            }
                            Ok(Door::List(listing)) => self.listing = listing,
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
        Ok(Registration { change, status })
    }
    fn accept(
        &mut self,
        rx: &Receiver<Door>,
        tx: &Sender<socket::Input>,
    ) -> Result<Option<Cookie>> {
        let mut sent = Instant::now();
        let mut heard = sent;
        loop {
            match rx.try_recv() {
                Ok(Door::Rotate(ticket)) => return Ok(Some(ticket)),
                Ok(Door::List(listing)) => self.listing = listing,
                Err(crossbeam_channel::TryRecvError::Disconnected) => return Ok(None),
                Err(crossbeam_channel::TryRecvError::Empty) => (),
            }
            // A listing doubles as the keepalive. It expires from the
            // directory 30 seconds after the last one.
            let changed = self.listing != self.shown;
            if changed || sent.elapsed() >= Duration::from_secs(10) {
                let text = match &self.listing {
                    Some(l) => format!(
                        "announce {}",
                        serde_json::json!({
                            "name": l.name,
                            "dj": l.dj,
                            "listeners": l.listeners,
                            "requests": l.requests,
                            "app": crate::version::APP,
                            "network": ROOM.stamp(),
                            "key": hex::encode(listen_key(self.admission)),
                        })
                    ),
                    None if self.shown.is_some() => "unlist".into(),
                    None => "ping".into(),
                };
                self.socket.send(Message::text(text))?;
                self.shown = self.listing.clone();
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
            if let Some(answer) = lane
                .strip_prefix("refused ")
                .or_else(|| (lane == "listed").then_some("Listed"))
                .or_else(|| (lane == "unlisted").then_some(""))
            {
                *self.status.lock() = answer.chars().take(120).collect();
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
                    if let Ok(ws) = tls("peer", &lookup(admission), Some(&owner), Some(&lane)) {
                        let _ = socket::accept_relay(ws, admission, tx);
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

    #[test]
    fn a_listed_room_says_why_this_app_cannot_join() {
        let room = |network: &str| PublicRoom {
            room: String::new(),
            key: String::new(),
            name: String::new(),
            dj: String::new(),
            listeners: 0,
            started: 0,
            app: String::new(),
            network: network.into(),
            requests: true,
        };
        assert_eq!(room(&ROOM.stamp()).problem(), None);
        assert!(room("3.0-0").problem().unwrap().contains("newer app"));
        assert!(room("2.8-8").problem().unwrap().contains("older format"));
        assert!(room("").problem().is_some());
    }
}
