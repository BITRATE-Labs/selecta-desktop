//! Discord desktop RPC. No OAuth scopes, bot connection or network fallback.
use super::{Activity, Duration, Instant, Result, Value, ensure, json};
use std::{
    fs::File,
    io::{Read, Write},
};

const MAX_FRAME: usize = 64 * 1024;
const TIMEOUT: Duration = Duration::from_secs(8);
const RETRY: Duration = Duration::from_secs(15);
const INTERVAL: Duration = Duration::from_secs(6);
const HANDSHAKE: u32 = 0;
const FRAME: u32 = 1;
const PING: u32 = 3;
const PONG: u32 = 4;

struct Pipe(File);

impl Write for Pipe {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.write(bytes)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

impl Read for Pipe {
    fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::System::Pipes::PeekNamedPipe;
            // A connected, non-blocking byte pipe can return zero while idle.
            // Probe first so EOF and an empty receive queue stay distinct.
            let mut available = 0;
            // SAFETY: the pipe stays open and the sole output is a live u32.
            if unsafe {
                PeekNamedPipe(
                    self.0.as_raw_handle(),
                    std::ptr::null_mut(),
                    0,
                    std::ptr::null_mut(),
                    &mut available,
                    std::ptr::null_mut(),
                )
            } == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            if available == 0 {
                return Err(std::io::ErrorKind::WouldBlock.into());
            }
        }
        self.0.read(bytes)
    }
}

#[cfg(windows)]
fn pipe(name: &str) -> std::io::Result<Pipe> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::{
        Storage::FileSystem::SECURITY_IDENTIFICATION,
        System::Pipes::{PIPE_NOWAIT, SetNamedPipeHandleState},
    };
    let file = File::options()
        .read(true)
        .write(true)
        .security_qos_flags(SECURITY_IDENTIFICATION)
        .open(name)?;
    // SAFETY: the owned handle and mode outlive this call. This worker is the
    // only reader. An absent or suspended Discord must never stall a clear.
    if unsafe {
        SetNamedPipeHandleState(
            file.as_raw_handle(),
            &PIPE_NOWAIT,
            std::ptr::null(),
            std::ptr::null(),
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error());
    }
    Ok(Pipe(file))
}

#[cfg(windows)]
fn connect() -> Result<Pipe> {
    for index in 0..10 {
        if let Ok(file) = pipe(&format!(r"\\.\pipe\discord-ipc-{index}")) {
            return Ok(file);
        }
    }
    anyhow::bail!("Discord is closed")
}

#[cfg(not(windows))]
fn connect() -> Result<Pipe> {
    anyhow::bail!("Discord activity requires Windows")
}

fn send(output: &mut impl Write, op: u32, body: &[u8]) -> Result<()> {
    ensure!(body.len() <= MAX_FRAME, "Oversize Discord message");
    let mut bytes = Vec::with_capacity(body.len() + 8);
    bytes.extend(op.to_le_bytes());
    bytes.extend((body.len() as u32).to_le_bytes());
    bytes.extend(body);
    output.write_all(&bytes)?;
    Ok(())
}

fn next(buffer: &mut Vec<u8>) -> Result<Option<(u32, Vec<u8>)>> {
    if buffer.len() < 8 {
        return Ok(None);
    }
    let op = u32::from_le_bytes(buffer[..4].try_into()?);
    let len = u32::from_le_bytes(buffer[4..8].try_into()?) as usize;
    ensure!(len <= MAX_FRAME, "Oversize Discord reply");
    if buffer.len() < len + 8 {
        return Ok(None);
    }
    let body = buffer[8..8 + len].to_vec();
    buffer.drain(..8 + len);
    Ok(Some((op, body)))
}

fn line(s: &str) -> String {
    let plain = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let text: String = plain.chars().filter(|c| !c.is_control()).collect();
    if text.len() <= 128 {
        text
    } else {
        format!("{}…", &text[..text.floor_char_boundary(125)])
    }
}

fn activity(a: &Activity) -> Value {
    let room = line(&format!("DJing in {}", a.room));
    let mut result = json!({
        "type": 0,
        "details": room,
        "buttons":[{"label":"Join room", "url":format!("https://selecta.basicbit.net/#listen={}",a.public_id)}]
    });
    if let Some(track) = &a.track {
        let title = line(track);
        if title.chars().count() > 1 {
            result["state"] = Value::String(title);
        }
    }
    result
}

fn set_activity(output: &mut impl Write, nonce: u64, a: Option<&Activity>) -> Result<()> {
    let request = json!({"cmd":"SET_ACTIVITY","args":{"pid":std::process::id(),"activity":a.map(activity)},"nonce":nonce.to_string()});
    send(output, FRAME, &serde_json::to_vec(&request)?)
}

struct Session<T> {
    pipe: T,
    buffer: Vec<u8>,
    ready: bool,
    nonce: u64,
    waiting: Option<Instant>,
    last: Option<(Activity, Instant)>,
}

impl<T: Read + Write> Session<T> {
    fn open(mut pipe: T, id: &str, now: Instant) -> Result<Self> {
        send(
            &mut pipe,
            HANDSHAKE,
            &serde_json::to_vec(&json!({"v":1,"client_id":id}))?,
        )?;
        Ok(Self {
            pipe,
            buffer: vec![],
            ready: false,
            nonce: 0,
            waiting: Some(now),
            last: None,
        })
    }
    fn receive(&mut self, op: u32, bytes: &[u8]) -> Result<()> {
        if op == PING {
            return send(&mut self.pipe, PONG, bytes);
        }
        ensure!(op == FRAME, "Discord closed");
        let msg: Value = serde_json::from_slice(bytes)?;
        ensure!(msg["evt"] != "ERROR", "Discord refused the activity");
        if !self.ready && msg["evt"] == "READY" && msg["cmd"] == "DISPATCH" {
            self.ready = true;
            self.waiting = None;
        } else if self.ready
            && msg["cmd"] == "SET_ACTIVITY"
            && let Some(id) = msg["nonce"].as_str()
            && matches!(id.as_bytes(), [b'1'..=b'9', ..])
            && id.parse::<u64>() == Ok(self.nonce)
        {
            self.waiting = None;
        }
        Ok(())
    }
    fn poll(&mut self, now: Instant) -> Result<()> {
        let mut block = [0u8; 4096];
        for _ in 0..18 {
            match self.pipe.read(&mut block) {
                Ok(0) => anyhow::bail!("Discord closed"),
                Ok(n) => self.buffer.extend_from_slice(&block[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(e) => return Err(e.into()),
            }
            while let Some((op, body)) = next(&mut self.buffer)? {
                self.receive(op, &body)?;
            }
        }
        ensure!(
            !self
                .waiting
                .is_some_and(|t| now.duration_since(t) >= TIMEOUT),
            "Discord did not answer"
        );
        Ok(())
    }
    fn update(&mut self, a: Activity, now: Instant) -> Result<&'static str> {
        self.poll(now)?;
        if !self.ready {
            return Ok("connecting");
        }
        if let Some((last, at)) = &self.last {
            let redact = last.track.is_some() && a.track.is_none();
            if last == &a
                || (!redact && last.public_id == a.public_id && now.duration_since(*at) < INTERVAL)
            {
                return Ok(if self.waiting.is_none() {
                    "live"
                } else {
                    "connecting"
                });
            }
        }
        self.nonce += 1;
        set_activity(&mut self.pipe, self.nonce, Some(&a))?;
        self.last = Some((a, now));
        // A new title must not reset the timeout on an unresponsive pipe.
        self.waiting.get_or_insert(now);
        Ok("connecting")
    }
    fn clear(&mut self) {
        if self.last.take().is_some() {
            let _ = set_activity(&mut self.pipe, self.nonce + 1, None);
        }
    }
}

#[derive(Default)]
pub(super) struct Client {
    session: Option<Session<Pipe>>,
    retry: Option<Instant>,
}
impl Client {
    pub(super) fn clear(&mut self) {
        if let Some(mut session) = self.session.take() {
            session.clear();
        }
        self.retry = None;
    }
    pub(super) fn update(
        &mut self,
        id: &str,
        activity: Option<Activity>,
        now: Instant,
    ) -> &'static str {
        let Some(activity) = activity else {
            self.clear();
            return "idle";
        };
        if self.retry.is_some_and(|at| now < at) {
            return "offline";
        }
        let result = self.update_while_active(id, activity, now);
        result.unwrap_or_else(|_| {
            self.clear();
            self.retry = Some(now + RETRY);
            "offline"
        })
    }
    fn update_while_active(
        &mut self,
        id: &str,
        activity: Activity,
        now: Instant,
    ) -> Result<&'static str> {
        let session = match &mut self.session {
            Some(session) => session,
            None => self.session.insert(Session::open(connect()?, id, now)?),
        };
        session.update(activity, now)
    }
}

#[cfg(test)]
mod tests;
