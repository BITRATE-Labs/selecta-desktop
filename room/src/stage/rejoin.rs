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

/// Audio a desktop that has it all mixes before it goes live (`Warm::skip`). The
/// master bus rider waits 3 s to measure, then lifts at most 6 dB at 0.5
/// dB/s, so a shorter preroll goes live quieter than the room for up to
/// 15 s. A held cut or a lift above the default can still differ longer.
pub(super) const SETTLE: u64 = 20 * RATE as u64;

/// The join's mixer, built in bounded steps so the caller keeps reading its
/// socket between steps. Moves and the target may be extended; moves after
/// the target stay queued. Each step takes the caller's clips as they are
/// then, so a track or pad prepared during the join is mixed too.
pub(super) struct Warm {
    pub mix: Mixer,
    pub history: VecDeque<Move>,
    pub target: u64,
}
impl Warm {
    pub(super) fn new(history: Vec<Move>, target: u64) -> Self {
        let mut mix = Mixer::default();
        mix.lockstep = true;
        // The clock's first move is at frame 0 and has Auto gain's setting.
        mix.start_at(history.first().map_or(target, |m| m.event.at));
        Self {
            mix,
            history: history.into(),
            target,
        }
    }
    /// Join near the target instead of replaying the whole history: start
    /// from the board of the last move before `target - preroll`, advanced
    /// to that frame, and replay only the rest. The board is the room's
    /// canonical state; the preroll settles the stretchers, filters and
    /// master bus (`SETTLE`).
    /// The mix is close to the host's, not the same: key lock and Auto gain
    /// work in steps counted from their own start, and older effect tails are
    /// lost. A desktop DJ only plays it until it has the exact one
    /// (client/exact.rs).
    pub(super) fn skip(&mut self, preroll: u64, clips: &Clips) -> Result<()> {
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
        let p = prepare(&item, clips);
        check(&p)?;
        self.mix.start_at(start);
        bind(&mut self.mix, &p.event.board.sampler, clips)?;
        self.mix.install(p);
        self.mix.late = 0;
        Ok(())
    }
    /// Render at most about `budget` frames. True once at the target.
    pub(super) fn step(&mut self, budget: u64, clips: &Clips) -> Result<bool> {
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
            let p = prepare(&item, clips);
            check(&p)?;
            forward(mix, item.event.at);
            // A historical, stopped pad may have been replaced before the DJ joined.
            bind(mix, &p.event.board.sampler, clips)?;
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

#[cfg(test)]
mod tests {
    use super::*;

    fn clip(index: usize) -> Arc<Clip> {
        let mut data = vec![];
        selecta_engine::demo::synth(index, RATE as usize * 40, |s| {
            data.push(s.map(|x| f32::from(x) / 32768.));
            Ok(())
        })
        .unwrap();
        Arc::new(Clip::new(Id([index as u8 + 1; 32]), data))
    }

    /// Deck `deck` starts playing clip `key` at `at`, on the room's
    /// performance master bus, its fader low enough for the rider to lift.
    fn play(board: &mut Board, at: u64, seq: u64, deck: usize, key: Key, c: &Clip) -> Move {
        board.output = MasterBus::performance();
        board.output.rider_max = 6.;
        let d = &mut board.decks[deck];
        d.id = c.id;
        d.length = c.frames();
        d.marks.bpm = 174.;
        d.fader = 0.3;
        d.playing = true;
        let mut slots = [None; DECKS];
        for (i, s) in slots.iter_mut().enumerate().take(deck + 1) {
            *s = Some(i as Key + 1);
        }
        slots[deck] = Some(key);
        Move {
            event: Event {
                at,
                seq,
                who: Actor::System,
                change: Change::new(deck, Op::Play, 1.),
                board: *board,
            },
            slots,
        }
    }

    /// RMS of each 10 ms of the master output.
    fn envelope(mix: &mut Mixer, seconds: u64) -> Vec<f32> {
        let mut out = vec![];
        let mut temp = [Output::default(); BLOCK];
        let (mut power, mut n) = (0., 0);
        let end = mix.frame + seconds * u64::from(RATE);
        while mix.frame < end {
            let k = mix.slice_len((end - mix.frame) as usize);
            mix.render(&mut temp[..k]);
            for o in &temp[..k] {
                power += o.master[0] * o.master[0] + o.master[1] * o.master[1];
                n += 1;
                if n == RATE / 100 {
                    out.push((power / n as f32).sqrt());
                    (power, n) = (0., 0);
                }
            }
        }
        out
    }

    // Found in review: a desktop DJ joining at "now" with a quarter
    // second of preroll went live about 1 dB under the host, because the
    // master bus rider had not measured and lifted yet. With `SETTLE` its
    // mix matches a full replay of the set from go-live on.
    #[test]
    fn a_desktop_join_settles_the_master_bus_like_a_full_replay() -> Result<()> {
        let clips: Clips = [(1, clip(0)), (2, clip(1))].into_iter().collect();
        let mut board = Board::default();
        let second = 2 * u64::from(RATE);
        let history = vec![
            play(&mut board, 0, 1, 0, 1, &clips[&1]),
            play(&mut board, second, 2, 1, 2, &clips[&2]),
        ];
        let now = 30 * u64::from(RATE);
        let mut host = Warm::new(history.clone(), now);
        ensure!(host.step(u64::MAX, &clips)?);
        let heard = envelope(&mut host.mix, 5);
        let joined = |preroll| -> Result<Vec<f32>> {
            let mut w = Warm::new(history.clone(), now);
            w.skip(preroll, &clips)?;
            ensure!(w.history.is_empty(), "joins from the second board");
            while !w.step(4800, &clips)? {}
            Ok(envelope(&mut w.mix, 5))
        };
        let worst = |e: Vec<f32>| {
            e.iter()
                .zip(&heard)
                .map(|(x, y)| (x - y).abs() / y.max(1e-3))
                .fold(0f32, f32::max)
        };
        assert!(worst(joined(PAGE as u64)?) > 0.1, "the old preroll differs");
        let off = worst(joined(SETTLE)?);
        assert!(off <= 1e-3, "{off}");
        Ok(())
    }

    // What a browser guest is promised (docs/Rooms.md). It joins with a
    // quarter second of preroll. Within a second its mix is the host's, but
    // for Auto gain: that starts at unity, so where the host has lifted a
    // quiet set the guest is quieter, by the lift at most and never louder,
    // until its own Auto gain has measured and lifted as far.
    #[test]
    fn a_browser_join_differs_only_by_the_lift_and_catches_up() -> Result<()> {
        const NOW: u64 = 18;
        let clips: Clips = [(1, clip(0)), (2, clip(1))].into_iter().collect();
        // Per second from go-live: the guest's lowest and highest 10 ms in
        // dB against the host's.
        let compare = |auto: bool| -> Result<Vec<(f32, f32)>> {
            let mut board = Board::default();
            let mut history = vec![
                play(&mut board, 0, 1, 0, 1, &clips[&1]),
                play(&mut board, 2 * u64::from(RATE), 2, 1, 2, &clips[&2]),
            ];
            for m in &mut history {
                m.event.board.output.rider = auto;
            }
            let run = |browser: bool| -> Result<Vec<f32>> {
                let mut w = Warm::new(history.clone(), NOW * u64::from(RATE));
                if browser {
                    w.skip(stage::listen::PREROLL, &clips)?;
                }
                while !w.step(4800, &clips)? {}
                Ok(envelope(&mut w.mix, 18))
            };
            let (host, guest) = (run(false)?, run(true)?);
            Ok(host
                .chunks(100)
                .zip(guest.chunks(100))
                .map(|(h, g)| {
                    let db = h
                        .iter()
                        .zip(g)
                        .map(|(h, g)| 20. * (g.max(1e-6) / h.max(1e-6)).log10());
                    (
                        db.clone().fold(f32::MAX, f32::min),
                        db.fold(f32::MIN, f32::max),
                    )
                })
                .collect())
        };
        let same = |s: &[(f32, f32)]| s.iter().all(|&(low, high)| low >= -0.01 && high <= 0.01);

        let plain = compare(false)?;
        // Upward compression builds up with its 300 ms attack.
        assert!(plain[0].0 >= -1. && plain[0].1 <= 0.5, "{plain:?}");
        assert!(plain[1].0 >= -0.05 && plain[1].1 <= 0.01, "{plain:?}");
        assert!(same(&plain[2..]), "{plain:?}");

        let lift = 6.;
        let auto = compare(true)?;
        assert!(auto[0].1 < -3., "the host had lifted: {auto:?}");
        assert!(
            auto.iter()
                .all(|&(low, high)| low >= -lift - 0.5 && high <= 0.01),
            "{auto:?}"
        );
        assert!(same(&auto[15..]), "{auto:?}");
        Ok(())
    }

    // A deck finishes loading while a desktop guest catches up: Prepare
    // adds the clip after the warm began, then the Ready move arrives.
    // The warm mixes it from the caller's clips, not from a snapshot.
    #[test]
    fn a_track_prepared_during_the_join_is_mixed() -> Result<()> {
        let c = clip(0);
        let mut board = Board::default();
        let mut first = play(&mut board, 0, 1, 0, 1, &c);
        first.event.board.decks[0] = Deck::default();
        let mut w = Warm::new(vec![first], u64::from(RATE));
        let mut clips = Clips::new();
        ensure!(!w.step(4800, &clips)?);
        clips.insert(1, c);
        w.history
            .push_back(play(&mut board, 9600, 2, 0, 1, &clips[&1]));
        while !w.step(4800, &clips)? {}
        assert!(w.mix.clips[0].is_some(), "the deck has its audio");
        Ok(())
    }

    // The clock drops the moves from before the oldest loaded track. A DJ who
    // joins after that still gets the room's mix, Auto gain included.
    #[test]
    fn a_join_without_the_first_tracks_moves_gets_the_exact_mix() -> Result<()> {
        let second = u64::from(RATE);
        let mut clips: Clips = [(1, clip(0)), (2, clip(1))].into_iter().collect();
        let mut board = Board::default();
        let mut first = play(&mut board, 0, 1, 0, 1, &clips[&1]);
        first.event.board.decks = Board::default().decks;
        let mut history = vec![
            first,
            play(&mut board, second / 3, 2, 0, 1, &clips[&1]),
            play(&mut board, 5 * second + 777, 3, 0, 2, &clips[&2]),
        ];
        let d = &mut history[2].event.board.decks[0];
        (d.pos, d.rev, d.lock, d.pitch) = (0., 1, true, 2.);
        // Loud enough that Auto gain is not at its most, where any count of
        // its steps gives the same level.
        d.fader = 1.;
        let now = 35 * second + 1234;
        let mut host = Warm::new(history.clone(), now);
        ensure!(host.step(u64::MAX, &clips)?);
        clips.remove(&1);
        let mut late = Warm::new(history.split_off(2), now);
        while !late.step(4800, &clips)? {}
        let (mut a, mut b) = ([Output::default(); BLOCK], [Output::default(); BLOCK]);
        for _ in 0..3 * RATE as usize / BLOCK {
            host.mix.render(&mut a);
            late.mix.render(&mut b);
            for (a, b) in a.iter().zip(&b) {
                assert_eq!(a.master.map(f32::to_bits), b.master.map(f32::to_bits));
            }
        }
        assert!(a.iter().any(|x| x.master != [0.; 2]));
        Ok(())
    }
}
