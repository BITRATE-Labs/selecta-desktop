//! Per-load intentions travel with the exact edit. Every client and replay
//! resolves them against the same state at the time audio becomes ready.
use super::*;

#[derive(Clone, Copy, Default, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct LoadOptions {
    pub sync: bool,
    pub lock: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub match_loudness: bool,
}
impl LoadOptions {
    pub fn empty(&self) -> bool {
        *self == Self::default()
    }
}

/// 87 and 174 BPM are the same beat counted differently. How often the tempo
/// doubles, when it is within 10%: a fader at 6% and tracks 4% apart. 105 under
/// 174 is 21% away from half, so it is other music. src/smart-snap.ts repeats it.
fn doubling(ratio: f64) -> Option<i8> {
    let n = ratio.log2().round();
    (n.abs() <= 2. && (ratio / 2_f64.powi(n as i32) - 1.).abs() <= 0.1).then_some(n as i8)
}

/// A deck that plays goes back to its own tempo in 300 ms, 10 ms at a time.
/// A step at once is heard as a jump, above all with Key Lock off.
pub(super) const RETURN: u32 = 14_400;
const RETURN_STEP: u32 = 480;

// A grid crossing between output samples belongs to this frame.
fn phase_wait(offset: f64, step: f64, speed: f64) -> Result<u64> {
    if speed <= 0. || (0.0..=speed + 1e-6).contains(&offset) {
        return Ok(0);
    }
    let frames = (-offset).rem_euclid(step) / speed;
    // A fraction of a millionth of a frame is phase arithmetic noise.
    let wait = (frames - 1e-6).ceil() as u64;
    ensure!(
        wait <= 4 * u64::from(RATE),
        "The beat is over four seconds away. Raise the tempo"
    );
    Ok(wait)
}

impl Deck {
    /// Beats of this deck on one beat of its leader.
    pub(super) fn count(&self) -> f64 {
        2_f64.powi(self.doubling.into())
    }
    // Compare the inputs to beat phase across an edit, regardless of which
    // control, linked deck or client produced it.
    pub(super) fn phase_state(&self, i: usize) -> (f64, f64, f64, Option<usize>, bool, bool) {
        (
            self.pos,
            self.marks.grid,
            self.marks.bpm,
            self.follows(i).then_some(self.leader),
            self.phase_ready(),
            self.looping(),
        )
    }
    fn running(&self) -> bool {
        self.ready() && self.playing && !self.holding && !self.key_preview
    }
    fn phase_ready(&self) -> bool {
        self.running() && !self.jog.moving()
    }
    fn phase_unit(&self, beat: f64) -> f64 {
        // Half-beat and shorter pad loops legitimately wrap inside a beat.
        // On exit the full beat becomes the common unit again.
        if self.looping() {
            let subdivisions = beat / (self.loop_out - self.loop_in);
            if subdivisions > 1. && (subdivisions - subdivisions.round()).abs() < 1e-6 {
                return 1. / subdivisions.round();
            }
        }
        1.
    }
    fn phase_correction(&self, pos: f64, source: &Deck) -> (f64, f64) {
        // One beat of the slower track, in frames of each.
        let count = self.count() / source.count();
        let own = beat(self.marks.bpm) * count.max(1.);
        let theirs = beat(source.marks.bpm) * (1. / count).max(1.);
        let unit = self.phase_unit(own).min(source.phase_unit(theirs));
        let step = own * unit;
        let phase = (source.pos - source.marks.grid) / theirs;
        let delta = phase / unit - (pos - self.marks.grid) / step;
        // Exactly halfway between two valid beats, prefer the earlier one.
        let nearest = |x: f64| x - (x + 0.5).floor();
        let mut correction = nearest(delta) * step;
        // After a jump of one beat the faster track sits between two beats of
        // the slower one. It is on the beat, so it stays there.
        let faster = unit * count.max(1. / count);
        let between = nearest(delta * faster) / faster * step;
        if faster > 1. && between.abs() < 1. {
            correction = between;
        }
        (correction, step)
    }
    pub(super) fn matched_position(&self, pos: f64, source: &Deck, before: bool) -> Option<f64> {
        let (correction, step) = self.phase_correction(pos, source);
        let bounds = if self.looping() {
            self.loop_in..self.loop_out
        } else {
            0.0..self.length as f64
        };
        if correction.abs() < 1e-6 && bounds.contains(&pos) {
            return Some(pos);
        }
        let target = pos + correction;
        [target, target + step, target - step]
            .into_iter()
            .find(|p| bounds.contains(p) && (!before || *p <= pos))
    }
    /// This deck on the beat it keeps, even while a hand is on it.
    fn on_beat(&self) -> Option<Deck> {
        let mut d = *self;
        if let Some(hand) = d.jog.hand {
            d.pos = hand.home;
            d.jog = Jog::default();
        }
        d.phase_ready().then_some(d)
    }
    /// Move a deck at rest, or the place a hand will let it return to.
    fn place(&mut self, pos: f64) {
        if let Some(hand) = &mut self.jog.hand {
            hand.home = pos;
        } else {
            self.pos = pos;
        }
    }
    fn release_sync(&mut self, tempo: f64) {
        self.hold(tempo);
        self.sync = false;
        self.explicit_sync = false;
    }
    /// Whether this press keeps the beat, also without Sync.
    pub fn keeps_beat(&self, m: &Change) -> bool {
        m.keep_beat && !self.no_tempo && self.has_grid != Some(false)
    }
    pub fn follows(&self, side: usize) -> bool {
        self.sync && self.leader != side
    }
    /// The tempo a controller's fader has to come past before it moves this
    /// deck. On the way back to the own tempo that is already zero.
    pub fn pickup_bpm(&self) -> Option<f64> {
        if self.returning != 0 {
            return Some(self.marks.bpm);
        }
        self.held_bpm
    }
    /// Tempo reset is on: this deck plays at its own tempo until a DJ turns it
    /// off, presses Sync or loads the next track.
    pub fn tempo_locked(&self, side: usize) -> bool {
        self.ready() && self.tempo_lock && !self.follows(side)
    }
    /// In earlier takes the lock stayed on through Sync and a load, and held
    /// no tempo.
    pub(super) fn old_tempo_lock(&self) -> bool {
        self.tempo_lock && self.held_bpm.is_none()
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
        self.doubling = 0;
        self.returning = 0;
        // The most a recording or a room accepts.
        let bpm = bpm.min(720.);
        // A non-native tempo can no longer truthfully show a locked zero.
        if (bpm - self.marks.bpm).abs() > 1e-8 {
            self.tempo_lock = false;
        }
        // Also when the fader already rests on this tempo: a controller's fader
        // can be somewhere else and has to pick it up first.
        let own = self.marks.bpm * (1. + self.pitch / 100.);
        self.held_bpm = Some(if (own - bpm).abs() > 1e-8 { bpm } else { own });
    }
    pub(super) fn pitch_input(&mut self, value: f64) {
        if self.tempo_lock {
            return;
        }
        let next = value.clamp(-self.range, self.range);
        // A hand on the fader ends the way back to zero.
        if std::mem::take(&mut self.returning) != 0 {
            self.held_bpm = Some(self.marks.bpm);
        }
        let target = self.effective_pitch();
        // Retain the accepted tempo across a handoff until the physical fader
        // catches up. A deliberate reset always returns to the original tempo.
        if !self.in_range(self.own_bpm()) {
            // The fader has no place for this tempo. Shift it by the same move.
            let bpm = self.marks.bpm * (1. + (target + next - self.pitch) / 100.);
            self.held_bpm = Some(bpm.clamp(0., 720.));
        } else if (next - target).abs() <= self.range / 100.
            || (next - target) * (self.pitch - target) <= 0.
        {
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
    /// Check the signal path, including a quiet part of a track. Even a
    /// slightly open channel needs confirmation before it can be replaced.
    pub fn on_master(&self, i: usize) -> bool {
        let d = &self.decks[i];
        d.playing
            && !d.holding
            && !d.key_preview
            && d.parts != 0
            && d.trim > 0.
            && self.master > 0.
            && self.channel_gain(i) > 0.
    }

    fn live_tempo(&self, i: usize) -> bool {
        let d = &self.decks[i];
        d.running() && d.trim > 0. && d.parts != 0 && self.channel_gain(i) > 0.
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
            d.playing
                && d.ready()
                && !d.no_tempo
                && !d.jog.moving()
                && !d.holding
                && self.speed(i) > 0.
        };
        self.tempo_master
            .filter(active)
            .or_else(|| (0..DECKS).find(|&i| active(&i) && self.live_tempo(i)))
            .or_else(|| (0..DECKS).find(active))
    }
    fn next_source(&self, old: usize, live_only: bool) -> Option<usize> {
        (0..DECKS)
            .filter(|&i| {
                let d = &self.decks[i];
                i != old && d.ready() && !d.no_tempo && (!live_only || self.live_tempo(i))
            })
            .max_by_key(|&i| {
                let d = &self.decks[i];
                (
                    self.live_tempo(i),
                    d.sync && d.leader == old,
                    !d.loose,
                    !d.jog.moving(),
                    !d.holding,
                    (self.channel_gain(i) * 1000.) as u16,
                    std::cmp::Reverse(i),
                )
            })
    }
    /// Decided when a deck joins or its clock or grid changes, never by a fader:
    /// the first of these tempos at about half or double the leader's counts.
    /// The tempo it plays at comes first where the mix must go on as it is.
    /// Its own BPM comes first on Sync, so a deck left at double speed returns.
    pub(super) fn recount(&mut self, i: usize, tempos: [f64; 2]) {
        let d = &self.decks[i];
        if d.follows(i) && !self.range_ends_sync {
            let source = self.effect_bpm(d.leader);
            self.decks[i].doubling = tempos
                .into_iter()
                .find_map(|tempo| doubling(tempo / source))
                .unwrap_or(0);
        }
    }
    /// Grid provenance travels with the selected edit. Old events without
    /// provenance keep their original clock behavior during replay.
    fn check_sync(&self, i: usize, source: usize) -> Result<()> {
        for j in [i, source] {
            ensure!(
                self.decks[j].has_grid != Some(false),
                "Deck {} has no beat grid. Set the first beat in Grid & cues and save it.",
                j + 1
            );
        }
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
            self.tempo_master.unwrap_or(i)
        };
        self.check_sync(i, source).err().map(|e| e.to_string())
    }
    pub(super) fn release_incompatible(&mut self, previous: [f64; DECKS]) {
        for (i, tempo) in previous.into_iter().enumerate() {
            let d = &self.decks[i];
            if d.follows(i)
                && (d.has_grid == Some(false)
                    || self.decks[d.leader].has_grid == Some(false)
                    || (self.range_ends_sync && d.has_grid.is_some() && !d.in_range(self.bpm(i))))
            {
                self.decks[i].release_sync(tempo);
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
        if new.follows(next) {
            new.hold(bpm);
        }
        new.leader = next;
        new.explicit_sync = false;
        // Nothing moves when a loose deck becomes Master. The decks it leaves
        // behind are the loose ones now.
        let loose = std::mem::take(&mut new.loose);
        for (i, d) in self.decks.iter_mut().enumerate() {
            if i != next && d.sync && d.ready() && !d.explicit_sync {
                d.leader = next;
                d.loose |= loose;
            }
        }
        // A named source which now follows the master may not form a chain.
        for i in 0..DECKS {
            let leader = self.decks[i].leader;
            if self.decks[i].follows(i) && self.decks[leader].follows(leader) {
                self.decks[i].leader = next;
                self.decks[i].explicit_sync = false;
                self.decks[i].loose |= self.decks[leader].loose;
            }
        }
        for (i, tempo) in previous.into_iter().enumerate() {
            self.recount(i, [tempo, self.decks[i].marks.bpm]);
        }
        self.release_incompatible(previous);
    }
    pub(super) fn loaded(&mut self, i: usize) {
        if self.decks[i].no_tempo {
            // It has no tempo to give, and none to match.
            self.decks[i].sync = false;
            return;
        }
        let source = *self.tempo_master.get_or_insert(i);
        if self.decks[i].sync && self.check_sync(i, source).is_err() {
            self.decks[i].sync = false;
        }
        let d = &mut self.decks[i];
        if d.sync || source == i {
            d.leader = source;
        }
        self.recount(i, [self.decks[i].marks.bpm; 2]);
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
                d.release_sync(tempo * d.count());
                d.leader = j ^ 1;
            }
        }
    }
    /// Back to the track's own tempo. A follower leaves Sync, so the decks it
    /// played with stay as they are. The decks on a source follow it back.
    /// The fader is held at zero until a controller's own comes past it.
    pub(super) fn reset_tempo(&mut self, i: usize, lock: bool) {
        let tempo = self.bpm(i);
        // A stopped source can still carry decks that play.
        let playing = self.mask(|j, d| d.playing && (j == i || d.follows(j) && d.leader == i)) != 0;
        let d = &mut self.decks[i];
        let own = d.marks.bpm;
        let changed = (tempo - own).abs() > 1e-8;
        if d.follows(i) && (changed || lock) {
            d.release_sync(tempo);
        }
        if lock {
            // Also a source, or the next Master would take it along.
            d.sync = false;
            d.explicit_sync = false;
        }
        d.pitch = 0.;
        let glides = changed && playing;
        d.held_bpm = Some(if glides { tempo } else { own });
        d.returning = if glides { RETURN } else { 0 };
        d.tempo_lock |= lock;
    }
    pub(super) fn glide_tempo(&mut self, frames: u64) {
        for (i, d) in self.decks.iter_mut().enumerate() {
            if d.returning == 0 {
                continue;
            }
            // `motion_span` ends at every step.
            d.returning = d.returning.saturating_sub(frames as u32);
            if d.follows(i) {
                d.returning = 0;
            }
            let own = d.marks.bpm;
            let steps = f64::from(d.returning / RETURN_STEP);
            if d.returning == 0 {
                d.held_bpm = Some(own);
            } else if d.returning % RETURN_STEP == 0
                && let Some(bpm) = &mut d.held_bpm
            {
                *bpm = own + (*bpm - own) * steps / (steps + 1.);
            }
        }
    }
    pub(super) fn choose_master(&mut self, i: usize, on: bool) -> Result<()> {
        if on {
            ensure!(!self.decks[i].no_tempo, "Deck {} has no BPM yet", i + 1);
            // Where it is now is the beat, also while a hand still holds it.
            if std::mem::take(&mut self.decks[i].loose) {
                self.decks[i].jog.hand = None;
            }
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
        let tempo = self.bpm(i);
        if self.tempo_master.is_none() || master == i && source != i {
            self.promote(source);
        }
        let beat = self.beat(source);
        // Choose half or double time before moving the playhead. A correction
        // in the old count can leave the deck a whole beat away.
        let d = &mut self.decks[i];
        d.tempo_lock = d.old_tempo_lock();
        d.sync = true;
        d.leader = source;
        d.explicit_sync = self.tempo_master != Some(source);
        let own = d.marks.bpm;
        self.recount(i, [own, tempo]);
        let d = &mut self.decks[i];
        if let (Some(beat), Some(at)) = (beat, d.on_beat())
            && let Some(pos) = d.matched_position(at.pos, &beat, false)
        {
            d.place(pos);
        }
        // Under a hand it lands when the hand lets go.
        if let Some(hand) = &mut d.jog.hand {
            hand.snap = true;
        }
        d.loose = false;
        Ok(())
    }
    /// Align the nearest beat without moving a master, skipping a stopped
    /// deck's cue or causing a second Play. The loop interval is half-open.
    /// `beat` is the shared beat from before this change, for a loose Master.
    pub(super) fn align_after(
        &mut self,
        changed: u8,
        marker: Option<usize>,
        exact: u8,
        beat: Option<Deck>,
    ) {
        if changed == 0 {
            return;
        }
        for i in 0..DECKS {
            self.align_follower(i, changed, marker == Some(i), exact, beat);
        }
    }
    fn align_follower(
        &mut self,
        i: usize,
        changed: u8,
        before: bool,
        exact: u8,
        beat: Option<Deck>,
    ) {
        let d = &self.decks[i];
        if self.tempo_master == Some(i)
            || !d.follows(i)
            || d.loose
            || changed & ((1 << i) | (1 << d.leader)) == 0
        {
            return;
        }
        let loose = self.decks[d.leader].loose;
        let source = beat.filter(|_| loose).or_else(|| self.beat(d.leader));
        let (Some(source), Some(at)) = (source, d.on_beat()) else {
            return;
        };
        let preserve = exact & ((1 << i) | (1 << d.leader)) != 0;
        if at.pos == 0. {
            // The first sample is already the closest representable time.
            let (offset, _) = d.phase_correction(at.pos, &source);
            if offset.abs() <= self.base_speed(i) + 1e-6 {
                return;
            }
        }
        let matched = d.matched_position(at.pos, &source, before);
        if let Some(pos) = matched.filter(|&p| !preserve || p == at.pos) {
            self.decks[i].place(pos);
            return;
        }
        // An exact hand edit or a protected attack can leave no legal
        // beat. Keep the tempo without claiming a phase lock.
        let tempo = self.bpm(i);
        if before && matched.is_none() {
            self.decks[i].pos = if d.looping() { d.loop_in } else { 0. };
        }
        self.decks[i].release_sync(tempo);
    }
    /// A pad recalls the cue on the running clock, without Sync on the deck's
    /// own if the press asks for it. A stopped deck can park exactly at a cue.
    pub(super) fn pad_clock(&self, m: &Change) -> Option<Deck> {
        if !m.hot_cue || !matches!(m.op, Op::Seek | Op::CueLoop) {
            return None;
        }
        let i = m.side;
        let d = self.decks.get(i)?;
        if !d.running() {
            return None;
        }
        if d.follows(i) {
            self.beat(d.leader)
        } else if self.solid(i) != 0 {
            // Moving the clock must not yank the other decks to a new beat.
            self.beat(i)
        } else if d.keeps_beat(m) {
            d.on_beat()
        } else {
            None
        }
    }

    /// A marker so close to the start of a synced deck that no beat of the
    /// others fits before it. A jump right there would end Sync.
    pub(super) fn crowded(&self, m: &Change) -> bool {
        let d = Deck {
            loop_out: 0.,
            ..self.decks[m.side]
        };
        d.running()
            && d.follows(m.side)
            && !d.loose
            && self.marker_seek(m)
            && self
                .beat(d.leader)
                .is_some_and(|beat| d.matched_position(m.value, &beat, true).is_none())
    }

    /// How long a press waits for its beat.
    pub fn press_delay(&self, m: &Change) -> Result<u64> {
        let m = &m.resolve(self);
        if m.op == Op::Play && m.place.is_none() {
            let start = self.start(m.side, m.next_beat)?;
            Ok(start.map_or(0, |(wait, _)| wait))
        } else if m.next_beat {
            self.button_delay()
        } else {
            self.hot_cue_delay(m)
        }
    }

    /// The beat Sync places a start of this deck on.
    fn sync_beat(&self, i: usize) -> Option<Deck> {
        let d = &self.decks[i];
        (d.follows(i) && !d.loose)
            .then(|| self.beat(d.leader))
            .flatten()
    }

    /// A start has to ask for the beat. With Sync it is there already, and an
    /// older room would wait for the next one. A leader nobody hears gives its
    /// clock to the deck that starts, and with it the beat.
    pub fn asks_beat(&self, i: usize) -> bool {
        self.sync_beat(i).is_none() || !self.live_tempo(self.decks[i].leader)
    }

    /// Frames a stopped deck waits before its start, and the place it starts
    /// from to meet the beat that plays. It waits only where the track has no
    /// room, or where a late press would skip most of its very first sound.
    pub fn start(&self, i: usize, quantize: bool) -> Result<Option<(u64, f64)>> {
        let Some(mut d) = self.decks.get(i).copied() else {
            return Ok(None);
        };
        let speed = self.base_speed(i);
        if !d.ready() || d.playing || speed <= 0. {
            return Ok(None);
        }
        if d.pos >= d.length as f64 {
            d.pos = 0.;
        }
        let room =
            |offset: f64, beat: f64| d.pos + offset >= 0. && (d.pos > 0. || offset < beat / 4.);
        if let Some(source) = self.sync_beat(i) {
            if d.looping() {
                return Ok(None);
            }
            let (offset, step) = d.phase_correction(d.pos, &source);
            return Ok(Some(if room(offset, step) {
                (0, d.pos + offset)
            } else {
                (phase_wait(offset, step, speed)?, d.pos)
            }));
        }
        let Some(source) = self
            .clock_deck()
            .filter(|_| quantize)
            .and_then(|j| self.beat(j))
        else {
            return Ok(None);
        };
        let own = beat(self.bpm(i));
        let clock = beat(self.bpm_of(&source));
        let mut period = clock;
        if d.no_tempo
            || [&d, &source].iter().any(|d| d.has_grid == Some(false))
            || period > 4. * f64::from(RATE)
        {
            return Ok(None);
        }
        if let Some(n @ 1..) = doubling(period / own) {
            period /= 2_f64.powi(n.into());
        }
        // Without Sync the tempos may differ, so this counts time, not phase:
        // one beat of each meets and both go on at their own tempo.
        let until = |d: &Deck, beat_now: f64| (d.marks.grid - d.pos) / beat(d.marks.bpm) * beat_now;
        // The next beat, or the one just heard up to a quarter of a beat after.
        let near = |until: f64, period: f64| until - ((until / period + 0.25).floor() * period);
        let mut next = near(until(&source, clock), period);
        if next >= own {
            next -= period;
        }
        let offset = (until(&d, own) - next) / own;
        let offset = (offset - (offset + 0.5).floor()) * beat(d.marks.bpm);
        if !room(offset, beat(d.marks.bpm)) {
            // The first beat heard meets one, wherever the grid is counted from.
            let gap = near(until(&d, own), own) - next;
            return Ok(Some((phase_wait(gap, period, 1.)?, d.pos)));
        }
        let pos = d.pos + offset;
        Ok(Some((
            0,
            if d.looping() {
                d.loop_in + (pos - d.loop_in).rem_euclid(d.loop_out - d.loop_in)
            } else if pos < d.length as f64 {
                pos
            } else {
                d.pos
            },
        )))
    }

    /// Near the file start there may be no room to lead into the cue. A
    /// saved loop likewise starts at its first frame. Keep playing until the
    /// clock reaches that exact phase, including pickups before beat one.
    pub fn hot_cue_delay(&self, m: &Change) -> Result<u64> {
        let Some(clock) = self.pad_clock(m) else {
            return Ok(0);
        };
        let mut d = self.decks[m.side];
        let speed = self.base_speed(m.side);
        if speed <= 0. || m.place.is_some() {
            return Ok(0);
        }
        d.loop_in = m.value;
        d.loop_out = m.loop_end.unwrap_or_default() as f64;
        if d.matched_position(m.value, &clock, true).is_some() {
            return Ok(0);
        }
        let (offset, step) = d.phase_correction(m.value, &clock);
        phase_wait(offset, step, speed)
    }

    pub(super) fn recall_on_beat(&mut self, m: &Change, clock: &Deck) {
        let frame = self.base_speed(m.side);
        let d = &mut self.decks[m.side];
        // The grid can fall between two output frames. Do not back up a
        // whole beat for less than a sample. A deferred room landing already
        // advanced with the clock while its audio was in transit.
        let nearest = d.matched_position(d.pos, clock, false);
        let protect = m.place.is_none() && nearest.is_some_and(|p| p > d.pos + frame);
        let at = if protect {
            d.matched_position(d.pos, clock, true).or(nearest)
        } else {
            nearest
        };
        if let Some(pos) = at {
            d.place(pos);
            d.loose = false;
        }
    }

    /// Playing decks held on this deck's beat.
    pub(super) fn solid(&self, i: usize) -> u8 {
        self.mask(|j, d| d.follows(j) && d.leader == i && !d.loose && d.playing && !d.holding)
    }
    /// The loudest of these decks the room can hear, preferably not in a loop.
    pub(super) fn heard(&self, decks: u8) -> Option<Deck> {
        (0..DECKS)
            .filter(|&i| decks & (1 << i) != 0 && self.live_tempo(i))
            .filter_map(|i| Some((self.channel_gain(i), self.decks[i].on_beat()?)))
            .max_by(|(a, x), (b, y)| y.looping().cmp(&x.looping()).then(a.total_cmp(b)))
            .map(|(_, d)| d)
    }
    /// The beat this deck gives. A loose Master left it with the others.
    pub(super) fn beat(&self, i: usize) -> Option<Deck> {
        if self.decks[i].loose {
            self.heard(self.solid(i))
        } else {
            self.decks[i].on_beat()
        }
    }
    /// A hand moved a deck on purpose. It lets go of the beat and keeps its
    /// tempo. Nothing else moves. A Master nobody is heard with is the beat.
    fn loosen(&mut self, nudged: u8) {
        let moved = self.mask(|i, d| {
            d.playing
                && !d.holding
                && (nudged & (1 << i) != 0 || d.jog.hand.is_some_and(Hand::on_purpose))
        });
        let leaders = moved & !self.mask(|i, d| d.follows(i));
        for i in (0..DECKS).filter(|&i| leaders & (1 << i) != 0) {
            let left = self.solid(i) & !moved & self.live_mask();
            if self.tempo_master == Some(i) {
                self.decks[i].loose |= left != 0;
            } else {
                // A pair beside the Master has no other place for its beat.
                self.release_beat(left);
            }
        }
        for i in (0..DECKS).filter(|&i| moved & (1 << i) != 0) {
            let d = self.decks[i];
            if d.follows(i) {
                // Linked layers move together and stay together.
                let lead = self.decks[d.leader];
                let hand = |d: Deck| d.jog.hand.map(|h| (h.held, h.turn));
                let linked = moved & (1 << d.leader) != 0 && hand(d) == hand(lead);
                self.decks[i].loose |= !linked || lead.loose;
            }
        }
    }
    /// A touch ends a loop, also one shorter than a beat. The Master then
    /// returns to the beat the others kept.
    pub(super) fn touched(&mut self, i: usize) {
        if !self.decks[i].loose
            && self.decks[i].jog.hand.is_some()
            && let (Some(others), Some(at)) = (self.heard(self.solid(i)), self.decks[i].on_beat())
            && let Some(pos) = at.matched_position(at.pos, &others, false)
        {
            self.decks[i].place(pos);
        }
    }
    fn release_beat(&mut self, decks: u8) {
        for (i, d) in self.decks.iter_mut().enumerate() {
            d.loose |= decks & (1 << i) != 0;
        }
    }
    /// Let the remaining master carry the beat before testing its followers.
    fn settle_master(&mut self, i: usize) {
        let d = &self.decks[i];
        if !d.loose {
            return;
        }
        let lead = if d.follows(i) { d.leader } else { i };
        if !d.playing || lead == i && self.tempo_master != Some(i) {
            self.decks[i].loose = false;
        } else if lead == i && self.heard(self.solid(i)).is_none() {
            // The others stopped or closed. This Master is the beat.
            let left = self.solid(i);
            self.decks[i].loose = false;
            self.release_beat(left);
        }
    }
    /// Loose means off a beat that others keep. Nothing moves here.
    pub(super) fn settle(&mut self) {
        for i in 0..DECKS {
            self.settle_master(i);
        }
        for i in 0..DECKS {
            let d = &self.decks[i];
            if d.loose
                && d.phase_ready()
                && let Some(beat) = self.beat(if d.follows(i) { d.leader } else { i })
                && d.matched_position(d.pos, &beat, false) == Some(d.pos)
            {
                self.decks[i].loose = false;
            }
        }
    }
    /// Where a deck goes when the hand lets go. None leaves it there.
    fn landing(&self, i: usize, hand: Hand) -> Option<f64> {
        let d = &self.decks[i];
        let others = self.heard(self.solid(i));
        let lands = if hand.snap {
            !d.loose && (d.follows(i) || others.is_some())
        } else {
            // The rim fine-tunes a loose deck.
            !hand.on_purpose()
                && !(d.loose && hand.held == 0)
                && (d.follows(i)
                    || self.mask(|j, f| f.follows(j) && f.leader == i && f.playing) != 0)
        };
        if !lands {
            return None;
        }
        let home = Deck {
            pos: hand.home,
            ..*d
        };
        let from = if hand.snap || d.looping() {
            d.pos
        } else {
            hand.home
        };
        let beat = others.filter(|_| !d.loose).unwrap_or(home);
        d.matched_position(from, &beat, false)
    }
    /// A deliberate start supplies the beat when the previous source is
    /// parked. Leave an audible handoff to auto_master, including linked Play.
    pub(super) fn master_on_play(&mut self, m: &Change) {
        let Some(old) = self.tempo_master else {
            return;
        };
        if self.audible_handoff_only
            || self.decks[old].running()
            || self.next_source(old, true).is_some()
        {
            return;
        }
        let mut started = std::iter::once(m.side).chain(m.partner.map(|_| m.partner_side()));
        if let Some(i) = started.find(|&i| self.decks[i].running() && !self.decks[i].no_tempo) {
            self.promote(i);
        }
    }
    pub(super) fn auto_master(&mut self, was_live: u8, beat: Option<Deck>) {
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
            self.align_after(1 << next, None, 0, beat);
        }
    }
    /// `nudged` decks were moved by a key, `beat` as in `align_after`.
    pub(super) fn complete_motion(
        &mut self,
        moving: u8,
        was_live: u8,
        nudged: u8,
        beat: Option<Deck>,
    ) {
        self.loosen(nudged);
        self.auto_master(was_live, beat);
        self.settle();
        if moving == 0 {
            return;
        }
        let released = moving & !self.jog_mask();
        if released == 0 {
            return;
        }
        // The hand may be on any deck. Resolve the clock first, then
        // bring all playing followers back to that clock in one pass.
        // An independent pair keeps its own explicitly chosen source.
        let mut clocks = 0_u8;
        for i in (0..DECKS).filter(|&i| released & (1 << i) != 0) {
            let hand = self.decks[i].jog.hand.take();
            let d = &self.decks[i];
            if !d.playing || d.holding || d.key_preview {
                continue;
            }
            if let Some(pos) = hand.and_then(|hand| self.landing(i, hand)) {
                self.decks[i].pos = pos;
            }
            let d = &self.decks[i];
            let source = if d.follows(i) { d.leader } else { i };
            clocks |= 1 << source;
        }
        self.align_after(clocks, None, 0, beat);
    }
    /// An expired jog lease must land at the same frame whatever block size
    /// the audio driver, replay or room clock uses.
    pub(super) fn motion_span(&self, limit: u64) -> u64 {
        let mut span = limit;
        for (i, d) in self.decks.iter().enumerate() {
            if d.jog.frames != 0 {
                span = span.min(u64::from(d.jog.frames));
            }
            if let Some(left) = d.jog.hold_left() {
                span = span.min(left);
            }
            if d.returning != 0 {
                span = span.min(u64::from((d.returning - 1) % RETURN_STEP + 1));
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
