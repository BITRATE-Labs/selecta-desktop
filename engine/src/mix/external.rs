//! Optional, local live inputs. These settings do not belong to Board,
//! a peer, a take's control history, or a saved audio-device profile.
use super::*;
#[derive(Clone, Copy, Debug, Serialize)]
pub struct LocalControls {
    // 0 = PC A, 1 = external, 2 = PC B. Hardware owns the phono preamp.
    pub input: [u8; DECKS],
    pub line: [bool; DECKS],
    pub booth: f32,
    /// Computer playback only. Applied at the Windows output device boundary.
    pub speakers: f32,
    // 0 = off, 1 = on, 2 = talkover
    pub mic: u8,
    pub mic_cue: bool,
    pub mic_low: f32,
    pub mic_high: f32,
    pub mic_level: f32,
}
impl Default for LocalControls {
    fn default() -> Self {
        Self {
            input: [0; DECKS],
            line: [true; DECKS],
            booth: 0.6,
            speakers: 1.,
            mic: 0,
            mic_cue: false,
            mic_low: 1.,
            mic_high: 1.,
            mic_level: 0.6,
        }
    }
}
#[derive(Clone, Copy, Default, Debug)]
pub struct ExternalFrame {
    pub channels: [Stereo; DECKS],
    pub mic: Stereo,
}
#[derive(Clone, Copy, Default)]
pub struct LineFeed<'a> {
    pub controls: LocalControls,
    pub channels: [bool; DECKS],
    pub mic: bool,
    pub frames: &'a [ExternalFrame],
}
impl LineFeed<'_> {
    pub fn replacing(self, i: usize) -> bool {
        self.channels[i] && self.controls.input[i] == 1
    }
    pub fn offset(self, at: usize) -> Self {
        Self {
            frames: self.frames.get(at..).unwrap_or_default(),
            ..self
        }
    }
}
pub(super) fn clean(s: Stereo) -> Stereo {
    s.map(|x| if x.is_finite() { x.clamp(-1., 1.) } else { 0. })
}
#[derive(Default)]
pub(super) struct LiveMic {
    low: Stereo,
    delay: beat_fx::Delay,
    hold: usize,
    reduction: f32,
    pub on: bool,
    // The level in the master and in the headphones, for the fades.
    air: f32,
    ear: f32,
    // Fades from here if the input goes away first.
    last: Stereo,
}
/// 10 ms on or off.
const FADE: f32 = 1. / 480.;
fn fade(level: &mut f32, on: bool) -> f32 {
    *level = (*level + if on { FADE } else { -FADE }).clamp(0., 1.);
    *level
}
impl LiveMic {
    pub fn clear(&mut self) {
        self.on = false;
        self.air = 0.;
        self.ear = 0.;
        self.low = [0.; 2];
        self.reduction = 0.;
        self.hold = 0;
        self.delay.clear();
    }
    /// An open but Off mic is no input at all. One that just went Off stays
    /// until its fade and the music's return are over.
    pub fn wanted(&self, input: &LineFeed<'_>) -> bool {
        (input.mic && (input.controls.mic != 0 || input.controls.mic_cue))
            || self.air > 0.
            || self.ear > 0.
            || self.reduction > 1e-4
    }
    pub fn prepare(&mut self, input: &LineFeed<'_>, fx: BeatFx) {
        if !self.wanted(input) {
            if self.on {
                self.clear()
            }
            return;
        }
        self.on = true;
        if fx.applies(MIC) {
            self.delay.prepare(Id::default(), 0, 0, fx.elapsed)
        } else {
            self.delay.clear()
        }
    }
    #[inline]
    pub fn mix(
        &mut self,
        sum: &mut Stereo,
        cue: &mut Stereo,
        raw: Option<Stereo>,
        controls: LocalControls,
        fx: BeatFx,
        bpm: f64,
    ) {
        if !self.on {
            return;
        }
        let live = raw.is_some();
        if let Some(raw) = raw {
            let mut x = clean(raw);
            for (i, a) in x.iter_mut().enumerate() {
                // Complementary low and high shelves meet near 1.5 kHz.
                self.low[i] += 0.178275 * (*a - self.low[i]);
                *a = controls.mic_level
                    * (controls.mic_low * self.low[i] + controls.mic_high * (*a - self.low[i]));
            }
            self.last = x;
        }
        let mut x = self.last;
        let talkover = live && controls.mic == 2;
        if talkover && x[0].abs().max(x[1].abs()) > 0.012 {
            self.hold = 10560;
        } else if !talkover {
            self.hold = 0;
        }
        // Roughly 12 dB duck, a fast attack and a slower release.
        if self.hold > 0 {
            self.hold -= 1;
            self.reduction += (0.75 - self.reduction) * 0.005;
        } else {
            self.reduction *= 0.99984;
        }
        if fx.applies(MIC) {
            x = self.delay.process(x, fx, bpm)
        }
        let air = fade(&mut self.air, live && controls.mic != 0);
        let ear = fade(&mut self.ear, live && controls.mic_cue);
        for k in 0..2 {
            cue[k] += x[k] * ear;
            sum[k] = sum[k] * (1. - self.reduction) + x[k] * air;
        }
    }
}
