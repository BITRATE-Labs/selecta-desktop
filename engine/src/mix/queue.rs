//! Queued moves and the forecast after their last sample.
use super::*;

impl Mixer {
    /// Apply a prevalidated solo change on this exact sample. The caller has
    /// applied the moves due by now and records this one like a manual one.
    pub(crate) fn apply_planned(&mut self, m: Change) -> Result<()> {
        ensure!(
            !self.lockstep
                && self.pending.len() <= 16
                && matches!(
                    m.op,
                    Op::Fader
                        | Op::Low
                        | Op::Mid
                        | Op::High
                        | Op::Trim
                        | Op::Play
                        | Op::Pause
                        | Op::AlignPoint
                ),
            "Mixer is busy"
        );
        self.board.apply(Actor::Solo, m)?;
        self.processors.forget_plan();
        self.seq += 1;
        self.follow_planned();
        Ok(())
    }
    /// A press may be waiting for its beat. It now comes one move later, on a
    /// desk that includes this change.
    fn follow_planned(&mut self) {
        let mut board = self.board;
        let mut at = self.frame;
        for Prepared { event, .. } in &mut self.pending {
            event.seq += 1;
            board.advance(event.at.saturating_sub(at));
            if board.apply(event.who, event.change).is_ok() {
                event.board = board;
            }
            at = event.at;
        }
    }
    /// Last accepted action, including actions waiting in the audio queue.
    pub fn accepted_sequence(&self) -> u64 {
        self.pending.back().map_or(self.seq, |p| p.event.seq)
    }
    pub fn forecast(&self) -> (u64, u64, Board, [Option<Arc<Clip>>; DECKS]) {
        if let Some(x) = self.pending.back() {
            (x.event.at, x.event.seq, x.event.board, x.clips.clone())
        } else {
            (self.frame, self.seq, self.board, self.clips.clone())
        }
    }
    pub fn pending(&self) -> impl Iterator<Item = Event> + '_ {
        self.pending.iter().map(|x| x.event)
    }
    /// Set aside only moves scheduled after the current sample. A solo desk
    /// can insert an immediate stop, then rebuild the remaining beat gestures.
    pub fn take_future(&mut self) -> VecDeque<Prepared> {
        let due = self.pending.partition_point(|p| p.event.at <= self.frame);
        self.pending.split_off(due)
    }
    pub fn check_queue_capacity(&self, count: usize) -> Result<()> {
        ensure!(
            count <= 1024usize.saturating_sub(self.pending.len()),
            "Control queue full"
        );
        Ok(())
    }
    pub fn queue(&mut self, p: Prepared) -> Result<()> {
        p.validate()?;
        ensure!(
            self.kit.prepared(&p.event.board.sampler),
            "The sample is still loading. Press the pad again when ready"
        );
        let e = p.event;
        self.check_queue_capacity(1)?;
        let (_, seq, _, _) = self.forecast();
        ensure!(
            e.seq > seq && self.pending.back().is_none_or(|v| v.event.at <= e.at),
            "Obsolete event"
        );
        self.pending.push_back(p);
        Ok(())
    }
}
