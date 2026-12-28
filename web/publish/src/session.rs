use crate::{
    Result,
    config::{Config, Target},
    flv::Flv,
    pairing::{Lease, Pairing},
    rtmp::{self, Fault, Publisher},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::{ErrorKind, Read},
    net::{Shutdown, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, TryRecvError},
    },
    thread,
    time::{Duration, Instant},
};
use tungstenite::{Error, Message, WebSocket};
use zeroize::Zeroizing;

type Socket = WebSocket<TcpStream>;
const INVALID: &str = "Unexpected publishing request.";
const CLOSED: &str = "Local connection lost.";
const TIMEOUT: &str = "The browser stopped sending data.";
const TOO_LARGE: &str = "A broadcast message exceeded the 1 MiB limit.";

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Control {
    Pair { code: Zeroizing<String> },
    Start { profile: String },
    Ping {},
    Stop {},
}

// Resolve and handshake off the WebSocket thread so that a stalled upstream
// cannot prevent a local Stop, disconnect, or heartbeat.
struct Connecting {
    cancel: Option<Arc<AtomicBool>>,
    ready: Receiver<rtmp::Result<Publisher>>,
    until: Instant,
}

impl Connecting {
    fn start(target: &Arc<Target>) -> Result<Self> {
        // At most one DNS lookup or connection attempt per configured target,
        // including an OS lookup that outlives cancellation.
        if Arc::strong_count(target) > 1 {
            return Err("The previous connection is still closing.");
        }
        let target = target.clone();
        let (tx, ready) = mpsc::sync_channel(1);
        let until = Instant::now() + Duration::from_secs(10);
        let flag = Arc::new(AtomicBool::new(false));
        let cancel = Some(flag.clone());
        thread::Builder::new()
            .spawn(move || {
                let result = Publisher::open(&target, until, flag);
                drop(target);
                let _ = tx.try_send(result);
            })
            .map_err(|_| CLOSED)?;
        Ok(Self {
            ready,
            cancel,
            until,
        })
    }

    fn poll(&mut self) -> Result<Option<Publisher>> {
        match self.ready.try_recv() {
            Ok(Ok(publisher)) => {
                self.cancel.take();
                Ok(Some(publisher))
            }
            Ok(Err(error)) => Err(error.message()),
            Err(TryRecvError::Empty) if Instant::now() < self.until => Ok(None),
            Err(_) => Err("The streaming server did not respond in time."),
        }
    }
}

impl Drop for Connecting {
    fn drop(&mut self) {
        if let Some(cancel) = &self.cancel {
            cancel.store(true, Ordering::Release);
        }
    }
}

enum Broadcast {
    Idle,
    Connecting(Connecting),
    Sending {
        publisher: Publisher,
        flv: Flv,
        last: Instant,
    },
}

impl Broadcast {
    fn poll(&mut self, socket: &mut Socket) -> Result<()> {
        match self {
            Self::Connecting(attempt) => {
                if let Some(publisher) = attempt.poll()? {
                    *self = Self::Sending {
                        publisher,
                        flv: Flv::default(),
                        last: Instant::now(),
                    };
                    send(socket, json!({"type":"ready"}))?;
                }
            }
            Self::Sending {
                publisher, last, ..
            } => {
                if last.elapsed() > Duration::from_secs(15) {
                    return Err(TIMEOUT);
                }
                publisher.poll().map_err(Fault::message)?;
            }
            Self::Idle => {}
        }
        Ok(())
    }

    fn media(&mut self, socket: &mut Socket, bytes: &[u8]) -> Result<()> {
        let Self::Sending {
            publisher,
            flv,
            last,
        } = self
        else {
            return Err(INVALID);
        };
        if flv.feed(bytes, |k, t, b| publisher.write(k, t, b))? {
            send(socket, json!({"type":"live"}))?;
        }
        *last = Instant::now();
        Ok(())
    }

    fn stop(&mut self) -> Result<()> {
        match std::mem::replace(self, Self::Idle) {
            Self::Sending { publisher, flv, .. } => {
                if !flv.complete() {
                    return Err("The final media packet was incomplete.");
                }
                publisher.stop().map_err(Fault::message)
            }
            Self::Connecting(_) => Ok(()),
            Self::Idle => Err(INVALID),
        }
    }
}

struct Session<'a> {
    config: &'a Config,
    pairing: &'a Pairing,
    broadcast: Broadcast,
    lease: Option<Lease<'a>>,
}

impl Session<'_> {
    fn control(&mut self, socket: &mut Socket, text: &str) -> Result<()> {
        if text.len() > 1024 {
            return Err(INVALID);
        }
        let request: Control = serde_json::from_str(text).map_err(|_| INVALID)?;
        match request {
            Control::Pair { code } if self.lease.is_none() => {
                self.lease = Some(self.pairing.claim(&code, Instant::now())?);
                let profiles: Vec<_> = self
                    .config
                    .profiles
                    .iter()
                    .map(|p| json!({"name": p.name, "service": p.service}))
                    .collect();
                send(socket, json!({"type":"paired", "profiles":profiles}))
            }
            _ if self.lease.is_none() => Err("Pair with Selecta Publisher first."),
            Control::Ping {} => send(socket, json!({"type":"pong"})),
            Control::Start { profile } if matches!(self.broadcast, Broadcast::Idle) => {
                let target = self
                    .config
                    .profiles
                    .iter()
                    .find(|p| p.name == profile)
                    .ok_or(INVALID)?;
                self.broadcast = Broadcast::Connecting(Connecting::start(target)?);
                Ok(())
            }
            Control::Stop {} => {
                self.broadcast.stop()?;
                send(socket, json!({"type":"stopped"}))
            }
            _ => Err(INVALID),
        }
    }

    fn listen(&mut self, socket: &mut Socket) -> Result<()> {
        let mut last = Instant::now();
        loop {
            let timeout = if self.lease.is_some() { 35 } else { 8 };
            if last.elapsed() > Duration::from_secs(timeout) {
                return Err(TIMEOUT);
            }
            self.broadcast.poll(socket)?;
            match socket.read() {
                Ok(Message::Close(_)) | Err(Error::ConnectionClosed) => return Ok(()),
                Ok(Message::Text(text)) => self.control(socket, &text)?,
                Ok(Message::Binary(bytes)) => self.broadcast.media(socket, &bytes)?,
                Ok(Message::Ping(_) | Message::Pong(_)) => continue,
                Err(Error::Capacity(_)) => return Err(TOO_LARGE),
                Err(Error::Io(e))
                    if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
                {
                    continue;
                }
                _ => return Err(INVALID),
            }
            last = Instant::now();
        }
    }
}

fn send(socket: &mut Socket, value: Value) -> Result<()> {
    socket
        .send(Message::Text(value.to_string().into()))
        .map_err(|_| CLOSED)
}

pub fn run(mut socket: Socket, config: &Config, pairing: &Pairing) {
    let mut session = Session {
        config,
        pairing,
        broadcast: Broadcast::Idle,
        lease: None,
    };
    let result = session.listen(&mut socket);
    let paired = session.lease.is_some();
    drop(session);
    if let Err(message) = result {
        // Only static, locally authored messages leave the process.
        if paired {
            eprintln!("{message}");
        }
        let _ = send(&mut socket, json!({"type":"error","message":message}));
    }
    let _ = socket.close(None);
    let _ = socket.flush();
    if result == Err(TOO_LARGE) {
        finish_rejection(socket.get_mut());
    }
}

// An oversized frame is refused on its header. Closing with unread data
// can reset TCP before the browser sees the error. Half-close after sending
// it and discard a bounded amount of in-flight input without parsing it.
fn finish_rejection(socket: &mut TcpStream) {
    let _ = socket.shutdown(Shutdown::Write);
    let until = Instant::now() + Duration::from_millis(125);
    let mut scratch = [0u8; 16384];
    for _ in 0..128 {
        let Some(left) = until.checked_duration_since(Instant::now()) else {
            break;
        };
        if socket.set_read_timeout(Some(left)).is_err() {
            break;
        }
        if !matches!(socket.read(&mut scratch), Ok(n) if n > 0) {
            break;
        }
    }
}
