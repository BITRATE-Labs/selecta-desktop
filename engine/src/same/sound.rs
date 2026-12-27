//! What a comparison needs of a decoded track, and its transforms.
use super::{Current, STOPPED, collect_while};
use crate::Stereo;
use anyhow::{Result, ensure};
pub(super) use rustfft::num_complex::Complex32 as C;
use rustfft::{Fft, FftPlanner};
use std::{
    cell::RefCell,
    collections::HashMap,
    f64::consts::PI,
    hash::{DefaultHasher, Hasher},
    sync::{Arc, OnceLock},
};

pub(super) const SR: f64 = 24000.;
const HOP: usize = 240; // 10 ms
pub(super) const EB: usize = 8;
const EDGES: [usize; EB + 1] = [1, 4, 7, 13, 26, 52, 86, 128, 214];

type Plans = HashMap<(usize, bool), Arc<dyn Fft<f32>>>;
thread_local!(static PLANS: RefCell<Plans> = RefCell::default());
pub(super) fn fft(x: &mut [C], back: bool) {
    let n = x.len();
    let plan = PLANS.with_borrow_mut(|p| {
        let new = || {
            let mut f = FftPlanner::new();
            if back {
                f.plan_fft_inverse(n)
            } else {
                f.plan_fft_forward(n)
            }
        };
        p.entry((n, back)).or_insert_with(new).clone()
    });
    plan.process(x);
}
pub(super) fn hann(n: usize) -> Vec<f32> {
    let turn = 2. * PI / n as f64;
    (0..n)
        .map(|i| (0.5 - 0.5 * (turn * (i as f64 + 0.5)).cos()) as f32)
        .collect()
}
/// `u` runs from -1 to 1.
fn blackman(u: f64) -> f64 {
    0.42 + 0.5 * (PI * u).cos() + 0.08 * (2. * PI * u).cos()
}
fn sinc(t: f64) -> f64 {
    if t.abs() < 1e-12 {
        1.
    } else {
        (PI * t).sin() / (PI * t)
    }
}

/// A decoded track, made ready to compare with several others.
pub struct Sound {
    /// Hash of every 48 kHz sample.
    pub(super) exact: u64,
    pub(super) secs: f64,
    /// Middle and side at 24 kHz.
    pub(super) ms: Vec<[f32; 2]>,
    /// Changes of level in eight bands, one row per 10 ms.
    pub(super) env: Vec<[f32; EB]>,
    /// Loudness of each 50 ms in dB, and what counts as loud in this track.
    pub(super) level: Vec<f32>,
    pub(super) loud: f32,
    /// No side signal worth the name.
    pub(super) mono: bool,
}
impl Sound {
    /// `data` at 48 kHz, as `decode` gives it.
    pub fn new(data: &[Stereo]) -> Self {
        Self::new_while(data, &|| true).expect("uninterrupted preparation")
    }
    /// Prepare a track in short batches. Nothing partial escapes a stop.
    pub fn new_while(data: &[Stereo], current: Current) -> Result<Self> {
        ensure!(current(), STOPPED);
        let mut hash = DefaultHasher::new();
        for block in data.chunks(65536) {
            ensure!(current(), STOPPED);
            for v in block {
                hash.write_u64(u64::from(v[0].to_bits()) << 32 | u64::from(v[1].to_bits()));
            }
        }
        let ms = halve(data, current)?;
        let level = collect_while(ms.len().div_ceil(1200), 64, current, |i| {
            let c = &ms[i * 1200..((i + 1) * 1200).min(ms.len())];
            let sum: f32 = c.iter().map(|v| v[0] * v[0] + v[1] * v[1]).sum();
            10. * (sum / c.len() as f32 + 1e-12).log10()
        })?;
        let mut sorted = level.clone();
        sorted.sort_by(f32::total_cmp);
        let mut power = [0.; 2];
        for block in ms.chunks(65536) {
            ensure!(current(), STOPPED);
            for v in block {
                power[0] += f64::from(v[0] * v[0]);
                power[1] += f64::from(v[1] * v[1]);
            }
        }
        Ok(Self {
            exact: hash.finish(),
            secs: data.len() as f64 / 48000.,
            mono: power[1] < power[0] * 1e-4,
            env: envelope(&ms, current)?,
            loud: sorted.get(sorted.len() * 9 / 10).copied().unwrap_or(-120.),
            level,
            ms,
        })
    }
    /// Whether half a second around `t` holds sound.
    pub(super) fn active(&self, t: f64) -> bool {
        let n = self.level.len();
        let i = (t * 20.) as usize;
        self.level[i.saturating_sub(5).min(n)..(i + 5).min(n)]
            .iter()
            .any(|v| *v > self.loud - 45.)
    }
    /// Seconds between two moments that are less than `under` dB below the
    /// loud parts.
    pub(super) fn heard(&self, from: f64, to: f64, under: f32) -> f64 {
        let at = |t: f64| ((t.max(0.) * 20.) as usize).min(self.level.len());
        let loud = |v: &&f32| **v > self.loud - under;
        let (from, to) = (at(from), at(to).max(at(from)));
        self.level[from..to].iter().filter(loud).count() as f64 / 20.
    }
}

/// Half-band low pass, then every other sample as middle and side.
fn halve(x: &[Stereo], current: Current) -> Result<Vec<[f32; 2]>> {
    const T: usize = 31;
    let taps: Vec<f32> = (0..=T)
        .map(|i| (blackman(i as f64 / (T + 1) as f64) * 0.48 * sinc(i as f64 * 0.48)) as f32)
        .collect();
    let filter = |w: &[Stereo]| {
        let mut v = [w[T][0] * taps[0], w[T][1] * taps[0]];
        for (k, t) in taps.iter().enumerate().skip(1) {
            for c in 0..2 {
                v[c] += t * (w[T - k][c] + w[T + k][c]);
            }
        }
        [(v[0] + v[1]) * 0.5, (v[0] - v[1]) * 0.5]
    };
    // Only the two edges need padding. Avoid a second full-length stereo copy.
    collect_while(x.len() / 2, 16384, current, |i| {
        let middle = 2 * i;
        if middle >= T && middle + T < x.len() {
            return filter(&x[middle - T..=middle + T]);
        }
        let mut edge = [[0.; 2]; 2 * T + 1];
        let first = T.saturating_sub(middle);
        let src = &x[middle.saturating_sub(T)..(middle + T + 1).min(x.len())];
        edge[first..first + src.len()].copy_from_slice(src);
        filter(&edge)
    })
}

fn envelope(ms: &[[f32; 2]], current: Current) -> Result<Vec<[f32; EB]>> {
    const N: usize = 512;
    let w = hann(N);
    let mut out: Vec<[f32; EB]> = collect_while(ms.len() / HOP, 128, current, |f| {
        let mut z = [C::default(); N];
        for ((z, v), w) in z.iter_mut().zip(&ms[f * HOP..]).zip(&w) {
            *z = C::new(v[0] * w, v[1] * w);
        }
        fft(&mut z, false);
        std::array::from_fn(|b| {
            (EDGES[b]..EDGES[b + 1])
                .map(|k| z[k].norm_sqr() + z[N - k].norm_sqr())
                .sum()
        })
    })?;
    // In each band, how far a moment is from the second around it.
    let n = out.len();
    for b in 0..EB {
        ensure!(current(), STOPPED);
        let mean = out.iter().map(|r| r[b]).sum::<f32>() / n as f32 + 1e-12;
        let x: Vec<f64> = out
            .iter()
            .map(|r| f64::from((r[b] / mean + 1e-3).ln()))
            .collect();
        let mut sum = vec![0.; n + 1];
        for i in 0..n {
            sum[i + 1] = sum[i] + x[i];
        }
        let y: Vec<f64> = (0..n)
            .map(|i| {
                let (p, q) = (i.saturating_sub(50), (i + 51).min(n));
                x[i] - (sum[q] - sum[p]) / (q - p) as f64
            })
            .collect();
        let sd = (y.iter().map(|v| v * v).sum::<f64>() / n as f64).sqrt() + 1e-9;
        for (r, y) in out.iter_mut().zip(y) {
            r[b] = (y / sd).clamp(-4., 4.) as f32;
        }
    }
    Ok(out)
}

/// `x` at a fractional position.
pub(super) fn sample(x: &[[f32; 2]], pos: f64) -> [f32; 2] {
    const TAPS: usize = 32;
    const BEFORE: isize = TAPS as isize / 2 - 1;
    const PHASES: usize = 512;
    static TABLE: OnceLock<Vec<[f32; TAPS]>> = OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let tap = |p: usize, i: usize| {
            let t = i as f64 - BEFORE as f64 - p as f64 / PHASES as f64;
            let u = t / (TAPS / 2) as f64;
            (if u.abs() >= 1. { 0. } else { blackman(u) } * sinc(t)) as f32
        };
        (0..=PHASES)
            .map(|p| std::array::from_fn(|i| tap(p, i)))
            .collect()
    });
    let get = |i: isize| match usize::try_from(i) {
        Ok(i) => x.get(i).copied().unwrap_or_default(),
        Err(_) => [0.; 2],
    };
    let (i, f) = (pos.floor() as isize, pos - pos.floor());
    if !(1e-4..=1. - 1e-4).contains(&f) {
        return get(i + isize::from(f > 0.5));
    }
    let p = f * PHASES as f64;
    let (h, g, m) = (&table[p as usize], &table[p as usize + 1], p.fract() as f32);
    let from = i - BEFORE;
    let mut out = [0.; 2];
    let mut add = |k: usize, v: [f32; 2]| {
        let c = h[k] + m * (g[k] - h[k]);
        out[0] += c * v[0];
        out[1] += c * v[1];
    };
    let inside = usize::try_from(from)
        .ok()
        .and_then(|from| x.get(from..from + TAPS));
    if let Some(near) = inside.and_then(|v| <&[[f32; 2]; TAPS]>::try_from(v).ok()) {
        for (k, v) in near.iter().enumerate() {
            add(k, *v);
        }
    } else {
        for k in 0..TAPS {
            add(k, get(from + k as isize));
        }
    }
    out
}
