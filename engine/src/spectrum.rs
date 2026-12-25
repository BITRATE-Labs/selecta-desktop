//! An optional local tap. Audio only copies to its preallocated buffer while
//! requested. Windowing, FFT, logarithmic bands and JSON run on the reader.
use crate::{Output, RATE, Stereo};
use rustfft::{Fft, FftPlanner, num_complex::Complex32};
use serde::Serialize;
use std::sync::{Arc, OnceLock};
const N: usize = 8192;
pub fn buffer() -> Vec<Stereo> {
    vec![[0.; 2]; N]
}
pub struct Tap {
    ring: Vec<Stereo>,
    head: usize,
    phones: bool,
    remaining: usize,
}
impl Default for Tap {
    fn default() -> Self {
        Self {
            ring: buffer(),
            head: 0,
            phones: false,
            remaining: 0,
        }
    }
}
impl Tap {
    pub fn write(&mut self, frames: &[Output]) {
        if self.remaining == 0 {
            return;
        }
        self.remaining = self.remaining.saturating_sub(frames.len());
        for frame in frames {
            self.ring[self.head] = if self.phones {
                frame.phones
            } else {
                frame.master
            };
            self.head = (self.head + 1) & (N - 1);
        }
    }
    /// Stage yields to the headphone analyser. Switching the bus would
    /// erase its history every time the two readers alternate.
    pub fn read_master_if_available(&mut self, into: &mut [Stereo]) -> bool {
        if self.phones && self.remaining > 0 {
            return false;
        }
        self.read(false, into);
        true
    }

    /// Where the next frame lands. Two readings tell a reader how much is new.
    pub fn head(&self) -> usize {
        self.head
    }

    pub fn read(&mut self, phones: bool, into: &mut [Stereo]) {
        if self.remaining == 0 || self.phones != phones {
            self.ring.fill([0.; 2]);
            self.phones = phones;
        }
        self.remaining = RATE as usize;
        let tail = N - self.head;
        into[..tail].copy_from_slice(&self.ring[self.head..]);
        into[tail..].copy_from_slice(&self.ring[..self.head]);
    }
}
#[derive(Debug, Serialize)]
pub struct Reading {
    pub rms: f32,
    pub peak: f32,
    pub bands: [f32; 30],
}
fn db(x: f64) -> f32 {
    (10. * x.max(1e-12).log10()) as f32
}
pub fn measure(frames: &[Stereo]) -> Reading {
    assert_eq!(frames.len(), N);
    static FFT: OnceLock<Arc<dyn Fft<f32>>> = OnceLock::new();
    static WINDOW: OnceLock<Vec<f32>> = OnceLock::new();
    let fft = FFT.get_or_init(|| FftPlanner::new().plan_fft_forward(N));
    let win = WINDOW.get_or_init(|| {
        (0..N)
            .map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / N as f32).cos())
            .collect()
    });
    let mut peak = 0f32;
    let mut squares = 0.;
    // L + jR. Adding the positive and negative bin energies preserves both
    // channels, even when left and right are exactly out of phase.
    let mut values: Vec<_> = frames
        .iter()
        .zip(win)
        .map(|(&[l, r], &w)| {
            peak = peak.max(l.abs()).max(r.abs());
            squares += f64::from(l * l + r * r);
            Complex32::new(l * w, r * w)
        })
        .collect();
    fft.process(&mut values);
    let mut powers = [0.; 30];
    let step = RATE as f64 / N as f64;
    let mut band = 0;
    let mut lo = 20.;
    let mut hi = lo * 2f64.powf(1. / 3.);
    let mut k = 1;
    // Sum energy over equal log widths, with fractional boundary bins.
    // A pink signal then reads level instead of tilting down to the right.
    while k < N / 2 && band < powers.len() {
        let p = (values[k].norm_sqr() + values[N - k].norm_sqr()) as f64;
        let x = (k as f64 - 0.5) * step;
        let span = ((x + step).min(hi) - x.max(lo)).max(0.);
        powers[band] += p * span / step;
        if x + step >= hi {
            lo = hi;
            hi *= 2f64.powf(1. / 3.);
            band += 1;
        } else {
            k += 1;
        }
    }
    let norm = 0.375 * 2. * (N * N) as f64;
    Reading {
        rms: db(squares / (2 * N) as f64),
        peak: db(f64::from(peak * peak)),
        bands: powers.map(|p| db(p / norm)),
    }
}

/// Short, current sound for the Stage shaders. `measure` averages 170 ms,
/// which hides a kick inside a rolling bass line.
#[derive(Debug, Serialize)]
pub struct Sound {
    /// One row per 512 new frames (10.7 ms), oldest first: eight bands in dB,
    /// up to 117, 258, 586, 1500, 3000, 6000, 10000 and 16000 Hz.
    pub hops: Vec<[f32; 8]>,
    /// 64 log-spaced bands from 30 Hz to 16 kHz over the last 43 ms, in dB.
    pub fine: Vec<i8>,
    /// The last 21 ms of the mono mix, 256 points, full scale 127.
    pub wave: Vec<i8>,
}
const HOP: usize = 512;
/// Power per bin of the last `n` frames before `end`, both channels summed.
fn powers(frames: &[Stereo], end: usize, n: usize) -> Vec<f32> {
    static FFTS: OnceLock<[Arc<dyn Fft<f32>>; 2]> = OnceLock::new();
    let ffts = FFTS.get_or_init(|| [1024, 2048].map(|n| FftPlanner::new().plan_fft_forward(n)));
    let mut values: Vec<_> = frames[end - n..end]
        .iter()
        .enumerate()
        .map(|(i, &[l, r])| {
            let w = 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / n as f32).cos();
            Complex32::new(l * w, r * w)
        })
        .collect();
    ffts[usize::from(n == 2048)].process(&mut values);
    let norm = 0.375 * 2. * (n * n) as f32;
    (1..n / 2)
        .map(|k| (values[k].norm_sqr() + values[n - k].norm_sqr()) / norm)
        .collect()
}
/// `frames` is a full tap reading whose newest frame was written at `head`.
/// `last` is the head of the previous reading, so no hop is lost or repeated.
pub fn listen(frames: &[Stereo], head: usize, last: usize) -> Sound {
    assert_eq!(frames.len(), N);
    let rest = head % HOP;
    let fresh = (head + N - last) % N;
    // Leave room for the first window. A longer stall loses the oldest hops.
    let count = ((fresh + HOP - 1 - rest) / HOP).min((N - 1024 - rest) / HOP);
    let hops = (0..count)
        .rev()
        .map(|back| {
            let p = powers(frames, N - rest - back * HOP, 1024);
            const EDGES: [usize; 9] = [0, 2, 5, 12, 32, 64, 128, 213, 341];
            std::array::from_fn(|b| {
                let sum: f32 = p[EDGES[b]..EDGES[b + 1]].iter().sum();
                (db(sum.into()) * 10.).round() / 10.
            })
        })
        .collect();
    let p = powers(frames, N, 2048);
    let step = RATE as f32 / 2048.;
    let edge = |i: usize| 30. * (16000f32 / 30.).powf(i as f32 / 64.) / step - 0.5;
    let fine = (0..64)
        .map(|i| {
            // Bands narrower than a bin take their share of it.
            let (a, b) = (edge(i).max(0.), edge(i + 1).max(0.5));
            let sum: f32 = (a as usize..=b as usize)
                .map(|k| p[k] * (b.min(k as f32 + 1.) - a.max(k as f32)).max(0.))
                .sum();
            db(sum.into()) as i8
        })
        .collect();
    let wave = frames[N - 1024..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| (c.iter().map(|f| f[0] + f[1]).sum::<f32>() / 8. * 127.) as i8)
        .collect();
    Sound { hops, fine, wave }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn logarithmic_energy_preserves_antiphase_and_actual_dbfs() {
        for (hz, index) in [(93.75, 6), (1500., 18), (12000., 27)] {
            let frames: Vec<_> = (0..N)
                .map(|i| {
                    let x = 0.5 * (std::f32::consts::TAU * i as f32 * hz / RATE as f32).sin();
                    [x, -x]
                })
                .collect();
            let read = measure(&frames);
            assert!((read.peak + 6.0206).abs() < 0.01);
            assert!((read.rms + 9.0309).abs() < 0.01);
            assert!((read.bands[index] + 9.0309).abs() < 0.25, "{read:?}");
        }
    }
    #[test]
    fn short_sound_hears_every_hop_once_and_finds_a_kick() {
        // A tone in each band, a click train read at uneven intervals.
        let mut tap = Tap::default();
        let mut v = buffer();
        tap.read(false, &mut v);
        let (mut last, mut rows) = (tap.head(), vec![]);
        let mut at = 0;
        for n in [1584, 1600, 700, 100, 3000, 1584, 480, 5000] {
            for i in at..at + n {
                let on = (6000..8000).contains(&i);
                let x = (std::f32::consts::TAU * 70. * i as f32 / RATE as f32).sin();
                let master = [if on { x * 0.5 } else { 0. }; 2];
                tap.write(&[Output {
                    master,
                    ..Output::default()
                }]);
            }
            at += n;
            tap.read(false, &mut v);
            rows.extend(listen(&v, tap.head(), last).hops);
            last = tap.head();
        }
        assert_eq!(rows.len(), at / HOP);
        let loud = rows.iter().position(|r| r[0] > -20.).unwrap();
        assert!((12..=13).contains(&loud), "{loud}");
        assert!(rows[loud + 1][0] > rows[loud + 1][5] + 40.);
        let sound = listen(&v, last, last);
        assert!(sound.hops.is_empty());
        assert_eq!((sound.fine.len(), sound.wave.len()), (64, 256));
    }
    #[test]
    fn switching_buses_never_reuses_monitor_samples() {
        let mut tap = Tap::default();
        let mut v = buffer();
        tap.read(true, &mut v);
        tap.write(
            &[Output {
                phones: [0.7; 2],
                ..Output::default()
            }; 24],
        );
        assert!(!tap.read_master_if_available(&mut v));
        tap.read(true, &mut v);
        assert_eq!(v[N - 1], [0.7; 2]);
        tap.read(false, &mut v);
        assert_eq!(measure(&v).peak, -120.);
        tap.read(true, &mut v);
        tap.write(&vec![Output::default(); RATE as usize]);
        assert!(tap.read_master_if_available(&mut v));
        assert_eq!(measure(&v).peak, -120.);
    }
}
