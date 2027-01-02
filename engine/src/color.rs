//! Original, stereo channel effects. The dry point is a bit-exact bypass.
//! All storage is allocated when the mixer is created. Delays are bounded so
//! seeking in a control-only take can rebuild them entirely from local audio.
use crate::{Deck, HZ, Id, Stereo, beat};
use serde::{Deserialize, Serialize};
use std::f32::consts::{FRAC_1_SQRT_2, PI};

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorFx {
    #[default]
    Off,
    Filter,
    Space,
    DubEcho,
    Crush,
    Pitch,
    Noise,
}
impl ColorFx {
    pub const ALL: [Self; 7] = [
        Self::Off,
        Self::Filter,
        Self::Space,
        Self::DubEcho,
        Self::Crush,
        Self::Pitch,
        Self::Noise,
    ];
    pub fn index(self) -> u8 {
        self as u8
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Off => "Off",
            Self::Filter => "Filter",
            Self::Space => "Space",
            Self::DubEcho => "Dub Echo",
            Self::Crush => "Crush",
            Self::Pitch => "Pitch",
            Self::Noise => "Noise",
        }
    }
    pub fn select(n: f64) -> Option<Self> {
        if n >= 0. && n.fract() == 0. {
            Self::ALL.get(n as usize).copied()
        } else {
            None
        }
    }
    pub fn active(self, d: &Deck) -> bool {
        self != Self::Off && d.color != 0. && d.sounding()
    }
}

// Six audible repeats, up to 450 ms apart. The pre-roll includes extra
// settling time for the filters and for the longest diffusion path.
pub(crate) const WARM_FRAMES: u64 = 3 * 48000;
const HISTORY: usize = 1 << 17;
const DELAYS: [usize; 19] = [
    23, 47, 71, 127, 211, 337, 443, 677, 919, 1109, 1579, 2251, 3251, 4493, 6469, 8707, 11503,
    15031, 20341,
];

#[derive(Clone)]
struct Diffusion {
    lines: [Box<[f32]>; DELAYS.len()],
    heads: [usize; DELAYS.len()],
}
impl Default for Diffusion {
    fn default() -> Self {
        Self {
            lines: DELAYS.map(|len| vec![0.; len].into_boxed_slice()),
            heads: [0; DELAYS.len()],
        }
    }
}
impl Diffusion {
    /// Alternating orthogonal sums and differences with unequal prime
    /// delays. The late reflections spread across both stereo channels.
    #[inline]
    fn scatter(&mut self, mut s: Stereo, age: usize) -> Stereo {
        let mut wet = [0.; 2];
        for (j, buf) in self.lines.iter_mut().enumerate() {
            let next = self.heads[j];
            let delayed = if age >= buf.len() { buf[next] } else { 0. };
            let side = j & 1;
            buf[next] = s[side];
            self.heads[j] = if next + 1 == buf.len() { 0 } else { next + 1 };
            let x = s[1 - side];
            s = [(x + delayed) * FRAC_1_SQRT_2, (x - delayed) * FRAC_1_SQRT_2];
            // Early, middle and distant reflections blend into one tail.
            let gain = match j {
                9 => 0.44,
                13 => 0.36,
                16 => 0.26,
                18 => 0.18,
                _ => continue,
            };
            wet[0] += s[0] * gain;
            wet[1] += s[1] * gain;
        }
        wet
    }
}
#[derive(Clone, Default)]
struct Filter {
    band: Stereo,
    low: Stereo,
    a: f32,
    b: f32,
    c: f32,
    damping: f32,
    high: bool,
}
impl Filter {
    fn set(&mut self, knob: f32) {
        let depth = knob.abs();
        self.high = knob > 0.;
        let cutoff = if self.high {
            22. * (620_f32).powf(depth)
        } else {
            18500. * (0.0036_f32).powf(depth)
        };
        let g = (PI * cutoff / HZ as f32).tan();
        self.damping = 1.36 - 0.42 * depth;
        self.a = 1. / (1. + g * (g + self.damping));
        self.b = g * self.a;
        self.c = g * self.b;
    }
    #[inline]
    fn apply(&mut self, mut s: Stereo) -> Stereo {
        for (i, x) in s.iter_mut().enumerate() {
            let delta = *x - self.low[i];
            let bp = self.a * self.band[i] + self.b * delta;
            let lp = self.low[i] + self.b * self.band[i] + self.c * delta;
            self.band[i] = 2. * bp - self.band[i];
            self.low[i] = 2. * lp - self.low[i];
            *x = if self.high {
                *x - self.damping * bp - lp
            } else {
                lp
            };
        }
        s
    }
}

// The readers move at the requested pitch while playback keeps its own clock.
// Sharing the splice points between left and right preserves the stereo image.
const HOP: usize = 1024;
const FILL: usize = HOP * 3 + 256;

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
pub(crate) struct Readers {
    old: f64,
    next: f64,
    step: usize,
}

#[derive(Clone)]
pub(crate) struct Strip {
    key: Option<(Id, u64, u32, ColorFx)>,
    knob: f32,
    age: usize,
    tape: Box<[Stereo]>,
    space: Diffusion,
    filter: Filter,
    tone: Stereo,
    gain: f32,
    pitch: f64,
    readers: Readers,
    quant: f32,
    hold: usize,
    echo: usize,
}
impl Default for Strip {
    fn default() -> Self {
        Self {
            key: None,
            knob: 0.,
            age: 0,
            tape: vec![[0.; 2]; HISTORY].into_boxed_slice(),
            space: Diffusion::default(),
            filter: Filter::default(),
            tone: [0.; 2],
            gain: 0.,
            pitch: 1.,
            readers: Readers::default(),
            quant: 0.,
            hold: 1,
            echo: 1,
        }
    }
}
#[inline]
fn fade(a: Stereo, b: Stereo, t: f32) -> Stereo {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}
#[inline]
fn hash(mut v: u32) -> f32 {
    v ^= v >> 16;
    v = v.wrapping_mul(0x7feb352d);
    v ^= v >> 15;
    v = v.wrapping_mul(0x846ca68b);
    v ^= v >> 16;
    (v as i32) as f32 * (1. / 2147483648.)
}
impl Strip {
    #[inline]
    pub fn prepare(&mut self, fx: ColorFx, d: &Deck, bpm: f64) {
        if !fx.active(d) {
            self.key = None;
            return;
        }
        let new_key = (d.id, d.rev, d.starts, fx);
        if self.key != Some(new_key) {
            self.key = Some(new_key);
            self.age = 0;
            self.readers = Readers::default();
            self.knob = 0.;
            self.filter = Filter::default();
            self.tone = [0.; 2];
            self.space.heads.fill(0);
        }
        if self.knob != d.color {
            self.knob = d.color.clamp(-1., 1.);
            let a = self.knob.abs();
            self.gain = (a * 7.).min(1.);
            match fx {
                ColorFx::Filter => self.filter.set(self.knob),
                ColorFx::Pitch => self.pitch = 2f64.powf(self.knob as f64),
                ColorFx::Crush => {
                    self.quant = 2_f32.powi(if self.knob < 0. {
                        (14. - 12. * a).round() as i32
                    } else {
                        (14. - 7. * a).round() as i32
                    });
                    self.hold =
                        1 + (a * a * if self.knob > 0. { 30. } else { 5. }).round() as usize;
                }
                _ => {}
            }
        }
        if fx == ColorFx::DubEcho {
            self.echo = (beat(bpm) * if self.knob < 0. { 0.75 } else { 0.5 })
                .round()
                .clamp(1., 21600.) as usize;
        }
    }
    pub(crate) fn readers(&self, d: &Deck, fx: ColorFx) -> Option<Readers> {
        (fx == ColorFx::Pitch
            && fx.active(d)
            && self.key == Some((d.id, d.rev, d.starts, fx))
            && self.age > FILL)
            .then_some(self.readers)
    }
    pub(crate) fn resume_readers(&mut self, d: &Deck, fx: ColorFx, heads: Readers) {
        if self.readers(d, fx).is_some()
            && heads.step <= HOP
            && (0.0..=4500.).contains(&heads.old)
            && (0.0..=4500.).contains(&heads.next)
        {
            self.readers = heads;
        }
    }
    pub fn clear(&mut self) {
        self.key = None;
    }
    #[inline]
    fn past(&self, delay: usize) -> Stereo {
        if delay > self.age {
            return [0.; 2];
        }
        self.tape[(self.age - delay) & (HISTORY - 1)]
    }
    #[inline]
    fn at(&self, delay: f64) -> Stereo {
        let base = delay as usize;
        fade(
            self.past(base),
            self.past(base + 1),
            (delay - base as f64) as f32,
        )
    }
    // Find the closest recent stereo waveform to the outgoing tail. A
    // fixed distance between the readers can put a sustained note in
    // opposite phase, cancelling it every time the windows overlap.
    fn align(&self, old: f64) -> f64 {
        let reference: [Stereo; 48] = std::array::from_fn(|i| self.at(old + (i * 5) as f64));
        let score = |at: usize| {
            let mut sum = 0.;
            for (i, r) in reference.iter().enumerate() {
                let b = self.past(at + i * 5);
                sum += (r[0] - b[0]).powi(2) + (r[1] - b[1]).powi(2);
            }
            sum
        };
        let lo = 2 * HOP;
        let hi = 3 * HOP;
        let mut best = lo + HOP / 2;
        let mut error = score(best);
        for at in (lo..=hi).step_by(5) {
            let v = score(at);
            if v < error {
                error = v;
                best = at;
            }
        }
        for at in best.saturating_sub(4).max(lo)..=(best + 4).min(hi) {
            let v = score(at);
            if v < error {
                error = v;
                best = at;
            }
        }
        let left = score(best - 1);
        let right = score(best + 1);
        let curve = left + right - 2. * error;
        let sub = if curve > 1e-12 {
            (0.5 * (left - right) / curve).clamp(-0.5, 0.5)
        } else {
            0.
        };
        (best as f64 + sub as f64).clamp(lo as f64, hi as f64)
    }
    #[inline]
    fn transpose(&mut self, s: Stereo, amount: f32) -> Stereo {
        self.tape[self.age & (HISTORY - 1)] = s;
        if self.age < FILL {
            return s;
        }
        if self.age == FILL {
            self.readers.next = HOP as f64 * 1.5;
            self.readers.step = HOP;
        }
        if self.readers.step >= HOP {
            self.readers.old = self.readers.next;
            self.readers.next = self.align(self.readers.old);
            self.readers.step = 0;
        }
        let x = self.readers.step as f32 / HOP as f32;
        let wet = fade(
            self.at(self.readers.old),
            self.at(self.readers.next),
            x * x * (3. - 2. * x),
        );
        self.readers.step += 1;
        self.readers.old += 1. - self.pitch;
        self.readers.next += 1. - self.pitch;
        let attack = ((self.age - FILL) as f32 / 240.).min(1.);
        fade(s, wet, attack * (amount * 36.).min(1.))
    }
    #[inline]
    fn shade(&mut self, s: Stereo, rate: f32) -> Stereo {
        self.tone = fade(self.tone, s, rate);
        if self.knob < 0. {
            self.tone
        } else {
            [s[0] - self.tone[0], s[1] - self.tone[1]]
        }
    }
    #[inline]
    pub fn process(&mut self, fx: ColorFx, d: &Deck, s: Stereo, channel: usize) -> Stereo {
        let amount = self.knob.abs();
        let z = match fx {
            ColorFx::Off => return s,
            ColorFx::Filter => fade(s, self.filter.apply(s), self.gain),
            ColorFx::Space => {
                let pre = self.shade(
                    s,
                    if self.knob < 0. {
                        0.34 - amount * 0.24
                    } else {
                        0.035 + amount * 0.045
                    },
                );
                let wet = self.space.scatter(pre, self.age);
                fade(s, [wet[0] * 1.36, wet[1] * 1.36], amount * 0.72)
            }
            ColorFx::DubEcho => {
                let tone = self.shade(s, if self.knob < 0. { 0.26 } else { 0.036 });
                self.tape[self.age & (HISTORY - 1)] = tone;
                let mut out = s;
                let mut level = 0.67 * amount;
                for n in 1..=6 {
                    let tap = self.past(n * self.echo);
                    let side = n & 1;
                    out[0] += level * (0.72 * tap[side] + 0.28 * tap[1 - side]);
                    out[1] += level * (0.72 * tap[1 - side] + 0.28 * tap[side]);
                    level *= 0.32 + amount * 0.34;
                }
                out
            }
            ColorFx::Crush => {
                self.tape[self.age & (HISTORY - 1)] = s;
                let at = (d.pos.round() as usize) % self.hold;
                let held = self.past(at.min(self.age));
                let crush = held.map(|x| (x * self.quant).round() / self.quant);
                fade(s, crush, self.gain)
            }
            ColorFx::Pitch => self.transpose(s, amount),
            ColorFx::Noise => {
                let at = d.pos.round() as u32;
                let seed = at
                    ^ (channel as u32).wrapping_mul(0x1b873593)
                    ^ u32::from_le_bytes(d.id.0[..4].try_into().unwrap());
                let mono = hash(seed);
                let source = [mono, mono * 0.7 + hash(seed ^ 0xa5a5a5a5) * 0.3];
                let colored = self.shade(
                    source,
                    if self.knob < 0. {
                        0.45 - 0.42 * amount
                    } else {
                        0.01 + 0.5 * amount
                    },
                );
                let amplitude = d.trim * amount * (if self.knob < 0. { 0.54 } else { 0.21 });
                [s[0] + amplitude * colored[0], s[1] + amplitude * colored[1]]
            }
        };
        self.age = self.age.saturating_add(1);
        z
    }
}
