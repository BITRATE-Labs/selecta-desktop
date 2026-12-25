//! Local OBS WebSocket v5. Losing this socket never tears down either HTTP output.
use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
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
    /// Whether a lost connection is being retried, and when to try next.
    retrying: bool,
    retry: Option<Instant>,
}
/// The port and password for connecting without asking, if allowed.
type Saved = Option<(u16, Zeroizing<Vec<u8>>)>;
struct Connection {
    ws: WebSocket<TcpStream>,
    sequence: u64,
}
trait Obs {
    fn call(&mut self, request: &str, data: Value) -> Result<Value>;
}

const OFFLINE: &str = "OBS disconnected. Check Tools > WebSocket Server Settings in OBS.";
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
impl Connection {
    fn read(&mut self) -> Result<Value> {
        for _ in 0..8 {
            match self.ws.read().map_err(|_| anyhow!(OFFLINE))? {
                Message::Text(data) => {
                    return serde_json::from_str(&data).map_err(|_| anyhow!(INVALID));
                }
                Message::Ping(_) | Message::Pong(_) => continue,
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
        let stream = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), timeout)
            .map_err(|_| anyhow!(OFFLINE))?;
        stream.set_read_timeout(Some(timeout))?;
        stream.set_write_timeout(Some(timeout))?;
        let (ws, _) = tungstenite::client(format!("ws://127.0.0.1:{port}"), stream)
            .map_err(|_| anyhow!(OFFLINE))?;
        let mut connection = Self { ws, sequence: 0 };
        let hello = connection.read()?;
        ensure!(hello["op"] == 0, INVALID);
        let auth = &hello["d"]["authentication"];
        ensure!(
            auth.is_object(),
            "Enable authentication in OBS WebSocket Server Settings."
        );
        let secret = Zeroizing::new(
            STANDARD.encode(
                Sha256::new()
                    .chain_update(password)
                    .chain_update(string(auth, "salt")?)
                    .finalize(),
            ),
        );
        let proof = STANDARD.encode(
            Sha256::new()
                .chain_update(secret.as_bytes())
                .chain_update(string(auth, "challenge")?)
                .finalize(),
        );
        connection.send(
            json!({"op":1,"d":{"rpcVersion":1,"authentication":proof,"eventSubscriptions":0}}),
        )?;
        ensure!(
            connection.read().is_ok_and(|r| r["op"] == 2),
            "OBS authentication failed. Check the server password."
        );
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
    fn stream(&mut self, saved: impl Fn() -> Saved) -> Value {
        // Losing OBS mid-stream must not end the warnings for the rest of the set.
        if self.socket.is_none()
            && self.watch.started.is_some()
            && self.retry.is_none_or(|t| Instant::now() >= t)
        {
            let saved = saved();
            self.retrying = saved.is_some();
            self.socket =
                saved.and_then(|(port, password)| Connection::connect(port, &password).ok());
            self.retry = Some(Instant::now() + Duration::from_secs(5));
        }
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
            self.socket = None;
            self.retry = None;
            self.retrying = saved().is_some();
            self.watch.silent(now)
        });
        if self.last["state"] == "lost" {
            self.last["retrying"] = json!(self.retrying);
        }
        self.last.clone()
    }
    /// The open scene collection, or nothing while disconnected.
    fn collection(&mut self) -> Result<Option<String>> {
        let Some(obs) = self.socket.as_mut() else {
            return Ok(None);
        };
        match collection(obs) {
            Ok(name) => self.name = Some(name),
            Err(e) if declined(&e) && self.name.is_some() => {}
            Err(e) => {
                if !declined(&e) {
                    self.socket = None;
                }
                return Err(e);
            }
        }
        Ok(self.name.clone())
    }
}

#[cfg(windows)]
mod credential {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{ERROR_NOT_FOUND, GetLastError},
        Security::Credentials::*,
    };
    fn target(root: &Path) -> Vec<u16> {
        let key = hex::encode(Sha256::digest(root.as_os_str().as_encoded_bytes()));
        format!("Selecta/OBS/{key}\0").encode_utf16().collect()
    }
    pub fn read(root: &Path) -> Result<Zeroizing<Vec<u8>>> {
        let mut raw = std::ptr::null_mut();
        // Credential Manager owns the blob until CredFree. Copy only its byte count.
        unsafe {
            ensure!(
                CredReadW(target(root).as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) != 0,
                "Enter the OBS password again."
            );
            let mut bytes = Zeroizing::new(Vec::new());
            if !(*raw).CredentialBlob.is_null() {
                bytes.extend_from_slice(std::slice::from_raw_parts(
                    (*raw).CredentialBlob,
                    (*raw).CredentialBlobSize as usize,
                ));
            }
            CredFree(raw.cast());
            ensure!(!bytes.is_empty(), "Enter the OBS password again.");
            Ok(bytes)
        }
    }
    pub fn write(root: &Path, password: &mut [u8]) -> Result<()> {
        let mut name = target(root);
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: name.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            CredentialBlob: password.as_mut_ptr(),
            CredentialBlobSize: password.len().try_into()?,
            ..Default::default()
        };
        // Both backing buffers live through this synchronous call.
        ensure!(
            unsafe { CredWriteW(&credential, 0) } != 0,
            "Windows Credential Manager could not save the OBS password."
        );
        Ok(())
    }
    pub fn forget(root: &Path) -> Result<()> {
        let name = target(root);
        ensure!(
            unsafe {
                CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) != 0
                    || GetLastError() == ERROR_NOT_FOUND
            },
            "Windows Credential Manager could not remove the OBS password."
        );
        Ok(())
    }
}
#[cfg(not(windows))]
mod credential {
    use super::*;
    pub fn read(_: &Path) -> Result<Zeroizing<Vec<u8>>> {
        bail!("Password storage requires Windows.")
    }
    pub fn write(_: &Path, _: &mut [u8]) -> Result<()> {
        bail!("Password storage requires Windows.")
    }
    pub fn forget(_: &Path) -> Result<()> {
        Ok(())
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Profile {
    port: Option<u16>,
    reconnect: bool,
    #[serde(default)]
    restore_stage: HashMap<String, bool>,
    collections: HashMap<String, HashMap<String, String>>,
}
impl Profile {
    fn load(root: &Path) -> Result<Self> {
        let path = root.join("obs-control.json");
        if !path.try_exists()? {
            return Ok(Self::default());
        }
        serde_json::from_slice(&fs::read(path)?)
            .map_err(|_| anyhow!("Cannot read the saved OBS setup."))
    }
    fn save(&self, root: &Path) -> Result<()> {
        let mut temp = tempfile::NamedTempFile::new_in(root)?;
        serde_json::to_writer(&mut temp, self)?;
        temp.as_file().sync_all()?;
        temp.persist(root.join("obs-control.json"))?;
        Ok(())
    }
}
fn collection(obs: &mut impl Obs) -> Result<String> {
    Ok(string(
        &obs.call("GetSceneCollectionList", json!({}))?,
        "currentSceneCollectionName",
    )?
    .into())
}
fn venue(v: &Value) -> Result<(&'static str, u32, u32)> {
    match v["venue"].as_str() {
        Some("orbit") => Ok(("Selecta · Orbit", 1920, 1080)),
        Some("simple") => Ok(("Selecta · ESRR", 1280, 720)),
        _ => bail!("Choose Orbit or ESRR."),
    }
}
const MASTER: &str = "Selecta";
fn browser_name(scene: &str) -> String {
    scene.replace(" · ", " Stage - ")
}
fn verify_url(root: &Path, v: &Value, key: &str, file: &str, suffix: &str) -> Result<()> {
    let (port, token): (u16, String) = serde_json::from_slice(&fs::read(root.join(file))?)?;
    ensure!(
        v[key] == format!("http://127.0.0.1:{port}/{token}/{suffix}"),
        "The output address changed. Start setup again."
    );
    Ok(())
}

// OBS keeps a Browser Source alive across app upgrades. Reconnecting the
// event stream alone leaves the old JavaScript rendering the new layout.
fn stage_url(live: &str) -> String {
    format!("{live}&build={}", env!("CARGO_PKG_VERSION"))
}
fn managed_url(actual: &str, live: &str) -> bool {
    actual == live
        || actual
            .strip_prefix(live)
            .and_then(|s| s.strip_prefix("&build="))
            .is_some_and(|v| {
                !v.is_empty()
                    && v.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
            })
}
fn idle(obs: &mut impl Obs) -> Result<()> {
    // An unavailable replay buffer errors on GetReplayBufferStatus. The
    // output list includes installed plugin outputs and omits disabled ones.
    let reply = obs.call("GetOutputList", json!({}))?;
    let outputs = reply["outputs"].as_array().context(INVALID)?;
    ensure!(
        !outputs.is_empty() && outputs.iter().all(|o| o["outputActive"] == false),
        "OBS is using an output. Run Repair once OBS is idle to update the Stage picture."
    );
    Ok(())
}
fn refresh_stage(obs: &mut impl Obs, profile: &Profile, base: &str) -> Result<()> {
    let current = collection(obs)?;
    let Some(ids) = profile.collections.get(&current) else {
        return Ok(());
    };
    if profile.restore_stage.get(&current) != Some(&true) {
        return Ok(());
    }
    let inputs = obs.call("GetInputList", json!({"inputKind":"browser_source"}))?;
    for key in ["orbit", "simple"] {
        let name = browser_name(venue(&json!({"venue":key}))?.0);
        let Some(id) = ids.get(&name) else { continue };
        if !inputs["inputs"]
            .as_array()
            .context(INVALID)?
            .iter()
            .any(|row| {
                row["inputKind"] == "browser_source"
                    && row["inputUuid"] == *id
                    && row["inputName"] == name
            })
        {
            continue;
        }
        let settings = obs.call("GetInputSettings", json!({"inputUuid":id}))?;
        let actual = &settings["inputSettings"];
        let live = format!("{base}?live={key}");
        let url = stage_url(&live);
        if actual["is_local_file"] == true
            || actual["url"] == url
            || !actual["url"]
                .as_str()
                .is_some_and(|s| managed_url(s, &live))
        {
            continue;
        }
        idle(obs)?;
        ensure!(collection(obs)? == current, "OBS collection changed.");
        obs.call(
            "SetInputSettings",
            json!({"inputUuid":id,"overlay":true,"inputSettings":{"url":url}}),
        )?;
    }
    Ok(())
}

impl Desk {
    pub(super) fn obs_control(&self, v: &Value) -> Result<Value> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Stage),
            "Stage is unavailable."
        );
        let mut state = self.obs_control.lock();
        if v["action"] == "stream" {
            return Ok(state.stream(|| {
                let profile = Profile::load(&self.root).ok().filter(|p| p.reconnect)?;
                Some((profile.port?, credential::read(&self.root).ok()?))
            }));
        }
        let root = &self.root;
        let mut profile = Profile::load(root)?;
        match string(v, "action")? {
            "disconnect" => *state = Control::default(),
            "forget" => {
                profile.port = None;
                profile.reconnect = false;
                profile.save(root)?;
                credential::forget(root)?;
            }
            "startup" if !profile.reconnect || state.socket.is_some() => {}
            "connect" | "startup" => {
                let manual = v["action"] == "connect";
                let port = if manual {
                    serde_json::from_value(v["port"].clone()).ok()
                } else {
                    profile.port
                }
                .filter(|p| *p >= 1024)
                .context("Choose a port from 1024 to 65535.")?;
                let mut password =
                    if manual && v["password"].as_str().is_some_and(|p| !p.is_empty()) {
                        Zeroizing::new(string(v, "password")?.as_bytes().to_vec())
                    } else {
                        ensure!(
                            profile.port == Some(port),
                            "Enter the OBS password for this port."
                        );
                        credential::read(root)?
                    };
                let socket = Connection::connect(port, &password)?;
                if manual {
                    if v["remember"] == true {
                        credential::write(root, &mut password)?;
                        profile.port = Some(port);
                    } else if profile.port.is_some() {
                        credential::forget(root)?;
                        profile.port = None;
                    }
                    profile.reconnect = profile.port.is_some() && v["reconnect"] == true;
                    profile.save(root)?;
                }
                state.socket = Some(socket);
                state.name = None;
            }
            "status" => {}
            "refreshStage" => {
                verify_url(root, v, "base", "stage-local.json", "")?;
                refresh_stage(
                    state.socket.as_mut().context(OFFLINE)?,
                    &profile,
                    string(v, "base")?,
                )?;
                return Ok(Value::Null);
            }
            "setup" => {
                verify_url(root, v, "audio", "obs-local.json", "master.wav")?;
                if v["audioOnly"] != true {
                    verify_url(
                        root,
                        v,
                        "stage",
                        "stage-local.json",
                        &format!("?live={}", string(v, "venue")?),
                    )?;
                }
                return setup(state.socket.as_mut().context(OFFLINE)?, root, v);
            }
            "preview" => {
                let obs = state.socket.as_mut().context(OFFLINE)?;
                let key = browser_name(venue(v)?.0);
                let ids = profile.collections.get(&collection(obs)?);
                let uuid = ids
                    .and_then(|c| c.get(&key))
                    .context("Add the venue to OBS first.")?;
                let result=obs.call("GetSourceScreenshot",json!({"sourceUuid":uuid,"imageFormat":"png","imageWidth":640,"imageHeight":360}))?;
                let image = string(&result, "imageData")?;
                ensure!(image.starts_with("data:image/png;base64,"), INVALID);
                return Ok(json!({"image":image}));
            }
            _ => bail!("Unknown OBS action."),
        }
        let current = state.collection()?;
        let restore = current
            .as_ref()
            .filter(|_| v["action"] == "startup" && profile.reconnect)
            .and_then(|name| profile.restore_stage.get(name));
        Ok(
            json!({"collection":current,"remember":profile.port.is_some(),"port":profile.port.unwrap_or(4455),"reconnect":profile.reconnect,"restoreStage":restore}),
        )
    }
}

struct SourceSpec {
    name: String,
    kind: &'static str,
    settings: Value,
    uuid: Option<String>,
    update: bool,
}
fn setup(obs: &mut impl Obs, root: &Path, v: &Value) -> Result<Value> {
    let (scene, w, h) = venue(v)?;
    let audio_only = v["audioOnly"] == true;
    let (w, h, fps) = if audio_only || v["video"].is_null() {
        (w, h, 30)
    } else {
        let video = &v["video"];
        let width: u32 = serde_json::from_value(video["width"].clone())?;
        let height: u32 = serde_json::from_value(video["height"].clone())?;
        let fps: u32 = serde_json::from_value(video["fps"].clone())?;
        ensure!(
            (640..=3840).contains(&width) && width.is_multiple_of(32) && height == width * 9 / 16,
            "Choose a 16:9 source up to 3840 × 2160."
        );
        ensure!(
            matches!(fps, 0 | 24 | 25 | 30 | 50 | 60),
            "Choose a supported source frame rate."
        );
        (width, height, fps)
    };
    let current = collection(obs)?;
    ensure!(
        v["collection"] == current,
        "The OBS collection changed. Retry setup."
    );
    let mut profile = Profile::load(root)?;
    let mut managed = profile
        .collections
        .get(&current)
        .cloned()
        .unwrap_or_default();
    let scene_list = obs.call("GetSceneList", json!({}))?;
    let scenes = scene_list["scenes"].as_array().context(INVALID)?;
    ensure!(scenes.iter().all(|s| s["sceneUuid"].is_string()), INVALID);
    let mut existing = None;
    let mut adoption = json!({});
    for row in scenes {
        let uuid = string(row, "sceneUuid")?;
        if managed.get(scene).is_some_and(|id| id == uuid) {
            ensure!(
                row["sceneName"] == scene,
                "The managed scene was renamed. Restore its name in OBS."
            );
        }
        if row["sceneName"] == scene {
            if !managed.get(scene).is_some_and(|id| id == uuid) {
                adoption[scene] = json!(uuid);
            }
            existing = Some(uuid.to_owned());
        }
    }

    let mut sources = vec![SourceSpec {
        name: MASTER.into(),
        kind: "ffmpeg_source",
        uuid: None,
        update: false,
        settings: json!({
            "input":string(v,"audio")?,"input_format":"wav","is_local_file":false,
            "ffmpeg_options":"probesize=64 analyzeduration=10000","restart_on_activate":false,
            "close_when_inactive":false,"reconnect_delay_sec":1
        }),
    }];
    if !audio_only {
        sources.push(SourceSpec {
            name: browser_name(scene),
            kind: "browser_source",
            uuid: None,
            update: false,
            settings: json!({
                "url":stage_url(string(v,"stage")?),"width":w,"height":h,"fps_custom":fps!=0,"fps":if fps==0 {30} else {fps},
                "is_local_file":false,"shutdown":false
            }),
        });
    }
    let list = obs.call("GetInputList", json!({}))?;
    let inputs = list["inputs"].as_array().context(INVALID)?;
    let mut desktop = false;
    for row in inputs {
        let uuid = string(row, "inputUuid")?;
        let name = string(row, "inputName")?;
        let kind = string(row, "inputKind")?;
        desktop |= kind == "wasapi_output_capture"
            || kind == "pulse_output_capture"
            || kind == "coreaudio_output_capture";
        if let Some(spec) = sources
            .iter_mut()
            .find(|s| s.name == name || managed.get(&s.name).is_some_and(|id| id == uuid))
        {
            ensure!(
                managed.get(&spec.name).is_none_or(|id| id == uuid)
                    && spec.name == name
                    && kind == spec.kind,
                "Source conflict for {}. Check its name and identity in OBS.",
                spec.name
            );
            let settings = obs.call("GetInputSettings", json!({"inputUuid":uuid}))?;
            let actual = &settings["inputSettings"];
            let matches = if spec.name == MASTER {
                actual["input"] == v["audio"] && actual["is_local_file"] == false
            } else {
                let live = string(v, "stage")?;
                let preset = live.replace("?live=", "?preset=");
                spec.update = actual["url"] != spec.settings["url"]
                    || actual["fps_custom"].as_bool().unwrap_or(false) != (fps != 0)
                    || (fps != 0 && actual["fps"] != fps)
                    || actual["width"] != w
                    || actual["height"] != h;
                (actual["url"]
                    .as_str()
                    .is_some_and(|url| managed_url(url, live))
                    || actual["url"] == preset)
                    && (managed.contains_key(&spec.name)
                        || (actual["width"] == w && actual["height"] == h))
                    && actual["is_local_file"] != true
            };
            ensure!(
                matches,
                "{} has different settings. Check the source in OBS before retrying.",
                spec.name
            );
            if !managed.contains_key(&spec.name) {
                adoption[&spec.name] = json!(uuid);
            }
            spec.uuid = Some(uuid.into());
        } else if kind == "ffmpeg_source" {
            let settings = obs.call("GetInputSettings", json!({"inputUuid":uuid}))?;
            ensure!(
                settings["inputSettings"]["input"] != v["audio"],
                "Another Media Source already uses this master. Remove that duplicate in OBS before setup."
            );
        }
    }
    if adoption != json!({}) && v["adopt"] != adoption {
        return Ok(json!({"adopt":adoption,"scene":scene,"collection":current}));
    }
    let video = obs.call("GetVideoSettings", json!({}))?;
    let width = video["baseWidth"]
        .as_u64()
        .filter(|n| *n > 0)
        .context(INVALID)?;
    let height = video["baseHeight"]
        .as_u64()
        .filter(|n| *n > 0)
        .context(INVALID)?;
    let scaled = !audio_only
        && (width != w as u64
            || height != h as u64
            || video["outputWidth"] != w
            || video["outputHeight"] != h);
    let items = if let Some(id) = &existing {
        let list = obs.call("GetSceneItemList", json!({"sceneUuid":id}))?;
        let items = list["sceneItems"].as_array().context(INVALID)?;
        for spec in &sources {
            if let Some(uuid) = &spec.uuid {
                ensure!(
                    items
                        .iter()
                        .filter(|item| item["sourceUuid"] == *uuid)
                        .count()
                        <= 1,
                    "The scene contains duplicate sources. Check the scene in OBS."
                );
            }
        }
        items.clone()
    } else {
        Vec::new()
    };
    ensure!(
        collection(obs)? == current,
        "The OBS collection changed. Retry setup."
    );
    // Record each assigned UUID before the next mutation so a partial setup is repairable.
    let mut record = |name: &str, id: &str| -> Result<()> {
        if managed.get(name).is_none_or(|saved| saved != id) {
            managed.insert(name.into(), id.into());
            profile.collections.insert(current.clone(), managed.clone());
            profile.save(root)?;
        }
        Ok(())
    };
    if sources.iter().any(|spec| spec.update) {
        idle(obs)?;
    }
    let scene_id = if let Some(id) = existing {
        id
    } else {
        let reply = obs.call("CreateScene", json!({"sceneName":scene}))?;
        string(&reply, "sceneUuid")?.to_owned()
    };
    record(scene, &scene_id)?;
    for spec in sources {
        let item = if let Some(uuid) = spec.uuid {
            if spec.update {
                obs.call(
                    "SetInputSettings",
                    json!({"inputUuid":uuid,"overlay":true,"inputSettings":spec.settings}),
                )?;
            }
            record(&spec.name, &uuid)?;
            if let Some(item) = items.iter().find(|item| item["sourceUuid"] == uuid) {
                item.clone()
            } else {
                obs.call(
                    "CreateSceneItem",
                    json!({"sceneUuid":scene_id,"sourceUuid":uuid,"sceneItemEnabled":true}),
                )?
            }
        } else {
            let new = obs.call(
                "CreateInput",
                json!({"sceneUuid":scene_id,"inputName":spec.name,"inputKind":spec.kind,
                "inputSettings":spec.settings,"sceneItemEnabled":true}),
            )?;
            record(&spec.name, string(&new, "inputUuid")?)?;
            new
        };
        if spec.kind == "browser_source" {
            let id = item["sceneItemId"].as_i64().context(INVALID)?;
            obs.call("SetSceneItemTransform",json!({"sceneUuid":scene_id,"sceneItemId":id,"sceneItemTransform":{
                "alignment":5,"positionX":0,"positionY":0,"rotation":0,"scaleX":1,"scaleY":1,
                "boundsType":"OBS_BOUNDS_SCALE_INNER","boundsAlignment":0,"boundsWidth":width,"boundsHeight":height,
                "cropLeft":0,"cropRight":0,"cropTop":0,"cropBottom":0
            }}))?;
        }
    }
    // An audio-only repair leaves the collection's existing venue outputs intact.
    let restore_stage = !audio_only || profile.restore_stage.get(&current) == Some(&true);
    if profile.restore_stage.get(&current) != Some(&restore_stage) {
        profile.restore_stage.insert(current.clone(), restore_stage);
        profile.save(root)?;
    }
    let output_fps = video["fpsNumerator"]
        .as_f64()
        .zip(video["fpsDenominator"].as_f64())
        .filter(|(_, d)| *d > 0.0)
        .map(|(n, d)| n / d);
    Ok(
        json!({"scene":scene,"collection":current,"scaled":scaled,"desktop":desktop,"outputFps":output_fps}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Mock {
        active: Option<String>,
        inputs: Vec<Value>,
        scenes: Vec<Value>,
        items: Vec<Value>,
        settings: HashMap<String, Value>,
        writes: Vec<String>,
    }
    impl Obs for Mock {
        fn call(&mut self, request: &str, d: Value) -> Result<Value> {
            Ok(match request {
                "GetOutputList" => {
                    json!({"outputs":[{"outputActive":false},{"outputKind":self.active,"outputActive":self.active.is_some()}]})
                }
                "GetSceneCollectionList" => json!({"currentSceneCollectionName":"Rehearsal"}),
                "GetVideoSettings" => {
                    json!({"baseWidth":1280,"baseHeight":720,"outputWidth":1280,"outputHeight":720})
                }
                "GetSceneList" => json!({"scenes":self.scenes}),
                "GetInputList" => json!({"inputs":self.inputs}),
                "GetSceneItemList" => json!({"sceneItems":self.items}),
                "GetInputSettings" => {
                    json!({"inputSettings":self.settings[d["inputUuid"].as_str().unwrap()]})
                }
                "SetInputSettings" => {
                    self.writes.push(request.into());
                    assert_eq!(d["overlay"], true);
                    let saved = self
                        .settings
                        .get_mut(d["inputUuid"].as_str().unwrap())
                        .unwrap();
                    saved
                        .as_object_mut()
                        .unwrap()
                        .extend(d["inputSettings"].as_object().unwrap().clone());
                    json!({})
                }
                "CreateSceneItem" => {
                    self.writes.push(request.into());
                    self.items
                        .push(json!({"sourceUuid":d["sourceUuid"],"sceneItemId":42}));
                    json!({"sceneItemId":42})
                }
                "CreateScene" => {
                    self.writes.push(request.into());
                    self.scenes
                        .push(json!({"sceneName":d["sceneName"],"sceneUuid":"scene-id"}));
                    json!({"sceneUuid":"scene-id"})
                }
                "CreateInput" => {
                    self.writes.push(request.into());
                    let id = format!("source-{}", self.inputs.len());
                    self.inputs.push(json!({"inputName":d["inputName"],"inputKind":d["inputKind"],"inputUuid":id}));
                    self.settings.insert(id.clone(), d["inputSettings"].clone());
                    self.items
                        .push(json!({"sourceUuid":id,"sceneItemId":self.inputs.len()}));
                    json!({"inputUuid":id,"sceneItemId":self.inputs.len()})
                }
                "SetSceneItemTransform" => {
                    self.writes.push(request.into());
                    assert_eq!(
                        d["sceneItemTransform"]["boundsType"],
                        "OBS_BOUNDS_SCALE_INNER"
                    );
                    assert_eq!(d["sceneItemTransform"]["boundsWidth"], 1280);
                    json!({})
                }
                _ => panic!("Unexpected OBS command {request}"),
            })
        }
    }
    fn request() -> Value {
        json!({"venue":"orbit","collection":"Rehearsal","stage":"http://127.0.0.1:5555/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/?live=orbit","audio":"http://127.0.0.1:5556/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/master.wav"})
    }
    #[test]
    fn stale_stage_refreshes_once_when_idle_and_only_for_the_managed_live_url() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut obs = Mock::default();
        let v = request();
        setup(&mut obs, root.path(), &v)?;
        let profile = Profile::load(root.path())?;
        let base = string(&v, "stage")?.strip_suffix("?live=orbit").unwrap();
        let id = &profile.collections["Rehearsal"]["Selecta Stage - Orbit"];
        let master = obs.settings["source-0"].clone();
        obs.settings.get_mut(id).unwrap()["url"] = v["stage"].clone();
        obs.writes.clear();
        for kind in [
            "ffmpeg_muxer",
            "rtmp_output",
            "virtualcam_output",
            "spout_output",
        ] {
            obs.active = Some(kind.into());
            assert!(setup(&mut obs, root.path(), &v).is_err());
            assert!(refresh_stage(&mut obs, &profile, base).is_err());
            assert!(obs.writes.is_empty());
        }
        obs.active = None;
        refresh_stage(&mut obs, &profile, base)?;
        refresh_stage(&mut obs, &profile, base)?;
        assert_eq!(obs.writes, ["SetInputSettings"]);
        assert_eq!(obs.settings["source-0"], master);
        assert_eq!(obs.settings[id]["url"], stage_url(string(&v, "stage")?));
        obs.writes.clear();
        for url in [
            format!("{base}?preset=orbit"),
            format!("{base}?live=orbit&titles=off"),
            "http://127.0.0.1:5555/other/?live=orbit".into(),
        ] {
            obs.settings.get_mut(id).unwrap()["url"] = json!(url);
            refresh_stage(&mut obs, &profile, base)?;
            assert!(obs.writes.is_empty());
        }
        Ok(())
    }
    fn stream(bytes: u64, dropped: u64, total: u64) -> Value {
        json!({"outputActive":true,"outputReconnecting":false,"outputDuration":60_000,
            "outputBytes":bytes,"outputSkippedFrames":dropped,"outputTotalFrames":total})
    }
    #[test]
    fn stream_reports_time_bitrate_and_a_drop_warning_that_clears() -> Result<()> {
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let mut w = Watch::default();
        assert_eq!(
            w.update(start, &json!({"outputActive":false}))?["state"],
            "idle"
        );
        // Found already running: OBS supplies the time and drops so far.
        assert_eq!(
            w.update(start, &stream(1_000_000, 5, 1800))?,
            json!({"state":"live","seconds":60,"kbps":null,"dropped":5})
        );
        // 437,500 bytes a second is 3,500 kbit/s. One lost frame in 60 is over 1%.
        w.update(at(1), &stream(1_437_500, 5, 1830))?;
        assert_eq!(
            w.update(at(2), &stream(1_875_000, 6, 1860))?,
            json!({"state":"dropping","seconds":62,"kbps":3500,"dropped":6})
        );
        for s in 3..=13 {
            w.update(at(s), &stream(1_000_000 + 437_500 * s, 6, 1800 + 30 * s))?;
        }
        let clear = w.update(at(14), &stream(7_125_000, 6, 2220))?;
        assert_eq!(clear["state"], "live");
        assert_eq!(clear["dropped"], 6);
        // Below 1% stays quiet, but is still counted.
        let few = w.update(at(15), &stream(7_562_500, 8, 2250))?;
        assert_eq!(
            (&few["state"], &few["dropped"]),
            (&json!("live"), &json!(8))
        );
        // No bytes for two seconds while OBS still says it is live.
        w.update(at(16), &stream(7_562_500, 8, 2280))?;
        assert_eq!(
            w.update(at(17), &stream(7_562_500, 8, 2310))?["state"],
            "stalled"
        );
        Ok(())
    }
    #[test]
    fn reconnect_keeps_the_totals_and_a_stop_stays_reported_until_live_again() -> Result<()> {
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let mut w = Watch::default();
        w.update(start, &stream(9_000_000, 5, 1800))?;
        let mut retry = stream(9_000_000, 5, 1800);
        retry["outputReconnecting"] = json!(true);
        assert_eq!(w.update(at(4), &retry)?["state"], "reconnecting");
        // OBS starts its counters again on the new connection.
        assert_eq!(
            w.update(at(8), &stream(100_000, 2, 30))?,
            json!({"state":"live","seconds":68,"kbps":null,"dropped":7})
        );
        let off = json!({"outputActive":false});
        assert_eq!(
            w.update(at(10), &off)?,
            json!({"state":"stopped","seconds":70,"kbps":null,"dropped":7})
        );
        assert_eq!(w.update(at(60), &off)?["seconds"], 70);
        let again = w.update(at(61), &stream(0, 0, 0))?;
        assert_eq!(
            (&again["state"], &again["dropped"]),
            (&json!("live"), &json!(0))
        );
        // A stream delay sends nothing at first. That is not a fault.
        w.update(at(63), &stream(0, 0, 60))?;
        assert_eq!(w.update(at(65), &stream(0, 0, 120))?["state"], "live");
        assert!(w.update(at(66), &json!({})).is_err());
        Ok(())
    }
    /// A local OBS that answers one request per reply, then closes.
    fn fake_obs(replies: Vec<Value>) -> (u16, std::thread::JoinHandle<()>) {
        let server = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = server.local_addr().unwrap().port();
        let peer = std::thread::spawn(move || {
            let mut socket = tungstenite::accept(server.accept().unwrap().0).unwrap();
            let mut say = |v: Value| socket.send(Message::text(v.to_string())).unwrap();
            say(json!({"op":0,"d":{"authentication":{"salt":"s","challenge":"c"}}}));
            say(json!({"op":2,"d":{}}));
            socket.read().unwrap();
            for reply in replies {
                let text = socket.read().unwrap().into_text().unwrap();
                let d = serde_json::from_str::<Value>(&text).unwrap()["d"].clone();
                // The service settings contain the stream key. Never ask for them.
                let asked = if reply["currentSceneCollectionName"].is_string() {
                    "GetSceneCollectionList"
                } else {
                    "GetStreamStatus"
                };
                assert!(reply.is_null() || d["requestType"] == asked);
                let ok = !reply.is_null();
                socket.send(Message::text(json!({"op":7,"d":{"requestId":d["requestId"],"requestType":d["requestType"],
                    "requestStatus":{"result":ok,"code":if ok {100} else {207}},"responseData":reply}}).to_string())).unwrap();
            }
        });
        (port, peer)
    }
    #[test]
    fn a_busy_obs_repeats_its_last_answer_and_keeps_its_connection() -> Result<()> {
        let named = json!({"currentSceneCollectionName":"Rehearsal"});
        let (port, peer) = fake_obs(vec![
            stream(1000, 0, 30),
            Value::Null,
            named,
            Value::Null,
            stream(2000, 0, 60),
        ]);
        let mut control = Control {
            socket: Some(Connection::connect(port, b"demo")?),
            ..Default::default()
        };
        let live = control.stream(|| None);
        assert_eq!(live["state"], "live");
        assert_eq!(control.stream(|| None), live);
        // The OBS page asks for the collection on the same connection.
        assert_eq!(control.collection()?.as_deref(), Some("Rehearsal"));
        assert_eq!(control.collection()?.as_deref(), Some("Rehearsal"));
        assert_eq!(control.stream(|| None)["state"], "live");
        peer.join().unwrap();
        assert!(control.collection().is_err());
        assert!(control.socket.is_none());
        Ok(())
    }
    #[test]
    fn a_lost_connection_is_retried_while_live_if_the_password_is_saved() -> Result<()> {
        let (port, peer) = fake_obs(vec![stream(1000, 0, 30)]);
        let mut control = Control {
            socket: Some(Connection::connect(port, b"demo")?),
            ..Default::default()
        };
        control.stream(|| None);
        peer.join().unwrap();
        let (port, peer) = fake_obs(vec![stream(2000, 0, 60), json!({"outputActive":false})]);
        let saved = || Some((port, Zeroizing::new(b"demo".to_vec())));
        let lost = control.stream(saved);
        assert_eq!(
            (&lost["state"], &lost["retrying"]),
            (&json!("lost"), &json!(true))
        );
        assert_eq!(control.stream(saved)["state"], "live");
        assert_eq!(control.stream(saved)["state"], "stopped");
        peer.join().unwrap();
        assert_eq!(control.stream(saved)["state"], "stopped");
        // A stream that ended needs no retry, and tries are five seconds apart.
        control.stream(|| panic!("not live"));
        control.watch.started = Some(Instant::now());
        assert_eq!(control.stream(|| None)["retrying"], false);
        assert_eq!(control.stream(|| panic!("too soon"))["state"], "lost");
        control.retry = Some(Instant::now());
        let asked = std::cell::Cell::new(false);
        control.stream(|| {
            asked.set(true);
            None
        });
        assert!(asked.get());
        Ok(())
    }
    #[test]
    fn losing_obs_while_live_is_reported() -> Result<()> {
        assert_eq!(Control::default().stream(|| None), Value::Null);
        let (port, peer) = fake_obs(vec![stream(1000, 0, 30)]);
        let mut control = Control {
            socket: Some(Connection::connect(port, b"demo")?),
            ..Default::default()
        };
        assert_eq!(control.stream(|| None)["state"], "live");
        peer.join().unwrap();
        assert_eq!(control.stream(|| None)["state"], "lost");
        assert!(control.socket.is_none());
        assert_eq!(control.stream(|| None)["state"], "lost");
        // Back again after the stream ended.
        let (port, peer) = fake_obs(vec![json!({"outputActive":false})]);
        control.socket = Some(Connection::connect(port, b"demo")?);
        assert_eq!(control.stream(|| None)["state"], "stopped");
        peer.join().unwrap();
        assert_eq!(control.stream(|| None)["state"], "stopped");
        Ok(())
    }
    #[test]
    fn authenticates_without_plaintext_and_discards_server_error_comments() -> Result<()> {
        let server = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = server.local_addr()?.port();
        let peer = std::thread::spawn(move || {
            let stream = server.accept().unwrap().0;
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut socket = tungstenite::accept(stream).unwrap();
            socket
                .send(Message::text(
                    json!({"op":0,"d":{"authentication":{"salt":"salt","challenge":"challenge"}}})
                        .to_string(),
                ))
                .unwrap();
            let text = socket.read().unwrap().into_text().unwrap();
            assert!(!text.contains("demo-password"));
            let identify: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(
                identify["d"]["authentication"],
                "LlA/OSfmr7ABNcGjiQyfWI3i35igAuHzBiTXCrgP05k="
            );
            assert_eq!(identify["d"]["eventSubscriptions"], 0);
            socket
                .send(Message::text(r#"{"op":2,"d":{"negotiatedRpcVersion":1}}"#))
                .unwrap();
            let request: Value =
                serde_json::from_str(&socket.read().unwrap().into_text().unwrap()).unwrap();
            socket.send(Message::text(json!({"op":7,"d":{"requestId":request["d"]["requestId"],"requestType":"GetSceneCollectionList","requestStatus":{"result":false,"code":600,"comment":"demo-password http://127.0.0.1/private"}}}).to_string())).unwrap();
        });
        let mut client = Connection::connect(port, b"demo-password")?;
        let error = collection(&mut client).unwrap_err().to_string();
        peer.join().unwrap();
        assert!(error.contains("600"));
        assert!(!error.contains("demo-password") && !error.contains("http"));
        Ok(())
    }
    #[test]
    fn stale_collection_does_not_modify_newly_selected_collection() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut obs = Mock::default();
        let mut v = request();
        v["collection"] = json!("Another collection");
        assert!(setup(&mut obs, root.path(), &v).is_err());
        assert!(obs.writes.is_empty());
        Ok(())
    }
    #[test]
    fn audio_only_repairs_missing_item_and_shares_master_with_venue() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut obs = Mock::default();
        let mut v = request();
        v["audioOnly"] = json!(true);
        setup(&mut obs, root.path(), &v)?;
        assert_eq!(
            Profile::load(root.path())?.restore_stage.get("Rehearsal"),
            Some(&false)
        );
        assert_eq!(obs.inputs.len(), 1);
        assert_eq!(obs.inputs[0]["inputKind"], "ffmpeg_source");
        obs.items.clear();
        obs.writes.clear();
        setup(&mut obs, root.path(), &v)?;
        assert_eq!(obs.writes, ["CreateSceneItem"]);
        setup(&mut obs, root.path(), &request())?;
        setup(&mut obs, root.path(), &v)?;
        assert_eq!(
            Profile::load(root.path())?.restore_stage.get("Rehearsal"),
            Some(&true)
        );
        assert_eq!(obs.inputs.len(), 2);
        Ok(())
    }
    #[test]
    fn managed_video_changes_rate_and_size_without_replacing_inputs() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut obs = Mock::default();
        let mut v = request();
        setup(&mut obs, root.path(), &v)?;
        obs.writes.clear();
        v["video"] = json!({"width":1280,"height":720,"fps":60});
        assert_eq!(setup(&mut obs, root.path(), &v)?["scaled"], false);
        assert_eq!(obs.inputs.len(), 2);
        assert!(
            obs.settings
                .values()
                .any(|s| s["fps"] == 60 && s["width"] == 1280 && s["height"] == 720)
        );
        obs.writes.clear();
        v["video"]["fps"] = json!(0);
        setup(&mut obs, root.path(), &v)?;
        assert!(obs.settings.values().any(|s| s["fps_custom"] == false));
        obs.writes.clear();
        v["video"]["fps"] = json!(240);
        assert!(setup(&mut obs, root.path(), &v).is_err());
        assert!(obs.writes.is_empty());
        Ok(())
    }
    #[test]
    fn repeated_setup_reuses_sources_and_refuses_replaced_input() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut obs = Mock::default();
        let report = setup(&mut obs, root.path(), &request())?;
        assert_eq!(report["scaled"], true);
        assert_eq!(obs.inputs.len(), 2);
        assert!(
            obs.settings
                .values()
                .any(|s| s["fps"] == 30 && s["width"] == 1920 && s["fps_custom"] == true)
        );
        assert!(
            obs.settings
                .values()
                .any(|s| s["is_local_file"] == false && s["input"] == request()["audio"])
        );
        let saved = fs::read_to_string(root.path().join("obs-control.json"))?;
        assert!(!saved.contains("http"));
        obs.writes.clear();
        setup(&mut obs, root.path(), &request())?;
        assert!(obs.writes.iter().all(|s| s == "SetSceneItemTransform"));
        obs.inputs[0]["inputUuid"] = json!("replacement");
        obs.writes.clear();
        assert!(setup(&mut obs, root.path(), &request()).is_err());
        assert!(obs.writes.is_empty());
        Ok(())
    }
    #[test]
    fn existing_scene_needs_explicit_adoption() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut obs = Mock::default();
        obs.scenes
            .push(json!({"sceneName":"Selecta · Orbit","sceneUuid":"existing"}));
        let result = setup(&mut obs, root.path(), &request())?;
        assert_eq!(result["adopt"]["Selecta · Orbit"], "existing");
        assert!(obs.writes.is_empty());
        Ok(())
    }
    #[test]
    fn preset_requires_explicit_adoption_and_same_profile_before_migration() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut obs = Mock::default();
        let mut v = request();
        obs.inputs.push(json!({"inputName":"Selecta Stage - Orbit","inputUuid":"old","inputKind":"browser_source"}));
        obs.inputs
            .push(json!({"inputName":"Selecta","inputUuid":"master","inputKind":"ffmpeg_source"}));
        obs.settings.insert(
            "master".into(),
            json!({"input":v["audio"],"is_local_file":false}),
        );
        obs.settings.insert("old".into(),json!({"url":"http://127.0.0.1:5555/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/?preset=orbit","width":1920,"height":1080}));
        let result = setup(&mut obs, root.path(), &v)?;
        assert_eq!(result["adopt"]["Selecta Stage - Orbit"], "old");
        assert_eq!(result["adopt"]["Selecta"], "master");
        assert!(obs.writes.is_empty());
        v["adopt"] = result["adopt"].clone();
        let original = obs.settings["old"]["url"].clone();
        obs.settings.get_mut("old").unwrap()["url"] =
            json!("http://127.0.0.1:5555/other/?preset=orbit");
        assert!(setup(&mut obs, root.path(), &v).is_err());
        assert!(obs.writes.is_empty());
        obs.settings.get_mut("old").unwrap()["url"] = original;
        setup(&mut obs, root.path(), &v)?;
        assert_eq!(obs.settings["old"]["url"], stage_url(string(&v, "stage")?));
        assert_eq!(obs.inputs.len(), 2);
        Ok(())
    }
}
