//! Authorization is local to one Windows profile. Only Rust sees the grant.
use crate::oauth;
mod remember;
#[cfg(test)]
mod tests;
mod window;
use super::*;
use selecta_room::logs;
use std::time::{Duration, Instant};
use tauri::Manager;
use zeroize::Zeroizing;

#[derive(Default)]
pub(super) struct Account {
    state: Mutex<State>,
    fetch: Mutex<()>,
}
#[derive(Default)]
struct State {
    app: Option<tauri::AppHandle>,
    loaded: bool,
    client: String,
    token: Option<Token>,
    logging_in: bool,
    epoch: u64,
    remember: bool,
}
struct Token {
    access: Zeroizing<String>,
    refresh: Option<Zeroizing<String>>,
    expires: Instant,
}
#[derive(Deserialize)]
struct Response {
    access_token: String,
    refresh_token: Option<String>,
    token_type: Option<String>,
    expires_in: Option<u64>,
}
impl Token {
    fn from_body(bytes: &[u8]) -> Result<Self> {
        let r: Response = serde_json::from_slice(bytes)
            .context("Beatport returned an incomplete sign-in response")?;
        let access = Zeroizing::new(r.access_token);
        let refresh = r.refresh_token.map(Zeroizing::new);
        ensure!(
            r.token_type
                .as_ref()
                .is_none_or(|s| s.eq_ignore_ascii_case("bearer"))
                && (1..=8192).contains(&access.len())
                && access.bytes().all(|b| b.is_ascii_graphic())
                && refresh
                    .as_ref()
                    .is_none_or(|s| (1..=8192).contains(&s.len())
                        && s.bytes().all(|b| b.is_ascii_graphic())),
            "Beatport returned an invalid sign-in response."
        );
        let expires = r.expires_in.unwrap_or(300);
        ensure!(expires > 0, "Beatport returned an expired sign-in.");
        Ok(Self {
            access,
            refresh,
            expires: Instant::now()
                + Duration::from_secs(expires.min(86400).saturating_sub(25).max(1)),
        })
    }
}
fn client_id(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}
pub(super) fn open(address: &str) -> Result<()> {
    let url = url::Url::parse(address)?;
    ensure!(
        url.scheme() == "https"
            && matches!(
                url.host_str(),
                Some("www.beatport.com" | "api.beatport.com")
            )
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none(),
        "Invalid Beatport address"
    );
    crate::https::open_in_browser(&url)
}

impl Desk {
    pub(crate) fn beatport_window(&self, app: &tauri::AppHandle) {
        self.beatport.account.state.lock().app = Some(app.clone());
        // Left behind if Selecta stopped during a sign-in.
        window::clear_old(&self.bp_pages());
    }
    fn bp_pages(&self) -> PathBuf {
        self.root.join("Beatport.window")
    }
    /// The port of local pages that stand in for Beatport's. Only the
    /// sign-in rehearsal has them.
    fn bp_stand_in(&self) -> Option<u16> {
        if self.qa != "beatport-signin" {
            return None;
        }
        std::env::var("SELECTA_LAB_BEATPORT").ok()?.parse().ok()
    }
    fn bp_can_remember(&self) -> bool {
        self.discovery.personal && (self.bp_available() || self.bp_stand_in().is_some())
    }
    pub(super) fn bp_lab(&self) -> bool {
        matches!(
            self.qa.as_str(),
            "beatport-one"
                | "beatport-review"
                | "beatport-fault"
                | "beatport-sync"
                | "beatport-signin"
        )
    }
    fn bp_grant(&self) -> PathBuf {
        self.root.join("Beatport.signin")
    }
    fn bp_id_file(&self) -> PathBuf {
        self.root.join("Beatport.client")
    }
    // Every Beatport network path (sign-in, saved grant, catalog, downloads)
    // checks this. Local purchases and file matching do not.
    pub(super) fn bp_available(&self) -> bool {
        crate::flags::on(crate::flags::Flag::BeatportSignIn)
            && self.qa.is_empty()
            && !self.root.join(".isolated").exists()
    }
    fn prepare_account(&self, s: &mut State) {
        if s.loaded {
            return;
        }
        s.loaded = true;
        if self.bp_stand_in().is_some() {
            s.client = window::PUBLIC_CLIENT.into();
            s.remember = self.bp_grant().is_file();
            return;
        }
        if self.bp_lab() {
            s.client = "offline-lab".into();
            return;
        }
        if !self.bp_available() {
            return;
        }
        let configured = fs::read_to_string(self.bp_id_file())
            .ok()
            .or_else(|| std::env::var("SELECTA_DESKTOP_BEATPORT_CLIENT_ID").ok())
            .or_else(|| option_env!("SELECTA_DESKTOP_BEATPORT_CLIENT_ID").map(str::to_owned));
        // Existing developer profiles can keep their registered browser
        // return address. A normal installation needs no setup field.
        s.client = configured
            .as_deref()
            .map(str::trim)
            .filter(|v| client_id(v))
            .unwrap_or(window::PUBLIC_CLIENT)
            .to_owned();
        s.remember = self.discovery.personal && self.bp_grant().is_file();
    }
    pub(super) fn bp_account(&self) -> Value {
        let mut state = self.beatport.account.state.lock();
        self.prepare_account(&mut state);
        json!({"configured":!state.client.is_empty(),"signed":state.token.is_some()||state.remember,
          "signing":state.logging_in,"canRemember":self.bp_can_remember(),
          "remember":state.remember,"lab":self.bp_lab() && self.bp_stand_in().is_none(),
          "window":state.client==window::PUBLIC_CLIENT})
    }
    /// A new access token can be asked for without the password.
    pub(super) fn bp_can_refresh(&self) -> bool {
        let s = self.beatport.account.state.lock();
        s.remember || s.token.as_ref().is_some_and(|t| t.refresh.is_some())
    }
    pub(super) fn bp_epoch(&self) -> u64 {
        self.beatport.account.state.lock().epoch
    }
    // A late response from an earlier connection must never disconnect
    // the current one. Compare the access token as well as the account
    // generation in case another request refreshed it in the meantime.
    pub(super) fn bp_rejected(&self, epoch: u64, access: &str) -> Result<()> {
        let mut s = self.beatport.account.state.lock();
        if s.epoch == epoch
            && s.token
                .as_ref()
                .is_some_and(|t| t.access.as_str() == access)
        {
            s.epoch += 1;
            s.token = None;
            s.remember = false;
            remember::forget(&self.bp_grant())?;
        }
        Ok(())
    }
    pub(super) fn connect_beatport(&self, op: &str, v: &Value) -> Result<Value> {
        ensure!(
            self.bp_lab() || self.bp_available(),
            "This rehearsal stays offline"
        );
        let mut s = self.beatport.account.state.lock();
        self.prepare_account(&mut s);
        if op == "cancel_signin" {
            if s.logging_in {
                s.epoch += 1;
                s.logging_in = false
            }
            return Ok(Value::Null);
        }
        if op == "disconnect" {
            s.epoch += 1;
            s.token = None;
            s.logging_in = false;
            let remembered = std::mem::take(&mut s.remember);
            self.stop_beatport();
            remember::forget(&self.bp_grant())?;
            if remembered {
                self.preferences.touched("beatport.remember");
            }
            return Ok(Value::Null);
        }
        Self::check_bp_sign_in(op, &s)?;
        let app = s.app.clone();
        s.epoch += 1;
        let epoch = s.epoch;
        let client = s.client.clone();
        s.logging_in = true;
        drop(s);
        let result = self.authorize_beatport(epoch, &client, app);
        self.finish_bp_sign_in(epoch, &client, v, result)?;
        self.wake_bp_sync(false);
        Ok(Value::Null)
    }

    fn check_bp_sign_in(op: &str, s: &State) -> Result<()> {
        if s.logging_in
            && let Some(app) = &s.app
        {
            window::show(app);
        }
        ensure!(
            op == "signin" && !s.logging_in,
            "Finish the current Beatport sign-in first."
        );
        ensure!(
            s.token.is_none() && !s.remember,
            "Disconnect the current Beatport account first."
        );
        ensure!(
            client_id(&s.client),
            "Sign-in is unavailable in this profile."
        );
        Ok(())
    }

    fn authorize_beatport(
        &self,
        epoch: u64,
        client: &str,
        app: Option<tauri::AppHandle>,
    ) -> Result<Token> {
        let current = || self.bp_epoch() == epoch;
        if self.bp_lab() && self.bp_stand_in().is_none() {
            self.exchange_code("offline-fixture")
        } else if client == window::PUBLIC_CLIENT {
            app.context("Open Selecta to sign in to Beatport.")
                .and_then(|app| {
                    window::sign_in(&app, epoch, &self.bp_pages(), self.bp_stand_in(), current)
                })
                .and_then(|form| self.exchange_code(&form))
        } else {
            oauth::authorize(oauth::Provider::Beatport, client, None, current).and_then(|form| {
                ensure!(self.bp_epoch() == epoch, "Sign-in cancelled");
                self.exchange_code(&form)
            })
        }
    }

    fn finish_bp_sign_in(
        &self,
        epoch: u64,
        client: &str,
        v: &Value,
        result: Result<Token>,
    ) -> Result<()> {
        let mut s = self.beatport.account.state.lock();
        ensure!(s.epoch == epoch, "Sign-in cancelled");
        s.logging_in = false;
        let token = result?;
        let remember = v["remember"] == true && self.bp_can_remember() && token.refresh.is_some();
        if remember {
            remember::save(&self.bp_grant(), client, token.refresh.as_deref().unwrap())?;
        } else {
            remember::forget(&self.bp_grant())?;
        }
        if s.remember != remember {
            self.preferences.touched("beatport.remember");
        }
        s.remember = remember;
        s.token = Some(token);
        Ok(())
    }

    fn exchange_code(&self, form: &str) -> Result<Token> {
        if self.bp_stand_in().is_some() {
            // The stand-in page picks the answer with its code.
            for status in [400, 403, 429, 503] {
                if form.contains(&format!("code=answer-{status}&")) {
                    return Err(window::failure(status));
                }
            }
            return Token::from_body(
                br#"{"access_token":"generated-test-only","refresh_token":"generated-refresh-only","expires_in":3600}"#,
            );
        }
        if self.bp_lab() {
            return Token::from_body(
                br#"{"access_token":"generated-test-only","expires_in":3600}"#,
            );
        }
        ensure!(self.bp_available(), "Network disabled for this profile");
        let (status, data) = crate::https::beatport_form(form.as_bytes())?;
        let body = Zeroizing::new(data);
        if status != 200 {
            let answer: Value = serde_json::from_slice(&body).unwrap_or_default();
            logs::line(&format!(
                "beatport sign-in: Beatport answered {status} {}",
                answer["error"]
                    .as_str()
                    .and_then(window::known)
                    .unwrap_or("")
            ));
            return Err(window::failure(status));
        }
        Token::from_body(&body)
    }
    pub(super) fn bp_access(&self, epoch: u64, force: bool) -> Result<Zeroizing<String>> {
        let _one = self.beatport.account.fetch.lock();
        let mut s = self.beatport.account.state.lock();
        self.prepare_account(&mut s);
        ensure!(
            s.epoch == epoch && !s.logging_in,
            "The account changed. Choose the track again."
        );
        if !force
            && let Some(t) = &s.token
            && t.expires > Instant::now()
        {
            return Ok(t.access.clone());
        }
        let refresh = if let Some(value) = s.token.as_ref().and_then(|t| t.refresh.as_ref()) {
            value.clone()
        } else if s.remember && self.bp_can_remember() {
            match remember::read(&self.bp_grant(), &s.client) {
                Ok(saved) => saved,
                Err(_) => {
                    s.remember = false;
                    s.token = None;
                    bail!("Sign in to Beatport again on this computer.")
                }
            }
        } else {
            s.token = None;
            bail!("Sign in to Beatport to continue.")
        };
        let client = s.client.clone();
        drop(s);
        let result = self.exchange_code(&oauth::refresh_form(&client, &refresh));
        let mut s = self.beatport.account.state.lock();
        ensure!(s.epoch == epoch, "The account changed. Try again.");
        let mut token = match result {
            Ok(t) => t,
            Err(e) => {
                if e.is::<window::Rejected>() {
                    s.epoch += 1;
                    s.token = None;
                    s.remember = false;
                    remember::forget(&self.bp_grant())?;
                } else if let Some(token) = &mut s.token {
                    // A transient outage must not discard a session-only
                    // refresh token or reuse an access token we couldn't renew.
                    token.expires = Instant::now();
                }
                return Err(e);
            }
        };
        let access = token.access.clone();
        let refresh = token.refresh.get_or_insert(refresh);
        if s.remember {
            remember::save(&self.bp_grant(), &client, refresh)?
        }
        s.token = Some(token);
        Ok(access)
    }
}
