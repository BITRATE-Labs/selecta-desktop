//! In-memory JPEGs of Selecta's own webview, only while Orbit has taken
//! the laptop live. HTTP workers wait for WebView2, never the UI thread.
use super::*;

const PERIOD: Duration = Duration::from_millis(125);
const TIMEOUT: Duration = Duration::from_millis(500);
type Allowed = Box<dyn Fn() -> bool + Send>;
type Capture = Box<dyn Fn(Allowed) -> Option<Vec<u8>> + Send + Sync>;

struct Frame {
    at: Instant,
    show: Weak<Value>,
    jpeg: Option<Arc<[u8]>>,
}

#[derive(Default)]
pub(super) struct Feed {
    capture: Option<Capture>,
    frame: Mutex<Option<Frame>>,
}

impl Feed {
    pub(super) fn new(_app: tauri::AppHandle) -> Self {
        Self {
            #[cfg(windows)]
            capture: Some(Box::new(move |allowed| capture(&_app, allowed))),
            ..Self::default()
        }
    }

    // Called by the listener even if the last viewer stops requesting frames.
    pub(super) fn expire(&self) {
        if let Some(mut slot) = self.frame.try_lock()
            && slot.as_ref().is_some_and(|f| f.at.elapsed() >= PERIOD)
        {
            *slot = None;
        }
    }

    fn get(&self, show: Weak<Value>, allowed: Allowed) -> Option<Arc<[u8]>> {
        let capture = self.capture.as_ref()?;
        let mut slot = self.frame.try_lock_for(TIMEOUT)?;
        if let Some(f) = &*slot
            && f.at.elapsed() < PERIOD
        {
            return if show.ptr_eq(&f.show) {
                f.jpeg.clone()
            } else {
                None
            };
        }
        if !allowed() {
            return None;
        }
        let at = Instant::now();
        let jpeg = capture(allowed)
            .filter(|bytes| image_type(bytes) == Some("image/jpeg"))
            .map(Arc::from);
        *slot = Some(Frame {
            at,
            show,
            jpeg: jpeg.clone(),
        });
        jpeg
    }
}

pub(super) fn serve<S: Source>(
    stream: &mut TcpStream,
    shared: &Arc<Shared>,
    source: &Weak<S>,
) -> Result<()> {
    let Some(show) = source.upgrade().and_then(|s| s.shows()) else {
        return missing(stream);
    };
    let zones = &show["orbit"]["layout"]["zones"];
    if !zones.as_array().is_some_and(|zones| {
        zones
            .iter()
            .any(|z| z["id"] == "laptop" && z["content"] == "window")
    }) {
        return missing(stream);
    }
    // Store::take replaces the immutable snapshot. Invalidate queued work
    // and cached bytes on every change, even another take of the same scene.
    let owner = Arc::downgrade(shared);
    let source = source.clone();
    let version = Arc::downgrade(&show);
    let allowed = move || {
        owner
            .upgrade()
            .is_some_and(|s| !s.stop.load(Ordering::Acquire))
            && source
                .upgrade()
                .and_then(|s| s.shows())
                .is_some_and(|s| Arc::ptr_eq(&s, &show))
    };
    let frame = shared.window.get(version, Box::new(allowed.clone()));
    if !allowed() {
        return missing(stream);
    }
    match frame {
        Some(bytes) => reply(stream, "200 OK", "image/jpeg", &bytes),
        None => reply(stream, "503 Service Unavailable", "text/plain", b""),
    }
}

#[cfg(windows)]
fn capture(app: &tauri::AppHandle, allowed: Allowed) -> Option<Vec<u8>> {
    use tauri::Manager;
    use webview2_com::{
        CapturePreviewCompletedHandler,
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
    };
    use windows::Win32::UI::Shell::SHCreateMemStream;

    let window = app.get_webview_window("main")?;
    let (tx, rx) = std::sync::mpsc::channel();
    let deadline = Instant::now() + TIMEOUT;
    window
        .with_webview(move |platform| unsafe {
            if Instant::now() >= deadline || !allowed() {
                return;
            }
            let Ok(core) = platform.controller().CoreWebView2() else {
                return;
            };
            let Some(stream) = SHCreateMemStream(None) else {
                return;
            };
            let output = stream.clone();
            let done = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                if result.is_ok() && Instant::now() < deadline {
                    let _ = tx.send(read_stream(&output));
                }
                Ok(())
            }));
            let _ = core.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
                &stream,
                &done,
            );
        })
        .ok()?;
    rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .ok()?
}

#[cfg(windows)]
fn read_stream(stream: &windows::Win32::System::Com::IStream) -> Option<Vec<u8>> {
    use windows::Win32::System::Com::{STREAM_SEEK_END, STREAM_SEEK_SET};
    let mut len = 0;
    // The memory stream stays on WebView2's COM apartment. Copy only the
    // completed JPEG into the channel, with a hard bound on allocations.
    unsafe {
        stream.Seek(0, STREAM_SEEK_END, Some(&mut len)).ok()?;
        if !(1..=16 * 1024 * 1024).contains(&len) {
            return None;
        }
        stream.Seek(0, STREAM_SEEK_SET, None).ok()?;
        let mut bytes = vec![0; len as usize];
        let mut read = 0;
        stream
            .Read(bytes.as_mut_ptr().cast(), len as u32, Some(&mut read))
            .ok()
            .ok()?;
        (read as u64 == len).then_some(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewers_share_one_frame_only_for_the_same_program() {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let feed = Feed {
            capture: Some(Box::new(move |_| {
                count.fetch_add(1, Ordering::Relaxed);
                Some(vec![0xff, 0xd8, 0xff, 0xd9])
            })),
            ..Feed::default()
        };
        let a = Arc::new(json!({}));
        let b = Arc::new(json!({}));
        let get = |show| feed.get(Arc::downgrade(show), Box::new(|| true));
        let first = get(&a).unwrap();
        assert!(Arc::ptr_eq(&first, &get(&a).unwrap()));
        assert!(get(&b).is_none());
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        feed.frame.lock().as_mut().unwrap().at -= PERIOD;
        feed.expire();
        assert!(feed.frame.lock().is_none());
        assert!(get(&b).is_some());
        assert_eq!(calls.load(Ordering::Relaxed), 2);
    }

    #[cfg(windows)]
    #[test]
    fn webview_memory_stream_is_rewound_and_read_in_full() {
        use windows::Win32::UI::Shell::SHCreateMemStream;
        let bytes = [0xff, 0xd8, 0xff, 0xe0, 0, 0xff, 0xd9];
        let stream = unsafe { SHCreateMemStream(Some(&bytes)) }.unwrap();
        assert_eq!(read_stream(&stream).unwrap(), bytes);
        assert!(read_stream(&unsafe { SHCreateMemStream(None) }.unwrap()).is_none());
    }
}
