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
