//! Synchronous HTTPS for the explicitly requested service on a worker thread.
//! Follow redirects only for signed public files. Don't put request bodies,
//! URLs or headers into errors.
use anyhow::{Context, Result, ensure};
use std::{
    io::Write,
    time::{Duration, Instant},
};
use url::Url;

fn validate(target: &Url, token: Option<&str>) -> Result<()> {
    ensure!(
        target.scheme() == "https"
            && target.host_str().is_some()
            && target.port_or_known_default() == Some(443)
            && target.username().is_empty()
            && target.password().is_none()
            && target.fragment().is_none(),
        "Use an HTTPS service address"
    );
    if let Some(t) = token {
        ensure!(
            (1..=8192).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_graphic()),
            "Check the member key"
        );
    }
    Ok(())
}
pub(crate) fn friend_link(action: Option<&str>, code: Option<&str>) -> Result<Url> {
    match action {
        Some("verify") => Ok(Url::parse("https://friends.selecta.basicbit.net/verify")?),
        Some("listen") => {
            let code = code.context("Missing listener code")?;
            ensure!(
                code.len() == 6
                    && code
                        .bytes()
                        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()),
                "Invalid listener code"
            );
            Ok(Url::parse(&format!(
                "https://selecta.basicbit.net/#listen={code}"
            ))?)
        }
        _ => anyhow::bail!("Unknown friends action"),
    }
}

pub(crate) const SOUNDCLOUD_UPLOAD: &str = "https://soundcloud.com/upload";

/// Only for fixed public destinations selected by the user. The caller
/// has validated the path, or constructed it from checked identifiers.
pub(crate) fn open_in_browser(url: &Url) -> Result<()> {
    ensure!(
        url.as_str() == SOUNDCLOUD_UPLOAD
            || (url
                .as_str()
                .starts_with("https://secure.soundcloud.com/authorize?")
                && url.fragment().is_none())
            || (url
                .as_str()
                .starts_with("https://soundcloud.com/search/sounds?q=")
                && url.fragment().is_none())
            || (url.scheme() == "https"
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
                && matches!(
                    url.host_str(),
                    Some(
                        "www.beatport.com"
                            | "api.beatport.com"
                            | "sandbox.vrdex.net"
                            | "github.com"
                            | "friends.selecta.basicbit.net"
                            | "selecta.basicbit.net"
                    )
                )),
        "Unknown browser destination"
    );
    #[cfg(windows)]
    {
        use windows_sys::{
            Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
            w,
        };
        let wurl: Vec<u16> = url.as_str().encode_utf16().chain([0]).collect();
        // SAFETY: Both strings are NUL-terminated. The user explicitly chose
        // this HTTPS action. No command line, local file or custom scheme.
        let code = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                w!("open"),
                wurl.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        ensure!(code as usize > 32, "Windows couldn’t open your browser.");
        Ok(())
    }
    #[cfg(not(windows))]
    anyhow::bail!("Browser links are available on Windows")
}

pub fn bytes(
    target: &Url,
    body: Option<&[u8]>,
    token: Option<&str>,
    max: usize,
) -> Result<(u32, Vec<u8>)> {
    let mut output = Vec::new();
    let status = request(target, body, token, max, &mut output)?;
    Ok((status, output))
}
/// A GET that also returns a 429's Retry-After in seconds, when the
/// service sends one as a number.
pub fn paced_get(
    target: &Url,
    token: Option<&str>,
    max: usize,
) -> Result<(u32, Vec<u8>, Option<u64>)> {
    validate(target, token)?;
    #[cfg(windows)]
    {
        let mut output = Vec::new();
        let mut retry = None;
        let status = windows::send_paced(target, token, max, &mut output, &mut retry)?;
        Ok((status, output, retry))
    }
    #[cfg(not(windows))]
    {
        let _ = max;
        anyhow::bail!("HTTPS is available on Windows")
    }
}
pub fn request(
    target: &Url,
    body: Option<&[u8]>,
    token: Option<&str>,
    max: usize,
    sink: &mut dyn Write,
) -> Result<u32> {
    validate(target, token)?;
    #[cfg(windows)]
    {
        windows::send(target, body, token, max, sink, false, false)
    }
    #[cfg(not(windows))]
    {
        let _ = (body, max, sink);
        anyhow::bail!("HTTPS is available on Windows")
    }
}

/// An unauthenticated GET that follows HTTPS redirects, for public release
/// files whose integrity the caller checks against a signature.
pub fn public_file(target: &Url, max: usize, sink: &mut dyn Write) -> Result<u32> {
    validate(target, None)?;
    #[cfg(windows)]
    {
        windows::send(target, None, None, max, sink, false, true)
    }
    #[cfg(not(windows))]
    {
        let _ = (max, sink);
        anyhow::bail!("HTTPS is available on Windows")
    }
}

/// Only fixed token endpoints accept an authorization form. Avoid
/// accidentally forwarding a code or refresh token on a redirect.
pub fn beatport_form(body: &[u8]) -> Result<(u32, Vec<u8>)> {
    oauth_form("https://api.beatport.com/v4/auth/o/token/", body)
}
pub fn soundcloud_form(body: &[u8]) -> Result<(u32, Vec<u8>)> {
    oauth_form("https://secure.soundcloud.com/oauth/token", body)
}
fn oauth_form(endpoint: &str, body: &[u8]) -> Result<(u32, Vec<u8>)> {
    #[cfg(windows)]
    {
        let target = Url::parse(endpoint)?;
        let mut bytes = Vec::new();
        let code = windows::send(
            &target,
            Some(body),
            None,
            64 * 1024,
            &mut bytes,
            true,
            false,
        )?;
        Ok((code, bytes))
    }
    #[cfg(not(windows))]
    {
        let _ = (endpoint, body);
        anyhow::bail!("Windows sign-in is unavailable")
    }
}

#[cfg(windows)]
pub(crate) use windows::BeatportLogin;

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        ffi::c_void,
        ptr::{null, null_mut},
    };
    use windows_sys::{Win32::Networking::WinHttp::*, w};
    use zeroize::Zeroizing;
    const CONNECTION_ERROR: &str =
        "The service did not respond. Check the connection and try again.";
    struct Handle(*mut c_void);
    impl Handle {
        fn new(raw: *mut c_void) -> Result<Self> {
            ensure!(!raw.is_null(), "Could not connect to the service");
            Ok(Self(raw))
        }
    }
    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: These handles are owned, non-null and closed exactly once.
            unsafe {
                WinHttpCloseHandle(self.0);
            }
        }
    }
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }
    // Drop the connection before the session it belongs to.
    struct Connection {
        handle: Handle,
        _session: Handle,
        soundcloud: bool,
    }
    impl Connection {
        fn open(host: &str, large: bool) -> Result<Self> {
            let endpoint = wide(host);
            // SAFETY: NUL-terminated inputs, handles owned by this instance.
            unsafe {
                let session = Handle::new(WinHttpOpen(
                    w!("Selecta"),
                    WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                    null(),
                    null(),
                    0,
                ))?;
                ensure!(
                    WinHttpSetTimeouts(
                        session.0,
                        2500,
                        3000,
                        5000,
                        if large { 15000 } else { 7000 }
                    ) != 0,
                    CONNECTION_ERROR
                );
                let handle = Handle::new(WinHttpConnect(session.0, endpoint.as_ptr(), 443, 0))?;
                Ok(Self {
                    handle,
                    _session: session,
                    soundcloud: host == "api.soundcloud.com",
                })
            }
        }
        fn start(
            &self,
            path: &str,
            body: Option<&[u8]>,
            token: Option<&str>,
            form: bool,
            follow: bool,
        ) -> Result<(Handle, u32)> {
            let path = wide(path);
            let mut headers = Zeroizing::new(String::from("Accept: */*\r\n"));
            if form {
                headers.push_str("Content-Type: application/x-www-form-urlencoded\r\n");
            } else if body.is_some() {
                headers.push_str("Content-Type: application/json\r\n");
            }
            if let Some(t) = token {
                headers.push_str(if self.soundcloud {
                    "Authorization: OAuth "
                } else {
                    "Authorization: Bearer "
                });
                headers.push_str(t);
                headers.push_str("\r\n");
            }
            let headers = Zeroizing::new(wide(&headers));
            let method = if body.is_some() {
                w!("POST")
            } else {
                w!("GET")
            };
            let payload = body.unwrap_or_default();
            let size = u32::try_from(payload.len())?;
            let connection_error = CONNECTION_ERROR;
            // SAFETY: Every string has a trailing NUL. Synchronous requests finish
            // or close before the call's buffers expire. Output lengths are exact.
            unsafe {
                let request = Handle::new(WinHttpOpenRequest(
                    self.handle.0,
                    method,
                    path.as_ptr(),
                    null(),
                    null(),
                    null(),
                    WINHTTP_FLAG_SECURE,
                ))?;
                let policy = if follow {
                    WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP
                } else {
                    WINHTTP_OPTION_REDIRECT_POLICY_NEVER
                };
                ensure!(
                    WinHttpSetOption(
                        request.0,
                        WINHTTP_OPTION_REDIRECT_POLICY,
                        (&raw const policy).cast(),
                        size_of_val(&policy) as u32
                    ) != 0,
                    connection_error
                );
                let data = if size == 0 {
                    null()
                } else {
                    payload.as_ptr().cast()
                };
                ensure!(
                    WinHttpSendRequest(request.0, headers.as_ptr(), u32::MAX, data, size, size, 0)
                        != 0
                        && WinHttpReceiveResponse(request.0, null_mut()) != 0,
                    connection_error
                );
                let mut status = 0_u32;
                let mut n = size_of_val(&status) as u32;
                ensure!(
                    WinHttpQueryHeaders(
                        request.0,
                        WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        null(),
                        (&raw mut status).cast(),
                        &raw mut n,
                        null_mut()
                    ) != 0,
                    connection_error
                );
                Ok((request, status))
            }
        }
    }

    // Only the fresh login and its authorization use the same private
    // WinHTTP session. Windows manages its cookies. Nothing reads a browser,
    // exports a cookie or sends a bearer with the sign-in requests.
    pub(crate) struct BeatportLogin(Connection);
    impl BeatportLogin {
        pub(crate) fn open() -> Result<Self> {
            Connection::open("api.beatport.com", false).map(Self)
        }
        pub(crate) fn login(&self, body: &[u8]) -> Result<u32> {
            let (_, status) = self
                .0
                .start("/v4/auth/login/", Some(body), None, false, false)?;
            Ok(status)
        }
        pub(crate) fn authorize(&self, client: &str) -> Result<(u32, Zeroizing<String>)> {
            let query = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("client_id", client)
                .append_pair("response_type", "code")
                .finish();
            let (request, status) = self.0.start(
                &format!("/v4/auth/o/authorize/?{query}"),
                None,
                None,
                false,
                false,
            )?;
            if !matches!(status, 302 | 303) {
                return Ok((status, Zeroizing::default()));
            }
            let mut output = Zeroizing::new(vec![0u16; 8193]);
            let mut bytes = std::mem::size_of_val(&output[..]) as u32;
            // SAFETY: request is live, and WinHTTP receives the exact buffer
            // capacity in bytes. It excludes the terminator from bytes read.
            let ok = unsafe {
                WinHttpQueryHeaders(
                    request.0,
                    WINHTTP_QUERY_LOCATION,
                    null(),
                    output.as_mut_ptr().cast(),
                    &raw mut bytes,
                    null_mut(),
                )
            };
            ensure!(
                ok != 0 && bytes.is_multiple_of(2) && bytes as usize / 2 < output.len(),
                "Beatport didn’t finish sign-in. Please try again."
            );
            let text = String::from_utf16(&output[..bytes as usize / 2])
                .context("Beatport returned an invalid response.")?;
            Ok((status, Zeroizing::new(text)))
        }
    }

    pub(super) fn send_paced(
        target: &Url,
        token: Option<&str>,
        max: usize,
        sink: &mut dyn Write,
        retry: &mut Option<u64>,
    ) -> Result<u32> {
        transfer(target, None, token, max, sink, false, false, Some(retry))
    }
    pub(super) fn send(
        target: &Url,
        body: Option<&[u8]>,
        token: Option<&str>,
        max: usize,
        sink: &mut dyn Write,
        form: bool,
        follow: bool,
    ) -> Result<u32> {
        transfer(target, body, token, max, sink, form, follow, None)
    }
    #[allow(clippy::too_many_arguments)]
    fn transfer(
        target: &Url,
        body: Option<&[u8]>,
        token: Option<&str>,
        max: usize,
        sink: &mut dyn Write,
        form: bool,
        follow: bool,
        retry: Option<&mut Option<u64>>,
    ) -> Result<u32> {
        let start = Instant::now();
        let large = max >= 16 * 1024 * 1024;
        let limit = Duration::from_secs(if large { 900 } else { 18 });
        let connection_error = CONNECTION_ERROR;
        let conn = Connection::open(target.host_str().context("Missing service host")?, large)?;
        let path = &target[url::Position::BeforePath..url::Position::AfterQuery];
        let (request, status) = conn.start(path, body, token, form, follow)?;
        if status == 429
            && let Some(out) = retry
        {
            let mut seconds = 0_u32;
            let mut n = size_of_val(&seconds) as u32;
            // SAFETY: The request is live; the buffer is a u32 of exact size.
            let ok = unsafe {
                WinHttpQueryHeaders(
                    request.0,
                    WINHTTP_QUERY_RETRY_AFTER | WINHTTP_QUERY_FLAG_NUMBER,
                    null(),
                    (&raw mut seconds).cast(),
                    &raw mut n,
                    null_mut(),
                )
            };
            *out = (ok != 0).then_some(u64::from(seconds));
        }
        // Resolve returns a playlist identity in Location. Never follow the
        // redirect or forward credentials. The caller validates the identity.
        if conn.soundcloud
            && target.path() == "/resolve"
            && matches!(status, 301 | 302 | 303 | 307 | 308)
        {
            let mut value = [0u16; 2048];
            let mut bytes = size_of_val(&value) as u32;
            // SAFETY: request is live and bytes is the buffer capacity in bytes.
            let ok = unsafe {
                WinHttpQueryHeaders(
                    request.0,
                    WINHTTP_QUERY_LOCATION,
                    null(),
                    value.as_mut_ptr().cast(),
                    &raw mut bytes,
                    null_mut(),
                )
            };
            ensure!(
                ok != 0 && bytes.is_multiple_of(2) && (bytes as usize) <= size_of_val(&value),
                "SoundCloud returned an invalid playlist link"
            );
            let location = String::from_utf16(&value[..bytes as usize / 2])?;
            ensure!(
                location.len() <= max,
                "SoundCloud playlist link is too long"
            );
            sink.write_all(location.as_bytes())?;
            return Ok(status);
        }
        if !(200..300).contains(&status) {
            return Ok(status);
        }
        // SAFETY: The request is live and synchronous. WinHTTP receives the
        // exact writable capacity of the buffer on each call.
        unsafe {
            let mut buf = vec![0u8; 65536];
            let mut remaining = max;
            loop {
                ensure!(start.elapsed() < limit, connection_error);
                let mut read = 0;
                ensure!(
                    WinHttpReadData(
                        request.0,
                        buf.as_mut_ptr().cast(),
                        buf.len() as u32,
                        &raw mut read
                    ) != 0,
                    connection_error
                );
                if read == 0 {
                    break;
                }
                remaining = remaining
                    .checked_sub(read as usize)
                    .context("Response exceeds the download limit")?;
                sink.write_all(&buf[..read as usize])?;
            }
            Ok(status)
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn friend_links_only_open_fixed_destinations() {
        assert_eq!(
            friend_link(Some("verify"), None).unwrap().as_str(),
            "https://friends.selecta.basicbit.net/verify"
        );
        assert_eq!(
            friend_link(Some("listen"), Some("CZM0H2"))
                .unwrap()
                .as_str(),
            "https://selecta.basicbit.net/#listen=CZM0H2"
        );
        for invalid in [
            "",
            "12345",
            "abc123",
            "1234567",
            "A/B?CD",
            "https://example.org",
        ] {
            assert!(friend_link(Some("listen"), Some(invalid)).is_err());
        }
        assert!(friend_link(Some("open"), None).is_err());
    }

    #[test]
    fn service_addresses_and_headers_are_bounded() {
        let ok = Url::parse("https://example.invalid/api/path?query=Demo").unwrap();
        assert!(validate(&ok, Some("sample-key")).is_ok());
        for text in [
            "http://example.invalid",
            "https://name@example.invalid",
            "https://example.invalid:7777/",
            "https://example.invalid/#frag",
        ] {
            assert!(validate(&Url::parse(text).unwrap(), None).is_err());
        }
        for bad in ["", "line\r\nbreak", "two words"] {
            assert!(validate(&ok, Some(bad)).is_err());
        }
    }
}
