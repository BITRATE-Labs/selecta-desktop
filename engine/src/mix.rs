use crate::*;

mod ahead;
pub(crate) mod continuation;
mod controls;
pub mod detail;
mod drop_preview;
pub use controls::TEMPO_RESET;
pub use drop_preview::{DropPlan, DropPoint, DropPreview, DropRequest};
mod external;
mod mic;
mod paired;
pub mod parts;
mod performance;
mod queue;
pub use external::{ExternalFrame, LineFeed, LocalControls};
pub use mic::{Coder, MicSend, OnAir, SPOKEN, Spoken};
pub use paired::Partner;
mod output;
mod render;
mod resample;
mod sampler;
mod solo_fader;
pub use solo_fader::SoloFader;
mod stretch;
mod tempo;
mod transport;
mod validate;
pub use output::{GainResponse, MasterBus, MonitorEq, Point as EqPoint, Shape as EqShape, Tone};
pub use performance::{KEYS, PADS};
pub use sampler::{SAMPLER, SampleCut, Sampler};
pub use tempo::LoadOptions;
pub use transport::{GLIDE, Hand, Jog, MAX_GLIDE, PointerMove, PointerTail};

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
    /// A room's audience mic: 0 = off, 1 = on, 2 = talkover.
    Mic,
    RiderResponse,
    RiderAttack,
    RiderRecovery,
    RiderHold,
}
/// Expected transport at an explicit overview click. An automatic load
/// must still pass the stricter guard for a fresh, untouched deck.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum OverviewSnap {
    Paused,
    Playing,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Alignment {
    pub leader: usize,
    pub id: Id,
    pub rev: u64,
    pub at: f64,
}
/// Where a deck goes on after a move that waited for its audio.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Place {
    pub pos: f64,
    pub loop_in: f64,
    pub loop_out: f64,
}
/// How a performance gesture originated. Independent of the DJ who sent it.
/// It never gives control. An assistant's move stays Unknown: what was
/// approved for a stopped deck must not move one that started since.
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
    /// A performance pad launches its saved seek or loop in the same move.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hot_cue: bool,
    /// The DJ's wheel setting. Earlier takes have no rim grace period.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jog_breaks_sync: Option<bool>,
    /// Frames until the wheel's next report is due. Earlier takes have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glide: Option<u16>,
    /// Fine waveform drags may bend a running deck, never start a scratch.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rim_only: bool,
    /// Final pointer target. Cancelled gestures and older takes release in place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scrub_end: Option<u64>,
    /// Sample-clock timing for mouse or pen gestures. Older takes supply speeds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pointer_move: Option<PointerMove>,
    /// A newly measured grid is valid only for the unstarted load.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub automatic_grid: bool,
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
    /// Ready brings `loudness::gain` of the track, for a load that matches it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub match_gain: Option<f32>,
    /// None preserves recordings made before selections carried grid provenance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_grid: Option<bool>,
    /// The BPM in `marks` is only the default. Nobody knows the tempo yet.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_tempo: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub empty_only: bool,
    /// Automatic replacement is bound to the exact deck the DJ saw.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smart_before: Option<u64>,
    /// Explicit confirmation on the local deck. Rooms expand it into existing controls.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replace_before: Option<u64>,
    /// Automatic replacement must still be off Master when applied.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub off_master_only: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mute_on_load: bool,
    /// The desk allows this load or start to raise a closed fader.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub solo_fader: bool,
    /// A double-click may start only its own fresh load, while nothing plays.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub play_if_idle: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub start_at_zero: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_rev: Option<u64>,
    /// This deck and its partner, as if the move had happened at the press.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<[Place; 2]>,
    /// Chosen point on the clock deck, in its own source frames.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<Alignment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overview_snap: Option<OverviewSnap>,
    /// A start meets the beat as `Board::start` says. Any other button waits
    /// for the next one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub next_beat: bool,
    /// Without Sync a hot cue keeps the beat of its own deck. Older rooms
    /// ignore this and jump right to the cue.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub keep_beat: bool,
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
            if self.op == Op::AlignPoint && self.point_passed(board) {
                return self;
            }
            match self.op {
                // A load can start its deck while the DJ clicks a place on it.
                // The assistant's start was approved for a stopped deck only.
                Op::AlignPoint
                    if d.playing
                        && self.overview_snap.is_some()
                        && self.input != InputSource::Unknown =>
                {
                    self.overview_snap = Some(OverviewSnap::Playing);
                }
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
                // Play for both layers brings in the one that stands still.
                Op::Play if self.partner.is_some() => {
                    let sides = [self.side, self.partner_side()];
                    let plays = sides.map(|i| {
                        let d = board.decks.get(i);
                        d.is_some_and(|d| d.playing && !d.holding)
                    });
                    if plays[0] != plays[1] {
                        let side = sides[usize::from(plays[1])];
                        self = self.without(side).unwrap_or(self);
                    }
                }
                // No beat fits before a marker this close to the start. The
                // deck plays on until one does, as with a hot cue.
                Op::Seek if board.crowded(&self) => self.hot_cue = true,
                _ => {}
            }
        }
        self
    }

    /// The moment to align to can pass, and a deck can stop, while the press
    /// is on its way. Both leave a place to go to.
    fn point_passed(&mut self, board: &Board) -> bool {
        let d = &board.decks[self.side];
        let Some(point) = self.align else {
            return false;
        };
        let Some(lead) = board.decks.get(point.leader) else {
            return false;
        };
        let (own, their) = (board.base_speed(self.side), board.base_speed(point.leader));
        if (lead.id, lead.rev) != (point.id, point.rev) || !(own > 0. && their > 0.) {
            return false;
        }
        let late = lead.pos - point.at;
        let now = self.value + late * own / their;
        if self.overview_snap.is_none() {
            // A start can still come in on the same beat.
            if lead.playing && late > 0. && late <= 2. * HZ * their {
                self.value = now;
                self.align = Some(Alignment {
                    at: lead.pos,
                    ..point
                });
                return true;
            }
            return false;
        }
        // The DJ clicked a place, and nobody asked for a start.
        let stopped =
            !lead.playing || !d.playing && self.overview_snap == Some(OverviewSnap::Playing);
        if !stopped || self.input == InputSource::Unknown || !(0. ..d.length as f64).contains(&now)
        {
            return false;
        }
        self.op = Op::Seek;
        self.value = now;
        self.align = None;
        self.overview_snap = None;
        true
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
            hot_cue: false,
            jog_breaks_sync: None,
            glide: None,
            rim_only: false,
            scrub_end: None,
            pointer_move: None,
            automatic_grid: false,
            partner: None,
            destination: None,
            cut: None,
            detail: None,
            next_beat: false,
            keep_beat: false,
            recipient: None,
            pass_id: 0,
            load: LoadOptions::default(),
            match_gain: None,
            has_grid: None,
            no_tempo: false,
            empty_only: false,
            smart_before: None,
            replace_before: None,
            off_master_only: false,
            mute_on_load: false,
            solo_fader: false,
            play_if_idle: false,
            start_at_zero: false,
            source_rev: None,
            place: None,
            align: None,
            overview_snap: None,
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
    /// The BPM in `marks` is only the default. Nobody knows the tempo yet.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_tempo: bool,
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
    /// Follows its leader at 2^doubling: -1 for 87 BPM under 174.
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub doubling: i8,
    /// Sync still holds the tempo, but a hand moved this deck off the beat.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub loose: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held_bpm: Option<f64>,
    /// Frames until `held_bpm` is back at the track's own tempo.
    #[serde(default, skip_serializing_if = "performance::zero")]
    pub returning: u32,
    pub assign: i8,
    pub lock: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub tempo_lock: bool,
    pub pitch: f64,
    pub range: f64,
    pub trim: f32,
    /// Linear gain that brings this load to the common loudness. It stays as
    /// it was at Ready. None: not matched, as in recordings from before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub match_gain: Option<f32>,
    pub low: f32,
    pub mid: f32,
    pub high: f32,
    #[serde(default)]
    pub color: f32,
    pub fader: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_fader: Option<SoloFader>,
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
            no_tempo: false,
            pos: 0.,
            start_at_zero: false,
            playing: false,
            holding: false,
            loop_in: 0.,
            loop_out: 0.,
            sync: false,
            leader: 0,
            explicit_sync: false,
            doubling: 0,
            loose: false,
            held_bpm: None,
            returning: 0,
            assign: 0,
            lock: false,
            tempo_lock: false,
            pitch: 0.,
            range: 6.,
            trim: 1.,
            match_gain: None,
            low: 1.,
            mid: 1.,
            high: 1.,
            color: 0.,
            fader: 1.,
            solo_fader: None,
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
    /// The channel's gain ahead of its EQ.
    pub(crate) fn input_gain(&self) -> f32 {
        self.trim * self.match_gain.unwrap_or(1.)
    }
    pub fn own_bpm(&self) -> f64 {
        self.held_bpm
            .unwrap_or(self.marks.bpm * (1. + self.pitch / 100.))
    }
    pub fn looping(&self) -> bool {
        self.loop_out > self.loop_in
    }
    /// The grid measured while this track loaded. One it came with stays.
    pub fn first_grid(&self, found: Option<Marks>) -> Option<Marks> {
        found
            .filter(|_| self.has_grid == Some(false))
            .map(|m| Marks {
                cue: self.marks.cue,
                drop: self.marks.drop,
                ..m
            })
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
    /// Take this deck's place after a move that waited for its audio.
    pub fn land(&mut self, to: Place) -> Result<()> {
        let end = self.length as f64;
        ensure!(
            (0.0..end).contains(&to.pos)
                && (to.loop_out <= to.loop_in || to.loop_in >= 0. && to.loop_out <= end),
            "Outside the track"
        );
        self.pos = to.pos;
        self.loop_in = to.loop_in;
        self.loop_out = to.loop_out;
        Ok(())
    }
    pub fn advance(&mut self, delta: f64) {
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
    /// A recording from before 0.8.1: Sync ended outside the fader's range.
    #[serde(skip)]
    pub range_ends_sync: bool,
    /// In replay formats through 8, a closed channel could not take Master on Play.
    #[serde(skip)]
    pub audible_handoff_only: bool,
    /// Who speaks to the audience of a room.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mic: Option<OnAir>,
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
            range_ends_sync: false,
            audible_handoff_only: false,
            mic: None,
        }
    }
}
impl Board {
    pub fn bpm(&self, i: usize) -> f64 {
        self.bpm_of(&self.decks[i])
    }
    fn bpm_of(&self, d: &Deck) -> f64 {
        let source = if d.sync { &self.decks[d.leader] } else { d };
        source.own_bpm() * d.count()
    }
    /// What to show as the BPM: nothing until the track's tempo is known.
    pub fn tempo(&self, i: usize) -> Option<f64> {
        let d = &self.decks[i];
        (d.ready() && !d.no_tempo).then(|| self.bpm(i))
    }
    pub fn base_speed(&self, i: usize) -> f64 {
        self.bpm(i) / self.decks[i].marks.bpm
    }
    /// Clock used by the Beat FX processor and the mixer display.
    pub fn beat_fx_bpm(&self) -> f64 {
        let source = if self.beat_fx.target < DECKS {
            self.beat_fx.target
        } else {
            self.clock_deck().unwrap_or(0)
        };
        self.effect_bpm(source).max(30.)
    }
    // Wide can park the transport at zero. Delays and scratch effects
    // still need a finite beat interval while the platter is stopped.
    // A track without a tempo takes the beat of the deck that sets it.
    fn effect_bpm(&self, i: usize) -> f64 {
        let i = if self.decks[i].no_tempo {
            self.clock_deck().unwrap_or(i)
        } else {
            i
        };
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
            self.glide_tempo(span);
            self.complete_motion(moving, live, 0, None);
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
                / (4. * beat(self.tempo(leader)?)),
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
            "Next beat is over four seconds away. Raise the tempo"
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
    /// This computer's own mic after its level and filter, for the room.
    pub mic: f32,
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

// At unity EQ the crossover residuals recombine exactly. Use the same filters on both channels.
pub const BASS_ALPHA: f32 = 0.020727342;
const TREBLE_ALPHA: f32 = 0.2502384;

#[derive(Clone, Default)]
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
            *x = d.input_gain()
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

impl Board {
    /// The parts of a deck without a separate bass. A solo bass would be
    /// silent, so it plays with the instruments, unless another open deck has
    /// those of the same track: the bass is already with them.
    fn joined_parts(&self, i: usize) -> u8 {
        let d = &self.decks[i];
        let has = |d: &Deck, part: u8| parts::expand(d.parts) & part != 0;
        let together = |(j, o): (usize, &Deck)| {
            o.id == d.id && o.sounding() && has(o, parts::OTHER) && self.channel_gain(j) > 0.
        };
        if has(d, parts::BASS)
            && !has(d, parts::OTHER)
            && !self.decks.iter().enumerate().any(together)
        {
            parts::pack(d.parts | parts::OTHER)
        } else {
            d.parts
        }
    }
    /// A listener can lack the DJs' Studio section at the playhead.
    fn heard_parts(&self, i: usize, clip: &Option<Arc<Clip>>) -> u8 {
        let d = &self.decks[i];
        let at = d.pos.max(0.) as usize / detail::CHUNK;
        if d.detail.is_some_and(|s| s.has(at))
            && clip
                .as_ref()
                .is_some_and(|c| c.remote() && !c.detail_ready(at))
        {
            self.joined_parts(i)
        } else {
            d.parts
        }
    }
}

/// A record that stops or starts under a hand would cut the wave off. What is
/// missing at that sample fades out over 5 ms.
#[derive(Clone, Copy, Default)]
struct Settle {
    on: bool,
    hand: bool,
    last: Stereo,
    missing: Stereo,
    left: u16,
}
impl Settle {
    const FRAMES: u16 = 240;
    fn waits(&self) -> bool {
        self.hand || self.left > 0
    }
    #[inline]
    fn smooth(&mut self, d: &Deck, sample: &mut Stereo) {
        let on = d.sounding();
        let hand = d.jog.touch || d.jog.scratch;
        if on != self.on && (hand || self.hand && !on) {
            self.missing = [self.last[0] - sample[0], self.last[1] - sample[1]];
            self.left = Self::FRAMES;
        }
        self.on = on;
        self.hand = hand;
        if self.left > 0 {
            let gain = f32::from(self.left) / f32::from(Self::FRAMES);
            for (x, missing) in sample.iter_mut().zip(self.missing) {
                *x += missing * gain;
            }
            self.left -= 1;
        }
        self.last = *sample;
    }
}

#[derive(Clone, Default)]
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
        (selected, fx_parts): (u8, u8),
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
        let route = Some((selected, fx_parts, d.part_eq));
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
        let separate = selected != 0
            && (selected != parts::ALL || d.part_eq || !matches!(fx_parts, 0 | parts::ALL));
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
        if selected == 0 {
            return Routed::default();
        }
        if selected == parts::ALL && !d.part_eq && matches!(fx_parts, 0 | parts::ALL) {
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
        let on = parts::pack(parts::expand(selected) & parts::expand(fx_parts));
        let off = parts::pack(parts::expand(selected) & !parts::expand(fx_parts));
        if d.part_eq {
            let mut out = Routed::default();
            for (bit, gain) in [
                (parts::DRUMS, d.low),
                (parts::INST, d.mid),
                (parts::VOCAL, d.high),
            ] {
                for (mask, dst) in [(on, &mut out.wet), (off, &mut out.bypass)] {
                    let mask = parts::pack(parts::expand(mask) & parts::expand(bit));
                    if mask == 0 {
                        continue;
                    }
                    let s = est.select(dry, mask);
                    for k in 0..2 {
                        dst[k] += s[k] * gain * d.input_gain();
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

#[derive(Clone, Default)]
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
    room_mic: mic::RoomMic,
    processors: output::Processors,
    feedback_only: bool,
    hard_stops: bool,
    settle: [Settle; DECKS],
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
        self.feedback_only = version < 9;
        self.hard_stops = version < 10;
        for reader in &mut self.readers {
            reader.legacy = version < 3;
            reader.modern = version >= 4;
            reader.synth.replay_version(version);
        }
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
        self.forget_voice();
    }
    /// Go on as `next`, which mixed the same moves up to the same frame.
    /// Queued moves, the headphones, meters and the local microphone stay.
    /// Returns the mixer this was.
    pub fn become_exact(&mut self, mut next: Self) -> Result<Self> {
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
        // It heard all that has begun. What has not may only wait here.
        std::mem::swap(&mut next.room_mic.next, &mut self.room_mic.next);
        next.room_mic.end = self.room_mic.end;
        Ok(std::mem::replace(self, next))
    }
    /// Go on as `next`, which has the moves this mix had not heard of. It
    /// brings its own queue. What belongs to this computer stays.
    pub(crate) fn take_over(&mut self, mut next: Self) -> Self {
        next.kit.take_samples(&mut self.kit);
        next.phones = self.phones;
        next.levels = self.levels;
        std::mem::swap(&mut next.mic, &mut self.mic);
        // The old mix only fades out. A move left in its queue would hold it.
        self.pending.clear();
        std::mem::replace(self, next)
    }
    /// The board as this computer can play it again from a recording. A deck
    /// whose Studio span a listener has not prepared is on Instant.
    pub(crate) fn heard_board(&self) -> Board {
        let mut board = self.board;
        let fx = board.beat_fx.parts;
        for (i, clip) in self.clips.iter().enumerate() {
            let d = &mut board.decks[i];
            if d.detail.is_some_and(|s| {
                clip.as_ref()
                    .is_none_or(|c| !s.available_for(c, d.parts, fx))
            }) {
                d.detail = None;
                d.parts = self.board.joined_parts(i);
            }
        }
        board
    }
    pub fn install(&mut self, p: Prepared) {
        let e = p.event;
        self.processors.forget_plan();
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
        self.settle = Default::default();
        self.routes = Default::default();
        self.line_on = Default::default();
        self.mic.clear();
        self.room_mic = Default::default();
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
    // A block never straddles a control change, a loop wrap or a deck's end.
    pub fn slice_len(&self, limit: usize) -> usize {
        let mut n = limit.min(BLOCK);
        if let Some(p) = self.pending.front() {
            n = n.min(p.event.at.saturating_sub(self.frame) as usize)
        }
        for (i, d) in self.board.decks.iter().enumerate() {
            if let Some(left) = d.jog.hold_left() {
                n = n.min(left as usize);
            }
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
}
