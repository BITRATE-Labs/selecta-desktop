//! Sample a short stretch of already decoded program audio on the mixer clock.
//! No second render, waiting for a download, or delay on the output.
use super::*;

pub(super) const PERIOD: u64 = RATE as u64 / 50;
const INTERVAL: usize = RATE as usize * 80 / 1000;
const SLICES: usize = 6;
const POINTS: usize = 48;

pub(super) struct Outlook {
    pub sustained: f32,
    pub quietest: f32,
    pub loudest: f32,
}

#[derive(Clone, Copy)]
struct Lane<'a> {
    clip: &'a Clip,
    pos: f64,
    speed: f64,
    scale: f32,
}

impl Lane<'_> {
    fn sample(self, offset: usize) -> Option<Stereo> {
        let i = (self.pos + self.speed * offset as f64) as usize;
        // Missing pages must neither count as underruns nor predict silence.
        let x = self.clip.page(i / PAGE)?.get(i % PAGE)?;
        Some([x[0] * self.scale, x[1] * self.scale])
    }
}

// Evenly spaced samples alone can miss an entire tone at a multiple of
// the sampling frequency. Stagger the points within each interval.
const fn probes() -> [[usize; POINTS]; SLICES] {
    let mut times = [[0; POINTS]; SLICES];
    let mut seed = 7u32;
    let mut i = 0;
    while i < POINTS * SLICES {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        times[i / POINTS][i % POINTS] =
            i * INTERVAL / POINTS + (seed >> 16) as usize % (INTERVAL / POINTS);
        i += 1;
    }
    times
}
const TIMES: [[usize; POINTS]; SLICES] = probes();

fn estimate(lanes: &[Lane<'_>]) -> Option<Outlook> {
    let mut energy = [0.; SLICES];
    for (window, points) in energy.iter_mut().zip(&TIMES) {
        let mut sum = 0.;
        for &offset in points {
            let mut x = [0.; 2];
            for lane in lanes {
                let s = lane.sample(offset)?;
                x[0] += s[0];
                x[1] += s[1];
            }
            sum += x[0] * x[0] + x[1] * x[1];
        }
        *window = sum / (2 * POINTS) as f32;
    }
    // Two loud observations separated by a full slice. A single transient,
    // even on a slice boundary, belongs to the existing peak limiter.
    let sustained = energy[0]
        .min(energy[2])
        .max(energy[1].min(energy[3]))
        .max(energy[2].min(energy[4]));
    Some(Outlook {
        sustained,
        quietest: energy.into_iter().fold(f32::INFINITY, f32::min),
        loudest: energy.into_iter().fold(0., f32::max),
    })
}

fn predictable(deck: &Deck, speed: f64) -> bool {
    deck.playing
        && deck.jog.straight()
        && speed > 0.
        && !deck.holding
        && !deck.key_preview
        && deck.parts == parts::ALL
        && !deck.part_eq
        && !deck.looping()
        && deck.pad_fx == 0
}

impl Mixer {
    fn predicted_lane(&self, i: usize, speed: f64, gain: f32) -> Option<Lane<'_>> {
        let d = &self.board.decks[i];
        // A filtered source cannot be assumed to retain its bass.
        if !predictable(d, speed) || self.board.fx.active(d) || d.low != d.mid || d.high != d.mid {
            return None;
        }
        Some(Lane {
            clip: self.clips[i].as_deref()?,
            pos: d.pos,
            speed,
            scale: gain * d.input_gain() * d.mid,
        })
    }

    fn outlook(&self, speeds: &[f64; DECKS], gains: &[f32; DECKS]) -> Option<Outlook> {
        if self.board.sampler.mask != 0
            || self.board.beat_fx.on
            || self.mic.on
            || self.room_mic.strip.on
        {
            return None;
        }
        let mut sources = [None; DECKS];
        let mut n = 0;
        for (i, deck) in self.board.decks.iter().enumerate() {
            if gains[i] == 0. || deck.trim == 0. {
                continue;
            }
            if self.line_on[i] {
                return None;
            }
            if !deck.sounding() || deck.parts == 0 {
                continue;
            }
            sources[n] = Some(self.predicted_lane(i, speeds[i], gains[i])?);
            n += 1;
        }
        let first = sources[0]?;
        let lanes = sources.map(|s| s.unwrap_or(first));
        estimate(&lanes[..n])
    }
    pub(super) fn predict(
        &mut self,
        speeds: &[f64; DECKS],
        gains: &[f32; DECKS],
        bus: &output::Block,
    ) {
        let future = if self.processors.listening(bus) {
            self.outlook(speeds, gains)
        } else {
            None
        };
        self.processors.plan(future, bus);
    }
}
