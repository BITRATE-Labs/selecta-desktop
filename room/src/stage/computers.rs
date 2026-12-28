//! An encrypted request link between two computers of one owner. It uses the
//! room relay as it is, on addresses of its own, and never enters a room. The
//! relay learns one-way addresses and where a code is, never a secret or a
//! request.
use super::edge::{self, Listener, Registration, Socket};
use super::*;
use crate::link::{Cipher, prove};
use curve25519_dalek::{
    ristretto::{CompressedRistretto, RistrettoPoint},
    scalar::Scalar,
    traits::IsIdentity,
};
use serde::de::DeserializeOwned;
use serde_json::Value;
use sha2::{Digest, Sha256, Sha512};
use std::io::ErrorKind;
use tungstenite::{Error, Message};
mod browser;
pub use browser::{Browser, BrowserStep};

/// Held by one pair of computers. Never log it.
pub type Secret = [u8; 32];
/// The largest piece of a file in one message.
pub const BLOCK: usize = 256 * 1024;
/// The relay has no flow control, so the reader bounds what may be on its way.
pub const WINDOW: usize = 4;

/// The library protocol, apart from the room version. Raise `max` for an
/// addition the other computer may ignore, and `min` only when it can't.
const WIRE: Range = Range { min: 3, max: 3 };
const CODE_LIFE: Duration = Duration::from_secs(5 * 60);
const CODE: usize = 6;
/// How many of them say where to dial. The relay can work these out.
const PLACE: usize = 2;
const TRIES: u8 = 3;
const INACTIVE: &str = "That code isn’t active";
const REPLY: Duration = Duration::from_secs(20);
/// How often the other computer is asked while it matters whether it is there.
pub const BEAT: Duration = Duration::from_secs(2);
/// The relay answers this by itself. Unlike a message to the other computer,
/// it costs nothing, so an idle link may stay open.
const KEEP: Duration = Duration::from_secs(10);
/// A computer that owes an answer for this long is gone.
pub const GONE: Duration = Duration::from_secs(6);
const NAME: usize = 40;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Range {
    min: u16,
    max: u16,
}
impl Range {
    fn agree(self, other: Self) -> Result<u16> {
        ensure!(
            other.max >= self.min,
            "The other computer needs a newer Selecta. Update it and try again"
        );
        ensure!(
            other.min <= self.max,
            "This computer needs a newer Selecta. Update it and try again"
        );
        Ok(self.max.min(other.max))
    }
}
#[derive(Serialize, Deserialize)]
struct Hello {
    #[serde(flatten)]
    wire: Range,
    name: String,
}
fn named(name: &str) -> String {
    let name = label(name, NAME);
    if name.is_empty() {
        "Computer".into()
    } else {
        name
    }
}

/// The connection failed, with the reason to show. Trying again may help,
/// unless the other computer isn't there. Then it dials when it is.
#[derive(Debug)]
pub struct Cut(String, pub bool);
impl std::fmt::Display for Cut {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Cut {}
fn cut() -> Cut {
    Cut(
        "The connection to the other computer was lost".into(),
        false,
    )
}

fn derive(purpose: &str, part: &str, shared: &[u8]) -> [u8; 32] {
    Sha256::new()
        .chain_update(format!("selecta/computers/{purpose}/{part}/v1\0"))
        .chain_update(shared)
        .finalize()
        .into()
}

/// Everything the relay and both ends need, from one shared value.
struct Address {
    admission: Cookie,
    key: [u8; 32],
    owner: String,
}
impl Address {
    fn new(purpose: &str, shared: &[u8]) -> Self {
        let derive = |part| derive(purpose, part, shared);
        let mut admission = Cookie::default();
        admission.copy_from_slice(&derive("route")[..16]);
        Self {
            admission,
            key: derive("key"),
            owner: hex::encode(derive("owner")),
        }
    }
    /// Where the computer that showed the code answers, or the other one.
    fn link(secret: &Secret, showed: bool) -> Self {
        Self::new(if showed { "showed" } else { "typed" }, secret)
    }
    fn pair(code: &str) -> Self {
        Self::new("pair", &code.as_bytes()[..PLACE])
    }
    fn browser(code: &str) -> Self {
        Self::new("browser", &code.as_bytes()[..PLACE])
    }
    fn dial(&self, missing: &str) -> Result<Socket> {
        edge::guest(&edge::lookup(self.admission)).map_err(|e| {
            let absent = e.is::<edge::Missing>();
            let why = if absent {
                missing.into()
            } else {
                e.to_string()
            };
            Cut(why, absent).into()
        })
    }
}

/// One proven, encrypted connection. A message is JSON plus optional bytes.
pub struct Link {
    ws: Socket,
    cipher: Cipher,
    /// When the relay last said something, and was last asked to.
    heard: Instant,
    kept: Instant,
    /// The name the other computer gave.
    pub peer: String,
}
impl Link {
    /// `showed` is this computer's own end, here and in `serve`. `peer` names
    /// the other computer while it is offline.
    pub fn dial(secret: &Secret, showed: bool, name: &str, peer: &str) -> Result<Self> {
        let there = Address::link(secret, !showed);
        let ws = there.dial(&format!("{peer} is offline"))?;
        Self::open(ws, false, there.key, name)
    }
    fn open(mut ws: Socket, host: bool, key: [u8; 32], name: &str) -> Result<Self> {
        let (cipher, _) = prove(&mut ws, host, &[key]).map_err(|_| cut())?;
        Self::greet(ws, cipher, name)
    }
    fn greet(mut ws: Socket, mut cipher: Cipher, name: &str) -> Result<Self> {
        let hello = (|| -> Result<_> {
            let mine = serde_json::to_vec(&Hello {
                wire: WIRE,
                name: named(name),
            })?;
            ws.send(cipher.seal(&mine)?)?;
            let theirs = cipher.open(ws.read()?)?;
            Ok(serde_json::from_slice::<Hello>(&theirs)?)
        })()
        .map_err(|_| cut())?;
        WIRE.agree(hello.wire)?;
        edge::poll(&ws)?;
        Ok(Self {
            ws,
            cipher,
            heard: Instant::now(),
            kept: Instant::now(),
            peer: named(&hello.name),
        })
    }
    pub fn send(&mut self, message: &impl Serialize, bytes: &[u8]) -> Result<()> {
        let sealed = seal(&mut self.cipher, &serde_json::to_vec(message)?, bytes)?;
        self.ws.send(sealed).map_err(|_| cut().into())
    }
    /// Whether an idle link is still open. The other computer closes it as it
    /// goes. One that lost its network shows only when it is asked.
    pub fn idle(&mut self) -> Result<()> {
        match self.ws.read() {
            Ok(Message::Text(_) | Message::Ping(_) | Message::Pong(_)) => {
                self.heard = Instant::now();
            }
            Err(Error::Io(e))
                if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            _ => return Err(cut().into()),
        }
        self.keep()
    }
    fn keep(&mut self) -> Result<()> {
        ensure!(self.heard.elapsed() < 3 * KEEP, cut());
        if self.kept.elapsed() >= KEEP {
            self.kept = Instant::now();
            self.ws.send(Message::text("ping")).map_err(|_| cut())?;
        }
        Ok(())
    }
    /// Wait for the next message, without a limit as long as the relay is
    /// there. `current` is asked several times a second.
    pub fn receive<T: DeserializeOwned>(
        &mut self,
        limit: Option<Duration>,
        current: &dyn Fn() -> bool,
    ) -> Result<(T, Vec<u8>)> {
        let started = Instant::now();
        loop {
            ensure!(current(), "Stopped");
            match self.ws.read() {
                Ok(packet) => {
                    let packet = match packet {
                        Message::Text(_) | Message::Ping(_) | Message::Pong(_) => {
                            self.heard = Instant::now();
                            continue;
                        }
                        Message::Close(_) => return Err(cut().into()),
                        packet => self.cipher.open(packet).map_err(|_| cut())?,
                    };
                    let (json, bytes) = split(&packet)?;
                    // A busy link can receive replies for minutes without
                    // ever needing to send a separate keepalive.
                    self.heard = Instant::now();
                    return Ok((serde_json::from_slice(json)?, bytes.to_vec()));
                }
                Err(Error::Io(e))
                    if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
                {
                    match limit {
                        Some(limit) if started.elapsed() >= limit => return Err(cut().into()),
                        Some(_) => {}
                        None => self.keep()?,
                    }
                }
                Err(_) => return Err(cut().into()),
            }
        }
    }
    /// Answer requests in order until either side leaves or `closed` is set.
    fn answer(mut self, closed: &AtomicBool, mut answer: Answer) -> Result<()> {
        let open = || !closed.load(Ordering::Acquire);
        loop {
            let (request, _) = self.receive(None, &open)?;
            let (reply, bytes) = answer(request);
            self.send(&reply, &bytes)?;
        }
    }
}

fn seal(cipher: &mut Cipher, json: &[u8], bytes: &[u8]) -> Result<Message> {
    let mut packet = Vec::with_capacity(4 + json.len() + bytes.len());
    packet.extend((json.len() as u32).to_le_bytes());
    packet.extend(json);
    packet.extend(bytes);
    cipher.seal(&packet)
}
fn split(packet: &[u8]) -> Result<(&[u8], &[u8])> {
    let (size, rest) = packet
        .split_first_chunk::<4>()
        .context("Incomplete message")?;
    rest.split_at_checked(u32::from_le_bytes(*size) as usize)
        .context("Incomplete message")
}

impl Drop for Link {
    fn drop(&mut self) {
        let _ = self.ws.close(None);
    }
}

/// Turns one request into its reply. Each connection has its own.
pub type Answer = Box<dyn FnMut(Value) -> (Value, Vec<u8>)>;

/// Dropping this withdraws the address and closes its open connections.
pub struct Serving {
    _door: Registration,
    closed: Arc<AtomicBool>,
}
impl Drop for Serving {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Release);
    }
}
/// Answer one linked computer. The address may start offline. `opened` runs
/// each time the relay has it, at the start and after a lost connection.
pub fn serve(
    secret: &Secret,
    showed: bool,
    name: &str,
    answers: impl Fn() -> Answer + Send + Sync + 'static,
    opened: impl Fn() + Send + 'static,
) -> Result<Serving> {
    let address = Address::link(secret, showed);
    let closed = Arc::new(AtomicBool::new(false));
    let (key, name, answers, stop) = (
        address.key,
        name.to_owned(),
        Arc::new(answers),
        closed.clone(),
    );
    let mut door = Listener::later(address.admission, address.owner);
    door.opened = Box::new(opened);
    let door = door.listen(move |ws, _| {
        if let Ok(link) = Link::open(ws, true, key, &name) {
            let _ = link.answer(&stop, answers());
        }
    })?;
    Ok(Serving {
        _door: door,
        closed,
    })
}

/// Agree fresh keys over a short code (CPace on ristretto255): the cipher for
/// the rest of this connection and the lasting secret. With another code
/// neither end can read the other. Whoever sits in between, the relay
/// included, gets one guess at the code for each try and learns nothing to
/// test guesses with later.
fn agree(ws: &mut Socket, code: &str, host: bool) -> Result<(Cipher, Secret)> {
    agree_at(ws, code, host, Address::pair(code))
}
fn agree_at(ws: &mut Socket, code: &str, host: bool, address: Address) -> Result<(Cipher, Secret)> {
    let (mut cipher, _) = prove(ws, host, &[address.key])?;
    let swap = Exchange::new(code);
    ws.send(cipher.seal(&swap.sent.to_bytes())?)?;
    let remote = cipher.open(ws.read()?)?;
    let secret = swap.finish(&mut cipher, &remote, host)?;
    Ok((cipher, secret))
}
/// The same exchange for a socket and a page that supplies frames one at a time.
struct Exchange {
    own: Scalar,
    sent: CompressedRistretto,
}
impl Exchange {
    fn new(code: &str) -> Self {
        let base = Sha512::digest(format!("selecta/computers/code/v1\0{code}"));
        let own = Scalar::from_bytes_mod_order_wide(&random());
        let sent = (RistrettoPoint::from_uniform_bytes(&base.into()) * own).compress();
        Self { own, sent }
    }
    fn finish(self, cipher: &mut Cipher, remote: &[u8], host: bool) -> Result<Secret> {
        let theirs = CompressedRistretto::from_slice(remote)?;
        // The neutral point would give everyone the same key.
        let point = theirs.decompress().filter(|p| !p.is_identity());
        let shared = (point.context("Invalid key")? * self.own).compress();
        let [a, b] = if host {
            [self.sent, theirs]
        } else {
            [theirs, self.sent]
        };
        let shared = [a, b, shared].map(|p| p.to_bytes()).concat();
        cipher.rekey(derive("agreed", "key", &shared));
        Ok(derive("agreed", "secret", &shared))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Pair {
    /// The owner hasn't answered yet.
    Wait,
    Refused,
    Allowed,
    Stored,
    Done,
    #[serde(other)]
    Unknown,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Pairing {
    Waiting,
    /// Show this name. Nothing is shared before `Offer::decide(true)`.
    Asking {
        name: String,
    },
    Paired {
        name: String,
    },
    /// Only the already approved browser socket can read.
    Sharing {
        name: String,
    },
    Ended,
    Refused,
    Expired,
    Failed {
        reason: String,
    },
}
/// The code one computer shows and the other types. It works once, and a few
/// wrong ones end it.
pub struct Offer {
    pub code: String,
    until: Instant,
    state: Arc<Mutex<Pairing>>,
    decision: Sender<bool>,
    stopped: Arc<AtomicBool>,
    /// The door closes with the offer or when the code runs out.
    _open: Sender<()>,
}
impl Drop for Offer {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
    }
}
impl Offer {
    /// `keep` stores the other computer's name and secret on this one.
    pub fn open(
        name: &str,
        keep: impl Fn(&str, &Secret) -> Result<()> + Send + Sync + 'static,
    ) -> Result<Self> {
        Self::start(name, Access::Computer(Box::new(keep)))
    }
    /// Approve one browser visit. There is no reusable pairing, listener
    /// for another connection, or way for this client to ask to keep a key.
    pub fn browser(answer: impl Fn() -> Answer + Send + Sync + 'static) -> Result<Self> {
        Self::start("Selecta", Access::Browser(Box::new(answer)))
    }
    fn start(name: &str, access: Access) -> Result<Self> {
        // ponytail: another code at the same place, 1 in 1024 while someone
        // else links, fails here. The next click gets another one.
        let code = edge::spell(u128::from_be_bytes(random()), CODE);
        let until = Instant::now() + CODE_LIFE;
        let state = Arc::new(Mutex::new(Pairing::Waiting));
        let (decision, decided) = bounded(1);
        let stopped = Arc::new(AtomicBool::new(false));
        let address = access.address(&code);
        let host = Arc::new(Host {
            name: name.to_owned(),
            code: code.clone(),
            until,
            tries: Mutex::new(0),
            used: AtomicBool::new(false),
            state: state.clone(),
            decided,
            access,
            stopped: stopped.clone(),
        });
        let door = Listener::register(address.admission)?.listen(move |ws, _| host.accept(ws))?;
        let (open, ended) = bounded::<()>(0);
        thread::Builder::new()
            .name("pairing-code".into())
            .spawn(move || {
                let _ = ended.recv_timeout(CODE_LIFE);
                drop(door);
            })?;
        Ok(Self {
            code,
            until,
            state,
            decision,
            stopped,
            _open: open,
        })
    }
    pub fn state(&self) -> Pairing {
        let mut state = self.state.lock();
        if matches!(*state, Pairing::Waiting) && Instant::now() >= self.until {
            *state = Pairing::Expired;
        }
        state.clone()
    }
    pub fn seconds_left(&self) -> u64 {
        self.until
            .saturating_duration_since(Instant::now())
            .as_secs()
    }
    /// The owner's answer to the name in `Pairing::Asking`.
    pub fn decide(&self, accept: bool) -> Result<()> {
        ensure!(
            matches!(self.state(), Pairing::Asking { .. }),
            "No computer is waiting. Make a new code"
        );
        self.decision
            .try_send(accept)
            .map_err(|_| anyhow!("Already answered"))
    }
}
type Keep = dyn Fn(&str, &Secret) -> Result<()> + Send + Sync;
enum Access {
    Computer(Box<Keep>),
    Browser(Box<dyn Fn() -> Answer + Send + Sync>),
}
impl Access {
    fn address(&self, code: &str) -> Address {
        match self {
            Self::Computer(_) => Address::pair(code),
            Self::Browser(_) => Address::browser(code),
        }
    }
}
/// The side that shows the code.
struct Host {
    name: String,
    code: String,
    until: Instant,
    tries: Mutex<u8>,
    used: AtomicBool,
    state: Arc<Mutex<Pairing>>,
    decided: Receiver<bool>,
    access: Access,
    stopped: Arc<AtomicBool>,
}
impl Host {
    /// Only a computer with the right code gets past this, or learns a name.
    fn check(&self, mut ws: Socket) -> Result<(Link, Secret)> {
        let live = || {
            Instant::now() < self.until
                && !self.used.load(Ordering::Acquire)
                && !self.stopped.load(Ordering::Acquire)
        };
        {
            // Every connection is one guess, whether or not its result comes.
            let mut tries = self.tries.lock();
            ensure!(live() && *tries < TRIES, INACTIVE);
            *tries += 1;
        }
        let found = agree_at(&mut ws, &self.code, true, self.access.address(&self.code))
            .and_then(|(cipher, secret)| Ok((Link::greet(ws, cipher, &self.name)?, secret)));
        if found.is_ok() {
            ensure!(live() && !self.used.swap(true, Ordering::AcqRel), INACTIVE);
        } else if *self.tries.lock() == TRIES && !self.used.swap(true, Ordering::AcqRel) {
            *self.state.lock() = Pairing::Failed {
                reason: "Too many wrong codes".into(),
            };
        }
        found
    }
    fn accept(&self, ws: Socket) {
        let Ok((link, secret)) = self.check(ws) else {
            return;
        };
        *self.state.lock() = Pairing::Asking {
            name: link.peer.clone(),
        };
        let end = self
            .settle(link, secret)
            .unwrap_or_else(|e| Pairing::Failed {
                reason: e.to_string(),
            });
        *self.state.lock() = end;
    }
    fn settle(&self, mut link: Link, secret: Secret) -> Result<Pairing> {
        loop {
            let left = self.until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(Pairing::Expired);
            }
            match self.decided.recv_timeout(left.min(Duration::from_secs(5))) {
                Ok(true) => break,
                Ok(false) => {
                    link.send(&Pair::Refused, &[])?;
                    return Ok(Pairing::Refused);
                }
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => link.send(&Pair::Wait, &[])?,
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => bail!("Stopped"),
            }
        }
        ensure!(
            Instant::now() < self.until && !self.stopped.load(Ordering::Acquire),
            INACTIVE
        );
        link.send(&Pair::Allowed, &[])?;
        let Access::Computer(keep) = &self.access else {
            return self.visit(link);
        };
        let (Pair::Stored, _) = link.receive(Some(REPLY), &|| true)? else {
            bail!("The other computer couldn’t save the pairing. Try again")
        };
        keep(&link.peer, &secret)?;
        let name = link.peer.clone();
        // Without this the other side forgets the secret. Keeping ours is
        // harmless: nobody else has it, and the owner can remove the entry.
        link.send(&Pair::Done, &[])?;
        Ok(Pairing::Paired { name })
    }
    fn visit(&self, mut link: Link) -> Result<Pairing> {
        let Access::Browser(start) = &self.access else {
            bail!("A browser code is required")
        };
        *self.state.lock() = Pairing::Sharing {
            name: link.peer.clone(),
        };
        let mut answer = start();
        let began = Instant::now();
        let open = || {
            !self.stopped.load(Ordering::Acquire)
                && began.elapsed() < Duration::from_secs(8 * 60 * 60)
        };
        while open() {
            let idle = Instant::now();
            let live = || open() && idle.elapsed() < Duration::from_secs(30 * 60);
            let Ok((request, bytes)) = link.receive::<Value>(None, &live) else {
                break;
            };
            if !bytes.is_empty() || !open() {
                break;
            }
            let (reply, bytes) = answer(request);
            // A read may have taken time. Revocation stops this reply too.
            if !open() || link.send(&reply, &bytes).is_err() {
                break;
            }
        }
        Ok(Pairing::Ended)
    }
}
/// The other side: type the code, then wait for the owner's answer. `keep`
/// stores the secret; `forget` undoes that if the pairing doesn't finish.
pub fn pair(
    code: &str,
    name: &str,
    keep: &dyn Fn(&str, &Secret) -> Result<()>,
    forget: &dyn Fn(&Secret),
    current: &dyn Fn() -> bool,
) -> Result<String> {
    let code = edge::read(code, CODE).context("Enter the six letters or numbers of the code")?;
    let code = edge::spell(code, CODE);
    let ws = Address::pair(&code).dial(INACTIVE)?;
    finish(ws, &code, name, keep, forget, current)
}
fn finish(
    mut ws: Socket,
    code: &str,
    name: &str,
    keep: &dyn Fn(&str, &Secret) -> Result<()>,
    forget: &dyn Fn(&Secret),
    current: &dyn Fn() -> bool,
) -> Result<String> {
    // Used, or ended by wrong codes.
    let (cipher, secret) = agree(&mut ws, code, false).map_err(|_| anyhow!(INACTIVE))?;
    let mut link = Link::greet(ws, cipher, name).map_err(|e| {
        if e.is::<Cut>() {
            anyhow!("Wrong code")
        } else {
            e
        }
    })?;
    loop {
        match link.receive(Some(REPLY), current)?.0 {
            Pair::Wait => {}
            Pair::Refused => bail!("The other computer refused"),
            Pair::Allowed => break,
            _ => bail!("Pairing failed. Try again"),
        }
    }
    keep(&link.peer, &secret)?;
    let finished = link
        .send(&Pair::Stored, &[])
        .and_then(|()| Ok(link.receive::<Pair>(Some(REPLY), current)?.0));
    if matches!(finished, Ok(Pair::Done)) {
        return Ok(link.peer.clone());
    }
    forget(&secret);
    bail!("Pairing didn’t finish. Make a new code and try again")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::net::{TcpListener, TcpStream};
    use tungstenite::stream::MaybeTlsStream;
    mod visits;

    /// Both ends of one lane, without a relay between them.
    fn lane() -> (Socket, Socket) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let host = thread::spawn(move || {
            let stream = MaybeTlsStream::Plain(listener.accept().unwrap().0);
            tungstenite::accept_with_config(stream, Some(crate::link::config())).unwrap()
        });
        let stream = MaybeTlsStream::Plain(TcpStream::connect(addr).unwrap());
        let guest = tungstenite::client::client_with_config(
            format!("ws://{addr}/"),
            stream,
            Some(crate::link::config()),
        )
        .unwrap()
        .0;
        (host.join().unwrap(), guest)
    }
    fn answers() -> Answer {
        Box::new(|v| (json!({"echo": v["n"]}), vec![7; BLOCK]))
    }

    #[test]
    fn a_link_answers_in_order_and_stops_when_the_computer_is_removed() -> Result<()> {
        let (host, guest) = lane();
        let closed = Arc::new(AtomicBool::new(false));
        let stop = closed.clone();
        let home = thread::spawn(move || {
            Link::open(host, true, [1; 32], "Home PC\n/")?.answer(&stop, answers())
        });
        let mut link = Link::open(guest, false, [1; 32], "")?;
        assert_eq!(link.peer, "Home PC");
        // A long transfer can run past the last relay heartbeat. Its replies
        // still keep the link alive when we stop watching the transfer.
        link.heard -= 3 * KEEP;
        assert!(link.keep().is_err());
        for n in 0..WINDOW {
            link.send(&json!({"n": n, "added later": true}), &[])?;
        }
        for n in 0..WINDOW {
            let (reply, bytes) = link.receive::<Value>(Some(REPLY), &|| true)?;
            assert_eq!(
                (reply["echo"].as_u64(), bytes.len()),
                (Some(n as u64), BLOCK)
            );
        }
        link.idle()?;
        assert!(link.receive::<Value>(Some(REPLY), &|| false).is_err());
        closed.store(true, Ordering::Release);
        assert!(home.join().unwrap().is_err());
        let lost = link.receive::<Value>(Some(REPLY), &|| true).unwrap_err();
        assert!(lost.is::<Cut>());
        Ok(())
    }

    #[test]
    fn another_secret_is_refused_and_every_use_has_its_own_address() {
        let (host, guest) = lane();
        let home = thread::spawn(move || Link::open(host, true, [1; 32], "Home").is_err());
        assert!(Link::open(guest, false, [2; 32], "Travel").is_err());
        assert!(home.join().unwrap());
        let link = Address::link(&[3; 32], true);
        for other in [
            Address::link(&[3; 32], false),
            Address::new("pair", &[3; 32]),
        ] {
            assert_ne!(link.admission, other.admission);
            assert_ne!(link.key, other.key);
        }
        assert_ne!(link.owner, hex::encode(link.key));
    }

    #[test]
    fn a_code_is_read_as_people_type_it() {
        let code = edge::spell(u128::from_be_bytes(random()), CODE);
        assert_eq!(
            (code.len(), edge::spell(1 << 5 | 31, 6)),
            (6, "00001Z".into())
        );
        let read = |text: &str| edge::read(text, CODE).map(|bits| edge::spell(bits, CODE));
        assert_eq!(read(&code), Some(code));
        for typed in ["k01-7qz", " KO1 7QZ ", "kOl7qz\r\n", "K-0-I-7-Q-Z"] {
            assert_eq!(read(typed).as_deref(), Some("K017QZ"), "{typed}");
        }
        for bad in ["", "K017Q", "K017QZ7", "K017QU", "K017Q!", "K017QÉ"] {
            assert_eq!(read(bad), None, "{bad}");
        }
        let none = |code| pair(code, "", &|_, _| Ok(()), &|_| {}, &|| true).unwrap_err();
        assert!(none("K017").to_string().contains("six"));
    }

    #[test]
    fn only_the_same_code_agrees_a_key_and_each_time_a_new_one() {
        // Both secrets, and whether the guest can read the host.
        let run = |a: &'static str, b| {
            let (mut host, mut guest) = lane();
            let home = thread::spawn(move || {
                let (mut cipher, secret) = agree(&mut host, a, true).unwrap();
                host.send(cipher.seal(b"name").unwrap()).unwrap();
                secret
            });
            let (mut cipher, secret) = agree(&mut guest, b, false).unwrap();
            let heard = cipher.open(guest.read().unwrap()).is_ok();
            (home.join().unwrap(), secret, heard)
        };
        let (a, b, heard) = run("K017QZ", "K017QZ");
        assert!(a == b && heard);
        assert_ne!(run("K017QZ", "K017QZ").0, a);
        let (a, b, heard) = run("K017QZ", "K017Q0");
        assert!(a != b && !heard);
        for bad in [vec![0; 32], vec![255; 32], vec![]] {
            let (mut host, mut guest) = lane();
            let home = thread::spawn(move || agree(&mut host, "K017QZ", true).is_err());
            let key = Address::pair("K017QZ").key;
            let (mut cipher, _) = prove(&mut guest, false, &[key]).unwrap();
            guest.send(cipher.seal(&bad).unwrap()).unwrap();
            assert!(home.join().unwrap());
        }
    }

    fn host(life: Duration, keep: Box<Keep>) -> (Host, Sender<bool>) {
        let (decision, decided) = bounded(1);
        let host = Host {
            name: "Home".into(),
            code: "K017QZ".into(),
            until: Instant::now() + life,
            tries: Mutex::new(0),
            used: AtomicBool::new(false),
            state: Arc::new(Mutex::new(Pairing::Waiting)),
            decided,
            access: Access::Computer(keep),
            stopped: Arc::new(AtomicBool::new(false)),
        };
        (host, decision)
    }
    /// The computer that types, with nothing to store.
    fn types(guest: Socket, code: &str) -> String {
        finish(
            guest,
            code,
            "Travel",
            &|_, _| bail!("Kept"),
            &|_| {},
            &|| true,
        )
        .unwrap_err()
        .to_string()
    }

    #[test]
    fn a_few_wrong_codes_end_the_code() {
        let (home, _decision) = host(
            Duration::from_secs(30),
            Box::new(|_, _| panic!("Nothing was allowed")),
        );
        let home = &home;
        // A hundred at once get no more than a few in a row.
        let said: Vec<_> = thread::scope(|s| {
            let guess = |n: usize| {
                let (host, mut guest) = lane();
                s.spawn(move || home.accept(host));
                s.spawn(move || {
                    if n.is_multiple_of(2) {
                        return types(guest, "K01AAA");
                    }
                    // Taking the answer and leaving is a guess too, and
                    // it doesn't tell a name.
                    let Ok((mut cipher, _)) = agree(&mut guest, "K01AAA", false) else {
                        return INACTIVE.into();
                    };
                    assert!(cipher.open(guest.read().unwrap()).is_err());
                    "Wrong code".into()
                })
            };
            let all: Vec<_> = (0..100).map(guess).collect();
            all.into_iter().map(|g| g.join().unwrap()).collect()
        });
        let count = |text: &str| said.iter().filter(|s| *s == text).count();
        assert_eq!(count("Wrong code"), TRIES as usize);
        assert_eq!(count(INACTIVE), 100 - TRIES as usize);
        let reason = "Too many wrong codes".into();
        assert_eq!(*home.state.lock(), Pairing::Failed { reason });
        // Now the right one is too late.
        let (host, guest) = lane();
        home.accept(host);
        assert_eq!(types(guest, "K017QZ"), INACTIVE);
    }

    #[test]
    fn versions_overlap_or_say_which_computer_to_update() {
        let range = |min, max| Range { min, max };
        assert_eq!(range(1, 3).agree(range(2, 5)).unwrap(), 3);
        assert_eq!(range(2, 5).agree(range(1, 3)).unwrap(), 3);
        let text = |a: Range, b| a.agree(b).unwrap_err().to_string();
        assert!(text(range(1, 1), range(2, 2)).starts_with("This computer"));
        assert!(text(range(2, 2), range(1, 1)).starts_with("The other"));
        let hello: Hello =
            serde_json::from_value(json!({"min":1,"max":2,"name":"A","new":[1]})).unwrap();
        assert_eq!(hello.wire, range(1, 2));
        assert!(matches!(
            serde_json::from_value(json!({"op":"added later","x":1})).unwrap(),
            Pair::Unknown
        ));
    }

    /// `run` answers the owner's question; both sides report what they kept.
    fn pairing(
        life: Duration,
        accept: Option<bool>,
        save: bool,
    ) -> (Pairing, Result<String>, [usize; 2]) {
        let (host, guest) = lane();
        let kept = Arc::new(Mutex::new(Vec::<Secret>::new()));
        let mine = kept.clone();
        let (home, decision) = self::host(
            life,
            Box::new(move |name, secret| {
                assert_eq!(name, "Travel");
                ensure!(save, "Disk full");
                mine.lock().push(*secret);
                Ok(())
            }),
        );
        let state = home.state.clone();
        let home = thread::spawn(move || home.accept(host));
        let travel = Mutex::new(Vec::<Secret>::new());
        let (asked, before) = (state.clone(), kept.clone());
        let owner = thread::spawn(move || {
            while *asked.lock() == Pairing::Waiting {
                thread::yield_now();
            }
            let name = "Travel".into();
            assert_eq!(*asked.lock(), Pairing::Asking { name });
            assert!(before.lock().is_empty());
            if let Some(accept) = accept {
                decision.send(accept).unwrap();
            }
            decision
        });
        let result = finish(
            guest,
            "K017QZ",
            "Travel",
            &|_, s| {
                travel.lock().push(*s);
                Ok(())
            },
            &|s| travel.lock().retain(|k| k != s),
            &|| true,
        );
        home.join().unwrap();
        owner.join().unwrap();
        let state = state.lock().clone();
        let sizes = [kept.lock().len(), travel.lock().len()];
        if sizes == [1, 1] {
            assert_eq!(*kept.lock(), *travel.lock());
        }
        (state, result, sizes)
    }

    #[test]
    fn nothing_is_shared_until_the_owner_confirms_the_name() {
        let long = Duration::from_secs(30);
        let (state, name, kept) = pairing(long, Some(true), true);
        assert_eq!(
            state,
            Pairing::Paired {
                name: "Travel".into()
            }
        );
        assert_eq!((name.unwrap().as_str(), kept), ("Home", [1, 1]));
        let (state, name, kept) = pairing(long, Some(false), true);
        assert_eq!((state, kept), (Pairing::Refused, [0, 0]));
        assert!(name.unwrap_err().to_string().contains("refused"));
        // An unanswered question ends with the code.
        let (state, name, kept) = pairing(Duration::from_secs(3), None, true);
        assert_eq!(
            (state, kept, name.is_err()),
            (Pairing::Expired, [0, 0], true)
        );
        // A failed save on one side leaves no half pairing on the other.
        let (state, name, kept) = pairing(long, Some(true), false);
        assert!(matches!(state, Pairing::Failed { .. }) && name.is_err());
        assert_eq!(kept, [0, 0]);
    }
}
