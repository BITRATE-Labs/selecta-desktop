//! Optional local control for AI agents: loopback HTTP, token in the path,
//! Host checked. Same shape as the stage page. Every action goes through
//! the command a UI control sends, so all desk guards apply. Levels: Off,
//! Watch (read), Play (load and move controls), Full (anything the owner
//! can do, except account secrets and raising its own access). The level is
//! a profile setting: Off on a fresh profile, then whatever was chosen last.
//! App commands use a bounded request with an explicit claim and reply.
use super::*;
mod room;
pub(super) mod session;
mod settings;
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    sync::{
        Weak,
        atomic::{AtomicBool, AtomicUsize},
    },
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
            || (cmd == "room" && v["startupCheck"] == true)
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

/// The on-screen control (`data-midi` id) an engine op flashes, if any.
/// One table for the UI: ops without a visible control return None.
pub(super) fn flash_target(op: Op, side: usize, value: f64) -> Option<String> {
    use Op::*;
    let name: String = match op {
        Play | Pause => "play".into(),
        CueOn | CueOff | ReturnCue => "hold".into(),
        Select | Unload | Seek | BeatJump | Nudge | Wheel | Scrub | ScrubTo | EndScrub | Touch
        | LetGo | CueLoop | AlignPoint | Transpose | Parts | CopyDeck | Split => "load".into(),
        Jump => if value < 0. { "back" } else { "ahead" }.into(),
        Sync => "sync".into(),
        TempoMaster => "syncmaster".into(),
        Lock => "lock".into(),
        Pitch => "pitch".into(),
        Range => "range".into(),
        ResetPitch | TempoLock => "reset".into(),
        Trim => "trim".into(),
        Low => "low".into(),
        Mid => "mid".into(),
        High => "high".into(),
        Color => "color".into(),
        Fader | ToggleFader => "fader".into(),
        Assign => match value as i8 {
            -1 => "routeleft",
            1 => "routeright",
            _ => "routethru",
        }
        .into(),
        Loop | ToggleLoop | ResizeLoop => "loop".into(),
        LoopIn => "loopin".into(),
        LoopOut => "loopout".into(),
        TogglePart => match value as u8 {
            1 => "drums",
            2 => "vocal",
            4 => "inst",
            _ => return None,
        }
        .into(),
        Keyboard | PadFx if value > 0. => format!("padhold{}", (value as usize - 1) % 8 + 1),
        Cross => return Some("mix.cross".into()),
        Master => return Some("mix.master".into()),
        SelectFx => {
            let fx = ColorFx::select(value)?;
            let name = match fx {
                ColorFx::Off => "off",
                ColorFx::Filter => "filter",
                ColorFx::Space => "space",
                ColorFx::DubEcho => "dub",
                ColorFx::Crush => "crush",
                ColorFx::Pitch => "pitch",
                ColorFx::Noise => "noise",
            };
            return Some(format!("mix.fx{name}"));
        }
        _ => return None,
    };
    (side < 26).then(|| format!("{}.{name}", (b'a' + side as u8) as char))
}

/// One row of `/controls`. Ranges come from the engine's `apply_one`.
#[derive(Serialize)]
pub(super) struct Row {
    name: &'static str,
    /// Per deck (`side` 0-based in the change) or mixer-wide.
    deck: bool,
    /// press, toggle (0/1), range, choice, frames, gesture, load
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max: Option<f64>,
    /// clamp: out-of-range values are clamped; reject: refused.
    limit: &'static str,
    agents: bool,
    note: &'static str,
}
#[allow(clippy::too_many_arguments)]
const fn r(
    name: &'static str,
    deck: bool,
    kind: &'static str,
    range: Option<(f64, f64)>,
    limit: &'static str,
    agents: bool,
    note: &'static str,
) -> Row {
    let (min, max) = match range {
        Some((a, b)) => (Some(a), Some(b)),
        None => (None, None),
    };
    Row {
        name,
        deck,
        kind,
        min,
        max,
        limit,
        agents,
        note,
    }
}
const D: bool = true;
const G: bool = false;
const BIG: f64 = 512.;
/// Every op. No wildcard arm: a new engine op does not compile until it is
/// described here (and added to `OPS`).
pub(super) fn row(op: Op) -> Row {
    use Op::*;
    let out = Some((f64::NEG_INFINITY, f64::INFINITY));
    match op {
        Select => r(
            "select",
            D,
            "load",
            None,
            "reject",
            true,
            "Load {id}. Prefer POST /load",
        ),
        Unload => r(
            "unload",
            D,
            "press",
            Some((0., 1.)),
            "reject",
            true,
            "Eject your deck, also in a room; 1 ejects a playing deck, solo only, if live eject is on",
        ),
        Ready => r(
            "ready",
            D,
            "frames",
            None,
            "reject",
            false,
            "Internal: the engine reports a decoded edit",
        ),
        Claim => r(
            "claim",
            D,
            "press",
            None,
            "reject",
            false,
            "Deck handoff between DJs",
        ),
        Offer => r(
            "offer",
            D,
            "toggle",
            None,
            "reject",
            false,
            "Deck handoff between DJs",
        ),
        Decline => r(
            "decline",
            D,
            "press",
            None,
            "reject",
            false,
            "Deck handoff between DJs",
        ),
        Release => r(
            "release",
            D,
            "press",
            None,
            "reject",
            false,
            "Deck handoff between DJs",
        ),
        Play => r(
            "play",
            D,
            "press",
            None,
            "reject",
            true,
            "Start; refused when already playing",
        ),
        Pause => r("pause", D, "press", None, "reject", true, "Stop"),
        CueOn => r(
            "cue_on",
            D,
            "press",
            None,
            "reject",
            true,
            "Hold Cue down (paused deck)",
        ),
        CueOff => r(
            "cue_off",
            D,
            "press",
            None,
            "reject",
            true,
            "Release Hold Cue",
        ),
        ReturnCue => r(
            "return_cue",
            D,
            "press",
            None,
            "reject",
            true,
            "Stop and return to the cue",
        ),
        Seek => r(
            "seek",
            D,
            "frames",
            Some((0., f64::INFINITY)),
            "reject",
            true,
            "Source frames (48 kHz) below the track length",
        ),
        AlignPoint => r(
            "align_point",
            D,
            "frames",
            None,
            "reject",
            true,
            "align identifies the fixed reference deck. side must be controllable and matches its play state",
        ),
        Nudge => r(
            "nudge",
            D,
            "range",
            Some((-0.25, 0.25)),
            "clamp",
            true,
            "Beats",
        ),
        Wheel => r(
            "wheel",
            D,
            "gesture",
            Some((-HZ, HZ)),
            "reject",
            true,
            "Jog motion in frames, not zero; prefer seek",
        ),
        Scrub => r(
            "scrub",
            D,
            "gesture",
            Some((-7., 7.)),
            "reject",
            true,
            "Waveform drag speed; short lease",
        ),
        ScrubTo => r(
            "scrub_to",
            D,
            "frames",
            Some((0., f64::INFINITY)),
            "reject",
            true,
            "Waveform drag position",
        ),
        EndScrub => r(
            "end_scrub",
            D,
            "press",
            None,
            "reject",
            true,
            "End a waveform drag",
        ),
        Touch => r("touch", D, "toggle", None, "reject", true, "Jog touch"),
        LetGo => r(
            "let_go",
            D,
            "press",
            None,
            "reject",
            true,
            "Cancel jog motion",
        ),
        Reverse => r(
            "reverse",
            D,
            "toggle",
            None,
            "reject",
            true,
            "Slip reverse; deck must play",
        ),
        Slip => r("slip", D, "toggle", None, "reject", true, "Slip mode"),
        LoopIn => r(
            "loop_in",
            D,
            "press",
            None,
            "reject",
            true,
            "Pin loop start; halves an active loop",
        ),
        LoopOut => r(
            "loop_out",
            D,
            "press",
            None,
            "reject",
            true,
            "Close the loop; doubles an active loop",
        ),
        ResizeLoop => r(
            "resize_loop",
            D,
            "choice",
            Some((0.5, 2.)),
            "reject",
            true,
            "0.5 or 2",
        ),
        Parts => r(
            "parts",
            D,
            "choice",
            Some((0., 19.)),
            "reject",
            true,
            "Drums 1, vocal 2, plus one of inst 4, bass 8 or other 16",
        ),
        DetailedParts => r(
            "detailed_parts",
            D,
            "choice",
            None,
            "reject",
            false,
            "Stem quality, set from the deck",
        ),
        TogglePart => r(
            "toggle_part",
            D,
            "choice",
            Some((1., 16.)),
            "reject",
            true,
            "1 drums, 2 vocal, 4 inst group, 8 bass, 16 other",
        ),
        PartEq => r(
            "part_eq",
            D,
            "toggle",
            None,
            "reject",
            true,
            "EQ knobs drive stems",
        ),
        TogglePartEq => r(
            "toggle_part_eq",
            D,
            "press",
            None,
            "reject",
            true,
            "Flip Part EQ",
        ),
        Split => r(
            "split",
            D,
            "choice",
            Some((1., 16.)),
            "reject",
            true,
            "Move one stem (1, 2, 4, 8, 16) to `destination`; partner filled in",
        ),
        CopyDeck => r(
            "copy_deck",
            D,
            "press",
            Some((0., 0.)),
            "reject",
            true,
            "Copy to the paired deck, paused",
        ),
        FxParts => r(
            "fx_parts",
            G,
            "choice",
            Some((0., 19.)),
            "reject",
            true,
            "Beat FX stem mask",
        ),
        ToggleFxPart => r(
            "toggle_fx_part",
            G,
            "choice",
            Some((1., 16.)),
            "reject",
            true,
            "1, 2, 4, 8 or 16",
        ),
        SoloFxPart => r(
            "solo_fx_part",
            G,
            "choice",
            Some((1., 16.)),
            "reject",
            true,
            "1, 2, 4, 8 or 16",
        ),
        BeatSelect => r(
            "beat_select",
            G,
            "choice",
            Some((0., (beat_fx::NAMES.len() - 1) as f64)),
            "reject",
            true,
            "Beat FX number",
        ),
        BeatTarget => r(
            "beat_target",
            G,
            "choice",
            Some((0., MIC as f64)),
            "reject",
            true,
            "Deck index (0-based), then master, sampler, mic",
        ),
        BeatStep => r(
            "beat_step",
            G,
            "range",
            out,
            "clamp",
            true,
            "Steps added to the beat division",
        ),
        BeatTime => r(
            "beat_time",
            G,
            "choice",
            Some((0., (beat_fx::BEATS.len() - 1) as f64)),
            "reject",
            true,
            "Index into 1/16 .. 16 beats",
        ),
        BeatDepth => r(
            "beat_depth",
            G,
            "range",
            Some((0., 1.)),
            "clamp",
            true,
            "Wet amount",
        ),
        BeatOn => r(
            "beat_on",
            G,
            "toggle",
            None,
            "reject",
            true,
            "Beat FX on/off",
        ),
        BeatToggle => r(
            "beat_toggle",
            G,
            "press",
            None,
            "reject",
            true,
            "Flip Beat FX",
        ),
        Transpose => r(
            "transpose",
            D,
            "range",
            Some((-12., 12.)),
            "reject",
            true,
            "Whole semitones; turns key lock on",
        ),
        Keyboard => r(
            "keyboard",
            D,
            "choice",
            Some((-16., 16.)),
            "reject",
            true,
            "Pad n down, -n up",
        ),
        PadFx => r(
            "pad_fx",
            D,
            "choice",
            Some((-32., 32.)),
            "reject",
            true,
            "Pad FX n down, -n up",
        ),
        Sample => r(
            "sample",
            G,
            "choice",
            Some((-16., 16.)),
            "reject",
            true,
            "Sampler pad n; needs an assigned pad",
        ),
        SampleLevel => r(
            "sample_level",
            G,
            "range",
            Some((0., 1.)),
            "clamp",
            true,
            "Sampler volume",
        ),
        Jump => r(
            "jump",
            D,
            "range",
            out,
            "clamp",
            true,
            "Bars; stops at the start",
        ),
        BeatJump => r(
            "beat_jump",
            D,
            "range",
            Some((-BIG, BIG)),
            "reject",
            true,
            "Whole beats, not zero",
        ),
        CueLoop => r(
            "cue_loop",
            D,
            "frames",
            None,
            "reject",
            true,
            "Loop from value to `loop_end` frames",
        ),
        Loop => r(
            "loop",
            D,
            "range",
            Some((1. / 64., 32.)),
            "clamp",
            true,
            "Bars; 0 exits",
        ),
        ToggleLoop => r(
            "toggle_loop",
            D,
            "press",
            None,
            "reject",
            true,
            "Loop value bars, or exit",
        ),
        ToggleFader => r(
            "toggle_fader",
            D,
            "press",
            None,
            "reject",
            true,
            "Fader 0 <-> 1",
        ),
        Grid => r(
            "grid",
            D,
            "frames",
            None,
            "reject",
            false,
            "Beatgrid edit: library data",
        ),
        Sync => r(
            "sync",
            D,
            "choice",
            Some((0., f64::INFINITY)),
            "reject",
            true,
            "0 off, 1 master, 2+n follow deck n (0-based)",
        ),
        TempoMaster => r(
            "tempo_master",
            D,
            "toggle",
            None,
            "reject",
            true,
            "Make this deck the tempo source",
        ),
        ResetPitch => r(
            "reset_pitch",
            D,
            "press",
            None,
            "reject",
            true,
            "Tempo to zero",
        ),
        TempoLock => r(
            "tempo_lock",
            D,
            "toggle",
            None,
            "reject",
            true,
            "Lock tempo fader at zero",
        ),
        Lock => r("lock", D, "toggle", None, "reject", true, "Key lock"),
        Pitch => r(
            "pitch",
            D,
            "range",
            Some((-100., 100.)),
            "clamp",
            true,
            "Percent, clamped to the deck's range",
        ),
        Range => r(
            "range",
            D,
            "range",
            Some((1., 100.)),
            "clamp",
            true,
            "Tempo range in percent",
        ),
        Trim => r(
            "trim",
            D,
            "range",
            Some((0., 2.)),
            "clamp",
            true,
            "Gain; 1 is unity",
        ),
        Color => r(
            "color",
            D,
            "range",
            Some((-1., 1.)),
            "clamp",
            true,
            "Color FX knob; 0 is dry",
        ),
        SelectFx => r(
            "select_fx",
            G,
            "choice",
            Some((0., 6.)),
            "reject",
            true,
            "off, filter, space, dub echo, crush, pitch, noise",
        ),
        Low => r(
            "low",
            D,
            "range",
            Some((0., 2.)),
            "clamp",
            true,
            "1 is flat",
        ),
        Mid => r(
            "mid",
            D,
            "range",
            Some((0., 2.)),
            "clamp",
            true,
            "1 is flat",
        ),
        High => r(
            "high",
            D,
            "range",
            Some((0., 2.)),
            "clamp",
            true,
            "1 is flat",
        ),
        Fader => r(
            "fader",
            D,
            "range",
            Some((0., 1.)),
            "clamp",
            true,
            "Channel fader",
        ),
        Assign => r(
            "assign",
            D,
            "choice",
            Some((-1., 1.)),
            "reject",
            true,
            "-1 left, 0 through, 1 right",
        ),
        Cross => r(
            "cross",
            G,
            "range",
            Some((-1., 1.)),
            "clamp",
            true,
            "Crossfader",
        ),
        Master => r(
            "master",
            G,
            "range",
            Some((0., 1.5)),
            "clamp",
            true,
            "Master level",
        ),
        MasterLow => r(
            "master_low",
            G,
            "range",
            Some((-12., 12.)),
            "clamp",
            true,
            "dB; remembered",
        ),
        MasterMid => r(
            "master_mid",
            G,
            "range",
            Some((-12., 12.)),
            "clamp",
            true,
            "dB; remembered",
        ),
        MasterHigh => r(
            "master_high",
            G,
            "range",
            Some((-12., 12.)),
            "clamp",
            true,
            "dB; remembered",
        ),
        Graphic => r(
            "graphic",
            G,
            "toggle",
            None,
            "reject",
            true,
            "Graphic master EQ",
        ),
        Equalizer => r(
            "equalizer",
            G,
            "choice",
            Some((0., 7.)),
            "reject",
            true,
            "EQ point index with `point`",
        ),
        Multiband => r(
            "multiband",
            G,
            "toggle",
            None,
            "reject",
            true,
            "Output stage",
        ),
        Upward => r("upward", G, "toggle", None, "reject", true, "Output stage"),
        LiftThreshold => r(
            "lift_threshold",
            G,
            "range",
            Some((-54., 0.)),
            "clamp",
            true,
            "dB",
        ),
        LiftMax => r("lift_max", G, "range", Some((0., 12.)), "clamp", true, "dB"),
        Limiter => r("limiter", G, "toggle", None, "reject", true, "Output stage"),
        Compressor => r(
            "compressor",
            G,
            "toggle",
            None,
            "reject",
            true,
            "Output stage",
        ),
        Threshold => r(
            "threshold",
            G,
            "range",
            Some((-42., -3.)),
            "clamp",
            true,
            "dB",
        ),
        Ratio => r("ratio", G, "range", Some((1., 12.)), "clamp", true, ":1"),
        Attack => r("attack", G, "range", Some((0.5, 100.)), "clamp", true, "ms"),
        CompRelease => r(
            "comp_release",
            G,
            "range",
            Some((25., 1500.)),
            "clamp",
            true,
            "ms",
        ),
        Makeup => r("makeup", G, "range", Some((0., 12.)), "clamp", true, "dB"),
        Ceiling => r(
            "ceiling",
            G,
            "range",
            Some((-9., -0.5)),
            "clamp",
            true,
            "dB",
        ),
        Recovery => r(
            "recovery",
            G,
            "range",
            Some((20., 800.)),
            "clamp",
            true,
            "ms",
        ),
        ResetOutput => r(
            "reset_output",
            G,
            "press",
            None,
            "reject",
            true,
            "Output stage defaults",
        ),
        Retry => r(
            "retry",
            G,
            "press",
            None,
            "reject",
            false,
            "Reserved transition",
        ),
        Resume => r(
            "resume",
            G,
            "press",
            None,
            "reject",
            false,
            "Reserved transition",
        ),
        LiftRatio => r(
            "lift_ratio",
            G,
            "range",
            Some((1., 12.)),
            "clamp",
            true,
            ":1",
        ),
        LiftAttack => r(
            "lift_attack",
            G,
            "range",
            Some((0.5, 1000.)),
            "clamp",
            true,
            "ms",
        ),
        LiftRelease => r(
            "lift_release",
            G,
            "range",
            Some((0.5, 500.)),
            "clamp",
            true,
            "ms",
        ),
        LiftMakeup => r(
            "lift_makeup",
            G,
            "range",
            Some((-12., 12.)),
            "clamp",
            true,
            "dB",
        ),
        Headroom => r("headroom", G, "range", Some((0., 12.)), "clamp", true, "dB"),
        Clip => r("clip", G, "toggle", None, "reject", true, "Output stage"),
        RiderMax => r(
            "rider_max",
            G,
            "range",
            Some((0., 12.)),
            "clamp",
            true,
            "dB",
        ),
        Rider => r("rider", G, "toggle", None, "reject", true, "Gain rider"),
    }
}
/// Every op in declaration order (checked by a test).
pub(super) const OPS: [Op; 101] = {
    use Op::*;
    [
        Select,
        Unload,
        Ready,
        Claim,
        Offer,
        Decline,
        Release,
        Play,
        Pause,
        CueOn,
        CueOff,
        ReturnCue,
        Seek,
        AlignPoint,
        Nudge,
        Wheel,
        Scrub,
        ScrubTo,
        EndScrub,
        Touch,
        LetGo,
        Reverse,
        Slip,
        LoopIn,
        LoopOut,
        ResizeLoop,
        Parts,
        DetailedParts,
        TogglePart,
        PartEq,
        TogglePartEq,
        Split,
        CopyDeck,
        FxParts,
        ToggleFxPart,
        SoloFxPart,
        BeatSelect,
        BeatTarget,
        BeatStep,
        BeatTime,
        BeatDepth,
        BeatOn,
        BeatToggle,
        Transpose,
        Keyboard,
        PadFx,
        Sample,
        SampleLevel,
        Jump,
        BeatJump,
        CueLoop,
        Loop,
        ToggleLoop,
        ToggleFader,
        Grid,
        Sync,
        TempoMaster,
        ResetPitch,
        TempoLock,
        Lock,
        Pitch,
        Range,
        Trim,
        Color,
        SelectFx,
        Low,
        Mid,
        High,
        Fader,
        Assign,
        Cross,
        Master,
        MasterLow,
        MasterMid,
        MasterHigh,
        Graphic,
        Equalizer,
        Multiband,
        Upward,
        LiftThreshold,
        LiftMax,
        Limiter,
        Compressor,
        Threshold,
        Ratio,
        Attack,
        CompRelease,
        Makeup,
        Ceiling,
        Recovery,
        ResetOutput,
        Retry,
        Resume,
        LiftRatio,
        LiftAttack,
        LiftRelease,
        LiftMakeup,
        Headroom,
        Clip,
        Rider,
        RiderMax,
    ]
};
fn controls() -> Value {
    json!({
        "note": "Send these in POST /do as engine changes: {\"op\", \"side\" (0-based), \"value\"}. id and rev are filled in from the deck. Named commands at Play: phones (cue, master, sample, blend, level), midi_view (quant), dual. At Full, any app command in docs/Agent-coverage.md; one that deletes data or ends something in use needs \"confirm\": true. Leave a room with POST /room/leave.",
        "app":{"visuals":"GET /visuals","scene":"POST /scene {action: preview or take, venue: simple or orbit, name, fadeMs?}","selectors":"GET /ui","activate":"POST /click {selector}","act":"POST /act {selector, action: click|set|choose|type|key|drag, value?, to?}"},
        "controls": OPS.iter().map(|&op| row(op)).collect::<Vec<_>>(),
    })
}

/// Every route: the level it needs and whether it takes a POST body.
/// `None` is not found. `/settings` reads at Watch and writes at Play or
/// Full by key. `/access` only lowers the level.
fn route_level(method: &str, path: &str) -> Option<(Level, bool)> {
    Some(match path {
        "settings" if method == "POST" => (Level::Play, true),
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

/// Ops an agent may not send at this level: system ops never, and below
/// Full handoff, grid edits (library data) and stem quality.
fn not_for_agents(op: Op, level: Level) -> Option<&'static str> {
    use Op::*;
    match op {
        Ready | Retry | Resume => Some("is internal to the engine"),
        _ if level >= Level::Full => None,
        Claim | Offer | Decline | Release => Some("passes a deck between DJs. It needs Full"),
        Grid => Some("edits the beatgrid, which is library data. It needs Full"),
        DetailedParts => Some("is changed from the deck. It needs Full"),
        _ => None,
    }
}
/// Commands refused at every level, and why: account secrets, the agent's
/// own access, the window's internals and test hooks.
fn never(cmd: &str, v: &Value) -> Option<&'static str> {
    let op = v["op"].as_str().unwrap_or_default();
    Some(match cmd {
        "agent" => "an agent never raises its own access. Lower it with POST /access",
        "agent_bridge" => "it is the window's half of /ui, /act and /scene",
        // Engine changes go through the checked path: {op, side, value}.
        "control" => "send engine changes as {\"op\", \"side\", \"value\"}",
        "soundcloud_connect" => "it signs in to an account",
        "selecta" if matches!(op, "connect" | "disconnect") => {
            "it signs in to or out of an account"
        }
        "beatport" if matches!(op, "signin" | "cancel_signin" | "disconnect") => {
            "it signs in to or out of an account"
        }
        "computers" if matches!(v["action"].as_str(), Some("offer" | "join" | "decide")) => {
            "pairing opens a whole library to another computer. The DJ does it in Settings"
        }
        "usage_set" if !v["choice"]["project_token"].is_null() => {
            "the analytics project token is a secret"
        }
        c if c.starts_with("qa_") => "it is for tests only",
        // The window's own: a native dialog would block the DJ's screen,
        // and the rest feed what the screen draws.
        "playlist_pick" => {
            "it opens a file dialog on the DJ's screen. Import by path with POST /playlists"
        }
        "recordings" if v["action"] == "choose" && v["path"].is_null() => {
            "it opens a folder dialog on the DJ's screen. Send path"
        }
        // Talking to the crowd starts with the DJ's own hand. Off is allowed.
        "local_audio"
            if matches!(v["name"].as_str(), Some("mic" | "miccue"))
                && v["value"].as_f64() != Some(0.) =>
        {
            "only the DJ turns a microphone on"
        }
        "audio"
            if v["choice"]["microphone"]
                .as_str()
                .is_some_and(|m| !m.is_empty())
                || !v["choice"]["asio"]["mic"].is_null() =>
        {
            "only the DJ chooses a microphone. Leave it out"
        }
        // Voice chat between DJs is a private conversation.
        "sharing" if v["action"] == "voice" => "only the DJ uses voice chat",
        "voice_key" => "only the DJ chooses how to talk",
        "snapshot" => "it drains what the screen reads. Use GET /state",
        "shown" | "buffer_hints" => "the window sends it to draw itself",
        _ => return None,
    })
}
/// Requests that end or replace something the DJ is using: a recording,
/// a feed, a device, the room's owner, a set of tracks or trust. They need
/// `"confirm": true` at Full, like deletions.
fn ends(cmd: &str, v: &Value) -> bool {
    let action = v["action"]
        .as_str()
        .or(v["change"]["action"].as_str())
        .unwrap_or_default();
    match cmd {
        "stop" | "disarm_recording" | "audio" | "midi_patch" | "review" | "retry" | "join"
        | "host" => true,
        "obs" | "devices" => v["enable"] == false,
        "obs_control" => matches!(action, "forget" | "disconnect"),
        "manage" => matches!(action, "transfer" | "revoke" | "propose"),
        "stem_cache" => !v["limit"].is_null(),
        "playlist" => matches!(action, "replace" | "exclude" | "additions"),
        "updates" => action == "restart",
        "sharing" => action == "save",
        _ => false,
    }
}
/// True when a request removes the DJ's data: the app asks before these.
fn deletes(cmd: &str, v: &Value) -> bool {
    const WORDS: [&str; 7] = [
        "delete", "remove", "clear", "forget", "trash", "unbind", "unlink",
    ];
    // Any part of a name: `remove_rows`, and `music_remove` too.
    fn word(s: &str) -> bool {
        s.split('_').any(|p| WORDS.iter().any(|w| p.starts_with(w)))
    }
    fn any(v: &Value, depth: u8) -> bool {
        v.as_object().is_some_and(|o| {
            o.iter().any(|(k, x)| {
                k != "cmd"
                    && ((word(k) && !x.is_null() && *x != false)
                        || x.as_str().is_some_and(word)
                        || (depth > 0 && any(x, depth - 1)))
            })
        })
    }
    word(cmd) || any(v, 1)
}
/// Named commands an agent may send in `/do`, and why the rest are refused.
fn named(cmd: &str, v: &Value, level: Level) -> Result<Value> {
    let refuse = |why: &str| Err(anyhow!("\"{cmd}\" is refused: {why}"));
    if let Some(why) = never(cmd, v) {
        return refuse(why);
    }
    if level >= Level::Full && !matches!(cmd, "phones" | "midi_view" | "dual") {
        // Leaving or closing goes through POST /room/leave, which checks
        // for a playing deck and a room that follows this clock.
        if cmd == "offline" || (cmd == "manage" && v["change"]["action"] == "close_room") {
            return refuse("use POST /room/leave, which checks the set first");
        }
        ensure!(
            !deletes(cmd, v) || v["confirm"] == true,
            "\"{cmd}\" deletes data. Send \"confirm\": true, as the app asks first"
        );
        ensure!(
            !ends(cmd, v) || v["confirm"] == true,
            "\"{cmd}\" ends or replaces something in use. Send \"confirm\": true"
        );
        let mut out = v.clone();
        if let Some(o) = out.as_object_mut() {
            o.remove("confirm");
        }
        return Ok(out);
    }
    let full = "it needs Full. Choose Full under Settings > Privacy > Agent control";
    match cmd {
        "phones" => {
            let op = v["op"].as_str().unwrap_or_default();
            ensure!(
                matches!(op, "cue" | "master" | "sample" | "blend" | "level"),
                "\"phones\" allows only cue, master, sample, blend and level"
            );
            let mut out = json!({"cmd": "phones", "op": op});
            for k in ["side", "value"] {
                if !v[k].is_null() {
                    out[k] = v[k].clone();
                }
            }
            Ok(out)
        }
        "midi_view" => Ok(json!({"cmd": "midi_view", "side": v["side"], "quant": v["quant"]})),
        "dual" => Ok(json!({"cmd": "dual", "side": v["side"]})),
        "deck_setting" => refuse("use POST /settings"),
        _ => refuse(full),
    }
}

// --- HTTP ---------------------------------------------------------------

/// `PER_SECOND` requests a second, and at most that many at once.
struct Bucket {
    at: Instant,
    left: f64,
}
impl Bucket {
    fn new(at: Instant) -> Self {
        Self {
            at,
            left: PER_SECOND,
        }
    }
    fn take(&mut self, now: Instant) -> bool {
        let passed = now.saturating_duration_since(self.at).as_secs_f64();
        self.left = (self.left + passed * PER_SECOND).min(PER_SECOND);
        self.at = self.at.max(now);
        let ok = self.left >= 1.;
        self.left -= f64::from(u8::from(ok));
        ok
    }
}
struct Shared {
    stop: AtomicBool,
    clients: AtomicUsize,
    token: String,
    bucket: Mutex<Bucket>,
}
pub(super) struct Link {
    url: String,
    shared: Arc<Shared>,
    task: Option<thread::JoinHandle<()>>,
}
impl Drop for Link {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::Release);
        if let Some(t) = self.task.take() {
            let _ = t.join();
        }
    }
}
struct Request {
    method: String,
    path: String,
    body: Vec<u8>,
}
fn read_request(stream: &mut TcpStream) -> Result<Option<Request>> {
    let mut buf = Vec::new();
    let mut chunk = [0; 4096];
    let until = Instant::now() + Duration::from_secs(2);
    let end = loop {
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p + 4;
        }
        ensure!(
            buf.len() < 8192 && Instant::now() < until,
            "Request too long"
        );
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Ok(None);
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = std::str::from_utf8(&buf[..end])?.to_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    let (Some(method), Some(path), Some(version)) = (first.next(), first.next(), first.next())
    else {
        return Ok(None);
    };
    if !matches!(version, "HTTP/1.1" | "HTTP/1.0") || !path.starts_with('/') {
        return Ok(None);
    }
    let field = |name: &str| {
        head.split("\r\n").skip(1).find_map(|s| {
            s.split_once(':')
                .filter(|(k, _)| k.eq_ignore_ascii_case(name))
                .map(|(_, v)| v.trim().to_owned())
        })
    };
    // A page elsewhere cannot rebind a name to this port.
    if field("host") != Some(stream.local_addr()?.to_string()) {
        return Ok(None);
    }
    let length: usize = field("content-length").map_or(Ok(0), |v| v.parse())?;
    ensure!(length <= BODY, "Body too large");
    let mut body = buf[end..].to_vec();
    while body.len() < length {
        ensure!(Instant::now() < until, "Body incomplete");
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(length);
    Ok(Some(Request {
        method: method.into(),
        path: path.into(),
        body,
    }))
}
fn reply(stream: &mut TcpStream, status: u16, body: &Value) -> Result<()> {
    let text = serde_json::to_vec(body)?;
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        429 => "Too Many Requests",
        _ => "Service Unavailable",
    };
    write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        text.len()
    )?;
    stream.write_all(&text)?;
    Ok(())
}
fn serve(mut stream: TcpStream, shared: &Shared, desk: &Weak<Desk>) -> Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let request = match read_request(&mut stream) {
        Ok(r) => r,
        Err(e) => return reply(&mut stream, 400, &json!({"error": format!("{e:#}")})),
    };
    let Some(req) = request else {
        return reply(&mut stream, 404, &json!({"error": "Not found"}));
    };
    let path = req.path.split('#').next().unwrap_or_default();
    let Some(rest) = path
        .strip_prefix('/')
        .and_then(|p| p.strip_prefix(shared.token.as_str()))
        .and_then(|p| p.strip_prefix('/'))
    else {
        return reply(&mut stream, 404, &json!({"error": "Not found"}));
    };
    let allowed = shared.bucket.lock().take(Instant::now());
    if !allowed {
        return reply(
            &mut stream,
            429,
            &json!({"error": "Slow down: about 50 requests a second"}),
        );
    }
    let Some(desk) = desk.upgrade() else {
        return reply(&mut stream, 503, &json!({"error": "Closing"}));
    };
    let (status, body, summary) = desk.agent_route(&req.method, rest, &req.body, shared);
    let result = if status == 200 {
        "ok".to_owned()
    } else {
        format!("{status} {}", body["error"].as_str().unwrap_or_default())
    };
    // Never log a search or track id. Repeated identical reads log once.
    let endpoint = rest.split(['?', '/']).next().unwrap_or_default();
    let text = format!("agent {} /{endpoint}: {summary} -> {result}", req.method);
    if req.method == "GET" && status == 200 {
        crate::logs::changed("agent-read", &text);
    } else {
        crate::logs::line(&text);
    }
    reply(&mut stream, status, &body)
}

impl Link {
    fn start(root: &Path, desk: Weak<Desk>, rotate: bool) -> Result<Self> {
        let file = root.join("agent-local.json");
        let saved = fs::read(&file)
            .ok()
            .and_then(|data| serde_json::from_slice::<(u16, String)>(&data).ok())
            .filter(|(port, token)| {
                *port >= 1024 && token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit())
            });
        let fresh = || format!("{:032x}", rand::random::<u128>());
        let (port, token) = match &saved {
            Some((port, _)) if rotate => (*port, fresh()),
            Some(s) => s.clone(),
            None => (0, fresh()),
        };
        let socket = TcpListener::bind(("127.0.0.1", port))
            .or_else(|_| TcpListener::bind(("127.0.0.1", 0)))
            .context("The agent address is busy")?;
        let addr = socket.local_addr()?;
        if Some((addr.port(), &token)) != saved.as_ref().map(|(p, t)| (*p, t)) {
            let mut temp = tempfile::NamedTempFile::new_in(root)?;
            serde_json::to_writer(&mut temp, &(addr.port(), &token))?;
            temp.persist(&file)?;
        }
        socket.set_nonblocking(true)?;
        let url = format!("http://{addr}/{token}/");
        let shared = Arc::new(Shared {
            stop: AtomicBool::new(false),
            clients: AtomicUsize::new(0),
            token,
            bucket: Mutex::new(Bucket::new(Instant::now())),
        });
        let worker = shared.clone();
        let task = thread::Builder::new()
            .name("agent-listen".into())
            .spawn(move || {
                while !worker.stop.load(Ordering::Acquire) && desk.strong_count() > 0 {
                    let Ok((mut stream, peer)) = socket.accept() else {
                        thread::sleep(POLL);
                        continue;
                    };
                    if !peer.ip().is_loopback() || stream.set_nonblocking(false).is_err() {
                        continue;
                    }
                    if worker.clients.fetch_add(1, Ordering::AcqRel) >= CLIENTS {
                        worker.clients.fetch_sub(1, Ordering::AcqRel);
                        let _ = reply(&mut stream, 503, &json!({"error": "Too many connections"}));
                        continue;
                    }
                    let (shared, desk) = (worker.clone(), desk.clone());
                    let spawned =
                        thread::Builder::new()
                            .name("agent-client".into())
                            .spawn(move || {
                                let _ = serve(stream, &shared, &desk);
                                shared.clients.fetch_sub(1, Ordering::AcqRel);
                            });
                    if spawned.is_err() {
                        worker.clients.fetch_sub(1, Ordering::AcqRel);
                    }
                }
            })?;
        Ok(Self {
            url,
            shared,
            task: Some(task),
        })
    }
}

fn musical(d: &Deck) -> Value {
    if !d.ready() || d.marks.bpm <= 0. {
        return Value::Null;
    }
    let n = ((d.pos - d.marks.grid) / beat(d.marks.bpm)).floor() as i64;
    let start = n - 4 * i64::from(d.marks.bar_offset);
    json!({
        "beat": n.rem_euclid(4) + 1,
        "bar": n.div_euclid(4) + 1,
        "beats": n + 1,
        "phrase": start.div_euclid(16) + 1,
        "bar_in_phrase": start.rem_euclid(16) / 4 + 1,
    })
}
/// The value an action left on the planned board.
fn readback(m: &Change, b: &Board) -> Value {
    use Op::*;
    let Some(d) = b.decks.get(m.side) else {
        return Value::Null;
    };
    match m.op {
        Fader | ToggleFader => json!(d.fader),
        Trim => json!(d.trim),
        Low => json!(d.low),
        Mid => json!(d.mid),
        High => json!(d.high),
        Color => json!(d.color),
        Assign => json!(d.assign),
        Pitch | ResetPitch => json!(d.pitch),
        Range => json!(d.range),
        TempoLock => json!(d.tempo_lock),
        Lock | Transpose => json!({"key_lock": d.lock, "key_shift": d.semitones()}),
        Sync => json!({"sync": d.sync, "leader": d.leader + 1}),
        TempoMaster => json!(b.tempo_master.map(|i| i + 1)),
        Play | Pause | CueOn | CueOff | ReturnCue | Keyboard => {
            json!({"playing": d.playing, "seconds": d.pos / HZ})
        }
        Seek | Jump | BeatJump | Nudge | AlignPoint | ScrubTo | Scrub | Wheel | Touch | LetGo
        | EndScrub | Reverse | Slip => json!({"seconds": d.pos / HZ, "frames": d.pos}),
        Loop | ToggleLoop | LoopIn | LoopOut | ResizeLoop | CueLoop => {
            json!({"looping": d.looping(), "in": d.loop_in / HZ, "out": d.loop_out / HZ})
        }
        Parts | TogglePart | Split | CopyDeck => json!(d.parts),
        PartEq | TogglePartEq => json!(d.part_eq),
        PadFx => json!(d.pad_fx),
        Select | Unload => json!({"id": d.id, "rev": d.rev, "ready": d.ready()}),
        Cross => json!(b.cross),
        Master => json!(b.master),
        SelectFx => json!(b.fx),
        BeatSelect | BeatTarget | BeatStep | BeatTime | BeatDepth | BeatOn | BeatToggle
        | FxParts | ToggleFxPart | SoloFxPart => json!(b.beat_fx),
        Sample | SampleLevel => json!(b.sampler),
        op if op.output_setting() => json!(b.output),
        _ => json!(d),
    }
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
        }
        if v.get("level").is_some() || v["stop"] == true {
            save_level(&self.root, inner.level)?;
        }
        self.agent
            .on
            .store(inner.level != Level::Off, Ordering::Relaxed);
        if inner.level != before {
            self.agent.revision.fetch_add(1, Ordering::Relaxed);
        }
        Ok(json!({
            "level": inner.level,
            "url": inner.link.as_ref().map(|l| &l.url),
            "last_ms": inner.last.map(|t| t.elapsed().as_millis() as u64),
        }))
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

    fn agent_route(
        self: &Arc<Self>,
        method: &str,
        rest: &str,
        body: &[u8],
        shared: &Shared,
    ) -> (u16, Value, String) {
        let level = {
            let mut inner = self.agent.inner.lock();
            inner.last = Some(Instant::now());
            inner.level
        };
        let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
        let query: HashMap<String, String> = url::form_urlencoded::parse(query.as_bytes())
            .into_owned()
            .collect();
        let Some((mut need, post)) = route_level(method, path) else {
            return (404, json!({"error": "Not found"}), String::new());
        };
        if (method == "POST") != post {
            return (405, json!({"error": "Wrong method"}), String::new());
        }
        let input = if post {
            match serde_json::from_slice::<Value>(body) {
                Ok(v) => v,
                Err(e) => {
                    return (
                        400,
                        json!({"error": format!("Invalid JSON. {e}")}),
                        String::new(),
                    );
                }
            }
        } else {
            Value::Null
        };
        // Room buttons start network sessions or change people, "host." ones
        // leave a room or finish a recording the DJ started, and keys reach
        // library shortcuts: Full only.
        if matches!(path, "click" | "act")
            && (input["action"] == "key"
                || input["selector"]
                    .as_str()
                    .is_some_and(|s| s.starts_with("room.") || s.starts_with("host.")))
        {
            need = Level::Full;
        }
        if level < need {
            return (
                403,
                json!({
                    "error": format!(
                        "Agent control is set to {}. Choose {} under Settings > Privacy > Agent control to allow this.",
                        level.name(),
                        need.name()
                    ),
                    "need": need,
                }),
                String::new(),
            );
        }
        if shared.stop.load(Ordering::Acquire) {
            return (
                403,
                json!({"error": "Agent access was stopped"}),
                String::new(),
            );
        }
        let num = |k: &str| query.get(k).and_then(|v| v.parse::<u64>().ok());
        let result = match path {
            "scene" | "click" | "act" | "ui" | "visuals" => {
                let mut input = input;
                if matches!(path, "ui" | "act" | "click") {
                    // The window offers every control at Full, tagged ones below.
                    input = if input.is_object() { input } else { json!({}) };
                    input["level"] = json!(level);
                }
                self.agent
                    .app_action(shared, need, path, input)
                    .map(|(mut v, kind)| {
                        if path == "visuals" && v.is_object() {
                            v["status"] = json!(self.visuals_status.lock().status());
                        }
                        (v, kind)
                    })
            }
            "room" => self
                .room_view(level >= Level::Full)
                .map(|v| (v, String::new())),
            "room/host" => self.agent_host(&input),
            "room/settings" => self.agent_room_settings(&input),
            "room/person" => self.agent_person(&input),
            "room/leave" => self.agent_leave(&input),
            "sharing" if post => self.agent_sharing_save(&input),
            "sharing" => self
                .sharing
                .lock()
                .agent_view(self)
                .map(|v| (v, String::new())),
            "playlists" if post => self.agent_lists_edit(&input),
            "playlists" => self
                .agent_lists(query.get("key").map(String::as_str))
                .map(|v| (v, String::new())),
            "dialog" if post => self.agent_answer(&input, shared),
            "dialog" => self.agent_dialog(level, shared),
            "record" => self.agent_record(&input),
            "quit" => self.agent_quit(&input),
            "access" => self.agent_access(&input, level),
            "settings" if post => self.agent_set(&input, level, shared),
            "settings" => self.agent_settings(shared),
            "state" => self.agent_state().map(|v| (v, String::new())),
            "controls" => Ok((controls(), String::new())),
            "library" => self
                .agent_library(query.get("q").map_or("", String::as_str), num("limit"))
                .map(|v| (v, String::new())),
            "events" => Ok(self.agent_events(num("after").unwrap_or(0), num("wait_ms"), shared)),
            "wait" => self.agent_wait(&input, shared),
            "do" => self.agent_do(&input),
            "load" => self.agent_load(&input),
            p => self
                .agent_track(&p["track/".len()..], query.contains_key("analysis"))
                .map(|v| (v, String::new())),
        };
        match result {
            Ok((v, summary)) => (200, v, summary),
            Err(e) => {
                let text = format!("{e}");
                let status = if text.starts_with("Too many") {
                    429
                } else if text.starts_with("Refused") {
                    403
                } else {
                    400
                };
                (status, json!({"error": format!("{e:#}")}), String::new())
            }
        }
    }

    /// Everything an agent reads. Levels are copied, never drained: they are
    /// the partial accumulation since the UI's last read, so peaks can be low.
    pub(super) fn agent_state(&self) -> Result<Value> {
        // Settings come from the planned board (what the screen shows and the
        // next audio block plays); position and playing from what sounds now.
        let (frame, board, levels, phones, rec, status, plan) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let status = s.status.lock().clone();
            let plan = s.planned();
            let live = s.live.lock();
            let rec = live.recorder.as_ref().map(|r| {
                json!({"seconds": live.mix.frame.saturating_sub(r.origin) as f64 / HZ, "failed": r.failed})
            });
            (
                live.mix.frame,
                live.mix.board,
                live.mix.levels,
                live.mix.phones,
                rec,
                status,
                plan,
            )
        };
        let stems = self.stems.view(&board);
        let channels = levels.channels();
        let songs: Vec<Value> = {
            let data = self.data.lock();
            let entries = self.lib.entries.read();
            board
                .decks
                .iter()
                .map(|d| {
                    if d.id == Id::default() {
                        return Value::Null;
                    }
                    let e = entries.get(&d.id);
                    json!({
                        "id": d.id,
                        "title": e.map(|e| e.title.as_str()),
                        "artist": e.map(|e| e.artist.as_str()),
                        "key": e.map(|e| e.key.as_str()),
                        "private": data.catalog.protected(d.id),
                    })
                })
                .collect()
        };
        let decks: Vec<Value> = board
            .decks
            .iter()
            .enumerate()
            .map(|(i, d)| {
                let p = &plan.decks[i];
                let tempo = d.ready() && d.marks.bpm > 0.;
                json!({
                    "deck": i + 1,
                    "track": songs[i],
                    "ready": d.ready(),
                    "playing": d.playing,
                    "held": d.holding,
                    "position": {"seconds": d.pos / HZ, "frames": d.pos, "length_seconds": d.length as f64 / HZ},
                    "clock": musical(d),
                    "bpm": if tempo { board.bpm(i) } else { 0. },
                    "track_bpm": d.marks.bpm,
                    "speed": if tempo { board.speed(i) } else { 0. },
                    "pitch": p.pitch,
                    "range": p.range,
                    "sync": p.sync,
                    "leader": p.sync.then_some(p.leader + 1),
                    "master": plan.tempo_master == Some(i),
                    "key_lock": p.lock,
                    "key_shift": d.semitones(),
                    "loop": d.looping().then(|| json!({"in": d.loop_in / HZ, "out": d.loop_out / HZ})),
                    "mixer": {
                        "trim": p.trim, "high": p.high, "mid": p.mid, "low": p.low,
                        "color": p.color, "fader": p.fader, "assign": p.assign,
                        "part_eq": p.part_eq, "headphone_cue": phones.cue.get(i),
                    },
                    "parts": {"drums": p.parts & 1 != 0, "vocal": p.parts & 2 != 0, "inst": selecta_engine::parts::overlaps(p.parts,4),"bass":selecta_engine::parts::overlaps(p.parts,8),"other":selecta_engine::parts::overlaps(p.parts,16)},
                    "stems": stems["decks"][i],
                    "drop": tempo.then(|| json!({
                        "seconds": board.until_drop(i).map(|f| f / HZ),
                        "bars": (d.marks.drop - d.pos) / (4. * beat(d.marks.bpm)),
                    })),
                    "level": channels.get(i),
                    "owner": d.owner,
                })
            })
            .collect();
        Ok(json!({
            "frame": frame,
            "seconds": frame as f64 / HZ,
            "decks": decks,
            "crossfader": plan.cross,
            "master": plan.master,
            "color_fx": plan.fx.name(),
            "beat_fx": {
                "effect": plan.beat_fx.name(),
                "target": plan.beat_fx.destination(),
                "beats": plan.beat_fx.beats(),
                "depth": plan.beat_fx.depth,
                "on": plan.beat_fx.on,
            },
            "output": plan.output,
            "headphones": phones,
            "levels": {"master": levels.master, "phones": levels.phones, "note": "Partial peaks since the screen last read them"},
            "recording": rec,
            "microphone": self.audio.mic_view(),
            "room": {"role": status.role, "online": status.online, "shared": status.group.is_some()},
            "health": self.health.report(),
            "visuals": self.visuals_status.lock().status(),
            "agent": {"level": self.agent.level()},
        }))
    }

    fn agent_library(&self, q: &str, limit: Option<u64>) -> Result<Value> {
        let limit = limit.unwrap_or(25).clamp(1, 200) as usize;
        let terms: Vec<String> = q.split_whitespace().map(str::to_lowercase).collect();
        let rows: Vec<Entry> = self
            .lib
            .list()
            .into_iter()
            .filter(|e| {
                let hay = format!("{} {} {}", e.title, e.artist, e.key).to_lowercase();
                terms.iter().all(|t| hay.contains(t.as_str()))
            })
            .take(limit)
            .collect();
        let data = self.data.lock();
        let tracks: Vec<Value> = rows
            .iter()
            .map(|e| {
                json!({
                    "id": e.id, "title": e.title, "artist": e.artist, "key": e.key,
                    "bpm": (e.tagged || e.has_grid).then_some(e.marks.bpm),
                    "has_grid": e.has_grid,
                    "private": data.catalog.protected(e.id),
                })
            })
            .collect();
        Ok(json!({ "tracks": tracks }))
    }

    /// One track: row, marks, cues. With `?analysis`, also the measured grid
    /// and cue suggestions, only for a track loaded on a deck, and without
    /// saving anything (the `analysis` command may adopt a grid; this never does).
    fn agent_track(&self, id: &str, analysis: bool) -> Result<Value> {
        let id: Id =
            serde_json::from_value(Value::String(id.into())).context("Unknown track id")?;
        let e = self.lib.lookup(id)?;
        let (hot, local, imported, private) = {
            let data = self.data.lock();
            let c = &data.catalog;
            let notes = c.local.get(&id);
            let hidden = |key: &str| notes.is_some_and(|n| n.hidden.contains(key));
            (
                (0..16)
                    .filter_map(|s| c.point(id, s).cloned())
                    .collect::<Vec<_>>(),
                notes.map(|n| n.cues.clone()).unwrap_or_default(),
                c.imported_cues(id)
                    .into_iter()
                    .filter(|q| !hidden(&q.key))
                    .collect::<Vec<_>>(),
                c.protected(id),
            )
        };
        let mut out = json!({
            "id": id, "title": e.title, "artist": e.artist, "key": e.key,
            "tagged": e.tagged, "has_grid": e.has_grid, "private": private,
            "marks": e.marks,
            "cues": {"hot": hot, "local": local, "imported": imported},
        });
        if analysis {
            let loaded = {
                let mode = self.mode.lock();
                let s = mode.session()?;
                let live = s.live.lock();
                live.mix
                    .board
                    .decks
                    .iter()
                    .position(|d| d.id == id && d.ready())
                    .and_then(|i| Some((live.mix.clips[i].clone()?, live.mix.board.decks[i].marks)))
            };
            out["analysis"] = match loaded {
                Some((clip, marks)) if clip.id == id && !clip.data.is_empty() => {
                    let draft = self.lib.measure(&clip);
                    let (basis, inputs) = {
                        let data = self.data.lock();
                        (
                            selecta_desk::catalog::cue_basis(
                                marks,
                                &e,
                                data.catalog.local.get(&id),
                                false,
                            ),
                            data.catalog.phrase_inputs(id),
                        )
                    };
                    selecta_desk::catalog::analysis(&clip, marks, basis, draft, inputs)
                }
                _ => json!({"error": "Load this track on a deck to measure it"}),
            };
        }
        Ok(out)
    }

    fn agent_events(&self, after: u64, wait: Option<u64>, shared: &Shared) -> (Value, String) {
        let until = Instant::now() + Duration::from_millis(wait.unwrap_or(0).min(30_000));
        let mut log = self.agent.log.lock();
        loop {
            let fresh: Vec<Event> = log
                .ring
                .iter()
                .filter(|e| e.seq > after)
                .take(256)
                .cloned()
                .collect();
            let now = Instant::now();
            if !fresh.is_empty() || now >= until || shared.stop.load(Ordering::Acquire) {
                let oldest = log.ring.front().map_or(log.seq + 1, |e| e.seq);
                let summary = format!("{} events", fresh.len());
                return (
                    json!({"events": fresh, "last": log.seq, "missed": after + 1 < oldest && after < log.seq}),
                    summary,
                );
            }
            self.agent
                .wake
                .wait_for(&mut log, (until - now).min(Duration::from_millis(250)));
        }
    }

    fn agent_wait(&self, v: &Value, shared: &Shared) -> Result<(Value, String)> {
        let timeout = v["timeout_ms"].as_u64().unwrap_or(10_000);
        ensure!(timeout <= 60_000, "timeout_ms is at most 60000");
        let (kind, arg) = v["until"]
            .as_object()
            .and_then(|o| o.iter().next())
            .context("Send {\"until\": {\"deck_ready\": {\"deck\": 1}}, \"timeout_ms\": 5000}")?;
        ensure!(
            matches!(
                kind.as_str(),
                "deck_ready" | "deck_at" | "stems_ready" | "frame"
            ),
            "until is one of deck_ready, deck_at, stems_ready, frame"
        );
        let deck = arg["deck"].as_u64().map(|n| n as usize);
        ensure!(
            kind == "frame" || deck.is_some_and(|n| n >= 1),
            "Missing deck (1-based)"
        );
        let i = deck.unwrap_or(1) - 1;
        let start = Instant::now();
        loop {
            let (frame, board, plan) = {
                let mode = self.mode.lock();
                let live = mode.session()?.live.lock();
                (live.mix.frame, live.mix.board, live.mix.forecast().2)
            };
            let d = *board.decks.get(i).context("Unknown deck")?;
            let clock = musical(&d);
            let reached = |key: &str, have: Value| {
                arg[key]
                    .as_f64()
                    .is_some_and(|want| have.as_f64().is_some_and(|h| h >= want))
            };
            let met = match kind.as_str() {
                // A load just accepted is in the plan before it is on the
                // deck: the track it replaces must not count as ready.
                "deck_ready" => d.ready() && (plan.decks[i].id, plan.decks[i].rev) == (d.id, d.rev),
                "deck_at" => {
                    ensure!(
                        ["bar", "beat", "pos"].iter().any(|k| arg[k].is_number()),
                        "deck_at needs bar, beat or pos"
                    );
                    reached("bar", clock["bar"].clone())
                        || reached("beat", clock["beats"].clone())
                        || reached("pos", json!(d.pos / HZ))
                }
                "stems_ready" => {
                    let s = &self.stems.view(&board)["decks"][i];
                    s["ready"].as_array().is_some_and(|r| !r.is_empty()) && s["preparing"] == false
                }
                _ => arg.as_u64().is_some_and(|n| frame >= n),
            };
            let waited = start.elapsed().as_millis() as u64;
            if met || waited >= timeout || shared.stop.load(Ordering::Acquire) {
                return Ok((
                    json!({
                        "met": met,
                        "waited_ms": waited,
                        "frame": frame,
                        "deck": {"deck": i + 1, "ready": d.ready(), "playing": d.playing, "seconds": d.pos / HZ, "clock": clock},
                    }),
                    format!("{kind} {}", if met { "met" } else { "timeout" }),
                ));
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    /// Run one action as the UI would, marked as the agent's for the flash.
    fn agent_act(self: &Arc<Self>, request: Value) -> Result<Value> {
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                ACTING.set(false);
            }
        }
        ACTING.set(true);
        let _reset = Reset;
        let computers = request["cmd"] == "computers";
        let mut answer = self.dispatch(request)?;
        // A pairing code is for the DJ's eyes only.
        if computers && let Some(offer) = answer["offer"].as_object_mut() {
            offer.remove("code");
        }
        Ok(answer)
    }

    fn agent_do(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        let actions = v["actions"]
            .as_array()
            .context("Send {\"actions\": [...]}")?;
        ensure!(!actions.is_empty(), "No actions");
        ensure!(
            actions.len() <= ACTIONS,
            "Too many actions: at most {ACTIONS} per request"
        );
        let tint = match v["tint"].as_str() {
            Some(t) => {
                ensure!(tint_ok(t), "tint must look like #rrggbb");
                Some(t)
            }
            None => None,
        };
        let level = self.agent.level();
        // Parse and check everything first: refuse the whole request on a
        // refusal, a bad field or a change the engine would reject.
        enum Plan {
            Change(Box<Change>),
            Named(Value, Option<String>),
        }
        let (mut trial, role) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let role = s.status.lock().role;
            (s.planned(), role)
        };
        let mut plans = vec![];
        for (n, a) in actions.iter().enumerate() {
            let fail = |e: anyhow::Error| anyhow!("Action {}: {e:#}. Nothing was done.", n + 1);
            if let Some(cmd) = a["cmd"].as_str() {
                let request = named(cmd, a, level).map_err(fail)?;
                let side = a["side"].as_u64().map(|s| s as usize);
                let target = match (cmd, a["op"].as_str(), side) {
                    ("phones", Some("cue"), Some(i)) if i < 26 => {
                        Some(format!("{}.cue", (b'a' + i as u8) as char))
                    }
                    ("phones", Some("master"), _) => Some("mix.mastercue".into()),
                    ("phones", Some("blend"), _) => Some("mix.blend".into()),
                    ("midi_view", _, Some(i)) if i < 26 => {
                        Some(format!("{}.quantize", (b'a' + i as u8) as char))
                    }
                    _ => None,
                };
                plans.push(Plan::Named(request, target));
                continue;
            }
            let mut m: Change = serde_json::from_value(a.clone())
                .map_err(|e| fail(anyhow!("not an engine change ({e})")))?;
            m.input = InputSource::Unknown;
            if let Some(why) = not_for_agents(m.op, level) {
                return Err(fail(anyhow!("{:?} {why}", m.op)));
            }
            ensure!(m.side < trial.decks.len(), "Action {}: unknown deck", n + 1);
            if m.op != Op::Select && m.id == Id::default() {
                m = m.on(&trial.decks[m.side]);
            }
            if m.replaces_partner() && m.partner.is_none() {
                m = m.paired(&trial.decks[m.partner_side()]);
            }
            let mut probe = m;
            if m.op == Op::Select {
                probe.rev = trial.decks[m.side].rev + 1;
                if probe.marks.is_none() {
                    probe.marks = Some(self.lib.lookup(m.id).map_err(fail)?.marks);
                }
            }
            trial.apply(role, probe).map_err(fail)?;
            plans.push(Plan::Change(Box::new(m)));
        }
        // Apply in order through the UI's own path; stop at the first failure.
        let sequence = || -> Result<u64> {
            let mode = self.mode.lock();
            let live = mode.session()?.live.lock();
            Ok(live.mix.accepted_sequence())
        };
        let before = sequence()?;
        let mut results = vec![];
        let mut ops = vec![];
        let mut failed = false;
        let mut changed = 0;
        for plan in &plans {
            if failed {
                results.push(json!({"accepted": false, "error": "Not attempted"}));
                continue;
            }
            let (outcome, target) = match plan {
                Plan::Change(m) => {
                    ops.push(format!("{:?}", m.op));
                    (
                        self.agent_act(json!({"cmd": "control", "change": m})),
                        flash_target(m.op, m.side, m.value),
                    )
                }
                Plan::Named(r, t) => {
                    ops.push(r["cmd"].as_str().unwrap_or_default().to_owned());
                    (self.agent_act(r.clone()), t.clone())
                }
            };
            match outcome {
                Ok(answer) => {
                    self.agent.flash(target, tint);
                    changed += usize::from(matches!(plan, Plan::Change(_)));
                    results.push(json!({"accepted": true, "value": answer}));
                }
                Err(e) => {
                    failed = true;
                    results.push(json!({"accepted": false, "error": format!("{e:#}")}));
                }
            }
        }
        // The coordinator queues accepted changes on its own thread. Read
        // back once they are all in the plan (or after a second).
        let from = Instant::now();
        while sequence()? < before + changed as u64 && from.elapsed() < Duration::from_secs(1) {
            thread::sleep(Duration::from_millis(2));
        }
        // Other DJs' moves count in that number too, and the room clock has
        // the last word on an eject: wait for the deck itself.
        let kept = |m: &Change, board: &Board| {
            m.op == Op::Unload && (board.decks[m.side].id, board.decks[m.side].rev) == (m.id, m.rev)
        };
        while from.elapsed() < Duration::from_secs(2) {
            let board = self.mode.lock().session()?.planned();
            if !plans.iter().zip(&results).any(|(plan, result)| {
                result["accepted"] == true && matches!(plan, Plan::Change(m) if kept(m, &board))
            }) {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let (board, phones) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let phones = s.live.lock().mix.phones;
            (s.planned(), phones)
        };
        for (plan, result) in plans.iter().zip(&mut results) {
            if result["accepted"] != true {
                continue;
            }
            if let Plan::Change(m) = plan
                && kept(m, &board)
            {
                failed = true;
                *result = json!({"accepted": false, "error": "The room has not ejected this deck. Read /state before retrying"});
                continue;
            }
            result["value"] = match plan {
                Plan::Change(m) => readback(m, &board),
                Plan::Named(r, _) => match r["cmd"].as_str() {
                    Some("phones") => json!(phones),
                    Some("midi_view") => json!(self.pads.lock().quant),
                    Some("dual") => json!(self.pads.lock().dual),
                    // The feed address carries its token.
                    Some("obs") => {
                        let mut x = result["value"].take();
                        if let Some(o) = x.as_object_mut() {
                            o.remove("url");
                        }
                        x
                    }
                    // Any other command answers for itself.
                    _ => result["value"].take(),
                },
            };
        }
        Ok((
            json!({"ok": !failed, "results": results}),
            format!("{} actions: {}", plans.len(), ops.join(", ")),
        ))
    }

    fn agent_load(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        let id: Id = field(v, "id")?;
        let (side, before) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let decks = s.planned().decks;
            let count = decks.len();
            let side = match v["deck"].as_u64() {
                Some(n) => {
                    ensure!(
                        n >= 1 && (n as usize) <= count,
                        "Choose a deck from 1 to {count}"
                    );
                    n as usize - 1
                }
                None => self.first_free_deck(s)?.0,
            };
            (side, decks[side].rev)
        };
        let mut m = Change::new(side, Op::Select, 0.);
        m.id = id;
        m.empty_only = v["deck"].is_null();
        self.agent_act(json!({"cmd": "control", "change": m}))?;
        // The selection is numbered and queued; it reaches the plan shortly.
        // The deck may already hold this track: only a new revision counts.
        let until = Instant::now() + Duration::from_secs(2);
        let d = loop {
            let d = self.mode.lock().session()?.planned().decks[side];
            if (d.id == id && d.rev != before) || Instant::now() > until {
                break d;
            }
            thread::sleep(Duration::from_millis(5));
        };
        ensure!(
            d.id == id && d.rev != before,
            "The deck changed before the track loaded"
        );
        self.agent.flash(
            flash_target(Op::Select, side, 0.),
            v["tint"].as_str().filter(|t| tint_ok(t)),
        );
        Ok((
            json!({"deck": side + 1, "rev": d.rev, "ready": d.ready()}),
            format!("deck {}", side + 1),
        ))
    }
}

#[cfg(test)]
pub(super) mod tests;
