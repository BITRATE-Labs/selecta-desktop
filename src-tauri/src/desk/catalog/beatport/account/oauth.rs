//! Native public client. A system browser owns the provider's login page.
//! The only local listener is a one-use IPv4 loopback callback for this attempt.
use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    time::{Duration, Instant},
};
use url::Url;

const PORT: u16 = 41769;
const CALLBACK: &str = "/beatport";
pub(super) const REDIRECT: &str = "http://127.0.0.1:41769/beatport";
const AUTH: &str = "https://api.beatport.com/v4/auth/o/authorize/";

fn random_value() -> String {
    let bytes: [u8; 32] = rand::random();
    URL_SAFE_NO_PAD.encode(bytes)
}

pub(super) struct Attempt {
    pub state: String,
    pub verifier: Zeroizing<String>,
}
impl Attempt {
    pub fn new() -> Self {
        Self {
            state: random_value(),
            verifier: Zeroizing::new(random_value()),
        }
    }
    pub fn url(&self, client: &str) -> Result<Url> {
        let mut u = Url::parse(AUTH)?;
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(self.verifier.as_bytes()));
        u.query_pairs_mut()
            .append_pair("client_id", client)
            .append_pair("redirect_uri", REDIRECT)
            .append_pair("response_type", "code")
            .append_pair("state", &self.state)
            .append_pair("code_challenge", &challenge)
            .append_pair("code_challenge_method", "S256");
        Ok(u)
    }

    pub fn callback(&self, request: &str) -> Option<Result<Zeroizing<String>>> {
        let mut lines = request.split("\r\n");
        let (path, version) = lines.next()?.strip_prefix("GET ")?.split_once(' ')?;
        if !matches!(version, "HTTP/1.1" | "HTTP/1.0") || path.len() > 4096 {
            return None;
        }
        let mut hosts = lines
            .take_while(|s| !s.is_empty())
            .filter_map(|s| s.split_once(':'))
            .filter(|(k, _)| k.eq_ignore_ascii_case("host"));
        if hosts.next()?.1.trim() != "127.0.0.1:41769" || hosts.next().is_some() {
            return None;
        }
        if path.split_once('?')?.0 != CALLBACK || path.contains('#') {
            return None;
        }
        let url = Url::parse(&format!("http://127.0.0.1:{PORT}{path}")).ok()?;
        let mut state = None;
        let mut code = None;
        let mut denied = false;
        for (k, v) in url.query_pairs() {
            match k.as_ref() {
                "state" if state.is_none() => state = Some(v),
                "code" if code.is_none() => code = Some(v),
                "state" | "code" => return None,
                "error" => denied = true,
                _ => (),
            }
        }
        if state?.as_ref() != self.state {
            return None;
        }
        if denied {
            return Some(Err(anyhow!(
                "Beatport sign-in was declined. Try again when ready."
            )));
        }
        let code = code?;
        if code.is_empty() || !code.bytes().all(|b| b.is_ascii_graphic()) {
            return None;
        }
        Some(Ok(Zeroizing::new(code.into_owned())))
    }
    pub fn receive(&self, mut stream: TcpStream) -> Option<Result<Zeroizing<String>>> {
        let timeout = Duration::from_millis(600);
        stream.set_read_timeout(Some(timeout)).ok()?;
        stream.set_write_timeout(Some(timeout)).ok()?;
        let mut buf = Zeroizing::new([0; 8192]);
        let mut n = 0;
        let start = Instant::now();
        while n < buf.len() && start.elapsed() < timeout {
            let read = stream.read(&mut buf[n..]).ok()?;
            if read == 0 {
                break;
            }
            n += read;
            if buf[..n].windows(4).any(|s| s == b"\r\n\r\n") {
                break;
            }
        }
        let request = std::str::from_utf8(&buf[..n]).ok()?;
        let result = request
            .contains("\r\n\r\n")
            .then(|| self.callback(request))
            .flatten();
        let (status, message) = match &result {
            Some(Ok(_)) => (
                "200 OK",
                "Return to Selecta to finish signing in. You can close this tab.",
            ),
            Some(Err(_)) => (
                "200 OK",
                "You didn’t sign in to Beatport. You can close this tab and return to Selecta.",
            ),
            None => (
                "400 Bad Request",
                "This link is no longer active. Start sign-in in Selecta.",
            ),
        };
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Security-Policy: default-src 'none'\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{message}",
            message.len()
        );
        result
    }
}
pub(super) fn authorize(client: &str, current: impl Fn() -> bool) -> Result<Zeroizing<String>> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, PORT)).context(
        "The Beatport sign-in port is busy. Close another sign-in window and try again.",
    )?;
    listener.set_nonblocking(true)?;
    let attempt = Attempt::new();
    let url = attempt.url(client)?;
    ensure!(current(), "Sign-in cancelled");
    open(url.as_str())?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(180) {
        ensure!(current(), "Sign-in cancelled");
        match listener.accept() {
            Ok((connection, addr)) if addr.ip().is_loopback() => {
                if let Some(result) = attempt.receive(connection) {
                    return Ok(authorization_form(client, &result?, &attempt.verifier));
                }
            }
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(75))
            }
            Err(_) => bail!("Couldn’t receive the sign-in response. Try again."),
        }
    }
    bail!("Sign-in timed out. Start again from Beatport.")
}

pub(super) fn authorization_form(client: &str, code: &str, verifier: &str) -> Zeroizing<String> {
    Zeroizing::new(
        url::form_urlencoded::Serializer::new(String::new())
            .append_pair("client_id", client)
            .append_pair("grant_type", "authorization_code")
            .append_pair("redirect_uri", REDIRECT)
            .append_pair("code", code)
            .append_pair("code_verifier", verifier)
            .finish(),
    )
}
pub(super) fn refresh_form(client: &str, token: &str) -> Zeroizing<String> {
    Zeroizing::new(
        url::form_urlencoded::Serializer::new(String::new())
            .append_pair("client_id", client)
            .append_pair("grant_type", "refresh_token")
            .append_pair("refresh_token", token)
            .finish(),
    )
}
