//! The DJ's webcam. Selecta's window opens it after the DJ's own click and
//! sends each picture here as a JPEG. This holds the newest one in memory for
//! the page in OBS, and decides when the window may open a camera at all.
//! Nothing here is written to disk or to the log except the start choice.
use super::*;
use parking_lot::Condvar;
use std::{
    path::Path,
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

const FILE: &str = "visuals-camera.json";
/// One 1280 x 720 picture is about 60 KB.
const LIMIT: usize = 2_000_000;
const STALE: Duration = Duration::from_secs(1);

#[derive(Default)]
struct Newest {
    /// Grows with every picture and every change to "no picture".
    count: u64,
    picture: Option<(Instant, Arc<[u8]>)>,
}
#[derive(Default)]
pub(super) struct Camera {
    newest: Mutex<Newest>,
    changed: Condvar,
    /// The DJ has it on. Pictures and permission need this.
    open: AtomicBool,
    /// The DJ opened it in this run, so a replug may open it again.
    used: AtomicBool,
    start: AtomicBool,
}

impl Camera {
    pub(super) fn load(root: &Path) -> Arc<Self> {
        let camera = Self::default();
        // A missing or damaged file never turns a camera on.
        let start = visuals::read(root, FILE).is_ok_and(|v| v["start"] == true);
        camera.start.store(start, Ordering::Release);
        Arc::new(camera)
    }
    /// `live`: the picture that goes out has a webcam layer.
    pub(super) fn command(&self, root: &Path, v: &Value, live: bool) -> Result<Value> {
        match v["action"].as_str() {
            Some("open") => self.open.store(true, Ordering::Release),
            Some("close") => {
                self.open.store(false, Ordering::Release);
                self.clear();
            }
            Some("start") => {
                let on = v["on"].as_bool().context("Missing on")?;
                visuals::save(root, FILE, &json!({"start": on}))?;
                self.start.store(on, Ordering::Release);
            }
            Some("settings") => crate::https::camera_settings()?,
            Some("status") => {}
            _ => bail!("Unknown camera action"),
        }
        Ok(json!({
            "on": self.open.load(Ordering::Acquire),
            "start": self.start.load(Ordering::Acquire),
            "live": live,
        }))
    }
    pub(super) fn picture(&self, jpeg: &[u8]) -> Result<()> {
        ensure!(jpeg.len() <= LIMIT, "The camera picture is too large");
        ensure!(jpeg.starts_with(b"\xff\xd8\xff"), "Not a camera picture");
        let mut newest = self.newest.lock();
        // Checked under the lock, so a late picture cannot follow a close.
        ensure!(self.open.load(Ordering::Acquire), "The camera is off");
        newest.count += 1;
        newest.picture = Some((Instant::now(), jpeg.into()));
        self.changed.notify_all();
        Ok(())
    }
    fn clear(&self) {
        let mut newest = self.newest.lock();
        newest.count += 1;
        newest.picture = None;
        self.changed.notify_all();
    }
    /// The next picture after `seen`, or None when there is none to show. A
    /// slow reader gets the newest and never the ones it missed.
    pub(super) fn wait(&self, seen: &mut u64, limit: Duration) -> Option<Arc<[u8]>> {
        let mut newest = self.newest.lock();
        if newest.count == *seen {
            self.changed.wait_for(&mut newest, limit);
        }
        if newest.count == *seen {
            return None;
        }
        *seen = newest.count;
        newest
            .picture
            .as_ref()
            .filter(|(at, _)| at.elapsed() < STALE)
            .map(|(_, jpeg)| jpeg.clone())
    }
    /// Whether the window may open a camera now. `clicked` is WebView2's own
    /// word that a person started this, which no script can say.
    fn allows(&self, clicked: bool) -> bool {
        if !self.open.load(Ordering::Acquire) {
            return false;
        }
        if clicked {
            self.used.store(true, Ordering::Release);
        }
        clicked || self.used.load(Ordering::Acquire) || self.start.load(Ordering::Acquire)
    }
}

pub(super) fn in_layout(layout: &Value) -> bool {
    layout["zones"]
        .as_array()
        .is_some_and(|zones| zones.iter().any(|z| z["content"] == "webcam"))
}
/// A webcam layer in the picture of either venue.
pub(super) fn live(shows: &Value) -> bool {
    ["simple", "orbit"]
        .iter()
        .any(|venue| in_layout(&shows[venue]["layout"]))
}

impl Desk {
    pub(crate) fn camera_picture(&self, jpeg: &[u8]) -> Result<()> {
        self.camera.picture(jpeg)
    }
    pub(super) fn camera_request(&self, v: &Value) -> Result<Value> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Stage),
            "Stage is unavailable"
        );
        let live = self.visuals.shows().is_some_and(|shows| live(&shows));
        let before = self.camera.start.load(Ordering::Acquire);
        let result = self.camera.command(&self.root, v, live)?;
        if v["action"] == "start" && result["start"] != before {
            self.preferences.touched("visuals.camera");
        }
        Ok(result)
    }
}

/// Answers the window's camera requests. Windows' own switch still applies.
#[cfg(windows)]
pub(crate) fn attach(w: &tauri::WebviewWindow, desk: &Arc<Desk>) -> tauri::Result<()> {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
            COREWEBVIEW2_PERMISSION_STATE_DENY, ICoreWebView2PermissionRequestedEventArgs3,
        },
        PermissionRequestedEventHandler, take_pwstr,
    };
    use windows::core::{Interface, PWSTR};
    let camera = desk.camera.clone();
    w.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let handler = PermissionRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = Default::default();
            args.PermissionKind(&mut kind)?;
            if kind != COREWEBVIEW2_PERMISSION_KIND_CAMERA {
                return Ok(());
            }
            // Refuse first, so an error below cannot leave a prompt open.
            args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
            // WebView2 would remember an answer and stop asking.
            args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()?
                .SetSavesInProfile(false)?;
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let mut clicked = Default::default();
            args.IsUserInitiated(&mut clicked)?;
            if crate::explorer::local(&take_pwstr(uri)) && camera.allows(clicked.as_bool()) {
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
            }
            Ok(())
        }));
        let mut token = 0;
        let _ = core.add_PermissionRequested(&handler, &mut token);
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const JPEG: &[u8] = b"\xff\xd8\xff\xe0one";
    const NEXT: &[u8] = b"\xff\xd8\xff\xe0two";
    const NOW: Duration = Duration::ZERO;

    #[test]
    fn pictures_need_the_camera_on_and_a_sane_jpeg() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let camera = Camera::load(dir.path());
        let ask = |action: &str| camera.command(dir.path(), &json!({"action": action}), false);
        assert!(camera.picture(JPEG).is_err());
        ask("open")?;
        camera.picture(JPEG)?;
        assert!(camera.picture(b"RIFF0000WEBP").is_err());
        assert!(camera.picture(b"").is_err());
        let mut large = JPEG.to_vec();
        large.resize(LIMIT + 1, 0);
        assert!(camera.picture(&large).is_err());
        ask("close")?;
        assert!(camera.picture(JPEG).is_err(), "late pictures are dropped");
        assert!(ask("record").is_err());
        Ok(())
    }
    #[test]
    fn a_slow_page_gets_the_newest_and_off_is_told_at_once() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let camera = Camera::load(dir.path());
        let mut seen = 0;
        assert!(camera.wait(&mut seen, NOW).is_none());
        camera.command(dir.path(), &json!({"action":"open"}), false)?;
        camera.picture(JPEG)?;
        camera.picture(NEXT)?;
        assert_eq!(camera.wait(&mut seen, NOW).as_deref(), Some(NEXT));
        assert!(camera.wait(&mut seen, NOW).is_none(), "each picture once");
        // A page that connects later still starts with the newest.
        assert_eq!(camera.wait(&mut 0, NOW).as_deref(), Some(NEXT));
        let waiting = camera.clone();
        let mut at = seen;
        let page = std::thread::spawn(move || {
            let began = Instant::now();
            (
                waiting.wait(&mut at, Duration::from_secs(20)),
                began.elapsed(),
            )
        });
        std::thread::sleep(Duration::from_millis(50));
        camera.command(dir.path(), &json!({"action":"close"}), false)?;
        let (picture, took) = page.join().unwrap();
        assert!(picture.is_none() && took < Duration::from_secs(10));
        // A window that stopped sending leaves nothing to show.
        camera.command(dir.path(), &json!({"action":"open"}), false)?;
        camera.picture(JPEG)?;
        camera.newest.lock().picture.as_mut().unwrap().0 -= STALE;
        assert!(camera.wait(&mut 0, NOW).is_none());
        Ok(())
    }
    #[test]
    fn only_the_dj_opens_it_or_a_start_choice_the_dj_made() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let camera = Camera::load(root);
        let ask = |v: Value| camera.command(root, &v, false);
        assert!(!camera.allows(true), "a click elsewhere opens nothing");
        ask(json!({"action":"open"}))?;
        assert!(!camera.allows(false), "a script opens nothing");
        assert!(camera.allows(true));
        assert!(camera.allows(false), "back after a replug");
        ask(json!({"action":"close"}))?;
        assert!(!camera.allows(false) && !camera.allows(true));
        // After a restart it waits for the DJ again, unless told otherwise.
        let again = Camera::load(root);
        again.command(root, &json!({"action":"open"}), false)?;
        assert!(!again.allows(false));
        ask(json!({"action":"start","on":true}))?;
        assert!(ask(json!({"action":"start"})).is_err());
        let again = Camera::load(root);
        assert!(!again.allows(false), "still off until the window asks");
        let status = again.command(root, &json!({"action":"open"}), true)?;
        assert_eq!(status, json!({"on":true,"start":true,"live":true}));
        assert!(again.allows(false));
        for damaged in ["{", r#"{"version":1,"data":{"start":"yes"}}"#] {
            fs::write(root.join(FILE), damaged)?;
            let status = Camera::load(root).command(root, &json!({"action":"status"}), false)?;
            assert_eq!(status["start"], false);
        }
        Ok(())
    }
    #[test]
    fn the_start_file_holds_one_switch_and_nothing_about_the_camera() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let camera = Camera::load(dir.path());
        camera.command(
            dir.path(),
            &json!({"action":"start","on":true,"deviceId":"f00d","label":"C920"}),
            false,
        )?;
        let saved: Value = serde_json::from_slice(&fs::read(dir.path().join(FILE))?)?;
        assert_eq!(saved, json!({"version":1,"data":{"start":true}}));
        Ok(())
    }
}
