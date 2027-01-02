mod outbox;
mod ready;
mod squeeze;
use super::*;
use crate::link::{Cipher, authenticate, authenticate_any, connect, connect_version};
use crossbeam_channel::TrySendError;
pub(super) use outbox::{Outbox, Packet};
use ready::Event;
pub(super) use squeeze::{Squeeze, Unsqueeze};
use std::{
    io::ErrorKind,
    net::{TcpListener, TcpStream},
    sync::atomic::AtomicU32,
};
use tungstenite::{
    Error, Message, WebSocket,
    protocol::frame::{
        Frame,
        coding::{Data, OpCode},
    },
};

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
    /// playhead to start.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub skip: bool,
    /// The desktop can finish downloading older audio after going live.
    /// Only a guest that opts in understands Msg::Settle.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub backfill: bool,
    /// Older desks cannot decode the two additional kinds of room feedback.
    #[serde(default)]
    pub callouts: bool,
    #[serde(default)]
    pub chat_and_pins: bool,
    /// The guest reads packed moves (`Squeeze`).
    #[serde(default)]
    pub squeeze: bool,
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
    Download(u64, media::Download),
}
pub(super) struct Port {
    pub handshake_ms: u64,
    pub peer: Build,
    pub profile: Option<Profile>,
    pub bulk: bool,
    /// Which room address the relay accepted, independent of the guest's Hello.
    pub relay_admission: Option<Cookie>,
    /// The guest proved the listener key, not the DJ key.
    pub listener: bool,
    /// See `Hello::skip`.
    pub skip: bool,
    pub backfill: bool,
    pub callouts: bool,
    pub chat_and_pins: bool,
    /// Moves leave packed. Set before the pump starts.
    squeeze: bool,
    pub local: Ipv4Addr,
    pub remote: Ipv4Addr,
    /// Pages leave in slices on this lane, and how many microseconds apart.
    paced: bool,
    gap: Arc<AtomicU32>,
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
    #[cfg(test)]
    pub(super) fn outgoing(&self) -> impl Iterator<Item = Bytes> {
        self.outbox.try_iter()
    }
    pub(super) fn timing(&self, data: &Bytes) {
        self.outbox.timing(data.clone(), self.paced);
        self.outbound.wake();
    }
    // Decorative packets never wait behind controls or force a reconnect.
    pub(super) fn pointer(&self, data: &Packet) {
        if self.outbox.len() < 3 && self.outbox.push(data.clone()) {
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
    /// How fast its pages may leave, in bytes a second.
    pub fn speed(&self, bytes: f64) {
        let gap = media::SLICE as f64 / bytes.max(1.) * 1e6;
        self.gap.store(gap as u32, Ordering::Relaxed);
    }
    #[cfg(test)]
    pub fn relay(&mut self) {
        self.paced = self.bulk;
    }
    #[cfg(test)]
    pub fn gap(&self) -> Arc<AtomicU32> {
        self.gap.clone()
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
            relay_admission: None,
            skip: true,
            backfill: false,
            callouts: false,
            chat_and_pins: false,
            squeeze: false,
            local: Ipv4Addr::LOCALHOST,
            remote: Ipv4Addr::LOCALHOST,
            paced: false,
            gap: first_gap(),
            outbox: outbox.clone(),
            outbound: Arc::new(Event::new()?),
            close: Default::default(),
        };
        Ok((port, outbox))
    }
}
fn first_gap() -> Arc<AtomicU32> {
    Arc::new(AtomicU32::new(media::SLICE_GAP.as_micros() as u32))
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
        relay_admission: None,
        skip,
        backfill: false,
        callouts: false,
        chat_and_pins: false,
        squeeze: false,
        paced: bulk && stream.relayed(),
        gap: first_gap(),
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
    accept_lane(
        connect_version(s, true, route.addr, &keys, &offered)?,
        tx,
        None,
    )
}
/// The accept step of a room's door.
pub(super) fn relayed(tx: Sender<Input>) -> impl Fn(edge::Socket, Cookie) + Clone + Send + 'static {
    move |ws, admission| {
        let _ = accept_relay(ws, admission, tx.clone());
    }
}
fn accept_relay(ws: edge::Socket, admission: Cookie, tx: Sender<Input>) -> Result<()> {
    let keys = [edge::secret(admission), edge::listen_key(admission)];
    accept_lane(
        authenticate_any(ws, true, &keys, &Build::default())?,
        tx,
        Some(admission),
    )
}
fn accept_lane<S: Transport>(
    (mut ws, mut cipher, peer, key): (WebSocket<S>, Cipher, Build, usize),
    tx: Sender<Input>,
    relay_admission: Option<Cookie>,
) -> Result<()> {
    let hello: Hello = serde_json::from_slice(&cipher.open(ws.read()?)?)?;
    // Optional profile cards are part of the 2.0 baseline. connect() has
    // already negotiated the protocol before either side sends a Hello.
    let profile = hello.profile.filter(Profile::valid);
    let mut port = lane(
        hello.bulk,
        key == 1,
        hello.skip,
        ws.get_ref(),
        peer,
        profile,
    )?;
    port.relay_admission = relay_admission;
    port.backfill = hello.backfill && !hello.skip;
    port.callouts = hello.callouts;
    port.chat_and_pins = hello.chat_and_pins;
    port.squeeze = hello.squeeze && !hello.bulk && ws.get_ref().relayed();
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
            backfill: true,
            callouts: true,
            chat_and_pins: true,
            squeeze: true,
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
    let mut pump = Pump::new(&port, pair, tx, delay);
    pump.download = bulk;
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
    download: bool,
    outbound: Arc<Event>,
    pair: u64,
    bulk: bool,
    paced: bool,
    gap: Arc<AtomicU32>,
    squeeze: bool,
    close: Arc<AtomicBool>,
    outbox: Arc<Outbox>,
    tx: Sender<Input>,
    delay: Duration,
}
/// A socket that takes nothing for this long, or a room that takes nothing
/// from it, will not recover.
const STUCK: Duration = Duration::from_secs(10);

/// Work still owned by this connection between bursts. The room can
/// replace a queued packet only until it leaves the outbox.
struct Sending {
    blocked: bool,
    // Rehearsals can delay a message after it leaves the outbox.
    flying: VecDeque<(Instant, Bytes)>,
    slices: VecDeque<Frame>,
    sent: Instant,
    send_after: Instant,
    squeeze: Option<Squeeze>,
}

struct Receiving {
    // Keep one message when the room is full and leave the rest on the wire.
    held: Option<Input>,
    heard: Instant,
    taken: Instant,
    squeeze: Unsqueeze,
}

impl Pump {
    fn new(port: &Port, pair: u64, tx: Sender<Input>, delay: Duration) -> Self {
        Self {
            download: false,
            outbound: port.outbound.clone(),
            pair,
            bulk: port.bulk,
            paced: port.paced,
            gap: port.gap.clone(),
            squeeze: port.squeeze,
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
    /// A page over the internet in slices, anything else in one piece. The
    /// other end puts a message together before it reads it.
    fn cut(&self, m: Message) -> impl Iterator<Item = Frame> {
        let size = if self.paced { media::SLICE } else { usize::MAX };
        let mut left = m.into_data();
        let mut kind = Data::Binary;
        std::iter::from_fn(move || {
            let part = left.split_to(left.len().min(size));
            let kind = std::mem::replace(&mut kind, Data::Continue);
            (!part.is_empty()).then(|| Frame::message(part, OpCode::Data(kind), left.is_empty()))
        })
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

        let now = Instant::now();
        let mut send = Sending {
            blocked: false,
            flying: VecDeque::new(),
            slices: VecDeque::new(),
            sent: now,
            send_after: now,
            squeeze: self.squeeze.then(Squeeze::new),
        };
        let mut receive = Receiving {
            held: None,
            heard: now,
            taken: now,
            squeeze: Unsqueeze::default(),
        };
        while !self.close.load(Ordering::Acquire) {
            self.write_burst(ws, &mut cipher, &mut send)?;
            if !self.deliver(&mut receive)? {
                continue;
            }
            match ws.read() {
                Ok(Message::Close(_)) => break,
                Ok(packet) => {
                    let bytes = cipher.open(packet)?;
                    receive.heard = Instant::now();
                    if bytes.is_empty() {
                        continue;
                    }
                    receive.taken = receive.heard;
                    let bytes = if self.bulk {
                        bytes
                    } else {
                        receive.squeeze.unpack(bytes)?
                    };
                    receive.held = Some(self.decode(bytes)?);
                }
                Err(Error::Io(e))
                    if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
                {
                    ensure!(
                        receive.heard.elapsed() < Duration::from_secs(3),
                        "Room connection lost"
                    );
                    self.wait(ws, network, &send)?;
                }
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }

    fn next_packet(&self, send: &mut Sending, open: bool, now: Instant) -> Option<Bytes> {
        let next = if self.delay.is_zero() {
            self.outbox.pop(open)
        } else {
            while let Some(m) = self.outbox.pop(true) {
                send.flying.push_back((now + self.delay, m));
            }
            let due = send.flying.front().is_some_and(|(at, _)| *at <= now);
            due.then(|| send.flying.pop_front().unwrap().1)
        };
        next.or_else(|| {
            (now - send.sent > Duration::from_millis(500) && self.outbox.is_empty())
                .then(|| Arc::from([]))
        })
    }

    fn write_burst(
        &self,
        ws: &mut WebSocket<impl Transport>,
        cipher: &mut Cipher,
        send: &mut Sending,
    ) -> Result<()> {
        self.flush_blocked(ws, send)?;
        // Read again after a while, however much is waiting to leave.
        let mut burst = 0;
        while !send.blocked && burst < 64 {
            burst += 1;
            let now = Instant::now();
            let open = !self.paced || now >= send.send_after;
            if send.slices.is_empty() {
                let Some(m) = self.next_packet(send, open, now) else {
                    break;
                };
                let packed = match &mut send.squeeze {
                    Some(z) => z.pack(&m)?,
                    None => None,
                };
                let sealed = cipher.seal(packed.as_deref().unwrap_or(&m))?;
                send.slices.extend(self.cut(sealed));
            } else if !open {
                break;
            }
            let Some(slice) = send.slices.pop_front() else {
                break;
            };
            // A copy of the time is small. Pages must not wait for it.
            let part = slice.payload().len().min(media::SLICE) as f64 / media::SLICE as f64;
            let gap = f64::from(self.gap.load(Ordering::Relaxed)) * part / 1e6;
            let gap = Duration::from_secs_f64(gap);
            send.send_after = (send.send_after + gap).max(now);
            match ws.send(Message::Frame(slice)) {
                Ok(()) => {}
                Err(Error::Io(e)) if e.kind() == ErrorKind::WouldBlock => {
                    send.blocked = true;
                    self.outbox.block(true);
                }
                Err(e) => return Err(e.into()),
            }
            send.sent = Instant::now();
        }
        Ok(())
    }

    fn flush_blocked(&self, ws: &mut WebSocket<impl Transport>, send: &mut Sending) -> Result<()> {
        if send.blocked {
            match ws.flush() {
                Ok(()) => send.blocked = false,
                Err(Error::Io(e)) if e.kind() == ErrorKind::WouldBlock => {
                    ensure!(send.sent.elapsed() < STUCK, "The connection takes nothing");
                }
                Err(e) => return Err(e.into()),
            }
            self.outbox.block(send.blocked);
        }
        Ok(())
    }

    fn deliver(&self, receive: &mut Receiving) -> Result<bool> {
        if let Some(m) = receive.held.take() {
            match self.tx.try_send(m) {
                Ok(()) => {}
                Err(TrySendError::Full(m)) => {
                    // Leave the rest with the sender, which drops what
                    // it can spare, and go on sending from here.
                    ensure!(receive.taken.elapsed() < STUCK, "Room inbox full");
                    receive.held = Some(m);
                    thread::sleep(Duration::from_millis(1));
                    return Ok(false);
                }
                Err(_) => bail!("Room closed"),
            }
            receive.heard = Instant::now();
        }
        Ok(true)
    }

    fn decode(&self, bytes: Vec<u8>) -> Result<Input> {
        Ok(if self.bulk {
            let digest = media::digest(&bytes);
            if self.download && !media::is_wave(&bytes) && timing::Report::read(&bytes).is_none() {
                return Ok(Input::Download(
                    self.pair,
                    media::Download::read(&bytes, digest)?,
                ));
            }
            Input::Page(self.pair, bytes.into(), digest)
        } else {
            Input::Json(self.pair, Box::new(serde_json::from_slice(&bytes)?))
        })
    }

    fn wait(&self, ws: &WebSocket<impl Transport>, network: &Event, send: &Sending) -> Result<()> {
        if !send.blocked
            && (!send.slices.is_empty() || !send.flying.is_empty() || !self.outbox.is_empty())
        {
            // Only relayed audio and injected faults use a delay.
            // Keep sub-millisecond precision in that test path.
            thread::sleep(Duration::from_micros(700));
        } else {
            network.wait(ws.get_ref().tcp(), &self.outbound)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tungstenite::protocol::Role;

    #[test]
    fn the_guest_audio_socket_unpacks_samples_and_preserves_timing_reports() -> Result<()> {
        let (port, _) = Port::queued(true, Build::default(), 0)?;
        let mut pump = Pump::new(&port, 9, bounded(4).0, Duration::ZERO);
        let bytes = media::pack(3, 1, &[[0.25; 2]]);
        assert!(matches!(pump.decode(bytes.to_vec())?, Input::Page(9, _, _)));
        pump.download = true;
        let Input::Download(9, audio) = pump.decode(bytes.to_vec())? else {
            bail!("Expected an unpacked page")
        };
        assert_eq!((audio.key, audio.page), (3, 1));
        assert_eq!(audio.digest, media::digest(&bytes));
        assert_eq!(&*audio.samples, &[[0.25; 2]]);
        let copy = timing::Report {
            through: 220,
            seq: 17,
        }
        .encode();
        assert!(matches!(pump.decode(copy.to_vec())?, Input::Page(9, b, _) if b == copy));
        Ok(())
    }

    // The clock left this out for a listener, who then got every move and all
    // the sound played so far before hearing anything.
    #[test]
    fn a_listening_desktop_can_get_earlier_audio_after_it_joined() -> Result<()> {
        let door = TcpListener::bind("127.0.0.1:0")?;
        let std::net::SocketAddr::V4(addr) = door.local_addr()? else {
            bail!("Unexpected loopback address")
        };
        let host = Route {
            coded: false,
            room: None,
            network: Build::default().network,
            addr,
            key: random(),
            admission: random(),
        };
        let guest = Route {
            key: edge::listen_key(host.admission),
            ..host
        };
        let dialing =
            thread::spawn(move || dial(guest, [1; 16], "", None, bounded(4).0, Duration::ZERO));
        let (tx, rx) = bounded(4);
        let mut lanes = vec![];
        for bulk in [false, true] {
            let (lane, tx) = (door.accept()?.0, tx.clone());
            thread::spawn(move || server(lane, host, tx));
            let Input::Open { port, .. } = rx.recv_timeout(Duration::from_secs(5))? else {
                bail!("Expected a new lane")
            };
            assert!(port.bulk == bulk && port.listener && port.backfill);
            lanes.push(port);
        }
        // The guest hangs up only now. Before, its first lane could end while
        // the second was still opening.
        dialing.join().unwrap().map(drop)
    }

    #[test]
    fn a_page_leaves_over_time_and_arrives_whole() -> Result<()> {
        let door = TcpListener::bind("127.0.0.1:0")?;
        let near = TcpStream::connect(door.local_addr()?)?;
        let far = door.accept()?.0;
        let (mut port, _) = Port::queued(true, Build::default(), 0)?;
        port.paced = true;
        let pump = Pump::new(&port, 1, bounded(4).0, Duration::ZERO);
        let sender = thread::spawn(move || {
            let ws = WebSocket::from_raw_socket(near, Role::Client, None);
            pump.run(ws, Cipher::guest([1; 32], [2; 32]))
        });
        let page = media::pack(4, 0, &vec![[0.1234567; 2]; PAGE]);
        let gaps = page.len() / media::SLICE;
        let began = Instant::now();
        port.bytes(Packet::page(4, page.clone()))?;
        let mut far = WebSocket::from_raw_socket(far, Role::Server, None);
        assert_eq!(far.read()?.len(), page.len() + 40);
        assert!(began.elapsed() >= media::SLICE_GAP * (gaps as u32 - 1));
        // The far end stays open until the sender has left.
        drop(port);
        sender.join().unwrap()
    }
}
