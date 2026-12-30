//! Solo mixer automation. Times are source frames on one running reference
//! deck. The render loop owns the clock, including between UI snapshots.
use super::*;

const LIMIT: usize = 48;
const KEEPALIVE: u64 = RATE as u64 * 12;
const TICK: u64 = RATE as u64 / 100;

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
    reference: ClockDeck,
    steps: Vec<LevelMove>,
    watched: [bool; DECKS],
    done: u64,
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
            && s.watched
                .iter()
                .enumerate()
                .any(|(i, watched)| *watched && input.replacing(i))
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
            || (change.side < DECKS && s.watched[change.side])
            || (change.partner.is_some()
                && s.watched
                    .get(change.partner_side())
                    .copied()
                    .unwrap_or(false))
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
                previous.is_some_and(|s| s.steps.contains(a)),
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

impl Sheet {
    fn can_continue(&self, mixer: &Mixer) -> bool {
        let board = &mixer.board;
        let src = self.reference.side;
        let speed = board.speed(src);
        !mixer.lockstep
            && mixer.accepted_sequence() == mixer.seq
            && self.reference.current(board)
            && board.decks[src].playing
            && speed > 0.
            && speed.is_finite()
            && self.steps.iter().all(|a| a.deck.current(board))
    }

    /// Run the due controls on the mixer clock. Save each change at the
    /// same source frame for recording and replay.
    fn tick(&mut self, mix: &mut Mixer, recorder: &mut Option<Recorder>) -> Result<()> {
        let frame = mix.frame;
        let src = self.reference.side;
        let speed = mix.board.speed(src);
        let pos = mix.board.decks[src].pos;
        let due = |at: u64| frame.saturating_add(((at as f64 - pos) / speed).ceil().max(1.) as u64);
        let mut next = u64::MAX;
        for (index, a) in self.steps.iter().enumerate() {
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

            mix.apply_level(m)?;
            if let Some(recorder) = recorder {
                recorder.event(Event {
                    who: Actor::Solo,
                    at: frame,
                    seq: mix.seq,
                    change: m,
                    board: mix.board,
                });
            }
        }
        self.next = next;

        Ok(())
    }
}

impl Live {
    /// Called from the control thread. Validate the full replacement before
    /// committing any part of it. A later ramp must meet its predecessor.
    pub fn schedule_mix(
        &mut self,
        revision: u64,
        reference: ClockDeck,
        mut steps: Vec<LevelMove>,
    ) -> Result<MixPlanStatus> {
        let b = &self.mix.board;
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
        ensure!(
            (1..=LIMIT).contains(&steps.len()),
            "Check the number of scheduled moves"
        );
        ensure!(
            reference.current(b) && b.decks[reference.side].playing && b.speed(reference.side) > 0.,
            "Choose a running reference deck"
        );
        let clock = &b.decks[reference.side];
        steps.sort_unstable_by_key(|a| a.start);
        let previous = self.schedule.active.as_deref().filter(|sheet| {
            self.schedule.status.state == MixPlanState::Running
                && self.mix.frame < sheet.expires
                && reference == sheet.reference
        });
        let mut done = 0u64;
        let mut watched = [false; DECKS];
        watched[reference.side] = true;
        for (i, a) in steps.iter().enumerate() {
            a.validate(b, clock, &steps[..i], previous)?;
            watched[a.deck.side] = true;
            if (a.end as f64) < clock.pos {
                done |= 1 << i;
            }
        }
        let frame = self.mix.frame;
        self.schedule.status = MixPlanStatus {
            revision: revision.wrapping_add(1),
            state: MixPlanState::Running,
            finished: done.count_ones() as usize,
            total: steps.len(),
        };
        self.schedule.active = Some(Box::new(Sheet {
            reference,
            steps,
            watched,
            done,
            next: frame,
            expires: frame.saturating_add(KEEPALIVE),
        }));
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
        if frame < s.next {
            return;
        }

        if self.clock.is_some()
            || !s.can_continue(&self.mix)
            || s.tick(&mut self.mix, &mut self.recorder).is_err()
        {
            self.schedule.stop(MixPlanState::Takeover);
            return;
        }
        let finished = s.done.count_ones() as usize;
        let complete = finished == s.steps.len();
        self.schedule.status.finished = finished;
        if complete {
            self.schedule.status.state = MixPlanState::Finished;
        }
    }
}
