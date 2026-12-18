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

pub(super) fn warm(history: Vec<Move>, clips: Clips, target: u64) -> Result<Mixer> {
    let mut mix = Mixer::default();
    mix.lockstep = true;
    mix.frame = history.first().map_or(target, |m| m.event.at);
    for item in history {
        ensure!(
            item.event.seq > mix.seq && (mix.frame..=target).contains(&item.event.at),
            "Room history is out of order"
        );
        let p = prepare(&item, &clips);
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
        forward(&mut mix, item.event.at);
        // A historical, stopped pad may have been replaced before the DJ joined.
        bind(&mut mix, &p.event.board.sampler, &clips)?;
        mix.install(p);
    }
    forward(&mut mix, target);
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
    Ok(mix)
}
