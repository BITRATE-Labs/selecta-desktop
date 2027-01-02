//! A pad plays an immutable range of an exact edit.
//! Only the descriptor travels with an event. Audio stays out of the take.
use super::*;
use sha2::{Digest, Sha256};
use std::collections::HashMap;

pub const SAMPLER: usize = DECKS + 1;
// Older recordings have hits without a cut. Keep their original pad timing
// so the recorded mixer state remains valid, but render them in silence.
const LEGACY_FRAMES: [u32; 16] = [
    19500, 7900, 12320, 10600, 3600, 18750, 12900, 28200, 37300, 26900, 26600, 9100, 21800, 10060,
    34000, 28800,
];

/// Inclusive start and exclusive end in decoded stereo frames at 48 kHz.
/// Zero is a valid start. An empty or inverted range can never play.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SampleCut {
    pub source: Id,
    pub start: u32,
    pub end: u32,
}
impl SampleCut {
    pub const LIMIT: u32 = RATE * 128;
    pub fn frames(self) -> u32 {
        self.end.saturating_sub(self.start)
    }
    pub fn valid(self) -> bool {
        self.source != Id::default() && (1..=Self::LIMIT).contains(&self.frames())
    }
    pub fn check(self, clip: &Clip) -> Result<()> {
        ensure!(
            self.valid(),
            "Choose a nonempty sample of at most 2 minutes 8 seconds"
        );
        ensure!(
            self.source == clip.id && self.end as usize <= clip.data.len(),
            "Sample needs the original local edit and range"
        );
        Ok(())
    }
    /// This identity addresses the cut in the room page cache. The page
    /// protocol separately checks the bytes actually received by each DJ.
    pub fn id(self) -> Id {
        let mut h = Sha256::new();
        // This domain is part of saved sample IDs in existing recordings.
        h.update(b"second-rise/cut/1");
        h.update(self.source.0);
        h.update(self.start.to_le_bytes());
        h.update(self.end.to_le_bytes());
        Id(h.finalize().into())
    }
    pub fn extract(self, clip: &Clip) -> Result<Arc<Clip>> {
        self.check(clip)?;
        Ok(Arc::new(Clip::new(
            self.id(),
            clip.data[self.start as usize..self.end as usize].to_vec(),
        )))
    }
}
type Cuts = [Option<SampleCut>; 16];
fn original(cuts: &Cuts) -> bool {
    cuts.iter().all(Option::is_none)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Sampler {
    pub level: f32,
    pub mask: u16,
    // 0 means off, 1 is the first output frame.
    ages: [u32; 16],
    #[serde(default, skip_serializing_if = "original")]
    pub cuts: Cuts,
    open_for: u16,
}
impl Default for Sampler {
    fn default() -> Self {
        Self {
            level: 0.55,
            mask: 0,
            ages: [0; 16],
            cuts: [None; 16],
            open_for: 0,
        }
    }
}
impl Sampler {
    fn length(&self, i: usize) -> u32 {
        self.cuts[i].map_or(LEGACY_FRAMES[i], SampleCut::frames)
    }
    pub fn valid(&self) -> bool {
        (0.0..=1.0).contains(&self.level)
            && self.ages.iter().enumerate().all(|(i, &n)| {
                (n != 0) == (self.mask & (1 << i) != 0)
                    && n <= self.length(i)
                    && self.cuts[i].is_none_or(|cut| n > 0 && cut.valid())
            })
    }
    pub(super) fn set_level(&mut self, x: f64) {
        self.level = x.clamp(0., 1.) as f32;
        if self.level == 0. {
            self.open_for = 0;
        }
    }
    pub(super) fn hit(&mut self, x: f64, cut: Option<SampleCut>) -> Result<()> {
        ensure!(x.fract() == 0. && x.abs() <= 16., "Select a sampler pad");
        ensure!(
            cut.is_none_or(|c| x > 0. && c.valid()),
            "Invalid sample range"
        );
        if x == 0. {
            self.cuts = [None; 16];
            self.ages = [0; 16];
            self.mask = 0;
            self.open_for = 0;
            return Ok(());
        }
        let i = x.abs() as usize - 1;
        self.ages[i] = u32::from(x > 0.);
        self.cuts[i] = cut;
        if x > 0. {
            self.mask |= 1 << i
        } else {
            self.mask &= !(1 << i)
        }
        Ok(())
    }
    pub(super) fn advance(&mut self, frames: u64) {
        if self.mask == 0 {
            return;
        }
        let mut active = self.mask;
        while active != 0 {
            let i = active.trailing_zeros() as usize;
            active &= active - 1;
            let pos = u64::from(self.ages[i]).saturating_add(frames);
            if pos > self.length(i) as u64 {
                self.cuts[i] = None;
                self.ages[i] = 0;
                self.mask &= !(1 << i);
            } else {
                self.ages[i] = pos as u32
            }
        }
        if self.mask == 0 {
            self.open_for = 0
        } else if self.level > 0. {
            self.open_for = self
                .open_for
                .saturating_add(frames.min(u16::MAX as u64) as u16)
        }
    }
    #[inline]
    fn at(&self, kit: &Kit, ago: f64) -> Stereo {
        let mut sample = [0.; 2];
        let mut active = self.mask;
        let lag = ago.floor() as usize;
        let frac = (ago - lag as f64) as f32;
        while active != 0 {
            let i = active.trailing_zeros() as usize;
            active &= active - 1;
            let Some(index) = (self.ages[i] as usize).checked_sub(lag + 1) else {
                continue;
            };
            let (Some(cut), Some(audio)) = (self.cuts[i], &kit.voices[i]) else {
                continue;
            };
            let start = if audio.id == cut.source {
                cut.start as usize
            } else {
                0
            };
            let a = audio.frame(start + index);
            let b = if index == 0 || frac == 0. {
                a
            } else {
                audio.frame(start + index - 1)
            };
            for c in 0..2 {
                let prev = if index == 0 { 0. } else { b[c] };
                sample[c] += a[c] + frac * (prev - a[c]);
            }
        }
        sample
    }
    // The master effect reads only the open portion of each current voice.
    // A private hit must never enter a later master echo.
    pub(super) fn mix(&mut self, kit: &Kit, fx: BeatFx, bpm: f64) -> (Stereo, Stereo, Stereo) {
        let clean = self.at(kit, 0.);
        let on_master = fx.target == DECKS;
        let input_gain = if on_master { self.level } else { 1. };
        let wet = if fx.on && (fx.target == SAMPLER || on_master && self.level > 0.) {
            beat_fx::render(clean.map(|s| s * input_gain), fx, bpm, |ago| {
                if ago > fx.elapsed as f64 || on_master && ago > self.open_for as f64 {
                    return [0.; 2];
                }
                self.at(kit, ago).map(|s| s * input_gain)
            })
        } else {
            clean.map(|s| s * input_gain)
        };
        let cue = if fx.target == SAMPLER { wet } else { clean };
        let post = cue.map(|s| s * self.level);
        let contribution = if on_master { wet } else { post };
        self.advance(1);
        (cue, post, contribution)
    }
}
#[derive(Clone)]
struct PreparedSound {
    clip: Arc<Clip>,
    // An input request can already refer to this cut before it reaches
    // the mixer's scheduled events. Library references do not count.
    queued: Arc<()>,
}

#[derive(Clone, Default)]
pub(super) struct Kit {
    prepared: HashMap<SampleCut, PreparedSound>,
    voices: [Option<Arc<Clip>>; 16],
}
impl Kit {
    pub(super) fn take_samples(&mut self, from: &mut Self) {
        self.prepared.extend(from.prepared.drain());
    }
    pub(super) fn prepared(&self, s: &Sampler) -> bool {
        s.cuts
            .iter()
            .flatten()
            .all(|cut| self.prepared.contains_key(cut))
    }
    pub(super) fn sync(&mut self, s: &Sampler) {
        if s.mask == 0 && self.voices.iter().all(Option::is_none) {
            return;
        }
        for (i, voice) in self.voices.iter_mut().enumerate() {
            *voice =
                s.cuts[i].and_then(|cut| self.prepared.get(&cut).map(|sound| sound.clip.clone()));
        }
    }
}
impl Mixer {
    /// Register immutable data on the control thread. No file reads, decode,
    /// sample copies or map insertions occur in the render loop.
    pub fn prepare_sample(&mut self, cut: SampleCut, clip: Arc<Clip>) -> Result<()> {
        if clip.id == cut.source {
            cut.check(&clip)?;
        } else {
            ensure!(
                cut.valid() && clip.id == cut.id() && clip.frames() == cut.frames() as usize,
                "Shared sample changed"
            );
        }
        self.kit
            .prepared
            .entry(cut)
            .or_insert_with(|| PreparedSound {
                clip,
                queued: Arc::new(()),
            });
        Ok(())
    }
    pub fn sample_ready(&self, cut: &SampleCut) -> bool {
        self.kit.prepared.contains_key(cut)
    }
    /// Hold the cut until the coordinator hands the strike to the mixer.
    pub fn retain_sample(&self, cut: &SampleCut) -> Option<Arc<()>> {
        self.kit.prepared.get(cut).map(|sound| sound.queued.clone())
    }
    /// Keep active and already scheduled voices if a pad is edited mid-hit.
    pub fn keep_samples(&mut self, armed: &[SampleCut]) {
        self.kit.prepared.retain(|cut, sound| {
            Arc::strong_count(&sound.queued) > 1
                || armed.contains(cut)
                || self.board.sampler.cuts.contains(&Some(*cut))
                || self
                    .pending
                    .iter()
                    .any(|p| p.event.board.sampler.cuts.contains(&Some(*cut)))
        });
    }
}
