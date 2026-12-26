//! Every DJ in a room hears the same mix, sample for sample. A join long
//! into the set goes live on a settled copy (`Warm::skip`), which is only
//! close to it. The exact mix is made on a worker at low priority, from the
//! room's moves, and takes over once it has caught up with the live one.
use super::*;

/// Mixed per step on the worker. New moves and tracks reach it in between.
const CHUNK: u64 = 10 * RATE as u64;

pub(super) struct Replay {
    pub pair: u64,
    /// The mix to begin with, until the join is live.
    pub first: Option<Box<rejoin::Warm>>,
    /// Moves since its last step began.
    pub moves: Vec<Move>,
    /// Also the tracks the room has let go of since.
    pub clips: Clips,
    since: f64,
}
impl Client {
    /// A desktop join: the mixer to go live with. If the exact mix is too far
    /// behind, that is a settled copy, and `replay` holds the exact one.
    pub(super) fn join(&mut self, pair: u64, history: Vec<Move>, t: u64) -> Result<rejoin::Warm> {
        let exact = self
            .resume(&history, t)
            .unwrap_or_else(|| rejoin::Warm::new(history.clone(), t));
        if t <= exact.mix.frame + rejoin::SETTLE {
            return Ok(exact);
        }
        self.replay = Some(Replay {
            pair,
            first: Some(Box::new(exact)),
            moves: vec![],
            clips: self.clips.clone(),
            since: self.now(),
        });
        let mut w = rejoin::Warm::new(history, t);
        w.skip(rejoin::SETTLE, &self.clips)?;
        Ok(w)
    }
    /// A rejoin goes on from the exact mix it had, if the room still has
    /// every move since.
    fn resume(&self, history: &[Move], t: u64) -> Option<rejoin::Warm> {
        let mut l = self.live.lock();
        l.exact.take()?;
        let edits = |b: &Board| b.decks.map(|d| (d.id, d.rev, d.starts));
        let i = history.iter().position(|m| m.event.seq == l.mix.seq)?;
        let same = history[i].event.at <= l.mix.frame
            && l.mix.frame <= t
            && edits(&history[i].event.board) == edits(&l.mix.board)
            && history.get(i + 1).is_none_or(|m| m.event.at >= l.mix.frame);
        if !same {
            return None;
        }
        // The desk still shows the decks while this catches up.
        let mut shown = Mixer::default();
        shown.frame = l.mix.frame;
        shown.seq = l.mix.seq;
        shown.board = l.mix.board;
        shown.phones = l.mix.phones;
        shown.clips = l.mix.clips.clone();
        let mut mix = std::mem::replace(&mut l.mix, shown);
        mix.clear_queue();
        Some(rejoin::Warm {
            mix,
            history: history[i + 1..].iter().cloned().collect(),
            target: t,
        })
    }
    /// The exact mix after a step: mix on, or take it over. Without it, the
    /// settled mix plays on.
    pub(super) fn replayed(&mut self, w: Result<Box<rejoin::Warm>>) {
        if let Err(e) = w.and_then(|w| self.replay_on(w)) {
            self.replay = None;
            crate::log(format!("room: no exact mix after this join: {e}"));
        }
    }
    fn replay_on(&mut self, mut w: Box<rejoin::Warm>) -> Result<()> {
        let r = self.replay.as_mut().context("no join to finish")?;
        w.history.extend(r.moves.drain(..));
        r.clips
            .extend(self.clips.iter().map(|(k, c)| (*k, c.clone())));
        w.target = self.live.lock().mix.frame;
        if w.target > w.mix.frame + WARM_STEP {
            let (pair, clips, done) = (r.pair, r.clips.clone(), self.done.clone());
            thread::Builder::new()
                .name("room-exact".into())
                .spawn(move || {
                    scheduler::background();
                    let result = w.step(CHUNK, &clips).map(|_| w);
                    let _ = done.send(Done::Exact(pair, result));
                })?;
            return Ok(());
        }
        w.step(u64::MAX, &r.clips)?;
        let settled = {
            // What the device played during that step, and no more.
            let mut l = self.live.lock();
            l.at_boundary();
            w.target = l.mix.frame;
            w.step(u64::MAX, &r.clips)?;
            l.become_exact(w.mix)?
        };
        drop(settled);
        let since = r.since;
        self.replay = None;
        crate::log(format!(
            "room: exact mix {:.1} s after joining",
            (self.now() - since) / 1000.
        ));
        Ok(())
    }
}
