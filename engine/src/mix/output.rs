//! Stereo output processing shared by the live mixer and offline replay.
//! No look-ahead buffer. One linked gain protects both sides, so a loud
//! contribution on the left cannot move a centered sound to the right.
use super::*;
mod crest;
mod dynamics;
mod graphic;
mod prediction;
mod response;
pub use graphic::{Point, Shape};
pub use response::GainResponse;

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Tone {
    /// dB, ordered bass to treble.
    pub low: f32,
    pub mid: f32,
    pub high: f32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub graphic: bool,
    #[serde(skip_serializing_if = "graphic::standard")]
    pub points: [Point; 8],
}
impl Default for Tone {
    fn default() -> Self {
        Self {
            low: 0.,
            mid: 0.,
            high: 0.,
            graphic: false,
            points: graphic::defaults(),
        }
    }
}
impl Tone {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
    pub fn set_point(&mut self, index: usize, p: Point) -> Result<()> {
        ensure!(index < 8 && p.valid(), "Invalid equalizer point");
        self.points[index] = p;
        Ok(())
    }
    pub fn valid(&self) -> bool {
        [self.low, self.mid, self.high]
            .iter()
            .all(|x| (-12.0..=12.).contains(x))
            && self.points.into_iter().all(Point::valid)
    }
    pub fn set(&mut self, band: usize, x: f32) -> Result<()> {
        ensure!(x.is_finite() && band < 3, "Choose an EQ band");
        *[&mut self.low, &mut self.mid, &mut self.high][band] = x.clamp(-12., 12.);
        Ok(())
    }
    fn gains(self) -> [f32; 3] {
        [self.low, self.mid, self.high].map(linear)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MasterBus {
    pub eq: Tone,
    pub compressor: bool,
    pub limiter: bool,
    pub upward: bool,
    pub lift_threshold: f32,
    pub lift_max: f32,
    pub lift_ratio: f32,
    pub lift_attack_ms: f32,
    pub lift_release_ms: f32,
    pub lift_makeup: f32,
    pub multiband: bool,
    pub threshold: f32,
    pub ratio: f32,
    pub attack_ms: f32,
    pub release_ms: f32,
    pub makeup: f32,
    pub ceiling: f32,
    pub recovery_ms: f32,
    /// dB taken off the summed mix before the master chain and the booth.
    #[serde(default = "legacy_headroom")]
    pub headroom: f32,
    /// Smooth limiter attack plus a soft clipper that guarantees the ceiling.
    #[serde(default = "performance_clip")]
    pub clip: bool,
    /// Slow automatic gain before the master chain and booth.
    #[serde(default = "performance_rider")]
    pub rider: bool,
    /// Maximum slow lift in dB. Zero keeps downward riding active.
    pub rider_max: f32,
    pub response: GainResponse,
    // Used only when listening to a recording from before the output strip.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub legacy: bool,
}
impl Default for MasterBus {
    fn default() -> Self {
        Self {
            eq: Tone::default(),
            compressor: false,
            limiter: true,
            upward: false,
            lift_threshold: -30.,
            lift_max: 4.,
            // Original response for saved profiles and old recordings.
            lift_ratio: 2.,
            lift_attack_ms: 150.,
            lift_release_ms: 4.,
            lift_makeup: 0.,
            multiband: false,
            threshold: -12.,
            ratio: 2.,
            attack_ms: 12.,
            release_ms: 160.,
            makeup: 0.,
            ceiling: -1.5,
            recovery_ms: 120.,
            headroom: 0.,
            clip: false,
            rider: false,
            rider_max: 6.,
            response: GainResponse::default(),
            legacy: false,
        }
    }
}
impl MasterBus {
    /// New profiles. Keep Default neutral for historical settings, analytical
    /// renders and tests which explicitly request a bare mixer.
    ///
    /// A single track matched in loudness passes untouched: nothing here moves
    /// the gain inside a beat until overlapping tracks reach the limiter. See
    /// the master-lab example before changing any of these.
    pub fn performance() -> Self {
        let mut bus = Self::banded();
        for (op, value) in Self::RESET {
            bus.set(op, value).expect("a known output setting");
        }
        bus
    }
    /// From the strip `Op::ResetOutput` leaves to `performance()`. Older
    /// versions in a room and older recordings know the reset only as that
    /// strip, so a reset sends these moves after it.
    pub const RESET: [(Op, f64); 6] = [
        (Op::Compressor, 0.),
        (Op::Upward, 0.),
        (Op::Multiband, 0.),
        (Op::RiderMax, 0.),
        (Op::RiderRecovery, 0.5),
        // Long enough to hold the gain from one kick to the next.
        (Op::Recovery, 200.),
    ];
    /// The defaults of 0.8.8 and 0.8.9. Never change these.
    pub fn banded() -> Self {
        Self {
            compressor: true,
            threshold: -6.,
            ratio: 4.,
            attack_ms: 1.5,
            multiband: true,
            upward: true,
            lift_threshold: -22.,
            lift_max: 2.,
            lift_ratio: 1.5,
            lift_attack_ms: 300.,
            headroom: 4.,
            clip: true,
            rider: true,
            rider_max: 2.,
            response: GainResponse::FAST,
            ..Self::default()
        }
    }
    pub(super) fn legacy() -> Self {
        Self {
            legacy: true,
            ..Self::default()
        }
    }
    pub fn valid(&self) -> bool {
        self.eq.valid()
            && self.valid_lift()
            && self.response.valid()
            && (-42.0..=0.).contains(&self.threshold)
            && (1.0..=12.).contains(&self.ratio)
            && (0.5..=100.).contains(&self.attack_ms)
            && (25.0..=1500.).contains(&self.release_ms)
            && (0.0..=12.).contains(&self.makeup)
            && (-9.0..=-0.5).contains(&self.ceiling)
            && (20.0..=800.).contains(&self.recovery_ms)
            && (0.0..=12.).contains(&self.headroom)
            && (0. ..=RIDER_LIFT_DB).contains(&self.rider_max)
    }
    fn valid_lift(&self) -> bool {
        (-54. ..=0.).contains(&self.lift_threshold)
            && (1. ..=12.).contains(&self.lift_ratio)
            && (0.5..=1000.).contains(&self.lift_attack_ms)
            && (0.5..=500.).contains(&self.lift_release_ms)
            && (-12. ..=12.).contains(&self.lift_makeup)
            && (0. ..=12.).contains(&self.lift_max)
    }
    pub fn set(&mut self, op: Op, value: f64) -> Result<()> {
        ensure!(value.is_finite(), "Invalid output setting");
        let v = value as f32;
        match op {
            Op::MasterLow => self.eq.set(0, v)?,
            Op::MasterMid => self.eq.set(1, v)?,
            Op::MasterHigh => self.eq.set(2, v)?,
            Op::Graphic => self.eq.graphic = v != 0.,
            Op::Limiter => self.limiter = v != 0.,
            Op::Ceiling => self.ceiling = v.clamp(-9., -0.5),
            Op::Recovery => self.recovery_ms = v.clamp(20., 800.),
            Op::Headroom => self.headroom = v.clamp(0., 12.),
            Op::Clip => self.clip = v != 0.,
            Op::RiderMax => self.rider_max = v.clamp(0., RIDER_LIFT_DB),
            Op::Rider => self.rider = v != 0.,
            Op::ResetOutput => *self = Self::banded(),
            Op::RiderResponse | Op::RiderAttack | Op::RiderRecovery | Op::RiderHold => {
                self.response.set(op, value)?
            }
            _ => self.set_compression(op, v)?,
        }
        self.legacy = false;
        Ok(())
    }
    fn set_compression(&mut self, op: Op, v: f32) -> Result<()> {
        match op {
            Op::Upward => self.upward = v != 0.,
            Op::LiftThreshold => self.lift_threshold = v.clamp(-54., 0.),
            Op::LiftRatio => self.lift_ratio = v.clamp(1., 12.),
            Op::LiftAttack => self.lift_attack_ms = v.clamp(0.5, 1000.),
            Op::LiftRelease => self.lift_release_ms = v.clamp(0.5, 500.),
            Op::LiftMakeup => self.lift_makeup = v.clamp(-12., 12.),
            Op::LiftMax => self.lift_max = v.clamp(0., 12.),
            Op::Multiband => self.multiband = v != 0.,
            Op::Compressor => self.compressor = v != 0.,
            Op::Threshold => self.threshold = v.clamp(-42., 0.),
            Op::Ratio => self.ratio = v.clamp(1., 12.),
            Op::Attack => self.attack_ms = v.clamp(0.5, 100.),
            Op::CompRelease => self.release_ms = v.clamp(25., 1500.),
            Op::Makeup => self.makeup = v.clamp(0., 12.),
            _ => bail!("Unknown output control"),
        }
        Ok(())
    }
}
impl Op {
    pub fn output_setting(self) -> bool {
        matches!(
            self,
            Self::MasterLow
                | Self::MasterMid
                | Self::MasterHigh
                | Self::Graphic
                | Self::Equalizer
                | Self::Upward
                | Self::LiftThreshold
                | Self::LiftMax
                | Self::LiftRatio
                | Self::LiftAttack
                | Self::LiftRelease
                | Self::LiftMakeup
                | Self::Multiband
                | Self::Limiter
                | Self::Compressor
                | Self::Threshold
                | Self::Ratio
                | Self::Attack
                | Self::CompRelease
                | Self::Makeup
                | Self::Ceiling
                | Self::Recovery
                | Self::Headroom
                | Self::Clip
                | Self::Rider
                | Self::RiderMax
                | Self::RiderResponse
                | Self::RiderAttack
                | Self::RiderRecovery
                | Self::RiderHold
                | Self::ResetOutput
        )
    }
}

// Keep the original gain staging for older recordings and partial profiles.
fn legacy_headroom() -> f32 {
    5.
}
fn performance_clip() -> bool {
    MasterBus::performance().clip
}
fn performance_rider() -> bool {
    MasterBus::performance().rider
}
/// Linear up to the knee, then a tanh curve that approaches the ceiling.
fn soft_clip(x: f32, knee: f32, ceiling: f32) -> f32 {
    let a = x.abs();
    if a <= knee {
        return x;
    }
    let room = ceiling - knee;
    (knee + room * ((a - knee) / room).tanh())
        .min(ceiling)
        .copysign(x)
}

fn linear(db: f32) -> f32 {
    10f32.powf(db * 0.05)
}
fn time(ms: f32) -> f32 {
    1. - (-1000. / (RATE as f32 * ms)).exp()
}
fn peak(s: Stereo) -> f32 {
    s[0].abs().max(s[1].abs())
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
struct ToneState {
    low: Stereo,
    body: Stereo,
    gains: [f32; 3],
}
impl ToneState {
    #[inline]
    fn process(&mut self, mut v: Stereo, target: [f32; 3]) -> Stereo {
        if self.gains != target {
            if self.gains == [0.; 3] {
                self.gains = target;
            } else {
                for (a, z) in self.gains.iter_mut().zip(target) {
                    let d = z - *a;
                    *a = if d.abs() < 0.00002 { z } else { *a + d * 0.008 };
                }
            }
        }
        let [l, m, h] = self.gains;
        for (k, x) in v.iter_mut().enumerate() {
            self.low[k] += BASS_ALPHA * (*x - self.low[k]);
            self.body[k] += TREBLE_ALPHA * (*x - self.body[k]);
            if self.low[k].abs() < 1e-20 {
                self.low[k] = 0.;
            }
            if self.body[k].abs() < 1e-20 {
                self.body[k] = 0.;
            }
            *x = *x * m + self.low[k] * (l - m) + (*x - self.body[k]) * (h - m);
        }
        v
    }
    fn valid(&self) -> bool {
        self.low
            .iter()
            .chain(&self.body)
            .all(|x| x.is_finite() && x.abs() <= 1e5)
            && self.gains.iter().all(|x| (0.0..=4.).contains(x))
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct Limiter {
    gain: f32,
    hold: u32,
    previous: Stereo,
}
impl Default for Limiter {
    fn default() -> Self {
        Self {
            gain: 1.,
            hold: 0,
            previous: [0.; 2],
        }
    }
}
impl Limiter {
    #[inline]
    fn process(&mut self, x: Stereo, strip: &Block) -> Stereo {
        if strip.params.limiter {
            self.apply(x, strip.threshold, strip.recovery, strip.limit_attack)
        } else {
            // Preserve float headroom for the WAV. Only the physical sample
            // converter clamps. Re-enabling starts without stale reduction.
            self.gain = 1.;
            self.hold = 0;
            self.previous = x;
            x
        }
    }
    fn valid(&self) -> bool {
        self.hold <= RATE / 200
            && (0. ..=1.).contains(&self.gain)
            && self.previous.iter().all(|p| p.is_finite() && p.abs() < 1e7)
    }
    /// `attack` 1 is the instant step. Below 1 the gain glides toward the
    /// target and a soft clipper after this stage holds the ceiling.
    #[inline]
    fn apply(&mut self, s: Stereo, ceiling: f32, recovery: f32, attack: f32) -> Stereo {
        // The difference term leaves extra room at high slew rates. The
        // guaranteed ceiling applies to rendered samples, not DAC true peaks.
        let slew = (s[0] - self.previous[0])
            .abs()
            .max((s[1] - self.previous[1]).abs());
        self.previous = s;
        let level = peak(s).max(slew * std::f32::consts::FRAC_1_SQRT_2);
        if self.hold > 0 {
            self.hold -= 1;
        } else if self.gain < 1. {
            self.gain += (1. - self.gain) * recovery;
            if self.gain > 0.9999 {
                self.gain = 1.;
            }
        }
        if level * self.gain > ceiling {
            let target = ceiling / level;
            self.gain = if attack < 1. {
                self.gain + (target - self.gain) * attack
            } else {
                target
            };
            self.hold = RATE / 200;
        }
        s.map(|v| v * self.gain)
    }
}

/// dB of limiter reduction the rider tolerates before it takes level off.
const RIDER_TARGET_DB: f32 = 0.3;
/// Most the rider ever takes off, in dB.
const RIDER_MAX_DB: f32 = 12.;
/// dB per second the rider's peak of the limiter input falls, slow enough
/// that the gaps between kicks still count as loud.
const RIDER_PEAK_FALL_DB: f32 = 10.;
/// The mix is loud while that peak, without the rider's attenuation, is
/// within this many dB of the limiter threshold: only then does the music
/// test the gain given back. Quieter, as in a breakdown, the rider holds.
const RIDER_LOUD_DB: f32 = 10.;
/// Bound saved history independently of the selected hold. Shortening it
/// during a breakdown can resume recovery on the next sample.
const MAX_QUIET: u32 = 30 * RATE;

const RIDER_LIFT_DB: f32 = 12.;
const WINDOW: u32 = RATE / 10;
const QUALIFY: u32 = 30;

/// Measure the raw mix before headroom and the master fader. Neither turning
/// down the speakers nor applying the rider itself should ask for more lift.
/// Evaluate energy on the sample clock, independent of driver block boundaries.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Program {
    average: f32,
    loud: bool,
    power: f32,
    samples: u32,
    steady: u32,
    lift: f32,
}
impl Program {
    fn observe(&mut self, dry: Stereo) {
        self.power += (dry[0] * dry[0] + dry[1] * dry[1]) * 0.5;
        self.samples += 1;
        if self.samples == WINDOW {
            let power = self.power / WINDOW as f32;
            self.power = 0.;
            self.samples = 0;
            // Loud material speeds up the return to unity. It never arms
            // a timer that prevents subsequent quiet music from lifting.
            self.loud = power >= 0.25 * 0.25;
            // Smooth energy over roughly one second. Judge the phrase,
            // rather than requiring every 100 ms window to be quiet.
            self.average = if self.steady == 0 {
                power
            } else {
                self.average + 0.1 * (power - self.average)
            };
            if power >= 0.0001 {
                self.steady = (self.steady + 1).min(QUALIFY);
            } else {
                self.steady = 0;
            }
            self.lift = if self.steady == QUALIFY {
                (linear(-18.) / self.average.sqrt()).clamp(1., linear(RIDER_LIFT_DB)) - 1.
            } else {
                0.
            };
        }
    }
    fn valid(&self) -> bool {
        self.average.is_finite()
            && self.average >= 0.
            && self.samples < WINDOW
            && self.steady <= QUALIFY
            && (0. ..=linear(RIDER_LIFT_DB) - 1.).contains(&self.lift)
            && self.power.is_finite()
            && self.power >= 0.
    }
}

/// Linear gain applied to the summed mix ahead of the chain.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(transparent)]
struct Rider(f32);
impl Default for Rider {
    fn default() -> Self {
        Self(1.)
    }
}
/// What the rider hears: the limiter input's slowly falling peak, and samples
/// it has been quiet, up to `MAX_QUIET`.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
struct Heard {
    #[serde(default)]
    program: Program,
    #[serde(default, skip_serializing_if = "prediction::Plan::empty")]
    plan: prediction::Plan,
    peak: f32,
    quiet: u32,
}
impl Rider {
    /// Once per sample, after the limiter. Linear domain: the step down is
    /// proportional to how far the limiter gain sits under the target.
    #[inline]
    fn ride(&mut self, heard: &mut Heard, input: Stereo, limiter: f32, strip: &mut Block) {
        let p = &strip.params;
        if !(p.rider && p.limiter) {
            self.0 = 1.;
            *heard = Heard::default();
        } else {
            heard.peak = peak(input).max(heard.peak * strip.rider_fall);
            if heard.peak < 1e-20 {
                heard.peak = 0.;
            }
            heard.quiet = if heard.peak >= strip.rider_loud * self.0 {
                0
            } else {
                (heard.quiet + 1).min(MAX_QUIET)
            };
            self.correct(heard, limiter, strip);
        }
        strip.rider = self.0;
    }
    fn return_rate(&self, heard: &Heard, strip: &Block, guard: bool) -> f32 {
        if heard.program.loud || guard {
            strip.rider_drop
        } else if heard.plan.retiring(self.0) {
            strip.rider_ahead
        } else {
            strip.rider_back
        }
    }

    #[inline]
    fn correct(&mut self, heard: &Heard, limiter: f32, strip: &Block) {
        let guard = heard.peak >= strip.threshold * 0.9;
        let target = if guard {
            1.
        } else {
            heard
                .plan
                .advance(1. + heard.program.lift)
                .min(strip.rider_cap)
        };
        if self.0 > target {
            let back = self.return_rate(heard, strip, guard);
            self.0 = (self.0 * back).max(target);
        } else if limiter < strip.rider_target {
            let excess = 1. - limiter / strip.rider_target;
            self.0 = (self.0 * (1. - excess * strip.rider_step)).max(strip.rider_floor);
        } else if heard.plan.returning(self.0) && heard.peak < strip.threshold * 0.8 {
            self.0 = (self.0 * strip.rider_restore).min(target);
        } else if self.0 >= 1. {
            if heard.peak < strip.threshold * 0.8 {
                self.0 = (self.0 * strip.rider_rise).min(target);
            }
        } else if heard.quiet == 0 || heard.quiet >= strip.rider_hold {
            self.0 = (self.0 * strip.rider_rise).min(1.).min(target);
        }
    }
}

/// Each local pair owns its own filter history. Only the EQ settings are shared.
#[derive(Clone, Copy, Default, Debug)]
pub struct MonitorEq {
    tone: ToneState,
    curve: graphic::Bank,
}
impl MonitorEq {
    fn prepare(&mut self, eq: &Tone) {
        self.curve.prepare(eq, self.tone.gains == [0.; 3]);
    }
    #[inline]
    fn process(&mut self, v: Stereo, gains: [f32; 3], graphic: bool) -> Stereo {
        let basic = self.tone.process(v, gains);
        self.curve.blend(v, basic, graphic)
    }
    /// Apply to the local device copy at mixer rate, after the master taps.
    pub fn speakers(&mut self, frames: &mut [Output], eq: &Tone) {
        let mut filter = self.filter(eq);
        for frame in frames {
            frame.master = filter(frame.master);
        }
    }

    pub(super) fn filter(&mut self, eq: &Tone) -> impl FnMut(Stereo) -> Stereo + '_ {
        self.prepare(eq);
        let gains = eq.gains();
        let graphic = eq.graphic;
        move |pair| self.process(pair, gains, graphic)
    }
}

#[derive(Clone, Copy, Default, Debug, Serialize, Deserialize)]
pub(crate) struct Processors {
    master: ToneState,
    #[serde(default, skip_serializing_if = "graphic::Bank::idle")]
    curve: graphic::Bank,
    #[serde(default, skip_serializing_if = "dynamics::Upward::silent")]
    up: dynamics::Upward,
    #[serde(default, skip_serializing_if = "dynamics::Split::off")]
    split: dynamics::Split,
    #[serde(skip)]
    monitor: MonitorEq,
    compression: f32,
    limiter: Limiter,
    #[serde(default, skip_serializing_if = "crest::Guard::idle")]
    crest: crest::Guard,
    #[serde(default)]
    rider: Rider,
    #[serde(default)]
    heard: Heard,
    #[serde(skip)]
    phones: Limiter,
}
impl Processors {
    pub(super) fn measure_from(&mut self, frame: u64) {
        self.heard.program = Program {
            samples: (frame % u64::from(WINDOW)) as u32,
            ..Program::default()
        };
    }
    // Never retain the private cue filter or its preceding stereo samples in the timeline.
    pub(super) fn checkpoint(self) -> Self {
        Self {
            master: self.master,
            curve: self.curve,
            up: self.up,
            split: self.split,
            compression: self.compression,
            limiter: self.limiter,
            crest: self.crest,
            rider: self.rider,
            heard: self.heard,
            ..Self::default()
        }
    }
    pub(super) fn rider_state(&self, strip: &Block) -> Option<RiderState> {
        let p = &strip.params;
        if !p.rider || !p.limiter || p.legacy {
            return None;
        }
        let program = &self.heard.program;
        Some(if self.rider.0 < 1. {
            RiderState::Cutting
        } else if self.heard.peak >= strip.threshold * 0.8 {
            RiderState::PeakGuard
        } else if program.loud {
            RiderState::AtLevel
        } else if program.steady == 0 {
            RiderState::NoSignal
        } else if program.steady < QUALIFY {
            RiderState::Measuring
        } else if program.lift > 0. && p.rider_max > 0. {
            RiderState::Lifting
        } else {
            RiderState::AtLevel
        })
    }
    pub(super) fn rider(&mut self, dry: Stereo, p: &MasterBus) -> f32 {
        if p.rider && p.limiter && !p.legacy {
            self.heard.program.observe(dry);
        } else {
            self.heard.program = Program::default();
        }
        if !p.rider || !p.limiter || p.legacy {
            return 1.;
        }
        self.rider.0
    }
    pub(super) fn valid(&self) -> bool {
        self.master.valid()
            && self.monitor.tone.valid()
            && self.monitor.curve.valid()
            && (0.0..=180.).contains(&self.compression)
            && self.limiter.valid()
            && self.crest.valid()
            && self.rider.0 > 0.
            && self.rider.0 <= linear(RIDER_LIFT_DB)
            && self.heard.program.valid()
            && self.heard.plan.valid()
            && (0. ..1e7).contains(&self.heard.peak)
            && self.heard.quiet <= MAX_QUIET
            && self.phones.valid()
            && self.curve.valid()
            && self.up.valid()
            && self.split.valid()
    }
    pub(super) fn prepare(&mut self, b: &Board, h: &Phones) {
        if !b.output.clip || !b.output.limiter || b.output.legacy {
            self.crest = crest::Guard::default();
        }
        self.curve
            .prepare(&b.output.eq, self.master.gains == [0.; 3]);
        self.monitor.prepare(&h.eq);
    }
    #[inline]
    pub(super) fn master(&mut self, src: Stereo, strip: &mut Block) -> Stereo {
        let opt = &strip.params;
        if opt.legacy {
            self.rider = Rider::default();
            self.heard = Heard::default();
            return src.map(|x| (x * strip.level).clamp(-1., 1.));
        }
        let basic = self.master.process(src, strip.master);
        let input = self.curve.blend(src, basic, opt.eq.graphic);
        // Reserve slow gain first. Each band can only use the remaining
        // dynamic lift. Manual makeup remains an independent trim.
        strip.fast_cap = if !opt.rider || !opt.limiter || !opt.upward {
            12.
        } else if self.rider.0 <= 1. {
            opt.rider_max.max(0.)
        } else {
            (opt.rider_max - 20. * self.rider.0.log10()).max(0.)
        };
        let x = if strip.params.multiband || !self.split.off() {
            let previous = (strip.boost, strip.compression);
            let full = dynamics::process(input, &mut self.compression, &mut self.up, strip).0;
            (strip.boost, strip.compression) = previous;
            self.split.render(input, full, strip)
        } else {
            dynamics::process(input, &mut self.compression, &mut self.up, strip).0
        };
        let y = self.limiter.process(x, strip);
        strip.reduction = strip.reduction.min(self.limiter.gain);
        self.rider
            .ride(&mut self.heard, x, self.limiter.gain, strip);
        if !strip.params.clip {
            return y;
        }
        let clipped = y.map(|v| soft_clip(v, strip.threshold, strip.ceiling));
        if !strip.params.limiter {
            return clipped;
        }
        let gain = self.crest.gain(clipped, &strip.crest);
        if gain == 1. {
            return clipped;
        }
        strip.reduction = strip.reduction.min(self.limiter.gain * gain);
        clipped.map(|v| v * gain)
    }
    #[inline]
    pub(super) fn phones(&mut self, v: Stereo, strip: &Block) -> Stereo {
        if strip.params.legacy {
            return v.map(|x| x.clamp(-1., 1.));
        }
        let x = self.monitor.process(v, strip.phones, strip.phone_curve);
        self.phones.apply(x, 0.8912509, strip.monitor_release, 1.)
    }
}

// Coefficients are constant between control boundaries. No allocation,
// locks or per-sample coefficient updates on the default path.
pub(super) struct Block {
    params: MasterBus,
    phone_curve: bool,
    lift_cutoff: f32,
    lift_slope: f32,
    lift_trim_rate: f32,
    raise: f32,
    back_off: f32,
    detector: f32,
    boost: f32,
    bands: [[f32; 3]; 3],
    band_peaks: [[f32; 4]; 3],
    master: [f32; 3],
    phones: [f32; 3],
    level: f32,
    below_knee: f32,
    makeup: f32,
    attack: f32,
    release: f32,
    settled_bits: u32,
    slope: f32,
    ceiling: f32,
    crest: crest::Limits,
    /// Limiter target: the ceiling, or the soft clip knee 1.5 dB below it.
    threshold: f32,
    limit_attack: f32,
    pub(super) headroom: f32,
    recovery: f32,
    monitor_release: f32,
    reduction: f32,
    compression: f32,
    rider_target: f32,
    rider_step: f32,
    rider_hold: u32,
    rider_rise: f32,
    rider_back: f32,
    rider_ahead: f32,
    rider_restore: f32,
    rider_drop: f32,
    rider_cap: f32,
    fast_cap: f32,
    rider_floor: f32,
    rider_fall: f32,
    /// Limiter input peak, at unity rider gain, that counts as loud.
    rider_loud: f32,
    /// Rider gain after the last sample.
    rider: f32,
}
impl Block {
    pub(super) fn new(b: &Board, h: &Phones) -> Self {
        let p = b.output;
        let threshold = linear(if p.clip { p.ceiling - 1.5 } else { p.ceiling });
        let ceiling = linear(p.ceiling);
        let release = time(p.release_ms);
        // Positive subnormals count steps of 2^-149. A release of at most
        // half a step rounds to zero. Keep the precise saved reduction and
        // use the cached gain only if subtracting it also changes nothing.
        let last = (0.5 / f64::from(release)) as u32;
        let settled_bits = if p.makeup - f32::from_bits(last) == p.makeup {
            last
        } else {
            0
        };
        Self {
            params: p,
            phone_curve: h.eq.graphic,
            // Only take a shortcut where the original dB curve is flat.
            // Leave 0.1 dB at each boundary to the original calculation.
            lift_cutoff: linear(2. * (p.lift_threshold + 0.1)),
            below_knee: linear(p.threshold - 3.1),
            makeup: linear(p.makeup),
            lift_slope: 1. - p.lift_ratio.recip(),
            lift_trim_rate: time(5.),
            raise: time(p.lift_attack_ms),
            back_off: time(p.lift_release_ms),
            detector: time(28.),
            boost: 0.,
            bands: [[0., 0., 1.]; 3],
            band_peaks: [[0.; 4]; 3],
            master: p.eq.gains(),
            phones: h.eq.gains(),
            level: b.master,
            attack: time(p.attack_ms),
            release,
            settled_bits,
            slope: 1. - p.ratio.recip(),
            ceiling,
            crest: crest::Limits::new(ceiling),
            threshold,
            // 1 ms ducked a lone 6 dB spike by 0.15 dB for the hold and
            // recovery: the slew detector also fires on its trailing edge.
            limit_attack: if p.clip { time(2.) } else { 1. },
            headroom: linear(-p.headroom),
            recovery: time(p.recovery_ms),
            monitor_release: time(120.),
            reduction: 1.,
            compression: 0.,
            rider_target: linear(-RIDER_TARGET_DB),
            rider_step: 1. / ((p.response.attack_ms / 1000.) * RATE as f32),
            rider_hold: (p.response.hold_s * RATE as f32).round() as u32,
            rider_rise: linear(p.response.recovery_db_s / RATE as f32),
            rider_floor: linear(-RIDER_MAX_DB),
            rider_cap: linear(p.rider_max),
            fast_cap: 12.,
            rider_drop: linear(-240. / RATE as f32),
            rider_back: linear(-4. / RATE as f32),
            rider_ahead: linear(-66. / RATE as f32),
            rider_restore: linear(8. / RATE as f32),
            rider_fall: linear(-RIDER_PEAK_FALL_DB / RATE as f32),
            rider_loud: threshold * linear(-RIDER_LOUD_DB),
            rider: 1.,
        }
    }
    pub(super) fn meter(self, levels: &mut Levels) {
        levels.limiting = if self.reduction < 1. {
            -20. * self.reduction.max(1e-9).log10()
        } else {
            0.
        };
        levels.compression = self.compression;
        levels.boost = self.boost;
        levels.rider = if self.rider != 1. {
            -20. * self.rider.log10()
        } else {
            0.
        };
        levels.bands = self.params.multiband.then(|| {
            self.bands.map(|[boost, compression, gain]| {
                // Unity gain is -0 dB in the per-sample meter. Preserve its
                // sign in serialized readings. Legacy output skips the bands.
                let reduction = if self.params.legacy {
                    0.
                } else {
                    -20. * gain.max(1e-9).log10()
                };
                [boost, compression, reduction]
            })
        });
        levels.band_peaks = self.params.multiband.then_some(self.band_peaks);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rider_restores_active_lift_and_partial_measurement() {
        let mut p = Processors {
            rider: Rider(1.2),
            ..Processors::default()
        };
        for _ in 0..WINDOW * QUALIFY + 51 {
            p.heard.program.observe([0.08; 2]);
        }
        let text = serde_json::to_string(&p.checkpoint()).unwrap();
        let back: Processors = serde_json::from_str(&text).unwrap();
        assert!(back.valid() && back.rider.0 == 1.2);
        assert_eq!(back.heard.program.samples, 51);
        assert_eq!(back.heard.program.power, p.heard.program.power);
        assert!(back.heard.program.lift > 0.);
    }

    #[test]
    fn rider_checkpoints_load_without_what_it_heard() {
        let mut p = Processors {
            rider: Rider(0.5),
            heard: Heard {
                peak: 0.3,
                quiet: 7,
                ..Heard::default()
            },
            ..Processors::default()
        };
        let text = serde_json::to_string(&p.checkpoint()).unwrap();
        let back: Processors = serde_json::from_str(&text).unwrap();
        assert_eq!((back.heard.peak, back.heard.quiet), (0.3, 7));
        // Saved before the level gate: the rider gain alone.
        let mut old: serde_json::Value = serde_json::from_str(&text).unwrap();
        old.as_object_mut().unwrap().remove("heard");
        let old: Processors = serde_json::from_value(old).unwrap();
        assert!(old.valid() && old.rider.0 == 0.5 && old.heard.quiet == 0);
        p.heard.quiet = MAX_QUIET + 1;
        assert!(!p.valid());
        p.heard = Heard {
            peak: f32::NAN,
            quiet: 0,
            ..Heard::default()
        };
        assert!(!p.valid());
    }
}
