//! An encrypted request link between two computers of one owner. It uses the
//! room relay as it is, on addresses of its own, and never enters a room. The
//! relay learns a one-way address, never a code, a secret or a request.
use super::edge::{self, Listener, Registration, Socket};
use super::*;
use crate::link::{Cipher, prove};
use serde::de::DeserializeOwned;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::ErrorKind;
use tungstenite::{Error, Message};

/// Held by one pair of computers. Never log it.
pub type Secret = [u8; 32];
/// The largest piece of a file in one message.
pub const BLOCK: usize = 256 * 1024;
/// The relay has no flow control, so the reader bounds what may be on its way.
pub const WINDOW: usize = 4;

/// The library protocol, apart from the room version. Raise `max` for an
/// addition the other computer may ignore, and `min` only when it can't.
const WIRE: Range = Range { min: 1, max: 1 };
const CODE_LIFE: Duration = Duration::from_secs(5 * 60);
const REPLY: Duration = Duration::from_secs(20);
/// A reader that asks nothing for this long is gone. It dials again.
const IDLE: Duration = Duration::from_secs(60);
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

/// The connection failed, with the reason to show. Trying again may help.
#[derive(Debug)]
pub struct Cut(String);
impl std::fmt::Display for Cut {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Cut {}
fn cut() -> Cut {
    Cut("The connection to the other computer was lost".into())
}

/// Everything the relay and both ends need, from one shared value.
struct Address {
    admission: Cookie,
    key: [u8; 32],
    owner: String,
}
impl Address {
    fn new(purpose: &str, shared: &[u8]) -> Self {
        let derive = |part: &str| -> [u8; 32] {
            Sha256::new()
                .chain_update(format!("selecta/computers/{purpose}/{part}/v1\0"))
                .chain_update(shared)
                .finalize()
                .into()
        };
        let mut admission = Cookie::default();
        admission.copy_from_slice(&derive("route")[..16]);
        Self {
            admission,
            key: derive("key"),
            owner: hex::encode(derive("owner")),
        }
    }
    fn link(secret: &Secret) -> Self {
        Self::new("link", secret)
    }
    fn pair(ticket: Cookie) -> Self {
        Self::new("pair", &ticket)
    }
    fn dial(&self, name: &str, missing: &'static str) -> Result<Link> {
        let ws = edge::guest(&edge::lookup(self.admission)).map_err(|e| {
            Cut(if e.is::<edge::Missing>() {
                missing.into()
            } else {
                e.to_string()
            })
        })?;
        Link::open(ws, false, self.key, name)
    }
}

/// One proven, encrypted connection. A message is JSON plus optional bytes.
pub struct Link {
    ws: Socket,
    cipher: Cipher,
    /// The name the other computer gave.
    pub peer: String,
}
impl Link {
    pub fn dial(secret: &Secret, name: &str) -> Result<Self> {
        Address::link(secret).dial(
            name,
            "The other computer isn’t available. Check that Selecta is open there and that this computer wasn’t removed",
        )
    }
    fn open(mut ws: Socket, host: bool, key: [u8; 32], name: &str) -> Result<Self> {
        let (cipher, hello) = (|| -> Result<_> {
            let (mut cipher, _) = prove(&mut ws, host, &[key])?;
            let mine = serde_json::to_vec(&Hello {
                wire: WIRE,
                name: named(name),
            })?;
            ws.send(cipher.seal(&mine)?)?;
            let theirs = cipher.open(ws.read()?)?;
            Ok((cipher, serde_json::from_slice::<Hello>(&theirs)?))
        })()
        .map_err(|_| cut())?;
        WIRE.agree(hello.wire)?;
        edge::poll(&ws)?;
        Ok(Self {
            ws,
            cipher,
            peer: named(&hello.name),
        })
    }
    pub fn send(&mut self, message: &impl Serialize, bytes: &[u8]) -> Result<()> {
        let json = serde_json::to_vec(message)?;
        let mut packet = Vec::with_capacity(4 + json.len() + bytes.len());
        packet.extend((json.len() as u32).to_le_bytes());
        packet.extend(json);
        packet.extend(bytes);
        let sealed = self.cipher.seal(&packet)?;
        self.ws.send(sealed).map_err(|_| cut().into())
    }
    /// Wait for the next message. `current` is asked several times a second.
    pub fn receive<T: DeserializeOwned>(
        &mut self,
        limit: Duration,
        current: &dyn Fn() -> bool,
    ) -> Result<(T, Vec<u8>)> {
        let started = Instant::now();
        loop {
            ensure!(current(), "Stopped");
            match self.ws.read() {
                Ok(packet) => {
                    let packet = match packet {
                        Message::Ping(_) | Message::Pong(_) => continue,
                        Message::Close(_) => return Err(cut().into()),
                        packet => self.cipher.open(packet).map_err(|_| cut())?,
                    };
                    let (size, rest) = packet
                        .split_first_chunk::<4>()
                        .context("Incomplete message")?;
                    let (json, bytes) = rest
                        .split_at_checked(u32::from_le_bytes(*size) as usize)
                        .context("Incomplete message")?;
                    return Ok((serde_json::from_slice(json)?, bytes.to_vec()));
                }
                Err(Error::Io(e))
                    if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
                {
                    if started.elapsed() >= limit {
                        return Err(cut().into());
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
            let (request, _) = self.receive(IDLE, &open)?;
            let (reply, bytes) = answer(request);
            // Reading a file takes a while. Nothing leaves after a removal.
            ensure!(open(), "Stopped");
            self.send(&reply, &bytes)?;
        }
    }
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
/// Keep one paired computer's address open. It may start offline.
pub fn serve(
    secret: &Secret,
    name: &str,
    answers: impl Fn() -> Answer + Send + Sync + 'static,
) -> Result<Serving> {
    let address = Address::link(secret);
    let closed = Arc::new(AtomicBool::new(false));
    let (key, name, answers, stop) = (
        address.key,
        name.to_owned(),
        Arc::new(answers),
        closed.clone(),
    );
    let door = Listener::later(address.admission, address.owner).listen(move |ws, _| {
        if let Ok(link) = Link::open(ws, true, key, &name) {
            let _ = link.answer(&stop, answers());
        }
    })?;
    Ok(Serving {
        _door: door,
        closed,
    })
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Pair {
    /// The owner hasn't answered yet.
    Wait,
    Refused,
    Secret {
        secret: String,
    },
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
    Refused,
    Expired,
    Failed {
        reason: String,
    },
}
/// A code shown on the computer that has the music. It works once.
pub struct Offer {
    pub code: String,
    until: Instant,
    state: Arc<Mutex<Pairing>>,
    decision: Sender<bool>,
    /// The door closes with the offer or when the code runs out.
    _open: Sender<()>,
}
impl Offer {
    /// `keep` stores the other computer's name and secret on this one.
    pub fn open(
        name: &str,
        keep: impl Fn(&str, &Secret) -> Result<()> + Send + Sync + 'static,
    ) -> Result<Self> {
        Self::lasting(name, CODE_LIFE, keep)
    }
    fn lasting(
        name: &str,
        life: Duration,
        keep: impl Fn(&str, &Secret) -> Result<()> + Send + Sync + 'static,
    ) -> Result<Self> {
        let ticket = edge::ticket();
        let address = Address::pair(ticket);
        let until = Instant::now() + life;
        let state = Arc::new(Mutex::new(Pairing::Waiting));
        let (decision, decided) = bounded(1);
        let host = Arc::new(Host {
            name: name.to_owned(),
            key: address.key,
            until,
            used: AtomicBool::new(false),
            state: state.clone(),
            decided,
            keep: Box::new(keep),
        });
        let door = Listener::register(address.admission)?.listen(move |ws, _| host.accept(ws))?;
        let (open, ended) = bounded::<()>(0);
        thread::Builder::new()
            .name("pairing-code".into())
            .spawn(move || {
                let _ = ended.recv_timeout(life);
                drop(door);
            })?;
        Ok(Self {
            code: edge::code(ticket),
            until,
            state,
            decision,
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
/// The home side of one code.
struct Host {
    name: String,
    key: [u8; 32],
    until: Instant,
    used: AtomicBool,
    state: Arc<Mutex<Pairing>>,
    decided: Receiver<bool>,
    keep: Box<Keep>,
}
impl Host {
    fn accept(&self, ws: Socket) {
        // Only a computer that knows the code gets past `open`.
        let live = || Instant::now() < self.until;
        let Some(link) = live()
            .then(|| Link::open(ws, true, self.key, &self.name).ok())
            .flatten()
            .filter(|_| live() && !self.used.swap(true, Ordering::AcqRel))
        else {
            return;
        };
        *self.state.lock() = Pairing::Asking {
            name: link.peer.clone(),
        };
        let end = self.settle(link).unwrap_or_else(|e| Pairing::Failed {
            reason: e.to_string(),
        });
        *self.state.lock() = end;
    }
    fn settle(&self, mut link: Link) -> Result<Pairing> {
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
        let secret: Secret = random();
        link.send(
            &Pair::Secret {
                secret: hex::encode(secret),
            },
            &[],
        )?;
        let (Pair::Stored, _) = link.receive(REPLY, &|| true)? else {
            bail!("The other computer couldn’t save the pairing. Try again")
        };
        (self.keep)(&link.peer, &secret)?;
        let name = link.peer.clone();
        // Without this the other side forgets the secret. Keeping ours is
        // harmless: nobody else has it, and the owner can remove the entry.
        link.send(&Pair::Done, &[])?;
        Ok(Pairing::Paired { name })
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
    let ticket = edge::route(code)
        .map_err(|_| anyhow!("Enter all 20 characters of the pairing code"))?
        .admission;
    let mut link = Address::pair(ticket).dial(
        name,
        "That code isn’t active. Check it or make a new one on the other computer",
    )?;
    finish(&mut link, keep, forget, current)
}
fn finish(
    link: &mut Link,
    keep: &dyn Fn(&str, &Secret) -> Result<()>,
    forget: &dyn Fn(&Secret),
    current: &dyn Fn() -> bool,
) -> Result<String> {
    let secret = loop {
        match link.receive(REPLY, current)?.0 {
            Pair::Wait => {}
            Pair::Refused => bail!("The other computer refused the pairing"),
            Pair::Secret { secret } => {
                let mut bytes = Secret::default();
                hex::decode_to_slice(secret, &mut bytes).context("Pairing failed. Try again")?;
                break bytes;
            }
            _ => bail!("Pairing failed. Try again"),
        }
    };
    keep(&link.peer, &secret)?;
    let finished = link
        .send(&Pair::Stored, &[])
        .and_then(|()| Ok(link.receive::<Pair>(REPLY, current)?.0));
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
        for n in 0..WINDOW {
            link.send(&json!({"n": n, "added later": true}), &[])?;
        }
        for n in 0..WINDOW {
            let (reply, bytes) = link.receive::<Value>(REPLY, &|| true)?;
            assert_eq!(
                (reply["echo"].as_u64(), bytes.len()),
                (Some(n as u64), BLOCK)
            );
        }
        assert!(link.receive::<Value>(REPLY, &|| false).is_err());
        closed.store(true, Ordering::Release);
        assert!(home.join().unwrap().is_err());
        let lost = link.receive::<Value>(REPLY, &|| true).unwrap_err();
        assert!(lost.is::<Cut>());
        Ok(())
    }

    #[test]
    fn another_secret_is_refused_and_every_use_has_its_own_address() {
        let (host, guest) = lane();
        let home = thread::spawn(move || Link::open(host, true, [1; 32], "Home").is_err());
        assert!(Link::open(guest, false, [2; 32], "Travel").is_err());
        assert!(home.join().unwrap());
        let (link, pair) = (Address::link(&[3; 32]), Address::new("pair", &[3; 32]));
        assert_ne!(link.admission, pair.admission);
        assert_ne!(link.key, pair.key);
        assert_ne!(link.owner, hex::encode(link.key));
        // A room code never opens a pairing, or the other way around.
        let ticket = edge::ticket();
        assert_ne!(Address::pair(ticket).admission, ticket);
        assert_ne!(Address::pair(ticket).key, edge::secret(ticket));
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
        let (decision, decided) = bounded(1);
        let state = Arc::new(Mutex::new(Pairing::Waiting));
        let kept = Arc::new(Mutex::new(Vec::<Secret>::new()));
        let mine = kept.clone();
        let home = Host {
            name: "Home".into(),
            key: [4; 32],
            until: Instant::now() + life,
            used: AtomicBool::new(false),
            state: state.clone(),
            decided,
            keep: Box::new(move |name, secret| {
                assert_eq!(name, "Travel");
                ensure!(save, "Disk full");
                mine.lock().push(*secret);
                Ok(())
            }),
        };
        let home = thread::spawn(move || home.accept(host));
        let travel = Mutex::new(Vec::<Secret>::new());
        let mut link = Link::open(guest, false, [4; 32], "Travel").unwrap();
        while *state.lock() == Pairing::Waiting {
            thread::yield_now();
        }
        assert_eq!(
            *state.lock(),
            Pairing::Asking {
                name: "Travel".into()
            }
        );
        assert!(kept.lock().is_empty());
        if let Some(accept) = accept {
            decision.send(accept).unwrap();
        }
        let result = finish(
            &mut link,
            &|_, s| {
                travel.lock().push(*s);
                Ok(())
            },
            &|s| travel.lock().retain(|k| k != s),
            &|| true,
        );
        drop(link);
        home.join().unwrap();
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
