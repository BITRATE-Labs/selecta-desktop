//! Optional usage counters. Nothing in this module accepts a library, a
//! device name, a free-form event, a recording, an invitation or a room ID.
use anyhow::{Context, Result, ensure};
use crossbeam_channel::{Sender, bounded};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    },
    thread,
};
#[cfg(test)]
mod tests;
#[cfg(windows)]
pub(crate) mod windows;

#[derive(Copy, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Region {
    #[default]
    Us,
    Eu,
}
impl Region {
    fn host(self) -> &'static str {
        match self {
            Self::Us => "us.i.posthog.com",
            Self::Eu => "eu.i.posthog.com",
        }
    }
}

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
struct Config {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    region: Region,
    #[serde(default)]
    project_token: String,
}
impl Config {
    fn read(file: &Path) -> Self {
        fs::read(file)
            .ok()
            .and_then(|buf| serde_json::from_slice::<Self>(&buf).ok())
            .filter(|cfg| cfg.valid().is_ok())
            .unwrap_or_default()
    }
    fn valid(&self) -> Result<()> {
        let key = self.project_token.as_str();
        ensure!(
            !self.enabled || !key.is_empty(),
            "Add a PostHog project token before turning on sharing."
        );
        ensure!(
            key.is_empty()
                || (key.starts_with("phc_")
                    && (16..=150).contains(&key.len())
                    && key
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')),
            "Use the project token beginning with phc_. Never enter a personal API key."
        );
        Ok(())
    }
}

#[derive(Serialize, Copy, Clone)]
#[serde(rename_all = "snake_case")]
pub enum Metric {
    UsageEnabled,
    AppOpened,
    RoomCreated,
    RoomJoined,
    ClockReceived,
    TakeSaved,
    ReviewOpened,
    DiagnosticsSaved,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    enabled: bool,
    region: Region,
    // None preserves the project. An empty string clears it.
    project_token: Option<String>,
}
type Deliver = fn(&'static str, &[u8]) -> bool;

const CLOSED: u8 = 0;
const READY: u8 = 1;
const SENT: u8 = 2;
const OFFLINE: u8 = 3;
struct Stream {
    status: Arc<AtomicU8>,
    tx: Sender<Metric>,
}
impl Drop for Stream {
    fn drop(&mut self) {
        // Superseding a project or revoking consent invalidates queued work.
        self.status.store(CLOSED, Ordering::Release);
    }
}
fn message(key: &str, visit: &str, event: Metric) -> Vec<u8> {
    json!({
        "api_key":key,
        "distinct_id":visit,
        "event":event,
        "properties":{
            "$process_person_profile":false,
            "$geoip_disable":true,
            "$lib":"selecta-desktop",
            "app_version":env!("CARGO_PKG_VERSION")
        }
    })
    .to_string()
    .into_bytes()
}
impl Stream {
    fn start(config: &Config, deliver: Option<Deliver>) -> Result<Option<Self>> {
        let Some(post) = deliver.filter(|_| config.enabled) else {
            return Ok(None);
        };
        config.valid()?;
        let (tx, rx) = bounded::<Metric>(12);
        let status = Arc::new(AtomicU8::new(READY));
        let live = status.clone();
        let host = config.region.host();
        let project = config.project_token.clone();
        thread::Builder::new()
            .name("usage".into())
            .spawn(move || {
                let visit = format!("{:032x}", rand::random::<u128>());
                for metric in rx {
                    let body = message(&project, &visit, metric);
                    let prior = live.load(Ordering::Acquire);
                    if prior == CLOSED {
                        break;
                    }
                    let result = if post(host, &body) { SENT } else { OFFLINE };
                    // A request already in flight may finish after opt-out.
                    if live
                        .compare_exchange(prior, result, Ordering::AcqRel, Ordering::Acquire)
                        .is_err()
                    {
                        break;
                    }
                }
            })
            .context("Could not start usage reporting")?;
        Ok(Some(Self { status, tx }))
    }
}

#[derive(Default)]
struct Room {
    started: Option<Metric>,
    generation: Option<u64>,
}
struct State {
    config: Config,
    stream: Option<Stream>,
    room: Room,
}
impl State {
    fn capture(&self, event: Metric) {
        if let Some(worker) = &self.stream {
            // No retries, persistent backlog, identity lookup or audio thread I/O.
            let _ = worker.tx.try_send(event);
        }
    }
}

pub struct Usage {
    file: PathBuf,
    deliver: Option<Deliver>,
    state: Mutex<State>,
}
impl Usage {
    pub fn new(root: &Path, app: &Path, lab: bool) -> Self {
        #[cfg(windows)]
        let deliver = (!lab).then_some(windows::post as Deliver);
        #[cfg(not(windows))]
        let deliver = {
            let _ = lab;
            None
        };
        Self::open(root, app, deliver)
    }
    fn open(root: &Path, app: &Path, deliver: Option<Deliver>) -> Self {
        let file = root.join("usage.json");
        let config = if file.exists() {
            Config::read(&file)
        } else {
            // A portable package can specify the destination, never consent.
            Config {
                enabled: false,
                ..Config::read(&app.join("PostHog.json"))
            }
        };
        let stream = Stream::start(&config, deliver).ok().flatten();
        let state = State {
            config,
            stream,
            room: Room::default(),
        };
        state.capture(Metric::AppOpened);
        Self {
            file,
            deliver,
            state: Mutex::new(state),
        }
    }
    pub fn network_available(&self) -> bool {
        self.deliver.is_some() && !cfg!(test)
    }
    pub fn settings(&self) -> Value {
        let st = self.state.lock();
        let status = match &st.stream {
            None if !st.config.enabled => "off",
            None if self.deliver.is_none() => "isolated",
            None => "offline",
            Some(w) => match w.status.load(Ordering::Acquire) {
                SENT => "sent",
                OFFLINE => "offline",
                _ => "ready",
            },
        };
        json!({"enabled":st.config.enabled,"configured":!st.config.project_token.is_empty(),"region":st.config.region,"status":status})
    }
    pub fn configure(&self, choice: Choice) -> Result<bool> {
        let mut state = self.state.lock();
        let config = Config {
            enabled: choice.enabled,
            region: choice.region,
            project_token: choice
                .project_token
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|| state.config.project_token.clone()),
        };
        config.valid()?;
        let changed = config != state.config;
        if !changed && (!config.enabled || state.stream.is_some()) {
            return Ok(false);
        }
        if !config.enabled {
            state.stream = None;
        }
        let next = Stream::start(&config, self.deliver)?;
        let tmp = self.file.with_extension("tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(&config)?)?;
        fs::rename(tmp, &self.file)?;
        state.config = config;
        state.stream = next;
        state.capture(Metric::UsageEnabled);
        Ok(changed)
    }
    pub fn capture(&self, event: Metric) {
        if let Some(st) = self.state.try_lock() {
            st.capture(event)
        }
    }
    pub fn enter(&self, create: bool) {
        let mut st = self.state.lock();
        st.room = Room {
            started: Some(if create {
                Metric::RoomCreated
            } else {
                Metric::RoomJoined
            }),
            generation: None,
        };
    }
    // Called from a UI readback after the participant is live. The current
    // leader alone counts a completed move. A reconnect isn't a new visit.
    pub fn live(&self, generation: u64, leading: bool) {
        let Some(mut st) = self.state.try_lock() else {
            return;
        };
        if let Some(first) = st.room.started.take() {
            st.capture(first)
        }
        if st.room.generation.is_some_and(|g| generation > g) && leading {
            st.capture(Metric::ClockReceived)
        }
        st.room.generation = Some(generation);
    }
}
