//! Resolve one move, check its scope, then reconcile tempo and motion once
//! for the whole gesture (including a linked pair).
use super::*;
use Op::*;

/// Reset and Lock with this value take the deck off Sync and glide to zero.
pub const TEMPO_RESET: f64 = 2.;

struct CueLanding {
    pos: f64,
    playing: bool,
    loose: bool,
}

fn validate_control(m: &Change) -> Result<()> {
    ensure!(m.side < DECKS && m.value.is_finite(), "Invalid control");
    ensure!(
        m.cut.is_none() || m.op == Sample,
        "Unexpected sampler source"
    );
    ensure!(
        !m.off_master_only || (m.op == Select && m.replace_before.is_some()),
        "Invalid guarded load"
    );
    Ok(())
}

impl Board {
    pub fn apply(&mut self, who: Actor, m: Change) -> Result<()> {
        self.check_gesture(who, &m)?;
        let pad_clock = self.pad_clock(&m);
        let live = self.live_mask();
        let moving = self.jog_mask();
        let playing = self.mask(|_, d| d.playing);
        let beat = self.tempo_master.and_then(|i| self.beat(i));
        let prior_tempo = (m.op == Op::Grid).then(|| std::array::from_fn(|i| self.bpm(i)));
        let phases = std::array::from_fn::<_, DECKS, _>(|i| self.decks[i].phase_state(i));
        // Never wrap across beat one on a fresh start or a replay.
        let replay = if m.op == Op::Play {
            self.mask(|_, d| d.ready() && d.pos >= d.length as f64)
        } else {
            0
        };
        if let Some(other) = m.partner {
            let mut both = *self;
            both.apply_pair(who, m, other)?;
            *self = both;
        } else {
            self.apply_one(who, m)?;
        }
        if let Some(clock) = pad_clock {
            self.recall_on_beat(&m, &clock);
        }
        self.fader_on_start(&m, playing);
        if m.op == Op::Play {
            self.master_on_play(&m);
        }
        if let Some(previous) = prior_tempo {
            for (i, tempo) in previous.iter().enumerate() {
                let own = self.decks[i].marks.bpm;
                self.recount(i, [tempo * own / phases[i].2, own]);
            }
            self.release_incompatible(previous);
        }
        // Align preserves the chosen clock even when it starts a muted deck.
        if m.op != Op::AlignPoint {
            let nudged = self.record_motion(&m);
            self.complete_motion(moving, live, nudged, beat);
        }
        let mut changed = self.mask(|i, d| d.phase_state(i) != phases[i]);
        if matches!(m.op, Op::Sync | Op::TempoMaster) && m.value != 0. {
            changed |= 1 << m.side;
        }
        let mark = self.marker_seek(&m);
        self.align_after(changed, mark.then_some(m.side), replay, beat);
        self.settle();
        Ok(())
    }

    pub(super) fn marker_seek(&self, m: &Change) -> bool {
        m.op == Op::Seek && !m.hot_cue && {
            let marks = self.decks[m.side].marks;
            (marks.cue - m.value).abs() < 0.5 || (marks.drop - m.value).abs() < 0.5
        }
    }

    fn check_gesture(&self, who: Actor, m: &Change) -> Result<()> {
        ensure!(!m.rim_only || m.op == Wheel, "Expected a jog wheel move");
        ensure!(
            m.glide
                .is_none_or(|n| (GLIDE..=MAX_GLIDE).contains(&u32::from(n))),
            "Invalid wheel timing"
        );
        ensure!(
            m.destination.is_none_or(|j| m.replaces_partner()
                && m.partner.is_some()
                && j < DECKS
                && j != m.side),
            "Choose another destination deck"
        );
        ensure!(
            !m.play_if_idle || self.practice_start(who, m),
            "Mix changed. Start the deck manually."
        );
        ensure!(
            !m.hot_cue || matches!(m.op, Seek | CueLoop),
            "A hot cue must recall a point or a loop"
        );
        Ok(())
    }

    fn record_motion(&mut self, m: &Change) -> u8 {
        let mut nudged = 0;
        for i in std::iter::once(m.side).chain(m.partner.map(|_| m.partner_side())) {
            match m.op {
                Op::Nudge => nudged |= 1 << i,
                // Keep the exact attack, even between the master's beats.
                Op::Seek | Op::CueLoop if m.hot_cue => nudged |= 1 << i,
                Op::Touch | Op::Wheel | Op::Scrub | Op::ScrubTo | Op::Reverse => {
                    self.touched(i);
                }
                _ => (),
            }
        }
        nudged
    }

    pub(super) fn apply_one(&mut self, who: Actor, m: Change) -> Result<()> {
        let m = m.resolve(self);
        validate_control(&m)?;
        if m.op.output_setting() {
            return self.adjust_output(&m);
        }
        let x = m.value;
        match m.op {
            Sample => self.sampler.hit(x, m.cut),
            SampleLevel => {
                self.sampler.set_level(x);
                Ok(())
            }
            BeatSelect | BeatTime | BeatDepth | BeatOn | BeatTarget | FxParts => {
                self.adjust_beat_fx(who, &m)
            }
            Mic => self.audience_mic(who, x),
            SelectFx => self.choose_color_fx(who, x),
            Cross => {
                self.cross = x.clamp(-1., 1.) as f32;
                Ok(())
            }
            Master => {
                self.master = x.clamp(0., 1.5) as f32;
                Ok(())
            }
            Unload => self.eject_track(who, &m),
            Select => self.select_track(who, &m),
            Retry | Resume => bail!("Reserved transition"),
            _ => self.deck_change(who, &m),
        }
    }

    fn adjust_output(&mut self, m: &Change) -> Result<()> {
        let x = m.value;
        if m.op == Op::Equalizer {
            ensure!(
                (0. ..8.).contains(&x) && x.fract() == 0.,
                "Choose an equalizer point"
            );
            self.output
                .eq
                .set_point(x as usize, m.point.context("Missing equalizer point")?)?;
            self.output.legacy = false;
            return Ok(());
        }
        self.output.set(m.op, x)
    }

    fn adjust_beat_fx(&mut self, who: Actor, m: &Change) -> Result<()> {
        ensure!(
            !(m.op == FxParts
                && who.shared()
                && self.decks.iter().any(|q| q.playing
                    && (q.color != 0. || q.pad_fx != 0)
                    && who.owns_elsewhere(q))),
            "Your friend is using a channel effect. Ask before changing FX parts"
        );
        let mut fx = self.beat_fx;
        fx.apply(m.op, m.value)?;
        if who.shared() {
            ensure!(
                fx.target != MIC,
                "Mic effects are local to offline practice"
            );
            for target in [
                if self.beat_fx.on {
                    self.beat_fx.target
                } else {
                    DECKS
                },
                fx.target,
            ] {
                ensure!(
                    target >= DECKS || !who.owns_elsewhere(&self.decks[target]),
                    "Your friend owns that Beat FX channel"
                );
            }
        }
        self.beat_fx = fx;
        Ok(())
    }

    fn audience_mic(&mut self, who: Actor, x: f64) -> Result<()> {
        self.mic = if x == 0. {
            None
        } else {
            ensure!(matches!(x, 1. | 2.), "Invalid mic control");
            ensure!(
                self.mic.is_none_or(|m| m.who == who),
                "Another DJ has the audience mic"
            );
            Some(OnAir { who, mode: x as u8 })
        };
        Ok(())
    }

    fn choose_color_fx(&mut self, who: Actor, x: f64) -> Result<()> {
        let fx = ColorFx::select(x).context("Choose a channel effect")?;
        if fx != self.fx && who.shared() {
            ensure!(
                !self
                    .decks
                    .iter()
                    .any(|q| q.playing && q.color != 0. && who.owns_elsewhere(q)),
                "Your friend has a live Color knob turned. Ask them to center it before switching effects"
            );
        }
        self.fx = fx;
        Ok(())
    }

    fn eject_track(&mut self, who: Actor, m: &Change) -> Result<()> {
        let i = m.side;
        let d = &self.decks[i];
        // In a room the clock decides: only the DJ who holds the deck.
        ensure!(
            d.owner == Some(who),
            "Only the DJ who holds this deck can eject it"
        );
        ensure!(
            d.id != Id::default() && d.id == m.id && d.rev == m.rev,
            "Track changed. Check this deck again"
        );
        ensure!(
            !d.holding && !d.jog.moving(),
            "Release Cue and the waveform first"
        );
        ensure!(
            !d.playing || m.value == 1.,
            "Pause this deck before ejecting"
        );
        let rev = d.rev.checked_add(1).context("Deck revision exhausted")?;
        self.replacing(i);
        let d = &mut self.decks[i];
        *d = d.vacated(rev);
        Ok(())
    }

    /// Check the same revision and route in the desk, solo engine and room clock.
    /// The old track may reach its end before the press arrives.
    /// The caller separately checks who can control the deck.
    pub fn check_live_replacement(&self, m: &Change, before: u64) -> Result<()> {
        let d = self.decks.get(m.side).context("Invalid deck")?;
        ensure!(
            m.op == Select
                && before == d.rev
                && d.ready()
                && !d.holding
                && !d.offered
                && !d.jog.moving()
                && !m.empty_only
                && m.smart_before.is_none(),
            "Deck changed. Choose the track again."
        );
        ensure!(
            !m.off_master_only || !self.on_master(m.side),
            "This deck is on Master. Choose the track again."
        );
        Ok(())
    }

    fn select_track(&mut self, who: Actor, m: &Change) -> Result<()> {
        let i = m.side;
        let d = &self.decks[i];
        if let Some(before) = m.replace_before {
            ensure!(
                who == Actor::Solo,
                "Replace a playing track through the room clock"
            );
            self.check_live_replacement(m, before)?;
        }
        ensure!(
            !d.jog.moving()
                && (!d.playing
                    || m.replace_before.is_some()
                    || (m.smart_before.is_some() && d.fader == 0.)),
            "Pause the live deck before loading"
        );
        ensure!(
            d.owner.is_none() || d.owner == Some(who),
            "Take the deck first"
        );
        ensure!(
            m.smart_before
                .is_none_or(|before| before == d.rev && d.ready() && !d.holding && !d.offered),
            "The deck changed. Choose the track again"
        );
        ensure!(
            m.rev > d.rev && m.id != Id::default(),
            "Superseded selection"
        );
        ensure!(
            !m.empty_only || d.id == Id::default(),
            "This deck is already occupied"
        );
        let marks = m.marks.context("Missing beatgrid")?;
        marks.validate(MAX_FRAMES)?;
        let (fader, solo_fader) = self.fader_at_load(m);
        self.replacing(i);
        let d = &mut self.decks[i];
        *d = Deck {
            id: m.id,
            marks,
            owner: Some(who),
            lock: m.load.lock,
            has_grid: m.has_grid,
            no_tempo: m.no_tempo,
            sync: m.load.sync,
            leader: if m.load.sync { i } else { i ^ 1 },
            fader,
            solo_fader,
            match_gain: m.load.match_loudness.then_some(1.),
            start_at_zero: who == Actor::Solo && m.start_at_zero,
            ..d.vacated(m.rev)
        };
        Ok(())
    }

    fn deck_change(&mut self, who: Actor, m: &Change) -> Result<()> {
        // Validate alignment before claiming a deck or moving its reference.
        let landing = if m.op == AlignPoint {
            Some(self.cue_landing(m)?)
        } else {
            None
        };
        let d = &mut self.decks[m.side];
        d.check_change(m)?;
        match m.op {
            Ready => return self.deck_ready(who, m),
            DetailedParts if who == Actor::System => {
                // A quality gate belongs to the clock, never to a deck owner.
                ensure!(
                    d.ready() && m.detail.is_none_or(|s| s.valid(d.length)),
                    "Invalid Studio region"
                );
                d.detail = m.detail;
                return Ok(());
            }
            Decline | Claim => return d.accept_handoff(who, m.op),
            _ => (),
        }
        d.take_control(who, m)?;
        match m.op {
            Offer | Release => d.pass_control(m),
            Assign | PartEq | Color | Trim | Low | Mid | High | Fader => d.channel(m),
            _ => self.playable(who, m, landing),
        }
    }

    fn deck_ready(&mut self, who: Actor, m: &Change) -> Result<()> {
        let i = m.side;
        let d = &mut self.decks[i];
        let x = m.value;
        ensure!(
            who == Actor::System && !d.ready() && d.id != Id::default(),
            "Obsolete ready message"
        );
        ensure!(
            (1.0..=MAX_FRAMES as f64).contains(&x),
            "Invalid playable range"
        );
        let grid = m.marks.unwrap_or(d.marks);
        grid.validate(x as usize)?;
        d.marks = grid;
        if let (Some(gain), Some(found)) = (&mut d.match_gain, m.match_gain) {
            *gain = found;
        }
        if m.marks.is_some() && d.has_grid.is_some() {
            d.has_grid = Some(true);
            d.no_tempo = false;
        }
        d.length = x as usize;
        d.pos = if std::mem::take(&mut d.start_at_zero) {
            0.
        } else {
            d.marks.cue
        };
        self.loaded(i);
        Ok(())
    }

    fn cue_landing(&self, m: &Change) -> Result<CueLanding> {
        let i = m.side;
        // The first clicked cue is the fixed reference. Tempo leadership
        // is independent of the order of this one-shot position edit.
        let point = m.align.context("Choose a reference cue")?;
        let lead = point.leader;
        let reference = self.decks.get(lead).context("Invalid reference deck")?;
        let target = &self.decks[i];
        reference.check_alignment(target, i, point)?;
        let (from, earliest) = if let Some(expected) = m.overview_snap {
            ensure!(
                reference.playing
                    && target.playing == (expected == OverviewSnap::Playing)
                    && !(target.playing && m.mute_on_load),
                "Playback changed. Pick the position again"
            );
            // A gesture may intentionally go back. Either reference can be
            // in the past, but the computed position must still be on tape.
            (0., 0.)
        } else {
            (
                reference.pos,
                target.alignment_start(i, reference, m.mute_on_load)?,
            )
        };
        let at = point.at;
        ensure!(
            (from..reference.length as f64).contains(&at)
                && (earliest..target.length as f64).contains(&m.value),
            "Choose upcoming cues on both decks"
        );
        ensure!(
            self.base_speed(lead) > 0. && self.base_speed(i) > 0.,
            "Raise both tempo faders above -100% to align"
        );
        let mut pos = m.value - (at - reference.pos) * self.base_speed(i) / self.base_speed(lead);
        // The first click stays fixed even when the second is the clock.
        // Correct the target before reconciling its other followers.
        if (reference.follows(lead) && reference.leader == i)
            || (target.follows(i) && target.leader == lead)
        {
            // A loose Master left its beat with the others. Land on theirs.
            let others = self
                .heard(self.solid(lead) & !(1 << i))
                .filter(|_| reference.loose);
            pos = target
                .matched_position(pos, others.as_ref().unwrap_or(reference), false)
                .context("No matching beat on this deck")?;
        }
        ensure!(pos >= 0., "Choose a later point on this deck");
        Ok(CueLanding {
            pos,
            playing: reference.playing,
            loose: reference.loose,
        })
    }

    fn playable(&mut self, who: Actor, m: &Change, landing: Option<CueLanding>) -> Result<()> {
        let i = m.side;
        let linked = matches!(m.op, LoopOut | Wheel) && self.holds_phase(i);
        let d = &mut self.decks[i];
        // A pause, platter touch or reverse may have won the race while a
        // pointer move was queued. A late bend must never audition a deck.
        if m.rim_only && !d.can_bend() {
            return Ok(());
        }
        ensure!(
            d.ready(),
            "Audio isn't ready for this edit. Wait for Ready and press again"
        );
        // Sync and master selection update their own transport. Only other
        // edits can carry a deferred landing for this deck.
        match m.op {
            Sync => return self.set_sync(*m),
            TempoMaster => return self.choose_master(i, m.value != 0.),
            Grid => self.correct_grid(m)?,
            // Earlier takes had other values here and stepped in one sample.
            ResetPitch if m.value == TEMPO_RESET => self.reset_tempo(i, false),
            TempoLock if m.value == TEMPO_RESET => self.reset_tempo(i, true),
            _ => d.trigger(who, m, linked, landing)?,
        }
        if m.op == Wheel && linked {
            self.wheel_sync(i, m.jog_breaks_sync)?;
        }
        if let Some([to, _]) = m.place {
            self.decks[i].land(to)?;
        }
        Ok(())
    }

    fn wheel_sync(&mut self, i: usize, release: Option<bool>) -> Result<()> {
        let Some(release) = release else {
            return Ok(());
        };
        let jog = &mut self.decks[i].jog;
        if jog.reverse || jog.ghost.is_some() {
            return Ok(());
        }
        if let Some(hand) = &mut jog.hand {
            hand.manual = release;
            hand.wait = !release && !jog.scratch && !self.decks[i].loose;
        }
        if release {
            self.set_sync(Change::new(i, Sync, 0.))?;
        }
        Ok(())
    }
    fn correct_grid(&mut self, m: &Change) -> Result<()> {
        let i = m.side;
        let d = &mut self.decks[i];
        let marks = m.marks.context("No grid")?;
        marks.validate(d.length)?;
        if m.automatic_grid {
            ensure!(
                d.starts == 0
                    && !d.playing
                    && !d.holding
                    && !d.offered
                    && !d.jog.moving()
                    && !d.looping(),
                "The deck changed while checking the grid"
            );
            if !m.start_at_zero && d.pos == d.marks.cue {
                d.pos = marks.cue;
            }
        }
        // A corrected BPM never changes the speed, also not
        // while the deck keeps a tempo from Sync.
        let ratio = marks.bpm / d.marks.bpm;
        d.held_bpm = d.held_bpm.map(|bpm| (bpm * ratio).min(720.));
        d.marks = marks;
        d.has_grid = m.has_grid.or(Some(true));
        let first = std::mem::replace(&mut d.no_tempo, m.no_tempo);
        if first && !m.no_tempo && self.tempo_master.is_none() {
            d.leader = i;
            self.tempo_master = Some(i);
        }
        Ok(())
    }
}

impl Deck {
    fn can_bend(&self) -> bool {
        self.playing && !self.holding && !self.jog.touch && !self.jog.reverse && !self.jog.pointer
    }

    /// Loading or ejecting clears the transport, keeping only the strip
    /// and, in earlier takes, the deck's tempo-fader lock.
    fn vacated(&self, rev: u64) -> Self {
        Self {
            rev,
            assign: self.assign,
            tempo_lock: self.old_tempo_lock(),
            fader: self.fader,
            trim: self.trim,
            low: self.low,
            mid: self.mid,
            high: self.high,
            color: self.color,
            part_eq: self.part_eq,
            ..Default::default()
        }
    }

    fn alignment_start(&self, side: usize, reference: &Deck, live: bool) -> Result<f64> {
        let parked = !self.playing && self.starts == 0 && self.pos == self.marks.cue;
        if live {
            ensure!(
                reference.playing && parked && self.follows(side),
                "Deck changed before Live Load could start"
            );
        }
        // A newly loaded track can be parked at a cue just past its
        // beat-corrected drop. Its unused intro is still available.
        Ok(if parked { 0. } else { self.pos })
    }

    fn check_alignment(&self, target: &Deck, side: usize, point: Alignment) -> Result<()> {
        ensure!(
            side != point.leader
                && self.ready()
                && self.rev == point.rev
                && self.id == point.id
                && target.ready(),
            "A track changed. Pick the cues again"
        );
        ensure!(
            !self.looping()
                && !target.looping()
                && !self.jog.moving()
                && !target.jog.moving()
                && !self.holding
                && !target.holding,
            "Release Cue, scratching and loops before aligning"
        );
        Ok(())
    }

    fn check_change(&self, m: &Change) -> Result<()> {
        ensure!(
            m.id == self.id && m.rev == self.rev,
            "Edit changed. Check the selected track and press again"
        );
        if matches!(m.op, Offer | Claim | Release | Decline) {
            ensure!(
                self.pass_id == m.pass_id,
                "Deck control changed. Check who has it now."
            );
        }
        Ok(())
    }

    fn accept_handoff(&mut self, who: Actor, op: Op) -> Result<()> {
        if op == Decline {
            ensure!(
                self.offered && self.recipient == Some(who),
                "That handoff is no longer available"
            );
        } else {
            ensure!(
                self.owner.is_none() || self.owner == Some(who) || self.offered,
                "The owner needs to offer this deck"
            );
            ensure!(
                self.recipient.is_none_or(|a| a == who),
                "This handoff is for another DJ"
            );
            self.owner = Some(who);
        }
        self.offered = false;
        self.recipient = None;
        self.pass_id = self.pass_id.wrapping_add(1);
        Ok(())
    }

    fn take_control(&mut self, who: Actor, m: &Change) -> Result<()> {
        if matches!(m.op, Offer | Release) {
            ensure!(
                self.owner == Some(who),
                "Only the DJ in control can pass this deck"
            );
            ensure!(m.recipient != Some(who), "Choose another DJ");
        }
        if self.owner.is_none() {
            self.owner = Some(who);
        }
        ensure!(self.owner == Some(who), "Your friend owns this deck");
        Ok(())
    }

    fn pass_control(&mut self, m: &Change) -> Result<()> {
        if m.op == Offer {
            self.offered = m.value != 0.;
            self.recipient = if self.offered { m.recipient } else { None };
        } else {
            ensure!(
                !self.playing && !self.jog.moving(),
                "Offer a live deck for handoff"
            );
            self.owner = None;
            self.offered = false;
            self.recipient = None;
        }
        self.pass_id = self.pass_id.wrapping_add(1);
        Ok(())
    }

    fn channel(&mut self, m: &Change) -> Result<()> {
        let x = m.value;
        match m.op {
            Assign => {
                ensure!(matches!(x, -1. | 0. | 1.), "Invalid crossfader assignment");
                self.assign = x as i8;
            }
            PartEq => self.part_eq = x != 0.,
            Color => self.color = x.clamp(-1., 1.) as f32,
            Trim => self.trim = x.clamp(0., 2.) as f32,
            Low => self.low = x.clamp(0., 2.) as f32,
            Mid => self.mid = x.clamp(0., 2.) as f32,
            High => self.high = x.clamp(0., 2.) as f32,
            Fader => {
                self.solo_fader = None;
                self.fader = x.clamp(0., 1.) as f32;
            }
            _ => bail!("Unexpected channel control"),
        }
        Ok(())
    }

    fn trigger(
        &mut self,
        who: Actor,
        m: &Change,
        linked: bool,
        landing: Option<CueLanding>,
    ) -> Result<()> {
        self.playback(who, m, linked, landing)?;
        if m.hot_cue && matches!(m.op, Seek | CueLoop) && (!self.playing || self.holding) {
            self.play_pause(Play)?;
        }
        Ok(())
    }

    fn playback(
        &mut self,
        who: Actor,
        m: &Change,
        snap: bool,
        landing: Option<CueLanding>,
    ) -> Result<()> {
        let x = m.value;
        match m.op {
            DetailedParts => {
                ensure!(
                    who == Actor::Solo && m.detail.is_none_or(|s| s.valid(self.length)),
                    "Detailed stems require an offline deck"
                );
                self.detail = m.detail;
            }
            Parts => {
                ensure!(
                    x == f64::from(x as u8) && parts::valid(x as u8),
                    "Invalid active parts"
                );
                self.parts = x as u8;
            }
            Play | Pause | CueOn | CueOff | ReturnCue => return self.play_pause(m.op),
            Transpose | Keyboard | PadFx => return self.note(m.op, x),
            EndScrub | ScrubTo => return self.drag(m),
            Wheel | Scrub | Touch | Reverse | Slip | LetGo => {
                // Earlier takes had 10 ms, then 25 ms for every report.
                let old = if m.jog_breaks_sync.is_some() {
                    GLIDE
                } else {
                    480
                };
                return self.wheel(m.op, x, m.glide.map_or(old, u32::from));
            }
            LoopIn | LoopOut | ResizeLoop => return self.loop_edge(m.op, x, snap),
            CueLoop | Loop => return self.loop_control(m),
            Seek | AlignPoint | Nudge | Jump | BeatJump => {
                return self.position_control(m, landing);
            }
            Lock | Pitch | TempoLock | ResetPitch | Range => return self.pitch_control(m),
            _ => bail!("Unexpected action"),
        }
        Ok(())
    }

    fn play_pause(&mut self, op: Op) -> Result<()> {
        match op {
            Play => {
                ensure!(!self.playing || self.holding, "Already playing");
                if self.pos >= self.length as f64 {
                    self.seek(0.)?;
                }
                self.reset_motion();
                if !self.holding {
                    self.starts += 1;
                }
                self.playing = true;
                self.holding = false;
                self.key_preview = false;
            }
            Pause => {
                self.reset_motion();
                self.playing = false;
                self.holding = false
            }
            CueOn => {
                ensure!(!self.playing, "Pause before previewing a cue");
                self.seek(self.marks.cue)?;
                self.playing = true;
                self.holding = true;
                self.starts += 1
            }
            CueOff | ReturnCue => {
                if self.holding || op == ReturnCue {
                    self.playing = false;
                    self.holding = false;
                    self.seek(self.marks.cue)?;
                }
            }
            _ => bail!("Unexpected playback control"),
        }
        Ok(())
    }

    fn finish_drag(&mut self, m: &Change) -> Result<()> {
        if let (Some(at), Some(p)) = (m.scrub_end, m.pointer_move) {
            return self.backspin(at, m.value, p);
        }
        if let Some(at) = m.scrub_end
            && !(self.jog.slip && self.playing)
            && (self.jog.pointer || !self.jog.moving())
        {
            ensure!(at < self.length as u64, "Outside the track");
            // A fast drag can finish before the first velocity command,
            // or after its lease expired. No hold is left to release.
            if !self.jog.pointer {
                return self.seek(at as f64);
            }
            self.pos = at as f64;
        }
        if self.jog.pointer {
            self.wheel(LetGo, 0., 0)?;
        }
        Ok(())
    }

    fn drag(&mut self, m: &Change) -> Result<()> {
        if m.op == EndScrub {
            return self.finish_drag(m);
        }
        let x = m.value;
        ensure!(
            self.jog.pointer || !self.jog.moving(),
            "Release the jog wheel first"
        );
        ensure!((0.0..self.length as f64).contains(&x), "Outside the track");
        if let Some(p) = m.pointer_move {
            return self.pointer_target(x, p);
        }
        let speed = if x < self.pos { -1. } else { 1. };
        self.wheel(Scrub, speed, 0)?;
        self.pos = x;
        Ok(())
    }

    fn position_control(&mut self, m: &Change, landing: Option<CueLanding>) -> Result<()> {
        let x = m.value;
        match m.op {
            Seek => self.seek(x),
            AlignPoint => {
                let landing = landing.context("Choose a reference cue")?;
                self.seek(landing.pos)?;
                if landing.playing && !self.playing {
                    self.starts += 1;
                    if m.mute_on_load {
                        self.fader = 0.;
                        self.solo_fader = Some(SoloFader::Waiting);
                    }
                }
                self.playing = landing.playing;
                self.loose = landing.loose;
                self.key_preview = false;
                Ok(())
            }
            Nudge => self.seek(
                (self.pos + x.clamp(-0.25, 0.25) * beat(self.marks.bpm))
                    .clamp(0., (self.length - 1) as f64),
            ),
            Jump => self.jump(m.side, x * 4.),
            BeatJump => {
                ensure!(
                    x.abs() <= 512. && x != 0. && x.fract() == 0.,
                    "Choose a whole number of beats"
                );
                self.jump(m.side, x)
            }
            _ => bail!("Unexpected position control"),
        }
    }

    fn jump(&mut self, side: usize, beats: f64) -> Result<()> {
        let to = (self.pos + beats * beat(self.marks.bpm)).max(0.);
        let (end, deck) = (self.length as f64, side + 1);
        ensure!(to < end || self.pos < end, "Deck {deck} is at its end");
        ensure!(to < end, "Deck {deck} ends before that");
        self.seek(to)
    }

    fn loop_control(&mut self, m: &Change) -> Result<()> {
        let x = m.value;
        if m.op == CueLoop {
            let end = m.loop_end.context("Missing loop end")? as f64;
            ensure!(
                x + 1. <= end && end <= self.length as f64,
                "Cue loop is outside this edit"
            );
            self.seek(x)?;
            self.loop_in = x;
            self.loop_out = end;
        } else if x <= 0. {
            self.exit_loop();
        } else {
            let b = beat(self.marks.bpm);
            let len = x.clamp(1. / 64., 32.) * 4. * b;
            let align = b.min(len);
            let start =
                (self.marks.grid + ((self.pos - self.marks.grid) / align).floor() * align).max(0.);
            self.set_loop(start, start + len)?;
        }
        Ok(())
    }

    fn pitch_control(&mut self, m: &Change) -> Result<()> {
        let x = m.value;
        match m.op {
            Lock => {
                self.lock = x != 0.;
                if !self.lock {
                    self.key_shift = 0;
                }
            }
            Pitch => self.pitch_input(x),
            TempoLock => {
                self.tempo_lock = x != 0.;
                if self.tempo_lock {
                    self.pitch = 0.;
                    self.held_bpm = None;
                }
            }
            ResetPitch => {
                self.held_bpm = None;
                self.pitch = 0.;
            }
            Range => {
                self.range = x.clamp(1., 100.);
                self.pitch = self.pitch.clamp(-self.range, self.range)
            }
            _ => bail!("Unexpected pitch control"),
        }
        Ok(())
    }
}
