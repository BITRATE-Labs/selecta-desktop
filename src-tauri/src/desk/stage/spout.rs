//! Stage drawn by Selecta itself and handed to OBS, Resolume and others
//! through Spout. A page nobody sees runs in its own browser. Windows hands
//! over each finished picture, and Spout shares it on the graphics card.
//! One thread per venue owns all of it.
mod page;
mod preview;
mod renderer;
mod sender;
mod watch;
use super::*;
use page::Canvas;
pub(super) use preview::share;
#[cfg(test)]
pub(super) use preview::show_in;
use renderer::run;
#[cfg(test)]
pub(super) use sender::Spout;
use std::{
    cell::Cell,
    ffi::{CString, c_char, c_void},
    rc::Rc,
    sync::{
        atomic::{AtomicU32, AtomicU64},
        mpsc,
    },
};
use watch::{Seen, Step, Watch};
use webview2_com::{
    CoTaskMemPWSTR, CoreWebView2EnvironmentOptions,
    CreateCoreWebView2CompositionControllerCompletedHandler,
    CreateCoreWebView2EnvironmentCompletedHandler, Microsoft::Web::WebView2::Win32::*,
    NavigationCompletedEventHandler, ProcessFailedEventHandler, WebMessageReceivedEventHandler,
    take_pwstr,
};
use windows::{
    Foundation::{TimeSpan, TypedEventHandler},
    Graphics::{
        Capture::*,
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
    },
    System::DispatcherQueueController,
    UI::Composition::{Compositor, ContainerVisual},
    Win32::{
        Foundation::{E_ABORT, E_FAIL, HMODULE, HWND, RECT},
        Graphics::{
            Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_UNKNOWN},
            Direct3D11::*,
            Dxgi::{Common::*, *},
        },
        System::{
            Com::{COINIT_APARTMENTTHREADED, CoInitializeEx},
            Power::*,
            WinRT::{Direct3D11::*, *},
        },
        UI::WindowsAndMessaging::*,
    },
    core::{Interface, PCWSTR, PWSTR, Result as Win, w},
};

unsafe extern "C" {
    fn selecta_spout_open(device: *mut c_void, name: *const c_char) -> *mut c_void;
    fn selecta_spout_send(sender: *mut c_void, picture: *mut c_void) -> bool;
    fn selecta_spout_close(sender: *mut c_void);
}

/// Even at 15 fps, this long without a picture is a fault.
const STILL: Duration = Duration::from_secs(3);
const RETRY: Duration = Duration::from_secs(1);
const OPENING: Duration = Duration::from_secs(60);
/// The small picture for Selecta's own window is half as wide.
const SMALL: u32 = 2;
/// A second picture must leave this much graphics memory.
const SPARE: u64 = 1 << 30;
const FLAGS: &str = "--disable-features=msEdgeSidebarV2,msWebOOUI,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-background-networking --disable-renderer-backgrounding --disable-background-timer-throttling --no-first-run --force-color-profile=srgb";

/// What one output is asked to be.
#[derive(Clone, PartialEq)]
pub(super) struct Plan {
    pub venue: String,
    pub rate: u32,
    /// Nothing behind the zones, for what a receiver has under the picture.
    pub clear: bool,
}
impl Plan {
    pub(super) fn read(v: &Value) -> Result<Self> {
        let venue = v["venue"].as_str().unwrap_or_default();
        let rate = v.get("rate").map_or(Some(30), Value::as_u64);
        ensure!(matches!(venue, "simple" | "orbit"), "Unknown venue");
        ensure!(matches!(rate, Some(30 | 60)), "Choose 30 or 60 pictures");
        Ok(Self {
            venue: venue.into(),
            rate: rate.unwrap_or(30) as u32,
            clear: v["clear"] == true,
        })
    }
    /// The address of its page.
    fn url(&self, stage: &str) -> String {
        let clear = if self.clear { "&clear=1" } else { "" };
        format!(
            "{stage}?live={}&host=spout&fps={}{clear}",
            self.venue, self.rate
        )
    }
    pub(super) fn index(&self) -> usize {
        usize::from(self.venue == "orbit")
    }
    fn size(&self) -> (i32, i32) {
        SIZES[self.index()]
    }
    fn name(&self) -> &'static str {
        SENDERS[self.index()]
    }
}

#[derive(Default)]
struct State {
    card: String,
    last: Option<Instant>,
    fault: String,
    pages: u32,
    senders: u32,
    devices: u32,
}
#[derive(Default)]
struct Shared {
    stop: AtomicBool,
    share: AtomicBool,
    cast: Mutex<Option<Arc<direct::Picture>>>,
    url: Mutex<String>,
    /// Drawing preferences. They outlive graphics device and page resets.
    render: Mutex<(u32, bool)>,
    frames: AtomicU64,
    state: Mutex<State>,
    /// When Selecta's window last looked, and how often it wants a picture.
    looked: Mutex<Option<(Instant, u32)>>,
    /// What the page says it draws, as JSON.
    told: Mutex<String>,
    /// Stands in for a graphics driver that resets, and for one that does so
    /// while the page is new.
    #[cfg(test)]
    lose: AtomicBool,
    #[cfg(test)]
    lose_both: AtomicBool,
}
impl Shared {
    fn rendering(&self, stream_rate: Option<u32>) -> (u32, bool) {
        let (rate, clear) = *self.render.lock();
        // A shared page draws at Spout's rate and samples for VRCDN.
        let fps = if self.share.load(Ordering::Acquire) {
            rate
        } else {
            stream_rate.unwrap_or(30)
        };
        (fps, clear)
    }
    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }
    fn fault(&self, text: String) {
        let mut state = self.state.lock();
        if state.fault != text {
            if !text.is_empty() {
                selecta_room::logs::line(&format!("spout: {text}"));
            }
            state.fault = text;
        }
    }
}

pub(super) struct Output {
    pub plan: Plan,
    shared: Arc<Shared>,
    task: Option<thread::JoinHandle<()>>,
}
impl Drop for Output {
    fn drop(&mut self) {
        stop_worker(&self.shared.stop, &mut self.task);
    }
}
impl Output {
    /// `stage` is the address of the local Stage, `data` the browser's folder.
    pub(super) fn start(
        plan: Plan,
        stage: &str,
        data: PathBuf,
        share: bool,
        cast: Option<Arc<direct::Picture>>,
    ) -> Result<Self> {
        let shared = Arc::new(Shared::default());
        shared.share.store(share, Ordering::Release);
        *shared.render.lock() = (plan.rate, plan.clear);
        *shared.cast.lock() = cast;
        // Tests of everything around it have no graphics card to draw on.
        #[cfg(test)]
        if std::env::var_os("SELECTA_SPOUT_LAB").is_none() {
            let task = None;
            return Ok(Self { plan, shared, task });
        }
        *shared.url.lock() = plan.url(stage);
        let (job, mine) = (plan.clone(), shared.clone());
        let task = thread::Builder::new()
            .name("stage-spout".into())
            .spawn(move || {
                if let Err(e) = run(&job, &data, &mine) {
                    mine.fault(told(&e));
                }
            })?;
        Ok(Self {
            plan,
            shared,
            task: Some(task),
        })
    }
    pub(super) fn shares(&self) -> bool {
        self.shared.share.load(Ordering::Acquire)
    }
    pub(super) fn route(&self, share: bool, cast: Option<Arc<direct::Picture>>) {
        *self.shared.cast.lock() = cast;
        if self.shared.share.swap(share, Ordering::AcqRel) != share {
            self.shared.state.lock().last = None;
        }
    }
    /// Keep the WebView and encoder running when an output setting changes.
    /// Only the next recovery needs a new URL.
    pub(super) fn change(&mut self, plan: Plan, stage: &str) {
        *self.shared.url.lock() = plan.url(stage);
        *self.shared.render.lock() = (plan.rate, plan.clear);
        self.plan = plan;
    }
    pub(super) fn report(&self) -> Value {
        let state = self.shared.state.lock();
        let still = state.last.map(|t| t.elapsed());
        let (w, h) = self.plan.size();
        #[cfg(test)]
        let still = match &self.task {
            Some(_) => still,
            None if self.shared.lose.load(Ordering::Acquire) => Some(Duration::from_secs(60)),
            None => Some(Duration::ZERO),
        };
        json!({
            "venue": self.plan.venue, "name": self.plan.name(), "size": [w, h],
            "rate": self.plan.rate, "card": state.card,
            "sending": still.is_some_and(|t| t < STILL),
            "still": still.map(|t| t.as_millis() as u64),
            "frames": self.shared.frames.load(Ordering::Relaxed),
            "pages": state.pages, "senders": state.senders, "devices": state.devices,
            "fault": (!state.fault.is_empty()).then_some(&state.fault),
        })
    }
    #[cfg(test)]
    pub(super) fn lose(&self) {
        self.shared.lose.store(true, Ordering::Release);
    }
    #[cfg(test)]
    pub(super) fn lose_both(&self) {
        self.shared.lose_both.store(true, Ordering::Release);
    }
    #[cfg(test)]
    pub(super) fn pretend(&self, taken: bool) {
        self.shared.lose.store(taken, Ordering::Release);
        let fault = if taken { TAKEN } else { "" };
        self.shared.state.lock().fault = fault.into();
    }
    /// The window is looking, which keeps small pictures coming for a second.
    /// Answers with what the page says it draws.
    pub(super) fn look(&self, rate: u32) -> String {
        *self.shared.looked.lock() = Some((Instant::now(), rate.max(1)));
        self.shared.told.lock().clone()
    }
}

/// Windows' errors with their number, and ours as they are written.
fn told(e: &windows::core::Error) -> String {
    match e.code() {
        E_ABORT => e.message(),
        _ => e.to_string(),
    }
}
/// A graphics card by Windows' order. The first is what OBS uses too.
fn adapter(card: u32) -> Win<IDXGIAdapter1> {
    unsafe { CreateDXGIFactory1::<IDXGIFactory1>()?.EnumAdapters1(card) }
}
/// Whether the graphics card has memory for one more picture.
pub(super) fn room_for_another() -> Result<()> {
    let mut m = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
    unsafe {
        adapter(0)?.cast::<IDXGIAdapter3>()?.QueryVideoMemoryInfo(
            0,
            DXGI_MEMORY_SEGMENT_GROUP_LOCAL,
            &mut m,
        )?;
    }
    ensure!(
        m.Budget.saturating_sub(m.CurrentUsage) >= SPARE,
        "The graphics card has no memory left for a second picture"
    );
    Ok(())
}

/// Handles the messages that are due, after waiting for one at most `wait`.
fn turn(wait: Duration) {
    let mut m = MSG::default();
    unsafe {
        MsgWaitForMultipleObjects(None, false, wait.as_millis() as u32, QS_ALLINPUT);
        while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&m);
            DispatchMessageW(&m);
        }
    }
}
fn wait<T>(shared: &Shared, what: &str, answer: &mpsc::Receiver<Win<Option<T>>>) -> Win<T> {
    let until = Instant::now() + OPENING;
    loop {
        turn(Duration::from_millis(10));
        match answer.try_recv() {
            Ok(v) => return v?.ok_or_else(|| E_FAIL.into()),
            Err(mpsc::TryRecvError::Empty) if !shared.stopped() && Instant::now() < until => {}
            Err(_) => {
                return Err(windows::core::Error::new(
                    E_ABORT,
                    format!("The {what} did not start"),
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::sender::Claim;
    use super::*;

    #[test]
    fn a_stream_only_draws_extra_frames_while_spout_is_sharing() {
        let shared = Shared::default();
        *shared.render.lock() = (60, true);
        assert_eq!(shared.rendering(Some(15)), (15, true));
        shared.share.store(true, Ordering::Release);
        assert_eq!(shared.rendering(Some(15)), (60, true));
        assert_eq!(shared.rendering(None), (60, true));
        shared.share.store(false, Ordering::Release);
        assert_eq!(shared.rendering(Some(24)), (24, true));
    }

    #[test]
    fn an_output_is_one_of_two_venues_at_30_or_60() {
        let read = |v: Value| Plan::read(&v);
        let orbit = read(json!({"venue": "orbit"})).unwrap();
        assert_eq!((orbit.rate, orbit.clear), (30, false));
        assert_eq!(
            (orbit.size(), orbit.name()),
            ((1920, 1080), "Selecta Orbit")
        );
        let small = read(json!({"venue": "simple", "rate": 60})).unwrap();
        assert_eq!(small.rate, 60);
        assert_eq!((small.size(), small.name()), ((1280, 720), "Selecta"));
        for wrong in [
            json!({}),
            json!({"venue": "eclipse"}),
            json!({"venue": "orbit", "rate": 45}),
            json!({"venue": "orbit", "rate": "60"}),
        ] {
            assert!(read(wrong.clone()).is_err(), "{wrong}");
        }
    }
    #[test]
    fn a_name_in_use_is_told_in_the_words_that_are_looked_for() {
        let name = format!("test {}", std::process::id());
        let first = Claim::take(&name).ok().unwrap();
        assert_eq!(told(&Claim::take(&name).err().unwrap()), TAKEN);
        drop(first);
        assert!(Claim::take(&name).is_ok());
    }
}
