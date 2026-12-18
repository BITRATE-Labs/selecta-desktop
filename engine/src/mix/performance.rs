//! Semitone percussion and performance pads use the deck's source clock.
//! Press and release carry the same pad index. Releasing an older pad
//! must not cancel a newer performance.
use super::*;

pub(super) fn zero<T: Default + PartialEq>(v: &T) -> bool {
    *v == T::default()
}
pub const KEYS: [i8; 16] = [-4, -3, -2, -1, 0, 1, 2, 3, -12, -9, -7, -5, 4, 5, 7, 12];
pub const PADS: [&str; 16] = [
    "Gate", "Duck", "Chop", "Tremolo", "Pan", "Switch", "Spark", "Drive", "Half", "Rise", "Fall",
    "Pulse", "Spin", "Side", "Ring", "Fold",
];

impl Deck {
    pub fn semitones(&self) -> i8 {
        if self.key_pad == 0 {
            self.key_shift
        } else {
            KEYS[self.key_pad.min(16) as usize - 1]
        }
    }
    pub(super) fn note(&mut self, op: Op, x: f64) -> Result<()> {
        ensure!(x.fract() == 0., "Whole semitones or pads only");
        match op {
            Op::Transpose => {
                ensure!((-12.0..=12.0).contains(&x), "Key shift range is one octave");
                self.key_shift = x as i8;
                self.lock = true;
            }
            Op::Keyboard => {
                ensure!(x.abs() <= 16., "Unknown keyboard pad");
                if x > 0. {
                    if !self.playing {
                        self.seek(self.marks.cue)?;
                        self.playing = true;
                        self.holding = true;
                        self.starts += 1;
                        self.key_preview = true;
                    }
                    self.key_pad = x as u8;
                } else if x == 0. || -x == self.key_pad as f64 {
                    self.key_pad = 0;
                    if self.key_preview && self.holding {
                        self.holding = false;
                        self.playing = false;
                        self.seek(self.marks.cue)?;
                    }
                    self.key_preview = false;
                }
            }
            Op::PadFx => {
                ensure!(x.abs() <= 32., "Unknown FX pad");
                if x >= 0. || -x == self.pad_fx as f64 {
                    self.pad_fx = x.max(0.) as u8;
                }
            }
            _ => bail!("Unknown performance mode"),
        }
        Ok(())
    }
    pub(super) fn pad_sound(&self, mut s: Stereo) -> Stereo {
        if self.pad_fx == 0 {
            return s;
        }
        let code = self.pad_fx - 1;
        let index = (code / 16) * 8 + code % 8;
        let rate = if code & 8 == 0 { 1. } else { 4. };
        let phase =
            ((self.pos - self.marks.grid) / beat(self.marks.bpm) * rate).rem_euclid(1.) as f32;
        let t = phase * std::f32::consts::TAU;
        let pan = |p: f32| [s[0] * (1. - p.max(0.)), s[1] * (1. + p.min(0.))];
        let gain = match index {
            0 => (0.5 + 0.5 * (t.sin() * 12.).tanh()).max(0.08),
            1 => phase.sqrt(),
            2 => 0.55 + 0.45 * (2. * t).sin(),
            3 => 0.55 + 0.45 * t.cos(),
            4 => return pan(t.sin()),
            5 => return pan((t.sin() * 6.).tanh()),
            6 => return s.map(|v| (v * 48.).round() / 48.),
            7 => return s.map(|v| (v * 4.).tanh() * 0.55),
            8 => 0.5,
            9 => phase,
            10 => 1. - phase,
            11 => (t.sin().max(0.)).powi(2),
            12 => return pan((t * 3.).sin()),
            13 => return [s[0] - s[1], s[1] - s[0]].map(|v| v * 0.65),
            14 => ((self.pos / HZ * std::f64::consts::TAU * 110. * rate).sin()) as f32,
            _ => return s.map(|v| (v * 6.).sin() * 0.55),
        };
        for v in &mut s {
            *v *= gain;
        }
        s
    }
}
