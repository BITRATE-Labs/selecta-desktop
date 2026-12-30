//! Local OBS WebSocket v5. Losing this socket never tears down either HTTP output.
mod output;
mod sources;
use super::{
    visuals_status::{Numbers, Obs as Placed, Page, Source, VENUES},
    *,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
use sources::*;
use std::{
    net::{Ipv4Addr, TcpStream},
    path::Path,
    time::{Duration, Instant},
};
use tungstenite::{Message, WebSocket};
use zeroize::Zeroizing;

#[derive(Default)]
pub(super) struct Control {
    socket: Option<Connection>,
    watch: Watch,
    /// The last stream report and collection name, repeated while OBS is busy.
    last: Value,
    name: Option<String>,
    /// When to try next while not connected.
    retry: Option<Instant>,
    /// What the DJ typed because OBS's own settings were missing or refused.
    /// Kept until Selecta closes.
    typed: Option<Login>,
    /// What OBS refused, until it closes or the DJ changes something.
    refused: Option<Login>,
    /// The state to show while there is no connection.
    apart: &'static str,
    /// Why OBS can't be used. OBS that is closed or starting is no trouble.
    trouble: Option<String>,
    /// Selecta's sources by OBS id, and when they were last listed.
    sources: Vec<(String, Source)>,
    listed: Option<(Instant, usize)>,
    /// The last answer about them, and when it came.
    found: Option<(Instant, Placed)>,
    out: output::State,
}
/// The port and password.
type Login = (u16, Zeroizing<String>);
/// OBS's own WebSocket settings, as OBS saves and defaults them.
#[derive(Deserialize)]
#[serde(default)]
struct Settings {
    server_enabled: bool,
    server_port: u16,
    server_password: String,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            server_enabled: false,
            server_port: 4455,
            server_password: String::new(),
        }
    }
}
/// Nothing if this OBS has no such file: portable, or not installed.
fn read_settings(file: &Path) -> Result<Option<(Login, bool)>> {
    const BAD: &str = "Cannot read the WebSocket settings of OBS.";
    let data = match fs::read(file) {
        Ok(data) => Zeroizing::new(data),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => bail!(BAD),
    };
    // The reason could quote the file.
    let found: Settings = serde_json::from_slice(&data).map_err(|_| anyhow!(BAD))?;
    let login = (found.server_port, Zeroizing::new(found.server_password));
    Ok(Some((login, found.server_enabled)))
}
/// How long an answer about the sources counts while OBS gives no new one.
const ANSWER: Duration = Duration::from_secs(15);
const RETRY: Duration = Duration::from_secs(5);
struct Connection {
    ws: WebSocket<TcpStream>,
    sequence: u64,
}
trait Obs {
    fn call(&mut self, request: &str, data: Value) -> Result<Value>;
}

const OFFLINE: &str = "OBS disconnected. Check Tools > WebSocket Server Settings in OBS.";
const WRONG: &str = "Wrong password";
const INVALID: &str = "Unexpected OBS reply. Use OBS with WebSocket 5.4 or newer.";
const DECLINED: &str = "OBS declined";
/// OBS declines everything while it changes scene collection. The connection
/// is still good then.
fn declined(e: &anyhow::Error) -> bool {
    e.to_string().starts_with(DECLINED)
}
fn string<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key].as_str().filter(|s| !s.is_empty()).context(INVALID)
}
fn proof(password: &[u8], salt: &str, challenge: &str) -> String {
    let hash = |a: &[u8], b: &str| {
        STANDARD.encode(Sha256::new().chain_update(a).chain_update(b).finalize())
    };
    let secret = Zeroizing::new(hash(password, salt));
    hash(secret.as_bytes(), challenge)
}
fn open(port: u16) -> std::io::Result<TcpStream> {
    // Windows takes seconds to give up on a closed port of its own.
    let near = Duration::from_millis(250);
    TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), near)
}
impl Connection {
    fn read(&mut self) -> Result<Value> {
        for _ in 0..8 {
            match self.ws.read().map_err(|_| anyhow!(OFFLINE))? {
                Message::Text(data) => {
                    return serde_json::from_str(&data).map_err(|_| anyhow!(INVALID));
                }
                Message::Ping(_) | Message::Pong(_) => continue,
                // OBS's own code. Any other end is OBS closing.
                Message::Close(Some(why)) if u16::from(why.code) == 4009 => bail!(WRONG),
                _ => bail!(OFFLINE),
            }
        }
        bail!(INVALID)
    }
    fn send(&mut self, message: Value) -> Result<()> {
        self.ws
            .send(Message::text(message.to_string()))
            .map_err(|_| anyhow!(OFFLINE))
    }
    fn connect(port: u16, password: &[u8]) -> Result<Self> {
        let timeout = Duration::from_secs(3);
        let stream = open(port).map_err(|_| anyhow!(OFFLINE))?;
        stream.set_read_timeout(Some(timeout))?;
        stream.set_write_timeout(Some(timeout))?;
        let (ws, _) = tungstenite::client(format!("ws://127.0.0.1:{port}"), stream)
            .map_err(|_| anyhow!(OFFLINE))?;
        let mut connection = Self { ws, sequence: 0 };
        let hello = connection.read()?;
        ensure!(hello["op"] == 0, INVALID);
        let mut identify = json!({"rpcVersion":1,"eventSubscriptions":0});
        // Absent when OBS asks for no password.
        let auth = &hello["d"]["authentication"];
        if auth.is_object() {
            let proof = proof(password, string(auth, "salt")?, string(auth, "challenge")?);
            identify["authentication"] = json!(proof);
        }
        connection.send(json!({"op":1,"d":identify}))?;
        ensure!(connection.read()?["op"] == 2, INVALID);
        Ok(connection)
    }
}
impl Obs for Connection {
    fn call(&mut self, request: &str, data: Value) -> Result<Value> {
        self.sequence += 1;
        let id = self.sequence.to_string();
        self.send(json!({"op":6,"d":{"requestType":request,"requestId":id,"requestData":data}}))?;
        let response = self.read()?;
        let d = &response["d"];
        ensure!(
            response["op"] == 7 && d["requestId"] == id && d["requestType"] == request,
            INVALID
        );
        // OBS comments can include input settings and URLs.
        ensure!(
            d["requestStatus"]["result"] == true,
            "{DECLINED} {request} (code {}). Check the active scene collection.",
            d["requestStatus"]["code"].as_i64().unwrap_or_default()
        );
        Ok(d["responseData"].clone())
    }
}

#[derive(Clone, Copy)]
struct Sample {
    at: Instant,
    bytes: u64,
    dropped: u64,
    frames: u64,
}
/// What OBS says about its stream, kept between polls: OBS restarts its
/// counters on every reconnect and forgets a stream once it has stopped.
#[derive(Default)]
struct Watch {
    started: Option<Instant>,
    /// Length of a stream that has ended, until the next one starts.
    ended: Option<u64>,
    dropped: u64,
    last: Option<Sample>,
    /// The last 10 seconds on this connection.
    recent: VecDeque<Sample>,
}
impl Watch {
    fn report(&self, state: &str, now: Instant, kbps: Option<u64>) -> Value {
        let seconds = self.started.map(|t| (now - t).as_secs()).or(self.ended);
        json!({"state":state,"seconds":seconds.unwrap_or(0),"kbps":kbps,"dropped":self.dropped})
    }
    /// No answer from OBS. Only worth reporting if it was live.
    fn silent(&self, now: Instant) -> Value {
        if self.started.is_some() {
            self.report("lost", now, None)
        } else if self.ended.is_some() {
            self.report("stopped", now, None)
        } else {
            Value::Null
        }
    }
    fn update(&mut self, now: Instant, reply: &Value) -> Result<Value> {
        let count = |key: &str| reply[key].as_u64().context(INVALID);
        if !reply["outputActive"].as_bool().context(INVALID)? {
            if let Some(start) = self.started.take() {
                self.ended = Some((now - start).as_secs());
            }
            let state = if self.ended.is_some() {
                "stopped"
            } else {
                "idle"
            };
            return Ok(self.report(state, now, None));
        }
        let sample = Sample {
            at: now,
            bytes: count("outputBytes")?,
            dropped: count("outputSkippedFrames")?,
            frames: count("outputTotalFrames")?,
        };
        if self.started.is_none() {
            let before = Duration::from_millis(count("outputDuration")?);
            *self = Self {
                started: Some(now.checked_sub(before).unwrap_or(now)),
                ..Self::default()
            };
        }
        let before = self.last.replace(sample);
        if before.is_some_and(|b| sample.bytes < b.bytes || sample.dropped < b.dropped) {
            self.recent.clear();
            self.dropped += sample.dropped;
        } else {
            self.dropped += sample.dropped - before.map_or(0, |b| b.dropped);
        }
        if reply["outputReconnecting"] == true {
            self.recent.clear();
            return Ok(self.report("reconnecting", now, None));
        }
        self.recent.push_back(sample);
        while now - self.recent[0].at > Duration::from_secs(10) {
            self.recent.pop_front();
        }
        let kbps = self
            .recent
            .iter()
            .rev()
            .find(|s| now - s.at >= Duration::from_secs(2))
            .map(|s| (sample.bytes - s.bytes) * 8 / (now - s.at).as_millis() as u64);
        let first = self.recent[0];
        let lost = sample.dropped - first.dropped;
        let state = if kbps == Some(0) && sample.bytes > 0 {
            "stalled"
        // One percent of the frames in the window. A stray frame stays quiet.
        } else if lost > 0 && lost * 100 >= sample.frames.saturating_sub(first.frames) {
            "dropping"
        } else {
            "live"
        };
        Ok(self.report(state, now, kbps))
    }
}
impl Control {
    /// Connects with what the DJ typed, or else with OBS's own settings as
    /// they are now.
    fn dial(&mut self, settings: impl Fn() -> Result<Option<(Login, bool)>>) {
        if self.socket.is_some() || self.retry.is_some_and(|t| Instant::now() < t) {
            return;
        }
        self.retry = Some(Instant::now() + RETRY);
        // The next OBS on this port may be another one.
        self.refused.take_if(|(port, _)| open(*port).is_err());
        let login = match self
            .typed
            .clone()
            .map_or_else(settings, |l| Ok(Some((l, true))))
        {
            Ok(found) => {
                self.trouble = None;
                self.apart = match found {
                    None => "missing",
                    // Tried all the same: a portable OBS may be on the port.
                    Some((_, false)) => "disabled",
                    _ => "waiting",
                };
                found.map(|(login, _)| login)
            }
            Err(e) => {
                self.trouble = Some(e.to_string());
                self.apart = "waiting";
                None
            }
        };
        // OBS shows a message for every wrong try.
        if let Some(login) = login.filter(|l| self.refused.as_ref() != Some(l))
            && let Err(e) = self.enter(login)
            && e.to_string() != OFFLINE
        {
            self.trouble = Some(e.to_string());
        }
    }
    /// A refusal is a state of its own, not an error.
    fn enter(&mut self, login: Login) -> Result<()> {
        match Connection::connect(login.0, login.1.as_bytes()) {
            Ok(socket) => {
                self.socket = Some(socket);
                self.refused = None;
                self.trouble = None;
                self.apart = "waiting";
                self.name = None;
                self.listed = None;
                self.out.met();
            }
            Err(e) if e.to_string() == WRONG => {
                self.typed = None;
                self.refused = Some(login);
            }
            Err(e) => return Err(e),
        }
        Ok(())
    }
    fn lost(&mut self) {
        self.socket = None;
        self.retry = None;
        self.found = None;
    }
    fn waiting(&self) -> bool {
        self.refused.is_none() && self.apart == "waiting"
    }
    /// The venues with a source in OBS. Theirs is to repair, not to add.
    fn added(&self) -> Vec<&'static str> {
        let has = |v| self.sources.iter().any(|(_, s)| s.venue == Some(v));
        (0..VENUES.len())
            .filter(|v| has(*v))
            .map(|v| VENUES[v])
            .collect()
    }
    /// The one state the window shows, and what its controls need.
    fn status(&mut self) -> Value {
        // OBS that is still loading its scenes declines this.
        let collection = self.collection();
        let state = if collection.is_some() {
            "connected"
        } else if self.socket.is_some() {
            "waiting"
        } else if self.refused.is_some() {
            "password"
        } else {
            self.apart
        };
        let login = self.typed.as_ref().or(self.refused.as_ref());
        json!({"state":state,"collection":collection,"port":login.map_or(4455, |l| l.0),
            "typed":self.typed.is_some(),"trouble":self.trouble,"added":self.added()})
    }
    fn stream(&mut self) -> Value {
        let reply = self
            .socket
            .as_mut()
            .map(|obs| obs.call("GetStreamStatus", json!({})));
        let now = Instant::now();
        let report = match reply {
            Some(Ok(reply)) => self.watch.update(now, &reply),
            Some(Err(e)) if declined(&e) => return self.last.clone(),
            Some(Err(e)) => Err(e),
            None => Ok(self.watch.silent(now)),
        };
        self.last = report.unwrap_or_else(|_| {
            self.lost();
            self.watch.silent(now)
        });
        if self.last["state"] == "lost" {
            self.last["retrying"] = json!(self.waiting());
        }
        self.last.clone()
    }
    /// The stream report, and what `Judge` needs from OBS and the open pages.
    fn numbers(&mut self, stage: Option<(Vec<Page>, bool)>, base: &str) -> (Value, Numbers) {
        let server = stage.is_some();
        let (pages, refused) = stage.unwrap_or_default();
        let inside = pages.iter().filter(|p| p.obs).count();
        let stream = self.stream();
        // Pages in OBS say so themselves.
        let recording = pages.iter().all(|p| p.recording.is_none());
        let obs = self.placed(inside, recording, base);
        let numbers = Numbers {
            server,
            pages,
            refused,
            obs,
            stream: stream["state"].as_str().unwrap_or_default().into(),
            ..Numbers::default()
        };
        (stream, numbers)
    }
    /// Where Selecta's sources are in OBS, or nothing while
    /// disconnected. Addresses are compared here and never leave.
    fn placed(&mut self, pages: usize, recording: bool, base: &str) -> Option<Placed> {
        let now = Instant::now();
        // Twice if the source is gone or another collection is open.
        for _ in 0..2 {
            let obs = self.socket.as_mut()?;
            // A page that opened or closed often means a changed source.
            let stale = self
                .listed
                .is_none_or(|(at, n)| n != pages || now - at > Duration::from_secs(30));
            let result = if stale {
                list_sources(obs, base).map(|sources| {
                    self.sources = sources;
                    self.listed = Some((now, pages));
                })
            } else {
                Ok(())
            }
            .and_then(|()| place(obs, &self.sources, recording));
            match result {
                Ok(found) => {
                    self.found = Some((now, found));
                    break;
                }
                // Busy, as while it changes collection. Repeat the last answer.
                Err(e) if declined(&e) => {
                    self.listed = None;
                    if stale {
                        break;
                    }
                }
                Err(_) => self.lost(),
            }
        }
        // OBS that keeps refusing is not still showing what it showed.
        self.found.take_if(|(at, _)| now - *at > ANSWER);
        self.found.as_ref().map(|(_, found)| found.clone())
    }
    /// The open scene collection, or nothing while disconnected.
    fn collection(&mut self) -> Option<String> {
        match collection(self.socket.as_mut()?) {
            Ok(name) => {
                // Its sources open no page that would tell.
                if self.name.replace(name) != self.name {
                    self.listed = None;
                }
            }
            Err(e) if declined(&e) => {}
            Err(_) => {
                self.lost();
                return None;
            }
        }
        self.name.clone()
    }
}

fn collection(obs: &mut impl Obs) -> Result<String> {
    Ok(string(
        &obs.call("GetSceneCollectionList", json!({}))?,
        "currentSceneCollectionName",
    )?
    .into())
}

impl Desk {
    /// The stream, and whether the visuals are on screen. The window asks for
    /// this, so there is one conversation with OBS.
    fn watch_visuals(&self, state: &mut Control) -> Value {
        let stage = self.stage.lock().as_ref().map(stage::Link::pages);
        let base = self.obs_address("stage-local.json").unwrap_or_default();
        let (stream, mut numbers) = state.numbers(stage, &base);
        if let Some(shows) = self.visuals.shows() {
            numbers.shows = visuals_status::VENUES.map(|v| shows[v]["revision"].as_u64());
        }
        numbers.sending = self.sending();
        numbers.blank = state.out.blank();
        let at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        let status = self
            .visuals_status
            .lock()
            .judge(&numbers, Instant::now(), at);
        json!({"stream":stream,"visuals":status,"obs":state.status()})
    }
    /// Where one of the outputs is, on or off.
    fn obs_address(&self, file: &str) -> Result<String> {
        let data = fs::read(self.root.join(file))?;
        let (port, token): (u16, String) = serde_json::from_slice(&data)?;
        Ok(format!("http://127.0.0.1:{port}/{token}/"))
    }
    /// OBS's own settings, read again for each connection. A test launch looks
    /// in its own profile, so that it never meets the DJ's OBS.
    fn obs_settings(&self) -> Result<Option<(Login, bool)>> {
        let file = if cfg!(test) || !self.qa.is_empty() || crate::candidate::active() {
            self.root.join("obs-websocket.json")
        } else if let Some(base) = std::env::var_os("APPDATA") {
            Path::new(&base).join("obs-studio/plugin_config/obs-websocket/config.json")
        } else {
            return Ok(None);
        };
        read_settings(&file)
    }
    pub(super) fn obs_control(&self, v: &Value) -> Result<Value> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Stage),
            "Stage is unavailable."
        );
        let mut state = self.obs_control.lock();
        if v["action"] == "watch" {
            state.dial(|| self.obs_settings());
            let mut seen = self.watch_visuals(&mut state);
            seen["output"] = self.tend(&mut state);
            return Ok(seen);
        }
        match string(v, "action")? {
            "forget" => {
                if state.typed.take().is_some() {
                    self.preferences.touched("obs.reconnect");
                }
            }
            "connect" => {
                let port: u16 = serde_json::from_value(v["port"].clone())
                    .ok()
                    .filter(|p| *p >= 1024)
                    .context("Choose a port from 1024 to 65535.")?;
                let password = v["password"].as_str().unwrap_or_default();
                let login: Login = (port, Zeroizing::new(password.into()));
                state.lost();
                state.enter(login.clone()).map_err(|e| {
                    if e.to_string() == OFFLINE {
                        anyhow!("No OBS on port {port}")
                    } else {
                        e
                    }
                })?;
                if state.socket.is_some() && state.typed.as_ref() != Some(&login) {
                    self.preferences.touched("obs.reconnect");
                    state.typed = Some(login);
                }
            }
            // The outputs this scene collection uses, for the window to start.
            "startup" => {
                let obs = state.socket.as_mut().context(OFFLINE)?;
                let list = obs.call("GetInputList", json!({}))?;
                let stage = |(_, name): &(&str, &str)| own(&list, "browser_source", name).is_some();
                let sent = |name: &&str| own(&list, output::SPOUT, name).is_some();
                return Ok(
                    json!({"stage":MADE.iter().any(stage) || output::SENT.iter().any(sent),
                    "sound":own(&list, "ffmpeg_source", SOUND).is_some()}),
                );
            }
            "refreshStage" => {
                let base = self.obs_address("stage-local.json")?;
                let clear = self.visuals.output(&self.root).clear;
                state.listed = None;
                refresh_stage(state.socket.as_mut().context(OFFLINE)?, &base, clear)?;
                return Ok(Value::Null);
            }
            "refreshSound" => {
                let sound = self.obs_address("obs-local.json")? + "master.wav";
                refresh_sound(state.socket.as_mut().context(OFFLINE)?, &sound)?;
                return Ok(Value::Null);
            }
            "setup" => {
                state.listed = None;
                let sound = self.obs_address("obs-local.json")? + "master.wav";
                if v["soundOnly"] != true {
                    return self.add(&mut state, v, &sound);
                }
                return setup(state.socket.as_mut().context(OFFLINE)?, v, &sound, "");
            }
            // Who draws the picture, its rate and its background.
            "output" => return self.choose(&mut state, v),
            "plugin" => {
                crate::https::open_plugin_page()?;
                return Ok(Value::Null);
            }
            "captures" => {
                return match state.socket.as_mut() {
                    Some(obs) => Ok(json!(captures(obs)?)),
                    None => Ok(json!([])),
                };
            }
            _ => bail!("Unknown OBS action."),
        }
        Ok(state.status())
    }
}

/// Sources in OBS that can hear voice chat: the whole computer, or one app
/// when that app is Selecta. Muted ones cannot.
fn captures(obs: &mut impl Obs) -> Result<Vec<String>> {
    let list = obs.call("GetInputList", json!({}))?;
    let mut found = vec![];
    for row in list["inputs"].as_array().context(INVALID)? {
        let kind = row["inputKind"].as_str().unwrap_or_default();
        if matches!(
            kind,
            "wasapi_output_capture" | "wasapi_process_output_capture"
        ) {
            let uuid = string(row, "inputUuid")?;
            if kind == "wasapi_process_output_capture" {
                // "Title:Class:App.exe". OBS escapes any colon in a name.
                let set = obs.call("GetInputSettings", json!({"inputUuid": uuid}))?;
                let window = set["inputSettings"]["window"].as_str().unwrap_or_default();
                let app = window.rsplit(':').next().unwrap_or_default();
                let app = app.to_ascii_lowercase();
                // Selecta's own window, or the browser part that plays voices.
                if !app.starts_with("selecta") && app != "msedgewebview2.exe" {
                    continue;
                }
            }
            let mute = obs.call("GetInputMute", json!({"inputUuid": uuid}))?;
            if mute["inputMuted"] != true {
                found.push(string(row, "inputName")?.to_owned());
            }
        }
    }
    Ok(found)
}

/// Sets Selecta's own scene and sources right, whatever they had, and adds
/// what is missing. Everything else in OBS stays: other sources, and where the
/// DJ put Selecta's, with their filters.
fn setup(obs: &mut impl Obs, v: &Value, sound: &str, base: &str) -> Result<Value> {
    let venue = VENUES
        .iter()
        .position(|key| v["venue"] == *key)
        .context("Choose simple or orbit.")?;
    let (scene, picture) = MADE[venue];
    let mut wanted = vec![];
    if v["pictureOnly"] != true {
        wanted.push((
            SOUND,
            "ffmpeg_source",
            json!({
                "input":sound,"input_format":"wav","is_local_file":false,
                "ffmpeg_options":"probesize=64 analyzeduration=10000","restart_on_activate":false,
                "close_when_inactive":false,"reconnect_delay_sec":1
            }),
        ));
    }
    let clear = v["clear"] == true;
    if v["way"] == "spout" {
        wanted.push((
            output::SENT[venue],
            output::SPOUT,
            output::settings(venue, clear),
        ));
    } else if v["soundOnly"] != true {
        let width = v["width"]
            .as_u64()
            .filter(|w| (640..=3840).contains(w) && w % 32 == 0)
            .context("Choose a width from 640 to 3840 in steps of 32.")?;
        let fps = v["fps"]
            .as_u64()
            .filter(|fps| matches!(fps, 0 | 24 | 25 | 30 | 50 | 60))
            .context("Choose a supported frame rate.")?;
        wanted.push((
            picture,
            "browser_source",
            json!({
                "url":stage_url(base, venue, clear),"width":width,"height":width * 9 / 16,
                "fps_custom":fps != 0,"fps":if fps == 0 { 30 } else { fps },
                "is_local_file":false,"shutdown":false
            }),
        ));
    }
    let inputs = obs.call("GetInputList", json!({}))?;
    let scenes = obs.call("GetSceneList", json!({}))?;
    let groups = obs.call("GetGroupList", json!({}))?;
    let home = own(&scenes, "scene", scene);
    // OBS keeps one list of names for scenes and sources. The old name of the
    // sound is the scene's name now, and it is free before the scene needs it.
    let mut renamed = own(&inputs, "ffmpeg_source", SOUND);
    let mut other = None;
    // The old name is a plain word. A Media Source with the DJ's own file is
    // the DJ's.
    if let Some(row) = renamed.filter(|row| row["inputName"] != SOUND) {
        let id = string(row, "inputUuid")?;
        let now = obs.call("GetInputSettings", json!({"inputUuid":id}))?;
        let input = now["inputSettings"]["input"].as_str().unwrap_or("");
        if !input.ends_with("/master.wav") {
            other = renamed.take();
        }
    }
    let mine = |kind: &str, name: &str| own(&inputs, kind, name).filter(|r| Some(*r) != other);
    let taken = |name: &str| {
        let has = |list: &Value, key: &str| {
            let mut rows = list.as_array().into_iter().flatten();
            rows.any(|r| r[key] == name && Some(r) != renamed)
        };
        has(&inputs["inputs"], "inputName")
            || has(&scenes["scenes"], "sceneName")
            || groups["groups"]
                .as_array()
                .is_some_and(|g| g.contains(&json!(name)))
    };
    let missing = wanted
        .iter()
        .filter(|(name, kind, _)| mine(kind, name).is_none_or(|row| row["inputName"] != *name))
        .map(|(name, ..)| *name)
        .chain(
            home.is_none_or(|row| row["sceneName"] != scene)
                .then_some(scene),
        );
    for name in missing {
        ensure!(!taken(name), "OBS has something else called “{name}”.");
    }

    // The picture alone leaves the sound as it is, but not the scene's name.
    if v["pictureOnly"] == true
        && let Some(row) = renamed.filter(|row| row["inputName"] != SOUND)
    {
        obs.call(
            "SetInputName",
            json!({"inputUuid":row["inputUuid"],"newInputName":SOUND}),
        )?;
    }
    let mut ready = vec![];
    for (name, kind, settings) in wanted {
        let mut id = None;
        if let Some(row) = mine(kind, name) {
            let uuid = string(row, "inputUuid")?;
            let now = obs.call("GetInputSettings", json!({"inputUuid":uuid}))?;
            // Setting a Media Source again interrupts it.
            let right = |(key, want): (&String, &Value)| now["inputSettings"][key] == *want;
            if !settings.as_object().unwrap().iter().all(right) {
                obs.call(
                    "SetInputSettings",
                    json!({"inputUuid":uuid,"overlay":true,"inputSettings":settings}),
                )?;
            }
            if row["inputName"] != name {
                obs.call(
                    "SetInputName",
                    json!({"inputUuid":uuid,"newInputName":name}),
                )?;
            }
            id = Some(uuid.to_owned());
        } else if kind == "ffmpeg_source" {
            // The DJ's own source of the same sound. A second one would double it.
            for row in inputs["inputs"].as_array().context(INVALID)? {
                if row["inputKind"] == kind {
                    let uuid = string(row, "inputUuid")?;
                    let now = obs.call("GetInputSettings", json!({"inputUuid":uuid}))?;
                    if now["inputSettings"]["input"] == sound {
                        id = Some(uuid.to_owned());
                    }
                }
            }
        }
        ready.push((name, kind, settings, id));
    }
    let home = match home {
        Some(row) => {
            let uuid = string(row, "sceneUuid")?;
            if row["sceneName"] != scene {
                obs.call(
                    "SetSceneName",
                    json!({"sceneUuid":uuid,"newSceneName":scene}),
                )?;
            }
            uuid.to_owned()
        }
        None => {
            let made = obs.call("CreateScene", json!({"sceneName":scene}))?;
            string(&made, "sceneUuid")?.to_owned()
        }
    };
    let inside = scene_sources(obs, &home)?;
    for (name, kind, settings, id) in ready {
        let item = match id {
            Some(id) if inside.contains(&id) => continue,
            Some(id) => obs.call(
                "CreateSceneItem",
                json!({"sceneUuid":home,"sourceUuid":id,"sceneItemEnabled":true}),
            )?,
            None => obs.call(
                "CreateInput",
                json!({"sceneUuid":home,"inputName":name,"inputKind":kind,
                "inputSettings":settings,"sceneItemEnabled":true}),
            )?,
        };
        if kind != "ffmpeg_source" {
            let video = obs.call("GetVideoSettings", json!({}))?;
            obs.call("SetSceneItemTransform",json!({"sceneUuid":home,"sceneItemId":item["sceneItemId"],"sceneItemTransform":{
                "alignment":5,"positionX":0,"positionY":0,"boundsType":"OBS_BOUNDS_SCALE_INNER","boundsAlignment":0,
                "boundsWidth":video["baseWidth"],"boundsHeight":video["baseHeight"]
            }}))?;
        }
    }
    Ok(json!({"scene":scene,"doubles":captures(obs)?}))
}

#[cfg(test)]
mod tests;
