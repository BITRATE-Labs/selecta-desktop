//! Trouble worth a line on the screen: what is wrong, the likely cause and
//! one thing to do. Quiet while all is well. The rules run here once a
//! second, not in the window, because a stuttering window can't report itself.
use super::*;
use selecta_room::stage::InterruptionKind;
use std::{
    sync::atomic::AtomicU32,
    thread,
    time::{Duration, Instant},
};
mod meter;
mod usage;
use meter::{Meter, percent};
use usage::Usage;

// ponytail: judgement, not yet tuned on a slow laptop. The five-minute log
// line below is what to tune them with.
/// Share of a block's own time that filling it takes. At 1 it is late.
const LOAD_HIGH: f32 = 0.7;
const LOAD_CALM: f32 = 0.55;
/// The device went this long without asking for sound.
const SILENT_MS: u64 = 200;
const BEHIND_MS: u64 = 1000;
/// Sound the room held back within one second, in frames.
const HELD: u64 = 480;
const ROOM_JOIN: u64 = 30;
const ROOM_MEMORY: u64 = 180;
const DISK_LOW: u64 = 60;
const DISK_SERIOUS: u64 = 10;
const BACKLOG: u64 = 2 * RATE as u64;
const MEMORY_LOW: u64 = 500;
const CPU_BUSY: f32 = 0.85;
/// Frames over 50 ms in one of the window's 10-second reports.
const FRAMES_LATE: u32 = 20;
const LOG_EVERY: u32 = 300;

/// Most urgent first. The screen names only the first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Kind {
    SoundDrop,
    RoomBehind,
    SoundClose,
    DiskSlow,
    Disk,
    RoomLink,
    Memory,
    Battery,
    PowerSaver,
    Window,
}
use Kind::*;
const KINDS: [Kind; 10] = [
    SoundDrop, RoomBehind, SoundClose, DiskSlow, Disk, RoomLink, Memory, Battery, PowerSaver,
    Window,
];
impl Kind {
    fn text(self) -> &'static str {
        match self {
            SoundDrop => "Sound may be cutting out",
            RoomBehind => "This PC can’t keep up with the room",
            SoundClose => "Sound close to cutting out",
            DiskSlow => "Recording drive is too slow",
            Disk => "Recording drive is nearly full",
            RoomLink => "Room sound is arriving late",
            Memory => "Memory is nearly full",
            Battery => "Battery is low",
            PowerSaver => "Windows is saving power",
            Window => "Only the window is slow",
        }
    }
    /// Seconds in a row before it shows, and quiet seconds before it goes.
    fn patience(self) -> (u32, u32) {
        match self {
            SoundDrop => (1, 30),
            RoomBehind => (1, 30),
            SoundClose => (1, 20),
            DiskSlow => (1, 10),
            Disk => (1, 1),
            RoomLink => (1, ROOM_MEMORY as u32),
            Memory => (30, 30),
            Battery | PowerSaver => (5, 5),
            Window => (1, 30),
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Power {
    battery: bool,
    saver: bool,
    charge: Option<u8>,
}
/// Everything the rules read, once a second.
#[derive(Clone, Default)]
struct Numbers {
    /// What the meter shows: sound load now and its recent worst, in percent.
    meter: [u16; 2],
    playing: usize,
    beat: audio::Beat,
    online: bool,
    leading: bool,
    behind_ms: u64,
    /// There and back, and the room's buffer, in milliseconds.
    room: Option<[f64; 2]>,
    /// Frames of silence while a deck played, since joining.
    held: u64,
    incident: Option<(InterruptionKind, u64)>,
    recording: bool,
    minutes: Option<u64>,
    backlog: u64,
    free_mb: Option<u64>,
    total_mb: Option<u64>,
    power: Power,
    /// The whole computer, and this process without its web view.
    cpu: f32,
    own: f32,
    /// Selecta with its web view and helpers: a share of the computer, and MB.
    selecta: Option<(f32, u64)>,
    late: u32,
    /// Slow reports in a row.
    slow: u32,
}

#[derive(Clone, Serialize)]
struct Item {
    kind: Kind,
    serious: bool,
    text: &'static str,
    /// Milliseconds since 1970.
    since: u64,
    /// What was measured, and its name.
    reading: (&'static str, String),
    #[serde(skip_serializing_if = "Option::is_none")]
    cause: Option<&'static str>,
    #[serde(rename = "do")]
    action: &'static str,
}
#[derive(Clone, Copy, Default)]
struct State {
    bad: u32,
    calm: u32,
    since: Option<(u64, u64)>,
    count: u32,
    last: u64,
}
#[derive(Default)]
struct Memories {
    second: u64,
    states: [State; KINDS.len()],
    device: usize,
    grace: u8,
    /// The last ten seconds, newest last.
    loads: VecDeque<f32>,
    drops: VecDeque<bool>,
    overloads: u64,
    online_at: Option<u64>,
    held: u64,
    incident: Option<(InterruptionKind, u64)>,
    holds: VecDeque<u64>,
    /// Seconds behind the room in a row.
    behind: u32,
    /// While playing, since the last regular log line.
    played: u32,
    sum: f32,
    worst: f32,
    dropped: u32,
    late: u32,
    furthest: u64,
}
impl Memories {
    fn worst(&self) -> f32 {
        self.loads.iter().copied().fold(0., f32::max)
    }
    /// One second. Returns what to show and what to log.
    fn judge(&mut self, n: &Numbers, at: u64) -> (Vec<Item>, Vec<String>) {
        self.second += 1;
        let now = self.second;
        let b = &n.beat;
        let playing = n.playing > 0 && b.running;
        if b.device != self.device {
            // An output that just opened starts unevenly.
            self.device = b.device;
            self.grace = 2;
            self.overloads = b.overloads;
            self.loads.clear();
            self.drops.clear();
        }
        let count = playing && self.grace == 0;
        self.grace = self.grace.saturating_sub(1);
        let load = if count { b.load } else { 0. };
        let drop = count && (load >= 1. || b.gap_ms >= SILENT_MS || b.overloads > self.overloads);
        self.overloads = b.overloads;
        self.loads.push_back(load);
        self.drops.push_back(drop);
        if self.loads.len() > 10 {
            self.loads.pop_front();
            self.drops.pop_front();
        }

        // A rejoin or a new room counts from zero.
        let joined = match (n.online, self.online_at) {
            (true, None) => *self.online_at.insert(now),
            (true, Some(at)) => at,
            _ => {
                self.online_at = None;
                now
            }
        };
        let held = n.held.saturating_sub(self.held);
        self.held = n.held;
        let incident = n.incident.filter(|_| n.incident != self.incident);
        self.incident = n.incident;
        let lost = matches!(
            incident,
            Some((InterruptionKind::Link | InterruptionKind::ClockPaused, _))
        );
        // Silence this computer made itself is not the connection's fault.
        let waited = held >= HELD && !drop && now - joined >= ROOM_JOIN;
        if (lost || waited) && self.holds.back().is_none_or(|t| now - t >= 5) {
            self.holds.push_back(now);
        }
        self.holds.retain(|t| now - t < ROOM_MEMORY);
        self.behind = if n.behind_ms > BEHIND_MS {
            self.behind + 1
        } else {
            0
        };
        let fell = matches!(incident, Some((InterruptionKind::OutputBehind, _)));

        // Between sets nobody needs to hear about the battery.
        let on = playing || n.online;
        let charge = n.power.charge.unwrap_or(100);
        let left = n.minutes.filter(|_| n.recording);
        let mut log = vec![];
        for (kind, state) in KINDS.into_iter().zip(&mut self.states) {
            let (bad, calm) = match kind {
                SoundDrop => (self.drops.iter().filter(|x| **x).count() >= 2, !drop),
                SoundClose => (
                    self.loads.iter().filter(|x| **x >= LOAD_HIGH).count() >= 3,
                    load < LOAD_CALM,
                ),
                RoomBehind => (self.behind >= 3 || fell, n.behind_ms < BEHIND_MS / 4),
                RoomLink => (self.holds.len() >= 2, self.holds.back() != Some(&now)),
                DiskSlow => (n.backlog >= BACKLOG, n.backlog < BACKLOG / 4),
                Disk => (
                    left.is_some_and(|m| m < DISK_LOW),
                    left.is_none_or(|m| m > DISK_LOW + 15),
                ),
                Memory => (
                    on && n.free_mb.is_some_and(|m| m < MEMORY_LOW),
                    n.free_mb.is_none_or(|m| m > MEMORY_LOW + 300),
                ),
                Battery => (
                    on && n.power.battery && charge <= 20,
                    !n.power.battery || charge >= 25,
                ),
                PowerSaver => (on && n.power.saver, !n.power.saver),
                Window => (playing && n.slow >= 2, n.late < FRAMES_LATE / 4),
            };
            state.bad = if bad { state.bad + 1 } else { 0 };
            state.calm = if calm { state.calm + 1 } else { 0 };
            let (raise, clear) = kind.patience();
            let name = json!(kind);
            let name = name.as_str().unwrap_or_default();
            match state.since {
                None if state.bad >= raise => {
                    state.since = Some((now, at));
                    state.count += 1;
                    state.last = at;
                    log.push(format!("health: {name} raised"));
                }
                Some((from, _)) if state.calm >= clear => {
                    state.since = None;
                    log.push(format!("health: {name} cleared after {} s", now - from));
                }
                _ => {}
            }
        }
        if log.iter().any(|l| l.ends_with("raised")) {
            log.push(self.numbers(n));
        }

        if playing {
            self.played += 1;
            self.sum += load;
            self.worst = self.worst.max(load);
            self.dropped += u32::from(drop);
            self.furthest = self.furthest.max(n.behind_ms);
            if self.played >= LOG_EVERY {
                log.push(format!(
                    "health: 5 min of play, load usually {:.0}% worst {:.0}%, late in {} s, window late {}, behind {} ms",
                    self.sum / self.played as f32 * 100.,
                    self.worst * 100.,
                    self.dropped,
                    self.late,
                    self.furthest
                ));
                (self.played, self.sum, self.worst) = (0, 0., 0.);
                (self.dropped, self.late, self.furthest) = (0, 0, 0);
            }
        }
        (self.items(n), log)
    }
    fn numbers(&self, n: &Numbers) -> String {
        let b = &n.beat;
        format!(
            "health: load worst {:.0}%, block {} {}, gap {} ms, overloads {}, saver {}, battery {}, cpu {:.0}% Selecta {:.0}%, free {} MB, playing {}, behind {} ms, window late {}",
            self.worst() * 100.,
            b.block,
            if b.asio { "ASIO" } else { "Windows" },
            b.gap_ms,
            b.overloads,
            if n.power.saver { "on" } else { "off" },
            match n.power.charge {
                Some(c) if n.power.battery => format!("{c}%"),
                _ => "not in use".into(),
            },
            n.cpu * 100.,
            n.own * 100.,
            n.free_mb.unwrap_or_default(),
            n.playing,
            n.behind_ms,
            n.late
        )
    }
    fn items(&self, n: &Numbers) -> Vec<Item> {
        let on = |k: Kind| self.states[k as usize].since.is_some();
        // The likely cause of slow work on this computer, and what helps.
        let cause = if n.power.saver {
            Some((
                "Windows is saving power",
                "Plug in, or turn off energy saver",
            ))
        } else if n.power.battery {
            Some(("Running on battery", "Plug in"))
        } else if n.free_mb.is_some_and(|m| m < MEMORY_LOW) {
            Some(("Memory is nearly full", "Close a browser or a game"))
        } else if n.cpu > CPU_BUSY {
            Some(("The processor is busy", "Close other programs"))
        } else {
            None
        };
        let slow = |other| {
            let (why, action) = cause.unwrap_or(("Not known", other));
            (Some(why), action)
        };
        let sound = on(SoundDrop) || on(SoundClose);
        let shown = |k: Kind| {
            on(k)
                && match k {
                    SoundClose => !on(SoundDrop),
                    // Already the cause of a worse line, or beside the point.
                    PowerSaver => !sound && !on(RoomBehind) && !on(Battery) && !on(Window),
                    Window => !sound,
                    _ => true,
                }
        };
        KINDS
            .into_iter()
            .filter(|k| shown(*k))
            .map(|kind| {
                let charge = || match n.power.charge {
                    Some(c) => ("Battery", format!("{c}%")),
                    None => ("Power", "Energy saver is on".into()),
                };
                let (reading, (cause, action)) = match kind {
                    SoundDrop | SoundClose => (
                        (
                            "Sound load",
                            format!(
                                "{}%, worst {}%. Sound cuts out at 100%",
                                n.meter[0], n.meter[1]
                            ),
                        ),
                        slow(if n.beat.asio {
                            "Choose a larger buffer in Audio"
                        } else {
                            "Close other programs"
                        }),
                    ),
                    RoomBehind => (
                        (
                            "Behind the room",
                            format!("{:.1} s", n.behind_ms as f64 / 1000.),
                        ),
                        slow(if n.leading {
                            "Close other programs, or let another DJ lead"
                        } else {
                            "Close other programs"
                        }),
                    ),
                    DiskSlow => (
                        (
                            "Waiting to be saved",
                            format!("{:.0} s. Nothing is lost yet", n.backlog as f64 / HZ),
                        ),
                        (None, "Keep Selecta open. Stop large copies"),
                    ),
                    Disk => (
                        (
                            "Space left",
                            match n.minutes {
                                Some(m) => format!("{m} min of recording"),
                                None => "Not known".into(),
                            },
                        ),
                        (None, "Free some space on that drive"),
                    ),
                    RoomLink => (
                        (
                            "Interruptions",
                            format!("{} in the last 3 min", self.holds.len()),
                        ),
                        (
                            Some("The connection between you and the room"),
                            "Use a cable, and stop uploads and downloads",
                        ),
                    ),
                    Memory => (
                        ("Free memory", format!("{} MB", n.free_mb.unwrap_or(0))),
                        (None, "Close a browser or a game"),
                    ),
                    Battery => (charge(), (None, "Plug in")),
                    PowerSaver => (charge(), (None, "Plug in, or turn off energy saver")),
                    Window => (
                        (
                            "Late frames",
                            format!("{} in 10 s. Sound is on time", n.late),
                        ),
                        slow("Close Stage and visuals"),
                    ),
                };
                Item {
                    kind,
                    serious: matches!(kind, SoundDrop | RoomBehind)
                        || kind == Disk && n.minutes.is_some_and(|m| m < DISK_SERIOUS),
                    text: kind.text(),
                    since: self.states[kind as usize].since.map_or(0, |s| s.1),
                    reading,
                    cause,
                    action,
                }
            })
            .collect()
    }
    fn earlier(&self) -> Value {
        KINDS
            .into_iter()
            .zip(&self.states)
            .filter(|(_, s)| s.count > 0)
            .map(|(k, s)| json!({"kind": k, "text": k.text(), "count": s.count, "last": s.last}))
            .collect()
    }
}

#[derive(Default)]
struct Shown {
    memories: Memories,
    numbers: Numbers,
    items: Vec<Item>,
    /// Idle, total and own processor time at the last reading.
    clock: [u64; 3],
    /// The window's last report: when, how many late frames, slow in a row.
    window: Option<(Instant, u32, u32)>,
    /// What the output did since the last second's check.
    beat: audio::Beat,
    meter: Meter,
    /// The last check found a recording open in review.
    review: bool,
    /// The last time someone read the report, and Selecta's use then.
    asked: Option<Instant>,
    usage: Option<Usage>,
}
impl Shown {
    /// After a gap nothing from before it counts: the next seconds are read
    /// as if the output had just opened.
    fn restart(&mut self) {
        self.beat = Default::default();
        self.memories.device = 0;
        self.meter = Default::default();
    }
}
#[derive(Default)]
pub(super) struct Health(
    Mutex<Shown>,
    /// The meter, load now and recent worst, for the window to read at any
    /// moment without waiting.
    AtomicU32,
);
const SILENT: u32 = u32::MAX;
impl Health {
    /// The window counted frames over 50 ms for ten seconds. It sends nothing
    /// when there were none.
    pub fn window(&self, v: &Value) {
        let late = v["late"].as_u64().unwrap_or(0).min(10_000) as u32;
        let mut s = self.0.lock();
        let before = s.window.filter(|w| w.0.elapsed() < WINDOW_AGE);
        let slow = match before {
            _ if late < FRAMES_LATE => 0,
            Some((.., slow)) => slow + 1,
            None => 1,
        };
        s.window = Some((Instant::now(), late, slow));
        s.memories.late += late;
    }
    /// For the window: only while something is wrong.
    pub fn view(&self) -> Option<Value> {
        let s = self.0.lock();
        (!s.items.is_empty()).then(|| json!(s.items))
    }
    /// Four times a second: the output's latest numbers, for the meter and
    /// the next check.
    fn listen(&self, b: audio::Beat) {
        let mut s = self.0.lock();
        let shown = s.meter.read(&b);
        self.1.store(
            shown.map_or(SILENT, |[now, worst]| {
                u32::from(now) << 16 | u32::from(worst)
            }),
            Ordering::Relaxed,
        );
        let so_far = std::mem::take(&mut s.beat);
        s.beat = if so_far.device == b.device {
            audio::Beat {
                load: b.load.max(so_far.load),
                gap_ms: b.gap_ms.max(so_far.gap_ms),
                ..b
            }
        } else {
            b
        };
    }
    /// For the bottom bar: sound load now and its recent worst, in percent.
    /// None while the output is stopped.
    pub fn meter(&self) -> Option<[u16; 2]> {
        match self.1.load(Ordering::Relaxed) {
            SILENT => None,
            v => Some([(v >> 16) as u16, v as u16]),
        }
    }
    /// For the Performance panel, agents and Diagnostics.
    pub fn report(&self) -> Value {
        let mut s = self.0.lock();
        s.asked = Some(Instant::now());
        let n = &s.numbers;
        let [load, worst] = s.meter.shown();
        let history = s.meter.history();
        json!({
            "items": s.items,
            "earlier": s.memories.earlier(),
            "numbers": {
                "sound_running": n.beat.running,
                "sound_load": load,
                "sound_worst": worst,
                "sound_worst_5min": history.iter().max(),
                "sound_history": history,
                "playing": n.playing,
                "room_delay_ms": n.room.map(|r| r[0].round()),
                "room_buffer_ms": n.room.map(|r| r[1].round()),
                "behind_ms": n.behind_ms,
                "record_minutes": n.minutes,
                "free_mb": n.free_mb,
                "total_mb": n.total_mb,
                "selecta_mb": n.selecta.map(|x| x.1),
                "selecta_cpu": n.selecta.map(|x| percent(x.0)),
                "on_battery": n.power.battery,
                "charge": n.power.charge,
                "saving_power": n.power.saver,
                "cpu": percent(n.cpu),
                "window_late": n.late,
            },
        })
    }
}
/// Only sleep keeps the quarter-second reading away for so long.
const SLEPT: Duration = Duration::from_secs(30);
const WINDOW_AGE: Duration = Duration::from_secs(15);
/// How long after the last look Selecta's own use is still measured.
const LOOKING: Duration = Duration::from_secs(5);

impl Desk {
    pub(super) fn watch_health(self: &Arc<Self>) -> Result<()> {
        let weak = Arc::downgrade(self);
        thread::Builder::new()
            .name("health".into())
            .spawn(move || {
                for read in 1u64.. {
                    let began = Instant::now();
                    thread::sleep(meter::EVERY);
                    let Some(desk) = weak.upgrade() else { break };
                    if began.elapsed() > SLEPT {
                        desk.health.0.lock().restart();
                    }
                    desk.health.listen(desk.audio.beat());
                    if read.is_multiple_of(4) {
                        desk.check_health();
                    }
                }
            })?;
        Ok(())
    }
    pub fn window_frames(&self, v: &Value) {
        self.health.window(v);
    }
    /// For the window's fast reading.
    pub fn sound_load(&self) -> Option<[u16; 2]> {
        self.health.meter()
    }
    fn check_health(&self) {
        let numbers = self.health_numbers();
        let looking = self.health.0.lock().asked;
        let used = looking
            .filter(|t| t.elapsed() < LOOKING)
            .and_then(|_| usage::usage());
        let mut s = self.health.0.lock();
        let s = &mut *s;
        let Some(mut n) = numbers else {
            // A review plays a finished recording. Nothing is at stake.
            s.items.clear();
            s.memories.states.iter_mut().for_each(|x| x.since = None);
            // Once: the meter goes on while the recording plays.
            if !std::mem::replace(&mut s.review, true) {
                s.restart();
            }
            s.beat = Default::default();
            return;
        };
        s.review = false;
        n.beat = std::mem::take(&mut s.beat);
        n.meter = s.meter.shown();
        let clock = processor();
        let spent = [0, 1, 2].map(|i| clock[i].saturating_sub(s.clock[i]) as f32);
        if s.clock[1] > 0 && spent[1] > 0. {
            n.cpu = 1. - spent[0] / spent[1];
            n.own = spent[2] / spent[1];
            if let (Some(now), Some(before)) = (&used, &s.usage) {
                n.selecta = Some((now.since(before) as f32 / spent[1], now.bytes >> 20));
            }
        }
        s.clock = clock;
        s.usage = used;
        if let Some((_, late, slow)) = s.window.filter(|w| w.0.elapsed() < WINDOW_AGE) {
            (n.late, n.slow) = (late, slow);
        }
        let at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        let (items, log) = s.memories.judge(&n, at);
        s.items = items;
        s.numbers = n;
        log.iter().for_each(|l| crate::logs::line(l));
    }
    fn health_numbers(&self) -> Option<Numbers> {
        let memory = preload::memory();
        let mut n = Numbers {
            free_mb: memory.map(|m| m[0] >> 20),
            total_mb: memory.map(|m| m[1] >> 20),
            power: power(),
            ..Default::default()
        };
        let recorder = {
            let mode = self.mode.lock();
            let s = mode.session().ok()?;
            {
                let room = s.status.lock();
                if let Some(g) = &room.group {
                    n.online = room.online;
                    n.room = room.online.then_some([room.rtt_ms, room.lead_ms]);
                    n.leading = g.timing.leader == Some(room.role);
                    n.behind_ms = g.behind_ms;
                    n.held = g.during_play;
                    n.incident = g.interruption.map(|i| (i.kind, i.frame));
                }
            }
            let live = s.live.lock();
            n.playing = live.mix.board.decks.iter().filter(|d| d.playing).count();
            live.recorder
                .as_ref()
                .map(|r| (r.root.clone(), r.automatic, r.replay, r.wav, r.backlog()))
        };
        if let Some((root, automatic, replay, wav, backlog)) = recorder {
            n.recording = true;
            n.backlog = backlog;
            n.minutes = root
                .parent()
                .and_then(|dir| self.recordings.free_in(dir))
                .and_then(|free| takes::minutes_left(free, automatic, replay, wav));
        }
        Some(n)
    }
}

#[cfg(windows)]
fn power() -> Power {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut s = SYSTEM_POWER_STATUS::default();
    // SAFETY: one writable struct.
    if unsafe { GetSystemPowerStatus(&mut s) } == 0 {
        return Power::default();
    }
    Power {
        // 1 is mains and 255 unknown.
        battery: s.ACLineStatus == 0,
        saver: s.SystemStatusFlag == 1,
        charge: (s.BatteryLifePercent <= 100).then_some(s.BatteryLifePercent),
    }
}
#[cfg(windows)]
fn ticks(t: windows_sys::Win32::Foundation::FILETIME) -> u64 {
    u64::from(t.dwHighDateTime) << 32 | u64::from(t.dwLowDateTime)
}
/// Idle, total and this process's processor time since each began.
#[cfg(windows)]
fn processor() -> [u64; 3] {
    use windows_sys::Win32::{
        Foundation::FILETIME,
        System::Threading::{GetCurrentProcess, GetProcessTimes, GetSystemTimes},
    };
    let mut t = [FILETIME::default(); 7];
    let [idle, kernel, user, made, ended, own_kernel, own_user] = &mut t;
    // SAFETY: seven writable values, and this process's own handle.
    let ok = unsafe {
        GetSystemTimes(idle, kernel, user) != 0
            && GetProcessTimes(GetCurrentProcess(), made, ended, own_kernel, own_user) != 0
    };
    if !ok {
        return [0; 3];
    }
    let [idle, kernel, user, _, _, own_kernel, own_user] = t.map(ticks);
    // Windows counts idle time as kernel time.
    [idle, kernel + user, own_kernel + own_user]
}
#[cfg(not(windows))]
fn power() -> Power {
    Power::default()
}
#[cfg(not(windows))]
fn processor() -> [u64; 3] {
    [0; 3]
}

#[cfg(test)]
mod tests;
