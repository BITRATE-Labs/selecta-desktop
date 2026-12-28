//! Optional stereo-linked low-level lift and independent low, mid and high
//! processors. The crossover sums to the original sample at unity, so this
//! can be enabled on a live mix without a delay or a phase jump.
use super::*;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Default, Debug, Serialize, Deserialize)]
pub(super) struct Upward {
    energy: f32,
    boost: f32,
    #[serde(default)]
    trim: f32,
}
impl Upward {
    pub(super) fn valid(&self) -> bool {
        (0. ..=1e15).contains(&self.energy)
            && (0. ..=12.001).contains(&self.boost)
            && (-12.001..=12.001).contains(&self.trim)
    }
    pub(super) fn silent(&self) -> bool {
        self.boost == 0. && self.energy == 0. && self.trim == 0.
    }
    #[inline]
    fn target(&mut self, s: Stereo, strip: &Block) -> f32 {
        let p = &strip.params;
        // A slow power detector avoids tracking individual cycles of bass.
        // Ramp out the lift across the noise floor instead of bringing hiss up.
        let square = 0.5 * (s[0] * s[0] + s[1] * s[1]);
        self.energy += strip.detector * (square - self.energy);
        if self.energy < 1e-22 {
            self.energy = 0.;
        }
        if p.upward && self.energy > 1e-8 && self.energy < strip.lift_cutoff {
            let db = 10. * self.energy.log10();
            let gate = ((db + 76.) / 16.).clamp(0., 1.);
            ((p.lift_threshold - db) * strip.lift_slope).clamp(0., p.lift_max) * gate
        } else {
            0.
        }
    }
    #[inline]
    fn gain(&mut self, s: Stereo, strip: &mut Block) -> f32 {
        let p = &strip.params;
        if !p.upward && self.silent() {
            return 1.;
        }
        let target = self.target(s, strip);
        let speed = if target < self.boost {
            strip.back_off
        } else {
            strip.raise
        };
        self.boost = (self.boost + speed * (target - self.boost)).min(strip.fast_cap);
        if self.boost < 0.0001 && target == 0. {
            self.boost = 0.;
        }
        if !p.upward && self.boost == 0. {
            self.energy = 0.;
        }
        strip.boost = strip.boost.max(self.boost);
        // The meter and maximum describe only the dynamic gain. Slew the
        // independent output trim so enabling or bypassing it cannot click.
        let trim = if p.upward { p.lift_makeup } else { 0. };
        self.trim += strip.lift_trim_rate * (trim - self.trim);
        if (self.trim - trim).abs() < 0.0002 {
            self.trim = trim;
        }
        let db = self.boost + self.trim;
        if db != 0. { linear(db) } else { 1. }
    }
}

#[inline]
fn compressor_gain(level: f32, compression: &mut f32, strip: &Block) -> f32 {
    let opt = &strip.params;
    let target = if level < strip.below_knee {
        if compression.to_bits() <= strip.settled_bits {
            return strip.makeup;
        }
        0.
    } else {
        let over = 20. * level.max(1e-10).log10() - opt.threshold;
        let knee = if over <= -3. {
            0.
        } else if over >= 3. {
            over
        } else {
            (over + 3.) * (over + 3.) / 12.
        };
        knee * strip.slope
    };
    let rate = if target > *compression {
        strip.attack
    } else {
        strip.release
    };
    *compression += rate * (target - *compression);
    // Preserve a decaying release in the live state and in checkpoints,
    // even after the gain rounds back to the configured makeup.
    let db = opt.makeup - *compression;
    if db == opt.makeup {
        strip.makeup
    } else {
        linear(db)
    }
}

#[inline]
pub(super) fn process(
    src: Stereo,
    compression: &mut f32,
    upward: &mut Upward,
    strip: &mut Block,
) -> (Stereo, f32) {
    // Detect before master level. Fading out the mix must not turn up the lift.
    let lift = upward.gain(src, strip);
    let mut x = src.map(|v| v * strip.level * lift);
    let lifted = peak(x);
    if strip.params.compressor {
        let make = compressor_gain(lifted, compression, strip);
        x = x.map(|s| s * make);
    } else {
        *compression = 0.;
    }
    strip.compression = strip.compression.max(*compression);
    (x, lifted)
}

#[derive(Clone, Copy, Default, Debug, Serialize, Deserialize)]
struct Band {
    gain: Upward,
    compression: f32,
    limiter: Limiter,
}
#[derive(Clone, Copy, Default, Debug, Serialize, Deserialize)]
pub(super) struct Split {
    low: Stereo,
    body: Stereo,
    bands: [Band; 3],
    wet: f32,
}
impl Split {
    pub(super) fn off(&self) -> bool {
        self.wet == 0.
    }
    pub(super) fn valid(&self) -> bool {
        self.low
            .iter()
            .chain(&self.body)
            .all(|x| x.is_finite() && x.abs() < 1e7)
            && (0. ..=1.).contains(&self.wet)
            && self.bands.iter().all(|b| {
                b.gain.valid() && (0. ..=180.).contains(&b.compression) && b.limiter.valid()
            })
    }
    #[inline]
    pub(super) fn render(&mut self, src: Stereo, basic: Stereo, strip: &mut Block) -> Stereo {
        let mut bands = [[0.; 2]; 3];
        // One-pole residual split at 180 Hz and 2.5 kHz on the 48 kHz mixer.
        for (i, v) in src.into_iter().enumerate() {
            self.low[i] += 0.02328653 * (v - self.low[i]);
            self.body[i] += 0.27909595 * (v - self.body[i]);
            if self.low[i].abs() < 1e-20 {
                self.low[i] = 0.;
            }
            if self.body[i].abs() < 1e-20 {
                self.body[i] = 0.;
            }
            bands[0][i] = self.low[i];
            bands[1][i] = self.body[i] - self.low[i];
            bands[2][i] = v - self.body[i];
        }
        let mut sum = [0.; 2];
        for (i, (s, b)) in bands.into_iter().zip(&mut self.bands).enumerate() {
            let (x, lifted) = process(s, &mut b.compression, &mut b.gain, strip);
            let y = b.limiter.process(x, strip);
            for (v, part) in sum.iter_mut().zip(y) {
                *v += part;
            }
            let taps = [peak(s) * strip.level.abs(), lifted, peak(x), peak(y)];
            for (stored, level) in strip.band_peaks[i].iter_mut().zip(taps) {
                *stored = stored.max(level);
            }
            let m = &mut strip.bands[i];
            m[0] = m[0].max(b.gain.boost);
            m[1] = m[1].max(b.compression);
            // The lowest linear gain is the largest reduction in dB.
            // Convert once when the block's meters are read.
            m[2] = m[2].min(b.limiter.gain);
        }
        self.wet = (self.wet
            + if strip.params.multiband {
                1. / 480.
            } else {
                -1. / 480.
            })
        .clamp(0., 1.);
        if self.wet == 1. {
            return sum;
        }
        if self.off() {
            *self = Self::default();
            return basic;
        }
        std::array::from_fn(|i| basic[i] + (sum[i] - basic[i]) * self.wet)
    }
}
