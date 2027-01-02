//! Sample addresses for continuing a sound in the middle of a delay or
//! overlapping pitch window. These contain no PCM, device or track paths.
use super::*;
use crate::color::{Readers, WARM_FRAMES};
use anyhow::Result;

// Keep only the live voice's input to the effect. No prior loads, presses,
// names or listening choices go into this buffer. Stop, replacement
// and a fresh start discard it. With replay off it never leaves the mixer.
const MAX_SPANS: usize = 4096;
const WET_HISTORY: u64 = WARM_FRAMES + beat_fx::HISTORY_FRAMES;
const STRIDE: usize = 4800;
// Start from a checkpoint, rebuild the full input overlap, then pass
// another saved grain address before the audible seek. One more interval
// lets the filters settle. Only offsets and controls enter the recording.
pub(crate) const LOCK_WARM_FRAMES: usize = 4 * STRIDE;
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct Stretch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    spectral: Option<stretch::Head>,
    grain: f64,
    next: f64,
    offset: usize,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct Heads {
    lock: Option<Stretch>,
    pitch: Option<Readers>,
}
impl Heads {
    fn capture(v: &Voice, strip: &color::Strip, d: &Deck, fx: ColorFx, speed: f64) -> Option<Self> {
        let lock = (d.sounding()
            && (d.lock || d.key_pad != 0 || d.key_shift != 0)
            && !d.jog.moving()
            && v.active
            && v.id == d.id
            && v.rev == d.rev
            && v.locked
            && (v.expected - d.pos).abs() < 0.001
            && v.shift == d.semitones()
            && (v.shift != 0 || (speed - 1.).abs() > 1e-8))
            .then_some(Stretch {
                spectral: v.spectral,
                grain: v.grain,
                next: v.next,
                offset: v.offset,
            });
        let pitch = strip.readers(d, fx);
        (lock.is_some() || pitch.is_some()).then_some(Self { lock, pitch })
    }
    fn restore(
        &self,
        v: &mut Voice,
        bank: &mut stretch::Bank,
        strip: &mut color::Strip,
        d: &Deck,
        fx: ColorFx,
    ) {
        if let Some(head) = self.lock {
            let phases_match = match (v.spectral, head.spectral) {
                (Some(a), Some(b)) => a.same_phase(b),
                (None, None) => true,
                _ => false,
            };
            if !v.active || !phases_match || v.id != d.id || v.rev != d.rev {
                bank.synth.invalidate();
            }
            v.spectral = head.spectral;
            v.grain = head.grain;
            v.next = head.next;
            v.offset = head.offset.min(Voice::hop(d.semitones()));
            v.id = d.id;
            v.rev = d.rev;
            v.active = true;
            v.expected = d.pos;
            v.locked = true;
            v.shift = d.semitones();
            v.ratio = 2f64.powf(v.shift as f64 / 12.);
        }
        if let Some(readers) = self.pitch {
            strip.resume_readers(d, fx, readers);
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
struct Settings {
    bpm: f64,
    speed: f64,
    #[serde(default)]
    bus_gain: Option<f32>,
    lock: bool,
    #[serde(default, skip_serializing_if = "performance::zero")]
    shift: i8,
    #[serde(default, skip_serializing_if = "performance::zero")]
    pad_fx: u8,
    #[serde(default = "parts::all", skip_serializing_if = "parts::full")]
    parts: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    detail: Option<detail::Span>,
    #[serde(default = "parts::all", skip_serializing_if = "parts::full")]
    fx_parts: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    follower_loop: Option<bool>,
    #[serde(default, skip_serializing_if = "performance::zero")]
    part_eq: bool,
    eq: [f32; 4],
    fx: ColorFx,
    color: f32,
}
impl Settings {
    fn new(d: &Deck, fx: ColorFx, speed: f64, bpm: f64) -> Self {
        Self {
            bpm,
            speed,
            bus_gain: None,
            lock: (d.lock || d.key_pad != 0) && !d.jog.moving(),
            shift: if d.jog.moving() { 0 } else { d.semitones() },
            pad_fx: d.pad_fx,
            parts: d.parts,
            detail: d.detail,
            fx_parts: parts::ALL,
            follower_loop: None,
            part_eq: d.part_eq,
            eq: [d.trim, d.high, d.mid, d.low],
            fx: if fx.active(d) { fx } else { ColorFx::Off },
            color: d.color,
        }
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct Span {
    start: f64,
    n: usize,
    params: Settings,
    heads: Option<Heads>,
}
#[derive(Clone)]
pub(super) struct Tail {
    key: Option<(Id, u64, u32)>,
    spans: VecDeque<Span>,
    frames: usize,
}
impl Default for Tail {
    fn default() -> Self {
        Self {
            key: None,
            spans: VecDeque::with_capacity(MAX_SPANS),
            frames: 0,
        }
    }
}
impl Tail {
    pub(super) fn clear(&mut self) {
        self.key = None;
        self.spans.clear();
        self.frames = 0;
    }
    pub(super) fn supply(
        &mut self,
        b: &Board,
        i: usize,
        n: usize,
        v: &Voice,
        strip: &color::Strip,
    ) {
        let d = &b.decks[i];
        if !d.sounding() || n == 0 {
            if self.key.is_some() {
                self.clear()
            }
            return;
        }
        let key = Some((d.id, d.rev, d.starts));
        if self.key != key {
            self.clear();
            self.key = key;
        }
        let mut params = Settings::new(d, b.fx, b.speed(i), b.effect_bpm(i));
        params.fx_parts = b.beat_fx.parts;
        params.follower_loop = b.follower_loop(i);
        if b.beat_fx.on && b.beat_fx.target == DECKS {
            params.bus_gain = Some(d.fader * (1. + (b.cross * f32::from(d.assign)).min(0.)));
        }
        let prev = self.spans.back_mut();
        if let Some(s) = prev
            && s.params == params
            && s.n + n <= STRIDE
            && (s.start + s.n as f64 * params.speed - d.pos).abs() < 0.0001
        {
            s.n += n;
        } else {
            if self.spans.len() == MAX_SPANS {
                self.frames -= self.spans.pop_front().unwrap().n;
            }
            self.spans.push_back(Span {
                start: d.pos,
                n,
                params,
                heads: Heads::capture(v, strip, d, b.fx, params.speed),
            });
        }
        self.frames += n;
        while self
            .spans
            .front()
            .is_some_and(|s| self.frames - s.n >= WET_HISTORY as usize)
        {
            self.frames -= self.spans.pop_front().unwrap().n;
        }
    }
    fn copy(&self, d: &Deck, fx: ColorFx, beat_on: bool, out: &mut Vec<Span>) {
        if !d.sounding() || self.key != Some((d.id, d.rev, d.starts)) {
            return;
        }
        // All six taps can contribute to the next frame. A dry channel
        // needs only enough history to settle the crossover filters.
        let need = if beat_on {
            WET_HISTORY as usize
        } else if fx.active(d) {
            WARM_FRAMES as usize
        } else if d.lock || d.key_pad != 0 || d.key_shift != 0 {
            LOCK_WARM_FRAMES
        } else {
            STRIDE * 2
        };
        let mut n = 0;
        for s in self.spans.iter().rev() {
            if n >= need {
                break;
            }
            n += s.n;
            out.push(*s);
        }
        out.reverse()
    }
}

/// The initial delay-line inputs and sparse read positions remain separate
/// from the visible timeline. The first visible frame always has time zero.
#[derive(Debug, Serialize, Deserialize)]
#[allow(
    clippy::large_enum_variant,
    reason = "The callback queues fixed-size processor checkpoints without allocating a box"
)]
pub(crate) enum Pointer {
    Initial([Vec<Span>; DECKS]),
    At {
        frame: u64,
        heads: [Option<Heads>; DECKS],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        processors: Option<output::Processors>,
    },
}
impl Pointer {
    pub(crate) fn initial() -> [Vec<Span>; DECKS] {
        std::array::from_fn(|_| Vec::with_capacity(MAX_SPANS))
    }
    pub(crate) fn at(&self) -> u64 {
        match self {
            Self::Initial(_) => 0,
            Self::At { frame, .. } => *frame,
        }
    }
    pub(crate) fn validate(&self, index: usize) -> Result<()> {
        if let Self::At {
            processors: Some(dsp),
            ..
        } = self
        {
            ensure!(dsp.valid(), "Invalid processor checkpoint");
        }
        if let Self::Initial(traces) = self {
            ensure!(index == 0, "Delay source outside take start");
            for trace in traces.iter() {
                ensure!(trace.len() <= MAX_SPANS, "Excessive delay history");
                let mut total = 0;
                for span in trace {
                    ensure!(
                        (1..=STRIDE).contains(&span.n)
                            && parts::valid(span.params.parts)
                            && span.params.detail.is_none_or(|s| s.valid(MAX_FRAMES))
                            && parts::valid(span.params.fx_parts)
                            && span.start >= 0.
                            && span.params.bpm > 0.
                            && span.params.speed.is_finite(),
                        "Invalid delay source"
                    );
                    total += span.n;
                }
                ensure!(
                    total <= WET_HISTORY as usize + STRIDE,
                    "Delay history too long"
                );
            }
        }
        Ok(())
    }
}
impl Mixer {
    pub(crate) fn initial_pointer(&self, mut traces: [Vec<Span>; DECKS]) -> Option<Pointer> {
        for (i, out) in traces.iter_mut().enumerate() {
            self.tails[i].copy(
                &self.board.decks[i],
                self.board.fx,
                self.board.beat_fx.applies(i),
                out,
            );
        }
        traces
            .iter()
            .any(|t| !t.is_empty())
            .then_some(Pointer::Initial(traces))
    }
    pub(crate) fn pointer(&self, frame: u64) -> Option<Pointer> {
        let heads = std::array::from_fn(|i| {
            Heads::capture(
                &self.voices[i],
                &self.strips[i],
                &self.board.decks[i],
                self.board.fx,
                self.board.speed(i),
            )
        });
        let processors = (!self.board.output.legacy).then_some(self.processors.checkpoint());
        (processors.is_some() || heads.iter().any(Option::is_some)).then_some(Pointer::At {
            frame,
            heads,
            processors,
        })
    }
    pub(crate) fn resume_pointer(&mut self, p: &Pointer) {
        match p {
            Pointer::At {
                heads, processors, ..
            } => {
                if let Some(state) = processors {
                    self.processors = *state;
                }
                for (i, h) in heads.iter().enumerate() {
                    if let Some(h) = h {
                        h.restore(
                            &mut self.voices[i],
                            &mut self.readers[i],
                            &mut self.strips[i],
                            &self.board.decks[i],
                            self.board.fx,
                        );
                    }
                }
            }
            Pointer::Initial(traces) => {
                for (i, trace) in traces.iter().enumerate() {
                    let mut d = self.board.decks[i];
                    let clip = self.clips[i].clone();
                    if !d.sounding() || clip.is_none() {
                        continue;
                    }
                    d.playing = true;
                    d.jog = Jog::default();
                    let fx = self.board.beat_fx;
                    let mut before = trace.iter().map(|s| s.n as u64).sum::<u64>();
                    for span in trace {
                        let p = span.params;
                        d.sync = p.follower_loop.is_some();
                        d.parts = p.parts;
                        d.detail = p.detail;
                        d.part_eq = p.part_eq;
                        self.route(i, &d, p.fx_parts);
                        self.beat_delays[i].prepare(d.id, d.rev, d.starts, 1);
                        let v = &mut self.voices[i];
                        let strip = &mut self.strips[i];
                        d.pos = span.start;
                        d.lock = p.lock;
                        d.key_shift = p.shift;
                        d.key_pad = 0;
                        d.pad_fx = p.pad_fx;
                        [d.trim, d.high, d.mid, d.low] = p.eq;
                        d.color = p.color;
                        strip.prepare(p.fx, &d, p.bpm);
                        if let Some(head) = span.heads {
                            head.restore(v, &mut self.readers[i], strip, &d, p.fx);
                        }
                        for _ in 0..span.n {
                            let mut feed = v.process(
                                &d,
                                &clip,
                                p.speed,
                                &mut self.readers[i],
                                (d.parts, p.fx_parts),
                                p.follower_loop.unwrap_or(false),
                            );
                            if parts::overlaps(d.parts, p.fx_parts) {
                                feed.effects(strip, p.fx, &d, i, p.fx.active(&d));
                                if fx.applies(i) && before <= fx.elapsed {
                                    self.beat_delays[i]
                                        .push(feed.wet.map(|x| x * p.bus_gain.unwrap_or(1.)))
                                }
                            }
                            before -= 1;
                            d.pos = (d.pos + p.speed).clamp(0., d.length as f64);
                        }
                    }
                }
            }
        }
    }
}
