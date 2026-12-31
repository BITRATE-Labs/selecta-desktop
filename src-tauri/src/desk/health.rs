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
mod judge;
mod meter;
mod usage;
use meter::{Meter, percent};

// ponytail: judgement, not yet tuned on a slow laptop. The five-minute log
// line below is what to tune them with.
/// Share of a block's own time that filling it takes. At 1 it is late.
const LOAD_HIGH: f32 = 0.7;
const LOAD_CALM: f32 = 0.55;
/// The device went this long without asking for sound.
const SILENT_MS: u64 = 120;
const BEHIND_MS: u64 = 1000;
/// Sound the room held back within one second, in frames.
const HELD: u64 = 480;
const ROOM_JOIN: u64 = 30;
const ROOM_MEMORY: u64 = 180;
const DISK_LOW: u64 = 60;
const DISK_SERIOUS: u64 = 10;
const BACKLOG: u64 = 2 * RATE as u64;
/// Free memory below a twenty-fourth of this computer's, within these limits.
/// The sound broke at about 150 MB, and the last gigabytes go in seconds.
const MEMORY_LOW: [u64; 2] = [500, 4000];
const CPU_BUSY: f32 = 0.85;
const BUSY: Cause = ("The processor is busy", "Close other programs");
/// Milliseconds there and back. A room within reach takes half of it.
const FAR: f64 = 150.;
/// Frames over 50 ms in one of the window's 10-second reports.
const FRAMES_LATE: u32 = 20;
const LOG_EVERY: u32 = 300;

/// What makes this happen, and what to do about it.
type Cause = (&'static str, &'static str);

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
            Window => "Window is slow",
        }
    }
    /// Seconds in a row before it shows, and quiet seconds before it goes.
    fn patience(self) -> (u32, u32) {
        match self {
            SoundDrop => (1, 30),
            RoomBehind => (1, 30),
            // Eight more pass before the high ones are out of the window.
            SoundClose => (1, 13),
            DiskSlow => (1, 10),
            Disk => (1, 1),
            RoomLink => (1, ROOM_MEMORY as u32),
            Memory => (3, 30),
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
    /// The Stage page is open somewhere.
    stage: bool,
    beat: audio::Beat,
    online: bool,
    /// Nobody else is in the room.
    alone: bool,
    leading: bool,
    behind_ms: u64,
    /// There and back, and the room's buffer, in milliseconds.
    room: Option<[f64; 2]>,
    /// The room is sending somebody a track.
    sending: bool,
    /// Frames of silence while a deck played, since joining.
    held: u64,
    /// Frames of the room's sound left out here to catch up, since joining.
    skipped: u64,
    incident: Option<(InterruptionKind, u64)>,
    recording: bool,
    minutes: Option<u64>,
    backlog: u64,
    free_mb: Option<u64>,
    total_mb: Option<u64>,
    /// This process: what is in memory now, and all it has asked for.
    own_mb: [u64; 2],
    power: Power,
    /// The whole computer, and this process without its web view.
    cpu: f32,
    own: f32,
    late: u32,
    /// Slow reports in a row.
    slow: u32,
}
impl Numbers {
    fn memory_low(&self) -> u64 {
        let [least, most] = MEMORY_LOW;
        self.total_mb
            .map_or(least, |all| (all / 24).clamp(least, most))
    }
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
    #[serde(rename = "do", skip_serializing_if = "Option::is_none")]
    action: Option<&'static str>,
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
    skipped: u64,
    incident: Option<(InterruptionKind, u64)>,
    holds: VecDeque<u64>,
    /// What this computer could measure at the last of them.
    held_by: Option<Cause>,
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
    fn numbers(&self, n: &Numbers) -> String {
        let b = &n.beat;
        format!(
            "health: load worst {:.0}%, block {} {}, gap {} ms, overloads {}, saver {}, battery {}, cpu {:.0}% Selecta {:.0}%, free {} MB, Selecta {} of {} MB in memory, playing {}, behind {} ms, window late {}",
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
            n.own_mb[0],
            n.own_mb[1],
            n.playing,
            n.behind_ms,
            n.late
        )
    }
    fn items(&self, n: &Numbers) -> Vec<Item> {
        let on = |k: Kind| self.states[k as usize].since.is_some();
        // A computer without a battery has nothing to plug in.
        let unsave = if n.power.battery {
            "Plug in, or turn off energy saver"
        } else {
            "Turn off energy saver"
        };
        // The likely cause of slow work on this computer, and what helps.
        let cause = if n.power.saver {
            Some(("Windows is saving power", unsave))
        } else if n.power.battery {
            Some(("Running on battery", "Plug in"))
        } else if n.free_mb.is_some_and(|m| m < n.memory_low()) {
            Some(("Memory is nearly full", "Close a browser or a game"))
        } else if n.cpu > CPU_BUSY {
            Some(BUSY)
        } else {
            None
        };
        let told = |(why, action)| (Some(why), Some(action));
        let slow = |other| cause.map_or((None, Some(other)), told);
        let sound = on(SoundDrop) || on(SoundClose);
        let shown = |k: Kind| {
            on(k)
                && match k {
                    SoundClose => !on(SoundDrop),
                    // Already the cause of a worse line, or beside the point.
                    PowerSaver => !sound && !on(RoomBehind) && !on(Battery) && !on(Window),
                    // Only while there is something to do about it. The log and
                    // the list of earlier warnings keep the rest.
                    Window => !sound && (cause.is_some() || n.stage),
                    _ => true,
                }
        };
        KINDS
            .into_iter()
            .filter(|k| shown(*k))
            .map(|kind| {
                let charge = || match n.power.charge {
                    Some(c) => ("Battery", format!("{c}%")),
                    None => ("Power", "Energy saver on".into()),
                };
                let (reading, (cause, action)) = match kind {
                    SoundDrop | SoundClose => (
                        ("Load", format!("{}%, worst {}%", n.meter[0], n.meter[1])),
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
                            format!("{:.0} s", n.backlog as f64 / HZ),
                        ),
                        (None, Some("Keep Selecta open. Stop large copies")),
                    ),
                    Disk => (
                        (
                            "Space left",
                            match n.minutes {
                                Some(m) => format!("{m} min of recording"),
                                None => "Not known".into(),
                            },
                        ),
                        (None, Some("Free some space on that drive")),
                    ),
                    RoomLink => (
                        (
                            "Interruptions",
                            format!("{} in the last 3 min", self.holds.len()),
                        ),
                        self.held_by.map_or((None, None), told),
                    ),
                    Memory => (
                        ("Free memory", format!("{} MB", n.free_mb.unwrap_or(0))),
                        (None, Some("Close a browser or a game")),
                    ),
                    Battery => (charge(), (None, Some("Plug in"))),
                    PowerSaver => (charge(), (None, Some(unsave))),
                    Window => (
                        ("Late frames", format!("{} in 10 s", n.late)),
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
    /// Only diagnostic and agent reports ask the background check to sample.
    asked: Option<Instant>,
    usage: usage::Samples,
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
    /// While the screen warns that the sound cuts out or is close to it.
    pub fn strained(&self) -> bool {
        let states = &self.0.lock().memories.states;
        [SoundDrop, SoundClose]
            .iter()
            .any(|k| states[*k as usize].since.is_some())
    }
    /// The process list can take milliseconds. Keep the meter and health checks
    /// free to run while the blocking request worker reads it.
    fn sample_usage(&self, read: impl FnOnce() -> Option<(usage::Usage, u64)>) {
        if !self.0.lock().usage.begin(Instant::now()) {
            return;
        }
        let sample = read();
        self.0.lock().usage.finish(Instant::now(), sample);
    }

    /// The Load panel requests each reading itself. Closing it leaves no timer here.
    pub fn performance(&self) -> Value {
        self.sample_usage(usage::sample);
        Self::snapshot(&self.0.lock())
    }

    /// Agents and Diagnostics can read the latest values without waiting for a scan.
    pub fn report(&self) -> Value {
        let mut s = self.0.lock();
        s.asked = Some(Instant::now());
        Self::snapshot(&s)
    }

    fn snapshot(s: &Shown) -> Value {
        let selecta = s.usage.reading(Instant::now());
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
                "selecta_mb": selecta.mb,
                "selecta_cpu": selecta.cpu,
                "selecta_sampling": selecta.sampling,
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
/// Keep diagnostic and agent reports populated briefly after a request.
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
        self.check_stream();
        let numbers = self.health_numbers();
        let looking = self.health.0.lock().asked;
        if looking.is_some_and(|t| t.elapsed() < LOOKING) {
            self.health.sample_usage(usage::sample);
        }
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
        }
        s.clock = clock;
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
            own_mb: own_memory().map(|b| b >> 20),
            power: power(),
            stage: self.stage.lock().as_ref().is_some_and(|s| s.clients() > 0),
            ..Default::default()
        };
        let recorder = {
            let mode = self.mode.lock();
            let s = mode.session().ok()?;
            {
                let room = s.status.lock();
                if let Some(g) = &room.group {
                    n.online = room.online;
                    n.alone = !room.with_people();
                    n.room = room.online.then_some([room.rtt_ms, room.lead_ms]);
                    n.sending = !g.transfers.is_empty();
                    n.leading = g.timing.leader == Some(room.role);
                    n.behind_ms = g.behind_ms;
                    n.held = g.during_play;
                    n.skipped = g.recovered;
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
/// What this process has in memory, and all it has asked for, in bytes.
#[cfg(windows)]
fn own_memory() -> [u64; 2] {
    use windows_sys::Win32::System::{
        ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
        Threading::GetCurrentProcess,
    };
    let mut m = PROCESS_MEMORY_COUNTERS::default();
    let size = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    // SAFETY: one writable struct of the size given, and a pseudo handle.
    unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut m, size) };
    [m.WorkingSetSize as u64, m.PagefileUsage as u64]
}
#[cfg(not(windows))]
fn own_memory() -> [u64; 2] {
    [0; 2]
}
#[cfg(windows)]
fn ticks(t: windows_sys::Win32::Foundation::FILETIME) -> u64 {
    u64::from(t.dwHighDateTime) << 32 | u64::from(t.dwLowDateTime)
}
#[cfg(windows)]
fn processor() -> [u64; 3] {
    // SAFETY: the pseudo handle belongs to this process and needs no close.
    times(unsafe { windows_sys::Win32::System::Threading::GetCurrentProcess() })
}

/// Read the already-open worker without walking the process tree.
#[cfg(windows)]
pub(super) fn worker_times(child: &std::process::Child) -> [u64; 3] {
    use std::os::windows::io::AsRawHandle;
    times(child.as_raw_handle())
}
#[cfg(not(windows))]
pub(super) fn worker_times(_: &std::process::Child) -> [u64; 3] {
    [0; 3]
}

/// Idle, total and the selected process's processor time since each began.
#[cfg(windows)]
fn times(handle: windows_sys::Win32::Foundation::HANDLE) -> [u64; 3] {
    use windows_sys::Win32::{
        Foundation::FILETIME,
        System::Threading::{GetProcessTimes, GetSystemTimes},
    };
    let mut t = [FILETIME::default(); 7];
    let [idle, kernel, user, made, ended, own_kernel, own_user] = &mut t;
    // SAFETY: seven writable values. Both callers keep the handle alive until return.
    let ok = unsafe {
        GetSystemTimes(idle, kernel, user) != 0
            && GetProcessTimes(handle, made, ended, own_kernel, own_user) != 0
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
