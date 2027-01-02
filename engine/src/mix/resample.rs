//! Fractional source positions on the 48 kHz mix clock. Rate increases
//! need a low pass before the new Nyquist frequency. At a slower speed
//! the same filter removes interpolation images. Make every table once,
//! before the render callback, and share it across decks.
use super::*;
use std::{f64::consts::PI, sync::OnceLock};

const TAPS: usize = 48;
const LEFT: usize = TAPS / 2 - 1;
const STEPS: usize = 512;
const RATES: [f64; 26] = [
    1., 1.01, 1.02, 1.03, 1.04, 1.05, 1.06, 1.07, 1.08, 1.09, 1.1, 1.12, 1.14, 1.16, 1.18, 1.2,
    1.24, 1.28, 1.34, 1.4, 1.5, 1.65, 1.85, 2.2, 2.8, 3.5,
];
type Filter = [f32; TAPS];
struct Tables {
    rows: Vec<Filter>,
}
impl Tables {
    fn get() -> &'static Self {
        static TABLES: OnceLock<Tables> = OnceLock::new();
        TABLES.get_or_init(|| {
            let mut rows = Vec::with_capacity(RATES.len() * (STEPS + 1));
            for rate in RATES {
                let cutoff = if rate == 1. { 1. } else { 0.98 / rate };
                for p in 0..=STEPS {
                    let frac = p as f64 / STEPS as f64;
                    let mut weights = [0.; TAPS];
                    let mut total = 0.;
                    for (i, w) in weights.iter_mut().enumerate() {
                        let x = PI * (i as f64 - LEFT as f64 - frac);
                        let t = x / (TAPS / 2) as f64;
                        let window = 0.42 + 0.5 * t.cos() + 0.08 * (2. * t).cos();
                        let sinc = if x == 0. {
                            cutoff
                        } else {
                            (cutoff * x).sin() / x
                        };
                        *w = window * sinc;
                        total += *w;
                    }
                    rows.push(weights.map(|x| (x / total) as f32));
                }
            }
            Tables { rows }
        })
    }
}

#[derive(Clone)]
pub(super) struct Reader {
    tables: &'static Tables,
    rate: f64,
    bank: usize,
}
impl Default for Reader {
    fn default() -> Self {
        Self {
            tables: Tables::get(),
            rate: 1.,
            bank: 0,
        }
    }
}
impl Reader {
    #[inline]
    pub(super) fn read(&mut self, clip: &Clip, pos: f64, speed: f64) -> Stereo {
        if pos < 0. || pos >= clip.frames() as f64 {
            return [0.; 2];
        }
        let index = pos as usize;
        let fraction = pos - index as f64;
        let rate = speed.abs();
        // Sync can leave a deck between samples even at its original
        // tempo. Only bypass the filter on an exact source frame.
        if fraction == 0. && (rate <= 1. || index == 0) {
            return clip.frame(index);
        }
        self.interpolate(pos, rate, |n| clip.frame(n.min(clip.frames() - 1)))
    }
    #[inline]
    pub(super) fn interpolate(
        &mut self,
        pos: f64,
        rate: f64,
        mut sample: impl FnMut(usize) -> Stereo,
    ) -> Stereo {
        let index = pos as usize;
        let fraction = pos - index as f64;
        if rate != self.rate {
            self.bank = RATES
                .partition_point(|r| *r + 1e-9 < rate)
                .min(RATES.len() - 1)
                * (STEPS + 1);
            self.rate = rate;
        }
        let phase = fraction * STEPS as f64;
        let offset = self.bank + phase as usize;
        let lo = &self.tables.rows[offset];
        let hi = &self.tables.rows[offset + 1];
        let blend = phase.fract() as f32;
        let mut out = [0.; 2];
        for n in 0..TAPS {
            let x = sample((index + n).saturating_sub(LEFT));
            let w = lo[n] + blend * (hi[n] - lo[n]);
            out[0] += x[0] * w;
            out[1] += x[1] * w;
        }
        out
    }
}
