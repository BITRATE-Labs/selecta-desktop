//! The fast display path is independent of React, collection scans, full desk
//! snapshots and recording. No allocations, I/O or waiting under the mix lock.
use super::*;
use parking_lot::lock_api::{Mutex, MutexGuard, RawMutex};
use std::time::{Duration, Instant};

const PATIENCE: Duration = Duration::from_millis(2);
/// The mixer holds its lock for a part of every block. An answer without a
/// place costs the window a whole reading, so ask again for a moment. Never
/// stand in line: the sound may want the lock next.
fn soon<R: RawMutex, T>(lock: &Mutex<R, T>) -> Option<MutexGuard<'_, R, T>> {
    let mut guard = lock.try_lock();
    if guard.is_none() {
        let until = Instant::now() + PATIENCE;
        while guard.is_none() && Instant::now() < until {
            std::thread::yield_now();
            guard = lock.try_lock();
        }
    }
    guard
}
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
    /// Mixer frames until a stop that is already planned.
    #[serde(skip_serializing_if = "Option::is_none")]
    stops: Option<u64>,
    loop_in: f64,
    loop_out: f64,
    starts: u32,
}

// Two partial copies can cover different parts of an edit. Only switch to
// another partial copy if it includes every page already here and adds more.
fn extends_picture(current: &Clip, other: &Clip) -> bool {
    let mut more = false;
    for i in 0..current.frames().div_ceil(PAGE) {
        match (current.page(i), other.page(i)) {
            (Some(_), None) => return false,
            (None, Some(_)) => more = true,
            _ => {}
        }
    }
    more
}

impl Core {
    /// The clip the mix or the replay plays, or the room's before its deck is
    /// ready.
    pub fn clip(&self, id: Id) -> Option<Arc<Clip>> {
        self.clip_sources(id).into_iter().flatten().next()
    }
    fn clip_sources(&self, id: Id) -> [Option<Arc<Clip>>; DECKS + 1] {
        let mut clips = [const { None }; DECKS + 1];
        match &*self.mode.lock() {
            Mode::Review(_, p) => clips[0] = p.lock().source_clip(id),
            Mode::Active(s) => {
                if let Some(group) = &s.status.lock().group {
                    clips[DECKS] = group.clips.get(&id).cloned();
                }
                let live = s.live.lock();
                for (slot, clip) in clips.iter_mut().zip(&live.mix.clips) {
                    *slot = clip.as_ref().filter(|c| c.id == id).cloned();
                }
            }
        }
        clips
    }
    // During a supplier change the mixer can still hold the earlier clip.
    // A picture without the trailing "arriving" byte has all its measured bins.
    fn deck_wave(&self, id: Id, draw: impl Fn(&Clip) -> Vec<u8>) -> Option<Vec<u8>> {
        let mut clips = self.clip_sources(id).into_iter().flatten();
        let mut current = clips.next()?;
        let mut wave = draw(&current);
        for other in clips {
            if wave.len().is_multiple_of(6) {
                break;
            }
            if Arc::ptr_eq(&current, &other) || other.frames() != current.frames() {
                continue;
            }
            let candidate = draw(&other);
            if candidate.len().is_multiple_of(6) || extends_picture(&current, &other) {
                current = other;
                wave = candidate;
            }
        }
        Some(wave)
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
        let own = self
            .lib
            .cached(id)
            .or_else(|| self.lib.arriving(id).map(|track| track.clip.clone()));
        if let Some(clip) = own {
            return Ok(draw(&clip));
        }
        if let Some(wave) = self.deck_wave(id, draw) {
            return Ok(wave);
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
        let mode = soon(&self.mode)?;
        let mut stops = [None; DECKS];
        let (at, board, levels, review, seeks) = match &*mode {
            Mode::Active(session) => {
                let live = soon(&session.live)?;
                let mix = &live.mix;
                for e in mix.pending() {
                    for (stop, d) in stops.iter_mut().zip(&e.board.decks) {
                        if stop.is_none() && !d.playing {
                            *stop = Some(e.at.saturating_sub(mix.frame));
                        }
                    }
                }
                (mix.frame, mix.board, mix.levels, None, None)
            }
            Mode::Review(_, player) => {
                let (history, cursor, playing, seeks) = {
                    let p = soon(player)?;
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
                stops: stops[i].filter(|_| d.playing),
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
