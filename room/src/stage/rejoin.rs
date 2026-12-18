//! Recreate the active signal on a worker. Late arrivals and reconnects
//! never start a deck from zero and never send a button press to catch up.
use super::*;
pub(super) type Clips = HashMap<Key, Arc<Clip>>;

pub(super) fn prepare(m: &Move, clips: &Clips) -> Prepared {
    let audio = std::array::from_fn(|i| {
        let d = m.event.board.decks[i];
        if !d.ready() {
            return None;
        }
        let c = clips.get(&m.slots[i]?)?;
        (c.id == d.id && c.frames() == d.length).then(|| c.clone())
    });
    Prepared {
        event: m.event,
        clips: audio,
    }
}
pub(super) fn forward(mix: &mut Mixer, target: u64) {
    let mut temp = [Output::default(); BLOCK];
    while mix.frame < target {
        let n = mix.slice_len((target - mix.frame) as usize);
        mix.render(&mut temp[..n]);
    }
}
pub(super) fn bind(mix: &mut Mixer, sampler: &Sampler, clips: &Clips) -> Result<()> {
    if sampler.mask == 0 {
        return Ok(());
    }
    for cut in sampler.cuts.iter().flatten().copied() {
        if !mix.sample_ready(&cut) {
            let id = cut.id();
            if let Some(clip) = clips
                .values()
                .find(|c| c.id == id && (0..c.frames().div_ceil(PAGE)).all(|i| c.page(i).is_some()))
            {
                mix.prepare_sample(cut, clip.clone())?;
            }
        }
    }
    Ok(())
}

fn check(p: &Prepared) -> Result<()> {
    ensure!(
        p.event
            .board
            .decks
            .iter()
            .all(|d| d.leader < DECKS && d.length <= MAX_FRAMES)
            && p.event.board.beat_fx.valid()
            && p.event.board.sampler.valid(),
        "Invalid deck history"
    );
    Ok(())
}

pub(super) fn warm(history: Vec<Move>, clips: Clips, target: u64) -> Result<Mixer> {
    let mut w = Warm::new(history, clips, target);
    w.step(u64::MAX)?;
    ensure!(w.history.is_empty(), "Room history is out of order");
    Ok(w.mix)
}

/// `warm` in bounded steps, so a caller without a worker thread can keep
/// reading its socket between steps. Moves and the target may be extended;
/// moves after the target stay queued.
pub(super) struct Warm {
    pub mix: Mixer,
    pub history: VecDeque<Move>,
    pub target: u64,
    clips: Clips,
}
impl Warm {
    pub(super) fn new(history: Vec<Move>, clips: Clips, target: u64) -> Self {
        let mut mix = Mixer::default();
        mix.lockstep = true;
        mix.frame = history.first().map_or(target, |m| m.event.at);
        Self {
            mix,
            history: history.into(),
            target,
            clips,
        }
    }
    /// Join near the target instead of replaying the whole history: start
    /// from the board of the last move before `target - preroll`, advanced
    /// to that frame, and replay only the rest. The board is the room's
    /// canonical state; the preroll settles the stretchers and filters.
    /// Effect tails older than the preroll are lost, and the mix is no longer
    /// bit-identical to the host's.
    pub(super) fn skip(&mut self, preroll: u64) -> Result<()> {
        let start = self.target.saturating_sub(preroll);
        let mut last = None;
        while self.history.front().is_some_and(|m| m.event.at <= start) {
            last = self.history.pop_front();
        }
        let Some(item) = last else { return Ok(()) };
        ensure!(
            item.event.seq > self.mix.seq,
            "Room history is out of order"
        );
        let p = prepare(&item, &self.clips);
        check(&p)?;
        self.mix.frame = start;
        bind(&mut self.mix, &p.event.board.sampler, &self.clips)?;
        self.mix.install(p);
        self.mix.late = 0;
        Ok(())
    }
    /// Render at most about `budget` frames. True once at the target.
    pub(super) fn step(&mut self, budget: u64) -> Result<bool> {
        let stop = self.mix.frame.saturating_add(budget);
        let mix = &mut self.mix;
        loop {
            let next = self
                .history
                .front()
                .map(|m| m.event.at)
                .filter(|at| *at <= self.target);
            if next.unwrap_or(self.target) > stop {
                forward(mix, stop);
                return Ok(false);
            }
            if next.is_none() {
                break;
            }
            let item = self.history.pop_front().unwrap();
            ensure!(
                item.event.seq > mix.seq && (mix.frame..=self.target).contains(&item.event.at),
                "Room history is out of order"
            );
            let p = prepare(&item, &self.clips);
            check(&p)?;
            forward(mix, item.event.at);
            // A historical, stopped pad may have been replaced before the DJ joined.
            bind(mix, &p.event.board.sampler, &self.clips)?;
            mix.install(p);
        }
        forward(mix, self.target);
        ensure!(
            mix.board
                .sampler
                .cuts
                .iter()
                .flatten()
                .all(|c| mix.sample_ready(c)),
            "Active sample is still loading"
        );
        mix.levels = Levels::default();
        Ok(true)
    }
}
