//! Solo mixer automation. Times are source frames on one running reference
//! deck. The render loop owns the clock, including between UI snapshots.
use super::*;

const LIMIT: usize = 48;
// Together with the moves these fit one 64-bit mask.
const CUES: usize = 16;
const KEEPALIVE: u64 = RATE as u64 * 12;
const TICK: u64 = RATE as u64 / 100;
/// Five milliseconds, as near as the planner calls on the beat.
const JUMP: f64 = RATE as f64 / 200.;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ClockDeck {
    pub side: usize,
    pub id: Id,
    pub rev: u64,
    pub starts: u32,
}
impl ClockDeck {
    fn current(self, b: &Board) -> bool {
        b.decks.get(self.side).is_some_and(|d| {
            self.id != Id::default()
                && (self.id, self.rev, self.starts) == (d.id, d.rev, d.starts)
                && d.ready()
                && !d.holding
                && !d.offered
                && d.jog.straight()
                && !d.looping()
                && d.owner.is_none_or(|who| who == Actor::Solo)
        })
    }
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MixLevel {
    Fader,
    Low,
    Mid,
    High,
    Trim,
}
impl MixLevel {
    fn read(self, d: &Deck) -> f32 {
        match self {
            Self::Fader => d.fader,
            Self::Low => d.low,
            Self::Mid => d.mid,
            Self::High => d.high,
            Self::Trim => d.trim,
        }
    }
    fn op(self) -> Op {
        match self {
            Self::Fader => Op::Fader,
            Self::Low => Op::Low,
            Self::Mid => Op::Mid,
            Self::High => Op::High,
            Self::Trim => Op::Trim,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LevelMove {
    pub deck: ClockDeck,
    pub control: MixLevel,
    pub start: u64,
    pub end: u64,
    pub from: f32,
    pub to: f32,
}

/// Start or stop one deck when the reference reaches `at`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct DeckCue {
    pub deck: ClockDeck,
    pub at: u64,
    #[serde(flatten)]
    pub action: CueAction,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum CueAction {
    /// `point` on this deck sounds together with `meets` on the reference.
    Start {
        point: u64,
        meets: u64,
    },
    Stop,
}
impl DeckCue {
    fn starts(&self) -> bool {
        matches!(self.action, CueAction::Start { .. })
    }
    /// The transport edit at this moment. Rendering stops on whole output
    /// frames, so the reference can be a fraction past the meeting point.
    fn change(&self, board: &Board, reference: ClockDeck) -> Change {
        let side = self.deck.side;
        let deck = &board.decks[side];
        let CueAction::Start { point, meets } = self.action else {
            return Change::new(side, Op::Pause, 0.).on(deck);
        };
        let past = (board.decks[reference.side].pos - meets as f64).max(0.);
        let ratio = board.speed(side) / board.speed(reference.side);
        let mut m = Change::new(side, Op::AlignPoint, point as f64 + past * ratio).on(deck);
        m.align = Some(Alignment {
            leader: reference.side,
            id: reference.id,
            rev: reference.rev,
            at: meets as f64 + past,
        });
        m
    }
}

/// Everything the mixer does by itself until the last move ends. Decks are
/// named as they are now. The clock accounts for the starts in the plan.
#[derive(Debug, Clone, Deserialize)]
pub struct MixPlan {
    pub reference: ClockDeck,
    pub steps: Vec<LevelMove>,
    /// Paused decks that start together on the next frame.
    #[serde(default)]
    pub launch: Vec<ClockDeck>,
    #[serde(default)]
    pub cues: Vec<DeckCue>,
    #[serde(default)]
    pub levels: Vec<EntryLevels>,
}

/// What a deck that enters was set to. The plan no longer fits when somebody
/// moved one of these since.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EntryLevels {
    pub side: usize,
    pub fader: f32,
    pub low: f32,
    pub mid: f32,
    pub high: f32,
}
impl EntryLevels {
    fn hold(&self, board: &Board) -> bool {
        board.decks.get(self.side).is_some_and(|d| {
            [
                (d.fader, self.fader),
                (d.low, self.low),
                (d.mid, self.mid),
                (d.high, self.high),
            ]
            .iter()
            .all(|(now, set)| (now - set).abs() <= 0.0001)
        })
    }
}

#[derive(Debug, Copy, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MixPlanState {
    #[default]
    Idle,
    Running,
    Finished,
    Cancelled,
    Takeover,
    Expired,
}
#[derive(Debug, Copy, Clone, Default, Serialize)]
pub struct MixPlanStatus {
    pub revision: u64,
    pub state: MixPlanState,
    pub finished: usize,
    pub total: usize,
}

#[derive(Default)]
pub struct MixSchedule {
    status: MixPlanStatus,
    active: Option<Box<Sheet>>,
}
struct Sheet {
    plan: MixPlan,
    launched: bool,
    /// One bit for each move, then one for each cue.
    done: u64,
    /// Tempo of each deck in the plan while it plays, 0 before that.
    speeds: [f64; DECKS],
    /// Where the decks were at frame `seen`.
    places: [f64; DECKS],
    seen: u64,
    next: u64,
    expires: u64,
}

impl MixSchedule {
    pub fn status(&self) -> MixPlanStatus {
        self.status
    }

    /// Cancel also advances an empty clock. This fences a submission that
    /// was still checking access when the DJ pressed Stop.
    pub fn cancel(&mut self) {
        self.stop(MixPlanState::Cancelled);
    }
    fn stop(&mut self, why: MixPlanState) {
        self.status.revision = self.status.revision.wrapping_add(1);
        self.status.state = why;
    }
    pub(super) fn check_inputs(&mut self, input: &LineFeed<'_>) {
        if let Some(s) = self.running_mut()
            && (0..DECKS).any(|i| input.replacing(i) && s.guards(i))
        {
            self.stop(MixPlanState::Takeover);
        }
    }
    pub fn renew(&mut self, revision: u64, frame: u64) {
        if revision == self.status.revision
            && let Some(s) = self.running_mut()
        {
            if frame >= s.expires {
                self.stop(MixPlanState::Expired);
            } else {
                s.expires = frame.saturating_add(KEEPALIVE);
            }
        }
    }
    fn running_mut(&mut self) -> Option<&mut Sheet> {
        if self.status.state != MixPlanState::Running {
            return None;
        }
        self.active.as_deref_mut()
    }
    pub(super) fn take_over(&mut self, change: &Change) {
        let Some(s) = self.running_mut() else { return };
        if change.op == Op::Cross
            || change.op == Op::Resume
            || (on_a_deck(change.op) && s.guards(change.side))
            || (change.partner.is_some() && s.guards(change.partner_side()))
        {
            self.stop(MixPlanState::Takeover);
        }
    }
    pub(super) fn limit(&self, now: u64, n: usize) -> usize {
        if self.status.state != MixPlanState::Running {
            return n;
        }
        let Some(s) = &self.active else { return n };
        n.min(s.next.min(s.expires).saturating_sub(now).max(1) as usize)
    }
}

/// Everything else names deck 1 for lack of a deck. New Studio detail is
/// about a deck but comes from the desk, never from the DJ. A corrected grid
/// counts, also an automatic one. The start was worked out on the old grid and
/// would miss the beat.
fn on_a_deck(op: Op) -> bool {
    !op.output_setting()
        && !matches!(
            op,
            Op::Master
                | Op::Mic
                | Op::Sample
                | Op::SampleLevel
                | Op::SelectFx
                | Op::FxParts
                | Op::BeatSelect
                | Op::BeatTarget
                | Op::BeatTime
                | Op::BeatDepth
                | Op::BeatOn
                | Op::DetailedParts
        )
}

impl LevelMove {
    /// Validate against the previous sheet for elapsed time and against the
    /// preceding move on this control for continuity. Nothing is applied here.
    fn validate(
        &self,
        board: &Board,
        clock: &Deck,
        earlier: &[LevelMove],
        previous: Option<&Sheet>,
    ) -> Result<()> {
        let a = self;
        ensure!(a.deck.current(board), "A scheduled deck changed");
        let retained = (a.start as f64) < clock.pos;
        if retained {
            ensure!(
                previous.is_some_and(|s| s.plan.steps.contains(a)),
                "A move already started"
            );
        }
        ensure!(
            a.end > a.start && a.end < clock.length as u64,
            "Timing is outside the remaining track"
        );
        let max = if a.control == MixLevel::Fader { 1. } else { 2. };
        ensure!(
            (0. ..=max).contains(&a.to) && (0. ..=max).contains(&a.from),
            "Invalid mixer level"
        );
        let before = earlier
            .iter()
            .rev()
            .find(|v| v.deck.side == a.deck.side && a.control == v.control);
        let expected = if let Some(prev) = before {
            ensure!(prev.end <= a.start, "Overlapping moves on the same control");
            prev.to
        } else if retained {
            a.from
        } else {
            a.control.read(&board.decks[a.deck.side])
        };
        ensure!(
            (expected - a.from).abs() < 0.0001,
            "A planned level changed"
        );

        Ok(())
    }
}

impl MixPlan {
    fn check_shape(&self) -> Result<()> {
        ensure!(
            self.steps.len() <= LIMIT
                && self.cues.len() <= CUES
                && self.launch.len() <= DECKS
                && !(self.steps.is_empty() && self.cues.is_empty() && self.launch.is_empty()),
            "Check the number of scheduled moves"
        );
        Ok(())
    }
    /// Start the launch on a copy of the desk. The same edits run on the
    /// mixer clock, so a refusal surfaces here, before anything is heard.
    fn rehearse_launch(&self, board: &mut Board) -> Result<()> {
        for deck in &self.launch {
            ensure!(
                deck.current(board) && !board.decks[deck.side].playing,
                "A deck in the start changed"
            );
            board.apply(Actor::Solo, play(*deck, board))?;
        }
        Ok(())
    }
    /// `board` has the launch applied.
    fn rehearse_cues(&self, board: &Board) -> Result<()> {
        let source = self.reference.side;
        let clock = &board.decks[source];
        let mut started = [false; DECKS];
        let mut stopped = [false; DECKS];
        for cue in &self.cues {
            let side = cue.deck.side;
            ensure!(
                side < DECKS && !stopped[side],
                "A deck starts and stops at most once"
            );
            ensure!(
                cue.at as f64 >= clock.pos && cue.at < clock.length as u64,
                "Timing is outside the remaining track"
            );
            let mut at = *board;
            at.decks[source].pos = cue.at as f64;
            if cue.starts() {
                ensure!(
                    cue.deck.current(board) && !board.decks[side].playing && !started[side],
                    "Start a paused deck once"
                );
                at.apply(Actor::Solo, cue.change(&at, self.reference))?;
                started[side] = true;
            } else {
                ensure!(
                    started[side] || board.decks[side].playing,
                    "Only a running deck can stop"
                );
                stopped[side] = true;
            }
        }
        if let Some(end) = self
            .cues
            .iter()
            .find(|c| !c.starts() && c.deck.side == source)
        {
            ensure!(
                self.steps.iter().all(|a| a.end <= end.at)
                    && self.cues.iter().all(|c| c.at <= end.at),
                "The reference deck plays until the last move"
            );
        }
        Ok(())
    }
}

fn play(deck: ClockDeck, board: &Board) -> Change {
    Change::new(deck.side, Op::Play, 0.).on(&board.decks[deck.side])
}

impl Sheet {
    /// A manual change on this deck ends the plan. A deck with nothing left
    /// to do is free, for instance to load the next track.
    fn guards(&self, side: usize) -> bool {
        self.plan.reference.side == side
            || self.waiting_steps().any(|a| a.deck.side == side)
            || self.waiting_cues().any(|c| c.deck.side == side)
            || (!self.launched && self.plan.launch.iter().any(|d| d.side == side))
    }
    fn waiting_steps(&self) -> impl Iterator<Item = &LevelMove> {
        let steps = self.plan.steps.iter().enumerate();
        steps.filter_map(|(i, a)| (self.done & (1 << i) == 0).then_some(a))
    }
    fn waiting_cues(&self) -> impl Iterator<Item = &DeckCue> {
        let first = self.plan.steps.len();
        let cues = self.plan.cues.iter().enumerate();
        cues.filter_map(move |(i, c)| (self.done & (1 << (first + i)) == 0).then_some(c))
    }
    fn can_continue(&self, mixer: &Mixer) -> bool {
        let board = &mixer.board;
        let src = self.plan.reference.side;
        let speed = board.speed(src);
        !mixer.lockstep
            && self.plan.reference.current(board)
            && board.decks[src].playing
            && speed > 0.
            && speed.is_finite()
            && self.waiting_steps().all(|a| a.deck.current(board))
            && self.waiting_cues().all(|c| c.deck.current(board))
    }
    /// Another deck can lead the tempo and the beat of one in the plan. If the
    /// tempo changes or the deck jumps to a new beat, the decks here drift
    /// apart, so it counts as a touch. A leader that leaves a saved loop only
    /// moves it by the rounded frames of that loop.
    fn steady(&self, mix: &Mixer) -> bool {
        let run = mix.frame.saturating_sub(self.seen) as f64;
        (0..DECKS).all(|i| {
            let known = self.speeds[i];
            let d = &mix.board.decks[i];
            known == 0.
                || !self.guards(i)
                || ((mix.board.base_speed(i) / known - 1.).abs() < 1e-4
                    && (!d.playing || (d.pos - self.places[i] - known * run).abs() < JUMP))
        })
    }
    fn note_places(&mut self, mix: &Mixer) {
        self.places = mix.board.decks.each_ref().map(|d| d.pos);
        self.seen = mix.frame;
    }
    /// What the plan itself did to the tempo is not a touch.
    fn note_speeds(&mut self, board: &Board) {
        for (i, speed) in self.speeds.iter_mut().enumerate() {
            *speed = if board.decks[i].playing {
                board.base_speed(i)
            } else {
                0.
            };
        }
    }
    /// The next edit names the deck after this start.
    fn started(&mut self, side: usize) {
        let plan = &mut self.plan;
        let steps = plan.steps.iter_mut().map(|a| &mut a.deck);
        let cues = plan.cues.iter_mut().map(|c| &mut c.deck);
        for deck in std::iter::once(&mut plan.reference)
            .chain(steps)
            .chain(cues)
        {
            if deck.side == side {
                deck.starts = deck.starts.wrapping_add(1);
            }
        }
    }

    /// Every deck starts between the same two samples.
    fn launch(&mut self, mix: &mut Mixer, recorder: &mut Option<Recorder>) -> Result<()> {
        if std::mem::replace(&mut self.launched, true) {
            return Ok(());
        }
        for i in 0..self.plan.launch.len() {
            let deck = self.plan.launch[i];
            ensure!(
                deck.current(&mix.board) && !mix.board.decks[deck.side].playing,
                "A deck in the start changed"
            );
            let m = play(deck, &mix.board);
            perform(mix, recorder, m)?;
            self.started(deck.side);
        }
        Ok(())
    }

    /// Run the due controls on the mixer clock. Save each change at the
    /// same source frame for recording and replay.
    fn tick(&mut self, mix: &mut Mixer, recorder: &mut Option<Recorder>) -> Result<()> {
        let frame = mix.frame;
        let src = self.plan.reference.side;
        let speed = mix.board.speed(src);
        let pos = mix.board.decks[src].pos;
        let due = |at: u64| frame.saturating_add(((at as f64 - pos) / speed).ceil().max(1.) as u64);
        let mut next = u64::MAX;
        for (index, a) in self.plan.steps.iter().enumerate() {
            let mask = 1u64 << index;
            if self.done & mask != 0 {
                continue;
            }
            if pos < a.start as f64 {
                next = next.min(due(a.start));
                continue;
            }
            let value = if pos >= a.end as f64 {
                self.done |= mask;

                a.to
            } else {
                next = next.min(due(a.end)).min(frame.saturating_add(TICK));
                let p = ((pos - a.start as f64) / (a.end - a.start) as f64) as f32;
                a.from + (a.to - a.from) * p
            };
            let deck = &mix.board.decks[a.deck.side];
            if a.control.read(deck) == value {
                continue;
            }
            let m = Change::new(a.deck.side, a.control.op(), value as f64).on(deck);
            perform(mix, recorder, m)?;
        }
        for index in 0..self.plan.cues.len() {
            let mask = 1u64 << (self.plan.steps.len() + index);
            if self.done & mask != 0 {
                continue;
            }
            let cue = self.plan.cues[index];
            if pos < cue.at as f64 {
                next = next.min(due(cue.at));
                continue;
            }
            self.done |= mask;
            // A deck that ran out has already stopped.
            if cue.starts() || mix.board.decks[cue.deck.side].playing {
                let m = cue.change(&mix.board, self.plan.reference);
                perform(mix, recorder, m)?;
            }
            if cue.starts() {
                self.started(cue.deck.side);
            }
        }
        self.next = next;

        Ok(())
    }
}

fn perform(mix: &mut Mixer, recorder: &mut Option<Recorder>, m: Change) -> Result<()> {
    mix.apply_planned(m)?;
    if let Some(recorder) = recorder {
        recorder.event(Event {
            who: Actor::Solo,
            at: mix.frame,
            seq: mix.seq,
            change: m,
            board: mix.board,
        });
    }
    Ok(())
}

impl Live {
    /// Called from the control thread. Validate the full replacement before
    /// committing any part of it. A later ramp must meet its predecessor.
    pub fn schedule_mix(&mut self, revision: u64, mut plan: MixPlan) -> Result<MixPlanStatus> {
        ensure!(
            revision == self.schedule.status.revision,
            "The mix plan changed"
        );
        ensure!(
            !self.mix.lockstep
                && self.clock.is_none()
                && self.mix.accepted_sequence() == self.mix.seq,
            "Wait for pending controls on a solo desk"
        );
        plan.check_shape()?;
        plan.steps.sort_unstable_by_key(|a| a.start);
        // The reference stops last, after everything else at that moment.
        let source = plan.reference.side;
        plan.cues
            .sort_unstable_by_key(|c| (c.at, !c.starts(), c.deck.side == source));
        let now = &self.mix.board;
        ensure!(
            plan.reference.current(now),
            "Choose a running reference deck"
        );
        ensure!(
            plan.levels.iter().all(|l| l.hold(now)),
            "A planned level changed"
        );
        let mut begun = *now;
        plan.rehearse_launch(&mut begun)?;
        let clock = &begun.decks[source];
        ensure!(
            clock.playing && begun.speed(source) > 0.,
            "Choose a running reference deck"
        );
        let previous = self.schedule.active.as_deref().filter(|sheet| {
            self.schedule.status.state == MixPlanState::Running
                && self.mix.frame < sheet.expires
                && plan.reference == sheet.plan.reference
        });
        let mut done = 0u64;
        for (i, a) in plan.steps.iter().enumerate() {
            a.validate(now, clock, &plan.steps[..i], previous)?;
            if (a.end as f64) < clock.pos {
                done |= 1 << i;
            }
        }
        plan.rehearse_cues(&begun)?;
        let frame = self.mix.frame;
        self.schedule.status = MixPlanStatus {
            revision: revision.wrapping_add(1),
            state: MixPlanState::Running,
            finished: done.count_ones() as usize,
            total: plan.steps.len() + plan.cues.len(),
        };
        let mut sheet = Box::new(Sheet {
            launched: plan.launch.is_empty(),
            plan,
            done,
            speeds: [0.; DECKS],
            places: [0.; DECKS],
            seen: frame,
            next: frame,
            expires: frame.saturating_add(KEEPALIVE),
        });
        // A touch can land before the next slice.
        sheet.note_speeds(&self.mix.board);
        sheet.note_places(&self.mix);
        self.schedule.active = Some(sheet);
        Ok(self.schedule.status)
    }

    /// Runs between render slices. Never allocate, wait, load a clip, call a
    /// model or send a UI notification from this path. Keep the finished
    /// sheet for the control thread to reclaim on a later replacement.
    pub(super) fn advance_schedule(&mut self) {
        let Some(s) = self.schedule.running_mut() else {
            return;
        };
        let frame = self.mix.frame;
        if frame >= s.expires {
            self.schedule.stop(MixPlanState::Expired);
            return;
        }
        if !s.steady(&self.mix) {
            self.schedule.stop(MixPlanState::Takeover);
            return;
        }
        s.note_places(&self.mix);
        if frame < s.next {
            return;
        }

        let before = self.mix.seq;
        let lost = self.clock.is_some()
            || s.launch(&mut self.mix, &mut self.recorder).is_err()
            || !s.can_continue(&self.mix)
            || s.tick(&mut self.mix, &mut self.recorder).is_err();
        self.mix.follow_planned(self.mix.seq - before);
        if lost {
            self.schedule.stop(MixPlanState::Takeover);
            return;
        }
        s.note_speeds(&self.mix.board);
        s.note_places(&self.mix);
        let finished = s.done.count_ones() as usize;
        let complete = finished == s.plan.steps.len() + s.plan.cues.len();
        self.schedule.status.finished = finished;
        if complete {
            self.schedule.status.state = MixPlanState::Finished;
        }
    }
}
