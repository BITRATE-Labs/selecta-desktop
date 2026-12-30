//! Local developer registration only. Never embed a shared app secret in the installer.
//! The renderer receives neither the authorization code nor the session grant.
use crate::oauth::{self, Provider};
use anyhow::{Context, Result, ensure};
use parking_lot::{Mutex, MutexGuard};
use serde::Deserialize;
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

struct Session {
    access: Zeroizing<String>,
    until: Instant,
}
static SESSION: Mutex<Option<Session>> = Mutex::new(None);
static ACCOUNT: Mutex<()> = Mutex::new(());
static OVERRIDE_OFF: AtomicBool = AtomicBool::new(false);

/// Don't let a new browser grant replace the account during a transfer.
pub(crate) fn account() -> Result<MutexGuard<'static, ()>> {
    ACCOUNT
        .try_lock()
        .context("Finish the current SoundCloud request first.")
}

pub(crate) fn testing_grant() -> bool {
    std::env::var_os("SELECTA_SOUNDCLOUD_ACCESS_TOKEN").is_some()
}

pub(crate) fn configured() -> bool {
    testing_grant()
        || (std::env::var_os("SELECTA_SOUNDCLOUD_CLIENT_ID").is_some()
            && std::env::var_os("SELECTA_SOUNDCLOUD_CLIENT_SECRET").is_some())
}

fn checked(value: String) -> Result<Zeroizing<String>> {
    let value = Zeroizing::new(value);
    ensure!(
        (1..=8192).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_graphic()),
        "Invalid SoundCloud credential. Check the local configuration."
    );
    Ok(value)
}

impl Session {
    fn parse(body: &[u8]) -> Result<Self> {
        #[derive(Deserialize)]
        struct Grant {
            access_token: String,
            expires_in: u64,
        }
        let grant: Grant = serde_json::from_slice(body)
            .map_err(|_| anyhow::anyhow!("SoundCloud returned an incomplete sign-in."))?;
        ensure!(
            grant.expires_in > 15,
            "SoundCloud sign-in expired. Connect again."
        );
        Ok(Self {
            access: checked(grant.access_token)?,
            until: Instant::now() + Duration::from_secs(grant.expires_in.min(86400) - 15),
        })
    }
}

pub(crate) fn token() -> Result<Zeroizing<String>> {
    if !OVERRIDE_OFF.load(Ordering::Acquire)
        && let Ok(raw) = std::env::var("SELECTA_SOUNDCLOUD_ACCESS_TOKEN")
    {
        return checked(raw);
    }
    let mut session = SESSION.lock();
    if let Some(valid) = session.as_ref().filter(|s| Instant::now() < s.until) {
        return Ok(valid.access.clone());
    }
    *session = None;
    anyhow::bail!("Connect with SoundCloud to continue.")
}

pub(crate) fn connect() -> Result<()> {
    let _guard = account()?;
    if let Ok(raw) = std::env::var("SELECTA_SOUNDCLOUD_ACCESS_TOKEN") {
        checked(raw)?;
        OVERRIDE_OFF.store(false, Ordering::Release);
        return Ok(());
    }
    let config = "SoundCloud sign-in needs a local app registration. Configure the client ID and secret or import a playlist file.";
    let client = checked(std::env::var("SELECTA_SOUNDCLOUD_CLIENT_ID").context(config)?)?;
    let secret = checked(std::env::var("SELECTA_SOUNDCLOUD_CLIENT_SECRET").context(config)?)?;
    let form = oauth::authorize(Provider::SoundCloud, &client, Some(&secret), || true)?;
    let (status, bytes) = crate::https::soundcloud_form(form.as_bytes())?;
    let body = Zeroizing::new(bytes);
    ensure!(
        status == 200,
        "SoundCloud declined sign-in. Check the app registration and try again."
    );
    let session = Session::parse(&body)?;
    *SESSION.lock() = Some(session);
    Ok(())
}

/// Caller holds the account lock. Remove local access even when revocation
/// fails. An externally issued test grant does not belong to this app.
pub(crate) fn disconnect() -> Result<()> {
    OVERRIDE_OFF.store(true, Ordering::Release);
    let Some(session) = SESSION.lock().take() else {
        return Ok(());
    };
    let endpoint = url::Url::parse("https://api.soundcloud.com/disconnect")?;
    let response = crate::https::bytes(&endpoint, Some(&[]), Some(&session.access), 4096);
    ensure!(
        matches!(response, Ok((204, _))),
        "Disconnected here. Remove Selecta in SoundCloud’s connected apps to finish revoking access."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::oauth::{Attempt, Provider};

    #[test]
    fn soundcloud_binds_the_code_to_its_own_redirect_and_secret() {
        let attempt = Attempt::new(Provider::SoundCloud);
        let auth = attempt.url("local-client").unwrap();
        assert_eq!(auth.host_str(), Some("secure.soundcloud.com"));
        assert_eq!(auth.path(), "/authorize");
        assert!(!auth.as_str().contains(attempt.verifier.as_str()));
        assert!(auth.as_str().contains("code_challenge_method=S256"));
        let req = format!(
            "GET /soundcloud?state={}&code=a%2Bb HTTP/1.1\r\nHost: 127.0.0.1:41769\r\n\r\n",
            attempt.state
        );
        assert!(
            attempt
                .callback(&req.replace("/soundcloud", "/beatport"))
                .is_none()
        );
        assert!(
            attempt
                .callback(&req.replace(&attempt.state, "stale"))
                .is_none()
        );
        let code = attempt.callback(&req).unwrap().unwrap();
        let form = attempt.form("local-client", &code, Some("local&secret"));
        assert!(form.contains("client_secret=local%26secret"));
        assert!(form.contains("code=a%2Bb"));
        assert!(form.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A41769%2Fsoundcloud"));
        assert!(form.contains(&*attempt.verifier));
    }

    #[test]
    fn bad_responses_do_not_leak_secrets_or_create_sessions() {
        for body in [
            r#"{"access_token":"secret","expires_in":0}"#,
            r#"{"access_token":"secret\r\n","expires_in":3600}"#,
            r#"{"error":"secret"}"#,
        ] {
            let err = Session::parse(body.as_bytes()).err().unwrap();
            assert!(!format!("{err:#}").contains("secret"));
        }
        let session =
            Session::parse(br#"{"access_token":"test-token","expires_in":3600}"#).unwrap();
        assert_eq!(session.access.as_str(), "test-token");
        assert!(session.until > Instant::now());
    }
}
