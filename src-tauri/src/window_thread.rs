//! Nothing modal and nothing slow runs on the window's thread. While it is
//! held no reply, event or picture reaches the page and every deck stands
//! still, as it did for as long as the title bar's menu was open.
use crate::dialogs;
use std::{
    env, fs,
    path::Path,
    process::exit,
    ptr::null,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use windows_sys::Win32::{
    Foundation::CloseHandle,
    System::{StationsAndDesktops::*, Threading::*},
    UI::WindowsAndMessaging::*,
};

const ROOT: &str = "SELECTA_WINDOW_THREAD_LAB";

fn sources(dir: &Path, read: &mut impl FnMut(&str, &str)) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            sources(&path, read);
        } else if path.extension().is_some_and(|e| e == "rs") {
            let name = path.file_name().unwrap().to_str().unwrap();
            read(name, &fs::read_to_string(&path).unwrap());
        }
    }
}

#[test]
fn no_command_or_native_menu_runs_on_the_window_thread() {
    let mut commands = 0;
    sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut |name, text| {
            if name == "window_thread.rs" {
                return;
            }
            // Tauri runs a command that is not async inside a WebView2 event.
            for after in text.split("#[tauri::command").skip(1) {
                let line = after.lines().find(|l| l.contains("fn ")).unwrap();
                assert!(line.contains("async fn "), "{name}: {line} is not async");
                commands += 1;
            }
            assert!(!text.contains("TrackPopupMenu"), "{name}: use a Flyout");
            // These wait for an answer. Each one here has its own thread or
            // stands where no window is open, before the start or after the end.
            for wait in ["MessageBoxW", "TaskDialogIndirect", "MessageDialog::new"] {
                let known = ["clock_guard.rs", "dialogs.rs", "main.rs", "window_close.rs"];
                assert!(
                    !text.contains(wait) || known.contains(&name),
                    "{name}: {wait} belongs on its own thread"
                );
            }
        },
    );
    assert!(commands >= 8, "found {commands} commands");
}

/// For the test that started this process. It has no other output.
fn note(text: &str) {
    use std::io::Write;
    let file = Path::new(&env::var_os(ROOT).unwrap()).with_extension("txt");
    let mut file = fs::File::options()
        .create(true)
        .append(true)
        .open(file)
        .unwrap();
    writeln!(file, "{text}").unwrap();
}
/// What the page says now, or nothing when its window is held.
fn read(w: &WebviewWindow, script: &str) -> Option<String> {
    let (tx, rx) = mpsc::channel();
    w.eval_with_callback(script, move |v| drop(tx.send(v)))
        .ok()?;
    rx.recv_timeout(Duration::from_secs(5)).ok()
}
fn until(w: &WebviewWindow, what: &str, script: &str) {
    let end = Instant::now() + Duration::from_secs(60);
    while read(w, script).as_deref() != Some("true") {
        assert!(Instant::now() < end, "{what} did not come");
        thread::sleep(Duration::from_millis(50));
    }
}
/// Replies from the desk go on arriving.
fn answers(w: &WebviewWindow, open: &str) {
    for _ in 0..3 {
        let before = read(w, "window.replies").unwrap_or_else(|| panic!("{open} holds the window"));
        until(w, open, &format!("window.replies > {before} + 5"));
    }
    note(&format!(
        "{open}: {} ms",
        read(w, "[slowest, (slowest = 0)][0]").unwrap()
    ));
}

/// Waits for Windows to start or end its own loop for a move or a size.
fn moving(window: isize, yes: bool) {
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    let end = Instant::now() + Duration::from_secs(20);
    while (info.flags & GUI_INMOVESIZE != 0) != yes || info.hwndActive.is_null() {
        assert!(Instant::now() < end, "moving is not {yes}");
        thread::sleep(Duration::from_millis(20));
        // SAFETY: queries that accept any handle, into a struct of this size.
        unsafe {
            let thread = GetWindowThreadProcessId(window as _, std::ptr::null_mut());
            GetGUIThreadInfo(thread, &mut info);
        }
    }
}

fn exercise(w: &WebviewWindow) {
    until(
        w,
        "the page",
        "!!document.querySelector('header [data-drag]')",
    );
    w.eval(
        "window.replies = window.slowest = 0;
         (async () => { for (;;) {
           const t = performance.now();
           await __TAURI_INTERNALS__.invoke('transport_view');
           slowest = Math.round(Math.max(slowest, performance.now() - t));
           replies++; await new Promise((r) => setTimeout(r, 10));
         } })();
         window.press = (q, type, more) => document.querySelector(q)
           .dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...more }));
         window.caption = (action) => void __TAURI_INTERNALS__.invoke('caption', { action });",
    )
    .unwrap();
    answers(w, "nothing");
    let menu = "!!document.querySelector('[data-id=window-menu-close]')";
    for (what, open) in [
        (
            "the title bar's menu",
            "press('header [data-drag]', 'contextmenu', { clientX: 90, clientY: 9 })",
        ),
        ("the logo's menu", "press('[data-id=window-menu]', 'click')"),
        (
            "Alt+Space",
            "dispatchEvent(new KeyboardEvent('keydown', { altKey: true, code: 'Space', key: ' ' }))",
        ),
    ] {
        w.eval(open).unwrap();
        until(w, what, menu);
        answers(w, what);
        w.eval("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
            .unwrap();
        until(w, "Escape", &format!("!({menu})"));
    }
    let handle = w.hwnd().unwrap().0 as isize;
    for action in ["move", "size"] {
        w.eval(format!("caption('{action}')")).unwrap();
        moving(handle, true);
        answers(w, action);
        unsafe { PostMessageW(handle as _, WM_CANCELMODE, 0, 0) };
        moving(handle, false);
    }
    for (what, open) in [
        (
            "a file dialog",
            "void __TAURI_INTERNALS__.invoke('request', { req: { cmd: 'visuals', action: 'import' } })",
        ),
        ("the close question", "caption('close')"),
    ] {
        w.eval(open).unwrap();
        let end = Instant::now() + Duration::from_secs(30);
        let dialog = loop {
            if let Some(d) = dialogs::open().pop() {
                break d;
            }
            assert!(Instant::now() < end, "{what} did not open");
            thread::sleep(Duration::from_millis(50));
        };
        answers(w, what);
        dialog.answer("Cancel", Duration::from_secs(10)).unwrap();
        answers(w, "its Cancel");
    }
}

/// Whether this is the process the test below starts on a hidden desktop.
pub fn hidden() -> bool {
    env::var_os(ROOT).is_some()
}

/// Called with the desk open.
pub fn drive(w: &WebviewWindow) {
    if !hidden() {
        return;
    }
    let w = w.clone();
    thread::spawn(move || {
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| exercise(&w))).is_err() {
            exit(1);
        }
        // The answer that closes the window ends this process with 0.
        w.close().unwrap();
        note("closing");
        let end = Instant::now() + Duration::from_secs(30);
        while Instant::now() < end {
            if let Some(d) = dialogs::open().pop() {
                let _ = d.answer("Close Selecta", Duration::from_secs(10));
            }
            thread::sleep(Duration::from_millis(50));
        }
        exit(2);
    });
}

#[test]
#[ignore = "the window of the test below"]
fn window() {
    let root = env::var_os(ROOT).expect("run the test below");
    std::panic::set_hook(Box::new(|info| note(&info.to_string())));
    let exe = env::current_exe().unwrap().into_os_string();
    crate::launch(&[exe, "--lab".into(), root, "look".into()]).unwrap();
}

#[test]
fn the_desk_goes_on_while_menus_and_dialogs_are_open() {
    let dir = tempfile::tempdir().unwrap();
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    // Its own hidden desktop: nothing shows or takes focus. GitHub runs as an
    // administrator, whose WebView2 opens only on the normal desktop.
    let shown = env::var_os("GITHUB_ACTIONS").is_some();
    let mut desktop = wide(&format!("SelectaWindow-{}", std::process::id()));
    let mut command = wide(&format!(
        "\"{}\" --ignored --exact window_thread::window --nocapture",
        env::current_exe().unwrap().display()
    ));
    let environment: Vec<u16> = env::vars()
        .filter(|(k, _)| !k.starts_with('='))
        .chain([
            (ROOT.into(), dir.path().join("one").display().to_string()),
            (
                "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS".into(),
                "--mute-audio --disable-gpu".into(),
            ),
        ])
        .flat_map(|(k, v)| wide(&format!("{k}={v}")))
        .chain([0])
        .collect();
    // SAFETY: every string ends in a zero and outlives the call that reads it.
    let code = unsafe {
        let hidden = CreateDesktopW(desktop.as_ptr(), null(), null(), 0, 0x1000_0000, null());
        assert!(!hidden.is_null());
        let start = STARTUPINFOW {
            cb: size_of::<STARTUPINFOW>() as u32,
            lpDesktop: if shown {
                std::ptr::null_mut()
            } else {
                desktop.as_mut_ptr()
            },
            ..Default::default()
        };
        let mut child = PROCESS_INFORMATION::default();
        let started = CreateProcessW(
            null(),
            command.as_mut_ptr(),
            null(),
            null(),
            0,
            CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            environment.as_ptr().cast(),
            null(),
            &start,
            &mut child,
        );
        assert!(started != 0, "{}", std::io::Error::last_os_error());
        WaitForSingleObject(child.hProcess, 200_000);
        let mut code = 0;
        GetExitCodeProcess(child.hProcess, &mut code);
        TerminateProcess(child.hProcess, 3);
        CloseHandle(child.hThread);
        CloseHandle(child.hProcess);
        CloseDesktop(hidden);
        code
    };
    let notes = fs::read_to_string(dir.path().join("one.txt")).unwrap_or_default();
    println!("{notes}");
    assert!(
        code == 0 && notes.ends_with("closing\n"),
        "code {code}\n{notes}"
    );
}
