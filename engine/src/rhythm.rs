//! Straight 4/4 analysis from the editor's bounded stereo energy envelope.
//! Run only on a worker. Detection uses no tags, cues or library identity.
//! Suggestions may also be measured against a DJ's chosen straight grid.
mod bar;
mod bounds;
mod drop;
use bar::first_in_bar;
mod phase;
mod tempo;
use crate::{HZ, beat};
pub use bounds::{BpmRange, Measured};
use phase::phases;
use rustfft::{FftPlanner, num_complex::Complex32};
use serde::{Deserialize, Serialize};
use std::array::from_fn;
use tempo::rate;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Intro,
    Drop,
    Break,
    Change,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Suggestion {
    pub at: u64,
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bass_at: Option<u64>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Analysis {
    pub bpm: f64,
    pub grid: u64,
    /// Cross-checked across independent stretches of this exact edit.
    pub recommended: bool,
    pub pulse: f32,
    pub downbeat: f32,
    pub cues: Vec<Suggestion>,
    /// The phrases start an odd number of bars after the grid line.
    #[serde(default)]
    pub odd: bool,
    /// Only used when a tag specifies two beats for every three detected.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub three_two: Option<ThreeTwo>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThreeTwo {
    Faster,
    Slower { grid: u64 },
}

fn compare_bars(pulse: f32, downbeat: f32, slower: (f64, f32, bool)) -> Option<ThreeTwo> {
    let (grid, weaker, confirmed) = slower;
    if confirmed {
        return Some(ThreeTwo::Slower {
            grid: grid.round() as u64,
        });
    }
    // A strong subdivision can repeat without defining a bar. Only
    // override its tag with a clear bar against a nearly flat vote.
    (pulse >= 0.2 && downbeat >= 0.2 && weaker < 0.05).then_some(ThreeTwo::Faster)
}

#[derive(Default, Clone, Copy)]
struct Band {
    energy: [f32; 3],
    attack: [f32; 3],
}

// Remove a short rolling floor per band before measuring positive changes.
// Frequency bands have different scales. Keep sharp hats from drowning the
// lower-frequency pulse, including on phase-inverted stereo recordings.
fn measure(peaks: &[[u8; 4]], dt: f32) -> Vec<Band> {
    let mut floor = [0f32; 3];
    let mut old = [0f32; 3];
    let rise = 1. - (-dt / 0.014).exp();
    let mut out = Vec::with_capacity(peaks.len());
    for row in peaks {
        let mut b = Band::default();
        for k in 0..3 {
            let e = (row[k + 1] as f32 / 255.).powi(2);
            b.energy[k] = e;
            let v = (1. + e * 45.).ln();
            let delta = v - 0.72 * floor[k] - 0.28 * old[k];
            b.attack[k] = delta.max(0.);
            floor[k] += (v - floor[k]) * rise;
            old[k] = v;
        }
        out.push(b);
    }
    out
}

fn periodicity(bins: &[Band], dt: f32) -> Vec<f32> {
    let n = (2 * bins.len()).next_power_of_two();
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(n);
    let mut z = vec![Complex32::default(); n];
    let mut power = vec![Complex32::default(); n];
    for (band, weight) in [0.4, 0.3, 0.3].into_iter().enumerate() {
        z.fill(Complex32::default());
        let mut avg = 0.;
        let alpha = 1. - (-dt / 0.044).exp();
        let mut total = 0.;
        for (s, b) in z.iter_mut().zip(bins) {
            let e = b.attack[band];
            avg += alpha * (e - avg);
            s.re = e - avg;
            total += s.re * s.re;
        }
        if total < 0.1 {
            continue;
        }
        fft.process(&mut z);
        for (p, v) in power.iter_mut().zip(&z) {
            p.re += v.norm_sqr() * weight / total;
        }
    }
    planner.plan_fft_inverse(n).process(&mut power);
    let scale = power[0].re.max(1.);
    (0..bins.len()).map(|i| power[i].re / scale).collect()
}

#[derive(Clone, Default)]
struct Pulse {
    // Bass, body, treble, their attacks over the beat, kick and backbeat.
    feature: [f32; 6],
    hit: [f32; 3],
}
fn aggregate(data: &[Band], origin: f64, period: f64) -> Vec<Pulse> {
    let mut beats = vec![Pulse::default(); ((data.len() as f64 - origin) / period).ceil() as usize];
    if beats.is_empty() {
        return beats;
    }
    for (i, b) in data.iter().enumerate() {
        let time = (i as f64 + 0.5 - origin) / period;
        if time < -0.04 {
            continue;
        }
        let j = (time + 0.04).floor() as usize;
        if let Some(beat) = beats.get_mut(j) {
            for k in 0..3 {
                beat.feature[k] += b.energy[k].powi(2);
                beat.feature[k + 3] += b.attack[k];
                let x = time - j as f64;
                if x < 0.16 {
                    beat.hit[k] += b.attack[k] * if x < 0.075 { 1. } else { 0.35 };
                }
            }
        }
    }
    for beat in &mut beats {
        for x in &mut beat.feature[..3] {
            *x = x.sqrt();
        }
    }
    // Relative strength is local to this recording, including quieter edits.
    for k in 0..9 {
        let pick = |b: &Pulse| if k < 6 { b.feature[k] } else { b.hit[k - 6] };
        let scale = (beats.iter().map(|b| pick(b).powi(2)).sum::<f32>() / beats.len() as f32)
            .sqrt()
            .max(1e-5);
        for b in &mut beats {
            let v = (pick(b) / scale).min(3.);
            if k < 6 {
                b.feature[k] = v;
            } else {
                b.hit[k - 6] = v;
            }
        }
    }
    beats
}

fn contrast(beats: &[Pulse], i: usize, width: usize) -> f32 {
    if i >= beats.len() {
        return 0.;
    }
    let avg = |slice: &[Pulse]| -> [f32; 6] {
        let mut a = [0.; 6];
        for b in slice {
            for (v, x) in a.iter_mut().zip(b.feature) {
                *v += x;
            }
        }
        a.map(|x| x / slice.len().max(1) as f32)
    };
    let a = avg(&beats[i.saturating_sub(width)..i]);
    let b = avg(&beats[i..(i + width).min(beats.len())]);
    a.into_iter()
        .zip(b)
        .map(|(l, r)| (l - r).powi(2))
        .sum::<f32>()
        .sqrt()
}
fn boundary(beats: &[Pulse], i: usize) -> f32 {
    if i >= beats.len() {
        return 0.;
    }
    let head = &beats[i];
    let hit = head.hit.iter().sum::<f32>();
    let change = contrast(beats, i, 4) + contrast(beats, i, 12);
    change * (0.25 + hit * 0.25)
}
fn choose<const N: usize>(v: [f32; N]) -> (usize, f32) {
    let mut best = 0;
    for i in 1..N {
        if v[i] > v[best] {
            best = i;
        }
    }
    let other = (0..N)
        .filter(|i| *i != best)
        .map(|i| v[i])
        .fold(f32::MIN, f32::max);
    (
        best,
        ((v[best] - other) / v[best].abs().max(0.001)).clamp(0., 1.),
    )
}
// A repeated accent one or two bars into a section can outweigh every
// individual phrase onset. Test that alternative against changes across
// four and eight bars, independent of the attack at the boundary.
fn earlier_phrase(beats: &[Pulse], strength: &mut [f32], phase: usize) -> Option<usize> {
    let first: [f32; 8] = strength.get(..8)?.try_into().ok()?;
    let (early, _) = choose(first);
    let offset = (phase + 8 - early) % 8;
    if !(1..=2).contains(&offset) || first[early] < 1. || strength.len() < 32 {
        return None;
    }
    let mut support = [0.; 8];
    let sustained: Vec<_> = (0..strength.len())
        .map(|bar| {
            let i = bar * 4;
            let change = contrast(beats, i, 16) + contrast(beats, i, 32);
            if bar > 0 && bar + 3 < strength.len() {
                support[bar % 8] += change.powi(2);
            }
            change
        })
        .collect();
    if choose(support).0 != early || support[early] <= support[phase % 8] * 1.25 {
        return None;
    }
    // Use the same evidence to rank candidates. Otherwise the late
    // accents still crowd out quieter section changes.
    // Keep the incomplete final bar out of the marker candidates.
    let complete = strength.len() - 1;
    for (hit, change) in strength[..complete].iter_mut().zip(sustained) {
        *hit = 0.3 * *hit + 0.6 * change;
    }
    Some((phase + 16 - offset) % 16)
}

struct PhraseGrid {
    strength: Vec<f32>,
    phase: usize,
    confidence: f32,
    pinned: bool,
    recurring: bool,
}

impl PhraseGrid {
    fn new(beats: &[Pulse], pinned: Option<usize>) -> Self {
        let bars = beats.len() / 4;
        let mut strength = vec![0.; bars];
        for (i, v) in strength.iter_mut().enumerate() {
            let at = i * 4;
            let hit = beats[at].hit.iter().sum::<f32>();
            let short = contrast(beats, at, 4);
            let broad = contrast(beats, at, 16);
            let near = bars.saturating_sub(i + 1);
            if near > 0 {
                *v = (short + 0.55 * broad) * (0.4 + 0.18 * hit);
            }
        }
        let mut weight = [0.; 16];
        for (i, v) in strength.iter().enumerate() {
            let w = v.powi(2);
            weight[i % 16] += w;
            weight[(i + 15) % 16] += 0.24 * w;
            weight[(i + 14) % 16] += 0.17 * w;
        }
        let votes: [f32; 16] = from_fn(|i| {
            weight[i]
                + 0.38 * weight[(i + 8) % 16]
                + 0.16 * (weight[(i + 4) % 16] + weight[(i + 12) % 16])
        });
        let (mut phase, confidence) = choose(votes);
        // Favour a start on the grid only on a close vote. An extra bar
        // or two in the intro can shift every later phrase together.
        if phase <= 2 && votes[0] > votes[phase] * 0.8 {
            phase = 0;
        }
        let earlier = if pinned.is_none() {
            earlier_phrase(beats, &mut strength, phase)
        } else {
            None
        };
        Self {
            strength,
            phase: pinned.or(earlier).unwrap_or(phase),
            confidence: if pinned.is_some() { 1. } else { confidence },
            pinned: pinned.is_some(),
            recurring: earlier.is_some(),
        }
    }

    /// Align a nearby accent to the phrase unless both votes are weak.
    fn anchor(&self, i: usize) -> usize {
        let span = if self.recurring { 8 } else { 16 };
        let offset = (i + 16 - self.phase) % span;
        if (1..=2).contains(&offset)
            && i >= offset
            && (self.confidence > 0.08 || self.strength[i - offset] > 0.75)
        {
            i - offset
        } else {
            i
        }
    }

    fn score(&self, i: usize, predicted: bool) -> f32 {
        let v = self.strength[i];
        let aligned = (i + 16 - self.phase) % 16;
        let boost = if predicted {
            1.48
        } else if aligned == 8 {
            1.25
        } else if aligned.is_multiple_of(4) {
            1.06
        } else {
            0.66
        };
        v * boost
            + if predicted && self.confidence > 0.06 {
                1.1
            } else if aligned == 8 && v > 0.58 {
                0.35
            } else {
                0.
            }
    }
}

fn bar_mean(beats: &[Pulse], from: usize, to: usize, feature: fn(&Pulse) -> f32) -> f32 {
    let v = &beats[(from * 4).min(beats.len())..(to * 4).min(beats.len())];
    v.iter().map(feature).sum::<f32>() / v.len().max(1) as f32
}

fn energy(beats: &[Pulse], from: usize, to: usize) -> f32 {
    bar_mean(beats, from, to, |b| b.feature[0] + 0.38 * b.feature[1])
}

// A short fill can look like a break followed by another drop.
// Compare the surrounding groove outside that two-bar window.
fn same_groove(beats: &[Pulse], i: usize) -> bool {
    if i < 5 || i + 5 > beats.len() / 4 {
        return false;
    }
    let before = energy(beats, i - 5, i - 2);
    let after = energy(beats, i + 2, i + 5);
    before.min(after) > 1.1 && (before - after).abs() < 0.24
}

// A loud build can hide the jump over the last two bars. Check for a low-end
// reset and sustained lift at the boundary even when a later accent is louder.
fn drop_after_build(beats: &[Pulse], anchor: usize) -> bool {
    let low = |from, to| bar_mean(beats, from, to, |b| b.feature[0]);
    let high = |from, to| bar_mean(beats, from, to, |b| b.feature[2]);
    anchor >= 12
        && anchor + 4 <= beats.len() / 4
        && energy(beats, anchor, anchor + 2) > 1.1
        && low(anchor - 1, anchor) < low(anchor, anchor + 4) * 0.66
        && energy(beats, anchor, anchor + 4) - energy(beats, anchor - 12, anchor - 4) > 0.36
        && high(anchor, anchor + 4) - high(anchor - 12, anchor - 4) > 0.2
}

/// The section and, for a delayed bass entry, its bar.
fn transition(
    beats: &[Pulse],
    i: usize,
    anchor: usize,
    predicted: bool,
) -> Option<(Kind, Option<usize>)> {
    if predicted && drop_after_build(beats, anchor) {
        return Some((Kind::Drop, None));
    }
    if same_groove(beats, i) {
        return predicted.then_some((Kind::Change, None));
    }
    let pre = energy(beats, i.saturating_sub(2), i);
    let after = energy(beats, i, i + 2);
    let kind = if anchor == 0 || i < 2 {
        Kind::Intro
    } else if after - pre > 0.36 && after > 1.1 {
        Kind::Drop
    } else if pre - after > 0.36 {
        Kind::Break
    } else {
        Kind::Change
    };
    let bass = (kind == Kind::Drop && i > anchor && energy(beats, anchor, i) < 1.1).then_some(i);
    Some((kind, bass))
}

fn phrases(
    beats: &[Pulse],
    grid: f64,
    step: f64,
    pinned_phase: Option<usize>,
) -> (usize, Vec<Suggestion>) {
    let phrases = PhraseGrid::new(beats, pinned_phase);
    let bars = phrases.strength.len();
    let at = |bar: usize| (grid + bar as f64 * 4. * step).round() as u64;
    let mut candidates = Vec::new();
    for i in 1..bars {
        let mut anchor = phrases.anchor(i);
        let predicted = (anchor + 16 - phrases.phase).is_multiple_of(16);
        let score = phrases.score(i, predicted);
        if phrases.strength[i] < 0.23 || score < 1.1 {
            continue;
        }
        let Some((kind, mut bass)) = transition(beats, i, anchor, predicted) else {
            continue;
        };
        // With no earlier change or DJ pin, the bass starts the phrase.
        if bass.is_some() && !phrases.pinned && phrases.strength[anchor] <= 0.75 {
            anchor = i;
            bass = None;
        }
        candidates.push((
            score,
            anchor,
            Suggestion {
                at: at(anchor),
                kind,
                bass_at: bass.map(at),
            },
        ));
    }
    candidates.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut chosen: Vec<(usize, Suggestion)> = Vec::new();
    for (_, bar, mark) in candidates {
        if chosen.iter().all(|(p, _)| bar.abs_diff(*p) >= 6) {
            chosen.push((bar, mark));
        }
        if chosen.len() >= bars.div_ceil(13).clamp(4, 12) {
            break;
        }
    }
    chosen.sort_by_key(|p| p.0);
    drop::recover(beats, &phrases, &mut chosen);
    (phrases.phase, chosen.into_iter().map(|p| p.1).collect())
}

fn envelope(peaks: &[[u8; 4]], stride: usize, frames: usize) -> Option<(Vec<Band>, f32)> {
    if !(1..=1200).contains(&stride)
        || !(256..=64000).contains(&peaks.len())
        || frames < 12 * HZ as usize
        || frames.div_ceil(stride) != peaks.len()
    {
        return None;
    }
    let dt = stride as f32 / HZ as f32;
    Some((measure(peaks, dt), dt))
}

/// Keep the independent estimate for comparison in the editor, but listen
/// for changes on the deck's accepted grid when it has one. An arbitrary
/// downbeat can be the anchor. With `phrase`, a phrase starts there.
pub fn cues_for_grid(
    peaks: &[[u8; 4]],
    stride: usize,
    frames: usize,
    marks: crate::Marks,
    phrase: bool,
) -> Option<Vec<Suggestion>> {
    marks.validate(frames).ok()?;
    let (data, _) = envelope(peaks, stride, frames)?;
    let step = beat(marks.bpm);
    let bar = 4. * step;
    // Aggregate the partial first beat too, without shifting later pulses.
    let bars = ((marks.grid + crate::Marks::OPENING_SLACK) / bar).floor() as usize;
    let origin = marks.grid - bars as f64 * bar;
    let phase = phrase.then_some(bars % 16);
    let pulses = aggregate(&data, origin / stride as f64, step / stride as f64);
    Some(phrases(&pulses, origin, step, phase).1)
}

/// Return no grid when a file has no usable pulse, or its waveform is too
/// coarse to resolve beat onsets. Do not extrapolate a short segment over hours.
pub fn detect(peaks: &[[u8; 4]], stride: usize, frames: usize) -> Option<Analysis> {
    let (data, dt) = envelope(peaks, stride, frames)?;
    let corr = periodicity(&data, dt);
    let tempo::Tempo {
        bpm,
        pulse,
        slower_pulse,
    } = rate(&corr, dt)?;
    let (grid, downbeat, recommended) = bar_at(peaks, stride, frames, &data, bpm, pulse)?;
    let step = beat(bpm);
    let agg = aggregate(&data, grid / stride as f64, step / stride as f64);
    let (phase, cues) = phrases(&agg, grid, step, None);
    // The tempo search can favor a fast pulse over a strong slower count.
    // Check the slower bar on its own onsets, using the same envelope.
    let three_two = if recommended && bpm >= 120. && slower_pulse >= 0.15_f32.max(0.85 * pulse) {
        bar_at(peaks, stride, frames, &data, bpm * 2. / 3., slower_pulse)
            .and_then(|slower| compare_bars(pulse, downbeat, slower))
    } else {
        None
    };
    Some(Analysis {
        bpm,
        grid: grid.round() as u64,
        recommended,
        pulse,
        downbeat,
        cues,
        odd: phase % 2 == 1,
        three_two,
    })
}

fn bar_at(
    peaks: &[[u8; 4]],
    stride: usize,
    frames: usize,
    data: &[Band],
    bpm: f64,
    pulse: f32,
) -> Option<(f64, f32, bool)> {
    let step = beat(bpm);
    let period = step / stride as f64;
    let (tick, strength) = phases(data, period, phase::opening_tick(peaks, stride, step));
    if strength < 0.2 {
        return None;
    }
    let start = phase::onset(tick, step);
    let beats = aggregate(data, start / stride as f64, period);
    let (offset, downbeat) = first_in_bar(&beats, start);
    // Resolve the downbeat before rounding small negative near-zero
    // offsets. At a track start with a clear transient the first detected
    // pulse may be just before frame zero.
    let mut grid = (start + offset as f64 * step).max(0.);
    if grid > 4. * step - 0.014 * HZ {
        grid = 0.;
    }
    // Agreement matters more than a single very strong snare or bass hit.
    // Compare beat phase across thirds, making the offset local to each
    // window. A loose intro may abstain. Never fit a live edit to this result.
    let recommended =
        frames >= 24 * HZ as usize && phase::confirmed(data, period, step, tick, pulse, downbeat);
    Some((grid, downbeat, recommended))
}

impl Analysis {
    pub fn grid_for(&self, mut marks: crate::Marks) -> crate::Marks {
        marks.bpm = self.bpm;
        marks.grid = self.grid as f64;
        marks
    }
    /// The grid for a track that has none, if it is sure. 87 and 174 count
    /// the same music. Keep the tag's count and the measured precision.
    /// Other simple ratios require independent confirmation of the tagged bar.
    pub fn grid_on(&self, e: &crate::Entry) -> Option<crate::Marks> {
        if !self.recommended || !e.takes_grid() {
            return None;
        }
        let mut found = self.grid_for(e.marks);
        if !e.tagged {
            return Some(found);
        }
        let tag = e.marks.bpm;
        let counts = |r: &f64| (self.bpm * r - tag).abs() <= 1.;
        if counts(&(2. / 3.)) {
            if let ThreeTwo::Slower { grid } = self.three_two? {
                found.grid = grid as f64;
                found.bpm = self.bpm * 2. / 3.;
            }
            return Some(found);
        }
        if [1.5, 0.75, 4. / 3., 0.8, 1.25].iter().any(counts) {
            return None;
        }
        let Some(ratio) = [1., 0.5, 2.].into_iter().find(counts) else {
            return Some(found);
        };
        found.bpm = self.bpm * ratio;
        found.grid = self.downbeat_for(found.bpm);
        Some(found)
    }
    fn downbeat_for(&self, bpm: f64) -> f64 {
        // One slow bar is two fast ones. Start with the one the phrases do.
        if bpm < self.bpm * 0.75 && self.odd {
            self.grid as f64 + 4. * beat(self.bpm)
        } else {
            self.grid as f64
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_triplet_pulse_needs_bar_evidence_before_settling_a_tag_conflict() {
        assert_eq!(
            compare_bars(0.32, 0.26, (8_000., 0.03, false)),
            Some(ThreeTwo::Faster)
        );
        assert_eq!(compare_bars(0.32, 0.26, (8_000., 0.09, false)), None);
        assert_eq!(compare_bars(0.32, 0.16, (8_000., 0.03, false)), None);
        assert_eq!(compare_bars(0.14, 0.26, (8_000., 0.03, false)), None);
        assert_eq!(
            compare_bars(0.32, 0.26, (8_000., 0.12, true)),
            Some(ThreeTwo::Slower { grid: 8_000 })
        );
    }

    #[test]
    fn the_phrase_starts_with_the_section_before_the_accent() {
        let mut pulses = vec![Pulse::default(); 64 * 4];
        for (i, pulse) in pulses.iter_mut().enumerate().skip(4) {
            let bar = i / 4;
            pulse.feature[0] = if (bar - 1) / 8 % 2 == 0 { 1.4 } else { 0.15 };
            if i % 4 == 0 && bar % 8 == 3 {
                pulse.hit[2] = 20.;
            }
        }
        let mut strength = vec![0.; 64];
        strength[1] = 2.;
        strength[3] = 1.;
        assert_eq!(earlier_phrase(&pulses, &mut strength, 3), Some(1));
        assert_eq!(strength[63], 0.);
        assert!(strength[9] > strength[11]);
        let pinned = PhraseGrid::new(&pulses, Some(3));
        assert_eq!(pinned.phase, 3);
        assert!(!pinned.recurring);
    }

    #[test]
    fn an_early_hit_without_repeated_section_changes_is_not_a_phrase_grid() {
        let pulses = vec![Pulse::default(); 64 * 4];
        let mut strength = vec![0.; 64];
        strength[1] = 2.;
        let original = strength.clone();
        assert_eq!(earlier_phrase(&pulses, &mut strength, 3), None);
        assert_eq!(strength, original);
    }

    #[test]
    fn a_loud_riser_can_mask_the_first_bar_of_a_sustained_drop() {
        let mut pulses = vec![Pulse::default(); 64 * 4];
        for (i, pulse) in pulses.iter_mut().enumerate() {
            let bar = i / 4;
            let (low, top) = match bar {
                12..=14 => (1.1, 0.8),
                15 => (0.55, 1.1),
                16..=47 => (1.15, 1.25),
                _ => (0.55, 0.8),
            };
            pulse.feature = [low, 1., top, 1., 1., 1.];
            if i % 4 == 0 {
                pulse.hit = [1.4, 0.8, 0.7];
            }
        }
        let cues = phrases(&pulses, 0., 100., None).1;
        assert!(
            cues.iter().any(|c| c.at == 6400 && c.kind == Kind::Drop),
            "{cues:?}"
        );
        assert!(cues.iter().any(|c| c.at == 19200 && c.kind == Kind::Break));
    }

    #[test]
    fn silence_before_the_first_kick_cannot_vote_for_an_unheard_downbeat() {
        // First kick at 425 ms. At 128 BPM the previous beat would be
        // at -43.75 ms, before any samples exist. A subtle accent on every
        // fourth kick should outweigh the empty space before the first one.
        let mut pattern = vec![Pulse::default(); 128];
        for (i, p) in pattern.iter_mut().enumerate() {
            p.hit[0] = if i % 4 == 0 { 0.82 } else { 0.8 };
        }
        let (first, confidence) = first_in_bar(&pattern, 0.425 * HZ);
        assert_eq!(first, 0);
        assert!(confidence < 0.075, "A near tie should still need review");
        let (_, opening) = first_in_bar(&pattern, 0.);
        assert!(opening > confidence);
    }
}
