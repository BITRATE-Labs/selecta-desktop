use super::*;
#[test]
fn callback_only_accepts_the_attempt_and_never_reflects_a_code() {
    let attempt = oauth::Attempt::new(oauth::Provider::Beatport);
    let challenge = attempt.url("our-public-app").unwrap();
    assert_eq!(challenge.host_str(), Some("api.beatport.com"));
    assert!(!challenge.as_str().contains(attempt.verifier.as_str()));
    assert!(challenge.as_str().contains("code_challenge_method=S256"));
    let req = format!(
        "GET /beatport?state={}&code=test%2Bcode HTTP/1.1\r\nHost: 127.0.0.1:41769\r\n\r\n",
        attempt.state
    );
    let code = attempt.callback(&req).unwrap().unwrap();
    assert_eq!(code.as_str(), "test+code");
    let body = attempt.form("our-public-app", &code, None);
    assert!(body.contains("code=test%2Bcode"));
    for broken in [
        req.replace(&attempt.state, "other"),
        req.replace("/beatport", "/other"),
        req.replace("Host: 127.0.0.1", "Host: host"),
        req.replace("code=test", "code=x&code=test"),
        req.replace("state=", "state=x&state="),
        req.replace("GET ", "POST "),
    ] {
        assert!(attempt.callback(&broken).is_none());
    }
    assert!(
        attempt
            .callback(&req.replace("code=test%2Bcode", "error=denied"))
            .unwrap()
            .is_err()
    );
    assert!(Token::from_body(br#"{"token_type":"Basic","access_token":"abc"}"#).is_err());
    assert!(Token::from_body(br#"{"access_token":"bad\r\ninfo"}"#).is_err());
    assert!(Token::from_body(br#"{"access_token":"ok","expires_in":0}"#).is_err());
}
#[test]
fn browser_landing_page_shows_the_outcome_without_account_details() -> Result<()> {
    use std::{
        io::{Read, Write},
        net::{Ipv4Addr, TcpListener, TcpStream},
    };
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let attempt = oauth::Attempt::new(oauth::Provider::Beatport);
    for (state, suffix, expected, message) in [
        (
            &*attempt.state,
            "code=sample-code",
            Some(true),
            "finish signing in",
        ),
        (
            &*attempt.state,
            "error=denied&error_description=private-message",
            Some(false),
            "didn’t sign in",
        ),
        ("stale", "code=sample-code", None, "400 Bad Request"),
    ] {
        let mut browser = TcpStream::connect(listener.local_addr()?)?;
        let (socket, _) = listener.accept()?;
        write!(
            browser,
            "GET /beatport?state={state}&{suffix} HTTP/1.1\r\nHost: 127.0.0.1:41769\r\n\r\n"
        )?;
        let outcome = attempt.receive(socket);
        assert_eq!(outcome.map(|r| r.is_ok()), expected);
        let mut response = String::new();
        browser.read_to_string(&mut response)?;
        assert!(response.contains(message));
        assert!(response.contains("Cache-Control: no-store"));
        assert!(!response.contains(&attempt.state));
        assert!(!response.contains("sample-code"));
        assert!(!response.contains("private-message"));
        let (headers, body) = response.split_once("\r\n\r\n").unwrap();
        assert!(headers.contains(&format!("Content-Length: {}", body.len())));
    }
    Ok(())
}

#[cfg(windows)]
#[test]
fn remembered_connection_is_windows_protected_and_scoped_to_the_app() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("grant");
    remember::save(&file, "public-client", "test-refresh-unique")?;
    let raw = fs::read(&file)?;
    assert!(!String::from_utf8_lossy(&raw).contains("test-refresh-unique"));
    assert_eq!(
        remember::read(&file, "public-client")?.as_str(),
        "test-refresh-unique"
    );
    assert!(remember::read(&file, "another").is_err());
    remember::forget(&file)?;
    assert!(!file.exists());
    Ok(())
}
