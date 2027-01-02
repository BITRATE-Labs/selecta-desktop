//! Beatport's own sign-in page, in a window of its own. Selecta reads the
//! address Beatport sends the person to at the end and nothing on the page.
use super::*;
use url::Url;

// Public OAuth application identifier also used by Selecta. Identifies the
// web flow, has no account privileges, and is distinct from a client secret.
pub(super) const PUBLIC_CLIENT: &str = "ryZ8LuyQVPqbK2mBX2Hwt4qSMtnWuTYSqBPO92yQ";

const CLOSED: &str = "Sign-in cancelled";
const DENIED: &str = "Beatport didn’t approve the sign-in. Try again.";
const NO_ACCESS: &str = "Beatport doesn’t let this account connect to apps like Selecta.";
const NO_CODE: &str =
    "Beatport didn’t send Selecta a sign-in. Try again. Details are in Help → Diagnostics.";
const OTHER: &str = "Beatport asked for something Selecta can’t open. Sign in at beatport.com in your browser, finish what it asks, then try again here.";
const REFUSED: &str =
    "Beatport isn’t accepting sign-ins from Selecta. Details are in Help → Diagnostics.";
const STATE: &str = "That sign-in didn’t match this one. Start again.";
const OFFLINE: &str = "Can’t reach Beatport. Check your connection and try again.";
const NO_WINDOW: &str = "Selecta couldn’t open the sign-in window. Restart Selecta and try again.";
const BUSY: &str = "Beatport asked us to wait. Try again later.";
const DOWN: &str = "Beatport is temporarily unavailable. Try again later.";
const LATE: &str = "Sign-in timed out. Try again.";

/// Beatport refused the code or the saved sign-in. Nothing to retry with.
#[derive(Debug)]
pub(super) struct Rejected(&'static str);
impl std::fmt::Display for Rejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Rejected {}

/// An answer from Beatport's token address other than 200.
pub(super) fn failure(status: u32) -> anyhow::Error {
    match status {
        400 | 401 => Rejected("Beatport declined the connection. Sign in again.").into(),
        403 => Rejected(NO_ACCESS).into(),
        429 => anyhow!(BUSY),
        500..=599 => anyhow!(DOWN),
        _ => anyhow!("Beatport couldn’t finish connecting ({status}). Try again later."),
    }
}

/// One of OAuth's own error names, which are safe to log. Anything else stays
/// out.
pub(super) fn known(error: &str) -> Option<&'static str> {
    [
        "access_denied",
        "invalid_client",
        "invalid_grant",
        "invalid_request",
        "invalid_scope",
        "server_error",
        "temporarily_unavailable",
        "unauthorized_client",
        "unsupported_grant_type",
        "unsupported_response_type",
    ]
    .into_iter()
    .find(|name| *name == error)
}

#[derive(Debug, PartialEq)]
enum Step {
    Stay,
    /// The end: Beatport's one-use code.
    Done(Zeroizing<String>),
    Failed(&'static str),
    /// A link the person chose that isn't part of signing in.
    Leave,
    Block,
}

fn secure_host(url: &Url) -> Option<&str> {
    url.host_str().filter(|_| {
        url.scheme() == "https"
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

/// What to do with an address before the window opens it.
fn step(url: &Url, state: &str, clicked: bool, redirected: bool) -> Step {
    // Selecta can't know which return address Beatport has on file. Only
    // Beatport was given this state, so a redirect that carries it back with
    // a code or an error is the answer wherever it points. It never opens.
    let has = |name: &str| url.query_pairs().any(|(k, _)| k == name);
    if redirected
        && (has("code") || has("error"))
        && url.query_pairs().any(|(k, v)| k == "state" && v == state)
    {
        return answer(url, state);
    }
    let Some(host) = secure_host(url) else {
        return if redirected {
            Step::Failed(OTHER)
        } else {
            Step::Block
        };
    };
    let finish = match host {
        "api.beatport.com" => url.path() == "/v4/auth/o/post-message/",
        "account.beatport.com" => url.path() == "/o/post-message/",
        "www.beatport.com" | "beatport.com" => has("code") || has("error"),
        _ => false,
    };
    if finish {
        return answer(url, state);
    }
    match host {
        "api.beatport.com" | "account.beatport.com" => Step::Stay,
        _ if redirected => Step::Failed(OTHER),
        _ if clicked => Step::Leave,
        _ => Step::Block,
    }
}

fn answer(url: &Url, state: &str) -> Step {
    let all = |name: &str| -> Vec<_> {
        url.query_pairs()
            .filter(|(k, _)| k == name)
            .map(|(_, v)| Zeroizing::new(v.into_owned()))
            .collect()
    };
    if let Some(error) = all("error").first() {
        return Step::Failed(match error.as_str() {
            "access_denied" => DENIED,
            "unauthorized_client" | "invalid_scope" => REFUSED,
            "temporarily_unavailable" | "server_error" => DOWN,
            _ => NO_CODE,
        });
    }
    let [code] = &mut all("code")[..] else {
        return Step::Failed(NO_CODE);
    };
    if !(1..=4096).contains(&code.len()) || !code.bytes().all(|b| b.is_ascii_graphic()) {
        return Step::Failed(NO_CODE);
    }
    if !matches!(&all("state")[..], [s] if s.as_str() == state) {
        return Step::Failed(STATE);
    }
    Step::Done(std::mem::take(code))
}

/// For the log: host, path and parameter names. Values stay out, and so does
/// anything in a path that could be a name, a number or a key. OAuth's own
/// error names are the one exception.
fn trace(url: &Url) -> String {
    let plain = |s: &str| {
        if s.len() <= 24
            && s.bytes().filter(u8::is_ascii_digit).count() < 2
            && s.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"-_".contains(&b))
        {
            s.to_owned()
        } else {
            "…".into()
        }
    };
    let path: Vec<_> = url.path().split('/').map(plain).collect();
    let names: Vec<_> = url
        .query_pairs()
        .map(|(k, v)| match known(&v) {
            Some(error) if k == "error" => format!("error={error}"),
            _ => plain(&k),
        })
        .collect();
    format!(
        "{}{} [{}]",
        url.host_str().unwrap_or(url.scheme()),
        path.join("/"),
        names.join(" ")
    )
}

/// The rehearsal's pages stand in for Beatport's: 127.0.0.1 for api,
/// 127.0.0.2 for account and 127.0.0.3 for www, all on one port. The rules
/// above then apply to them unchanged.
fn mapped(url: Url, stand_in: Option<u16>) -> Url {
    let host = match url.host_str() {
        Some("127.0.0.1") => "api.beatport.com",
        Some("127.0.0.2") => "account.beatport.com",
        Some("127.0.0.3") => "www.beatport.com",
        _ => return url,
    };
    if stand_in.is_none() || url.scheme() != "http" || url.port() != stand_in {
        return url;
    }
    Url::parse(&format!(
        "https://{host}{}",
        &url[url::Position::BeforePath..]
    ))
    .unwrap_or(url)
}

/// Removes what a sign-in window kept. Its browser needs a moment to let go.
pub(super) fn clear(folder: PathBuf) {
    std::thread::spawn(move || {
        for _ in 0..100 {
            if !folder.exists() || fs::remove_dir_all(&folder).is_ok() {
                return;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        logs::line("beatport sign-in: the window's folder is still in use");
    });
}

/// Removes what earlier runs left. Each folder by itself, so a slow one
/// can't take a new sign-in's folder with it.
pub(super) fn clear_old(folder: &Path) {
    for old in fs::read_dir(folder).into_iter().flatten().flatten() {
        clear(old.path());
    }
}

const LABEL: &str = "beatport-signin-";

/// Brings an open sign-in window forward.
pub(super) fn show(app: &tauri::AppHandle) {
    for (label, w) in app.webview_windows() {
        if label.starts_with(LABEL) {
            let _ = w.set_focus();
        }
    }
}

/// Opens the window and waits for the end of the sign-in. Returns the form
/// that trades Beatport's code for a connection.
#[cfg(windows)]
pub(super) fn sign_in(
    app: &tauri::AppHandle,
    epoch: u64,
    folder: &Path,
    stand_in: Option<u16>,
    current: impl Fn() -> bool,
) -> Result<Zeroizing<String>> {
    let attempt = oauth::Attempt::fixed(oauth::Provider::Beatport);
    let mut start = attempt.url(PUBLIC_CLIENT)?;
    if let Some(port) = stand_in {
        let page = &start[url::Position::BeforePath..];
        start = Url::parse(&format!("http://127.0.0.1:{port}{page}"))?;
    }
    // Windows' own reason goes to the log.
    let no_window = |e: anyhow::Error| {
        logs::line(&format!("beatport sign-in: no window. {e:#}"));
        anyhow!(NO_WINDOW)
    };
    let data = fs::create_dir_all(folder)
        .and_then(|()| tempfile::Builder::new().prefix("page-").tempdir_in(folder))
        .map_err(|e| no_window(e.into()))?
        .keep();
    let (tx, rx) = std::sync::mpsc::channel();
    let label = format!("{LABEL}{epoch}");
    let opened = open(app, &label, &data, start, &attempt.state, stand_in, tx).map_err(no_window);
    let result = opened.and_then(|()| {
        let begun = Instant::now();
        loop {
            ensure!(current(), "Sign-in cancelled");
            ensure!(begun.elapsed() < Duration::from_secs(600), LATE);
            match rx.recv_timeout(Duration::from_millis(75)) {
                Ok(Ok(code)) => return Ok(attempt.form(PUBLIC_CLIENT, &code, None)),
                Ok(Err(message)) => bail!(message),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => (),
                Err(_) => bail!(CLOSED),
            }
        }
    });
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.destroy();
    }
    clear(data);
    result
}
#[cfg(not(windows))]
pub(super) fn sign_in(
    _: &tauri::AppHandle,
    _: u64,
    _: &Path,
    _: Option<u16>,
    _: impl Fn() -> bool,
) -> Result<Zeroizing<String>> {
    bail!("Beatport sign-in needs Windows.")
}

#[cfg(windows)]
type Outcome = std::sync::mpsc::Sender<Result<Zeroizing<String>, &'static str>>;

#[cfg(windows)]
fn sign_in_window(
    app: &tauri::AppHandle,
    label: &str,
    data: &Path,
    stand_in: Option<u16>,
) -> Result<tauri::WebviewWindow> {
    let main = app.get_webview_window("main").context("no main window")?;
    let scale = main.scale_factor()?;
    let (at, size) = (main.outer_position()?, main.outer_size()?);
    let room = main
        .current_monitor()?
        .map_or(720., |m| m.work_area().size.height as f64 / scale - 60.);
    let (width, height) = (480., room.clamp(360., 720.));
    // Empty until `watch` can check every address. Private, in a folder that
    // goes away afterwards, and in no capability, so it has no app commands.
    let w = tauri::WebviewWindowBuilder::new(
        app,
        label,
        tauri::WebviewUrl::External(Url::parse("about:blank")?),
    )
    .title("Sign in to Beatport")
    .owner(&main)?
    .incognito(true)
    .data_directory(data.to_owned())
    // The default arguments would turn off Windows' check for fake pages.
    .additional_browser_args("--no-first-run")
    .devtools(false)
    .on_download(|_, _| false)
    .inner_size(width, height)
    .min_inner_size(360., 360.)
    .minimizable(false)
    .visible(false)
    .focused(stand_in.is_none())
    .build()?;
    let middle = |from: i32, outer: u32, inner: f64| {
        from + ((outer as f64 - inner * scale) / 2.).max(0.) as i32
    };
    w.set_position(tauri::PhysicalPosition::new(
        middle(at.x, size.width, width),
        middle(at.y, size.height, height),
    ))?;
    Ok(w)
}

#[cfg(windows)]
fn open(
    app: &tauri::AppHandle,
    label: &str,
    data: &Path,
    start: Url,
    state: &str,
    stand_in: Option<u16>,
    tx: Outcome,
) -> Result<()> {
    let w = sign_in_window(app, label, data, stand_in)?;
    let closed = tx.clone();
    w.on_window_event(move |e| {
        if matches!(e, tauri::WindowEvent::Destroyed) {
            let _ = closed.send(Err(CLOSED));
        }
    });
    if stand_in.is_some() {
        crate::caption::behind_desktop_work(&w)?;
    }
    let (view, state) = (w.clone(), state.to_owned());
    w.with_webview(move |platform| {
        let failed = tx.clone();
        if let Err(e) = watch(&platform, view, start, state, stand_in, tx) {
            logs::line(&format!("beatport sign-in: no window. {e}"));
            let _ = failed.send(Err(NO_WINDOW));
        }
    })?;
    w.show()?;
    if stand_in.is_some() {
        crate::caption::behind_desktop_work(&w)?;
    }
    Ok(())
}

/// Checks each address before it opens, then opens the first one.
#[cfg(windows)]
fn watch(
    platform: &tauri::webview::PlatformWebview,
    w: tauri::WebviewWindow,
    start: Url,
    state: String,
    stand_in: Option<u16>,
    tx: Outcome,
) -> ::windows::core::Result<()> {
    use ::windows::core::{BOOL, HSTRING, Interface, PWSTR};
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};

    let parse = move |raw: PWSTR| {
        Url::parse(&take_pwstr(raw))
            .ok()
            .map(|u| mapped(u, stand_in))
    };
    let leave = move |url: &Url| {
        logs::line(&format!("beatport sign-in: to the browser {}", trace(url)));
        // A rehearsal never opens the person's browser.
        // Starting it can take seconds, and this is the window's thread.
        if stand_in.is_none() {
            let url = url.clone();
            std::thread::spawn(move || {
                if let Err(e) = crate::https::open_link(&url) {
                    logs::line(&format!("beatport sign-in: {e}"));
                }
            });
        }
    };
    // SAFETY: Runs on the window's own thread. The WebView owns the handlers,
    // and every out value is a local of the documented type.
    unsafe {
        let core = platform.controller().CoreWebView2()?;
        let mut token = 0;
        let end = tx.clone();
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                // Refused unless a rule below allows it.
                args.SetCancel(true)?;
                let (mut raw, mut clicked, mut redirected) = (PWSTR::null(), BOOL(0), BOOL(0));
                args.Uri(&mut raw)?;
                args.IsUserInitiated(&mut clicked)?;
                args.IsRedirected(&mut redirected)?;
                let Some(url) = parse(raw) else { return Ok(()) };
                let next = step(&url, &state, clicked.as_bool(), redirected.as_bool());
                let word = match next {
                    Step::Stay => {
                        args.SetCancel(false)?;
                        "opened"
                    }
                    Step::Done(code) => {
                        let _ = end.send(Ok(code));
                        "finished at"
                    }
                    Step::Failed(message) => {
                        let _ = end.send(Err(message));
                        "stopped at"
                    }
                    Step::Leave => {
                        leave(&url);
                        return Ok(());
                    }
                    Step::Block => "blocked",
                };
                logs::line(&format!("beatport sign-in: {word} {}", trace(&url)));
                Ok(())
            })),
            &mut token,
        )?;
        // wry already refuses every new window. A link the person chose
        // opens in their browser instead.
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetHandled(true)?;
                let (mut raw, mut clicked) = (PWSTR::null(), BOOL(0));
                args.Uri(&mut raw)?;
                args.IsUserInitiated(&mut clicked)?;
                if let Some(url) = parse(raw)
                    && clicked.as_bool()
                    && url.scheme() == "https"
                {
                    leave(&url);
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |core, _| {
                let mut raw = PWSTR::null();
                if let Some(core) = core {
                    core.Source(&mut raw)?;
                    let _ = w.set_title(&title(&take_pwstr(raw)));
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |core, args| {
                let (Some(core), Some(args)) = (core, args) else {
                    return Ok(());
                };
                let (mut ok, mut status, mut http, mut raw) = (
                    BOOL(0),
                    COREWEBVIEW2_WEB_ERROR_STATUS::default(),
                    0,
                    PWSTR::null(),
                );
                args.IsSuccess(&mut ok)?;
                args.WebErrorStatus(&mut status)?;
                if let Ok(more) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                    more.HttpStatusCode(&mut http)?;
                }
                core.Source(&mut raw)?;
                let url = parse(raw);
                if (ok.as_bool() && http < 400)
                    || status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED
                {
                    return Ok(());
                }
                if let Some(url) = &url {
                    logs::line(&format!(
                        "beatport sign-in: answer {http}, error {} at {}",
                        status.0,
                        trace(url)
                    ));
                }
                if let Some(message) = trouble(
                    http,
                    url.is_some_and(|u| u.path().ends_with("/o/authorize/")),
                ) {
                    let _ = tx.send(Err(message));
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.Navigate(&HSTRING::from(start.as_str()))
    }
}

/// The page's own address, so the person can see whose page this is. A page
/// can't change this text.
fn title(address: &str) -> String {
    let shown = address.split(['?', '#']).next().unwrap_or_default();
    let shown: String = shown.chars().take(120).collect();
    if shown.starts_with("http") {
        format!("{shown} · Sign in to Beatport")
    } else {
        "Sign in to Beatport".into()
    }
}

/// Why an unsuccessful page ends the sign-in. 0 is no answer at all: no
/// connection, or one Windows doesn't trust. Beatport's own pages answer a
/// wrong password with an error status too, and its bot check uses 403 and
/// 503, so those stay open for the person to read.
fn trouble(http: i32, authorizing: bool) -> Option<&'static str> {
    match http {
        0 => Some(OFFLINE),
        400 | 401 | 404 if authorizing => Some(REFUSED),
        429 if authorizing => Some(BUSY),
        500 | 502 | 504 => Some(DOWN),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(address: &str) -> Step {
        step(&Url::parse(address).unwrap(), "mine", false, false)
    }

    #[test]
    fn only_beatports_finish_addresses_end_a_sign_in() {
        for page in [
            "https://api.beatport.com/v4/auth/o/post-message/",
            "https://account.beatport.com/o/post-message/",
            "https://www.beatport.com/",
            "https://beatport.com/",
        ] {
            assert_eq!(
                at(&format!("{page}?code=a%2B1&state=mine")),
                Step::Done(Zeroizing::new("a+1".into()))
            );
            for (query, message) in [
                ("code=secret&state=other", STATE),
                ("code=secret", STATE),
                ("code=secret&state=mine&state=mine", STATE),
                ("code=secret&code=secret&state=mine", NO_CODE),
                ("code=&state=mine", NO_CODE),
                ("code=secret%0aheader&state=mine", NO_CODE),
                ("code=secret&error=secret&state=mine", NO_CODE),
                ("error=access_denied&state=mine", DENIED),
                ("error=unauthorized_client&state=mine", REFUSED),
                ("error=server_error", DOWN),
            ] {
                assert_eq!(
                    at(&format!("{page}?{query}")),
                    Step::Failed(message),
                    "{query}"
                );
                assert!(!message.contains("secret"));
            }
            let long = "a".repeat(4097);
            assert_eq!(
                at(&format!("{page}?code={long}&state=mine")),
                Step::Failed(NO_CODE)
            );
        }
        assert_eq!(
            at("https://account.beatport.com/o/post-message/"),
            Step::Failed(NO_CODE)
        );
    }

    #[test]
    fn a_redirect_with_our_state_is_the_answer_at_any_address() {
        for page in [
            "https://embed.beatport.com/callback",
            "http://localhost:3000/",
            "beatport://signed-in",
        ] {
            let go = |query: &str, redirected| {
                let url = Url::parse(&format!("{page}?{query}")).unwrap();
                step(&url, "mine", false, redirected)
            };
            assert_eq!(
                go("code=x&state=mine", true),
                Step::Done(Zeroizing::new("x".into()))
            );
            assert_eq!(
                go("error=access_denied&state=mine", true),
                Step::Failed(DENIED)
            );
            // Another state, no state, or a page that goes there by itself.
            assert_eq!(go("code=x&state=other", true), Step::Failed(OTHER));
            assert_eq!(go("code=x", true), Step::Failed(OTHER));
            assert_eq!(go("code=x&state=mine", false), Step::Block);
        }
    }

    #[cfg(windows)]
    #[test]
    fn only_what_earlier_runs_left_is_removed() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = tempfile::tempdir().unwrap();
        let (old, new) = (root.path().join("page-old"), root.path().join("page-new"));
        fs::create_dir(&old).unwrap();
        // Still in use, as when Selecta stopped and its browser hasn't yet.
        let held = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .share_mode(0)
            .open(old.join("held"))
            .unwrap();
        clear_old(root.path());
        fs::create_dir(&new).unwrap();
        std::thread::sleep(Duration::from_millis(400));
        drop(held);
        for _ in 0..100 {
            if !old.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(!old.exists() && new.exists());
    }

    #[test]
    fn the_window_opens_only_beatports_sign_in_hosts() {
        for page in [
            "https://api.beatport.com/v4/auth/login/?next=/v4/auth/o/authorize/%3Fcode%3Dx",
            "https://account.beatport.com/forgot?code=123456",
        ] {
            assert_eq!(at(page), Step::Stay);
        }
        for (page, on_click) in [
            ("https://www.beatport.com/", Step::Leave),
            ("https://support.beatport.com/hc", Step::Leave),
            (
                "https://api.beatport.com.example.org/?code=x&state=mine",
                Step::Leave,
            ),
            ("https://api.beatport.com:444/", Step::Block),
            ("https://x@api.beatport.com/", Step::Block),
            (
                "http://api.beatport.com/v4/auth/o/post-message/?code=x&state=mine",
                Step::Block,
            ),
            ("http://127.0.0.1:41769/beatport?code=x", Step::Block),
            ("http://tauri.localhost/", Step::Block),
            ("http://ipc.localhost/request", Step::Block),
            ("file:///C:/Windows/", Step::Block),
            ("data:text/html,x", Step::Block),
            ("javascript:alert(1)", Step::Block),
            ("ms-settings:", Step::Block),
        ] {
            let url = Url::parse(page).unwrap();
            assert_eq!(step(&url, "mine", false, false), Step::Block, "{page}");
            assert_eq!(step(&url, "mine", true, false), on_click, "{page}");
            assert_eq!(
                step(&url, "other", true, true),
                Step::Failed(OTHER),
                "{page}"
            );
        }
    }

    #[test]
    fn the_stand_in_exists_only_in_its_rehearsal() {
        let local = |s: &str| Url::parse(s).unwrap();
        let page = "http://127.0.0.3:5000/?code=x&state=mine";
        assert_eq!(mapped(local(page), None).as_str(), page);
        assert_eq!(mapped(local(page), Some(5001)).as_str(), page);
        assert_eq!(
            mapped(local(page), Some(5000)).as_str(),
            "https://www.beatport.com/?code=x&state=mine"
        );
    }

    #[test]
    fn beatport_gets_no_return_address_and_the_code_needs_our_verifier() {
        let attempt = oauth::Attempt::fixed(oauth::Provider::Beatport);
        let url = attempt.url(PUBLIC_CLIENT).unwrap();
        assert_eq!(url.host_str(), Some("api.beatport.com"));
        assert!(!url.as_str().contains("redirect_uri"));
        assert!(!url.as_str().contains(attempt.verifier.as_str()));
        let form = attempt.form(PUBLIC_CLIENT, "a+1", None);
        let names: Vec<_> = url::form_urlencoded::parse(form.as_bytes())
            .map(|(k, _)| k.into_owned())
            .collect();
        assert_eq!(names, ["client_id", "grant_type", "code", "code_verifier"]);
        assert!(form.contains(attempt.verifier.as_str()) && form.contains("code=a%2B1"));
    }

    #[test]
    fn the_log_and_title_leave_out_values() {
        let url = Url::parse(
            "https://account.beatport.com/reset/me@example.org/0123456789abcdef0123456789/?code=secret&me%40example.org=1",
        )
        .unwrap();
        assert_eq!(trace(&url), "account.beatport.com/reset/…/…/ [code …]");
        assert_eq!(
            trace(&Url::parse("https://account.beatport.com/verify/123456/DJName/v4/?AbCdEf&error=access_denied&error=me").unwrap()),
            "account.beatport.com/verify/…/…/v4/ [… error=access_denied error]"
        );
        assert_eq!(
            title("https://account.beatport.com/login?next=secret#secret"),
            "https://account.beatport.com/login · Sign in to Beatport"
        );
        assert_eq!(title("about:blank"), "Sign in to Beatport");
    }

    #[test]
    fn page_errors_and_refusals_have_their_own_words() {
        assert_eq!(trouble(0, false), Some(OFFLINE));
        assert_eq!(trouble(400, true), Some(REFUSED));
        assert_eq!(trouble(429, true), Some(BUSY));
        assert_eq!(trouble(502, false), Some(DOWN));
        // A wrong password, and a bot check.
        for (http, authorizing) in [(400, false), (401, false), (403, true), (503, true)] {
            assert_eq!(trouble(http, authorizing), None);
        }
        assert!(failure(400).is::<Rejected>());
        assert_eq!(failure(403).to_string(), NO_ACCESS);
        assert!(failure(403).is::<Rejected>());
        for status in [429, 503, 302] {
            assert!(!failure(status).is::<Rejected>());
        }
    }
}
