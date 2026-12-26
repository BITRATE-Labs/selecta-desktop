mod outbox;
mod ready;
use super::*;
use crate::link::{Cipher, authenticate, authenticate_any, connect, connect_version};
use crossbeam_channel::TrySendError;
pub(super) use outbox::{Outbox, Packet};
use ready::Event;
use std::{
    io::ErrorKind,
    net::{TcpListener, TcpStream},
};
use tungstenite::{Error, Message, WebSocket};

pub(super) type Bytes = Arc<[u8]>;
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Hello {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<Profile>,
    pub cookie: Cookie,
    pub admission: Cookie,
    pub pair: u64,
    pub bulk: bool,
    pub name: String,
    /// The guest joins at "now" instead of replaying the room's history
    /// (the browser listener), so it needs only the audio around each
    /// playhead to start. Older clocks ignore it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub skip: bool,
}

pub(super) enum Input {
    Open {
        pair: u64,
        cookie: Cookie,
        admission: Cookie,
        name: String,
        port: Port,
    },
    End(u64),
    Json(u64, Box<Msg>),
    Page(u64, Bytes, Id),
}
pub(super) struct Port {
    pub handshake_ms: u64,
    pub peer: Build,
    pub profile: Option<Profile>,
    pub bulk: bool,
    /// The guest proved the listener key, not the DJ key.
    pub listener: bool,
    /// See `Hello::skip`.
    pub skip: bool,
    pub local: Ipv4Addr,
    pub remote: Ipv4Addr,
    /// Pages keep a distance on this lane.
    paced: bool,
    outbox: Arc<Outbox>,
    outbound: Arc<Event>,
    close: Arc<AtomicBool>,
}
impl Drop for Port {
    fn drop(&mut self) {
        self.close.store(true, Ordering::Release);
        self.outbound.wake();
    }
}
impl Port {
    pub(super) fn timing(&self, data: &Bytes) {
        if self.peer.network.minor >= timing::MINOR {
            self.outbox.timing(data.clone(), self.paced);
            self.outbound.wake();
        }
    }
    // Decorative packets never wait behind controls, force a reconnect or
    // reach a peer which predates support for this optional message.
    pub(super) fn pointer(&self, data: &Packet) {
        if self.peer.network.minor >= pointers::MINOR
            && self.outbox.len() < 3
            && self.outbox.push(data.clone())
        {
            self.outbound.wake();
        }
    }
    pub fn send(&self, m: &Msg) -> Result<()> {
        self.bytes(pack(m)?)
    }
    pub fn bytes(&self, data: Packet) -> Result<()> {
        ensure!(!self.close.load(Ordering::Acquire), "Connection lost");
        let kept = self.outbox.push(data);
        if !kept && !self.close.swap(true, Ordering::AcqRel) {
            let what = if self.bulk { "audio" } else { "controls" };
            crate::log(format!(
                "room: a link's {what} are too far behind, closing it"
            ));
        }
        self.outbound.wake();
        ensure!(kept, "A link is too far behind. Reconnecting");
        Ok(())
    }
    /// The room dropped this track. Its pages need not leave any more.
    pub fn forget(&self, key: Key) {
        self.outbox.forget(key);
    }
}
impl Port {
    /// A lane whose frames a caller seals and sends itself (a web page):
    /// what the client writes waits in the returned queue.
    pub(super) fn queued(
        bulk: bool,
        peer: Build,
        handshake_ms: u64,
    ) -> Result<(Port, Arc<Outbox>)> {
        let outbox = Arc::new(Outbox::new(bulk));
        let port = Port {
            handshake_ms,
            peer,
            profile: None,
            bulk,
            listener: false,
            skip: true,
            local: Ipv4Addr::LOCALHOST,
            remote: Ipv4Addr::LOCALHOST,
            paced: false,
            outbox: outbox.clone(),
            outbound: Arc::new(Event::new()?),
            close: Default::default(),
        };
        Ok((port, outbox))
    }
}
pub(super) fn pack(m: &Msg) -> Result<Packet> {
    Packet::new(m)
}
trait Transport: std::io::Read + std::io::Write + Send + 'static {
    fn tcp(&self) -> &TcpStream;
    fn relayed(&self) -> bool {
        false
    }
    fn endpoints(&self) -> Result<(Ipv4Addr, Ipv4Addr)>;
}
impl Transport for TcpStream {
    fn tcp(&self) -> &TcpStream {
        self
    }
    fn endpoints(&self) -> Result<(Ipv4Addr, Ipv4Addr)> {
        let (std::net::IpAddr::V4(local), std::net::IpAddr::V4(remote)) =
            (self.local_addr()?.ip(), self.peer_addr()?.ip())
        else {
            bail!("Unexpected loopback address")
        };
        Ok((local, remote))
    }
}
impl Transport for tungstenite::stream::MaybeTlsStream<TcpStream> {
    fn relayed(&self) -> bool {
        true
    }
    fn tcp(&self) -> &TcpStream {
        match self {
            #[cfg(not(target_arch = "wasm32"))]
            Self::Rustls(tls) => &tls.sock,
            // Only a local test relay is plain.
            Self::Plain(s) => s,
            _ => unreachable!("Unsupported relay stream"),
        }
    }
    fn endpoints(&self) -> Result<(Ipv4Addr, Ipv4Addr)> {
        // The actual peer address is the relay. Never dial it as a leader.
        Ok((Ipv4Addr::LOCALHOST, Ipv4Addr::LOCALHOST))
    }
}

pub(super) fn accept(
    listener: TcpListener,
    route: Route,
    tx: Sender<Input>,
    stop: Arc<AtomicBool>,
) -> Result<()> {
    listener.set_nonblocking(true)?;
    thread::Builder::new()
        .name("room-listen".into())
        .spawn(crate::tagged(move || {
            while !stop.load(Ordering::Acquire) {
                let Ok((s, addr)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(5));
                    continue;
                };
                if !matches!(addr.ip(),std::net::IpAddr::V4(ip) if private(ip)) {
                    continue;
                }
                let incoming = tx.clone();
                let _ = thread::Builder::new()
                    .name("room-peer".into())
                    .spawn(crate::tagged(move || {
                        let _ = server(s, route, incoming);
                    }));
            }
        }))?;
    Ok(())
}
fn lane(
    bulk: bool,
    listener: bool,
    skip: bool,
    stream: &impl Transport,
    peer: Build,
    profile: Option<Profile>,
) -> Result<Port> {
    let (local, remote) = stream.endpoints()?;
    Ok(Port {
        handshake_ms: 0,
        peer,
        profile,
        local,
        remote,
        outbound: Arc::new(Event::new()?),
        bulk,
        listener,
        skip,
        // A late arrival needs several pages at once. Spreading that
        // initial burst keeps the uplink available for the room clock.
        paced: bulk && stream.relayed(),
        outbox: Arc::new(Outbox::new(bulk)),
        close: Default::default(),
    })
}
fn server(s: TcpStream, route: Route, tx: Sender<Input>) -> Result<()> {
    // Negotiate the same minimum as the invite on *both* connections.
    // A participant learns incompatibility before the room opens.
    let offered = Build {
        network: route.network,
        ..Build::default()
    };
    let keys = [route.key, edge::listen_key(route.admission)];
    accept_lane(connect_version(s, true, route.addr, &keys, &offered)?, tx)
}
/// The accept step of a room's door.
pub(super) fn relayed(tx: Sender<Input>) -> impl Fn(edge::Socket, Cookie) + Clone + Send + 'static {
    move |ws, admission| {
        let _ = accept_relay(ws, admission, tx.clone());
    }
}
fn accept_relay(ws: edge::Socket, admission: Cookie, tx: Sender<Input>) -> Result<()> {
    let keys = [edge::secret(admission), edge::listen_key(admission)];
    accept_lane(authenticate_any(ws, true, &keys, &Build::default())?, tx)
}
fn accept_lane<S: Transport>(
    (mut ws, mut cipher, peer, key): (WebSocket<S>, Cipher, Build, usize),
    tx: Sender<Input>,
) -> Result<()> {
    let hello: Hello = serde_json::from_slice(&cipher.open(ws.read()?)?)?;
    // Optional profile cards are part of the 2.0 baseline. connect() has
    // already negotiated the protocol before either side sends a Hello.
    let profile = hello.profile.filter(Profile::valid);
    let port = lane(
        hello.bulk,
        key == 1,
        hello.skip,
        ws.get_ref(),
        peer,
        profile,
    )?;
    let pump = Pump::new(&port, hello.pair, tx.clone(), Duration::ZERO);
    let pair = hello.pair;
    let what = if hello.bulk { "audio" } else { "controls" };
    tx.try_send(Input::Open {
        pair,
        cookie: hello.cookie,
        admission: hello.admission,
        name: hello.name,
        port,
    })
    .map_err(|_| anyhow!("Room busy"))?;
    pump.run(ws, cipher)
        .inspect_err(|e| crate::log(format!("room: a guest's {what} link failed. {e}")))
}
pub(super) fn dial(
    route: Route,
    cookie: Cookie,
    name: &str,
    profile: Option<&Profile>,
    tx: Sender<Input>,
    delay: Duration,
) -> Result<(u64, Port, Port)> {
    let pair = u64::from_le_bytes(random());
    let open = |bulk| -> Result<Port> {
        let hello = Hello {
            profile: profile.filter(|p| p.valid()).cloned(),
            cookie,
            admission: route.admission,
            pair,
            bulk,
            name: name.to_string(),
            skip: false,
        };
        if route.remote() {
            let stream = edge::guest(&route.relay_room())?;
            let lane = authenticate(stream, false, route.key, &Build::default())?;
            open_lane(lane, hello, tx.clone(), delay)
        } else {
            let s = TcpStream::connect_timeout(&route.addr.into(), Duration::from_millis(1500))?;
            let lane = connect(s, false, route.addr, route.key)?;
            if route.network != lane.2.network {
                return Err(Mismatch::Invalid.into());
            }
            open_lane(lane, hello, tx.clone(), delay)
        }
    };
    let control = open(false)?;
    let data = open(true)?;
    ensure!(
        control.peer == data.peer,
        "The clock changed while joining. Try a new invite."
    );
    Ok((pair, control, data))
}
fn open_lane<S: Transport>(
    (mut ws, mut cipher, peer): (WebSocket<S>, Cipher, Build),
    hello: Hello,
    tx: Sender<Input>,
    delay: Duration,
) -> Result<Port> {
    let (bulk, pair) = (hello.bulk, hello.pair);
    ws.send(cipher.seal(&serde_json::to_vec(&hello)?)?)?;
    let mut port = lane(bulk, false, false, ws.get_ref(), peer, None)?;
    port.handshake_ms = cipher.handshake_ms;
    let pump = Pump::new(&port, pair, tx, delay);
    thread::Builder::new()
        .name(
            if bulk {
                "room-audio-pages"
            } else {
                "room-controls"
            }
            .into(),
        )
        .spawn(move || {
            let _ = pump.run(ws, cipher);
        })?;
    Ok(port)
}
struct Pump {
    outbound: Arc<Event>,
    pair: u64,
    bulk: bool,
    paced: bool,
    close: Arc<AtomicBool>,
    outbox: Arc<Outbox>,
    tx: Sender<Input>,
    delay: Duration,
}
/// A socket that takes nothing for this long, or a room that takes nothing
/// from it, will not recover.
const STUCK: Duration = Duration::from_secs(10);
impl Pump {
    fn new(port: &Port, pair: u64, tx: Sender<Input>, delay: Duration) -> Self {
        Self {
            outbound: port.outbound.clone(),
            pair,
            bulk: port.bulk,
            paced: port.paced,
            close: port.close.clone(),
            outbox: port.outbox.clone(),
            tx,
            delay,
        }
    }
    fn run(&self, mut ws: WebSocket<impl Transport>, cipher: Cipher) -> Result<()> {
        let network = Event::new();
        let result = match &network {
            Ok(event) => self.connected(&mut ws, cipher, event),
            Err(_) => Err(anyhow!("Cannot create a room connection event")),
        };
        self.close.store(true, Ordering::Release);
        let _ = ws.close(None);
        drop(ws); // Deregister the socket before closing its event.
        let _ = self.tx.send_timeout(Input::End(self.pair), STUCK);
        result
    }
    fn connected(
        &self,
        ws: &mut WebSocket<impl Transport>,
        mut cipher: Cipher,
        network: &Event,
    ) -> Result<()> {
        if !self.bulk {
            scheduler::playback();
        }
        ws.get_ref().tcp().set_read_timeout(None)?;
        ws.get_ref().tcp().set_write_timeout(None)?;
        ws.get_ref().tcp().set_nonblocking(true)?;
        network.subscribe(ws.get_ref().tcp())?;
        let mut backpressure = false;
        // Only a rehearsal delays its messages. They are then on their way,
        // so a newer one can no longer replace them.
        let mut flying: VecDeque<(Instant, Bytes)> = VecDeque::new();
        // A message the room had no space for yet.
        let mut held: Option<Input> = None;
        let mut sent = Instant::now();
        let mut heard = sent;
        // The last time the socket and the room took what they were given.
        let mut wrote = sent;
        let mut taken = sent;
        let mut send_after = sent;
        while !self.close.load(Ordering::Acquire) {
            if backpressure {
                match ws.flush() {
                    Ok(()) => backpressure = false,
                    Err(Error::Io(e)) if e.kind() == ErrorKind::WouldBlock => {
                        ensure!(wrote.elapsed() < STUCK, "The connection takes nothing");
                    }
                    Err(e) => return Err(e.into()),
                }
                self.outbox.block(backpressure);
            }
            // Read again after a while, however much is waiting to leave.
            let mut burst = 0;
            while !backpressure && burst < 64 {
                burst += 1;
                let now = Instant::now();
                let next = if self.delay.is_zero() {
                    self.outbox.pop(!self.paced || now >= send_after)
                } else {
                    while let Some(m) = self.outbox.pop(true) {
                        flying.push_back((now + self.delay, m));
                    }
                    let due = flying.front().is_some_and(|(at, _)| *at <= now);
                    due.then(|| flying.pop_front().unwrap().1)
                };
                let m = match next {
                    Some(m) => m,
                    None if now - sent > Duration::from_millis(500) && self.outbox.is_empty() => {
                        Arc::from([])
                    }
                    None => break,
                };
                if self.paced && timing::Report::read(&m).is_none() && !m.is_empty() {
                    send_after = now + Duration::from_millis(media::RELAY_PAGE_MS);
                }
                match ws.send(cipher.seal(&m)?) {
                    Ok(()) => {}
                    Err(Error::Io(e)) if e.kind() == ErrorKind::WouldBlock => {
                        backpressure = true;
                        self.outbox.block(true);
                    }
                    Err(e) => return Err(e.into()),
                }
                sent = Instant::now();
                wrote = sent;
            }
            if let Some(m) = held.take() {
                match self.tx.try_send(m) {
                    Ok(()) => {}
                    Err(TrySendError::Full(m)) => {
                        // Leave the rest with the sender, which drops what
                        // it can spare, and go on sending from here.
                        ensure!(taken.elapsed() < STUCK, "Room inbox full");
                        held = Some(m);
                        thread::sleep(Duration::from_millis(1));
                        continue;
                    }
                    Err(_) => bail!("Room closed"),
                }
                heard = Instant::now();
            }
            match ws.read() {
                Ok(Message::Close(_)) => break,
                Ok(packet) => {
                    let bytes = cipher.open(packet)?;
                    heard = Instant::now();
                    if bytes.is_empty() {
                        continue;
                    }
                    let msg = if self.bulk {
                        let digest = media::digest(&bytes);
                        Input::Page(self.pair, bytes.into(), digest)
                    } else {
                        Input::Json(self.pair, Box::new(serde_json::from_slice(&bytes)?))
                    };
                    taken = heard;
                    held = Some(msg);
                }
                Err(Error::Io(e))
                    if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
                {
                    ensure!(
                        heard.elapsed() < Duration::from_secs(3),
                        "Room connection lost"
                    );
                    if !backpressure && (!flying.is_empty() || !self.outbox.is_empty()) {
                        // Only relayed audio and injected faults use a delay.
                        // Keep sub-millisecond precision in that test path.
                        thread::sleep(Duration::from_micros(700));
                    } else {
                        network.wait(ws.get_ref().tcp(), &self.outbound)?;
                    }
                }
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }
}
