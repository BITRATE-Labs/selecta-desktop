//! Interactive, single-use sign-in. The system prompt and the network
//! exchange run on the request worker. Neither accepts credentials via IPC.
use super::*;

// Public OAuth application identifier also used by Selecta. Identifies the
// web flow, has no account privileges, and is distinct from a client secret.
pub(super) const PUBLIC_CLIENT: &str = "ryZ8LuyQVPqbK2mBX2Hwt4qSMtnWuTYSqBPO92yQ";

#[derive(Debug)]
pub(super) struct Rejected;
impl std::fmt::Display for Rejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Beatport declined the connection. Sign in again.")
    }
}
impl std::error::Error for Rejected {}

pub(super) fn failure(status: u32, step: &str) -> anyhow::Error {
    match status {
        400 | 401 if step == "sign-in" => anyhow!(
            "Beatport didn’t accept those details. Check your Beatport username and password."
        ),
        400 | 401 | 403 if step == "connection" => Rejected.into(),
        403 | 407 => anyhow!(
            "Beatport didn’t allow this sign-in. Check your account in a browser. Local files are still available."
        ),
        429 => anyhow!("Beatport asked us to wait. Try again later."),
        500..=599 => anyhow!("Beatport is temporarily unavailable. Try again later."),
        _ => anyhow!(
            "Beatport could not complete {step} ({status}). Check your account in a browser."
        ),
    }
}

#[cfg(any(windows, test))]
fn payload(user: &[u16], password: &[u16]) -> Result<Zeroizing<Vec<u8>>> {
    fn field(input: &[u16]) -> Result<Zeroizing<String>> {
        let n = input
            .iter()
            .position(|u| *u == 0)
            .context("Incomplete sign-in details.")?;
        ensure!(n > 0, "Enter your Beatport username and password.");
        Ok(Zeroizing::new(
            String::from_utf16(&input[..n]).context("Check your sign-in details.")?,
        ))
    }
    #[derive(Serialize)]
    struct Login<'a> {
        username: &'a str,
        password: &'a str,
    }
    let user = field(user)?;
    let password = field(password)?;
    ensure!(!user.trim().is_empty(), "Enter your Beatport username.");
    // Preallocate the upper bound of JSON string escaping so no reallocation
    // leaves an old copy of a partially encoded password behind.
    let mut body = Zeroizing::new(Vec::with_capacity((user.len() + password.len()) * 6 + 64));
    serde_json::to_writer(
        &mut *body,
        &Login {
            username: user.trim(),
            password: &password,
        },
    )?;
    Ok(body)
}

#[cfg(windows)]
fn prompt(parent: isize) -> Result<Zeroizing<Vec<u8>>> {
    use windows_sys::{
        Win32::{
            Foundation::{ERROR_CANCELLED, ERROR_SUCCESS},
            Security::Credentials::*,
        },
        w,
    };
    ensure!(parent != 0, "Open Selecta to sign in to Beatport.");
    let info = CREDUI_INFOW {
        cbSize: size_of::<CREDUI_INFOW>() as u32,
        hwndParent: parent as _,
        pszCaptionText: w!("Selecta · Beatport"),
        pszMessageText: w!(
            "Use your Beatport username and password. Selecta sends them directly to Beatport once and does not save your password."
        ),
        ..Default::default()
    };
    let mut name = Zeroizing::new(vec![0u16; CREDUI_MAX_USERNAME_LENGTH as usize + 1]);
    let mut password = Zeroizing::new(vec![0u16; 257]);
    let mut save = 0;
    // SAFETY: The main Tauri window owns this modal dialog. Both buffers
    // have room for the terminator and are wiped on all return paths.
    let result = unsafe {
        CredUIPromptForCredentialsW(
            &info,
            w!("Selecta - Beatport"),
            std::ptr::null(),
            0,
            name.as_mut_ptr(),
            name.len() as u32,
            password.as_mut_ptr(),
            password.len() as u32,
            &raw mut save,
            CREDUI_FLAGS_ALWAYS_SHOW_UI
                | CREDUI_FLAGS_GENERIC_CREDENTIALS
                | CREDUI_FLAGS_DO_NOT_PERSIST
                | CREDUI_FLAGS_EXCLUDE_CERTIFICATES,
        )
    };
    ensure!(result != ERROR_CANCELLED, "Sign-in cancelled");
    ensure!(
        result == ERROR_SUCCESS,
        "Windows couldn’t open the Beatport sign-in prompt."
    );
    payload(&name, &password)
}

#[cfg(any(windows, test))]
fn code_form(status: u32, location: &str) -> Result<Zeroizing<String>> {
    if !matches!(status, 302 | 303) {
        return Err(failure(status, "authorization"));
    }
    let message = "Beatport didn’t finish authorization. Check your account in a browser.";
    ensure!(
        location.len() <= 8192 && !location.chars().any(char::is_control),
        message
    );
    let url = url::Url::parse(location).ok().context(message)?;
    ensure!(
        url.scheme() == "https"
            && matches!(url.host_str(), Some("www.beatport.com" | "beatport.com"))
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
            && url.fragment().is_none(),
        message
    );
    let mut code = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "code"
                if code.is_none()
                    && !value.is_empty()
                    && value.len() <= 4096
                    && value.bytes().all(|b| b.is_ascii_graphic()) =>
            {
                code = Some(Zeroizing::new(value.into_owned()));
            }
            "code" | "error" => bail!("{message}"),
            _ => (),
        }
    }
    let code = code.context(message)?;
    Ok(Zeroizing::new(
        url::form_urlencoded::Serializer::new(String::new())
            .append_pair("client_id", PUBLIC_CLIENT)
            .append_pair("grant_type", "authorization_code")
            .append_pair("code", &code)
            .finish(),
    ))
}

#[cfg(any(windows, test))]
fn run(
    body: Zeroizing<Vec<u8>>,
    current: impl Fn() -> bool,
    submit: impl FnOnce(&[u8]) -> Result<u32>,
    authorize: impl FnOnce() -> Result<(u32, Zeroizing<String>)>,
    exchange: impl FnOnce(&str) -> Result<Token>,
) -> Result<Token> {
    ensure!(current(), "Sign-in cancelled");
    let status = submit(&body)?;
    drop(body);
    if !(200..300).contains(&status) {
        return Err(failure(status, "sign-in"));
    }
    ensure!(current(), "Sign-in cancelled");
    let (status, location) = authorize()?;
    let form = code_form(status, &location)?;
    drop(location);
    ensure!(current(), "Sign-in cancelled");
    exchange(&form)
}

#[cfg(windows)]
pub(super) fn sign_in(
    parent: isize,
    current: impl Fn() -> bool,
    exchange: impl FnOnce(&str) -> Result<Token>,
) -> Result<Token> {
    let body = prompt(parent)?;
    ensure!(current(), "Sign-in cancelled");
    let session = crate::https::BeatportLogin::open()?;
    run(
        body,
        current,
        |data| session.login(data),
        || session.authorize(PUBLIC_CLIENT),
        exchange,
    )
}
#[cfg(not(windows))]
pub(super) fn sign_in(
    _: isize,
    _: impl Fn() -> bool,
    _: impl FnOnce(&str) -> Result<Token>,
) -> Result<Token> {
    bail!("Beatport sign-in needs Windows.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    // Keep this out of normal CI. Exercise the real Windows flags and
    // return code with a blank form, no network or credential entry.
    #[cfg(windows)]
    #[test]
    #[ignore = "opens and cancels an empty prompt on a separate test desktop"]
    fn cancel_windows_beatport_prompt() {
        use std::{ptr::null, ptr::null_mut, sync::mpsc};
        use windows_sys::{
            Win32::{
                Foundation::HWND,
                System::{StationsAndDesktops::*, Threading::GetCurrentThreadId},
                UI::WindowsAndMessaging::*,
            },
            w,
        };
        unsafe extern "system" fn cancel(parent: HWND, _: u32, _: usize, _: u32) {
            // Only the dialog owned by the test window in this process.
            unsafe {
                let popup = GetWindow(parent, GW_ENABLEDPOPUP);
                let mut pid = 0;
                if !popup.is_null()
                    && popup != parent
                    && GetWindow(popup, GW_OWNER) == parent
                    && GetWindowThreadProcessId(popup, &raw mut pid) != 0
                    && pid == std::process::id()
                {
                    PostMessageW(popup, WM_CLOSE, 0, 0);
                }
            }
        }
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let name: Vec<_> = format!("SelectaTest-{}", rand::random::<u64>())
                .encode_utf16()
                .chain([0])
                .collect();
            // The test thread creates only its own windows. The input
            // desktop stays untouched. No keyboard or pointer events.
            unsafe {
                let previous = GetThreadDesktop(GetCurrentThreadId());
                let desktop = CreateDesktopW(
                    name.as_ptr(),
                    null(),
                    null(),
                    0,
                    DESKTOP_CREATEWINDOW
                        | DESKTOP_READOBJECTS
                        | DESKTOP_WRITEOBJECTS
                        | DESKTOP_ENUMERATE,
                    null(),
                );
                assert!(!desktop.is_null() && SetThreadDesktop(desktop) != 0);
                let parent = CreateWindowExW(
                    0,
                    w!("STATIC"),
                    w!("Selecta test"),
                    WS_OVERLAPPED,
                    0,
                    0,
                    420,
                    260,
                    null_mut(),
                    null_mut(),
                    null_mut(),
                    null(),
                );
                assert!(!parent.is_null());
                assert_ne!(SetTimer(parent, 1, 75, Some(cancel)), 0);
                let cancelled =
                    matches!(prompt(parent as isize),Err(e) if e.to_string()=="Sign-in cancelled");
                KillTimer(parent, 1);
                DestroyWindow(parent);
                SetThreadDesktop(previous);
                CloseDesktop(desktop);
                tx.send(cancelled).unwrap();
            }
        });
        assert_eq!(rx.recv_timeout(Duration::from_secs(8)), Ok(true));
    }

    fn details() -> Zeroizing<Vec<u8>> {
        let wide = |v: &str| v.encode_utf16().chain([0]).collect::<Vec<_>>();
        payload(
            &wide("  practice@example.invalid "),
            &wide(" 密碼 \"demo\\ "),
        )
        .unwrap()
    }

    #[test]
    fn native_login_is_one_explicit_attempt_and_exchanges_only_the_code() -> Result<()> {
        let step = Cell::new(0);
        let t = run(
            details(),
            || true,
            |credentials| {
                assert_eq!(
                    serde_json::from_slice::<Value>(credentials)?,
                    json!({"username":"practice@example.invalid","password":" 密碼 \"demo\\ "})
                );
                assert_eq!(step.replace(1), 0);
                Ok(200)
            },
            || {
                assert_eq!(step.replace(2), 1);
                Ok((
                    302,
                    Zeroizing::new("https://www.beatport.com/?code=example%2B1%26x".into()),
                ))
            },
            |form| {
                assert_eq!(step.replace(3), 2);
                let pairs = url::form_urlencoded::parse(form.as_bytes()).collect::<Vec<_>>();
                assert_eq!(pairs.len(), 3);
                assert!(
                    pairs
                        .iter()
                        .any(|(key, value)| key == "code" && value == "example+1&x")
                );
                assert!(
                    pairs
                        .iter()
                        .any(|(key, value)| key == "grant_type" && value == "authorization_code")
                );
                assert!(
                    pairs
                        .iter()
                        .any(|(key, value)| key == "client_id" && value == PUBLIC_CLIENT)
                );
                Token::from_body(br#"{"access_token":"test-only","refresh_token":"refresh-demo","expires_in":600}"#)
            },
        )?;
        assert_eq!(step.get(), 3);
        assert_eq!(&*t.access, "test-only");
        assert!(
            oauth::refresh_form(PUBLIC_CLIENT, t.refresh.as_ref().unwrap())
                .contains("grant_type=refresh_token")
        );
        Ok(())
    }

    #[test]
    fn refuse_incomplete_or_foreign_sign_in_without_reflecting_account_data() {
        for location in [
            "https://www.beatport.com/?code=sensitive&code=other",
            "https://www.beatport.com/?code=sensitive&error=refused",
            "https://www.beatport.com/?error=sensitive",
            "https://www.beatport.com/?code=",
            "https://www.beatport.com.invalid/?code=sensitive",
            "https://www.beatport.com:9000/?code=sensitive",
            "https://sensitive@www.beatport.com/?code=sensitive",
            "https://www.beatport.com/?code=sensitive%0aheader",
            "http://www.beatport.com/?code=sensitive",
            "/?code=sensitive",
        ] {
            let error = code_form(302, location).unwrap_err().to_string();
            assert!(!error.contains("sensitive"));
        }
        for status in [200, 301, 400, 401, 403, 429, 503] {
            assert!(code_form(status, "https://www.beatport.com/?code=sample").is_err());
        }
        assert!(payload(&[0], &[65, 0]).is_err());
        assert!(payload(&[65, 0], &[0]).is_err());
        assert!(payload(&[65, 0], &[10]).is_err());
    }
    #[test]
    fn cancelling_or_declining_cannot_retry_or_save_a_connection() {
        for status in [301, 400, 401, 403, 429, 503] {
            let mut count = 0;
            let result = run(
                details(),
                || true,
                |_| {
                    count += 1;
                    Ok(status)
                },
                || panic!("authorize after decline"),
                |_| panic!("issued after decline"),
            );
            assert!(result.is_err());
            assert_eq!(count, 1);
        }
        for stop in 0..3 {
            let stage = Cell::new(0);
            let result = run(
                details(),
                || stage.get() != stop,
                |_| {
                    stage.set(1);
                    Ok(200)
                },
                || {
                    stage.set(2);
                    Ok((
                        302,
                        Zeroizing::new("https://www.beatport.com/?code=demo".into()),
                    ))
                },
                |_| panic!("issued after cancellation"),
            );
            assert!(result.is_err());
            assert_eq!(stage.get(), stop);
        }
        assert!(failure(401, "connection").is::<Rejected>());
        assert!(!failure(429, "connection").is::<Rejected>());
        assert!(!failure(503, "connection").is::<Rejected>());
    }
}
