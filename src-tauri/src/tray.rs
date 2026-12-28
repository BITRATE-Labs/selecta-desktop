//! Tray mode: a second, small process that shows only a tray icon. Closing the
//! window runs its full cleanup first, so audio devices and controllers are
//! free. Any launch asks the tray to leave, then opens the window.
use crate::{desk::Desk, invite::lock_file, logs, updates};
use anyhow::{Context, Result};
use selecta_desk::preferences::Settings;
use selecta_room::playlists::{TRAY_LOCK, in_tray};
use std::{
    ffi::OsString,
    fs::{self, TryLockError},
    path::{Path, PathBuf},
    thread,
    time::Duration,
};
use tauri::{
    Manager,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

/// Left by a launch that wants the window. The tray leaves when it appears.
const OPEN: &str = "incoming-open";
const STEP: Duration = Duration::from_millis(100);

/// `--tray`, on its own.
pub fn requested(args: &[OsString]) -> bool {
    matches!(args, [_, flag] if flag == "--tray")
}

// --- Changing places ------------------------------------------------------

/// Try for five seconds: the process on the way out may still hold a lock.
pub fn patiently<T>(mut f: impl FnMut() -> Result<T>) -> Result<T> {
    for _ in 0..50 {
        if let Ok(v) = f() {
            return Ok(v);
        }
        thread::sleep(STEP);
    }
    f()
}
fn take(root: &Path, name: &str) -> Result<fs::File> {
    let file = lock_file(root, name)?;
    file.try_lock()?;
    Ok(file)
}
/// Hold the tray's place. Drops a request from an earlier swap.
pub fn hold(root: &Path) -> Result<fs::File> {
    let lock = take(root, TRAY_LOCK)?;
    let _ = fs::remove_file(root.join(OPEN));
    Ok(lock)
}
/// Lock the window's place, asking the tray to leave when it holds it.
pub fn take_over(root: &Path, window: &fs::File) -> Result<Result<(), TryLockError>> {
    let mut result = window.try_lock();
    if !matches!(result, Err(TryLockError::WouldBlock)) || !in_tray(root) {
        return Ok(result);
    }
    let request = root.join(OPEN);
    fs::write(&request, b"")?;
    for _ in 0..100 {
        thread::sleep(STEP);
        result = window.try_lock();
        if !matches!(result, Err(TryLockError::WouldBlock)) {
            break;
        }
    }
    let _ = fs::remove_file(request);
    Ok(result)
}
/// A launch wants the window now. An abandoned request is ignored.
fn wanted(root: &Path) -> bool {
    fs::metadata(root.join(OPEN))
        .and_then(|m| m.modified())
        .is_ok_and(|t| t.elapsed().is_ok_and(|age| age < Duration::from_secs(15)))
}

/// Hold the profile and show the icon until a launch or Quit ends it.
pub fn run(root: PathBuf, app_dir: PathBuf) -> Result<()> {
    // A window or another tray that keeps its lock is already serving the DJ.
    let Ok(_tray) = patiently(|| take(&root, TRAY_LOCK)) else {
        return Ok(());
    };
    let Ok(_window) = patiently(|| take(&root, "window.lock")) else {
        return Ok(());
    };
    // Library sharing with other computers would serve this desk from here.
    // Not built: for now it only keeps the library's place.
    let active = crate::profiles::active(&root)?;
    crate::flags::init(&active);
    let _desk = Desk::open(active, app_dir.clone(), String::new(), true)?;
    let app = tauri::Builder::default()
        .setup(move |app| {
            let open = MenuItem::with_id(app, "open", "Open Selecta", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Selecta", true, None::<&str>)?;
            let from_menu = app_dir.clone();
            TrayIconBuilder::with_id("selecta")
                .icon(app.default_window_icon().context("No tray icon")?.clone())
                .tooltip("Selecta (sound off)")
                .menu(&Menu::with_items(app, &[&open, &quit])?)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, e| match e.id().as_ref() {
                    "open" => open_window(&from_menu),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(move |_, e| {
                    // A double-click sends one plain Up, then DoubleClick and Up.
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = e
                    {
                        open_window(&app_dir)
                    }
                })
                .build(app)?;
            let handle = app.handle().clone();
            thread::Builder::new()
                .name("tray-handover".into())
                .spawn(move || {
                    while !wanted(&root) {
                        thread::sleep(STEP);
                    }
                    handle.exit(0);
                })?;
            Ok(())
        })
        .build(crate::context())?;
    app.run(|_, _| {});
    Ok(())
}
/// The new window asks this tray to leave, as any other launch does.
fn open_window(app_dir: &Path) {
    static LAST: parking_lot::Mutex<Option<std::time::Instant>> = parking_lot::Mutex::new(None);
    let mut last = LAST.lock();
    if last.is_some_and(|t| t.elapsed() < Duration::from_secs(5)) {
        return;
    }
    match updates::open_window(app_dir) {
        Ok(()) => *last = Some(std::time::Instant::now()),
        Err(e) => logs::line(&format!("tray: could not open the window. {e}")),
    }
}

// --- Closing the window ---------------------------------------------------

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Answer {
    /// `silence`: the DJ ticked Don't show this again.
    Tray {
        silence: bool,
    },
    Quit,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Step {
    /// Show the tray prompt in the window.
    Ask,
    /// The "Close Selecta?" dialog, as without the tray.
    Confirm,
    Leave {
        tray: bool,
    },
}
/// `shown` is what the answered prompt named. If more has started since, that
/// answer does not count: ask again.
pub fn plan(
    restart: bool,
    settings: &Settings,
    active: &[&str],
    shown: &[&str],
    answer: Option<Answer>,
) -> Step {
    let keep = settings.keep_in_tray;
    match answer {
        _ if restart => Step::Leave { tray: false },
        Some(_) if active.iter().any(|a| !shown.contains(a)) => Step::Ask,
        Some(a) => Step::Leave {
            tray: a != Answer::Quit,
        },
        None if keep && (settings.tray_ask || !active.is_empty()) => Step::Ask,
        None if !keep && settings.confirm_close => Step::Confirm,
        None => Step::Leave { tray: keep },
    }
}
/// Show the prompt in the window, where agents can read and press it too.
pub fn ask(app: &tauri::AppHandle, active: &[&str]) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let _ = window.unminimize();
    let _ = window.set_focus();
    window
        .eval(format!(
            "window.dispatchEvent(new CustomEvent('selecta-closing',{{detail:{}}}))",
            serde_json::json!(active)
        ))
        .is_ok()
}
pub fn shutting_down() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SHUTTINGDOWN};
    // SAFETY: reads one system value.
    unsafe { GetSystemMetrics(SM_SHUTTINGDOWN) != 0 }
}

// --- Start with Windows ---------------------------------------------------

/// The uninstaller removes the same value.
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const NAME: &str = "Selecta";

/// This version's own program, not the launcher: see `updates::open_tray`.
fn startup_command(app_dir: &Path) -> String {
    format!("\"{}\" --tray", app_dir.join("Selecta.exe").display())
}
/// The value, when it starts this copy of Selecta in any version.
fn startup(key: &str, app_dir: &Path) -> Option<String> {
    let base = selecta_room::version::portable_base(app_dir);
    winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey(key)
        .and_then(|k| k.get_value::<String, _>(NAME))
        .ok()
        .filter(|v| {
            v.to_lowercase()
                .starts_with(&format!("\"{}\\", base.display()).to_lowercase())
        })
}
fn set_startup(key: &str, app_dir: &Path, on: bool) -> Result<()> {
    if !on && startup(key, app_dir).is_none() {
        return Ok(()); // Never remove another copy's value.
    }
    let (run, _) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).create_subkey(key)?;
    if on {
        run.set_value(NAME, &startup_command(app_dir))?;
    } else {
        run.delete_value(NAME)?;
    }
    Ok(())
}
pub fn starts_with_windows(app_dir: &Path) -> bool {
    startup(RUN, app_dir).is_some()
}
pub fn start_with_windows(app_dir: &Path, on: bool) -> Result<()> {
    set_startup(RUN, app_dir, on).context("Windows could not save the startup setting")
}
/// After an update, start the version that is running now.
pub fn refresh_startup(app_dir: &Path) {
    if startup(RUN, app_dir).is_some_and(|v| v != startup_command(app_dir))
        && let Err(e) = start_with_windows(app_dir, true)
    {
        logs::line(&format!("{e:#}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn active_sets_always_ask_and_restarts_never_do() {
        let tray = Step::Leave { tray: true };
        let quit = Step::Leave { tray: false };
        let keep = Some(Answer::Tray { silence: false });
        let deck = &["a deck is playing"][..];
        let both = &["a deck is playing", "a recording is running"][..];
        // keep_in_tray, tray_ask, confirm_close, active, shown, answer
        for (on, ask, confirm, active, shown, answer, step) in [
            // Tray off: exactly as before. Silencing the tray prompt earlier
            // does not silence this one.
            (false, true, true, &[][..], &[][..], None, Step::Confirm),
            (false, false, true, deck, &[], None, Step::Confirm),
            (false, true, false, deck, &[], None, quit),
            // Tray on: "Don't show this again" counts only when idle.
            (true, true, false, &[], &[], None, Step::Ask),
            (true, false, true, &[], &[], None, tray),
            (true, false, false, deck, &[], None, Step::Ask),
            (true, true, true, deck, deck, keep, tray),
            (true, false, true, deck, deck, Some(Answer::Quit), quit),
            // An answer covers only what its prompt named.
            (true, true, true, deck, &[], keep, Step::Ask),
            (true, true, true, both, deck, Some(Answer::Quit), Step::Ask),
            (true, true, true, &[], deck, keep, tray),
        ] {
            let settings: Settings = serde_json::from_value(serde_json::json!({
                "keep_in_tray": on, "tray_ask": ask, "confirm_close": confirm,
            }))
            .unwrap();
            assert_eq!(plan(false, &settings, active, shown, answer), step);
            assert_eq!(plan(true, &settings, active, shown, answer), quit);
        }
    }
    #[test]
    fn only_a_lone_flag_means_the_tray() {
        let args = |a: &[&str]| a.iter().map(OsString::from).collect::<Vec<_>>();
        assert!(requested(&args(&["Selecta.exe", "--tray"])));
        for other in [
            &["Selecta.exe"][..],
            &["Selecta.exe", "--tray", "x"],
            &["Selecta.exe", "--invite", "--tray"],
        ] {
            assert!(!requested(&args(other)));
        }
    }
    #[test]
    fn a_launch_takes_over_from_the_tray_but_not_from_a_window() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let window = take(&root, "window.lock").unwrap();
        // An open window answers at once.
        assert!(crate::invite::claim(&root, None).is_err());
        assert!(!root.join(OPEN).exists());
        let tray = hold(&root).unwrap();
        assert!(!wanted(&root));
        let seen = root.clone();
        let leaving = thread::spawn(move || {
            while !wanted(&seen) {
                thread::sleep(Duration::from_millis(5));
            }
            drop((window, tray));
        });
        // A room link carries its code into the new window.
        let lock = crate::invite::claim(
            &root,
            Some(&crate::invite::Activation::Room("ABC123".into())),
        )
        .unwrap();
        assert!(lock.is_some());
        leaving.join().unwrap();
        assert!(!root.join(OPEN).exists() && !root.join("incoming-room").exists());
        assert!(!in_tray(&root));
    }
    #[test]
    fn the_tray_desk_starts_no_audio_or_workers_and_holds_the_library() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Data");
        let desk = Desk::open(root.clone(), dir.path().into(), "agent-tray".into(), true).unwrap();
        thread::sleep(Duration::from_millis(100));
        assert_eq!(Arc::weak_count(&desk), 0, "no worker waits on the desk");
        let v = desk
            .dispatch(serde_json::json!({"cmd": "snapshot"}))
            .unwrap();
        assert_eq!(v["audio"]["running"], false);
        assert_eq!(v["audio"]["devices"], serde_json::json!([]));
        assert!(selecta_room::playlists::writer(&root).is_err());
        assert!(desk.active().is_empty());
        // The window waits for a tray that is still leaving.
        let leaving = thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            drop(desk);
        });
        Desk::new(root, dir.path().into(), "agent-tray".into()).unwrap();
        leaving.join().unwrap();
    }
    #[test]
    fn startup_uses_one_value_and_leaves_other_copies_alone() {
        let key = format!(r"Software\Selecta-test-{:016x}", rand::random::<u64>());
        let (a, b) = (Path::new(r"C:\Some Folder\Selecta"), Path::new(r"D:\Other"));
        assert!(startup(&key, a).is_none());
        set_startup(&key, a, false).unwrap();
        set_startup(&key, a, true).unwrap();
        let value = startup(&key, a);
        set_startup(&key, b, false).unwrap();
        let kept = startup(&key, a);
        let other = startup(&key, b);
        set_startup(&key, a, false).unwrap();
        let gone = startup(&key, a);
        winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
            .delete_subkey(&key)
            .unwrap();
        assert_eq!(
            value.as_deref(),
            Some(r#""C:\Some Folder\Selecta\Selecta.exe" --tray"#)
        );
        assert_eq!((kept, other, gone), (value, None, None));
    }
}
