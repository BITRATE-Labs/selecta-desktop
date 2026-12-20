//! Per-load intentions travel with the exact edit. Every client and replay
//! resolves them against the same state at the time audio becomes ready.
use super::*;

#[derive(Clone, Copy, Default, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct LoadOptions {
    pub sync: bool,
    pub lock: bool,
}
impl LoadOptions {
    pub fn empty(&self) -> bool {
        *self == Self::default()
    }
}

impl Deck {
    pub fn follows(&self, side: usize) -> bool {
        self.sync && self.leader != side
    }
    pub(super) fn effective_pitch(&self) -> f64 {
        self.held_bpm
            .map_or(self.pitch, |tempo| (tempo / self.marks.bpm - 1.) * 100.)
    }
    fn in_range(&self, target: f64) -> bool {
        (target - self.marks.bpm).abs() <= self.marks.bpm * self.range / 100. + 1e-8
    }
    fn hold(&mut self, bpm: f64) {
        // Releasing sync or promoting a follower must never change the mix.
        // A non-native tempo can no longer truthfully show a locked zero.
        if (bpm - self.marks.bpm).abs() > 1e-8 {
            self.tempo_lock = false;
        }
        self.held_bpm =
            ((self.marks.bpm * (1. + self.pitch / 100.) - bpm).abs() > 1e-8).then_some(bpm);
    }
    pub(super) fn pitch_input(&mut self, value: f64) {
        if self.tempo_lock {
            return;
        }
        let next = value.clamp(-self.range, self.range);
        let target = self.effective_pitch();
        // Retain the accepted tempo across a handoff until the physical fader
        // catches up. A deliberate reset always returns to the original tempo.
        if (next - target).abs() <= 0.01 || (next - target) * (self.pitch - target) <= 0. {
            self.held_bpm = None;
        }
        self.pitch = next;
    }
}

impl Board {
    pub fn channel_gain(&self, i: usize) -> f32 {
        let d = &self.decks[i];
        d.fader * (1. + (self.cross * f32::from(d.assign)).min(0.))
    }
    fn live_tempo(&self, i: usize) -> bool {
        let d = &self.decks[i];
        d.ready()
            && d.playing
            && !d.holding
            && !d.key_preview
            && d.trim > 0.
            && d.parts != 0
            && self.channel_gain(i) > 0.
    }
    pub(super) fn live_mask(&self) -> u8 {
        (0..DECKS).fold(0, |mask, i| mask | (u8::from(self.live_tempo(i)) << i))
    }
    pub(super) fn mask(&self, f: impl Fn(usize, &Deck) -> bool) -> u8 {
        (0..DECKS).fold(0, |mask, i| mask | (u8::from(f(i, &self.decks[i])) << i))
    }
    /// Sync on this deck, or a follower takes its beat from it.
    pub(super) fn holds_phase(&self, i: usize) -> bool {
        self.decks[i].sync || self.mask(|j, d| d.follows(j) && d.leader == i) != 0
    }
    /// None for independent decks, otherwise whether either side is looping.
    pub(super) fn follower_loop(&self, i: usize) -> Option<bool> {
        let d = &self.decks[i];
        d.follows(i)
            .then(|| d.looping() || self.decks[d.leader].looping())
    }
    pub(super) fn jog_mask(&self) -> u8 {
        (0..DECKS).fold(0, |mask, i| {
            mask | (u8::from(self.decks[i].jog.moving()) << i)
        })
    }
    pub fn clock_deck(&self) -> Option<usize> {
        let active = |&i: &usize| {
            let d = &self.decks[i];
            d.playing && d.ready() && !d.jog.moving() && !d.holding && self.speed(i) > 0.
        };
        self.tempo_master
            .filter(active)
            .or_else(|| (0..DECKS).find(|&i| active(&i) && self.live_tempo(i)))
            .or_else(|| (0..DECKS).find(active))
    }
    fn next_source(&self, old: usize, live_only: bool) -> Option<usize> {
        (0..DECKS)
            .filter(|&i| i != old && self.decks[i].ready() && (!live_only || self.live_tempo(i)))
            .max_by_key(|&i| {
                let d = &self.decks[i];
                (
                    self.live_tempo(i),
                    d.sync && d.leader == old,
                    !d.jog.moving(),
                    !d.holding,
                    (self.channel_gain(i) * 1000.) as u16,
                    std::cmp::Reverse(i),
                )
            })
    }
    /// Grid provenance travels with the selected edit. Old events without
    /// provenance keep their original clock behavior during replay.
    fn check_sync(&self, i: usize, source: usize) -> Result<()> {
        let d = &self.decks[i];
        let reference = &self.decks[source];
        for j in [i, source] {
            ensure!(
                self.decks[j].has_grid != Some(false),
                "Deck {} has no beat grid. Set the first beat in Grid & cues and save it.",
                j + 1
            );
        }
        let target = reference.own_bpm();
        ensure!(
            i == source || d.has_grid.is_none() || d.in_range(target),
            "Sync off. {:.2} BPM to {:.2} BPM exceeds ±{}%. Widen the tempo range first.",
            d.marks.bpm,
            target,
            d.range
        );
        Ok(())
    }
    /// Report a rejected automatic join through the same notice channel as
    /// a rejected button press. Only control workers format the notice.
    pub fn sync_notice(&self, before: &Board, i: usize) -> Option<String> {
        let old = before.decks[i];
        let d = self.decks[i];
        if !old.sync || d.sync || !d.ready() || old.rev != d.rev {
            return None;
        }
        let source = if old.explicit_sync {
            old.leader
        } else {
            self.tempo_master?
        };
        self.check_sync(i, source).err().map(|e| e.to_string())
    }
    pub(super) fn release_incompatible(&mut self, previous: [f64; DECKS]) {
        for (i, tempo) in previous.into_iter().enumerate() {
            let d = &self.decks[i];
            if d.follows(i)
                && (d.has_grid == Some(false)
                    || self.decks[d.leader].has_grid == Some(false)
                    || (d.has_grid.is_some() && !d.in_range(self.bpm(i))))
            {
                let d = &mut self.decks[i];
                d.hold(tempo);
                d.sync = false;
                d.explicit_sync = false;
            }
        }
    }
    /// Make exactly one deck the default source. A promoted follower keeps
    /// its playing tempo. A manually matched deck keeps its own tempo.
    fn promote(&mut self, next: usize) {
        let old = self.tempo_master.replace(next);
        if old == Some(next) {
            return;
        }
        let bpm = self.bpm(next);
        let previous = std::array::from_fn::<_, DECKS, _>(|i| self.bpm(i));
        let new = &mut self.decks[next];
        new.hold(bpm);
        new.leader = next;
        new.explicit_sync = false;
        for (i, d) in self.decks.iter_mut().enumerate() {
            if i != next && d.sync && d.ready() && !d.explicit_sync {
                d.leader = next;
            }
        }
        // A named source which now follows the master may not form a chain.
        for i in 0..DECKS {
            let leader = self.decks[i].leader;
            if self.decks[i].follows(i) && self.decks[leader].follows(leader) {
                self.decks[i].leader = next;
                self.decks[i].explicit_sync = false;
            }
        }
        self.release_incompatible(previous);
    }
    pub(super) fn loaded(&mut self, i: usize) {
        let source = *self.tempo_master.get_or_insert(i);
        if self.decks[i].sync && self.check_sync(i, source).is_err() {
            self.decks[i].sync = false;
        }
        let d = &mut self.decks[i];
        if d.sync || source == i {
            d.leader = source;
        }
    }
    pub(super) fn replacing(&mut self, i: usize) {
        // A source can be unloaded with parked followers. Protect those
        // decks from inheriting the tempo of an unrelated new selection.
        let tempo = self.bpm(i);
        if self.tempo_master == Some(i) {
            if let Some(next) = self.next_source(i, false) {
                self.promote(next);
            } else {
                self.tempo_master = None;
            }
        }
        for (j, d) in self.decks.iter_mut().enumerate() {
            if j != i && d.sync && d.leader == i {
                d.hold(tempo);
                d.sync = false;
                d.explicit_sync = false;
                d.leader = j ^ 1;
            }
        }
    }
    pub(super) fn choose_master(&mut self, i: usize, on: bool) -> Result<()> {
        if on {
            self.promote(i);
        } else if self.tempo_master == Some(i)
            && let Some(j) = self.next_source(i, false)
        {
            self.promote(j);
        }
        Ok(())
    }
    pub(super) fn set_sync(&mut self, m: Change) -> Result<()> {
        let i = m.side;
        if m.value == 0. {
            let tempo = self.bpm(i);
            let d = &mut self.decks[i];
            if d.follows(i) {
                d.hold(tempo);
            }
            d.sync = false;
            d.explicit_sync = false;
            return Ok(());
        }
        let master = self.tempo_master.unwrap_or(i);
        let source = if m.value == 1. {
            master
        } else {
            ensure!(
                m.value.fract() == 0. && (2.0..(DECKS + 2) as f64).contains(&m.value),
                "Choose a loaded tempo source"
            );
            (m.value - 2.) as usize
        };
        let reference = self.decks[source];
        ensure!(
            reference.ready() && m.source_rev.is_none_or(|r| r == reference.rev),
            "The tempo source changed. Choose it again"
        );
        ensure!(
            !reference.follows(source),
            "Choose the master or an independent deck"
        );
        ensure!(
            i != source || master == i,
            "Only the master can set its own tempo while synced"
        );
        self.check_sync(i, source)?;
        if i != source {
            ensure!(
                !(0..DECKS).any(|j| j != i && self.decks[j].sync && self.decks[j].leader == i),
                "This deck sets the tempo. Change Master first"
            );
        }
        if self.tempo_master.is_none() || master == i && source != i {
            self.promote(source);
        }
        let d = &mut self.decks[i];
        d.sync = true;
        d.leader = source;
        d.explicit_sync = self.tempo_master != Some(source);
        Ok(())
    }
    /// Align the nearest beat without moving a master, skipping a stopped
    /// deck's cue or causing a second Play. The loop interval is half-open.
    pub(super) fn align_after(&mut self, changed: u8, marker: Option<usize>) {
        if changed == 0 {
            return;
        }
        for i in 0..DECKS {
            let d = &self.decks[i];
            if self.tempo_master == Some(i)
                || !d.follows(i)
                || changed & ((1 << i) | (1 << d.leader)) == 0
            {
                continue;
            }
            let source = &self.decks[d.leader];
            let eligible = |deck: &Deck| {
                deck.ready()
                    && deck.playing
                    && !deck.holding
                    && !deck.key_preview
                    && !deck.jog.moving()
            };
            if !eligible(d) || !eligible(source) {
                continue;
            }
            let step = beat(d.marks.bpm);
            let phase = (source.pos - source.marks.grid) / beat(source.marks.bpm);
            let delta = phase - (d.pos - d.marks.grid) / step;
            let correction = (delta - delta.round()) * step;
            if correction.abs() < 1e-6 {
                continue;
            }
            let (start, end) = if d.looping() {
                (d.loop_in, d.loop_out)
            } else {
                (0., d.length as f64)
            };
            if marker == Some(i) {
                // Start at the matching phase just before the attack. Never
                // wrap past the mark if the file has no room for a lead-in.
                let before = if correction > 0. {
                    correction - step
                } else {
                    correction
                };
                self.decks[i].pos = (d.pos + before).max(start);
                continue;
            }
            let target = d.pos + correction;
            if let Some(p) = [target, target + step, target - step]
                .into_iter()
                .find(|p| (start..end).contains(p))
            {
                self.decks[i].pos = p;
            }
        }
    }
    pub(super) fn auto_master(&mut self, was_live: u8) {
        let Some(old) = self.tempo_master else {
            return;
        };
        let live = self.live_mask();
        if live != 0
            && live != was_live
            && live & (1 << old) == 0
            && let Some(next) = self.next_source(old, true)
        {
            self.promote(next);
        }
    }
    pub(super) fn complete_motion(&mut self, moving: u8, was_live: u8) {
        self.auto_master(was_live);
        if moving != 0 {
            let released = moving & !self.jog_mask();
            if released == 0 {
                return;
            }
            // The hand may be on any deck. Resolve the clock first, then
            // bring all playing followers back to that clock in one pass.
            // An independent pair keeps its own explicitly chosen source.
            let mut clocks = 0_u8;
            for (i, d) in self.decks.iter().enumerate() {
                if released & (1 << i) == 0 || !d.playing || d.holding || d.key_preview {
                    continue;
                }
                let source = if d.follows(i) { d.leader } else { i };
                clocks |= 1 << source;
            }
            self.align_after(clocks, None);
        }
    }
    /// An expired jog lease must land at the same frame whatever block size
    /// the audio driver, replay or room clock uses.
    pub(super) fn motion_span(&self, limit: u64) -> u64 {
        let mut span = limit;
        for (i, d) in self.decks.iter().enumerate() {
            if d.jog.frames != 0 {
                span = span.min(u64::from(d.jog.frames));
            }
            if d.playing && !d.jog.moving() && !d.looping() && self.base_speed(i) > 0. {
                span = span.min(
                    ((d.length as f64 - d.pos) / self.base_speed(i))
                        .ceil()
                        .max(1.) as u64,
                );
            }
        }
        span
    }
}
