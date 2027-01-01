//! Optional local control for AI agents: loopback HTTP, token in the path,
//! Host checked. Same shape as the stage page. Every action goes through
//! the command a UI control sends, so all desk guards apply. Levels: Off,
//! Watch (read), Play (load and move controls), Full (anything the owner
//! can do, except account secrets and raising its own access). The level is
//! a profile setting: Off on a fresh profile, then whatever was chosen last.
//! App commands use a bounded request with an explicit claim and reply.
use super::*;
mod actions;
mod controls;
mod http;
mod permissions;
mod routes;
mod watch;
use controls::{controls, flash_target, readback, row};
use http::{Link, Shared};
use permissions::{named, never, not_for_agents, only_reads};
#[cfg(test)]
use {controls::OPS, http::Bucket, permissions::deletes};
mod room;
pub(super) mod session;
mod settings;
use std::{
    path::Path,
    sync::atomic::AtomicBool,
    thread,
    time::{Duration, Instant},
};

const CLIENTS: usize = 8;
const POLL: Duration = Duration::from_millis(25);
const ACTIONS: usize = 64;
const PER_SECOND: f64 = 50.;
const BODY: usize = 64 * 1024;
/// How long a flash notice stays in the UI snapshot.
const FLASH: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Level {
    #[default]
    Off,
    Watch,
    Play,
    /// Anything the owner can do in the app: rooms, trust, every setting,
    /// library edits. Never account secrets, never a higher level. "host"
    /// is the name an earlier build saved.
    #[serde(alias = "host")]
    Full,
}
impl Level {
    fn name(self) -> &'static str {
        match self {
            Self::Off => "Off",
            Self::Watch => "Watch",
            Self::Play => "Play",
            Self::Full => "Full",
        }
    }
}
/// Where the chosen level is kept, in the profile folder.
const SAVED: &str = "agent-access.json";
/// Left by a second launch with `--agent-access` for the running window.
const HANDOFF: &str = "incoming-agent";
fn saved_level(root: &Path) -> Level {
    fs::read(root.join(SAVED))
        .ok()
        .and_then(|d| serde_json::from_slice(&d).ok())
        .unwrap_or_default()
}
fn save_level(root: &Path, level: Level) -> Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(&mut temp, &level)?;
    temp.persist(root.join(SAVED))?;
    Ok(())
}
fn tint_ok(t: &str) -> bool {
    t.len() == 7 && t.starts_with('#') && t[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

/// Access set from the command line: `--agent-access off|watch|play|full`
/// ("host" also means Full), on its own. Remembered like a choice in the
/// app. `None` when the flag is absent.
fn launch_access(args: &[String]) -> Result<Option<Level>> {
    if !args.iter().any(|a| a == "--agent-access") {
        return Ok(None);
    }
    let usage = "Use --agent-access off|watch|play|full on its own";
    let [flag, level] = args else {
        bail!("{usage}")
    };
    ensure!(flag == "--agent-access", "{usage}");
    serde_json::from_value(json!(level))
        .map(Some)
        .map_err(|_| anyhow!("{usage}"))
}

/// `--agent-access` while Selecta already runs: leave the level for the
/// running window, which applies it within a second. True when handed over.
pub(crate) fn handoff(root: &Path, args: &[String], running: bool) -> Result<bool> {
    let Some(level) = launch_access(args)? else {
        return Ok(false);
    };
    if !running {
        return Ok(false);
    }
    let file = root.join(HANDOFF);
    let mut temp = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(&mut temp, &level)?;
    temp.persist(&file)?;
    for _ in 0..50 {
        thread::sleep(Duration::from_millis(100));
        if !file.try_exists()? {
            return Ok(true);
        }
    }
    let _ = fs::remove_file(&file);
    bail!("Selecta did not take the agent access. Choose it in Agent control")
}

struct Flash {
    seq: u64,
    target: String,
    tint: Option<String>,
    at: Instant,
}

#[derive(Clone, Serialize)]
struct Event {
    seq: u64,
    /// Milliseconds since 1970.
    ms: u64,
    /// "agent", or the human input: mouse, keyboard, touch, pen, midi,
    /// unknown; "human" for a setting or room change from the window.
    who: &'static str,
    /// An engine control.
    #[serde(skip_serializing_if = "Option::is_none")]
    op: Option<Op>,
    /// 1-based; absent for mixer-wide controls.
    #[serde(skip_serializing_if = "Option::is_none")]
    deck: Option<usize>,
    /// A room or settings command (`deck_setting`, `manage`, ...), or
    /// `view` for a window setting.
    #[serde(skip_serializing_if = "Option::is_none")]
    cmd: Option<String>,
    /// For a command: its action, setting or key.
    #[serde(skip_serializing_if = "Option::is_none")]
    what: Option<String>,
    #[serde(skip_serializing_if = "Value::is_null")]
    value: Value,
}
/// Whether a command is one `/events` reports.
pub(super) fn noted(v: &Value) -> bool {
    v["cmd"].as_str().is_some_and(|c| NOTED.contains(&c))
}
/// Commands that change settings or rooms, reported in `/events`. Not
/// sliders (speakers, local audio, desktop cue level): each step would be
/// an event and a re-read, and the screen reads those every frame anyway.
const NOTED: [&str; 22] = [
    "deck_setting",
    "start",
    "stop",
    "arm_recording",
    "disarm_recording",
    "stem_cache",
    "usage_set",
    "feature_set",
    "updates",
    "midi_options",
    "audio",
    "desktop_cue",
    "previews",
    "privacy",
    "sharing",
    "manage",
    "lead",
    "room",
    "offline",
    "join",
    "host",
    "agent",
];
#[derive(Default)]
struct Log {
    seq: u64,
    ring: VecDeque<Event>,
}
const RING: usize = 1024;

thread_local! {
    /// Set while this thread runs an agent action, so the desk hook can
    /// tell an agent's change from a human one.
    static ACTING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[derive(Default)]
struct Inner {
    pending: Option<AppRequest>,
    level: Level,
    link: Option<Link>,
    last: Option<Instant>,
}
#[derive(Default)]
pub(super) struct Agent {
    inner: Mutex<Inner>,
    flashes: Mutex<VecDeque<Flash>>,
    seq: AtomicU64,
    on: AtomicBool,
    log: Mutex<Log>,
    wake: parking_lot::Condvar,
    /// When the window last asked for work: app actions fail at once
    /// without a window instead of waiting.
    window: Mutex<Option<Instant>>,
    /// Counts setting and room changes, so the window can re-read what it
    /// shows.
    revision: AtomicU64,
    /// Closes the window, set when it opens.
    close: std::sync::OnceLock<Box<dyn Fn() + Send + Sync>>,
    /// A checked `/quit` is closing the window: don't ask again.
    leaving: AtomicBool,
}
struct AppRequest {
    id: u64,
    command: Option<Value>,
    reply: std::sync::mpsc::Sender<Value>,
}
impl Agent {
    pub(super) fn action_pending(&self) -> bool {
        self.leaving.load(Ordering::Acquire) || self.inner.lock().pending.is_some()
    }

    pub(super) fn check_action(&self, v: &Value) -> Result<()> {
        if let Some(id) = v.get("agentRequest") {
            let inner = self.inner.lock();
            ensure!(
                inner.level >= Level::Play
                    && inner
                        .pending
                        .as_ref()
                        .is_some_and(|r| r.command.is_none() && Some(r.id) == id.as_u64()),
                "Agent action expired"
            );
        }
        Ok(())
    }
    pub(super) fn pending_id(&self) -> Option<u64> {
        *self.window.lock() = Some(Instant::now());
        let inner = self.inner.lock();
        let request = inner.pending.as_ref()?;
        request.command.as_ref().map(|_| request.id)
    }
    // Only the app can claim work. No generic Tauri command dispatch over HTTP.
    pub(super) fn bridge(&self, v: &Value) -> Result<Value> {
        let mut inner = self.inner.lock();
        let request = inner.pending.as_mut().context("No active app request")?;
        if v["claim"].as_u64() == Some(request.id) {
            return request.command.take().context("Already claimed");
        }
        ensure!(
            v["finish"].as_u64() == Some(request.id) && request.command.is_none(),
            "Stale app reply"
        );
        let request = inner.pending.take().unwrap();
        let _ = request.reply.send(v.clone());
        Ok(Value::Null)
    }
    fn app_action(
        &self,
        shared: &Shared,
        need: Level,
        route: &str,
        input: Value,
    ) -> Result<(Value, String)> {
        // A modal Windows dialog stops the window answering: say so.
        let stuck = |text: &'static str| {
            #[cfg(windows)]
            if !crate::dialogs::open().is_empty() {
                return "A Windows dialog is open. Read GET /dialog and answer it first";
            }
            text
        };
        ensure!(
            self.window_answers(),
            stuck("The Selecta window is not answering. Open it and retry")
        );
        let (reply, receive) = std::sync::mpsc::channel();
        let id = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
        {
            let mut inner = self.inner.lock();
            ensure!(
                inner.level >= need && !shared.stop.load(Ordering::Acquire),
                "Agent access changed"
            );
            ensure!(
                inner.pending.is_none(),
                "App busy. Retry after the current action."
            );
            inner.pending = Some(AppRequest {
                id,
                command: Some(json!({"route":route,"input":input})),
                reply,
            });
        }
        let result = receive.recv_timeout(Duration::from_secs(5));
        let mut inner = self.inner.lock();
        if inner.pending.as_ref().is_some_and(|r| r.id == id) {
            inner.pending = None;
        }
        let response = result
            .map_err(|_| anyhow!(stuck("App did not confirm. Check state before retrying")))?;
        if let Some(error) = response["error"].as_str() {
            bail!("{error}");
        }
        Ok((response["result"].clone(), String::new()))
    }

    pub(super) fn window_answers(&self) -> bool {
        self.window
            .lock()
            .is_some_and(|t| t.elapsed() < Duration::from_secs(3))
    }

    pub(super) fn enabled(&self) -> bool {
        self.on.load(Ordering::Relaxed)
    }

    fn level(&self) -> Level {
        self.inner.lock().level
    }
    /// Every accepted control change while agent control is on, human or
    /// agent. Called by the desk with its mode lock held: no other locks.
    pub(super) fn note(&self, m: &Change) {
        if !self.on.load(Ordering::Relaxed) {
            return;
        }
        let who = if ACTING.get() {
            "agent"
        } else {
            m.input.label()
        };
        let ms = now_ms();
        self.push(Event {
            seq: 0,
            ms,
            who,
            op: Some(m.op),
            deck: row(m.op).deck.then_some(m.side + 1),
            cmd: None,
            what: None,
            value: json!(m.value),
        });
    }
    fn push(&self, mut event: Event) {
        let mut log = self.log.lock();
        log.seq += 1;
        event.seq = log.seq;
        log.ring.push_back(event);
        if log.ring.len() > RING {
            log.ring.pop_front();
        }
        drop(log);
        self.wake.notify_all();
    }
    /// A setting or room command that succeeded, from the window or an
    /// agent. Only plain fields are kept: never an invite or a token.
    pub(super) fn note_command(&self, v: &Value) {
        let cmd = v["cmd"].as_str().unwrap_or_default();
        if !NOTED.contains(&cmd)
            || (cmd == "updates" && matches!(v["action"].as_str(), None | Some("status")))
            || (cmd == "sharing" && !matches!(v["action"].as_str(), Some("save" | "room_share")))
            || (cmd == "room" && (v["startupCheck"] == true || v["decksBack"] == true))
            || (cmd == "agent" && v.get("level").is_none() && v["stop"] != true)
        {
            return;
        }
        self.revision.fetch_add(1, Ordering::Relaxed);
        if !self.on.load(Ordering::Relaxed) {
            return;
        }
        let what = ["setting", "action", "op", "name", "policy"]
            .iter()
            .find_map(|k| v[k].as_str().map(str::to_owned))
            .or_else(|| v["change"]["action"].as_str().map(str::to_owned));
        let value = ["on", "enabled", "value", "level", "limit", "stop"]
            .iter()
            .map(|k| &v[k])
            .find(|x| {
                x.is_boolean()
                    || x.is_number()
                    || (x.is_string() && x.as_str().is_some_and(|s| s.len() <= 16))
            })
            .cloned()
            .or_else(|| v["change"]["enabled"].as_bool().map(Value::Bool))
            .unwrap_or(Value::Null);
        self.push(Event {
            seq: 0,
            ms: now_ms(),
            who: if ACTING.get() { "agent" } else { "human" },
            op: None,
            deck: None,
            cmd: Some(cmd.to_owned()),
            what,
            value,
        });
    }
    /// A window setting an agent changed.
    fn note_setting(&self, key: &str, who: &'static str) {
        self.revision.fetch_add(1, Ordering::Relaxed);
        self.push(Event {
            seq: 0,
            ms: now_ms(),
            who,
            op: None,
            deck: None,
            cmd: Some("view".into()),
            what: Some(key.to_owned()),
            value: Value::Null,
        });
    }
    /// Setting and room changes so far, for the window's snapshot.
    pub(super) fn revision(&self) -> u64 {
        self.revision.load(Ordering::Relaxed)
    }
    fn flash(&self, target: Option<String>, tint: Option<&str>) {
        let Some(target) = target else { return };
        let mut q = self.flashes.lock();
        q.push_back(Flash {
            seq: self.seq.fetch_add(1, Ordering::Relaxed) + 1,
            target,
            tint: tint.map(str::to_owned),
            at: Instant::now(),
        });
        while q.len() > 64 {
            q.pop_front();
        }
    }
    /// Recent agent actions for the snapshot, or None. Nothing when idle.
    pub(super) fn flashes(&self) -> Option<Value> {
        if !self.on.load(Ordering::Relaxed) {
            return None;
        }
        let mut q = self.flashes.lock();
        while q.front().is_some_and(|f| f.at.elapsed() > FLASH) {
            q.pop_front();
        }
        (!q.is_empty()).then(|| {
            json!(
                q.iter()
                    .map(|f| json!({"seq": f.seq, "target": f.target, "tint": f.tint}))
                    .collect::<Vec<_>>()
            )
        })
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Every route: the level it needs and whether it takes a POST body.
/// `None` is not found. `/settings` reads at Watch and writes at Play or
/// Full by key. `/access` only lowers the level.
fn route_level(method: &str, path: &str) -> Option<(Level, bool)> {
    Some(match path {
        "settings" | "visuals" if method == "POST" => (Level::Play, true),
        "sharing" | "playlists" | "dialog" if method == "POST" => (Level::Full, true),
        "state" | "controls" | "library" | "events" | "ui" | "visuals" | "room" | "settings"
        | "playlists" | "dialog" => (Level::Watch, false),
        "sharing" => (Level::Full, false),
        p if p.starts_with("track/") => (Level::Watch, false),
        "wait" | "access" => (Level::Watch, true),
        "do" | "load" | "click" | "act" | "scene" => (Level::Play, true),
        "room/host" | "room/settings" | "room/person" | "room/leave" | "record" | "quit" => {
            (Level::Full, true)
        }
        _ => return None,
    })
}

impl Desk {
    /// The "agent" command from the UI: `{level?, stop?}` → status.
    pub(crate) fn agent(self: &Arc<Self>, v: &Value) -> Result<Value> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Agent),
            "Agent control is not available in this build"
        );
        let mut inner = self.agent.inner.lock();
        let before = inner.level;
        if v["stop"] == true && inner.level != Level::Off {
            inner.pending = None;
            inner.link = None;
            inner.link = Some(Link::start(&self.root, Arc::downgrade(self), true)?);
            inner.level = Level::Watch;
            crate::logs::line("agent: stopped by the DJ, now Watch with a new address");
        } else if let Some(level) = v.get("level") {
            let level: Level = serde_json::from_value(level.clone())?;
            self.choose_level(&mut inner, level)?;
        }
        if v.get("level").is_some() || v["stop"] == true {
            save_level(&self.root, inner.level)?;
        }
        self.agent
            .on
            .store(inner.level != Level::Off, Ordering::Relaxed);
        if inner.level != before {
            self.preferences.touched("agent");
            self.agent.revision.fetch_add(1, Ordering::Relaxed);
        }
        Ok(json!({
            "level": inner.level,
            "url": inner.link.as_ref().map(|l| &l.url),
            "last_ms": inner.last.map(|t| t.elapsed().as_millis() as u64),
        }))
    }

    fn choose_level(self: &Arc<Self>, inner: &mut Inner, level: Level) -> Result<()> {
        if level == Level::Off {
            if inner.link.take().is_some() {
                // Rotate the token so the old address stops working for good.
                drop(Link::start(&self.root, Arc::downgrade(self), true)?);
            }
            self.agent.flashes.lock().clear();
        } else if inner.link.is_none() {
            inner.link = Some(Link::start(&self.root, Arc::downgrade(self), false)?);
        }
        if inner.level != level {
            inner.pending = None;
            crate::logs::line(&format!("agent: level {}", level.name()));
        }
        inner.level = level;
        Ok(())
    }

    /// Before the window opens: the level from the command line
    /// (`launch_access`, remembered as if chosen in Agent control), or the
    /// one saved in this profile. A fresh profile stays Off.
    pub(crate) fn agent_start(self: &Arc<Self>, args: &[String]) -> Result<()> {
        if let Some(level) = launch_access(args)? {
            let before = saved_level(&self.root);
            self.agent(&json!({ "level": level }))?;
            crate::logs::line(&format!("agent: {} set at launch", level.name()));
            self.raised(before, level);
        } else {
            let level = saved_level(&self.root);
            if level != Level::Off
                && let Err(e) = self.agent(&json!({ "level": level }))
            {
                crate::logs::line(&format!("agent: could not restore {}. {e:#}", level.name()));
            }
        }
        Ok(())
    }

    /// A level left by a second launch (`handoff`), applied like a choice
    /// in Agent control. Polled by the window's own thread.
    pub(crate) fn agent_handoff(self: &Arc<Self>) {
        let file = self.root.join(HANDOFF);
        let Ok(data) = fs::read(&file) else { return };
        let before = self.agent.level();
        match serde_json::from_slice::<Level>(&data) {
            Ok(level) => match self.agent(&json!({ "level": level })) {
                Ok(_) => {
                    crate::logs::line(&format!("agent: {} set by a second launch", level.name()));
                    self.raised(before, level);
                }
                Err(e) => crate::logs::line(&format!("agent: hand-off failed. {e:#}")),
            },
            Err(_) => crate::logs::line("agent: unreadable hand-off ignored"),
        }
        let _ = fs::remove_file(file);
    }

    /// Says so on screen when a launch or a second launch raised access,
    /// so the DJ never finds it raised without being told.
    fn raised(&self, before: Level, now: Level) {
        if now > before {
            self.warn(format!(
                "Agent access is now {}. Change it in Settings > Privacy",
                now.name()
            ));
        }
    }

    /// `POST /access {level}`: an agent may lower its own access, never
    /// raise it. Lowering to Off ends this address.
    fn agent_access(self: &Arc<Self>, v: &Value, level: Level) -> Result<(Value, String)> {
        let want: Level = serde_json::from_value(v["level"].clone())
            .context("Send {\"level\": \"off\", \"watch\" or \"play\"}")?;
        // Checked against the level now, not when the request arrived: a
        // DJ's Off in between is never undone.
        let now = self.agent.level();
        ensure!(
            want <= level && want <= now,
            "Refused: an agent never raises its own access. The DJ chooses {} in Agent control",
            want.name()
        );
        let out = self.agent_act(json!({"cmd": "agent", "level": want}))?;
        Ok((json!({"level": out["level"]}), want.name().to_owned()))
    }
}

#[cfg(test)]
pub(super) mod tests;
