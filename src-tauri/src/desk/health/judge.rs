//! Observe one second at a time and keep the warning and recovery windows separate.
use super::*;

impl State {
    fn observe(&mut self, kind: Kind, bad: bool, calm: bool, now: u64, at: u64) -> Option<String> {
        self.bad = if bad { self.bad + 1 } else { 0 };
        self.calm = if calm { self.calm + 1 } else { 0 };
        let (raise, clear) = kind.patience();
        let name = json!(kind);
        let name = name.as_str().unwrap_or_default();
        match self.since {
            None if self.bad >= raise => {
                self.since = Some((now, at));
                self.count += 1;
                self.last = at;
                return Some(format!("health: {name} raised"));
            }
            Some((from, _)) if self.calm >= clear => {
                self.since = None;
                return Some(format!("health: {name} cleared after {} s", now - from));
            }
            _ => {}
        }
        None
    }
}

fn cause(n: &Numbers) -> Option<Cause> {
    if n.sending {
        Some(("A track is being sent", "Wait until the track is sent"))
    } else if n.room.is_some_and(|r| r[0] > FAR) {
        Some((
            "The connection is slow",
            "Use a cable, and stop uploads and downloads",
        ))
    } else {
        (n.cpu > CPU_BUSY).then_some(BUSY)
    }
}

fn low_battery(n: &Numbers, on: bool) -> (bool, bool) {
    let charge = n.power.charge.unwrap_or(100);
    (
        on && n.power.battery && charge <= 20,
        !n.power.battery || charge >= 25,
    )
}

fn low_memory(n: &Numbers, on: bool) -> (bool, bool) {
    (
        on && n.free_mb.is_some_and(|m| m < n.memory_low()),
        n.free_mb.is_none_or(|m| m > n.memory_low() + 300),
    )
}

impl Memories {
    fn sample_output(&mut self, n: &Numbers, playing: bool) -> (f32, bool) {
        let b = &n.beat;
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
        // Sound the room confirmed in time and this computer left out. After a
        // silence of the connection it is not the computer's fault.
        let skipped = n.skipped > self.skipped && n.held.saturating_sub(self.held) < HELD;
        self.skipped = n.skipped;
        let drop = count
            && (load >= 1. || b.gap_ms >= SILENT_MS || b.overloads > self.overloads || skipped);
        self.overloads = b.overloads;
        self.loads.push_back(load);
        self.drops.push_back(drop);
        if self.loads.len() > 10 {
            self.loads.pop_front();
            self.drops.pop_front();
        }
        (load, drop)
    }

    fn sample_room(&mut self, n: &Numbers, drop: bool) -> bool {
        let now = self.second;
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
            self.held_by = cause(n);
        }
        self.holds.retain(|t| now - t < ROOM_MEMORY);
        self.behind = if n.behind_ms > BEHIND_MS {
            self.behind + 1
        } else {
            0
        };
        matches!(incident, Some((InterruptionKind::OutputBehind, _)))
    }

    fn condition(
        &self,
        kind: Kind,
        n: &Numbers,
        playing: bool,
        drop: bool,
        fell: bool,
    ) -> (bool, bool) {
        let now = self.second;
        // Between sets nobody needs to hear about the battery.
        let on = playing || n.online && !n.alone;
        let left = n.minutes.filter(|_| n.recording);
        // Single spikes neither raise the warning nor keep it up.
        let often = |limit| self.loads.iter().filter(|x| **x >= limit).count() >= 3;
        match kind {
            SoundDrop => (self.drops.iter().filter(|x| **x).count() >= 2, !drop),
            SoundClose => (often(LOAD_HIGH), !often(LOAD_CALM)),
            RoomBehind => (self.behind >= 3 || fell, n.behind_ms < BEHIND_MS / 4),
            RoomLink => (self.holds.len() >= 2, self.holds.back() != Some(&now)),
            DiskSlow => (n.backlog >= BACKLOG, n.backlog < BACKLOG / 4),
            Disk => (
                left.is_some_and(|m| m < DISK_LOW),
                left.is_none_or(|m| m > DISK_LOW + 15),
            ),
            Memory => low_memory(n, on),
            Battery => low_battery(n, on),
            PowerSaver => (on && n.power.saver, !n.power.saver),
            Window => (playing && n.slow >= 2, n.late < FRAMES_LATE / 4),
        }
    }

    fn track_play(&mut self, n: &Numbers, load: f32, drop: bool, log: &mut Vec<String>) {
        self.played += 1;
        self.sum += load;
        self.worst = self.worst.max(load);
        self.dropped += u32::from(drop);
        self.furthest = self.furthest.max(n.behind_ms);
        if self.played >= LOG_EVERY {
            log.push(format!(
                    "health: 5 min of play, load usually {:.0}% worst {:.0}%, late in {} s, window late {}, behind {} ms, free {} MB, Selecta {} of {} MB in memory",
                    self.sum / self.played as f32 * 100.,
                    self.worst * 100.,
                    self.dropped,
                    self.late,
                    self.furthest,
                    n.free_mb.unwrap_or_default(),
                    n.own_mb[0],
                    n.own_mb[1]
                ));
            (self.played, self.sum, self.worst) = (0, 0., 0.);
            (self.dropped, self.late, self.furthest) = (0, 0, 0);
        }
    }

    /// One second. Returns what to show and what to log.
    pub(super) fn judge(&mut self, n: &Numbers, at: u64) -> (Vec<Item>, Vec<String>) {
        self.second += 1;
        let now = self.second;
        let b = &n.beat;
        let playing = n.playing > 0 && b.running;
        let (load, drop) = self.sample_output(n, playing);
        let fell = self.sample_room(n, drop);
        let mut log = vec![];
        for (i, kind) in KINDS.into_iter().enumerate() {
            let (bad, calm) = self.condition(kind, n, playing, drop, fell);
            if let Some(line) = self.states[i].observe(kind, bad, calm, now, at) {
                log.push(line);
            }
        }
        if log.iter().any(|l| l.ends_with("raised")) {
            log.push(self.numbers(n));
        }

        if playing {
            self.track_play(n, load, drop, &mut log);
        }
        (self.items(n), log)
    }
}
