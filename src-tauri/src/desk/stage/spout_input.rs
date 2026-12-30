//! A session-only, explicitly named Spout receiver. One GPU read serves
//! the editor and every output. Only the DJ's monitor may see a draft.
use super::*;
use parking_lot::Condvar;
#[cfg(test)]
mod tests;
use std::ffi::{CStr, CString, c_char, c_void};

unsafe extern "C" {
    fn selecta_spout_list(names: *mut c_char, count: usize) -> usize;
    fn selecta_spout_receiver(name: *const c_char) -> *mut c_void;
    fn selecta_spout_receive(
        handle: *mut c_void,
        out: *mut u8,
        capacity: usize,
        width: *mut u32,
        height: *mut u32,
    ) -> i32;
    fn selecta_spout_release(handle: *mut c_void);
}

fn external(name: &str) -> bool {
    !name.is_empty()
        && name.len() < 256
        && !name.chars().any(char::is_control)
        && !SENDERS.iter().any(|s| s.eq_ignore_ascii_case(name))
}
fn names() -> Vec<String> {
    let mut names = [[0u8; 256]; 64];
    // The bridge writes at most one NUL-terminated name per 256-byte slot.
    let n = unsafe { selecta_spout_list(names.as_mut_ptr().cast(), names.len()) };
    names
        .iter()
        .take(n)
        .filter_map(|bytes| CStr::from_bytes_until_nul(bytes).ok()?.to_str().ok())
        .filter(|s| external(s))
        .map(str::to_owned)
        .collect()
}

struct Receiver(*mut c_void);
impl Drop for Receiver {
    fn drop(&mut self) {
        unsafe { selecta_spout_release(self.0) };
    }
}
const MAX: usize = 1920 * 1080 * 4;
const OFFLINE: &str = "Waiting for sender";
impl Receiver {
    fn open(name: &str) -> Option<Self> {
        let name = CString::new(name).ok()?;
        // The bridge copies the name. The receiver never changes threads.
        let handle = unsafe { selecta_spout_receiver(name.as_ptr()) };
        (!handle.is_null()).then(|| Self(handle))
    }

    fn receive(&self, buffer: &mut [u8]) -> std::result::Result<Option<usize>, &'static str> {
        let (mut w, mut h) = (0, 0);
        let (header, pixels) = buffer.split_at_mut(4);
        // The bridge checks capacity before writing and never retains pixels.
        match unsafe {
            selecta_spout_receive(self.0, pixels.as_mut_ptr(), pixels.len(), &mut w, &mut h)
        } {
            1 if (1..=1920).contains(&w) && (1..=1080).contains(&h) => {
                header[..2].copy_from_slice(&(w as u16).to_be_bytes());
                header[2..].copy_from_slice(&(h as u16).to_be_bytes());
                Ok(Some(4 + (w * h * 4) as usize))
            }
            0 => Ok(None),
            -2 => Err("Use an 8-bit RGBA or BGRA sender up to 4K"),
            _ => Err(OFFLINE),
        }
    }
}

#[derive(Default)]
struct Latest {
    frame: Option<(Arc<Vec<u8>>, usize)>,
    revision: u64,
    problem: Option<&'static str>,
}
#[derive(Default)]
struct Stream {
    name: String,
    closed: AtomicBool,
    viewers: AtomicUsize,
    latest: Mutex<Latest>,
    changed: Condvar,
}

impl Stream {
    fn publish(&self, frame: Option<(Arc<Vec<u8>>, usize)>, problem: Option<&'static str>) {
        let mut latest = self.latest.lock();
        latest.frame = frame;
        latest.problem = problem;
        latest.revision = latest.revision.wrapping_add(1);
        self.changed.notify_all();
    }
    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        self.publish(None, None);
    }
    fn receive_frames(&self, rx: Receiver) {
        // A slow connection holds its old buffer. Skip a frame rather than
        // queueing reads or allocating more pictures behind it.
        let mut pool = [Arc::new(vec![0; MAX + 4]), Arc::new(vec![0; MAX + 4])];
        while !self.closed.load(Ordering::Acquire) && self.viewers.load(Ordering::Acquire) > 0 {
            let start = Instant::now();
            let mut period = Duration::from_nanos(1_000_000_000 / 30);
            if let Some(buf) = pool.iter_mut().find(|b| Arc::strong_count(b) == 1)
                && let Some(bytes) = Arc::get_mut(buf)
            {
                match rx.receive(bytes) {
                    Ok(Some(len)) => self.publish(Some((buf.clone(), len)), None),
                    Ok(None) => {}
                    Err(reason) => {
                        self.publish(None, Some(reason));
                        period = Duration::from_millis(500);
                    }
                }
            }
            thread::sleep(period.saturating_sub(start.elapsed()));
        }
    }

    fn run(&self) {
        while !self.closed.load(Ordering::Acquire) {
            if self.viewers.load(Ordering::Acquire) == 0 {
                self.changed
                    .wait_for(&mut self.latest.lock(), Duration::from_millis(250));
                continue;
            }
            let Some(rx) = Receiver::open(&self.name) else {
                self.publish(None, Some("Could not open the graphics device"));
                thread::sleep(TOLD);
                continue;
            };
            self.receive_frames(rx);
            self.publish(None, None);
        }
    }
}

pub(in crate::desk) fn in_layout(layout: &Value) -> bool {
    layout["zones"].as_array().is_some_and(|zones| {
        zones.iter().any(|z| {
            z["content"] == "spout"
                && z["bypassed"] != true
                && z["opacity"].as_f64().unwrap_or(1.0) > 0.0
        })
    })
}

pub(super) struct Input {
    preview: String,
    selected: Mutex<Option<Arc<Stream>>>,
}
impl Default for Input {
    fn default() -> Self {
        Self {
            preview: format!("{:032x}", rand::random::<u128>()),
            selected: Mutex::default(),
        }
    }
}
impl Drop for Input {
    fn drop(&mut self) {
        if let Some(stream) = self.selected.get_mut().take() {
            stream.close();
        }
    }
}
impl Input {
    pub(super) fn command(&self, v: &Value) -> Result<Value> {
        let mut selected = self.selected.lock();
        let mut available = None;
        match v["spoutInput"].as_str() {
            Some("preview") => return Ok(json!({"key":self.preview})),
            Some("list") => available = Some(names()),
            Some("status") => {}
            Some("stop") => {
                if let Some(s) = selected.take() {
                    s.close();
                }
            }
            Some("connect") => {
                let name: String = field(v, "name")?;
                ensure!(
                    external(&name) && names().contains(&name),
                    "Choose an available Spout sender"
                );
                let next = Arc::new(Stream {
                    name,
                    ..Stream::default()
                });
                let worker = next.clone();
                thread::Builder::new()
                    .name("stage-input".into())
                    .spawn(move || worker.run())?;
                if let Some(s) = selected.replace(next) {
                    s.close();
                }
            }
            _ => bail!("Unknown Spout input action"),
        }
        let mut report = json!({"sources":available});
        if let Some(s) = selected.as_ref() {
            let latest = s.latest.lock();
            report["name"] = json!(s.name);
            report["status"] = json!(latest.problem.unwrap_or(if latest.frame.is_some() {
                "Receiving"
            } else {
                "Connected"
            }));
        }
        Ok(report)
    }
}

struct Viewer(Arc<Stream>);
impl Drop for Viewer {
    fn drop(&mut self) {
        self.0.viewers.fetch_sub(1, Ordering::AcqRel);
    }
}
pub(super) fn serve<S: Source>(
    mut stream: TcpStream,
    shared: &Shared,
    source: &Weak<S>,
    key: Option<&str>,
) -> Result<()> {
    let input = &shared.spout_input;
    let preview = key == Some(input.preview.as_str());
    let allowed = || {
        preview
            || source
                .upgrade()
                .and_then(|s| s.shows())
                .is_some_and(|shows| {
                    VENUES
                        .iter()
                        .any(|&venue| in_layout(&shows[venue]["layout"]))
                })
    };
    let Some(feed) = input.selected.lock().clone().filter(|_| allowed()) else {
        return missing(&mut stream);
    };
    let ticket = Viewer(feed.clone());
    if feed.viewers.fetch_add(1, Ordering::AcqRel) >= CLIENTS + 2 {
        return reply(&mut stream, "503 Service Unavailable", "text/plain", b"");
    }
    feed.changed.notify_all();
    stream.set_nodelay(true)?;
    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n")?;
    ticket.write_frames(&mut stream, shared, allowed)
}

impl Viewer {
    fn write_frames(
        &self,
        stream: &mut TcpStream,
        shared: &Shared,
        allowed: impl Fn() -> bool,
    ) -> Result<()> {
        let feed = &self.0;
        let mut seen = None;
        while !shared.stop.load(Ordering::Acquire)
            && !feed.closed.load(Ordering::Acquire)
            && allowed()
        {
            let (same, frame) = {
                let mut latest = feed.latest.lock();
                if seen == Some(latest.revision) {
                    feed.changed.wait_for(&mut latest, TOLD);
                }
                let same = seen == Some(latest.revision);
                seen = Some(latest.revision);
                // Heartbeats also let us release a stalled or closed reader.
                (same, latest.frame.clone())
            };
            if !allowed() || feed.closed.load(Ordering::Acquire) {
                break;
            }
            match frame {
                Some(_) if same => stream
                    .write_all(&1u32.to_be_bytes())
                    .and_then(|_| stream.write_all(&[0]))?,
                Some((data, n)) => {
                    stream.write_all(&(n as u32).to_be_bytes())?;
                    stream.write_all(&data[..n])?;
                }
                None => stream.write_all(&[0; 4])?,
            }
        }
        Ok(())
    }
}
