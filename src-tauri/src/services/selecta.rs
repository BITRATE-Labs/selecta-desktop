//! One member's connection to the Selecta website: the browser sign-in, the
//! key it leaves behind and every request made with it.
use super::*;
pub mod borrowed;
mod group;
mod keep;
mod social;
#[cfg(test)]
pub(crate) use keep::fake;
pub(crate) use keep::{Listing, Partial, STAYS, Stored, Transit, Usage};
mod login;
#[cfg(test)]
mod tests;
mod vault;
use login::{Answer, Pending};
use parking_lot::Mutex;
use std::{
    io::{Read, Write},
    sync::Arc,
    thread,
    time::Duration,
};
use zeroize::Zeroizing;

type Upload = fn(&Url, &mut dyn Read, u32) -> Result<(u32, Vec<u8>)>;
type Transport = fn(&Url, Option<&[u8]>, Option<&str>, usize) -> Result<(u32, Vec<u8>)>;

fn catalogue_page(site: &str, query: &str) -> Result<Url> {
    let query = query.trim();
    ensure!(
        !query.is_empty()
            && query.chars().count() <= 256
            && !query.chars().any(char::is_control)
            && !query.contains(['\\', '@'])
            && !query.contains("://"),
        "Check the artist and title first"
    );
    let mut page = Url::parse(match site {
        "Beatport" => "https://www.beatport.com/search",
        "Discogs" => "https://www.discogs.com/search/",
        "SoundCloud" => "https://soundcloud.com/search/sounds",
        _ => bail!("Unknown catalogue"),
    })?;
    page.query_pairs_mut().append_pair("q", query);
    Ok(page)
}

/// The one service this app signs in to. Tests supply a local stand-in.
struct Site {
    web: Url,
    api: Url,
    cloud: String,
    transport: Transport,
    upload: Upload,
    fetch: fn(&Url, u64, usize, &mut dyn Write) -> Result<u32>,
}
impl Site {
    fn release_page(&self, file: &str) -> Result<Url> {
        ensure!(id(file), "Invalid Selecta file");
        Ok(self.web.join(&format!("library/{file}?check=release"))?)
    }
    fn live() -> Self {
        Self {
            web: Url::parse("https://trackselecta.com/").expect("fixed address"),
            api: Url::parse("https://upbeat-cormorant-912.convex.site/").expect("fixed address"),
            cloud: "https://upbeat-cormorant-912.convex.cloud".into(),
            transport: crate::https::member,
            upload: crate::https::upload,
            fetch: crate::https::resume,
        }
    }
    fn send(
        &self,
        target: &Url,
        body: Option<&Value>,
        token: Option<&str>,
        max: usize,
    ) -> Result<(u32, Zeroizing<Vec<u8>>)> {
        let body = body.map(serde_json::to_vec).transpose()?;
        let (status, bytes) = (self.transport)(target, body.as_deref(), token, max)?;
        Ok((status, Zeroizing::new(bytes)))
    }
    /// True when the service no longer accepts the key.
    fn revoke(&self, key: &str) -> bool {
        self.api
            .join("api/key/revoke")
            .map_err(anyhow::Error::from)
            .and_then(|url| self.send(&url, Some(&json!({})), Some(key), 4096))
            .is_ok_and(|(status, _)| matches!(status, 200 | 401))
    }
}

/// Why the service declined a request.
#[derive(Debug)]
pub(crate) struct Refusal {
    pub status: u32,
    /// The service's own reason. Plain-text refusals carry none.
    pub code: Option<String>,
    lacks: bool,
}
impl Refusal {
    fn read(status: u32, body: &[u8]) -> Self {
        Self {
            status,
            code: serde_json::from_slice::<Value>(body)
                .ok()
                .and_then(|v| v["code"].as_str().map(str::to_owned)),
            lacks: std::str::from_utf8(body).is_ok_and(|s| s.starts_with("this key lacks")),
        }
    }
}
impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match (self.status, self.code.as_deref()) {
            (401, _) => "Sign in to Selecta again.",
            (403, _) if self.lacks => {
                "This sign-in doesn’t allow that yet. Open Selecta and choose Allow."
            }
            (_, Some("vaultFull")) => "Vault full",
            (403, _) => "This Selecta account can’t make changes.",
            (404, _) => "This is no longer available on Selecta.",
            (400, Some("takenDown")) => "Selecta can’t store this recording.",
            // Follows the folder's name.
            (400, Some("folderShared")) => "stop sharing it on trackselecta.com, then try again.",
            (400, Some("cannotFriendYourself")) => "That’s your own friend link.",
            (400, Some("tooManyRequests")) => "Too many requests. Try again later.",
            (409, _) => "This changed on Selecta. Refresh to review it.",
            (413, _) => "This is too large to send to Selecta.",
            (429 | 500.., _) => "Selecta is busy. Try again in a moment.",
            _ => return write!(f, "Selecta declined this request ({}).", self.status),
        })
    }
}
impl Refusal {
    pub fn folder_shared(&self) -> bool {
        self.code.as_deref() == Some("folderShared")
    }
    pub fn vault_full(&self) -> bool {
        self.code.as_deref() == Some("vaultFull")
    }
}
impl std::error::Error for Refusal {}

struct Client {
    key: Zeroizing<String>,
    name: Option<String>,
    scopes: Vec<String>,
    contributes: bool,
    member: Option<String>,
    /// The connected VRDex account, `null` without one. `None` until the
    /// service has answered once: a saved sign-in does not hold it.
    vrdex: Option<Value>,
}
impl Client {
    fn allows(&self, scope: &str) -> bool {
        self.scopes.iter().any(|s| s == scope)
    }
    fn read(key: Zeroizing<String>, info: &Value) -> Result<Self> {
        Ok(Self {
            key,
            name: info["displayName"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().filter(|c| !c.is_control()).take(80).collect()),
            scopes: info["scopes"]
                .as_array()
                .context("Selecta returned an incomplete account")?
                .iter()
                .filter_map(|s| s.as_str().map(str::to_owned))
                .collect(),
            contributes: info["canContribute"] == true,
            vrdex: None,
            member: Some(
                info["memberId"]
                    .as_str()
                    .filter(|s| id(s))
                    .context("Selecta returned an incomplete account")?
                    .to_owned(),
            ),
        })
    }
    fn context(site: &Site, key: Zeroizing<String>) -> Result<Self> {
        let (status, body) =
            site.send(&site.api.join("api/key/context")?, None, Some(&key), 65536)?;
        if status != 200 {
            return Err(Refusal::read(status, &body).into());
        }
        Self::answered(key, &serde_json::from_slice(&body)?)
    }
    /// What the service itself just said about this key.
    fn answered(key: Zeroizing<String>, info: &Value) -> Result<Self> {
        let mut client = Self::read(key, info)?;
        client.vrdex = Some(info["vrdex"].clone());
        Ok(client)
    }
}
enum Connection {
    Fixture,
    Member(Client),
}
#[derive(Default)]
struct State {
    rev: u64,
    loaded: bool,
    saved: bool,
    connection: Option<Arc<Connection>>,
    pending: Option<Arc<Pending>>,
    /// Permissions the service would still add to this key. Never saved.
    more: Vec<String>,
}
impl State {
    /// A late response from an earlier attempt cannot cancel or approve a new one.
    fn finish_attempt(&mut self, pending: &Arc<Pending>) -> bool {
        if !self
            .pending
            .as_ref()
            .is_some_and(|p| Arc::ptr_eq(p, pending))
        {
            return false;
        }
        self.pending = None;
        true
    }
}
const SEAL: &str = "selecta-desktop/selecta/v1";
pub(super) struct Session {
    state: Mutex<State>,
    site: Arc<Site>,
    /// Where a sign-in may be kept. None where it always ends with the app.
    file: Option<PathBuf>,
}
impl Session {
    pub(super) fn new(lab: bool, file: Option<PathBuf>) -> Self {
        Self {
            state: Mutex::new(State {
                connection: lab.then(|| Arc::new(Connection::Fixture)),
                ..State::default()
            }),
            site: Arc::new(Site::live()),
            file,
        }
    }
    pub(super) fn member(&self) -> Option<String> {
        match self.connected().ok()?.0.as_ref() {
            Connection::Member(client) => client.member.clone(),
            Connection::Fixture => None,
        }
    }
    pub(super) fn active(&self) -> bool {
        self.connected().is_ok()
    }
    /// Open the saved sign-in once. Reading it needs no network. A copy from
    /// another computer or Windows account can't be opened and is dropped.
    fn load(&self, state: &mut State) {
        if std::mem::replace(&mut state.loaded, true) || state.connection.is_some() {
            return;
        }
        let Some(file) = self.file.as_deref().filter(|f| f.is_file()) else {
            return;
        };
        let opened = fs::read(file)
            .map_err(anyhow::Error::from)
            .and_then(|sealed| crate::protected::dpapi(&sealed, SEAL, false))
            .and_then(|raw| {
                let v: Value = serde_json::from_slice(&raw)?;
                Client::read(Zeroizing::new(text(&v, "key")?.to_owned()), &v)
            });
        match opened {
            Ok(client) => {
                state.connection = Some(Arc::new(Connection::Member(client)));
                state.saved = true;
            }
            Err(_) => {
                let _ = crate::protected::forget(file);
            }
        }
    }
    fn save(&self, client: &Client) -> Result<()> {
        let file = self.file.as_deref().context("Sign-in ends with the app")?;
        let raw = Zeroizing::new(serde_json::to_vec(&json!({
            "key":&*client.key,"displayName":client.name,"scopes":client.scopes,
            "canContribute":client.contributes,"memberId":client.member,
        }))?);
        crate::protected::write(file, &crate::protected::dpapi(&raw, SEAL, true)?)
    }
    fn forget(&self, state: &mut State) -> Result<()> {
        state.rev += 1;
        state.connection = None;
        state.saved = false;
        state.more.clear();
        self.file
            .as_deref()
            .map_or(Ok(()), crate::protected::forget)
    }
    fn connected(&self) -> Result<(Arc<Connection>, u64)> {
        let mut state = self.state.lock();
        self.load(&mut state);
        Ok((
            state
                .connection
                .clone()
                .context("Sign in to Selecta first.")?,
            state.rev,
        ))
    }
    fn status(&self, mode: &Mode) -> Value {
        let mut state = self.state.lock();
        self.load(&mut state);
        let mut out = json!({
            "configured":state.connection.is_some(),"lab":!matches!(mode,Mode::Online),
            "vault":false,
            "pending":state.pending.as_ref().map(|p| json!({"code":p.code})),
        });
        match state.connection.as_deref() {
            Some(Connection::Member(c)) => {
                out["name"] = json!(c.name);
                out["member"] = json!(c.member);
                out["scopes"] = json!(c.scopes);
                out["more"] = json!(state.more);
                out["contributes"] = json!(c.contributes);
                if let Some(vrdex) = &c.vrdex {
                    out["vrdex"] = vrdex.clone();
                }
                out["vault"] = json!(c.allows("vault:read"));
            }
            Some(Connection::Fixture) => {
                out["vault"] =
                    json!(matches!(mode,Mode::Lab(folder) if folder.join("groups.json").is_file()));
            }
            None => {}
        }
        out
    }
    /// One member request. Answers for a connection that has since changed are
    /// dropped, and a key the service no longer accepts signs out here.
    fn call(&self, client: &Client, rev: u64, target: &Url, body: Option<&Value>) -> Result<Value> {
        let (status, bytes) = self
            .site
            .send(target, body, Some(&client.key), 12_000_000)?;
        let mut state = self.state.lock();
        ensure!(
            rev == state.rev,
            "The Selecta connection changed. Open the playlist again."
        );
        if status == 401 {
            self.forget(&mut state)?;
        }
        drop(state);
        if status != 200 {
            return Err(Refusal::read(status, &bytes).into());
        }
        serde_json::from_slice(&bytes).context("Selecta returned incomplete data")
    }
    /// Bind the whole step to the connection that owns this conversation. A late
    /// reply cannot be applied to a different sign-in, even after a reconnect.
    pub(super) fn assistant(&self, member: &str, input: Option<&Value>) -> Result<Value> {
        let (connection, rev) = self.connected()?;
        let Connection::Member(client) = connection.as_ref() else {
            bail!("Test profiles stay offline")
        };
        ensure!(
            client.member.as_deref() == Some(member) && client.allows("agent:chat"),
            "This sign-in does not have assistant access"
        );
        let path = if input.is_some() {
            "api/agent/step"
        } else {
            "api/agent/access"
        };
        let target = self.site.api.join(path)?;
        match self.call(client, rev, &target, Some(input.unwrap_or(&json!({})))) {
            Err(e) => match e.downcast_ref::<Refusal>().map(|r| r.status) {
                Some(401 | 403 | 404) => Ok(json!({"enabled": false})),
                Some(429) => bail!("Assistant limit reached. Try again later."),
                Some(503) => bail!("The assistant couldn’t finish this step. Try again."),
                _ => Err(e),
            },
            ok => ok,
        }
    }
    pub(super) fn post(&self, path: &str, body: &Value) -> Result<Value> {
        let (connection, rev) = self.connected()?;
        let Connection::Member(client) = connection.as_ref() else {
            bail!("Test profiles stay offline")
        };
        self.call(client, rev, &self.site.api.join(path)?, Some(body))
    }
    /// The key was never kept, or nobody will use it. Returning it matters:
    /// a member may hold 16, and an abandoned one counts until it is revoked.
    fn give_back(&self, key: Zeroizing<String>) -> thread::JoinHandle<bool> {
        let site = self.site.clone();
        thread::spawn(move || site.revoke(&key))
    }
    pub(super) fn close(&self) {
        let (pending, kept) = {
            let mut state = self.state.lock();
            let kept = state.saved;
            (
                state.pending.take(),
                if kept { None } else { state.connection.take() },
            )
        };
        let mut keys: Vec<_> = pending.iter().map(|p| p.key.clone()).collect();
        if let Some(Connection::Member(client)) = kept.as_deref() {
            keys.push(client.key.clone());
        }
        let jobs: Vec<_> = keys.into_iter().map(|k| self.give_back(k)).collect();
        // Closing the app must not wait on a slow network.
        for _ in 0..25 {
            if jobs.iter().all(|j| j.is_finished()) {
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
    fn sign_in(&self) -> Result<()> {
        ensure!(
            !self.active(),
            "Sign out of the current Selecta account first."
        );
        self.cancel();
        let pending = Arc::new(login::start(&self.site)?);
        self.state.lock().pending = Some(pending);
        Ok(())
    }
    fn cancel(&self) {
        if let Some(pending) = self.state.lock().pending.take() {
            // Approval may have landed a moment ago.
            self.give_back(pending.key.clone());
        }
    }
    fn poll(&self) -> Result<()> {
        let Some(pending) = self.state.lock().pending.clone() else {
            return Ok(());
        };
        let client = match pending.check(&self.site)? {
            Answer::Waiting => return Ok(()),
            Answer::Expired => {
                let mut state = self.state.lock();
                if !state.finish_attempt(&pending) {
                    return Ok(());
                }
                drop(state);
                self.give_back(pending.key.clone());
                bail!("This code has expired.")
            }
            Answer::Approved => match Client::context(&self.site, pending.key.clone()) {
                Ok(client) => client,
                // Approved, but the account couldn't be read yet. Ask again.
                Err(_) => return Ok(()),
            },
        };
        let mut state = self.state.lock();
        if !state.finish_attempt(&pending) {
            return Ok(());
        }
        state.rev += 1;
        // A sign-in that can't be saved still works until the app closes.
        state.saved = self.save(&client).is_ok();
        state.connection = Some(Arc::new(Connection::Member(client)));
        Ok(())
    }
    /// Read the account again: a name, a permission or the whole key may have
    /// changed on the website since it was saved.
    /// `vrdex` first has the service read the VRDex profiles again. That can
    /// take over a minute, so only a request nobody waits for asks for it.
    fn refresh(&self, vrdex: bool) -> Result<()> {
        let (connection, rev) = self.connected()?;
        let Connection::Member(client) = connection.as_ref() else {
            return Ok(());
        };
        let mut page = self.site.api.join("api/key/context")?;
        page.set_query(vrdex.then_some("vrdex=refresh"));
        let info = self.call(client, rev, &page, None)?;
        let fresh = Client::answered(client.key.clone(), &info)?;
        ensure!(
            fresh.member == client.member,
            "Your Selecta account changed. Sign in again."
        );
        let more = self.more(&fresh, rev);
        let mut state = self.state.lock();
        if state.rev == rev {
            if state.saved {
                self.save(&fresh)?;
            }
            state.more = more;
            state.connection = Some(Arc::new(Connection::Member(fresh)));
        }
        Ok(())
    }
    fn open_page(&self, op: &str, v: &Value) -> Result<Value> {
        let page = match op {
            "open_page" => self
                .state
                .lock()
                .pending
                .as_ref()
                .context("Start the sign-in again.")?
                .page
                .clone(),
            "allow" => self.allow_page(v)?,
            "profile" => self.site.web.join("library/profile")?,
            "release" => self.site.release_page(text(v, "file")?)?,
            "catalogue" => catalogue_page(text(v, "site")?, text(v, "query")?)?,
            _ => bail!("Unknown page"),
        };
        crate::https::open_in_browser(&page)?;
        Ok(Value::Null)
    }

    pub(super) fn handle(&self, mode: &Mode, v: &Value) -> Result<Value> {
        let op = text(v, "op")?;
        if op.starts_with("friend")
            || matches!(
                op,
                "sign_in"
                    | "open_page"
                    | "allow"
                    | "poll"
                    | "account"
                    | "vrdex_refresh"
                    | "vrdex_choose"
                    | "profile"
                    | "release"
                    | "catalogue"
            )
        {
            ensure!(matches!(mode, Mode::Online), "Test profiles stay offline");
        }
        match op {
            "session" => Ok(self.status(mode)),
            "status" => {
                // Agent-readable status never includes an approval code or an account.
                let info = self.status(mode);
                Ok(
                    json!({"configured":info["configured"], "lab":info["lab"], "vault":info["vault"]}),
                )
            }
            "cancel_download" => {
                self.state.lock().rev += 1;
                Ok(Value::Null)
            }
            "sign_in" => {
                self.sign_in()?;
                Ok(self.status(mode))
            }
            "open_page" | "allow" | "release" | "profile" | "catalogue" => self.open_page(op, v),
            "poll" => {
                self.poll()?;
                Ok(self.status(mode))
            }
            "cancel_sign_in" => {
                self.cancel();
                Ok(self.status(mode))
            }
            "account" => {
                self.refresh(false)?;
                Ok(self.status(mode))
            }
            "vrdex_refresh" => {
                self.refresh(true)?;
                Ok(self.status(mode))
            }
            "vrdex_choose" => {
                let chosen = text(v, "profileId")?;
                self.post("api/vrdex/choose", &json!({"profileId":chosen}))?;
                self.refresh(false)?;
                Ok(self.status(mode))
            }
            "disconnect" => self.disconnect(mode),
            _ if op.starts_with("friend") => self.social(op, v),
            _ => self.library_request(mode, op, v),
        }
    }
    fn disconnect(&self, mode: &Mode) -> Result<Value> {
        self.cancel();
        let (connection, forgotten) = {
            let mut state = self.state.lock();
            self.load(&mut state);
            (state.connection.take(), self.forget(&mut state))
        };
        // Sign out here first. Selecta may be out of reach.
        let revoked = match connection.as_deref() {
            Some(Connection::Member(client)) => self.site.revoke(&client.key),
            _ => true,
        };
        forgotten?;
        let mut out = self.status(mode);
        out["revoked"] = json!(revoked);
        Ok(out)
    }
    fn online_library(
        &self,
        client: &Client,
        rev: u64,
        (path, data, file): Request<'_>,
    ) -> Result<Value> {
        let mut target = self.site.api.join(path)?;
        if let Some(value) = file {
            target.query_pairs_mut().append_pair("fileId", value);
        }
        Ok(match self.call(client, rev, &target, data.as_ref()) {
            Err(e)
                if e.downcast_ref::<Refusal>().is_some_and(|r| r.status == 404)
                    && matches!(path, "api/track" | "api/playlists/get") =>
            {
                Value::Null
            }
            other => other?,
        })
    }
    fn library_request(&self, mode: &Mode, op: &str, v: &Value) -> Result<Value> {
        let (connection, rev) = self.connected()?;
        let (path, data, file) = request_for(op, v)?;
        let result = match (mode, connection.as_ref()) {
            (Mode::Lab(folder), Connection::Fixture) => fixture_request(folder, path, v, file)?,
            (Mode::Online, Connection::Member(client))
                if (file.is_some() || op == "sources") && !client.allows("library:read") =>
            {
                Value::Null
            }
            (Mode::Online, Connection::Member(client)) => {
                self.online_library(client, rev, (path, data, file))?
            }
            _ => bail!("Test profiles stay offline"),
        };
        if file.is_some() && !result.is_null() {
            // Only the identities are needed. Do not expose remote paths,
            // private analysis, cues or account data to the webview.
            return Ok(json!({
                "file":{"_id":result["file"]["_id"],"audioSha":result["file"]["audioSha"]},
                "entry":if result["entry"].is_null(){Value::Null}else{json!({"fileId":result["entry"]["fileId"],"fileSha":result["entry"]["fileSha"]})}
            }));
        }
        Ok(result)
    }
}

fn pagination(v: &Value) -> Result<Value> {
    let cursor = &v["cursor"];
    ensure!(
        cursor.is_null() || cursor.as_str().is_some_and(|n| n.len() <= 8192),
        "Select the first page again"
    );
    Ok(json!({"paginationOpts":{"numItems":50,"cursor":cursor}}))
}

type Request<'a> = (&'static str, Option<Value>, Option<&'a str>);
fn request_for<'a>(op: &str, v: &'a Value) -> Result<Request<'a>> {
    let arg = |k| -> Result<&str> {
        let given = text(v, k)?;
        ensure!(id(given), "Invalid Selecta ID");
        Ok(given)
    };
    Ok(match op {
        "list" | "groups" | "group" => {
            let mut data = pagination(v)?;
            let path = match op {
                "groups" => "api/playlists/listGroups",
                "group" => {
                    data["groupId"] = json!(arg("groupId")?);
                    "api/playlists/listGroup"
                }
                _ => {
                    let kind = text(v, "kind")?;
                    ensure!(
                        matches!(kind, "owned" | "shared"),
                        "Choose owned or shared playlists"
                    );
                    data["kind"] = json!(kind);
                    "api/playlists/list"
                }
            };
            (path, Some(data), None)
        }
        "get" => (
            "api/playlists/get",
            Some(json!({"crateId":arg("crateId")?})),
            None,
        ),
        "track" => ("api/track", None, Some(arg("fileId")?)),
        "sources" => (
            "api/research/sources",
            Some(json!({"fileId":arg("fileId")?})),
            None,
        ),
        _ => bail!("Unknown Selecta request"),
    })
}

fn fixture_request(folder: &Path, path: &str, v: &Value, file: Option<&str>) -> Result<Value> {
    let name = match path {
        "api/playlists/listGroups" => "groups.json",
        "api/playlists/listGroup" if v["groupId"] == "test-group" => "group-page.json",
        "api/playlists/get" if v["crateId"] == "test-list" => "group-set.json",
        "api/playlists/list" if v["kind"] == "owned" => {
            return Ok(json!({"page":[],"continueCursor":"","isDone":true}));
        }
        "api/playlists/list" => "playlist-list.json",
        "api/playlists/get" if v["crateId"] == "playlist-a" => "playlist.json",
        "api/track" if file == Some("file-1") => "track-1.json",
        "api/track" if file == Some("file-2") => "track-2.json",
        "api/research/sources" => return Ok(json!([])),
        _ => return Ok(Value::Null),
    };
    fixture(folder, name)
}
