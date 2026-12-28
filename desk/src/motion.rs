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
    /// The clip the mix or the replay plays, or the room's before its deck is
    /// ready.
    pub fn clip(&self, id: Id) -> Option<Arc<Clip>> {
        let mut room = None;
        let playing = match &*self.mode.lock() {
            Mode::Review(_, p) => p.lock().source_clip(id),
            Mode::Active(s) => {
                if let Some(group) = &s.status.lock().group {
                    room = group.clips.get(&id).cloned();
                }
                let live = s.live.lock();
                live.mix
                    .clips
                    .iter()
                    .flatten()
                    .find(|c| c.id == id)
                    .cloned()
            }
        };
        playing.or(room)
    }
    // A whole file uses at most 64,000 bins of six bytes. Return one contiguous
    // buffer instead of serializing 384,000 JSON numbers, and copy it after
    // releasing every lock.
    pub fn waveform(&self, id: Id) -> Result<Vec<u8>> {
        self.waveform_with_detail(id, false)
    }
    pub fn waveform_with_detail(&self, id: Id, detailed: bool) -> Result<Vec<u8>> {
        let draw = |clip: &Clip| {
            if detailed {
                clip.display_wave()
            } else {
                clip.wave()
            }
        };
        // This computer's own copy is whole, also while a room sends the same.
        // Another computer of this DJ sends its whole picture first.
        let arriving = self.lib.arriving(id).map(|track| track.clip.clone());
        let own = self.lib.cached(id).or(arriving);
        if let Some(clip) = own.or_else(|| self.clip(id)) {
            return Ok(draw(&clip));
        }
        // A replay keeps an outline of each track for computers without it.
        let history = match &*self.mode.lock() {
            Mode::Review(_, p) => Some(p.lock().history.clone()),
            Mode::Active(_) => None,
        };
        if let Some(peaks) = history.as_ref().and_then(|h| h.previews.get(&id)) {
            let swings = Clip::even_swings(peaks);
            return Ok([peaks.as_flattened(), swings.as_flattened()].concat());
        }
        Ok(draw(self.lib.load(id)?.as_ref()))
    }

    pub fn part_window(&self, query: detail::WaveRegion) -> Result<Vec<u8>> {
        let clip = self.clip(query.id).context("Track changed")?;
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
