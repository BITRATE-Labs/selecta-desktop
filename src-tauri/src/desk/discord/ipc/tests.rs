use super::*;
use crate::desk::discord::Room;

#[derive(Default)]
struct Mock {
    input: Vec<u8>,
    output: Vec<u8>,
}
impl Read for Mock {
    fn read(&mut self, to: &mut [u8]) -> std::io::Result<usize> {
        if self.input.is_empty() {
            return Err(std::io::ErrorKind::WouldBlock.into());
        }
        let n = to.len().min(7).min(self.input.len());
        to[..n].copy_from_slice(&self.input[..n]);
        self.input.drain(..n);
        Ok(n)
    }
}
impl Write for Mock {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.output.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
fn example() -> Activity {
    Activity {
        room: Some(Room {
            name: "Test room".into(),
            public_id: "a".repeat(64),
        }),
        track: Some("Duo · Tune".into()),
    }
}
fn decode(bytes: &mut Vec<u8>, op: u32) -> Result<Value> {
    let (code, body) = next(bytes)?.unwrap();
    assert_eq!(code, op);
    Ok(serde_json::from_slice(&body)?)
}
const READY: &[u8] = br#"{"cmd":"DISPATCH","evt":"READY"}"#;

#[test]
fn handshake_heartbeat_visibility_and_clear() -> Result<()> {
    let now = Instant::now();
    let mut s = Session::open(Mock::default(), "example", now)?;
    assert_eq!(
        decode(&mut s.pipe.output, HANDSHAKE)?,
        json!({"client_id":"example","v":1})
    );
    let a = example();
    assert_eq!(s.update(a.clone(), now)?, "connecting");
    assert!(s.pipe.output.is_empty());
    send(&mut s.pipe.input, PING, b"12")?;
    send(&mut s.pipe.input, FRAME, READY)?;
    assert_eq!(s.update(a.clone(), now)?, "connecting");
    assert_eq!(decode(&mut s.pipe.output, PONG)?, 12);
    let msg = decode(&mut s.pipe.output, FRAME)?;
    assert_eq!(msg["cmd"], "SET_ACTIVITY");
    assert_eq!(
        msg["args"]["activity"],
        json!({"type":0,"details":"DJing in Test room","state":"Duo · Tune",
        "buttons":[{"label":"Join room","url":format!("https://selecta.basicbit.net/#listen={}","a".repeat(64))}]})
    );
    send(
        &mut s.pipe.input,
        FRAME,
        br#"{"cmd":"SET_ACTIVITY","nonce":"1"}"#,
    )?;
    assert_eq!(s.update(a.clone(), now)?, "live");
    assert_eq!(s.update(a.clone(), now + INTERVAL)?, "live");
    assert!(s.pipe.output.is_empty());
    let mut hidden = a;
    hidden.track = None;
    s.update(hidden, now + INTERVAL)?;
    assert!(
        decode(&mut s.pipe.output, FRAME)?["args"]["activity"]
            .get("state")
            .is_none()
    );
    // Out of the room, only that Selecta is open. That never waits.
    s.update(Activity::default(), now + INTERVAL)?;
    assert_eq!(
        decode(&mut s.pipe.output, FRAME)?["args"]["activity"],
        json!({"type":0})
    );
    s.clear();
    assert_eq!(
        decode(&mut s.pipe.output, FRAME)?["args"].get("activity"),
        Some(&Value::Null)
    );
    s.clear();
    assert!(s.pipe.output.is_empty());
    Ok(())
}

#[test]
fn only_the_current_activity_reply_finishes_an_update() -> Result<()> {
    let now = Instant::now();
    let mut s = Session::open(Mock::default(), "example", now)?;
    s.receive(FRAME, br#"{"cmd":"SET_ACTIVITY","nonce":"0"}"#)?;
    assert!(s.waiting.is_some());
    s.receive(FRAME, READY)?;
    s.update(example(), now)?;
    for reply in [
        READY,
        br#"{"cmd":"SET_ACTIVITY","nonce":"2"}"#,
        br#"{"cmd":"SET_ACTIVITY","nonce":1}"#,
        br#"{"cmd":"SET_ACTIVITY","nonce":"01"}"#,
        br#"{"cmd":"SET_ACTIVITY","nonce":"+1"}"#,
    ] {
        s.receive(FRAME, reply)?;
        assert!(s.waiting.is_some());
    }
    s.receive(FRAME, br#"{"cmd":"SET_ACTIVITY","nonce":"1"}"#)?;
    assert!(s.waiting.is_none());
    Ok(())
}

#[test]
fn coalesces_titles_but_never_delays_redaction() -> Result<()> {
    let now = Instant::now();
    let mut s = Session::open(Mock::default(), "example", now)?;
    send(&mut s.pipe.input, FRAME, READY)?;
    let mut a = example();
    s.update(a.clone(), now)?;
    s.pipe.output.clear();
    a.track = Some("Other track".into());
    s.update(a.clone(), now + Duration::from_secs(1))?;
    assert!(s.pipe.output.is_empty());
    a.track = None;
    s.update(a, now + Duration::from_secs(2))?;
    assert!(
        decode(&mut s.pipe.output, FRAME)?["args"]["activity"]
            .get("state")
            .is_none()
    );
    Ok(())
}

#[test]
fn new_titles_cannot_extend_a_stalled_connection() -> Result<()> {
    let now = Instant::now();
    let mut s = Session::open(Mock::default(), "example", now)?;
    send(&mut s.pipe.input, FRAME, READY)?;
    let mut a = example();
    s.update(a.clone(), now)?;
    a.track = Some("Next tune".into());
    s.update(a.clone(), now + INTERVAL)?;
    s.receive(FRAME, br#"{"cmd":"SET_ACTIVITY","nonce":"1"}"#)?;
    assert!(s.update(a, now + TIMEOUT).is_err());
    Ok(())
}

#[test]
fn bounds_replies_and_stops_when_discord_does_not_answer() -> Result<()> {
    let now = Instant::now();
    let mut s = Session::open(Mock::default(), "example", now)?;
    assert!(s.update(example(), now + TIMEOUT).is_err());
    assert!(s.receive(FRAME, br#"{"evt":"ERROR"}"#).is_err());
    assert!(next(&mut vec![255; 8]).is_err());
    assert!(line(&"🎧".repeat(100)).len() <= 128);
    Ok(())
}

#[cfg(windows)]
#[test]
fn native_pipe_carries_frames_without_waiting_for_a_reply() -> Result<()> {
    use std::os::windows::io::FromRawHandle;
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        Storage::FileSystem::PIPE_ACCESS_DUPLEX,
        System::Pipes::{CreateNamedPipeW, PIPE_REJECT_REMOTE_CLIENTS},
    };
    let name = format!(r"\\.\pipe\selecta-presence-test-{}", std::process::id());
    let path: Vec<u16> = name.encode_utf16().chain([0]).collect();
    // SAFETY: null-terminated name, default security, one fresh local test
    // instance. File takes ownership of the returned handle on success.
    let server = unsafe {
        CreateNamedPipeW(
            path.as_ptr(),
            PIPE_ACCESS_DUPLEX,
            PIPE_REJECT_REMOTE_CLIENTS,
            1,
            8192,
            8192,
            0,
            std::ptr::null(),
        )
    };
    ensure!(
        server != INVALID_HANDLE_VALUE,
        "{}",
        std::io::Error::last_os_error()
    );
    let mut server = unsafe { File::from_raw_handle(server) };
    let now = Instant::now();
    let mut session = Session::open(pipe(&name)?, "example", now)?;
    session.poll(now)?;
    send(&mut server, FRAME, READY)?;
    assert_eq!(session.update(example(), now)?, "connecting");
    session.clear();
    let mut bytes = vec![0; 8192];
    let n = server.read(&mut bytes)?;
    bytes.truncate(n);
    drop(server);
    assert!(session.poll(now).is_err());
    assert_eq!(decode(&mut bytes, HANDSHAKE)?["client_id"], "example");
    assert_eq!(decode(&mut bytes, FRAME)?["cmd"], "SET_ACTIVITY");
    assert_eq!(
        decode(&mut bytes, FRAME)?["args"].get("activity"),
        Some(&Value::Null)
    );
    Ok(())
}
