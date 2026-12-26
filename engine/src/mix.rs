use crate::*;

pub(crate) mod continuation;
pub mod detail;
mod drop_preview;
pub use drop_preview::{DropPlan, DropPoint, DropPreview, DropRequest};
mod external;
mod paired;
pub mod parts;
mod performance;
pub use external::{ExternalFrame, LineFeed, LocalControls};
pub use paired::Partner;
mod output;
mod resample;
mod sampler;
mod stretch;
mod tempo;
mod transport;
pub use output::{MasterBus, MonitorEq, Point as EqPoint, Shape as EqShape, Tone};
pub use performance::{KEYS, PADS};
pub use sampler::{HITS, SAMPLER, SampleCut, Sampler};
pub use tempo::LoadOptions;
pub use transport::Jog;

pub const DECKS: usize = 8;
pub const MIC: usize = SAMPLER + 1;
pub const NAMES: [&str; DECKS] = ["1", "2", "3", "4", "5", "6", "7", "8"];
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{collections::VecDeque, sync::Arc};

#[derive(
    Clone, Copy, Default, Debug, Eq, PartialEq, Ord, PartialOrd, Hash, Serialize, Deserialize,
)]
#[serde(try_from = "String", into = "String")]
pub enum Actor {
    #[default]
    Solo,
    Host,
    Friend,
    System,
    Dj(u32),
}
impl TryFrom<String> for Actor {
    type Error = &'static str;
    fn try_from(s: String) -> std::result::Result<Self, Self::Error> {
        match s.as_str() {
            "solo" => Ok(Self::Solo),
            "host" => Ok(Self::Host),
            "friend" => Ok(Self::Friend),
            "system" => Ok(Self::System),
            _ => s
                .strip_prefix("dj-")
                .and_then(|n| n.parse().ok())
                .map(Self::Dj)
                .ok_or("Unknown DJ"),
        }
    }
}
impl From<Actor> for String {
    fn from(who: Actor) -> Self {
        match who {
            Actor::Solo => "solo".into(),
            Actor::Host => "host".into(),
            Actor::Friend => "friend".into(),
            Actor::System => "system".into(),
            Actor::Dj(n) => format!("dj-{n}"),
        }
    }
}
impl Actor {
    pub fn shared(self) -> bool {
        matches!(self, Self::Host | Self::Friend | Self::Dj(_))
    }
    fn owns_elsewhere(self, d: &Deck) -> bool {
        d.owner.is_some_and(|o| o != self)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Op {
    Select,
    Unload,
    Ready,
    Claim,
    Offer,
    Decline,
    Release,
    Play,
    Pause,
    CueOn,
    CueOff,
    ReturnCue,
    Seek,
    AlignPoint,
    Nudge,
    Wheel,
    Scrub,
    ScrubTo,
    EndScrub,
    Touch,
    LetGo,
    Reverse,
    Slip,
    LoopIn,
    LoopOut,
    ResizeLoop,
    Parts,
    DetailedParts,
    TogglePart,
    PartEq,
    TogglePartEq,
    Split,
    CopyDeck,
    FxParts,
    ToggleFxPart,
    SoloFxPart,
    BeatSelect,
    BeatTarget,
    BeatStep,
    BeatTime,
    BeatDepth,
    BeatOn,
    BeatToggle,
    Transpose,
    Keyboard,
    PadFx,
    Sample,
    SampleLevel,
    Jump,
    BeatJump,
    CueLoop,
    Loop,
    ToggleLoop,
    ToggleFader,
    Grid,
    Sync,
    TempoMaster,
    ResetPitch,
    TempoLock,
    Lock,
    Pitch,
    Range,
    Trim,
    Color,
    SelectFx,
    Low,
    Mid,
    High,
    Fader,
    Assign,
    Cross,
    Master,
    MasterLow,
    MasterMid,
    MasterHigh,
    Graphic,
    Equalizer,
    Multiband,
    Upward,
    LiftThreshold,
    LiftMax,
    Limiter,
    Compressor,
    Threshold,
    Ratio,
    Attack,
    CompRelease,
    Makeup,
    Ceiling,
    Recovery,
    ResetOutput,
    Retry,
    Resume,
    LiftRatio,
    LiftAttack,
    LiftRelease,
    LiftMakeup,
    Headroom,
    Clip,
    Rider,
    RiderMax,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Alignment {
    pub leader: usize,
    pub id: Id,
    pub rev: u64,
    pub at: f64,
}
/// How a performance gesture originated. Independent of the DJ who sent it.
/// This field is descriptive only and must never affect control permissions.
#[derive(
    Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize, Deserialize,
)]
#[serde(rename_all = "lowercase")]
pub enum InputSource {
    #[default]
    Unknown,
    Mouse,
    Keyboard,
    Touch,
    Pen,
    Midi,
}
impl InputSource {
    fn unknown(&self) -> bool {
        *self == Self::Unknown
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Mouse => "mouse",
            Self::Keyboard => "keyboard",
            Self::Touch => "touch",
            Self::Pen => "pen",
            Self::Midi => "midi",
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Change {
    #[serde(default, skip_serializing_if = "InputSource::unknown")]
    pub input: InputSource,
    pub side: usize,
    pub op: Op,
    #[serde(default)]
    pub value: f64,
    #[serde(default)]
    pub id: Id,
    #[serde(default)]
    pub rev: u64,
    #[serde(default)]
    pub marks: Option<Marks>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub point: Option<EqPoint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loop_end: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub partner: Option<Partner>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut: Option<SampleCut>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<detail::Span>,
    #[serde(default, skip_serializing_if = "LoadOptions::empty")]
    pub load: LoadOptions,
    /// None preserves recordings made before selections carried grid provenance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_grid: Option<bool>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub empty_only: bool,
    /// Automatic replacement is bound to the exact deck the DJ saw.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smart_before: Option<u64>,
    /// Explicit confirmation on the local deck. Rooms expand it into existing controls.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replace_before: Option<u64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mute_on_load: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub start_at_zero: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_rev: Option<u64>,
    /// Auto-apply window for a playing seek waiting on room audio.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seek_timeout_ms: Option<u32>,
    /// Chosen point on the clock deck, in its own source frames.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<Alignment>,
    /// Optional timing waits for the next grid beat after a button press.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub next_beat: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipient: Option<Actor>,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub pass_id: u32,
}
impl Change {
    /// Resolve button intent against the most recent accepted deck state.
    /// The exported event is an absolute value, even if no paint occurred
    /// between the two clicks. Play remains an explicit, single-start action.
    pub fn resolve(mut self, board: &Board) -> Self {
        if let Some(d) = board.decks.get(self.side) {
            match self.op {
                Op::TogglePart if matches!(self.value, 1. | 2. | 4. | 8. | 16.) => {
                    self.op = Op::Parts;
                    self.value = parts::toggle(d.parts, self.value as u8) as f64;
                }
                Op::TogglePartEq => {
                    self.op = Op::PartEq;
                    self.value = if d.part_eq { 0. } else { 1. };
                }
                Op::ToggleFxPart | Op::SoloFxPart
                    if matches!(self.value, 1. | 2. | 4. | 8. | 16.) =>
                {
                    let selected = board.beat_fx.parts;
                    let key = self.value as u8;
                    self.value = (if self.op == Op::ToggleFxPart {
                        parts::toggle(selected, key)
                    } else if selected == key {
                        parts::ALL
                    } else {
                        key
                    }) as f64;
                    self.op = Op::FxParts;
                }
                Op::BeatStep => {
                    self.op = Op::BeatTime;
                    self.value = (board.beat_fx.step as f64 + self.value)
                        .clamp(0., (beat_fx::BEATS.len() - 1) as f64);
                }
                Op::BeatToggle => {
                    self.op = Op::BeatOn;
                    self.value = if board.beat_fx.on { 0. } else { 1. };
                }
                Op::ToggleLoop => {
                    self.op = Op::Loop;
                    if d.looping() {
                        self.value = 0.;
                    }
                }
                Op::ToggleFader => {
                    self.op = Op::Fader;
                    self.value = if d.fader > 0. { 0. } else { 1. };
                }
                _ => {}
            }
        }
        self
    }

    pub fn new(side: usize, op: Op, value: f64) -> Self {
        Self {
            input: InputSource::Unknown,
            side,
            op,
            value,
            id: Id::default(),
            rev: 0,
            marks: None,
            point: None,
            loop_end: None,
            partner: None,
            destination: None,
            cut: None,
            detail: None,
            next_beat: false,
            recipient: None,
            pass_id: 0,
            load: LoadOptions::default(),
            has_grid: None,
            empty_only: false,
            smart_before: None,
            replace_before: None,
            mute_on_load: false,
            start_at_zero: false,
            source_rev: None,
            seek_timeout_ms: None,
            align: None,
        }
    }
    pub fn on(mut self, deck: &Deck) -> Self {
        self.id = deck.id;
        self.rev = deck.rev;
        if matches!(self.op, Op::Offer | Op::Claim | Op::Release | Op::Decline) {
            self.pass_id = deck.pass_id;
        }
        self
    }
    pub fn select(side: usize, id: Id, marks: Marks, rev: u64) -> Self {
        Self {
            id,
            rev,
            marks: Some(marks),
            ..Self::new(side, Op::Select, 0.)
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Deck {
    pub id: Id,
    pub rev: u64,
    pub length: usize,
    pub marks: Marks,
    /// None preserves recordings made before selections carried grid provenance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_grid: Option<bool>,
    pub pos: f64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub start_at_zero: bool,
    pub playing: bool,
    pub holding: bool,
    pub loop_in: f64,
    pub loop_out: f64,
    pub sync: bool,
    pub leader: usize,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub explicit_sync: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held_bpm: Option<f64>,
    pub assign: i8,
    pub lock: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub tempo_lock: bool,
    pub pitch: f64,
    pub range: f64,
    pub trim: f32,
    pub low: f32,
    pub mid: f32,
    pub high: f32,
    #[serde(default)]
    pub color: f32,
    pub fader: f32,
    pub owner: Option<Actor>,
    pub offered: bool,
    // Handoff state travels with the sounding deck, including an empty
    // claimed deck and a room whose clock has just changed hands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipient: Option<Actor>,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub pass_id: u32,
    pub starts: u32,
    #[serde(default, skip_serializing_if = "Jog::empty")]
    pub jog: Jog,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub key_shift: i8,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub key_pad: u8,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub key_preview: bool,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub pad_fx: u8,
    #[serde(default = "parts::all", skip_serializing_if = "parts::full")]
    pub parts: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<detail::Span>,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub part_eq: bool,
}
impl Default for Deck {
    fn default() -> Self {
        Self {
            id: Id::default(),
            rev: 0,
            length: 0,
            marks: Marks::default(),
            has_grid: None,
            pos: 0.,
            start_at_zero: false,
            playing: false,
            holding: false,
            loop_in: 0.,
            loop_out: 0.,
            sync: false,
            leader: 0,
            explicit_sync: false,
            held_bpm: None,
            assign: 0,
            lock: false,
            tempo_lock: false,
            pitch: 0.,
            range: 6.,
            trim: 1.,
            low: 1.,
            mid: 1.,
            high: 1.,
            color: 0.,
            fader: 1.,
            owner: None,
            offered: false,
            recipient: None,
            pass_id: 0,
            starts: 0,
            jog: Jog::default(),
            key_shift: 0,
            key_pad: 0,
            key_preview: false,
            pad_fx: 0,
            parts: parts::ALL,
            detail: None,
            part_eq: false,
        }
    }
}
impl Deck {
    pub fn ready(&self) -> bool {
        self.length > 0
    }
    pub fn own_bpm(&self) -> f64 {
        self.held_bpm
            .unwrap_or(self.marks.bpm * (1. + self.pitch / 100.))
    }
    pub fn looping(&self) -> bool {
        self.loop_out > self.loop_in
    }
    fn seek(&mut self, p: f64) -> Result<()> {
        ensure!(
            (0.0..self.length as f64).contains(&p),
            "Outside the prepared edit. Pick a beat within the waveform"
        );
        self.reset_motion();
        self.pos = p;
        self.loop_out = 0.;
        Ok(())
    }
    fn advance(&mut self, delta: f64) {
        if !self.playing {
            return;
        }
        self.pos += delta;
        if self.looping() && self.pos >= self.loop_out {
            self.pos = self.loop_in + (self.pos - self.loop_in) % (self.loop_out - self.loop_in);
        } else if self.pos >= self.length as f64 {
            self.pos = self.length as f64;
            self.playing = false;
            self.holding = false;
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Board {
    pub decks: [Deck; DECKS],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tempo_master: Option<usize>,
    pub cross: f32,
    #[serde(default)]
    pub fx: ColorFx,
    #[serde(default, skip_serializing_if = "BeatFx::empty")]
    pub beat_fx: BeatFx,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub sampler: Sampler,
    #[serde(default = "MasterBus::legacy")]
    pub output: MasterBus,
    pub master: f32,
}
impl Default for Board {
    fn default() -> Self {
        let decks = std::array::from_fn(|i| Deck {
            fader: if i == 0 { 1. } else { 0. },
            assign: if i % 2 == 0 { -1 } else { 1 },
            leader: i ^ 1,
            ..Default::default()
        });
        Self {
            decks,
            tempo_master: None,
            cross: 0.,
            fx: ColorFx::default(),
            beat_fx: BeatFx::default(),
            sampler: Sampler::default(),
            master: 0.8,
            output: MasterBus::default(),
        }
    }
}
impl Board {
    pub fn bpm(&self, i: usize) -> f64 {
        self.decks[if self.decks[i].sync {
            self.decks[i].leader
        } else {
            i
        }]
        .own_bpm()
    }
    pub fn base_speed(&self, i: usize) -> f64 {
        self.bpm(i) / self.decks[i].marks.bpm
    }
    // Wide can park the transport at zero. Delays and scratch effects
    // still need a finite beat interval while the platter is stopped.
    fn effect_bpm(&self, i: usize) -> f64 {
        let bpm = self.bpm(i);
        if bpm > 0. {
            bpm
        } else {
            self.decks[i].marks.bpm
        }
    }
    pub fn speed(&self, i: usize) -> f64 {
        self.decks[i].velocity(self.base_speed(i))
    }
    pub fn advance(&mut self, frames: u64) {
        let mut left = frames;
        while left > 0 {
            let span = self.motion_span(left);
            let moving = self.jog_mask();
            let live = self.live_mask();
            let base = std::array::from_fn::<_, DECKS, _>(|i| self.base_speed(i));
            for (d, speed) in self.decks.iter_mut().zip(base) {
                d.travel_span(speed, span);
            }
            self.complete_motion(moving, live);
            left -= span;
        }
        self.beat_fx.tick(frames);
        self.sampler.advance(frames);
    }
    pub fn until_drop(&self, i: usize) -> Option<f64> {
        let d = &self.decks[i];
        if !d.ready() || d.jog.moving() || (d.looping() && d.marks.drop >= d.loop_out) {
            return None;
        }
        let mut dist = d.marks.drop - d.pos;
        if dist < 0. && d.looping() && d.marks.drop >= d.loop_in {
            dist += d.loop_out - d.loop_in;
        }
        let speed = self.speed(i);
        (speed > 0.).then(|| dist / speed)
    }
    pub fn wait_bars(&self, leader: usize) -> Option<f64> {
        Some(
            (self.until_drop(leader)? - self.until_drop(leader ^ 1)?)
                / (4. * beat(self.bpm(leader))),
        )
    }

    /// Use the playing tempo master first, then the next audible deck.
    /// Compute from the forecast, not a stale UI frame. Count a grid line
    /// rounded to the current sample as current, so two taps at the same
    /// boundary share it even with non-integral frames per beat.
    pub fn next_beat_delay(&self) -> u64 {
        let Some(i) = self.clock_deck() else {
            return 0;
        };
        let d = &self.decks[i];
        let step = beat(d.marks.bpm);
        let speed = self.speed(i);
        let index = ((d.pos - d.marks.grid - speed * 0.5) / step).ceil();
        let target = d.marks.grid + index * step;
        if target >= d.length as f64 {
            return 0;
        }
        ((target - d.pos) / speed).round().max(0.) as u64
    }

    /// Wide can stretch one beat into minutes. A button must not hold up
    /// the control queue or land unexpectedly long after the DJ pressed it.
    pub fn button_delay(&self) -> Result<u64> {
        let wait = self.next_beat_delay();
        // Four seconds is one beat at the previous minimum of 15 BPM.
        ensure!(
            wait <= 4 * u64::from(RATE),
            "Next beat is over four seconds away. Raise the tempo or turn off Quantize"
        );
        Ok(wait)
    }

    /// Called on a tentative copy by the host. Nothing is published on error.
    /// Only the room clock authorizes this path. Keep attribution on the
    /// actual performer and ownership on the existing strip until a reload.
    pub fn apply_shared(&mut self, who: Actor, m: Change) -> Result<()> {
        if matches!(
            m.op,
            Op::Offer | Op::Claim | Op::Release | Op::Decline | Op::Unload
        ) {
            return self.apply(who, m);
        }
        let mut trial = *self;
        ensure!(m.side < DECKS, "Invalid deck");
        // Global FX can target a different deck from the control strip.
        // The clock has authorized this edit. The original owners are
        // restored below, and normal FX validation still runs.
        let global_fx = matches!(
            m.op,
            Op::SelectFx
                | Op::BeatSelect
                | Op::BeatTime
                | Op::BeatDepth
                | Op::BeatOn
                | Op::BeatTarget
                | Op::FxParts
        );
        for (i, d) in trial.decks.iter_mut().enumerate() {
            if (global_fx || i == m.side || (m.partner.is_some() && i == m.partner_side()))
                && d.owner.is_some()
            {
                d.owner = Some(who);
            }
        }
        trial.apply(who, m)?;
        for (old, d) in self.decks.iter().zip(&mut trial.decks) {
            if old.rev == d.rev && old.owner.is_some() {
                d.owner = old.owner;
            }
        }
        *self = trial;
        Ok(())
    }
    pub fn apply(&mut self, who: Actor, m: Change) -> Result<()> {
        ensure!(
            m.destination.is_none_or(|j| m.replaces_partner()
                && m.partner.is_some()
                && j < DECKS
                && j != m.side),
            "Choose another destination deck"
        );
        let live = self.live_mask();
        let moving = self.jog_mask();
        let prior_tempo = matches!(
            m.op,
            Op::Pitch | Op::Range | Op::ResetPitch | Op::TempoLock | Op::Grid
        )
        .then(|| std::array::from_fn(|i| self.bpm(i)));
        let phases = std::array::from_fn::<_, DECKS, _>(|i| self.decks[i].phase_state(i));
        // A deliberate replay includes the first sample, even on a follower.
        let replay = if m.op == Op::Play {
            self.mask(|_, d| d.ready() && d.pos >= d.length as f64)
        } else {
            0
        };
        if let Some(other) = m.partner {
            let mut both = *self;
            both.apply_pair(who, m, other)?;
            *self = both;
        } else {
            self.apply_one(who, m)?;
        }
        if let Some(previous) = prior_tempo {
            self.release_incompatible(previous);
        }
        // Align preserves the chosen clock even when it starts a muted deck.
        if m.op != Op::AlignPoint {
            self.complete_motion(moving, live);
        }
        let mut changed = self.mask(|i, d| d.phase_state(i) != phases[i]);
        if m.op == Op::Sync && m.value != 0. {
            changed |= 1 << m.side;
        }
        let mark = m.op == Op::Seek && {
            let marks = self.decks[m.side].marks;
            (marks.cue - m.value).abs() < 0.5 || (marks.drop - m.value).abs() < 0.5
        };
        let exact = if m.op == Op::Nudge { changed } else { replay };
        self.align_after(changed, mark.then_some(m.side), exact);
        Ok(())
    }
    fn apply_one(&mut self, who: Actor, m: Change) -> Result<()> {
        use Op::*;
        let m = m.resolve(self);
        let i = m.side;
        ensure!(i < DECKS && m.value.is_finite(), "Invalid control");
        ensure!(
            m.cut.is_none() || m.op == Sample,
            "Unexpected sampler source"
        );
        let mut reference_playing = false;
        let x = if m.op == AlignPoint {
            // The first clicked cue is the fixed reference. Tempo leadership
            // is independent of the order of this one-shot position edit.
            let point = m.align.context("Choose a reference cue")?;
            let lead = point.leader;
            let reference = self.decks.get(lead).context("Invalid reference deck")?;
            let target = &self.decks[i];
            ensure!(
                i != lead
                    && reference.ready()
                    && reference.rev == point.rev
                    && reference.id == point.id
                    && target.ready(),
                "A track changed. Pick the cues again"
            );
            ensure!(
                !reference.looping()
                    && !target.looping()
                    && !reference.jog.moving()
                    && !target.jog.moving()
                    && !reference.holding
                    && !target.holding,
                "Release Cue, scratching and loops before aligning"
            );
            reference_playing = reference.playing;
            let at = point.at;
            // A newly loaded track can be parked at a cue just past its
            // beat-corrected drop. Its unused intro is still available.
            let earliest =
                if !target.playing && target.starts == 0 && target.pos == target.marks.cue {
                    0.
                } else {
                    target.pos
                };
            ensure!(
                (reference.pos..reference.length as f64).contains(&at)
                    && (earliest..target.length as f64).contains(&m.value),
                "Choose upcoming cues on both decks"
            );
            ensure!(
                self.base_speed(lead) > 0. && self.base_speed(i) > 0.,
                "Raise both tempo faders above -100% to align"
            );
            let mut pos =
                m.value - (at - reference.pos) * self.base_speed(i) / self.base_speed(lead);
            // The first click stays fixed even when the second is the clock.
            // Correct the target before reconciling its other followers.
            if (reference.follows(lead) && reference.leader == i)
                || (target.follows(i) && target.leader == lead)
            {
                pos = target
                    .matched_position(pos, reference, false)
                    .context("No matching beat on this deck")?;
            }
            ensure!(pos >= 0., "Choose a later point on this deck");
            pos
        } else {
            m.value
        };
        if m.op.output_setting() {
            if m.op == Op::Equalizer {
                ensure!(
                    (0. ..8.).contains(&x) && x.fract() == 0.,
                    "Choose an equalizer point"
                );
                self.output
                    .eq
                    .set_point(x as usize, m.point.context("Missing equalizer point")?)?;
                self.output.legacy = false;
                return Ok(());
            }
            return self.output.set(m.op, x);
        }
        let snap = m.op == LoopOut && self.holds_phase(i);
        let d = &mut self.decks[i];
        match m.op {
            Sample => return self.sampler.hit(x, m.cut),
            SampleLevel => {
                self.sampler.set_level(x);
                return Ok(());
            }
            BeatSelect | BeatTime | BeatDepth | BeatOn | BeatTarget | FxParts => {
                ensure!(
                    !(m.op == FxParts
                        && who.shared()
                        && self.decks.iter().any(|q| q.playing
                            && (q.color != 0. || q.pad_fx != 0)
                            && who.owns_elsewhere(q))),
                    "Your friend is using a channel effect. Ask before changing FX parts"
                );
                let mut fx = self.beat_fx;
                fx.apply(m.op, x)?;
                if who.shared() {
                    ensure!(
                        fx.target != MIC,
                        "Mic effects are local to offline practice"
                    );
                    for target in [
                        if self.beat_fx.on {
                            self.beat_fx.target
                        } else {
                            DECKS
                        },
                        fx.target,
                    ] {
                        ensure!(
                            target >= DECKS || !who.owns_elsewhere(&self.decks[target]),
                            "Your friend owns that Beat FX channel"
                        );
                    }
                }
                self.beat_fx = fx;
                return Ok(());
            }
            SelectFx => {
                let fx = ColorFx::select(x).context("Choose a channel effect")?;
                if fx != self.fx && who.shared() {
                    ensure!(
                        !self
                            .decks
                            .iter()
                            .any(|q| q.playing && q.color != 0. && who.owns_elsewhere(q)),
                        "Your friend has a live Color knob turned. Ask them to center it before switching effects"
                    );
                }
                self.fx = fx;
                return Ok(());
            }
            Cross => {
                self.cross = x.clamp(-1., 1.) as f32;
                return Ok(());
            }
            Master => {
                self.master = x.clamp(0., 1.5) as f32;
                return Ok(());
            }
            Unload => {
                // In a room the clock decides: only the DJ who holds the deck.
                ensure!(
                    d.owner == Some(who),
                    "Only the DJ who holds this deck can eject it"
                );
                ensure!(
                    d.id != Id::default() && d.id == m.id && d.rev == m.rev,
                    "Track changed. Check this deck again"
                );
                ensure!(
                    !d.holding && !d.jog.moving(),
                    "Release Cue and the waveform first"
                );
                ensure!(
                    !d.playing || (x == 1. && who == Actor::Solo),
                    "Pause this deck before ejecting"
                );
                let rev = d.rev.checked_add(1).context("Deck revision exhausted")?;
                self.replacing(i);
                let d = &mut self.decks[i];
                *d = Deck {
                    rev,
                    assign: d.assign,
                    tempo_lock: d.tempo_lock,
                    fader: d.fader,
                    trim: d.trim,
                    low: d.low,
                    mid: d.mid,
                    high: d.high,
                    color: d.color,
                    part_eq: d.part_eq,
                    ..Default::default()
                };
                return Ok(());
            }
            Select => {
                if let Some(before) = m.replace_before {
                    ensure!(
                        who == Actor::Solo
                            && before == d.rev
                            && d.ready()
                            && d.playing
                            && !d.holding
                            && !d.offered
                            && !m.empty_only
                            && m.smart_before.is_none(),
                        "Deck changed. Choose the track again."
                    );
                }
                ensure!(
                    !d.jog.moving()
                        && (!d.playing
                            || m.replace_before.is_some()
                            || (m.smart_before.is_some() && d.fader == 0.)),
                    "Pause the live deck before loading"
                );
                ensure!(
                    d.owner.is_none() || d.owner == Some(who),
                    "Take the deck first"
                );
                ensure!(
                    m.smart_before.is_none_or(|before| before == d.rev
                        && d.ready()
                        && !d.holding
                        && !d.offered),
                    "The deck changed. Choose the track again"
                );
                ensure!(
                    m.rev > d.rev && m.id != Id::default(),
                    "Superseded selection"
                );
                ensure!(
                    !m.empty_only || d.id == Id::default(),
                    "This deck is already occupied"
                );
                let marks = m.marks.context("Missing beatgrid")?;
                marks.validate(MAX_FRAMES)?;
                self.replacing(i);
                let d = &mut self.decks[i];
                *d = Deck {
                    id: m.id,
                    rev: m.rev,
                    marks,
                    owner: Some(who),
                    assign: d.assign,
                    tempo_lock: d.tempo_lock,
                    lock: m.load.lock,
                    has_grid: m.has_grid,
                    sync: m.load.sync,
                    leader: if m.load.sync { i } else { i ^ 1 },
                    fader: if m.mute_on_load { 0. } else { d.fader },
                    start_at_zero: who == Actor::Solo && m.start_at_zero,
                    trim: d.trim,
                    low: d.low,
                    mid: d.mid,
                    high: d.high,
                    color: d.color,
                    part_eq: d.part_eq,
                    ..Default::default()
                };
                return Ok(());
            }
            Retry | Resume => bail!("Reserved transition"),
            _ => ensure!(
                m.id == d.id && m.rev == d.rev,
                "Edit changed. Check the selected track and press again"
            ),
        }
        if matches!(m.op, Offer | Claim | Release | Decline) {
            ensure!(
                d.pass_id == m.pass_id,
                "Deck control changed. Check who has it now."
            );
        }
        match m.op {
            Ready => {
                ensure!(
                    who == Actor::System && !d.ready() && d.id != Id::default(),
                    "Obsolete ready message"
                );
                ensure!(
                    (1.0..=MAX_FRAMES as f64).contains(&x),
                    "Invalid playable range"
                );
                let grid = m.marks.unwrap_or(d.marks);
                grid.validate(x as usize)?;
                d.marks = grid;
                if m.marks.is_some() && d.has_grid.is_some() {
                    d.has_grid = Some(true);
                }
                d.length = x as usize;
                d.pos = if std::mem::take(&mut d.start_at_zero) {
                    0.
                } else {
                    d.marks.cue
                };
                self.loaded(i);
                return Ok(());
            }
            DetailedParts if who == Actor::System => {
                // A quality gate belongs to the clock, never to a deck owner.
                ensure!(
                    d.ready() && m.detail.is_none_or(|s| s.valid(d.length)),
                    "Invalid Studio region"
                );
                d.detail = m.detail;
                return Ok(());
            }
            Decline => {
                ensure!(
                    d.offered && d.recipient == Some(who),
                    "That handoff is no longer available"
                );
                d.offered = false;
                d.recipient = None;
                d.pass_id = d.pass_id.wrapping_add(1);
                return Ok(());
            }
            Claim => {
                ensure!(
                    d.owner.is_none() || d.owner == Some(who) || d.offered,
                    "The owner needs to offer this deck"
                );
                ensure!(
                    d.recipient.is_none_or(|a| a == who),
                    "This handoff is for another DJ"
                );
                d.owner = Some(who);
                d.offered = false;
                d.recipient = None;
                d.pass_id = d.pass_id.wrapping_add(1);
                return Ok(());
            }
            _ => {}
        }
        if matches!(m.op, Offer | Release) {
            ensure!(
                d.owner == Some(who),
                "Only the DJ in control can pass this deck"
            );
            ensure!(m.recipient != Some(who), "Choose another DJ");
        }
        if d.owner.is_none() {
            d.owner = Some(who);
        }
        ensure!(d.owner == Some(who), "Your friend owns this deck");
        match m.op {
            Offer => {
                d.offered = x != 0.;
                d.recipient = if d.offered { m.recipient } else { None };
                d.pass_id = d.pass_id.wrapping_add(1);
                return Ok(());
            }
            Release => {
                ensure!(
                    !d.playing && !d.jog.moving(),
                    "Offer a live deck for handoff"
                );
                d.owner = None;
                d.offered = false;
                d.recipient = None;
                d.pass_id = d.pass_id.wrapping_add(1);
                return Ok(());
            }
            Assign => {
                ensure!(matches!(x, -1. | 0. | 1.), "Invalid crossfader assignment");
                d.assign = x as i8;
            }
            PartEq => d.part_eq = x != 0.,
            Color => d.color = x.clamp(-1., 1.) as f32,
            Trim => d.trim = x.clamp(0., 2.) as f32,
            Low => d.low = x.clamp(0., 2.) as f32,
            Mid => d.mid = x.clamp(0., 2.) as f32,
            High => d.high = x.clamp(0., 2.) as f32,
            Fader => d.fader = x.clamp(0., 1.) as f32,
            _ => {
                ensure!(
                    d.ready(),
                    "Audio isn't ready for this edit. Wait for Ready and press again"
                );
                match m.op {
                    DetailedParts => {
                        ensure!(
                            who == Actor::Solo && m.detail.is_none_or(|s| s.valid(d.length)),
                            "Detailed stems require an offline deck"
                        );
                        d.detail = m.detail;
                    }
                    Parts => {
                        ensure!(
                            x == f64::from(x as u8) && parts::valid(x as u8),
                            "Invalid active parts"
                        );
                        d.parts = x as u8;
                    }
                    Play => {
                        ensure!(!d.playing || d.holding, "Already playing");
                        if d.pos >= d.length as f64 {
                            d.seek(0.)?;
                        }
                        d.reset_motion();
                        if !d.holding {
                            d.starts += 1;
                        }
                        d.playing = true;
                        d.holding = false;
                        d.key_preview = false;
                    }
                    Pause => {
                        d.reset_motion();
                        d.playing = false;
                        d.holding = false
                    }
                    CueOn => {
                        ensure!(!d.playing, "Pause before previewing a cue");
                        d.seek(d.marks.cue)?;
                        d.playing = true;
                        d.holding = true;
                        d.starts += 1
                    }
                    CueOff | ReturnCue => {
                        if d.holding || m.op == ReturnCue {
                            d.playing = false;
                            d.holding = false;
                            d.seek(d.marks.cue)?;
                        }
                    }
                    Transpose | Keyboard | PadFx => d.note(m.op, x)?,
                    EndScrub => {
                        if d.jog.pointer {
                            d.wheel(LetGo, 0.)?;
                        }
                    }
                    ScrubTo => {
                        ensure!(
                            d.jog.pointer || !d.jog.moving(),
                            "Release the jog wheel first"
                        );
                        ensure!((0.0..d.length as f64).contains(&x), "Outside the track");
                        let speed = if d.jog.pointer && x < d.pos { -1. } else { 1. };
                        d.wheel(Scrub, speed)?;
                        d.pos = x;
                    }
                    Wheel | Scrub | Touch | Reverse | Slip | LetGo => d.wheel(m.op, x)?,
                    LoopIn | LoopOut | ResizeLoop => d.loop_edge(m.op, x, snap)?,
                    Seek => d.seek(x)?,
                    AlignPoint => {
                        d.seek(x)?;
                        if reference_playing && !d.playing {
                            d.starts += 1;
                        }
                        d.playing = reference_playing;
                        d.key_preview = false;
                    }
                    Nudge => d.seek(
                        (d.pos + x.clamp(-0.25, 0.25) * beat(d.marks.bpm))
                            .clamp(0., (d.length - 1) as f64),
                    )?,
                    Jump => d.seek((d.pos + x * 4. * beat(d.marks.bpm)).max(0.))?,
                    BeatJump => {
                        ensure!(
                            x.abs() <= 512. && x != 0. && x.fract() == 0.,
                            "Choose a whole number of beats"
                        );
                        d.seek((d.pos + x * beat(d.marks.bpm)).max(0.))?
                    }
                    CueLoop => {
                        let end = m.loop_end.context("Missing loop end")? as f64;
                        ensure!(
                            x + 1. <= end && end <= d.length as f64,
                            "Cue loop is outside this edit"
                        );
                        d.seek(x)?;
                        d.loop_in = x;
                        d.loop_out = end;
                    }
                    Loop => {
                        if x <= 0. {
                            d.exit_loop();
                        } else {
                            let b = beat(d.marks.bpm);
                            let len = x.clamp(1. / 64., 32.) * 4. * b;
                            let align = b.min(len);
                            let start = (d.marks.grid
                                + ((d.pos - d.marks.grid) / align).floor() * align)
                                .max(0.);
                            d.set_loop(start, start + len)?;
                        }
                    }
                    Grid => {
                        let marks = m.marks.context("No grid")?;
                        marks.validate(d.length)?;
                        d.marks = marks;
                        d.has_grid = m.has_grid.or(Some(true));
                    }
                    Sync => return self.set_sync(m),
                    TempoMaster => return self.choose_master(i, x != 0.),
                    Lock => {
                        d.lock = x != 0.;
                        if !d.lock {
                            d.key_shift = 0;
                        }
                    }
                    Pitch => d.pitch_input(x),
                    TempoLock => {
                        d.tempo_lock = x != 0.;
                        if d.tempo_lock {
                            d.pitch = 0.;
                            d.held_bpm = None;
                        }
                    }
                    ResetPitch => {
                        d.held_bpm = None;
                        d.pitch = 0.;
                    }
                    Range => {
                        d.range = x.clamp(1., 100.);
                        d.pitch = d.pitch.clamp(-d.range, d.range)
                    }
                    _ => bail!("Unexpected action"),
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Phones {
    #[serde(default, skip_serializing_if = "Tone::is_default")]
    pub eq: Tone,
    pub cue: [bool; DECKS],
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub sampler: bool,
    pub master: bool,
    pub blend: f32,
    pub level: f32,
}
impl Default for Phones {
    fn default() -> Self {
        Self {
            eq: Tone::default(),
            cue: [false; DECKS],
            sampler: false,
            master: false,
            blend: 0.,
            level: 0.7,
        }
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RiderState {
    NoSignal,
    Measuring,
    AtLevel,
    PeakGuard,
    Lifting,
    Cutting,
}
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
pub struct Levels {
    /// Post-EQ channel signal for the deck meters. The named channels below
    /// remain post-fader contributions for audibility, exports and analysis.
    /// Recordings made before input meters were added have no such reading.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pre_fader: Option<[f32; DECKS]>,
    /// Short-term stereo RMS before faders. Last value wins when combining
    /// blocks. Only the separate peak reading holds the largest sample.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pre_rms: Option<[f32; DECKS]>,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub limiting: f32,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub compression: f32,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub boost: f32,
    /// Signed reduction in dB before the master chain. Negative means lift.
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub rider: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rider_state: Option<RiderState>,
    /// Three bands each report upward boost, compression and peak reduction in dB.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bands: Option<[[f32; 3]; 3]>,
    /// Per-band signal peaks at input, after lift, compressor and limiter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub band_peaks: Option<[[f32; 4]; 3]>,
    pub a: f32,
    pub b: f32,
    pub c: f32,
    pub d: f32,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub e: f32,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub f: f32,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub g: f32,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub h: f32,
    pub master: f32,
    pub phones: f32,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub sampler: f32,
}
impl Levels {
    /// Hands over the peaks gathered since the last call and starts again.
    /// The rider's gain stays, so a second reader between two blocks of
    /// audio still sees it.
    pub fn take(&mut self) -> Self {
        std::mem::replace(
            self,
            Self {
                rider: self.rider,
                rider_state: self.rider_state,
                ..Self::default()
            },
        )
    }
    pub fn channels(self) -> [f32; DECKS] {
        [
            self.a, self.b, self.c, self.d, self.e, self.f, self.g, self.h,
        ]
    }
    pub fn merge(&mut self, x: Self) {
        if x.pre_rms.is_some() {
            self.pre_rms = x.pre_rms;
        }
        if let Some(peaks) = x.pre_fader {
            for (level, value) in self
                .pre_fader
                .get_or_insert([0.; DECKS])
                .iter_mut()
                .zip(peaks)
            {
                *level = level.max(value);
            }
        }
        self.a = self.a.max(x.a);
        self.b = self.b.max(x.b);
        self.c = self.c.max(x.c);
        self.d = self.d.max(x.d);
        self.e = self.e.max(x.e);
        self.f = self.f.max(x.f);
        self.g = self.g.max(x.g);
        self.h = self.h.max(x.h);
        self.master = self.master.max(x.master);
        self.limiting = self.limiting.max(x.limiting);
        self.compression = self.compression.max(x.compression);
        self.boost = self.boost.max(x.boost);
        // The rider's gain is a setting of the moment, not a peak: latest wins.
        self.rider = x.rider;
        self.rider_state = x.rider_state;
        if let Some(next) = x.band_peaks {
            let peaks = self.band_peaks.get_or_insert([[0.; 4]; 3]);
            for (n, v) in peaks.iter_mut().flatten().zip(next.into_iter().flatten()) {
                *n = n.max(v);
            }
        }
        if let Some(next) = x.bands {
            let bands = self.bands.get_or_insert([[0.; 3]; 3]);
            for (n, v) in bands.iter_mut().flatten().zip(next.into_iter().flatten()) {
                *n = n.max(v);
            }
        }
        self.phones = self.phones.max(x.phones);
        self.sampler = self.sampler.max(x.sampler);
    }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct Output {
    pub a: Stereo,
    pub b: Stereo,
    pub c: Stereo,
    pub d: Stereo,
    pub e: Stereo,
    pub f: Stereo,
    pub g: Stereo,
    pub h: Stereo,
    pub master: Stereo,
    pub phones: Stereo,
    pub sampler: Stereo,
    /// Independent, pre-master-knob feed. Never contains private cue.
    pub booth: Stereo,
}
impl Output {
    /// Mix in `old` at this weight, on every bus.
    pub(crate) fn blend(&mut self, old: &Self, weight: f32) {
        macro_rules! blend {
            ($($bus:ident)*) => {$(
                for (x, y) in self.$bus.iter_mut().zip(old.$bus) {
                    *x += (y - *x) * weight;
                }
            )*};
        }
        blend!(a b c d e f g h master phones sampler booth);
    }
    pub fn peaks(&self) -> Levels {
        let p = |s: Stereo| s[0].abs().max(s[1].abs());
        Levels {
            a: p(self.a),
            b: p(self.b),
            c: p(self.c),
            d: p(self.d),
            e: p(self.e),
            f: p(self.f),
            g: p(self.g),
            h: p(self.h),
            master: p(self.master),
            phones: p(self.phones),
            sampler: p(self.sampler),
            ..Default::default()
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Event {
    pub at: u64,
    pub seq: u64,
    pub who: Actor,
    pub change: Change,
    pub board: Board,
}
#[derive(Clone)]
pub struct Prepared {
    pub event: Event,
    pub clips: [Option<Arc<Clip>>; DECKS],
}
impl Prepared {
    pub fn validate(&self) -> Result<()> {
        ensure!(self.event.board.sampler.valid(), "Invalid sampler state");
        let b = &self.event.board;
        ensure!(b.output.valid(), "Invalid master controls");
        ensure!(
            b.tempo_master
                .is_none_or(|i| i < DECKS && b.decks[i].ready() && !b.decks[i].follows(i)),
            "Invalid tempo master"
        );
        for (i, d) in b.decks.iter().enumerate() {
            ensure!(
                // A promoted follower keeps the master's effective tempo.
                // At Wide a validated 30..360 BPM edit can run at 0..720.
                d.held_bpm.is_none_or(|bpm| (0.0..=720.).contains(&bpm))
                    && (1.0..=100.).contains(&d.range)
                    && (-100.0..=100.).contains(&d.pitch),
                "Invalid tempo"
            );
            if d.follows(i) {
                ensure!(
                    d.leader < DECKS
                        && b.decks[d.leader].ready()
                        && !b.decks[d.leader].follows(d.leader),
                    "Invalid sync source"
                );
            }
        }
        ensure!(self.event.board.beat_fx.valid(), "Invalid Beat FX settings");
        for (d, c) in self.event.board.decks.iter().zip(self.clips.iter()) {
            ensure!(
                parts::valid(d.parts)
                    && d.key_pad <= 16
                    && d.pad_fx <= 32
                    && (-12..=12).contains(&d.key_shift),
                "Invalid pad state"
            );
            ensure!(
                d.detail
                    .is_none_or(|s| c.as_ref().is_some_and(|clip| clip.id == d.id
                        && s.available_for(clip, d.parts, self.event.board.beat_fx.parts))),
                "This stem region is not ready for the selected recording"
            );
            ensure!(d.jog.validate(d.length), "Invalid wheel state");
            ensure!(
                d.leader < DECKS && (-1..=1).contains(&d.assign) && (-1.0..=1.0).contains(&d.color),
                "Invalid routing"
            );
            if d.ready() {
                ensure!(
                    c.as_ref()
                        .is_some_and(|a| a.id == d.id && a.frames() == d.length),
                    "Missing exact edit or playable range mismatch"
                );
                d.marks.validate(d.length)?;
                ensure!(d.pos >= 0. && d.pos <= d.length as f64, "Invalid playhead");
            } else {
                ensure!(!d.playing, "Unprepared playback")
            }
        }
        Ok(())
    }
}

// At unity EQ the crossover residuals recombine exactly. Use the same filters on both channels.
pub const BASS_ALPHA: f32 = 0.020727342;
const TREBLE_ALPHA: f32 = 0.2502384;

#[derive(Default)]
struct Equalizer {
    low: Stereo,
    body: Stereo,
}
impl Equalizer {
    #[inline]
    fn filter(&mut self, d: &Deck, mut s: Stereo) -> Stereo {
        for (i, x) in s.iter_mut().enumerate() {
            self.low[i] += BASS_ALPHA * (*x - self.low[i]);
            self.body[i] += TREBLE_ALPHA * (*x - self.body[i]);
            *x = d.trim
                * (*x * d.mid
                    + self.low[i] * (d.low - d.mid)
                    + (*x - self.body[i]) * (d.high - d.mid));
        }
        s
    }
}

#[derive(Copy, Clone, Default)]
struct Routed {
    wet: Stereo,
    bypass: Stereo,
}
impl Routed {
    #[inline]
    fn combined(self) -> Stereo {
        [self.wet[0] + self.bypass[0], self.wet[1] + self.bypass[1]]
    }
    #[inline]
    fn effects(&mut self, strip: &mut color::Strip, fx: ColorFx, d: &Deck, i: usize, active: bool) {
        if active {
            self.wet = strip.process(fx, d, self.wet, i);
        }
        if d.pad_fx != 0 {
            self.wet = d.pad_sound(self.wet);
        }
    }
}

#[derive(Default)]
struct Voice {
    wet: Equalizer,
    bypass: Equalizer,
    route: Option<(u8, u8, bool)>,
    expected: f64,
    loop_tail: Option<(Stereo, parts::Estimate)>,
    spectral: Option<stretch::Head>,
    grain: f64,
    next: f64,
    offset: usize,
    id: Id,
    rev: u64,
    active: bool,
    locked: bool,
    shift: i8,
    ratio: f64,
}
impl Voice {
    // Part transfers must stay inside the same time-stretch grain. Starting a
    // second grain at the nominal playhead can put a transient on two beats.
    // The EQs, channel effects and output routing remain independent.
    fn transfer(&self, destination: &Deck) -> Self {
        if self.active
            && self.locked
            && self.id == destination.id
            && self.shift == destination.semitones()
            && (self.expected - destination.pos).abs() < 0.001
        {
            Self {
                expected: self.expected,
                spectral: self.spectral,
                grain: self.grain,
                next: self.next,
                offset: self.offset,
                id: destination.id,
                rev: destination.rev,
                active: true,
                locked: true,
                shift: self.shift,
                ratio: self.ratio,
                ..Default::default()
            }
        } else {
            Self::default()
        }
    }
    fn hop(shift: i8) -> usize {
        if shift == 0 { 960 } else { 1920 }
    }
    /// Legacy recording v2 only. Keep the exact historic time map for replay.
    fn stretch(&mut self, data: &Clip, p: f64) -> (f64, f64, f32) {
        let hop = Self::hop(self.shift);
        if self.offset >= hop {
            self.grain = self.next;
            let mut best = f32::INFINITY;
            let mut next = p;
            let old = self.grain + hop as f64 * self.ratio;
            // Wider phase search for transposed material with independent
            // bass and treble partials. Keep the original tempo-only path.
            let reach = if self.shift == 0 { 160i32 } else { 560i32 };
            for shift in (-reach..=reach).step_by(4) {
                let at = p + shift as f64;
                if at < 0. || at + hop as f64 * self.ratio >= data.frames() as f64 {
                    continue;
                }
                let mut score = shift.unsigned_abs() as f32 * 0.000005;
                for t in (0..hop).step_by(if self.shift == 0 { 24 } else { 48 }) {
                    let a = data.sample(old + t as f64 * self.ratio);
                    let b = data.sample(at + t as f64 * self.ratio);
                    score += (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2);
                }
                if score < best {
                    best = score;
                    next = at;
                }
            }
            self.next = next;
            self.offset = 0;
        }
        let a = self.grain + (hop + self.offset) as f64 * self.ratio;
        let b = self.next + self.offset as f64 * self.ratio;
        let t = self.offset as f32 / hop as f32;
        let w = t * t * (3. - 2. * t);
        self.offset += 1;
        (a, b, w)
    }
    #[inline]
    fn process(
        &mut self,
        d: &Deck,
        c: &Option<Arc<Clip>>,
        speed: f64,
        reader: &mut stretch::Bank,
        fx_parts: u8,
        synced_loop: bool,
    ) -> Routed {
        if !d.sounding() || speed == 0. {
            self.active = false;
            return Routed::default();
        }
        let Some(c) = c else { return Routed::default() };
        let shift = d.semitones();
        let locked = !d.jog.moving()
            && (shift != 0 || (d.lock || d.key_pad != 0) && (speed - 1.).abs() > 1e-8);
        let continuous = self.active
            && (d.pos - self.expected).abs() <= 0.001
            && self.id == d.id
            && self.rev == d.rev;
        let route = Some((d.parts, fx_parts, d.part_eq));
        if !continuous || self.locked != locked || self.shift != shift {
            let smooth = continuous && self.route == route && !reader.legacy && !d.jog.moving();
            // A fractional loop can leave the follower half a beat away.
            // Blend from its last rendered sample over the existing 5 ms
            // release, without changing the shared transport clock.
            let exiting = self.active
                && !continuous
                && !synced_loop
                && self.id == d.id
                && self.rev == d.rev
                && self.route == route
                && !reader.legacy
                && !d.jog.moving()
                && d.sync
                && self.loop_tail.is_some();
            if let Some(tail) = self.loop_tail.filter(|_| exiting) {
                reader.fade.blend_from(tail);
            } else {
                reader.transition(c, d.pos, smooth && self.spectral.is_some());
            }
            let smooth = smooth || exiting;
            let ratio = 2f64.powf(shift as f64 / 12.);
            *self = Self {
                wet: if smooth {
                    std::mem::take(&mut self.wet)
                } else {
                    Default::default()
                },
                bypass: if smooth {
                    std::mem::take(&mut self.bypass)
                } else {
                    Default::default()
                },
                route,
                active: true,
                id: d.id,
                rev: d.rev,
                grain: d.pos - Self::hop(shift) as f64 * ratio,
                shift,
                ratio,
                next: d.pos,
                locked,
                ..Default::default()
            };
        }
        let separate = d.parts != 0
            && (d.parts != parts::ALL || d.part_eq || !matches!(fx_parts, 0 | parts::ALL));
        reader.parts.quality(
            d.detail,
            separate && continuous && !locked && !d.jog.moving(),
        );
        let (mut dry, mut est) = if locked && !reader.legacy && speed > 0. {
            reader.read(self, c, d.pos, speed, separate)
        } else {
            let (a, b, w) = if locked {
                self.stretch(c, d.pos)
            } else {
                (d.pos, d.pos, 0.)
            };
            let mut dry = if reader.modern && !locked && !d.jog.moving() {
                reader.resample.read(c, a, speed)
            } else {
                c.sample(a)
            };
            let mut est = if separate {
                reader.parts.sample(c, a)
            } else {
                parts::Estimate::default()
            };
            if w > 0. {
                let next = c.sample(b);
                for k in 0..2 {
                    dry[k] += (next[k] - dry[k]) * w
                }
                if separate {
                    est = est.blend(reader.parts.sample(c, b), w)
                }
            }
            (dry, est)
        };
        self.expected = d.pos + speed;
        if route == self.route {
            reader.fade.apply(&mut dry, &mut est);
        } else {
            reader.fade_out(false);
            self.wet = Equalizer::default();
            self.bypass = Equalizer::default();
            self.route = route;
        }
        self.loop_tail = synced_loop.then_some((dry, est));
        if d.parts == 0 {
            return Routed::default();
        }
        if d.parts == parts::ALL && !d.part_eq && matches!(fx_parts, 0 | parts::ALL) {
            return if fx_parts == 0 {
                Routed {
                    bypass: self.bypass.filter(d, dry),
                    ..Default::default()
                }
            } else {
                Routed {
                    wet: self.wet.filter(d, dry),
                    ..Default::default()
                }
            };
        }
        let on = parts::pack(parts::expand(d.parts) & parts::expand(fx_parts));
        let off = parts::pack(parts::expand(d.parts) & !parts::expand(fx_parts));
        if d.part_eq {
            let mut out = Routed::default();
            for (bit, gain) in [
                (parts::DRUMS, d.low),
                (parts::INST, d.mid),
                (parts::VOCAL, d.high),
            ] {
                for (mask, dst) in [(on, &mut out.wet), (off, &mut out.bypass)] {
                    let selected = parts::pack(parts::expand(mask) & parts::expand(bit));
                    if selected == 0 {
                        continue;
                    }
                    let s = est.select(dry, selected);
                    for k in 0..2 {
                        dst[k] += s[k] * gain * d.trim;
                    }
                }
            }
            out
        } else {
            Routed {
                wet: self.wet.filter(d, est.select(dry, on)),
                bypass: self.bypass.filter(d, est.select(dry, off)),
            }
        }
    }
}

#[derive(Default)]
pub struct Mixer {
    /// Room moves carry the canonical board on the shared frame axis.
    pub lockstep: bool,
    pub frame: u64,
    pub board: Board,
    pub phones: Phones,
    pub seq: u64,
    pub levels: Levels,
    pub clips: [Option<Arc<Clip>>; DECKS],
    voices: [Voice; DECKS],
    readers: [stretch::Bank; DECKS],
    line_eq: [Equalizer; DECKS],
    mic: external::LiveMic,
    processors: output::Processors,
    line_on: [bool; DECKS],
    routes: [Option<(u8, u8, bool)>; DECKS],
    kit: sampler::Kit,
    strips: [color::Strip; DECKS],
    beat_delays: [beat_fx::Delay; DECKS],
    pub pre_fader: [f32; DECKS],
    meter_power: [f32; DECKS],
    tails: [continuation::Tail; DECKS],
    pending: VecDeque<Prepared>,
    pub late: u64,
}
impl Mixer {
    pub(crate) fn replay_version(&mut self, version: u32) {
        for reader in &mut self.readers {
            reader.legacy = version < 3;
            reader.modern = version >= 4;
            reader.synth.replay_version(version);
        }
    }
    /// Last accepted action, including actions waiting in the audio queue.
    pub fn accepted_sequence(&self) -> u64 {
        self.pending.back().map_or(self.seq, |p| p.event.seq)
    }
    pub fn forecast(&self) -> (u64, u64, Board, [Option<Arc<Clip>>; DECKS]) {
        if let Some(x) = self.pending.back() {
            (x.event.at, x.event.seq, x.event.board, x.clips.clone())
        } else {
            (self.frame, self.seq, self.board, self.clips.clone())
        }
    }
    pub fn pending(&self) -> impl Iterator<Item = Event> + '_ {
        self.pending.iter().map(|x| x.event)
    }
    pub fn queue(&mut self, p: Prepared) -> Result<()> {
        p.validate()?;
        ensure!(
            self.kit.prepared(&p.event.board.sampler),
            "The sample is still loading. Press the pad again when ready"
        );
        let e = p.event;
        ensure!(self.pending.len() < 1024, "Control queue full");
        let (_, seq, _, _) = self.forecast();
        ensure!(
            e.seq > seq && self.pending.back().is_none_or(|v| v.event.at <= e.at),
            "Obsolete event"
        );
        self.pending.push_back(p);
        Ok(())
    }
    /// Begin at `frame` of a room whose first move was at frame 0. Auto gain
    /// measures in steps counted from that move, not from this mix's start.
    pub fn start_at(&mut self, frame: u64) {
        self.frame = frame;
        self.processors.measure_from(frame);
    }
    /// Forget the moves still waiting. A room sends them again on a rejoin.
    pub fn clear_queue(&mut self) {
        self.pending.clear();
    }
    /// Go on as `next`, which mixed the same moves up to the same frame.
    /// Queued moves, the headphones, meters and the local microphone stay.
    /// Returns the mixer this was.
    pub(crate) fn become_exact(&mut self, mut next: Self) -> Result<Self> {
        ensure!(
            (next.frame, next.seq) == (self.frame, self.seq),
            "The two mixes are at different moves"
        );
        next.pending = std::mem::take(&mut self.pending);
        next.kit.take_samples(&mut self.kit);
        next.phones = self.phones;
        next.levels = self.levels;
        next.late = self.late;
        std::mem::swap(&mut next.mic, &mut self.mic);
        Ok(std::mem::replace(self, next))
    }
    pub fn install(&mut self, p: Prepared) {
        let e = p.event;
        for (i, next) in e.board.decks.iter().enumerate() {
            if next.id != self.board.decks[i].id || next.rev != self.board.decks[i].rev {
                self.meter_power[i] = 0.;
            }
        }
        self.board = e.board;
        if e.at < self.frame {
            self.late += 1;
            self.board.advance(self.frame - e.at)
        }
        if e.change.op == Op::Split && e.change.side < DECKS {
            let i = e.change.side;
            let j = e.change.partner_side();
            self.voices[j] = self.voices[i].transfer(&self.board.decks[j]);
            if self.voices[j].spectral.is_some()
                && let Ok([from, to]) = self.readers.get_disjoint_mut([i, j])
            {
                to.synth.copy_from(&from.synth);
            }
        }
        self.seq = e.seq;
        self.kit.sync(&self.board.sampler);
        self.clips = p.clips;
    }
    pub fn reset(&mut self) {
        self.frame = 0;
        self.board = Board::default();
        self.kit.sync(&self.board.sampler);
        self.phones = Phones::default();
        self.seq = 0;
        self.levels = Levels::default();
        self.clips = Default::default();
        self.voices = Default::default();
        self.routes = Default::default();
        self.line_on = Default::default();
        self.mic.clear();
        self.processors = Default::default();
        self.pending.clear();
        self.late = 0;
        for tail in &mut self.tails {
            tail.clear()
        }
        self.pre_fader = [0.; DECKS];
        self.meter_power = [0.; DECKS];
        for delay in &mut self.beat_delays {
            delay.clear()
        }
        for strip in &mut self.strips {
            strip.clear()
        }
    }
    pub fn due(&mut self) -> Option<Event> {
        if self.pending.front()?.event.at > self.frame {
            return None;
        }
        let mut p = self.pending.pop_front()?;
        let e = p.event;
        // Apply ordered moves to the running local transport, even after a
        // network stall. Advancing a stale board snapshot would seek the other
        // deck and skip the attack of a late Play. Only recovery uses a snapshot.
        if !self.lockstep && e.change.op != Op::Resume && e.seq == self.seq + 1 {
            let mut local = self.board;
            if local.apply(e.who, e.change).is_ok() {
                if e.at < self.frame {
                    self.late += 1;
                    p.event.at = self.frame;
                }
                p.event.board = local;
            }
        }
        self.install(p);
        Some(e)
    }
    // A block never straddles a control change, a loop wrap or a deck's end.
    pub fn slice_len(&self, limit: usize) -> usize {
        let mut n = limit.min(BLOCK);
        if let Some(p) = self.pending.front() {
            n = n.min(p.event.at.saturating_sub(self.frame) as usize)
        }
        for (i, d) in self.board.decks.iter().enumerate() {
            if d.jog.frames != 0 {
                n = n.min(d.jog.frames as usize);
            }
            if d.playing && self.board.speed(i) > 0. {
                let until = if d.looping() {
                    d.loop_out
                } else {
                    d.length as f64
                };
                n = n.min(((until - d.pos) / self.board.speed(i)).ceil().max(1.) as usize);
            }
        }
        n
    }
    fn route(&mut self, i: usize, d: &Deck, fx_parts: u8) {
        let route = Some((d.parts, fx_parts, d.part_eq));
        if self.routes[i] != route {
            self.strips[i].clear();
            self.beat_delays[i].clear();
            self.routes[i] = route;
        }
    }
    pub fn render(&mut self, out: &mut [Output]) -> Levels {
        self.render_local(out, LineFeed::default())
    }
    pub(crate) fn mic_wanted(&self, input: &LineFeed<'_>) -> bool {
        self.mic.wanted(input)
    }
    pub fn render_local(&mut self, out: &mut [Output], mut input: LineFeed<'_>) -> Levels {
        if out.len() > BLOCK {
            let mut peak = Levels::default();
            for frames in out.chunks_mut(BLOCK) {
                peak.merge(self.render_local(frames, input));
                input = input.offset(frames.len());
            }
            return peak;
        }
        if let Some(split) = self
            .board
            .decks
            .iter()
            .enumerate()
            .filter_map(|(i, d)| {
                if d.jog.frames > 0 {
                    Some(d.jog.frames as usize)
                } else if d.playing
                    && !d.jog.moving()
                    && !d.looping()
                    && self.board.base_speed(i) > 0.
                {
                    Some(
                        ((d.length as f64 - d.pos) / self.board.base_speed(i))
                            .ceil()
                            .max(1.) as usize,
                    )
                } else {
                    None
                }
            })
            .filter(|&n| n < out.len())
            .min()
        {
            let (first, rest) = out.split_at_mut(split);
            let mut peak = self.render_local(first, input);
            peak.merge(self.render_local(rest, input.offset(split)));
            return peak;
        }
        if out.is_empty() {
            return Levels::default();
        }
        let fx_parts = self.board.beat_fx.parts;
        let mut analog = self.board.decks;
        for (i, d) in analog.iter_mut().enumerate() {
            let on = input.replacing(i);
            if self.line_on[i] != on {
                self.line_on[i] = on;
                self.routes[i] = None;
                self.line_eq[i] = Equalizer::default();
                self.voices[i].active = false;
                self.tails[i].clear();
            }
            if on {
                d.playing = true;
                d.jog = Jog::default();
                d.pos = self.frame as f64;
                d.parts = parts::ALL;
                d.part_eq = false;
                d.pad_fx = 0;
            }
            self.route(i, d, if on { parts::ALL } else { fx_parts });
        }
        self.mic.prepare(&input, self.board.beat_fx);
        let b = &mut self.board;
        let moving = b.jog_mask();
        let live = b.live_mask();
        let base = std::array::from_fn::<_, DECKS, _>(|i| b.base_speed(i));
        let rates = std::array::from_fn::<_, DECKS, _>(|i| b.decks[i].velocity(base[i]));
        let source = if b.beat_fx.target < DECKS {
            b.beat_fx.target
        } else {
            b.clock_deck().unwrap_or(0)
        };
        let fx_bpm = b.effect_bpm(source);
        let gains = std::array::from_fn::<_, DECKS, _>(|i| b.channel_gain(i));
        let fx = b.fx;
        let enabled = std::array::from_fn::<_, DECKS, _>(|i| {
            let line = self.line_on[i];
            if !line {
                self.tails[i].supply(b, i, out.len(), &self.voices[i], &self.strips[i]);
            }
            let d = &analog[i];
            if b.beat_fx.applies(i) && d.sounding() && (line || parts::overlaps(d.parts, fx_parts))
            {
                self.beat_delays[i].prepare(d.id, d.rev, d.starts, b.beat_fx.elapsed);
            } else {
                self.beat_delays[i].clear()
            }
            let active = fx.active(d)
                && (line || self.clips[i].is_some() && parts::overlaps(d.parts, fx_parts));
            if active {
                self.strips[i].prepare(fx, d, b.effect_bpm(i));
            } else {
                self.strips[i].clear();
            }
            active
        });
        let h = self.phones;
        let mut bus = output::Block::new(b, &h);
        self.processors.prepare(b, &h);
        let mut peak = Levels::default();
        let mut inputs = [0_f32; DECKS];
        let mut energy = [0_f32; DECKS];
        // A block ends at the next control change. Stopped, stationary
        // digital decks need no per-sample processing until that boundary.
        let mut active = [0; DECKS];
        let mut count = 0;
        for (i, d) in b.decks.iter().enumerate() {
            if self.line_on[i] || d.playing || !d.jog.empty() {
                active[count] = i;
                count += 1;
            } else {
                self.voices[i].active = false;
            }
        }
        for (index, frame) in out.iter_mut().enumerate() {
            let external = input.frames.get(index);
            let mut sum = [0.; 2];
            let mut cue = [0.; 2];
            let mut channels = [[0.; 2]; DECKS];
            for &i in &active[..count] {
                let line = self.line_on[i];
                let d = if line { &analog[i] } else { &b.decks[i] };
                let mut feed = if line {
                    let s = external.map_or([0.; 2], |v| external::clean(v.channels[i]));
                    Routed {
                        wet: self.line_eq[i].filter(d, s),
                        ..Default::default()
                    }
                } else {
                    self.voices[i].process(
                        d,
                        &self.clips[i],
                        rates[i],
                        &mut self.readers[i],
                        fx_parts,
                        b.follower_loop(i).unwrap_or(false),
                    )
                };
                let routed = line || d.sounding() && parts::overlaps(d.parts, fx_parts);
                if routed {
                    feed.effects(&mut self.strips[i], fx, d, i, enabled[i]);
                }
                let mut sample = feed.combined();
                let processed = if b.beat_fx.applies(i) && routed {
                    let gain = if b.beat_fx.target == DECKS {
                        gains[i]
                    } else {
                        1.
                    };
                    let input = feed.wet.map(|x| x * gain);
                    let wet = self.beat_delays[i].process(input, b.beat_fx, fx_bpm);
                    std::array::from_fn(|k| wet[k] + feed.bypass[k] * gain)
                } else {
                    sample
                };
                if b.beat_fx.target == i {
                    sample = processed
                }
                let scratch_gain = if d.jog.pointer { 0.25 } else { 1. };
                if d.jog.pointer {
                    sample = sample.map(|x| x * scratch_gain);
                }
                inputs[i] = inputs[i].max(sample[0].abs().max(sample[1].abs()));
                energy[i] += sample[0] * sample[0] + sample[1] * sample[1];
                for k in 0..2 {
                    channels[i][k] = sample[k] * gains[i];
                    // The master effect processes each open contribution independently.
                    // Private monitoring and the exported channel levels remain pre-master.
                    sum[k] +=
                        if b.beat_fx.on && b.beat_fx.target == DECKS && gains[i] > 0. && routed {
                            processed[k] * scratch_gain
                        } else {
                            channels[i][k]
                        };
                    if h.cue[i] {
                        cue[k] += sample[k];
                    }
                }
                if line {
                    analog[i].pos += 1.;
                }
                b.decks[i].travel(rates[i], base[i], 1);
            }
            frame.sampler = [0.; 2];
            if b.sampler.mask != 0 {
                let (preview, post, contribution) = b.sampler.mix(&self.kit, b.beat_fx, fx_bpm);
                frame.sampler = post;
                for k in 0..2 {
                    if h.sampler {
                        cue[k] += preview[k]
                    }
                    sum[k] += contribution[k]
                }
            }
            if self.mic.on {
                self.mic.mix(
                    &mut sum,
                    &mut cue,
                    external.filter(|_| input.mic).map(|v| v.mic),
                    input.controls,
                    b.beat_fx,
                    fx_bpm,
                );
            }
            b.beat_fx.tick(1);
            [
                frame.a, frame.b, frame.c, frame.d, frame.e, frame.f, frame.g, frame.h,
            ] = channels;
            let gain = bus.headroom * self.processors.rider(sum, &b.output);
            let sum = sum.map(|x| x * gain);
            frame.master = self.processors.master(sum, &mut bus);
            frame.booth = sum.map(|x| (x * input.controls.booth).clamp(-1., 1.));
            let monitor = std::array::from_fn(|k| {
                let cue = if h.master {
                    frame.master[k] * h.blend + cue[k] * (1. - h.blend)
                } else {
                    cue[k]
                };
                h.level * cue
            });
            frame.phones = self.processors.phones(monitor, &bus);
            peak.merge(frame.peaks());
            self.frame += 1;
        }
        b.complete_motion(moving, live);
        // Hardware feedback and the display drain their peaks independently.
        for (light, value) in self.pre_fader.iter_mut().zip(inputs) {
            *light = light.max(value);
        }
        // Integrate squared samples on the audio clock. A short transient
        // should move the peak marker without filling the entire column.
        if !out.is_empty() {
            let frames = out.len() as f32;
            let weight = -(-frames / (0.080 * RATE as f32)).exp_m1();
            peak.pre_rms = Some(std::array::from_fn(|i| {
                let power = &mut self.meter_power[i];
                *power += (energy[i] / (2. * frames) - *power) * weight;
                if *power < 1e-12 || (inputs[i] == 0. && !b.decks[i].playing) {
                    *power = 0.;
                }
                power.sqrt()
            }));
        }
        peak.pre_fader = Some(inputs);
        peak.rider_state = self.processors.rider_state(&bus);
        bus.meter(&mut peak);
        self.levels.merge(peak);
        peak
    }
}
