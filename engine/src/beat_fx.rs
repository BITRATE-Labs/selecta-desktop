//! The effect number follows the hardware selector. All effects use a
//! bounded source history, never an audio recording. This also lets offline
//! review reconstruct a wet entry from the same samples and controller clock.
use crate::{DECKS, HZ, Id, Op, Stereo};
use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::f64::consts::TAU;

pub const NAMES: [&str; 14] = [
    "Low Cut Echo",
    "Echo",
    "MT Delay",
    "Spiral",
    "Reverb",
    "Trans",
    "Enigma Jet",
    "Flanger",
    "Phaser",
    "Stretch",
    "Slip Roll",
    "Roll",
    "Mobius Saw",
    "Mobius Tri",
];
pub const BEATS: [f64; 9] = [0.0625, 0.125, 0.25, 0.5, 1., 2., 4., 8., 16.];
pub(crate) const HISTORY_FRAMES: u64 = 120000;
const CAP: usize = 1 << 17;
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct BeatFx {
    pub effect: u8,
    pub target: usize,
    pub step: u8,
    pub depth: f32,
    pub on: bool,
    pub elapsed: u64,
    #[serde(
        default = "crate::parts::all",
        skip_serializing_if = "crate::parts::full"
    )]
    pub parts: u8,
}
impl Default for BeatFx {
    fn default() -> Self {
        Self {
            effect: 1,
            target: DECKS,
            step: 4,
            depth: 0.5,
            on: false,
            elapsed: 0,
            parts: crate::parts::ALL,
        }
    }
}
impl BeatFx {
    pub fn empty(&self) -> bool {
        *self == Self::default()
    }
    pub fn valid(&self) -> bool {
        (self.effect as usize) < NAMES.len()
            && self.target <= crate::MIC
            && crate::parts::valid(self.parts)
            && (self.step as usize) < BEATS.len()
            && (0.0..=1.).contains(&self.depth)
    }
    pub fn beats(self) -> f64 {
        BEATS.get(self.step as usize).copied().unwrap_or(1.)
    }
    pub fn name(self) -> &'static str {
        NAMES.get(self.effect as usize).copied().unwrap_or("Off")
    }
    pub fn destination(self) -> &'static str {
        match self.target {
            DECKS => "Master",
            crate::SAMPLER => "Sampler",
            crate::MIC => "Mic",
            side => crate::NAMES.get(side).copied().unwrap_or("Unknown"),
        }
    }
    pub fn applies(self, i: usize) -> bool {
        self.on && (self.target == i || self.target == DECKS)
    }
    pub(crate) fn tick(&mut self, n: u64) {
        if self.on {
            self.elapsed = self.elapsed.saturating_add(n)
        }
    }
    pub(crate) fn apply(&mut self, op: Op, x: f64) -> Result<()> {
        match op {
            Op::FxParts => {
                ensure!(
                    x == f64::from(x as u8) && crate::parts::valid(x as u8),
                    "Invalid FX parts"
                );
                if self.parts != x as u8 {
                    self.elapsed = 0;
                    self.parts = x as u8;
                }
            }
            Op::BeatSelect => {
                ensure!(
                    x.fract() == 0. && (0.0..NAMES.len() as f64).contains(&x),
                    "Unknown Beat FX"
                );
                if self.effect != x as u8 {
                    self.elapsed = 0;
                    self.effect = x as u8;
                }
            }
            Op::BeatTarget => {
                ensure!(
                    x.fract() == 0. && (0.0..=crate::MIC as f64).contains(&x),
                    "Choose a deck, master, sampler or mic"
                );
                if self.target != x as usize {
                    self.elapsed = 0;
                    self.target = x as usize;
                }
            }
            Op::BeatTime => {
                ensure!(
                    x.fract() == 0. && (0.0..BEATS.len() as f64).contains(&x),
                    "Unknown beat division"
                );
                self.step = x as u8;
            }
            Op::BeatDepth => self.depth = x.clamp(0., 1.) as f32,
            Op::BeatOn => {
                let on = x != 0.;
                if self.on != on {
                    self.elapsed = 0;
                    self.on = on;
                }
            }
            _ => bail!("Unknown beat effect control"),
        }
        Ok(())
    }
}

#[derive(Clone)]
pub(crate) struct Delay {
    history: Box<[Stereo]>,
    next: usize,
    available: usize,
    key: Option<(Id, u64, u32)>,
}
impl Default for Delay {
    fn default() -> Self {
        Self {
            history: vec![[0.; 2]; CAP].into_boxed_slice(),
            next: 0,
            available: 0,
            key: None,
        }
    }
}
impl Delay {
    pub fn clear(&mut self) {
        self.next = 0;
        self.available = 0;
        self.key = None
    }
    pub fn prepare(&mut self, id: Id, rev: u64, starts: u32, elapsed: u64) {
        let key = Some((id, rev, starts));
        if self.key != key || elapsed == 0 {
            self.clear();
            self.key = key
        }
    }
    #[inline]
    pub fn push(&mut self, s: Stereo) {
        self.history[self.next] = s;
        self.available = (self.available + 1).min(CAP);
        self.next = (self.next + 1) & (CAP - 1);
    }
    #[inline]
    fn tap(&self, delay: f64) -> Stereo {
        let whole = delay as usize;
        if whole >= self.available || delay >= HISTORY_FRAMES as f64 {
            return [0.; 2];
        }
        let a = (self.next + CAP - 1 - whole) & (CAP - 1);
        let b = (a + CAP - 1) & (CAP - 1);
        let x = self.history[a];
        let y = if whole + 1 < self.available {
            self.history[b]
        } else {
            x
        };
        let mix = delay.fract() as f32;
        [x[0] + mix * (y[0] - x[0]), x[1] + mix * (y[1] - x[1])]
    }
    #[inline]
    pub fn process(&mut self, input: Stereo, fx: BeatFx, bpm: f64) -> Stereo {
        self.push(input);
        render(input, fx, bpm, |lag| self.tap(lag))
    }
}
#[inline]
pub(crate) fn render(input: Stereo, fx: BeatFx, bpm: f64, tap: impl Fn(f64) -> Stereo) -> Stereo {
    if fx.depth == 0. {
        return input;
    }
    let n = fx.elapsed as f64;
    let period = (fx.beats() * HZ * 60. / bpm.max(30.)).max(32.);
    let t = period.min(96000.);
    let phase = (n % period) / period;
    let lfo = || 0.5 - 0.5 * (TAU * phase).cos();
    let mut wet = [0.; 2];
    let mut add = |x: Stereo, gain: f32| {
        wet[0] += gain * x[0];
        wet[1] += gain * x[1];
    };
    match fx.effect {
        0 | 1 => {
            add(input, 0.70);
            for (i, g) in [0.60, 0.34, 0.18, 0.08].into_iter().enumerate() {
                let lag = t * (i + 1) as f64;
                add(tap(lag), g);
                if fx.effect == 0 {
                    for p in 1..=8 {
                        add(tap(lag + 5. * p as f64), -g / 8.);
                    }
                }
            }
        }
        2 => {
            add(input, 0.68);
            for (i, g) in [0.50, 0.36, 0.22, 0.16].into_iter().enumerate() {
                let [l, r] = tap(t * (0.5 + i as f64 * 0.25));
                add(
                    if i % 2 == 0 {
                        [l, 0.32 * r]
                    } else {
                        [0.32 * l, r]
                    },
                    g,
                );
            }
        }
        3 => {
            add(input, 0.65);
            for i in 0..6 {
                let a = (phase + i as f64 / 6.).fract();
                let gain = (0.5 - 0.5 * (TAU * a).cos()) as f32 * 0.28;
                add(tap(t * (0.15 + 1.6 * a * a)), gain);
            }
        }
        4 => {
            add(input, 0.6);
            for (i, ms) in [
                23., 37., 41., 59., 73., 97., 131., 167., 191., 223., 277., 317., 391., 491., 571.,
                709.,
            ]
            .into_iter()
            .enumerate()
            {
                let [l, r] = tap(ms * 48. * (0.55 + t / 40000.));
                let a = 0.23 / (1. + i as f32 * 0.21);
                add(
                    if i % 2 == 0 {
                        [l, -r * 0.63]
                    } else {
                        [-l * 0.58, r]
                    },
                    a,
                );
            }
        }
        5 => {
            let edge = (128. / period).min(0.08);
            let gate = (phase.min(0.5 - phase) / edge).clamp(0., 1.);
            add(input, gate as f32);
        }
        6 => {
            add(input, 0.68);
            for i in 0..3 {
                let f = (phase + i as f64 / 3.).fract();
                let delay = 18. * (5. * f).exp2();
                let g = (TAU * f).cos() as f32;
                add(tap(delay), 0.24 * (1. - g));
                add(tap(delay * 2.), 0.11 * (1. - g));
            }
        }
        7 => {
            add(input, 0.64);
            add(tap(8. + 310. * lfo()), 0.6);
        }
        8 => {
            let sweep = lfo();
            add(input, 0.78);
            for i in 1..=4 {
                add(
                    tap((1.5 + 10. * sweep) * (i * i) as f64),
                    if i % 2 == 1 { -0.32 } else { 0.26 },
                );
            }
        }
        9 => {
            let window = (t * 0.25).clamp(960., 9600.);
            for offset in [0., 0.5] {
                let phase = (n / window + offset).fract();
                let lag = phase * window * 0.5;
                add(tap(lag), (0.5 - 0.5 * (TAU * phase).cos()) as f32);
            }
        }
        10 | 11 => {
            // A sliding window of complete slices. The first slice is
            // always audible while the next repetition is being filled.
            let size = t.min(24000.).round();
            let repeats = if fx.effect == 10 { 2. } else { 4. };
            let offset = ((n / size).floor() % repeats) * size;
            add(tap(offset), 1.);
        }
        12 | 13 => {
            // Three octave-spaced moving partials. Their amplitude is
            // derived solely from this deck, so silence remains silent.
            add(input, 0.40);
            let mut wave = 0.;
            for offset in [0., 1. / 3., 2. / 3.] {
                let a = (phase + offset).fract();
                let cycles =
                    period / HZ * 55. * ((3. * a).exp2() - 1.) / (3. * std::f64::consts::LN_2);
                let saw = 2. * cycles.fract() - 1.;
                let value = if fx.effect == 12 {
                    saw
                } else {
                    2. * saw.abs() - 1.
                };
                wave += value * (0.5 - 0.5 * (TAU * a).cos());
            }
            add([input[0].abs(), input[1].abs()], wave as f32 * 0.55);
        }
        _ => return input,
    }
    std::array::from_fn(|i| (input[i] + (wet[i] - input[i]) * fx.depth).clamp(-4., 4.))
}
