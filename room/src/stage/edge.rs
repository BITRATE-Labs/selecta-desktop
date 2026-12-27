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
/// 0.6.x and earlier used a workers.dev host.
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

/// The lowest bits as characters of a code.
pub(super) fn spell(bits: u128, digits: usize) -> String {
    (0..digits)
        .rev()
        .map(|i| ALPHABET[((bits >> (5 * i)) & 31) as usize] as char)
        .collect()
}
/// A code as someone typed it. `None` if it can't be one of this length.
pub(super) fn read(text: &str, digits: usize) -> Option<u128> {
    let mut bits = 0u128;
    let mut count = 0;
    for ch in text
        .bytes()
        .filter(|c| !c.is_ascii_whitespace() && *c != b'-')
    {
        let canonical = match ch.to_ascii_uppercase() {
            b'I' | b'L' => b'1',
            b'O' => b'0',
            ch => ch,
        };
        bits = bits << 5 | ALPHABET.iter().position(|c| *c == canonical)? as u128;
        count += 1;
    }
    (count == digits).then_some(bits)
}

pub(super) fn code(admission: Cookie) -> String {
    let mut s = spell(u128::from_be_bytes(admission), DIGITS);
    for i in (4..DIGITS).step_by(4).rev() {
        s.insert(i, '-');
    }
    s
}

pub(super) fn route(text: &str) -> Result<Route> {
    let admission = read(text, DIGITS)
        .context("Enter all 20 characters of the room code")?
        .to_be_bytes();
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

/// Wake regularly to notice local changes while waiting for a message.
pub(super) fn poll(ws: &Socket) -> Result<()> {
    let short = Some(Duration::from_millis(200));
    match ws.get_ref() {
        #[cfg(not(target_arch = "wasm32"))]
        MaybeTlsStream::Rustls(tls) => tls.sock.set_read_timeout(short)?,
        MaybeTlsStream::Plain(s) => s.set_read_timeout(short)?,
        _ => {}
    }
    Ok(())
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
    fn valid(&self) -> bool {
        [&self.room, &self.key].into_iter().all(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
    }
    /// Check the relay result against the same public label displayed by
    /// Selecta. Ambiguous short labels must never choose the first room.
    pub fn checked(rooms: Vec<Self>, code: Option<&str>) -> Result<Vec<Self>> {
        let Some(code) = code else {
            return Ok(rooms.into_iter().filter(Self::valid).collect());
        };
        let code = listener_code(code)?;
        if rooms.is_empty() {
            return Ok(rooms);
        }
        ensure!(
            rooms.len() == 1 && rooms[0].valid(),
            "Ask for a new listener link"
        );
        let prefix = u64::from_str_radix(&rooms[0].room[..10], 16)?;
        ensure!(
            prefix % 36u64.pow(6) == u64::from_str_radix(&code, 36)?,
            "Listener code did not match this room"
        );
        Ok(rooms)
    }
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
    directory(None)
}
fn listener_code(code: &str) -> Result<String> {
    let value = code.trim();
    ensure!(
        value.len() == 6 && value.bytes().all(|c| c.is_ascii_alphanumeric()),
        "Enter the six letters or numbers of the listener code"
    );
    Ok(value.to_ascii_uppercase())
}
/// Only short listener labels can be put in the request path. Never send a
/// DJ's invitation to the directory, even when it was pasted into this field.
pub fn lookup_listener(code: &str) -> Result<Vec<PublicRoom>> {
    directory(Some(&listener_code(code)?))
}
fn directory(code: Option<&str>) -> Result<Vec<PublicRoom>> {
    #[derive(Deserialize)]
    struct List {
        rooms: Vec<PublicRoom>,
    }
    let path = code.map_or_else(
        || "/v1/rooms".to_owned(),
        |code| format!("/v1/rooms/{code}"),
    );
    let mut ws = open(dial_request(&path)?)?;
    let text = ws.read()?.into_text()?;
    let _ = ws.close(None);
    let list: List = serde_json::from_str(&text).context("Unexpected room list")?;
    PublicRoom::checked(list.rooms, code)
}

/// What the room clock asks the relay to show in the public list.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub(super) struct Listing {
    pub unlisted: bool,
    pub name: String,
    pub dj: String,
    pub listeners: usize,
    pub requests: bool,
}
impl Listing {
    fn announce(&self, admission: Cookie) -> String {
        // A legacy relay must reject the entire command, never silently
        // ignore a new flag and publish an owner's unlisted room.
        let verb = if self.unlisted {
            "unlisted"
        } else {
            "announce"
        };
        format!(
            "{verb} {}",
            serde_json::json!({
                "name": self.name,
                "dj": self.dj,
                "listeners": self.listeners,
                "requests": self.requests,
                "app": crate::version::APP,
                "network": ROOM.stamp(),
                "key": hex::encode(listen_key(admission)),
            })
        )
    }
}
pub(super) enum Door {
    Rotate(Cookie, Option<Instant>),
    List(Option<Listing>),
}

pub(super) struct Listener {
    admission: Cookie,
    owner: String,
    /// `None` until the relay first answers. `listen` keeps trying.
    socket: Option<Socket>,
    listing: Option<Listing>,
    shown: Option<Listing>,
    status: Arc<Mutex<String>>,
    /// Runs when a door that was closed is open.
    pub opened: Box<dyn Fn() + Send>,
}

pub(super) struct Registration {
    change: Sender<Door>,
    /// The relay's answer to the latest listing, for the room panel.
    pub status: Arc<Mutex<String>>,
}
impl Registration {
    #[cfg(test)]
    pub(super) fn fixture() -> (Self, Receiver<Door>) {
        let (change, rx) = crossbeam_channel::unbounded();
        (
            Self {
                change,
                status: Default::default(),
            },
            rx,
        )
    }
    pub(super) fn report(&self, unlisted: bool, enabled: bool) -> String {
        let status = self.status.lock();
        if !unlisted {
            return if status.as_str() == "Listener code active" {
                String::new()
            } else {
                status.clone()
            };
        }
        if !enabled {
            return "Listener code off".into();
        }
        match status.as_str() {
            "Listener code active" => status.clone(),
            "" | "Listed" => "Starting listener code".into(),
            reason => format!("Listener code failed: {reason}"),
        }
    }
    pub(super) fn rotate(&self, admission: Cookie, until: Option<Instant>) {
        self.status.lock().clear();
        let _ = self.change.send(Door::Rotate(admission, until));
    }
    pub(super) fn list(&self, listing: Option<Listing>) {
        let _ = self.change.send(Door::List(listing));
    }
}

impl Listener {
    pub(super) fn register(admission: Cookie) -> Result<Self> {
        let mut listener = Self::later(admission, hex::encode(random::<32>()));
        listener.socket = Some(Self::open(admission, &listener.owner)?);
        Ok(listener)
    }
    /// A door that may start offline. A lasting address needs a lasting
    /// owner too: after a crash the relay then lets the new process replace
    /// its own abandoned door at once.
    pub(super) fn later(admission: Cookie, owner: String) -> Self {
        Self {
            admission,
            owner,
            socket: None,
            listing: None,
            shown: None,
            status: Default::default(),
            opened: Box::new(|| ()),
        }
    }
    fn open(admission: Cookie, owner: &str) -> Result<Socket> {
        let mut ws = tls("lead", &lookup(admission), Some(owner), None)?;
        ensure!(
            ws.read()? == Message::text("ready"),
            "Room service is starting. Try again"
        );
        poll(&ws)?;
        Ok(ws)
    }
    /// `accept` runs on its own thread for every guest lane, with the socket
    /// and the address the guest dialed.
    pub(super) fn listen(
        mut self,
        accept: impl Fn(Socket, Cookie) + Clone + Send + 'static,
    ) -> Result<Registration> {
        let (change, rx) = crossbeam_channel::unbounded::<Door>();
        let status = self.status.clone();
        thread::Builder::new()
            .name("room-door".into())
            .spawn(crate::tagged(move || {
                let mut backoff = Duration::ZERO;
                loop {
                    // A door that starts closed opens at once.
                    if self.socket.is_some() {
                        let next = self.accept(&rx, &accept, None);
                        if let Ok(Some((_, Some(until)))) = next {
                            self.reconnects(accept.clone(), until);
                        }
                        if let Some(mut socket) = self.socket.take() {
                            let _ = socket.close(None);
                        }
                        self.shown = None;
                        self.status.lock().clear();
                        if let Ok(Some((next, _))) = next {
                            self.admission = next;
                            self.owner = hex::encode(random::<32>());
                            backoff = Duration::ZERO;
                        } else if matches!(next, Ok(None)) {
                            break;
                        } else {
                            backoff = Self::retry(backoff);
                        }
                    }
                    let Some(wait) = self.reopen(&rx, backoff) else {
                        break;
                    };
                    backoff = wait;
                }
            }))?;
        Ok(Registration { change, status })
    }

    fn retry(backoff: Duration) -> Duration {
        (backoff * 2).clamp(Duration::from_millis(800), Duration::from_secs(8))
    }

    fn reopen(&mut self, rx: &Receiver<Door>, mut backoff: Duration) -> Option<Duration> {
        loop {
            match rx.recv_timeout(backoff) {
                Ok(Door::Rotate(id, _)) => {
                    self.admission = id;
                    self.owner = hex::encode(random::<32>());
                }
                Ok(Door::List(listing)) => self.listing = listing,
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => return None,
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => (),
            }
            if let Ok(socket) = Self::open(self.admission, &self.owner) {
                self.socket = Some(socket);
                (self.opened)();
                return Some(backoff);
            }
            backoff = Self::retry(backoff);
        }
    }
    /// Take the previous address off the list at once, but let the clock
    /// recognize a returning listener for as long as it keeps their place.
    /// The new address opens independently.
    fn reconnects(
        &mut self,
        accept: impl Fn(Socket, Cookie) + Clone + Send + 'static,
        until: Instant,
    ) {
        let mut old = Self::later(self.admission, self.owner.clone());
        old.socket = self.socket.take();
        old.shown = self.shown.take();
        let _ = thread::Builder::new()
            .name("room-reconnect".into())
            .spawn(crate::tagged(move || {
                let _ = old.accept(&crossbeam_channel::never(), &accept, Some(until));
                if let Some(mut socket) = old.socket {
                    let _ = socket.close(None);
                }
            }));
    }
    fn accept(
        &mut self,
        rx: &Receiver<Door>,
        accept: &(impl Fn(Socket, Cookie) + Clone + Send + 'static),
        until: Option<Instant>,
    ) -> Result<Option<(Cookie, Option<Instant>)>> {
        ensure!(self.socket.is_some(), DOWN);
        let mut sent = Instant::now();
        let mut heard = sent;
        loop {
            match rx.try_recv() {
                Ok(Door::Rotate(ticket, deadline)) => return Ok(Some((ticket, deadline))),
                Ok(Door::List(listing)) => self.listing = listing,
                Err(crossbeam_channel::TryRecvError::Disconnected) => return Ok(None),
                Err(crossbeam_channel::TryRecvError::Empty) => (),
            }
            if until.is_some_and(|t| Instant::now() >= t) {
                return Ok(None);
            }
            self.announce(&mut sent)?;
            ensure!(
                heard.elapsed() < Duration::from_secs(30),
                "Room service paused"
            );
            let lane = match self.socket.as_mut().unwrap().read() {
                Ok(Message::Text(msg)) => msg,
                Err(Error::Io(e))
                    if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
                {
                    continue;
                }
                _ => bail!("Reopening room"),
            };
            heard = Instant::now();
            self.incoming(lane, accept)?;
        }
    }

    fn announce(&mut self, sent: &mut Instant) -> Result<()> {
        // A listing doubles as the keepalive. It expires from the
        // directory 30 seconds after the last one.
        let changed = self.listing != self.shown;
        if changed || sent.elapsed() >= Duration::from_secs(10) {
            let socket = self.socket.as_mut().unwrap();
            if self.shown.as_ref().is_some_and(|l| !l.unlisted)
                && self.listing.as_ref().is_some_and(|l| l.unlisted)
            {
                socket.send(Message::text("unlist"))?;
            }
            let text = match &self.listing {
                Some(l) => l.announce(self.admission),
                None if self.shown.is_some() => "unlist".into(),
                None => "ping".into(),
            };
            socket.send(Message::text(text))?;
            self.shown = self.listing.clone();
            *sent = Instant::now();
        }
        Ok(())
    }

    fn incoming(
        &self,
        lane: tungstenite::Utf8Bytes,
        accept: &(impl Fn(Socket, Cookie) + Clone + Send + 'static),
    ) -> Result<()> {
        if lane == "pong" {
            return Ok(());
        }
        if let Some(answer) = lane
            .strip_prefix("refused ")
            .or_else(|| (lane == "listed").then_some("Listed"))
            .or_else(|| (lane == "shared").then_some("Listener code active"))
            .or_else(|| (lane == "unlisted").then_some(""))
        {
            *self.status.lock() = answer.chars().take(120).collect();
            return Ok(());
        }
        ensure!(
            lane.len() == 32 && lane.bytes().all(|x| x.is_ascii_hexdigit()),
            "Invalid connection"
        );
        let (admission, owner, accept) = (self.admission, self.owner.clone(), accept.clone());
        thread::Builder::new()
            .name("room-return".into())
            .spawn(crate::tagged(move || {
                if let Ok(ws) = tls("peer", &lookup(admission), Some(&owner), Some(&lane)) {
                    accept(ws, admission);
                }
            }))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_listener_lookup_is_exact_and_never_sends_a_dj_invitation() -> Result<()> {
        let room = PublicRoom {
            room: format!("abcdef1234{}", "0".repeat(54)),
            key: "cd".repeat(32),
            name: "Set".into(),
            dj: "Alex".into(),
            listeners: 1,
            started: 1,
            app: crate::version::APP.into(),
            network: ROOM.stamp(),
            requests: true,
        };
        assert_eq!(listener_code(" zf9yk4 ")?, "ZF9YK4");
        let rows = PublicRoom::checked(vec![room.clone()], Some("zf9yk4"))?;
        assert_eq!(
            rows[0].invite(),
            format!("listen/{}/{}", room.room, room.key)
        );
        assert!(PublicRoom::checked(vec![room.clone()], Some("A12345")).is_err());
        assert!(PublicRoom::checked(vec![room.clone(), room.clone()], Some("ZF9YK4")).is_err());
        assert!(PublicRoom::checked(vec![], Some("ZF9YK4"))?.is_empty());
        let mut invalid = room.clone();
        invalid.key = "invalid".into();
        assert_eq!(
            PublicRoom::checked(vec![room.clone(), invalid.clone()], None)?,
            vec![room]
        );
        assert!(PublicRoom::checked(vec![invalid], Some("ZF9YK4")).is_err());
        for input in [
            "../abc",
            "ABCDE",
            "ABC1234",
            "12#456",
            "ZZZ 12",
            &code(ticket()),
        ] {
            assert!(listener_code(input).is_err());
        }
        Ok(())
    }

    #[test]
    fn unlisted_uses_a_separate_verb_and_only_the_listener_key() -> Result<()> {
        let admission = ticket();
        let mut listing = Listing {
            unlisted: true,
            name: "Set".into(),
            ..Listing::default()
        };
        let wire = listing.announce(admission);
        let value: serde_json::Value =
            serde_json::from_str(wire.strip_prefix("unlisted ").unwrap())?;
        assert_eq!(value["key"], hex::encode(listen_key(admission)));
        assert!(!wire.contains(&code(admission)));
        assert!(!wire.contains(&hex::encode(secret(admission))));
        listing.unlisted = false;
        assert!(listing.announce(admission).starts_with("announce "));
        Ok(())
    }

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
        assert!(room("3.0-0").problem().unwrap().contains("newer Selecta"));
        assert!(room("2.8-8").problem().unwrap().contains("older Selecta"));
        assert!(room("").problem().is_some());
    }
}
