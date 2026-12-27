//! Windows Explorer drops. WebView2's native file objects preserve the original
//! paths, while HTML drag events still handle playlist rows and deck gestures.
//! No path supplied by a script is accepted as a file selection.
use anyhow::{Result, ensure};
use parking_lot::{Condvar, Mutex};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        COREWEBVIEW2_PROCESS_FAILED_KIND, ICoreWebView2_13, ICoreWebView2File,
        ICoreWebView2ProcessFailedEventArgs2, ICoreWebView2Profile4,
        ICoreWebView2WebMessageReceivedEventArgs, ICoreWebView2WebMessageReceivedEventArgs2,
    },
    ProcessFailedEventHandler, SetPermissionStateCompletedHandler, WebMessageReceivedEventHandler,
    take_pwstr,
};
use windows::core::{HSTRING, Interface, PWSTR};

const TTL: Duration = Duration::from_secs(15);
const MAX_FILES: u32 = 512;

const ORIGINS: &[&str] = &[
    "http://tauri.localhost",
    "https://tauri.localhost",
    #[cfg(debug_assertions)]
    "http://localhost:1420",
];

pub fn script(app: &tauri::App) -> String {
    include_str!("explorer.js")
        .replace("__LOCAL_ORIGINS__", &serde_json::json!(ORIGINS).to_string())
        .replace(
            "__INVOKE_KEY__",
            &serde_json::json!(app.invoke_key()).to_string(),
        )
}

struct Pending {
    at: Instant,
    paths: Vec<PathBuf>,
}

#[derive(Default)]
pub struct Drops {
    staged: Mutex<HashMap<String, Pending>>,
    ready: Condvar,
}
impl Drops {
    fn stage(&self, ticket: String, paths: Vec<PathBuf>) -> bool {
        let mut pending = self.staged.lock();
        pending.retain(|_, p| p.at.elapsed() < TTL);
        if pending.len() >= 8 || pending.contains_key(&ticket) {
            return false;
        }
        pending.insert(
            ticket,
            Pending {
                at: Instant::now(),
                paths,
            },
        );
        self.ready.notify_all();
        true
    }
    pub fn take(&self, ticket: &str) -> Result<Vec<PathBuf>> {
        self.receive(ticket, Duration::from_secs(2))
    }
    // Tauri's async request and the native attachments come from the same
    // message. Either handler can run first. Only the file worker may wait.
    fn receive(&self, ticket: &str, timeout: Duration) -> Result<Vec<PathBuf>> {
        let mut staged = self.staged.lock();
        self.ready
            .wait_while_for(&mut staged, |d| !d.contains_key(ticket), timeout);
        let Some(pending) = staged.remove(ticket) else {
            anyhow::bail!(
                "Couldn't open the drop. Drag local files from File Explorer or use Add music folder."
            )
        };
        ensure!(pending.at.elapsed() < TTL, "Drop the files again");
        Ok(pending.paths)
    }
}

pub(crate) fn local(source: &str) -> bool {
    let Ok(url) = url::Url::parse(source) else {
        return false;
    };
    ORIGINS.contains(&url.origin().ascii_serialization().as_str())
}

// Perform only COM object access on the WebView thread. IO, tags, hashing and
// the library transaction run on the same worker path as a folder import.
fn stage(
    args: &ICoreWebView2WebMessageReceivedEventArgs,
    drops: &Drops,
) -> windows::core::Result<()> {
    unsafe {
        let Ok(extra) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() else {
            return Ok(());
        };
        let Ok(files) = extra.AdditionalObjects() else {
            return Ok(());
        };
        let mut count = 0;
        files.Count(&mut count)?;
        if !(1..=MAX_FILES).contains(&count) {
            return Ok(());
        }
        let mut value = PWSTR::null();
        args.Source(&mut value)?;
        if !local(&take_pwstr(value)) {
            return Ok(());
        }
        args.TryGetWebMessageAsString(&mut value)?;
        let Ok(message) = serde_json::from_str::<serde_json::Value>(&take_pwstr(value)) else {
            return Ok(());
        };
        let req = &message["payload"]["req"];
        if message["cmd"] != "request" || req["cmd"] != "drop_files" {
            return Ok(());
        }
        let Some(ticket) = req["ticket"].as_str() else {
            return Ok(());
        };
        if ticket.len() != 32 || !ticket.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Ok(());
        }
        let mut paths = Vec::with_capacity(count as usize);
        for i in 0..count {
            let file = files.GetValueAtIndex(i)?.cast::<ICoreWebView2File>()?;
            file.Path(&mut value)?;
            let path = PathBuf::from(take_pwstr(value));
            if !path.is_absolute() {
                return Ok(());
            }
            paths.push(path);
        }
        drops.stage(ticket.to_owned(), paths);
        Ok(())
    }
}

/// A crashed or restarted graphics or page process blanks the window for a
/// moment, and nothing else would say so.
pub fn watch_processes(w: &WebviewWindow) -> tauri::Result<()> {
    w.with_webview(|platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let handler = ProcessFailedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                let mut code = 0;
                if let Ok(more) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                    more.ExitCode(&mut code)?;
                }
                selecta_room::logs::line(&format!(
                    "window: {} process failed, exit code {code}",
                    process_name(kind)
                ));
            }
            Ok(())
        }));
        let mut token = 0;
        let _ = core.add_ProcessFailed(&handler, &mut token);
    })
}
fn process_name(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> String {
    match kind.0 {
        0 => "browser".into(),
        1 => "page".into(),
        2 => "unresponsive page".into(),
        6 => "graphics".into(),
        n => format!("helper {n}"),
    }
}

pub fn attach(w: &WebviewWindow, drops: Arc<Drops>) -> tauri::Result<()> {
    w.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                stage(&args, &drops)?;
            }
            Ok(())
        }));
        let mut token = 0;
        // The WebView owns this listener. Dropping it also drops outstanding selections.
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    })
}

/// Selecta's own page may use a microphone for voice chat, so the DJ never
/// meets a browser prompt whose "Block" has no way back. Embedded pages have
/// other addresses and gain nothing. The page still opens one only on a press.
pub fn allow_microphone(w: &WebviewWindow) -> tauri::Result<()> {
    w.with_webview(|platform| unsafe {
        let set = || -> windows::core::Result<()> {
            let profile = platform
                .controller()
                .CoreWebView2()?
                .cast::<ICoreWebView2_13>()?
                .Profile()?
                .cast::<ICoreWebView2Profile4>()?;
            for origin in ORIGINS {
                profile.SetPermissionState(
                    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                    &HSTRING::from(*origin),
                    COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                    &SetPermissionStateCompletedHandler::create(Box::new(|_| Ok(()))),
                )?;
            }
            Ok(())
        };
        if let Err(e) = set() {
            selecta_room::logs::line(&format!("voice: microphone permission not set. {e}"));
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tickets_are_one_use_bounded_and_expire() {
        let d = Drops::default();
        let paths = vec![PathBuf::from("first"), PathBuf::from("second")];
        assert!(d.stage("a".into(), paths.clone()));
        assert!(!d.stage("a".into(), vec![]));
        assert!(d.receive("bad", Duration::ZERO).is_err());
        assert_eq!(d.take("a").unwrap(), paths);
        assert!(d.receive("a", Duration::ZERO).is_err());
        for i in 0..8 {
            assert!(d.stage(i.to_string(), paths.clone()));
        }
        assert!(!d.stage("full".into(), paths.clone()));
        d.staged.lock().get_mut("0").unwrap().at -= TTL;
        assert!(d.take("0").is_err());
        assert!(d.stage("next".into(), paths));
    }
    #[test]
    fn worker_can_receive_a_selection_after_the_request() {
        let d = Arc::new(Drops::default());
        let worker = d.clone();
        let response = std::thread::spawn(move || worker.take("ticket"));
        assert!(d.stage("ticket".into(), vec!["One.wav".into()]));
        assert_eq!(
            response.join().unwrap().unwrap(),
            [PathBuf::from("One.wav")]
        );
    }
    #[test]
    fn only_local_app_documents_may_stage_files() {
        assert!(local("http://tauri.localhost/"));
        assert!(!local("https://tauri.localhost.example/"));
        assert!(!local("https://tauri.localhost@example.org/"));
        assert!(!local("file:///D:/Music/One.wav"));
    }
}
