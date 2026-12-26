//! The fast display path is independent of React, collection scans, full desk
//! snapshots and recording. No allocations, I/O or waiting under the mix lock.
use super::*;
#[derive(Serialize)]
pub struct Motion {
    at: u64,
    decks: [Head; DECKS],
    levels: Levels,
    #[serde(skip_serializing_if = "Option::is_none")]
    review: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    seeks: Option<u64>,
    /// Sound load now and its recent worst, in percent. Only the desktop app
    /// fills it in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub load: Option<[u16; 2]>,
}
#[derive(Serialize)]
struct Head {
    id: Id,
    rev: u64,
    pos: f64,
    speed: f64,
    remaining: u32,
    loop_in: f64,
    loop_out: f64,
    starts: u32,
}
impl Core {
    // A whole file uses at most 64,000 groups of four bytes. Return one
    // contiguous buffer instead of serializing 256,000 JSON numbers. Clone
    // the immutable source under its lock and copy bytes after releasing it.
    pub fn waveform(&self, id: Id) -> Result<Vec<u8>> {
        let session = {
            let mode = self.mode.lock();
            match &*mode {
                Mode::Review(_, player) => {
                    let player = player.clone();
                    drop(mode);
                    let history = player.lock().history.clone();
                    if let Some(bins) = history.previews.get(&id) {
                        return Ok(bins.as_flattened().to_vec());
                    }
                    None
                }
                Mode::Active(s) => Some((s.status.clone(), s.live.clone())),
            }
        };
        if let Some((status, live)) = session {
            // The compact room overview is for peers without local audio.
            let active = self.lib.cached(id).or_else(|| {
                live.lock()
                    .mix
                    .clips
                    .iter()
                    .flatten()
                    .find(|c| c.id == id)
                    .cloned()
            });
            if let Some(clip) = active
                .as_ref()
                .filter(|c| !c.remote() && !c.peaks.is_empty())
            {
                return Ok(clip.peaks.as_flattened().to_vec());
            }
            let bins = status
                .lock()
                .group
                .as_ref()
                .and_then(|g| g.previews.get(&id))
                .cloned();
            if let Some(bins) = bins {
                return Ok(bins.as_flattened().to_vec());
            }
            if let Some(clip) = active.filter(|c| !c.peaks.is_empty()) {
                return Ok(clip.peaks.as_flattened().to_vec());
            }
        }
        let clip = match self.lib.cached(id) {
            Some(clip) => clip,
            None => self.lib.load(id)?,
        };
        Ok(clip.peaks.as_flattened().to_vec())
    }

    /// Two bytes per waveform bin, measured when the track was loaded. Empty
    /// when only the room's compact overview is here.
    pub fn wave_swings(&self, id: Id) -> Vec<u8> {
        let clip = self.lib.cached(id).or_else(|| match &*self.mode.lock() {
            Mode::Review(..) => None,
            Mode::Active(s) => s
                .live
                .lock()
                .mix
                .clips
                .iter()
                .flatten()
                .find(|c| c.id == id)
                .cloned(),
        });
        clip.map_or_else(Vec::new, |c| c.swings.as_flattened().to_vec())
    }

    pub fn part_window(&self, query: detail::WaveRegion) -> Result<Vec<u8>> {
        let clip = {
            let mode = self.mode.lock();
            match &*mode {
                Mode::Review(_, p) => p.lock().source_clip(query.id),
                Mode::Active(s) => s
                    .live
                    .lock()
                    .mix
                    .clips
                    .iter()
                    .flatten()
                    .find(|c| c.id == query.id)
                    .cloned(),
            }
        }
        .context("Track changed")?;
        query.measure(&clip)
    }
    pub fn motion(&self) -> Option<Motion> {
        let mode = self.mode.try_lock()?;
        let (at, board, levels, review, seeks) = match &*mode {
            Mode::Active(session) => {
                let live = session.live.try_lock()?;
                (live.mix.frame, live.mix.board, live.mix.levels, None, None)
            }
            Mode::Review(_, player) => {
                let (history, cursor, playing, seeks) = {
                    let p = player.try_lock()?;
                    (p.history.clone(), p.cursor, p.playing, p.seeks)
                };
                // The controls stay at their historical screen sample. Only the
                // moving needles and meters follow the recorder's sample clock.
                let heard = history.inspect(cursor);
                (
                    cursor,
                    heard.sound,
                    heard.row.levels,
                    Some(playing),
                    Some(seeks),
                )
            }
        };
        drop(mode);
        let decks = std::array::from_fn(|i| {
            let d = board.decks[i];
            let regular = !d.jog.touch && !d.jog.scratch && !d.jog.reverse;
            Head {
                id: d.id,
                rev: d.rev,
                pos: d.pos,
                speed: if review != Some(false) && d.ready() && d.sounding() {
                    board.speed(i)
                } else {
                    0.
                },
                remaining: d.jog.frames,
                loop_in: if regular { d.loop_in } else { 0. },
                loop_out: if regular { d.loop_out } else { 0. },
                starts: d.starts,
            }
        });
        Some(Motion {
            at,
            decks,
            levels,
            review,
            seeks,
            load: None,
        })
    }
}
