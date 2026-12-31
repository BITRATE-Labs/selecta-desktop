//! Queued moves and the forecast after their last sample.
use super::*;

impl Mixer {
    /// Apply a prevalidated solo change on this exact sample. The caller has
    /// applied the moves due by now, records this one like a manual one and
    /// calls `follow_planned` after the last of them.
    pub(crate) fn apply_planned(&mut self, m: Change) -> Result<()> {
        ensure!(
            !self.lockstep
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
        Ok(())
    }
    /// Presses may be waiting for their beat. They now come after these
    /// planned moves, on a desk that includes them. Once for all the moves of
    /// one sample, however long the line is.
    pub(crate) fn follow_planned(&mut self, moves: u64) {
        if moves == 0 {
            return;
        }
        let mut board = self.board;
        let mut at = self.frame;
        for Prepared { event, .. } in &mut self.pending {
            event.seq += moves;
            board.advance(event.at.saturating_sub(at));
            // One that no longer applies changes nothing.
            let mut next = board;
            if next.apply(event.who, event.change).is_ok() {
                board = next;
            }
            event.board = board;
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
    pub fn due(&mut self) -> Option<Event> {
        if self.pending.front()?.event.at > self.frame {
            return None;
        }
        let mut p = self.pending.pop_front()?;
        let e = p.event;
        // Apply ordered moves to the running local transport, even after a
        // network stall. Advancing a stale board snapshot would seek the other
        // deck and skip the attack of a late Play. Only recovery uses a snapshot.
        if !self.lockstep && e.change.op != Op::Resume && e.seq == self.seq + 1 {
            let mut local = self.board;
            if local.apply(e.who, e.change).is_ok() {
                if e.at < self.frame {
                    self.late += 1;
                    p.event.at = self.frame;
                }
                p.event.board = local;
            } else if e.who == Actor::Solo {
                // A planned move came first and left this press nothing to do.
                self.seq = e.seq;
                return Some(e);
            }
            // A load that did not land left its clip in the moves after it.
            for (i, d) in p.event.board.decks.iter().enumerate() {
                let fits = |c: &Option<Arc<Clip>>| c.as_ref().is_some_and(|c| c.id == d.id);
                if !fits(&p.clips[i]) && fits(&self.clips[i]) {
                    p.clips[i] = self.clips[i].clone();
                }
            }
        }
        self.install(p);
        Some(e)
    }
}
