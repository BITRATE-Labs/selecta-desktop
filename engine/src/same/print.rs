//! A small fingerprint per track, to find the few tracks worth comparing.
//! This is Chromaprint's algorithm 2: 32 bits for every 0.124 seconds, from
//! the twelve notes of the scale over the 2 seconds around it. It survives
//! codecs, loudness and small speed changes. It can't tell a vocal from an
//! instrumental, so it never decides anything.
use super::{Current, STOPPED, collect_while};
use crate::Stereo;
use anyhow::{Result, ensure};
use rustfft::{FftPlanner, num_complex::Complex};

const RATE: f64 = 11025.;
const FRAME: usize = 4096;
const HOP: usize = 1365;
const ROWS: usize = 16;
const BLUR: [f32; 5] = [0.25, 0.75, 1., 0.75, 0.25];
const LOW: usize = 10; // 28 Hz
const HIGH: usize = 1308; // 3520 Hz

// shape, first note, notes, frames, thresholds
type Shape = (u8, usize, usize, usize, [f32; 3]);
#[rustfmt::skip]
const SHAPES: [Shape; 16] = [
    (0, 4, 3, 15, [1.98215, 2.35817, 2.63523]),
    (4, 4, 6, 15, [-1.03809, -0.651211, -0.282167]),
    (1, 0, 4, 16, [-0.298702, 0.119262, 0.558497]),
    (3, 8, 2, 12, [-0.105439, 0.0153946, 0.135898]),
    (3, 4, 4, 8, [-0.142891, 0.0258736, 0.200632]),
    (4, 0, 3, 5, [-0.826319, -0.590612, -0.368214]),
    (1, 2, 2, 9, [-0.557409, -0.233035, 0.0534525]),
    (2, 7, 3, 4, [-0.0646826, 0.00620476, 0.0784847]),
    (2, 6, 2, 16, [-0.192387, -0.029699, 0.215855]),
    (2, 1, 3, 2, [-0.0397818, -0.00568076, 0.0292026]),
    (5, 10, 1, 15, [-0.53823, -0.369934, -0.190235]),
    (3, 6, 2, 10, [-0.124877, 0.0296483, 0.139239]),
    (2, 1, 1, 14, [-0.101475, 0.0225617, 0.231971]),
    (3, 5, 6, 4, [-0.0799915, -0.00729616, 0.063262]),
    (1, 9, 2, 12, [-0.272556, 0.019424, 0.302559]),
    (3, 4, 2, 14, [-0.164292, -0.0321188, 0.0846339]),
];

/// The fingerprint of a decoded track: 32 bytes a second.
pub fn print(sound: &[Stereo]) -> Vec<u32> {
    print_while(sound, &|| true).expect("uninterrupted fingerprint")
}

/// Stop between batches if the caller needs the processor for playback.
pub fn print_while(sound: &[Stereo], current: Current) -> Result<Vec<u32>> {
    let reduced = reduce(sound, current)?;
    let notes = notes(&reduced, current)?;
    ensure!(current(), STOPPED);
    Ok(items(&notes))
}

/// 48 kHz stereo to 11025 Hz mono. Only sound below 3520 Hz is looked at, so
/// the filter may be short: what folds back lands above that.
fn reduce(sound: &[Stereo], current: Current) -> Result<Vec<f32>> {
    ensure!(current(), STOPPED);
    const TAPS: usize = 96;
    const HALF: usize = TAPS / 2;
    use std::f64::consts::PI;
    let bank: Vec<[f32; TAPS]> = (0..147)
        .map(|p| {
            let row: [f64; TAPS] = std::array::from_fn(|i| {
                let t = i as f64 + 1. - HALF as f64 - f64::from(p) / 147.;
                let (x, w) = (PI * t * 11000. / 48000., PI * t / HALF as f64);
                (if x == 0. { 1. } else { x.sin() / x })
                    * (0.42 + 0.5 * w.cos() + 0.08 * (2. * w).cos())
            });
            let sum: f64 = row.iter().sum();
            row.map(|v| (v / sum) as f32)
        })
        .collect();
    let mut padded = Vec::with_capacity(sound.len() + TAPS);
    padded.resize(HALF - 1, 0.);
    for block in sound.chunks(65536) {
        ensure!(current(), STOPPED);
        padded.extend(block.iter().map(|s| (s[0] + s[1]) / 2.));
    }
    padded.resize(sound.len() + TAPS, 0.);
    let count = (sound.len() as u64 * 147 / 640) as usize;
    collect_while(count, 16384, current, |i| {
        let at = i as u64 * 640;
        let from = &padded[(at / 147) as usize..][..TAPS];
        let mut sum = [0f32; 16];
        for (x, w) in from
            .as_chunks::<16>()
            .0
            .iter()
            .zip(bank[(at % 147) as usize].as_chunks::<16>().0)
        {
            for k in 0..16 {
                sum[k] += x[k] * w[k];
            }
        }
        sum.iter().sum()
    })
}

/// Energy of the twelve notes in each frame.
fn notes(sound: &[f32], current: Current) -> Result<Vec<[f32; 12]>> {
    let count = sound.len().checked_sub(FRAME).map_or(0, |n| n / HOP + 1);
    let turn = std::f64::consts::TAU / (FRAME - 1) as f64;
    let window: Vec<f32> = (0..FRAME)
        .map(|i| (0.54 - 0.46 * (i as f64 * turn).cos()) as f32)
        .collect();
    let note: Vec<usize> = (0..HIGH)
        .map(|i| {
            let octave = (i.max(1) as f64 * RATE / FRAME as f64 / 27.5).log2();
            (12. * octave.rem_euclid(1.)) as usize
        })
        .collect();
    let fft = FftPlanner::new().plan_fft_forward(FRAME);
    let mut z = vec![Complex::default(); FRAME];
    let mut scratch = vec![Complex::default(); fft.get_inplace_scratch_len()];
    let mut out = Vec::with_capacity(count + 1);
    // Two real frames per transform.
    for k in (0..count).step_by(2) {
        if k.is_multiple_of(32) {
            ensure!(current(), STOPPED);
        }
        let a = &sound[k * HOP..][..FRAME];
        let b = &sound[(k + 1).min(count - 1) * HOP..][..FRAME];
        for i in 0..FRAME {
            z[i] = Complex::new(a[i], b[i]) * (window[i] * 32768.);
        }
        fft.process_with_scratch(&mut z, &mut scratch);
        let mut two = [[0f32; 12]; 2];
        for i in LOW..HIGH {
            let (x, y) = (z[i], z[FRAME - i].conj());
            two[0][note[i]] += (x + y).norm_sqr() * 0.25;
            two[1][note[i]] += (x - y).norm_sqr() * 0.25;
        }
        out.extend(two);
    }
    out.truncate(count);
    Ok(out)
}

fn items(notes: &[[f32; 12]]) -> Vec<u32> {
    let rows: Vec<[f32; 12]> = notes
        .windows(BLUR.len())
        .map(|near| {
            let mut v = [0f32; 12];
            for (row, w) in near.iter().zip(BLUR) {
                for (v, c) in v.iter_mut().zip(row) {
                    *v += w * c;
                }
            }
            let size = v.iter().map(|x| x * x).sum::<f32>().sqrt();
            v.map(|x| if size < 0.01 { 0. } else { x / size })
        })
        .collect();
    let limits = SHAPES.map(|s| s.4.map(f32::exp));
    rows.windows(ROWS)
        .map(|rows| {
            let mut sum = [[0f32; 13]; ROWS + 1];
            for x in 0..ROWS {
                let mut line = 0.;
                for y in 0..12 {
                    line += rows[x][y];
                    sum[x + 1][y + 1] = sum[x][y + 1] + line;
                }
            }
            let area = |x0: usize, y0: usize, x1: usize, y1: usize| {
                sum[x1][y1] - sum[x0][y1] - sum[x1][y0] + sum[x0][y0]
            };
            let mut bits = 0;
            for (&(shape, y, h, w, _), limits) in SHAPES.iter().zip(&limits) {
                let all = area(0, y, w, y + h);
                let a = match shape {
                    0 => all,
                    1 => area(0, y + h / 2, w, y + h),
                    2 => area(w / 2, y, w, y + h),
                    3 => area(0, y + h / 2, w / 2, y + h) + area(w / 2, y, w, y + h / 2),
                    4 => area(0, y + h / 3, w, y + 2 * (h / 3)),
                    _ => area(w / 3, y, 2 * (w / 3), y + h),
                };
                let ratio = (1. + a) / (1. + all - a);
                let level = limits.iter().filter(|&&t| ratio >= t).count();
                bits = bits << 2 | [0, 1, 3, 2][level];
            }
            bits
        })
        .collect()
}

/// A track looking for others that could hold the same recording.
pub struct Search {
    /// Each different item and where it is, in order.
    items: Vec<(u32, i32)>,
    /// Which leading halves occur at all, to skip nearly everything else.
    seen: Vec<bool>,
}
impl Search {
    pub fn new(print: &[u32]) -> Self {
        // An item that stays the same is silence or a held note.
        let mut items: Vec<_> = (0..print.len())
            .filter(|&i| i == 0 || print[i] != print[i - 1])
            .map(|i| (print[i], i as i32))
            .collect();
        items.sort_unstable();
        let mut seen = vec![false; 1 << 16];
        for (item, _) in &items {
            seen[(item >> 16) as usize] = true;
        }
        Self { items, seen }
    }
    /// How many items agree at one steady distance. The other track may run
    /// a little faster or slower.
    pub fn votes(&self, other: &[u32]) -> usize {
        self.votes_while(other, &|| true)
            .expect("uninterrupted search")
    }

    /// Fall back to a bounded table for a highly repetitive track. Most
    /// pairs have few, if any, matching items and need no table at all.
    pub fn votes_while(&self, other: &[u32], current: Current) -> Result<usize> {
        ensure!(current(), STOPPED);
        let mut lags = vec![];
        for i in (0..other.len()).step_by(EVERY) {
            lags.extend(self.lags(other, i));
            if lags.len() > 2048 {
                return self.repeated(other, current);
            }
        }
        lags.sort_unstable();
        let mut from = 0;
        let mut best = 0;
        for to in 0..lags.len() {
            while lags[to] - lags[from] > DRIFT as i32 {
                from += 1;
            }
            best = best.max(to + 1 - from);
        }
        Ok(best)
    }

    fn lags(&self, other: &[u32], i: usize) -> impl Iterator<Item = i32> + '_ {
        let item = other[i];
        let from = if !self.seen[(item >> 16) as usize] || (i > 0 && other[i - 1] == item) {
            self.items.len()
        } else {
            self.items.partition_point(|x| x.0 < item)
        };
        self.items[from..]
            .iter()
            .take_while(move |x| x.0 == item)
            .map(move |x| i as i32 - x.1)
    }

    fn repeated(&self, other: &[u32], current: Current) -> Result<usize> {
        // Shift negative offsets up so that the earliest one is at zero.
        let shift = self.items.iter().map(|x| x.1).max().unwrap_or(0);
        let mut counts = vec![0usize; shift as usize + other.len()];
        for i in (0..other.len()).step_by(EVERY) {
            if i.is_multiple_of(128) {
                ensure!(current(), STOPPED);
            }
            for lag in self.lags(other, i) {
                counts[(shift + lag) as usize] += 1;
            }
        }
        Ok(counts
            .windows(DRIFT + 1)
            .map(|c| c.iter().sum())
            .max()
            .unwrap_or(0))
    }
}
const DRIFT: usize = 4;
const EVERY: usize = 2;
/// Fewer agreeing items than this happen by chance.
pub const ENOUGH: usize = 8;
