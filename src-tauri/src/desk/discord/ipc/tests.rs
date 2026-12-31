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
    assert_eq!(s.update(a.clone(), 5, now)?, ("connecting", None));
    assert!(s.pipe.output.is_empty());
    send(&mut s.pipe.input, PING, b"12")?;
    send(&mut s.pipe.input, FRAME, READY)?;
    assert_eq!(s.update(a.clone(), 5, now)?, ("connecting", None));
    assert_eq!(decode(&mut s.pipe.output, PONG)?, 12);
    let msg = decode(&mut s.pipe.output, FRAME)?;
    assert_eq!(msg["cmd"], "SET_ACTIVITY");
    assert_eq!(
        msg["args"]["activity"],
        json!({"type":0,"timestamps":{"start":5},"details":"DJing in Test room","state":"Duo · Tune",
        "buttons":[{"label":"Join room","url":format!("https://selecta.basicbit.net/#listen={}","a".repeat(64))}]})
    );
    send(
        &mut s.pipe.input,
        FRAME,
        br#"{"cmd":"SET_ACTIVITY","nonce":"1"}"#,
    )?;
    let live = ("live", Some(a.clone()));
    assert_eq!(s.update(a.clone(), 5, now)?, live);
    assert_eq!(s.update(a.clone(), 5, now + WINDOW)?, live);
    assert!(s.pipe.output.is_empty());
    let mut hidden = a;
    hidden.track = None;
    // Until Discord answers, it still shows the track.
    assert_eq!(s.update(hidden, 5, now + WINDOW)?, live);
    assert!(
        decode(&mut s.pipe.output, FRAME)?["args"]["activity"]
            .get("state")
            .is_none()
    );
    // Out of the room, only that Selecta is open. That never waits.
    s.update(Activity::default(), 5, now + WINDOW)?;
    assert_eq!(
        decode(&mut s.pipe.output, FRAME)?["args"]["activity"],
        json!({"type":0,"timestamps":{"start":5}})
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
    s.update(example(), 5, now)?;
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
fn a_new_track_goes_out_at_once_within_five_updates_in_twenty_seconds() -> Result<()> {
    let start = Instant::now();
    let mut s = Session::open(Mock::default(), "example", start)?;
    send(&mut s.pipe.input, FRAME, READY)?;
    let mut sent = vec![];
    // A DJ who stops and starts another track every second.
    for i in 0..60 {
        let now = start + Duration::from_secs(i);
        let track = (i % 2 == 0).then(|| format!("Track {i}"));
        s.waiting = None;
        s.update(Activity { room: None, track }, i, now)?;
        while let Some((op, body)) = next(&mut s.pipe.output)? {
            if op == FRAME {
                let msg: Value = serde_json::from_slice(&body)?;
                sent.push((i, msg["args"]["activity"]["details"].clone()));
            }
        }
    }
    assert_eq!(sent[0], (0, "Track 0".into()));
    assert_eq!(sent[1], (1, Value::Null), "hiding a track never waits");
    assert_eq!(sent[2], (2, "Track 2".into()));
    assert!(sent.len() >= 12);
    for (i, _) in &sent {
        assert!(
            sent.iter()
                .filter(|(j, _)| (*i..i + 20).contains(j))
                .count()
                <= 5
        );
    }
    Ok(())
}

#[test]
fn new_titles_cannot_extend_a_stalled_connection() -> Result<()> {
    let now = Instant::now();
    let mut s = Session::open(Mock::default(), "example", now)?;
    send(&mut s.pipe.input, FRAME, READY)?;
    let mut a = example();
    s.update(a.clone(), 5, now)?;
    a.track = Some("Next tune".into());
    s.update(a.clone(), 5, now)?;
    s.receive(FRAME, br#"{"cmd":"SET_ACTIVITY","nonce":"1"}"#)?;
    assert!(s.update(a, 5, now + TIMEOUT).is_err());
    Ok(())
}

#[test]
fn bounds_replies_and_stops_when_discord_does_not_answer() -> Result<()> {
    let now = Instant::now();
    let mut s = Session::open(Mock::default(), "example", now)?;
    assert!(s.update(example(), 5, now + TIMEOUT).is_err());
    assert!(s.receive(FRAME, br#"{"evt":"ERROR"}"#).is_err());
    assert!(next(&mut vec![255; 8]).is_err());
    assert!(line(&"🎧".repeat(100)).len() <= 128);
    Ok(())
}

/// The far end of a pipe, in Discord's place.
#[cfg(windows)]
pub(in crate::desk::discord) fn fake_pipe(label: &str) -> Result<(File, Client)> {
    use std::os::windows::io::FromRawHandle;
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        Storage::FileSystem::PIPE_ACCESS_DUPLEX,
        System::Pipes::{CreateNamedPipeW, PIPE_REJECT_REMOTE_CLIENTS},
    };
    let name = format!(r"\\.\pipe\selecta-presence-{label}-{}", std::process::id());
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
    let session = Some(Session::open(pipe(&name)?, "example", Instant::now())?);
    send(&mut server, FRAME, READY)?;
    let client = Client {
        session,
        ..Default::default()
    };
    Ok((server, client))
}
/// Everything Selecta sent since the last look.
#[cfg(windows)]
pub(in crate::desk::discord) fn heard_by(server: &mut File) -> Result<Vec<Value>> {
    let mut bytes = vec![0; 8192];
    let n = server.read(&mut bytes)?;
    bytes.truncate(n);
    let mut all = vec![];
    while let Some((_, body)) = next(&mut bytes)? {
        all.push(serde_json::from_slice(&body)?);
    }
    Ok(all)
}
#[cfg(windows)]
pub(in crate::desk::discord) fn answer(server: &mut File, to: &Value) -> Result<()> {
    let reply = json!({"cmd": to["cmd"], "nonce": to["nonce"]});
    send(server, FRAME, &serde_json::to_vec(&reply)?)
}

#[cfg(windows)]
#[test]
fn native_pipe_carries_frames_without_waiting_for_a_reply() -> Result<()> {
    let (mut server, mut client) = fake_pipe("frames")?;
    let now = Instant::now();
    assert_eq!(
        client.update("example", example(), now),
        ("connecting", None)
    );
    client.session.as_mut().unwrap().clear();
    let got = heard_by(&mut server)?;
    drop(server);
    assert_eq!(client.update("example", example(), now).0, "offline");
    assert_eq!(got.len(), 3);
    assert_eq!(got[0]["client_id"], "example");
    assert_eq!(got[1]["cmd"], "SET_ACTIVITY");
    assert_eq!(got[2]["args"].get("activity"), Some(&Value::Null));
    Ok(())
}
