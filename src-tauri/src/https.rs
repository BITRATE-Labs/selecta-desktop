//! Synchronous HTTPS for the explicitly requested service on a worker thread.
//! Follow redirects only for signed public files. Don't put request bodies,
//! URLs or headers into errors.
use anyhow::{Context, Result, ensure};
use std::{
    io::{Read, Write},
    time::{Duration, Instant},
};
use url::Url;

/// Tests and testing builds reach a stand-in on this computer. Nothing else
/// may skip HTTPS.
pub(crate) fn stand_in(target: &Url) -> bool {
    (cfg!(test) || !crate::flags::release())
        && target.scheme() == "http"
        && target.host_str() == Some("127.0.0.1")
}
pub(crate) const CONNECTION_ERROR: &str =
    "The service did not respond. Check the connection and try again.";

/// The service's own limit for one upload has passed.
pub(crate) const TOO_SLOW: &str = "This file is too large for your connection right now";

fn validate(target: &Url, token: Option<&str>) -> Result<()> {
    ensure!(
        (stand_in(target)
            || (target.scheme() == "https" && target.port_or_known_default() == Some(443)))
            && target.host_str().is_some()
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
            || (url
                .as_str()
                .starts_with("https://www.discogs.com/search/?q=")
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
                            | "vrdex.net"
                            | "github.com"
                            | "friends.selecta.basicbit.net"
                            | "selecta.basicbit.net"
                            | "trackselecta.com"
                    )
                )),
        "Unknown browser destination"
    );
    browse(url)
}

/// A link the person chose on Beatport's sign-in page.
pub(crate) fn open_link(url: &Url) -> Result<()> {
    validate(
        &{
            let mut page = url.clone();
            page.set_fragment(None);
            page
        },
        None,
    )?;
    browse(url)
}

/// Where OBS gets its Spout plugin.
pub(crate) fn open_plugin_page() -> Result<()> {
    browse(&Url::parse(
        "https://github.com/Off-World-Live/obs-spout2-plugin/releases/latest",
    )?)
}

fn browse(url: &Url) -> Result<()> {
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

/// Windows' own camera switches.
pub fn camera_settings() -> Result<()> {
    #[cfg(windows)]
    // explorer.exe opens the page as the signed-in user. The address is fixed.
    std::process::Command::new("explorer.exe")
        .arg("ms-settings:privacy-webcam")
        .spawn()?;
    Ok(())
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
/// A member request to Selecta. Unlike the others, a refusal keeps its body:
/// the service names the reason there.
pub fn member(
    target: &Url,
    body: Option<&[u8]>,
    token: Option<&str>,
    max: usize,
) -> Result<(u32, Vec<u8>)> {
    validate(target, token)?;
    #[cfg(windows)]
    {
        let mut output = Vec::new();
        let status = windows::transfer(
            target,
            windows::Ask {
                body: body.map_or(windows::Body::None, windows::Body::Json),
                token,
                reasons: true,
                // The service reads a whole upload back before it answers.
                patient: matches!(target.path(), "/api/vault/private" | "/api/agent/step")
                    || target.query() == Some("vrdex=refresh"),
                ..Default::default()
            },
            max,
            &mut output,
        )?;
        Ok((status, output))
    }
    #[cfg(not(windows))]
    {
        let _ = (body, max);
        anyhow::bail!("HTTPS is available on Windows")
    }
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
        let status = windows::transfer(
            target,
            windows::Ask {
                token,
                retry: Some(&mut retry),
                ..Default::default()
            },
            max,
            &mut output,
        )?;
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
        let body = body.map_or(windows::Body::None, windows::Body::Json);
        let ask = windows::Ask {
            body,
            token,
            ..Default::default()
        };
        windows::transfer(target, ask, max, sink)
    }
    #[cfg(not(windows))]
    {
        let _ = (body, max, sink);
        anyhow::bail!("HTTPS is available on Windows")
    }
}

/// Send one file to an address that carries its own permission. The service
/// allows two minutes for it.
pub fn upload(target: &Url, body: &mut dyn Read, size: u32) -> Result<(u32, Vec<u8>)> {
    validate(target, None)?;
    #[cfg(windows)]
    {
        let mut output = Vec::new();
        let ask = windows::Ask {
            body: windows::Body::File(body, size),
            patient: true,
            ..Default::default()
        };
        let status = windows::transfer(target, ask, 64 * 1024, &mut output)?;
        Ok((status, output))
    }
    #[cfg(not(windows))]
    {
        let _ = (body, size);
        anyhow::bail!("HTTPS is available on Windows")
    }
}
/// Read a file from `from` onwards. Anything but a 206 leaves the sink alone
/// when continuing, so the caller can start again.
pub fn resume(target: &Url, from: u64, max: usize, sink: &mut dyn Write) -> Result<u32> {
    validate(target, None)?;
    #[cfg(windows)]
    {
        let ask = windows::Ask {
            from,
            large: true,
            ..Default::default()
        };
        windows::transfer(target, ask, max, sink)
    }
    #[cfg(not(windows))]
    {
        let _ = (from, max, sink);
        anyhow::bail!("HTTPS is available on Windows")
    }
}

/// An unauthenticated GET that follows HTTPS redirects, for public release
/// files whose integrity the caller checks against a signature, and for pages
/// anyone can open.
pub fn public_file(target: &Url, max: usize, sink: &mut dyn Write) -> Result<u32> {
    validate(target, None)?;
    #[cfg(windows)]
    {
        let ask = windows::Ask {
            follow: true,
            ..Default::default()
        };
        windows::transfer(target, ask, max, sink)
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

/// The audio stream and the user's grant have exactly one destination.
/// Never forward either to a redirect, even one on the same host.
pub fn soundcloud_upload(
    token: &str,
    boundary: &str,
    body: &mut dyn Read,
    size: u32,
) -> Result<(u32, Vec<u8>)> {
    let target = Url::parse("https://api.soundcloud.com/tracks")?;
    validate(&target, Some(token))?;
    ensure!(
        (1..=70).contains(&boundary.len()) && boundary.bytes().all(|b| b.is_ascii_alphanumeric()),
        "Invalid upload boundary"
    );
    #[cfg(windows)]
    {
        let mut response = Vec::new();
        let ask = windows::Ask {
            body: windows::Body::Track(body, size, boundary),
            token: Some(token),
            patient: true,
            ..Default::default()
        };
        let status = windows::transfer(&target, ask, 1024 * 1024, &mut response)?;
        Ok((status, response))
    }
    #[cfg(not(windows))]
    {
        let _ = (body, size);
        anyhow::bail!("SoundCloud uploads are available on Windows")
    }
}

fn oauth_form(endpoint: &str, body: &[u8]) -> Result<(u32, Vec<u8>)> {
    #[cfg(windows)]
    {
        let target = Url::parse(endpoint)?;
        let mut bytes = Vec::new();
        let ask = windows::Ask {
            body: windows::Body::Form(body),
            ..Default::default()
        };
        let code = windows::transfer(&target, ask, 64 * 1024, &mut bytes)?;
        Ok((code, bytes))
    }
    #[cfg(not(windows))]
    {
        let _ = (endpoint, body);
        anyhow::bail!("Windows sign-in is unavailable")
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    #[cfg(test)]
    mod soundcloud;
    use std::{
        ffi::c_void,
        ptr::{null, null_mut},
    };
    use windows_sys::{Win32::Networking::WinHttp::*, w};
    use zeroize::Zeroizing;
    const UPLOAD_LIMIT: Duration = Duration::from_secs(118);
    #[derive(Default)]
    pub(super) enum Body<'a> {
        #[default]
        None,
        Json(&'a [u8]),
        Form(&'a [u8]),
        File(&'a mut dyn Read, u32),
        Track(&'a mut dyn Read, u32, &'a str),
    }
    #[derive(Default)]
    pub(super) struct Ask<'a> {
        pub body: Body<'a>,
        pub token: Option<&'a str>,
        pub follow: bool,
        /// Keep the body of a refusal.
        pub reasons: bool,
        /// Wait up to two minutes for the answer.
        pub patient: bool,
        /// Allow a long download whatever its size.
        pub large: bool,
        pub from: u64,
        pub retry: Option<&'a mut Option<u64>>,
    }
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
        flags: u32,
    }
    impl Connection {
        fn open(target: &Url, receive_ms: i32) -> Result<Self> {
            let host = target.host_str().context("Missing service host")?;
            let endpoint = wide(host);
            let (port, flags) = if stand_in(target) {
                (target.port().unwrap_or(80), 0)
            } else {
                (443, WINHTTP_FLAG_SECURE)
            };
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
                        if receive_ms > 60_000 { 30_000 } else { 5000 },
                        receive_ms
                    ) != 0,
                    CONNECTION_ERROR
                );
                let handle = Handle::new(WinHttpConnect(session.0, endpoint.as_ptr(), port, 0))?;
                Ok(Self {
                    handle,
                    _session: session,
                    soundcloud: host == "api.soundcloud.com",
                    flags,
                })
            }
        }
        fn start(
            &self,
            path: &str,
            body: Body<'_>,
            token: Option<&str>,
            follow: bool,
            from: u64,
        ) -> Result<(Handle, u32)> {
            let start = Instant::now();
            let path = wide(path);
            let mut headers = Zeroizing::new(String::from(if self.soundcloud {
                "Accept: application/json\r\n"
            } else {
                "Accept: */*\r\n"
            }));
            let (method, kind, payload, size, file) = match body {
                Body::None => (w!("GET"), "", &[][..], 0, None),
                Body::Json(b) => (w!("POST"), "json", b, u32::try_from(b.len())?, None),
                Body::Form(b) => (
                    w!("POST"),
                    "x-www-form-urlencoded",
                    b,
                    u32::try_from(b.len())?,
                    None,
                ),
                Body::File(f, size) => (w!("POST"), "octet-stream", &[][..], size, Some(f)),
                Body::Track(f, size, boundary) => {
                    headers.push_str(&format!(
                        "Content-Type: multipart/form-data; boundary={boundary}\r\n"
                    ));
                    (w!("POST"), "", &[][..], size, Some(f))
                }
            };
            if !kind.is_empty() {
                headers.push_str(&format!("Content-Type: application/{kind}\r\n"));
            }
            if from > 0 {
                headers.push_str(&format!("Range: bytes={from}-\r\n"));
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
                    self.flags,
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
                let data = if payload.is_empty() {
                    null()
                } else {
                    payload.as_ptr().cast()
                };
                ensure!(
                    WinHttpSendRequest(
                        request.0,
                        headers.as_ptr(),
                        u32::MAX,
                        data,
                        payload.len() as u32,
                        size,
                        0
                    ) != 0,
                    connection_error
                );
                if let Some(file) = file {
                    // Vault has a short total deadline. A WAV may take much
                    // longer; the per-write socket timeout still applies.
                    let start = (!self.soundcloud).then_some(start);
                    write_upload(&request, file, size, start)?;
                }
                ensure!(
                    WinHttpReceiveResponse(request.0, null_mut()) != 0,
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

    fn write_upload(
        request: &Handle,
        file: &mut dyn Read,
        size: u32,
        start: Option<Instant>,
    ) -> Result<()> {
        let mut buf = vec![0u8; 256 * 1024];
        let mut left = size as usize;
        while left > 0 {
            let part = buf.len().min(left);
            file.read_exact(&mut buf[..part])?;
            let mut wrote = 0;
            // SAFETY: The synchronous request is live. The input
            // buffer holds the entire part and wrote is a u32.
            let ok = unsafe {
                WinHttpWriteData(request.0, buf.as_ptr().cast(), part as u32, &raw mut wrote)
            } != 0
                && wrote as usize == part;
            // Near the service's own limit a broken connection
            // means the same thing.
            if let Some(start) = start {
                ensure!(
                    start.elapsed() < UPLOAD_LIMIT - Duration::from_secs(8)
                        || (ok && start.elapsed() < UPLOAD_LIMIT),
                    TOO_SLOW
                );
            }
            ensure!(ok, CONNECTION_ERROR);
            left -= part;
        }

        Ok(())
    }
    fn write_location(request: &Handle, max: usize, sink: &mut dyn Write) -> Result<()> {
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
        Ok(())
    }

    pub(super) fn transfer(
        target: &Url,
        ask: Ask<'_>,
        max: usize,
        sink: &mut dyn Write,
    ) -> Result<u32> {
        let start = Instant::now();
        let large = ask.large || max >= 16 * 1024 * 1024;
        let limit = Duration::from_secs(match (ask.patient, large) {
            (true, _) => 300,
            (_, true) => 900,
            _ => 18,
        });
        let receive = match (ask.patient, large) {
            (true, _) => 120_000,
            (_, true) => 15_000,
            _ => 7000,
        };
        let conn = Connection::open(target, receive)?;
        let path = &target[url::Position::BeforePath..url::Position::AfterQuery];
        let track = matches!(ask.body, Body::Track(..));
        let (request, status) = conn.start(path, ask.body, ask.token, ask.follow, ask.from)?;
        let start = if track { Instant::now() } else { start };
        if status == 429
            && let Some(out) = ask.retry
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
            write_location(&request, max, sink)?;
            return Ok(status);
        }
        if (!ask.reasons && !(200..300).contains(&status)) || (ask.from > 0 && status != 206) {
            return Ok(status);
        }
        read_body(&request, max, sink, start, limit)?;
        Ok(status)
    }
    fn read_body(
        request: &Handle,
        max: usize,
        sink: &mut dyn Write,
        start: Instant,
        limit: Duration,
    ) -> Result<()> {
        let connection_error = CONNECTION_ERROR;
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
            Ok(())
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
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
