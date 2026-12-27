//! Straight 4/4 analysis from the editor's bounded stereo energy envelope.
//! Run only on a worker. Detection uses no tags, cues or library identity.
//! Suggestions may also be measured against a DJ's chosen straight grid.
mod bounds;
use crate::{HZ, beat};
pub use bounds::{BpmRange, Measured};
use rustfft::{FftPlanner, num_complex::Complex32};
use serde::{Deserialize, Serialize};
use std::array::from_fn;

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

fn rate(corr: &[f32], dt: f32) -> Option<(f64, f32)> {
    let at = |lag: f32| {
        let i = lag as usize;
        if i + 1 >= corr.len() / 2 {
            0.
        } else {
            corr[i] + (lag - i as f32) * (corr[i + 1] - corr[i])
        }
    };
    let pulse = |bpm: f32| {
        let step = 60. / (dt * bpm);
        let mut score = 0.;
        let mut total = 0f32;
        for (multiple, w) in [
            (1., 2.),
            (2., 1.6),
            (4., 1.65),
            (8., 1.4),
            (16., 1.25),
            (32., 1.),
            (64., 0.9),
            (96., 0.55),
            (128., 0.7),
        ] {
            let lag = step * multiple;
            if lag >= corr.len() as f32 * 0.48 {
                continue;
            }
            score += at(lag) * w;
            total += w;
        }
        score / total.max(1.0_f32)
    };
    let mut best = (0., 0.);
    for hundredth in 8000..=20000 {
        let bpm = hundredth as f32 / 100.;
        let prior = if bpm < 98. {
            0.66
        } else if bpm < 112. {
            0.93
        } else if bpm > 188. {
            0.9
        } else {
            1.
        };
        let score = pulse(bpm) * prior;
        if score > best.1 {
            best = (bpm, score);
        }
    }
    if best.1 < 0.043 {
        return None;
    }
    let mut bpm = best.0;
    if bpm > 187. && pulse(bpm / 2.) > 0.8 * pulse(bpm) {
        bpm /= 2.;
    }
    if bpm <= 94. && pulse(2. * bpm) > pulse(bpm) * 0.47 {
        bpm *= 2.;
    }
    if (104.0..=123.0).contains(&bpm)
        && pulse(1.5 * bpm) > pulse(bpm) * 0.84
        && pulse(1.5 * bpm) > 0.15
    {
        bpm *= 1.5;
    }
    if (bpm.round() - bpm).abs() < 0.031 {
        bpm = bpm.round();
    }
    Some(((bpm as f64 * 100.).round() / 100., pulse(bpm)))
}

const RES: usize = 128;
type Profile = [[f32; 3]; RES * 4];
fn fold(data: &[Band], period: f64) -> Profile {
    let mut profile = [[0.; 3]; 4 * RES];
    for (i, b) in data.iter().enumerate() {
        let at = (i as f64 * RES as f64 / period).round() as usize % (RES * 4);
        for k in 0..3 {
            profile[at][k] += b.attack[k];
        }
    }
    for band in 0..3 {
        let mean = profile.iter().map(|e| e[band]).sum::<f32>() / profile.len() as f32;
        for row in &mut profile {
            row[band] = row[band] / mean.max(0.01) - 1.;
        }
    }
    profile
}
fn phases(data: &[Band], period: f64) -> (usize, f32) {
    let profile = fold(data, period);
    let at = |i: usize| {
        let p = profile[i % (4 * RES)];
        p[0] * 0.59 + p[1] * 0.31 + p[2] * 0.10
    };
    let smooth = |j: usize| {
        (0..4)
            .map(|i| {
                let n = (i + 4) * RES + j;
                (at(n - 3) + at(n + 3)) * 0.4
                    + (at(n - 2) + at(n + 2)) * 0.68
                    + (at(n - 1) + at(n + 1)) * 0.9
                    + at(n)
            })
            .sum::<f32>()
    };
    let mut best = (0, f32::MIN);
    for phase in 0..RES {
        let half = phase + RES / 2;
        // An open hat often repeats almost exactly halfway between kicks.
        // Prefer a bass transient at the beat while letting subdivisions vote.
        let x = smooth(phase) + 0.32 * smooth(half);
        if x > best.1 {
            best = (phase, x);
        }
    }
    (best.0, best.1 / 20.)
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
fn first_in_bar(beats: &[Pulse], start: f64) -> (usize, f32) {
    let mut scores = [0.; 4];
    let mut avg = [0.; 4];
    let mut layers = [0.; 64];
    for (i, b) in beats.iter().enumerate() {
        let n = i % 4;
        let kick = b.hit[0] + 0.4 * b.feature[0];
        let snare = b.hit[1] + 0.45 * b.hit[2];
        let edge = boundary(beats, i);
        avg[n] += kick + edge * 0.15;
        let local = contrast(beats, i, 1);
        let prominence = (edge - 0.3 * local).max(0.);
        layers[i % 64] += prominence.powi(2);
        scores[n] += kick + 0.24 * snare + 0.3 * edge * edge;
        scores[(n + 3) % 4] += 0.26 * snare;
        scores[(n + 1) % 4] += 0.26 * snare;
    }
    for i in 0..4 {
        scores[i] += 0.2 * avg[(i + 2) % 4];
    }
    for (i, s) in scores.iter_mut().enumerate() {
        let structural = layers[i..].iter().step_by(4).copied().fold(0., f32::max);
        *s += structural * 0.33;
    }
    let top = scores.into_iter().fold(0., f32::max);
    // Only the first observed pulse can establish that a cut opens on a beat.
    if start.abs() < 0.065 * HZ && beats[0].hit.iter().sum::<f32>() > 0.25 {
        scores[0] += top * 0.065;
    }
    choose(scores)
}

fn phrases(
    beats: &[Pulse],
    grid: f64,
    step: f64,
    pinned_phase: Option<usize>,
) -> (usize, Vec<Suggestion>) {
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
    if phase <= 2 && votes[0] > votes[phase] * 0.58 {
        phase = 0;
    }
    // A chosen first phrase has the same weight for every bar.
    // A change just off that line is still eligible as a separate cue.
    let (phase, confidence) = pinned_phase.map_or((phase, confidence), |p| (p, 1.));
    let energy = |from: usize, to: usize| {
        let v = &beats[(from * 4).min(beats.len())..(to * 4).min(beats.len())];
        v.iter()
            .map(|b| b.feature[0] + 0.38 * b.feature[1])
            .sum::<f32>()
            / v.len().max(1) as f32
    };
    let mut candidates = Vec::new();
    for (i, &v) in strength.iter().enumerate() {
        let aligned = (i + 16 - phase) % 16;
        let mut anchor = i;
        if (1..=2).contains(&aligned)
            && i >= aligned
            && (confidence > 0.08 || strength[i - aligned] > 0.75)
        {
            anchor = i - aligned;
        }
        let boost = if (anchor + 16 - phase) % 16 == 0 {
            1.48
        } else if aligned == 8 {
            1.25
        } else if aligned % 4 == 0 {
            1.06
        } else {
            0.66
        };
        let predicted = (anchor + 16 - phase) % 16 == 0;
        let score = v * boost
            + if predicted && confidence > 0.06 {
                1.1
            } else if aligned == 8 && v > 0.58 {
                0.35
            } else {
                0.
            };
        if v < 0.23 || score < 1.1 || i == 0 {
            continue;
        }
        let pre = energy(i.saturating_sub(2), i);
        let after = energy(i, i + 2);
        // A short fill can look like a break followed by another drop.
        // Compare the surrounding groove outside that two-bar window.
        // A sustained change still gets its own boundary, even off phase.
        let same_groove = i >= 5 && i + 5 <= bars && {
            let before_fill = energy(i - 5, i - 2);
            let after_fill = energy(i + 2, i + 5);
            before_fill.min(after_fill) > 1.1 && (before_fill - after_fill).abs() < 0.24
        };
        // A tonal change alone should not restart the phrase halfway through.
        if same_groove && !predicted {
            continue;
        }
        let kind = if same_groove {
            Kind::Change
        } else if anchor == 0 || i < 2 {
            Kind::Intro
        } else if after - pre > 0.36 && after > 1.1 {
            Kind::Drop
        } else if pre - after > 0.36 {
            Kind::Break
        } else {
            Kind::Change
        };
        let at = |bar: usize| (grid + bar as f64 * 4. * step).round() as u64;
        let bass_at = (kind == Kind::Drop && i > anchor).then(|| at(i));
        candidates.push((
            score,
            anchor,
            Suggestion {
                at: at(anchor),
                kind,
                bass_at,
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
    (phase, chosen.into_iter().map(|p| p.1).collect())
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
    let (bpm, pulse) = rate(&corr, dt)?;
    let step = beat(bpm);
    let period = step / stride as f64;
    let (tick, strength) = phases(&data, period);
    if strength < 0.2 {
        return None;
    }
    let start = tick as f64 / RES as f64 * step - 0.006 * HZ;
    let beats = aggregate(&data, start / stride as f64, period);
    let (offset, downbeat) = first_in_bar(&beats, start);
    // Resolve the downbeat before rounding small negative near-zero
    // offsets. At a track start with a clear transient the first detected
    // pulse may be just before frame zero.
    let mut grid = (start + offset as f64 * step).max(0.);
    if grid > 4. * step - 0.014 * HZ {
        grid = 0.;
    }
    let agg = aggregate(&data, grid / stride as f64, period);
    let (phase, cues) = phrases(&agg, grid, step, None);
    // Agreement matters more than a single very strong snare or bass hit.
    // Compare beat phase across thirds, making the offset local to each
    // window. A loose intro may abstain. Never fit a live edit to this result.
    let size = data.len() / 3;
    let agreement = (0..3)
        .filter(|i| {
            let at = *i * size;
            let (x, s) = phases(&data[at..at + size], period);
            let delta = at as f64 / period + (x as f64 - tick as f64) / RES as f64;
            s >= 0.2 && (delta - delta.round()).abs() * step < 0.020 * HZ
        })
        .count();
    let recommended =
        agreement >= 2 && downbeat > 0.075 && pulse >= 0.13 && frames >= 24 * HZ as usize;
    Some(Analysis {
        bpm,
        grid: grid.round() as u64,
        recommended,
        pulse,
        downbeat,
        cues,
        odd: phase % 2 == 1,
    })
}

impl Analysis {
    pub fn grid_for(&self, mut marks: crate::Marks) -> crate::Marks {
        marks.bpm = self.bpm;
        marks.grid = self.grid as f64;
        marks
    }
    /// The grid for a track that has none, if it is sure. 87 and 174 count
    /// the same music: a tag keeps its count, and its number unless that
    /// drifts away from the beat. A tag in a simple ratio to the measured
    /// tempo leaves the question open: no grid. Any other tag is wrong.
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
        if [2. / 3., 1.5, 0.75, 4. / 3., 0.8, 1.25].iter().any(counts) {
            return None;
        }
        let Some(ratio) = [1., 0.5, 2.].into_iter().find(counts) else {
            return Some(found);
        };
        found.bpm = self.bpm * ratio;
        if (found.bpm - tag).abs() < 0.031 {
            found.bpm = tag;
        }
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
