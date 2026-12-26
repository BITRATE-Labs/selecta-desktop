//! Optional local OBS Media Source. Only the worker handles HTTP.
//! No files, profile names or transport commands are served.
use super::*;
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    sync::{Weak, atomic::AtomicBool},
    thread,
    time::{Duration, Instant},
};

const POLL: Duration = Duration::from_millis(25);
#[derive(Default)]
struct State {
    live: Mutex<Weak<Mutex<Live>>>,
    stop: AtomicBool,
    reading: AtomicBool,
    missed: Arc<AtomicU64>,
}
impl State {
    fn running(&self) -> bool {
        !self.stop.load(Ordering::Acquire)
    }
}

pub(super) struct Link {
    addr: String,
    state: Arc<State>,
    task: Option<thread::JoinHandle<()>>,
}
impl Drop for Link {
    fn drop(&mut self) {
        self.state.stop.store(true, Ordering::Release);
        if let Some(t) = self.task.take() {
            let _ = t.join();
        }
    }
}

fn request(stream: &mut TcpStream, resource: &str) -> Result<bool> {
    let mut buf = [0; 8192];
    let until = Instant::now() + Duration::from_millis(450);
    let mut used = 0;
    while used < buf.len() && Instant::now() < until {
        let read = stream.read(&mut buf[used..])?;
        if read == 0 {
            break;
        }
        used += read;
        if buf[..used].windows(4).any(|s| s == b"\r\n\r\n") {
            let header = std::str::from_utf8(&buf[..used])?;
            let mut lines = header.lines();
            let Some(first) = lines.next() else {
                return Ok(false);
            };
            let check = first == format!("GET {resource} HTTP/1.1")
                || first == format!("GET {resource} HTTP/1.0");
            let host = stream.local_addr()?.to_string();
            let valid_host = lines.any(|s| {
                s.split_once(':')
                    .is_some_and(|(k, v)| k.eq_ignore_ascii_case("host") && v.trim() == host)
            });
            return Ok(check && valid_host);
        }
    }
    Ok(false)
}
fn header(stream: &mut TcpStream) -> Result<()> {
    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nCache-Control: no-store\r\nAccept-Ranges: none\r\nConnection: close\r\n\r\nRIFF\xff\xff\xff\xffWAVEfmt \x10\0\0\0\x03\0\x02\0")?;
    stream.write_all(&RATE.to_le_bytes())?;
    stream.write_all(&(RATE * 8).to_le_bytes())?;
    stream.write_all(b"\x08\0\x20\0data\xff\xff\xff\xff")?;
    Ok(())
}
fn pump(mut stream: TcpStream, resource: &str, state: &State) -> Result<()> {
    stream.set_read_timeout(Some(Duration::from_millis(180)))?;
    stream.set_write_timeout(Some(Duration::from_millis(175)))?;
    stream.set_nodelay(true)?;
    if !request(&mut stream, resource)? || !state.running() {
        stream.write_all(
            b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        )?;
        return Ok(());
    }
    header(&mut stream)?;
    let (tx, rx) = crossbeam_channel::bounded(16);
    {
        let route = state.live.lock();
        let Some(active) = route.upgrade() else {
            return Ok(());
        };
        active.lock().master_send = Some(MasterSend::new(tx, state.missed.clone()));
    }
    state.reading.store(true, Ordering::Release);
    let mut data = [0u8; BLOCK * 8];
    while state.running() {
        let chunk = match rx.recv_timeout(POLL) {
            Ok(chunk) => chunk,
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => continue,
            Err(_) => break,
        };
        for (dst, x) in data
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(chunk.into_iter().flatten())
        {
            *dst = x.to_le_bytes();
        }
        if stream.write_all(&data).is_err() {
            break;
        }
    }
    state.reading.store(false, Ordering::Release);
    let route = state.live.lock();
    if let Some(active) = route.upgrade() {
        active.lock().master_send = None;
    }
    Ok(())
}

impl Link {
    // Serialize handoff with reader attach/detach. Moving the sender keeps
    // the socket, queued audio and any partially filled packet intact.
    pub(super) fn follow(&self, next: &Arc<Mutex<Live>>) {
        let mut route = self.state.live.lock();
        if let Some(previous) = route.upgrade() {
            let sender = previous.lock().master_send.take();
            next.lock().master_send = sender;
        }
        *route = Arc::downgrade(next);
    }

    pub(super) fn status(&self) -> Value {
        json!({"connected":self.state.reading.load(Ordering::Acquire),"missed":self.state.missed.load(Ordering::Relaxed)})
    }
    fn start(root: &Path, live: Weak<Mutex<Live>>) -> Result<Self> {
        let file = root.join("obs-local.json");
        let saved = fs::read(&file)
            .ok()
            .and_then(|data| serde_json::from_slice::<(u16, String)>(&data).ok())
            .filter(|(port, token)| {
                *port >= 1024 && token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit())
            });
        let (port, token) =
            saved.unwrap_or_else(|| (0, format!("{:032x}", rand::random::<u128>())));
        let socket = TcpListener::bind(("127.0.0.1", port))
            .context("The local OBS address is busy. Close the other output and try again.")?;
        let addr = socket.local_addr()?;
        if port == 0 {
            let mut temp = tempfile::NamedTempFile::new_in(root)?;
            serde_json::to_writer(&mut temp, &(addr.port(), &token))?;
            temp.persist(&file)?;
        }
        socket.set_nonblocking(true)?;
        let resource = format!("/{token}/master.wav");
        let addr = format!("http://{addr}{resource}");
        let state = Arc::new(State {
            live: Mutex::new(live),
            ..State::default()
        });
        let worker = state.clone();
        let task = thread::Builder::new()
            .name("obs-master".into())
            .spawn(move || {
                while worker.running() && worker.live.lock().strong_count() > 0 {
                    if let Ok((stream, peer)) = socket.accept()
                        && peer.ip().is_loopback()
                    {
                        let _ = stream.set_nonblocking(false);
                        let _ = pump(stream, &resource, &worker);
                    } else {
                        thread::sleep(POLL);
                    }
                }
            })?;
        Ok(Self {
            addr,
            state,
            task: Some(task),
        })
    }
}
impl Desk {
    pub(super) fn obs(&self, v: &Value) -> Result<Value> {
        let mode = self.mode.lock();
        let mut slot = self.obs.lock();
        if let Some(enable) = v.get("enable").and_then(Value::as_bool) {
            if !enable {
                slot.take();
            } else if slot.is_none() {
                let session = mode.session()?;
                *slot = Some(Link::start(&self.root, Arc::downgrade(&session.live))?);
            }
        }
        Ok(match &*slot {
            None => json!({"enabled":false}),
            Some(link) => {
                json!({"enabled":true,"url":link.addr,"connected":link.state.reading.load(Ordering::Acquire),"missed":link.state.missed.load(Ordering::Relaxed)})
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    fn deck(l: &mut Live, side: usize, signal: Stereo) {
        let m = &mut l.mix;
        let clip = Arc::new(Clip::new(
            Id([20 + side as u8; 32]),
            // OBS may probe several seconds before delivering any samples.
            (0..RATE as usize * 18)
                .map(|i| {
                    if side != 0 {
                        return signal;
                    }
                    // Distinct stereo sequences catch a late start, repeated
                    // packets or channel reversal even at a constant volume.
                    let word = (i as u32).wrapping_mul(0x9e3779b9);
                    [
                        signal[0] + (word & 255) as f32 / 4096.,
                        signal[1] + (word >> 16) as f32 / 524288.,
                    ]
                })
                .collect(),
        ));
        m.board
            .apply(
                Actor::Solo,
                Change::select(side, clip.id, Marks::default(), 1),
            )
            .unwrap();
        let ready = Change::new(side, Op::Ready, clip.frames() as f64).on(&m.board.decks[side]);
        m.board.apply(Actor::System, ready).unwrap();
        let play = Change::new(side, Op::Play, 0.).on(&m.board.decks[side]);
        m.board.apply(Actor::Solo, play).unwrap();
        m.board.decks[side].fader = if side == 0 { 1. } else { 0. };
        m.clips[side] = Some(clip);
        m.board.master = 0.5;
        m.phones.cue[1] = true;
        m.phones.level = 1.;
    }
    #[test]
    fn one_reader_follows_solo_room_and_solo_without_losing_a_partial_packet() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut live = Arc::new(Mutex::new(Live::default()));
        let initial = Arc::new(Mutex::new(Live::default()));
        let link = Link::start(dir.path(), Arc::downgrade(&initial))?;
        link.follow(&live);
        drop(initial);
        let addr = url::Url::parse(&link.addr)?;
        let host = format!("127.0.0.1:{}", addr.port().unwrap());
        let mut reader = TcpStream::connect(&host)?;
        reader.set_read_timeout(Some(Duration::from_secs(3)))?;
        write!(
            reader,
            "GET {} HTTP/1.1\r\nHost: {host}\r\n\r\n",
            addr.path()
        )?;
        let mut header = Vec::new();
        while !header.ends_with(b"data\xff\xff\xff\xff") {
            let mut next = [0];
            reader.read_exact(&mut next)?;
            header.push(next[0]);
            assert!(header.len() < 512);
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while !link.state.reading.load(Ordering::Acquire) {
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(1));
        }
        let mut expected = vec![];
        for (i, frames) in [BLOCK / 2, BLOCK, BLOCK / 2].into_iter().enumerate() {
            if i > 0 {
                let prior = Arc::downgrade(&live);
                let next = Arc::new(Mutex::new(Live::default()));
                link.follow(&next);
                assert!(live.lock().master_send.is_none());
                live = next;
                assert!(prior.upgrade().is_none());
            }
            let mut audio = live.lock();
            assert!(audio.master_send.is_some());
            deck(&mut audio, 0, [0.1 * (i + 1) as f32, -0.2]);
            let mut out = vec![Output::default(); frames];
            audio.render(&mut out);
            for row in out {
                for sample in row.master {
                    expected.extend_from_slice(&sample.to_le_bytes());
                }
            }
        }
        let mut bytes = vec![0; expected.len()];
        reader.read_exact(&mut bytes)?;
        assert_eq!(bytes, expected);
        assert_eq!(link.status(), json!({"connected":true,"missed":0}));
        drop(link);
        assert!(live.lock().master_send.is_none());
        Ok(())
    }
    #[test]
    fn stalled_consumer_and_non_block_sized_callbacks() {
        let mut l = Live::default();
        deck(&mut l, 0, [0.25, -0.5]);
        deck(&mut l, 1, [0.75, 0.75]);
        let (tx, rx) = crossbeam_channel::bounded(1);
        let missed = Arc::new(AtomicU64::new(0));
        l.master_send = Some(MasterSend::new(tx, missed.clone()));
        let mut out = vec![Output::default(); BLOCK * 6];
        for chunk in out.chunks_mut(129) {
            l.render(chunk);
        }
        assert_eq!(l.mix.frame, BLOCK as u64 * 6);
        assert_eq!(missed.load(Ordering::Relaxed), 5);
        assert!(out.iter().any(|x| x.phones[1] > 0.3));
        assert_eq!(
            rx.try_recv().unwrap().as_slice(),
            out[..BLOCK].iter().map(|x| x.master).collect::<Vec<_>>()
        );
    }
    #[test]
    #[ignore = "requires FFmpeg for the independent WAV reader"]
    fn independent_reader_proves_master_only_and_reopen() {
        verify_output(false);
    }
    #[test]
    #[ignore = "requires Python and Windows OBS Studio 32 with its Media Source plugin"]
    fn obs_media_source_master_only() {
        verify_output(true);
    }
    fn verify_output(obs: bool) {
        let dir = tempfile::tempdir().unwrap();
        let live = Arc::new(Mutex::new(Live::default()));
        deck(&mut live.lock(), 0, [0.25, -0.5]);
        deck(&mut live.lock(), 1, [0.75, 0.75]);
        let link = Link::start(dir.path(), Arc::downgrade(&live)).unwrap();
        let addr = url::Url::parse(&link.addr).unwrap();
        let host = format!("127.0.0.1:{}", addr.port().unwrap());
        let mut socket = TcpStream::connect(&host).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        write!(&mut socket, "GET / HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        let mut denied = String::new();
        socket.read_to_string(&mut denied).unwrap();
        assert!(denied.contains("404"));
        assert!(live.lock().master_send.is_none());
        let path = dir.path().join(if obs { "obs.f32" } else { "reader.f32" });
        let mut child = if obs {
            let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../Tests/obs-source.py");
            let mut c = Command::new("python");
            c.args(["-I", "-B"])
                .arg(script)
                .arg(dir.path())
                .env("APPDATA", dir.path())
                .env("LOCALAPPDATA", dir.path())
                .env("NO_PROXY", "127.0.0.1")
                .env("no_proxy", "127.0.0.1")
                .env_remove("HTTP_PROXY")
                .env_remove("ALL_PROXY")
                .current_dir(dir.path())
                .stdout(Stdio::null());
            c
        } else {
            let mut c = Command::new("ffmpeg");
            c.args([
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-probesize",
                "64",
                "-analyzeduration",
                "10000",
                "-i",
                &link.addr,
                "-t",
                "0.4",
                "-f",
                "f32le",
            ])
            .arg(&path);
            c
        };
        let mut ff = child.stdin(Stdio::null()).spawn().unwrap();
        let deadline = Instant::now() + Duration::from_secs(if obs { 25 } else { 9 });
        let mut expected = vec![];
        while ff.try_wait().unwrap().is_none() {
            if Instant::now() > deadline {
                let _ = ff.kill();
                let _ = ff.wait();
                panic!("Independent reader did not finish");
            }
            if link.state.reading.load(Ordering::Acquire) {
                let mut out = [Output::default(); BLOCK];
                live.lock().render(&mut out);
                for row in out {
                    assert!(row.phones[1] > 0.3);
                    for x in row.master {
                        expected.extend_from_slice(&x.to_le_bytes());
                    }
                }
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert!(ff.wait().unwrap().success());
        if obs {
            eprintln!(
                "Headless Media Source consumed {} frames including startup and shutdown",
                expected.len() / 8
            );
        }
        let got = fs::read(&path).unwrap();
        if obs {
            assert!(got.len() >= 19_200 * 8);
        } else {
            assert_eq!(got.len(), 19_200 * 8);
        }
        if let Some(at) = got.iter().zip(&expected).position(|(a, b)| a != b) {
            panic!(
                "Stereo changed at frame {} of {} (got {:?}, expected {:?})",
                at / 8,
                got.len() / 8,
                &got[at / 8 * 8..at / 8 * 8 + 8],
                &expected[at / 8 * 8..at / 8 * 8 + 8]
            );
        }
        assert!(got.len() <= expected.len());
        assert_eq!(link.state.missed.load(Ordering::Relaxed), 0);
        let original = link.addr.clone();
        drop(link);
        assert!(live.lock().master_send.is_none());
        let reopened = Link::start(dir.path(), Arc::downgrade(&live)).unwrap();
        assert_eq!(reopened.addr, original);
        eprintln!(
            "OBS input: {} frames bit-identical after master, private stereo cue active, address survived stop and restart.",
            got.len() / 8
        );
    }
}
