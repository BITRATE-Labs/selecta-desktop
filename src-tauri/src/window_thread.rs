//! Nothing modal and nothing slow runs on the window's thread. While it is
//! held no reply, event or picture reaches the page and every deck stands
//! still, as it did for as long as the title bar's menu was open.
use crate::{desk::Desk, dialogs};
use std::{
    env, fs,
    path::Path,
    process::exit,
    ptr::null,
    sync::{Arc, mpsc},
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};
use windows::core::HSTRING;
use windows_sys::Win32::{
    Foundation::CloseHandle,
    System::{StationsAndDesktops::*, Threading::*},
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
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

/// What waits for an answer without a thread of its own.
const WAITS: [&str; 22] = [
    // No window is open, before the start or after the end.
    "main.rs check_files",
    "main.rs could_not_start",
    "main.rs main",
    "window_close.rs finish",
    // On the thread that `window_close::ask` starts.
    "clock_guard.rs ask_close",
    "clock_guard.rs confirm",
    // On the worker of a `request`.
    "beatport.rs propose_file",
    "connect.rs choose_database",
    "cuts.rs sample_source",
    "folders.rs add_folder",
    "media.rs pick_playlist",
    "music.rs music_folders",
    "other.rs select_other",
    "playlist_package.rs export_playlist",
    "purchases.rs set_purchases",
    "single.rs link_reference",
    "sources.rs xml_source",
    "takes.rs recordings",
    "transfer.rs transfer_folder",
    "visuals.rs change_logo",
    "visuals.rs export_layout",
    "visuals.rs import_media",
];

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
            for menu in ["TrackPopupMenu", "popup"] {
                assert!(!text.contains(menu), "{name}: {menu}. Use a Flyout");
            }
            for wait in [
                "FileDialog::new",
                "MessageDialog::new",
                "MessageBoxW(",
                "TaskDialogIndirect(",
            ] {
                for (at, _) in text.match_indices(wait) {
                    let start = text[..at].rfind("fn ").unwrap();
                    let end = text[at..].find("fn ").map_or(text.len(), |n| at + n);
                    let called = text[start + 3..].split(['(', '<']).next().unwrap();
                    assert!(
                        text[start..end].contains("thread::spawn(")
                            || WAITS.contains(&format!("{name} {called}").as_str()),
                        "{name}: {wait} in {called} belongs on its own thread"
                    );
                }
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
/// Replies from the desk go on arriving, and none was late since the last look.
fn answers(w: &WebviewWindow, open: &str) {
    for _ in 0..3 {
        let before = read(w, "window.replies").unwrap_or_else(|| panic!("{open} holds the window"));
        until(w, open, &format!("window.replies > {before} + 5"));
    }
    let slowest = read(w, "[slowest, (slowest = 0)][0]").unwrap();
    note(&format!("{open}: {slowest} ms"));
    // 2 to 60 ms as a rule. The freeze a DJ reported was 2 s.
    assert!(
        slowest.parse::<u32>().unwrap() < 1000,
        "{open} held the window for {slowest} ms"
    );
}

/// Input as it comes from the mouse or the keyboard, through the browser.
fn input(w: &WebviewWindow, method: &'static str, event: serde_json::Value) {
    w.with_webview(move |platform| unsafe {
        let core = platform.controller().CoreWebView2().unwrap();
        let event = HSTRING::from(event.to_string());
        core.CallDevToolsProtocolMethod(&HSTRING::from(method), &event, None)
            .unwrap();
    })
    .unwrap();
}
/// Left of the middle, which a small memory pad gives to its Remove button.
fn right_click(w: &WebviewWindow, q: &str) {
    let free = format!(
        "!!(window.spot = (() => {{
           const e = document.querySelector('{q}');
           if (!e || e.disabled) return;
           e.scrollIntoView({{ block: 'nearest' }});
           const r = e.getBoundingClientRect();
           const at = [r.x + r.width / 4, r.y + r.height / 2];
           return e.contains(document.elementFromPoint(...at)) && at }})())"
    );
    until(w, q, &free);
    let at = read(w, "spot").unwrap();
    let (x, y): (f64, f64) = serde_json::from_str(&at).unwrap();
    for (kind, buttons) in [("mousePressed", 2), ("mouseReleased", 0)] {
        input(
            w,
            "Input.dispatchMouseEvent",
            serde_json::json!({ "type": kind, "x": x, "y": y, "button": "right",
                "buttons": buttons, "clickCount": 1 }),
        );
    }
}

/// Every visible window of the browser, which shows the menu of a text field.
fn browser_windows(w: &WebviewWindow) -> Vec<isize> {
    unsafe extern "system" fn add(window: windows_sys::Win32::Foundation::HWND, l: isize) -> i32 {
        // SAFETY: `l` is the pair passed below, for this call only.
        let (browser, found) = unsafe { &mut *(l as *mut (u32, Vec<isize>)) };
        let mut process = 0;
        unsafe { GetWindowThreadProcessId(window, &mut process) };
        if process == *browser && unsafe { IsWindowVisible(window) } != 0 {
            found.push(window as isize);
        }
        1
    }
    let (tx, rx) = mpsc::channel();
    w.with_webview(move |platform| unsafe {
        let mut browser = 0;
        let core = platform.controller().CoreWebView2().unwrap();
        core.BrowserProcessId(&mut browser).unwrap();
        let _ = tx.send(browser);
    })
    .unwrap();
    let browser = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let mut found = (browser, vec![]);
    // SAFETY: `found` outlives the call.
    unsafe { EnumWindows(Some(add), &raw mut found as isize) };
    found.1
}

fn escape(w: &WebviewWindow) {
    w.eval(
        "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))",
    )
    .unwrap();
}

/// The focus and the loop for a move or a size on the window's thread.
fn focus(window: isize) -> GUITHREADINFO {
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: queries that accept any handle, into a struct of this size.
    unsafe {
        let thread = GetWindowThreadProcessId(window as _, std::ptr::null_mut());
        GetGUIThreadInfo(thread, &mut info);
    }
    info
}
/// Waits for the loop to start with the keys, or to end and give them back.
fn moving(window: isize, yes: bool) {
    let end = Instant::now() + Duration::from_secs(20);
    loop {
        let info = focus(window);
        if (info.flags & GUI_INMOVESIZE != 0) == yes
            && !info.hwndFocus.is_null()
            && (info.hwndFocus as isize == window) == yes
        {
            return;
        }
        assert!(
            Instant::now() < end,
            "moving is not {yes}, flags {}, {window} moves, {:?} has the keys",
            info.flags,
            info.hwndFocus
        );
        thread::sleep(Duration::from_millis(20));
    }
}
/// Presses keys where the focus is, and says where the window is then.
fn keys(window: isize, keys: &[u16]) {
    for key in keys {
        // SAFETY: posting to a window that has since closed fails harmlessly.
        unsafe { PostMessageW(focus(window).hwndFocus, WM_KEYDOWN, *key as usize, 0) };
        thread::sleep(Duration::from_millis(60));
    }
}

/// One track, and a recording of a moment of silence.
fn fill(w: &WebviewWindow) {
    let music = Path::new(&env::var_os(ROOT).unwrap()).with_file_name("Music");
    fs::create_dir(&music).unwrap();
    fs::write(
        music.join("One.wav"),
        selecta_engine::demo::study(0).unwrap().0,
    )
    .unwrap();
    let desk = w.state::<Arc<Desk>>();
    assert_eq!(desk.lib.import(&music).unwrap().0, 1);
    w.eval(
        "window.old = true;
         const ask = (req) => __TAURI_INTERNALS__.invoke('request', { req });
         ask({ cmd: 'start', replay: true, wav: true })
           .then(() => new Promise((r) => setTimeout(r, 1500)))
           .then(() => ask({ cmd: 'stop' })).then(() => location.reload());",
    )
    .unwrap();
}

fn exercise(w: &WebviewWindow) {
    let page = "!!document.querySelector('header [data-drag]')";
    until(w, "the page", page);
    fill(w);
    until(w, "the page again", &format!("!window.old && {page}"));
    until(w, "the track", "!!document.querySelector('.song')");
    w.eval(
        "window.replies = window.slowest = 0;
         (async () => { for (;;) {
           const t = performance.now();
           await __TAURI_INTERNALS__.invoke('transport_view');
           slowest = Math.round(Math.max(slowest, performance.now() - t));
           replies++; await new Promise((r) => setTimeout(r, 10));
         } })();
         window.press = (q) => document.querySelector(q).click();
         window.caption = (action) => void __TAURI_INTERNALS__.invoke('caption', { action });",
    )
    .unwrap();
    until(w, "replies", "replies > 20");
    w.eval("slowest = 0").unwrap();
    answers(w, "nothing");
    let menu = |label: &str| {
        format!("!!document.querySelector('dialog.libraryMenu[open][aria-label=\"{label}\"]')")
    };
    let page_menu = |what: &str, q: &str, label: &str| {
        if q.is_empty() {
            let space = serde_json::json!({ "type": "rawKeyDown", "modifiers": 1,
                "key": " ", "code": "Space", "windowsVirtualKeyCode": 32 });
            input(w, "Input.dispatchKeyEvent", space);
        } else {
            right_click(w, q);
        }
        until(w, what, &menu(label));
        answers(w, what);
    };
    let closed = |label: &str| until(w, "the end of a menu", &format!("!({})", menu(label)));
    for (what, q, label) in [
        ("the title bar's menu", "header strong[data-drag]", "Window"),
        ("the logo's menu", "[data-id=window-menu]", "Window"),
        ("Alt+Space", "", "Window"),
        ("a track's menu", ".song", "Track actions"),
    ] {
        page_menu(what, q, label);
        escape(w);
        closed(label);
    }
    page_menu("a track's menu", ".song", "Track actions");
    w.eval("press('dialog [data-load=\"0\"]')").unwrap();
    closed("Track actions");
    for (what, before, q, label) in [
        (
            "a pad's menu",
            &["[data-id=mode-0-hot]", ".bank.hot [data-id=pad-0-0]"][..],
            "[data-id=pad-0-0].assigned",
            "Cue actions",
        ),
        ("a deck's menu", &[], ".deckHead", "Track actions"),
        (
            "a memory pad's menu",
            &["[data-id=mode-0-memory]", "[data-id=memory-0-7]"],
            "[data-id=memory-0-0]",
            "Cue actions",
        ),
        (
            "a recording's menu",
            &["[data-id=takes]"],
            ".recordingRow",
            "Recording",
        ),
    ] {
        for q in before {
            until(w, q, &format!("!!document.querySelector('{q}:enabled')"));
            w.eval(format!("press('{q}')")).unwrap();
        }
        page_menu(what, q, label);
        escape(w);
        closed(label);
    }
    w.eval("document.querySelector('dialog[open] [aria-label=Close]')?.click()")
        .unwrap();
    until(w, "the library", "!document.querySelector('.recordingRow')");

    let shown = browser_windows(w);
    right_click(w, ".search input");
    let end = Instant::now() + Duration::from_secs(20);
    let text = loop {
        if let Some(menu) = browser_windows(w).into_iter().find(|m| !shown.contains(m)) {
            break menu;
        }
        assert!(Instant::now() < end, "a text field's menu did not open");
        thread::sleep(Duration::from_millis(50));
    };
    answers(w, "a text field's menu");
    // SAFETY: posting to a window that has since closed fails harmlessly.
    unsafe { PostMessageW(text as _, WM_KEYDOWN, VK_ESCAPE as usize, 0) };
    let end = Instant::now() + Duration::from_secs(20);
    while browser_windows(w).contains(&text) {
        assert!(Instant::now() < end, "a text field's menu did not close");
        thread::sleep(Duration::from_millis(50));
    }

    let handle = w.hwnd().unwrap().0 as isize;
    let place = || (w.outer_position().unwrap(), w.outer_size().unwrap());
    moving(handle, false);
    for action in ["move", "size"] {
        for (last, changes) in [(VK_RETURN, true), (VK_ESCAPE, false)] {
            let before = place();
            page_menu("Alt+Space", "", "Window");
            w.eval(format!("press('[data-id=window-menu-{action}]')"))
                .unwrap();
            moving(handle, true);
            answers(w, action);
            // The left edge, inwards: a small screen leaves no room to grow.
            keys(handle, &[VK_LEFT, VK_RIGHT, VK_RIGHT, last]);
            moving(handle, false);
            assert_eq!(
                place() != before,
                changes,
                "{action}: {before:?} {:?}",
                place()
            );
            until(w, "the keyboard", "document.hasFocus()");
        }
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
    // Its own hidden desktop: nothing shows or takes focus. WebView2 cannot
    // open on one on GitHub, where nobody is disturbed either.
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
