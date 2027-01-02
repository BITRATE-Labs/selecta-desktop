//! Reconstruct the locked notes and subtract their original contribution
//! from the source. The residual uses normal-rate stereo grains in current
//! sets and the original resampler when reopening format 4 recordings.
use super::*;

/// Consecutive transforms usually share seven eighths of their source.
/// Reuse those exact split samples, never a mixture across a new edit
/// or a change in which prepared regions are audible.
#[derive(Clone)]
pub(super) struct PartWindow {
    previous: Option<(Id, Option<detail::Span>, usize)>,
    data: Vec<parts::Estimate>,
}
impl PartWindow {
    pub(super) fn new(size: usize) -> Self {
        Self {
            previous: None,
            data: vec![parts::Estimate::default(); size],
        }
    }
    pub(super) fn clear(&mut self) {
        self.previous = None;
    }
    pub(super) fn read(
        &mut self,
        clip: &Clip,
        reader: &mut parts::Reader,
        origin: usize,
    ) -> &[parts::Estimate] {
        let skip = self
            .previous
            .filter(|(id, detail, _)| *id == clip.id && *detail == reader.detail)
            .and_then(|(_, _, last)| origin.checked_sub(last))
            .unwrap_or(self.data.len())
            .min(self.data.len());
        self.data.copy_within(skip.., 0);
        let len = self.data.len();
        for (i, sample) in self.data.iter_mut().enumerate().skip(len - skip) {
            *sample = reader.sample(clip, (origin + i) as f64);
        }
        self.previous = Some((clip.id, reader.detail, origin));
        &self.data
    }
}

/// A very short attack halfway between two output samples can lose
/// several dB even under ideal interpolation. Centre the largest sharp
/// edge on the closest sample, easing back to the exact source clock
/// within 1.33 ms. The deck position and sustained notes never move.
#[derive(Clone, Copy, Default)]
pub(super) struct Edge {
    position: f64,
    pub(super) attack: Option<usize>,
    shift: f64,
}
impl Edge {
    const RADIUS: usize = 64;
    pub(super) fn find(clip: &Clip, position: f64, speed: f64, hop: usize) -> Self {
        let guard = if hop == H {
            // Include the furthest normal-speed grain on a slowed deck.
            ((1. - speed).max(0.) * hop as f64).ceil() as usize + grain::SEEK + Self::RADIUS
        } else {
            Self::RADIUS
        };
        let start = (position as usize).saturating_sub(guard);
        let end = (position + hop as f64 * speed) as usize + guard;
        let mut last = clip.frame(start.saturating_sub(1));
        let (mut peak, mut energy, mut at) = (0., 0., start);
        for i in start..end {
            let s = clip.frame(i);
            let d = (s[0] - last[0]).powi(2) + (s[1] - last[1]).powi(2);
            energy += d;
            if d > peak {
                peak = d;
                at = i;
            }
            last = s;
        }
        if peak < 1e-7 || peak * ((end - start) as f32) < 32. * energy {
            return Self::default();
        }
        let distance = at as f64 - position;
        Self {
            position: at as f64,
            attack: Some(at),
            shift: distance - (distance / speed).round() * speed,
        }
    }
    #[inline]
    fn apply(self, pos: f64) -> f64 {
        let w = (1. - (pos - self.position).abs() / Self::RADIUS as f64).max(0.);
        (pos + self.shift * (w * w * (3. - 2. * w))).max(0.)
    }
}

#[derive(Clone, Copy, Default)]
struct Frame {
    source: usize,
    sum: Stereo,
    weight: f32,
    normalization: f32,
}

const HISTORY: usize = N * 2;
#[derive(Clone)]
pub(super) struct Layer {
    input: Vec<Frame>,
    output: Vec<Frame>,
}
impl Layer {
    pub(super) fn new(size: usize) -> Self {
        Self {
            input: vec![Frame::default(); HISTORY],
            output: vec![Frame::default(); size],
        }
    }
    pub(super) fn copy_from(&mut self, other: &Self) {
        self.input.copy_from_slice(&other.input);
        self.output.copy_from_slice(&other.output);
    }
    pub(super) fn clear(&mut self) {
        self.input.fill(Frame::default());
        self.output.fill(Frame::default());
    }
    #[inline]
    pub(super) fn add(
        &mut self,
        plan: &Plan,
        origin: usize,
        shifted: &[C],
        unshifted: &[C],
        cursor: (usize, usize),
    ) {
        let (mut ring, skip) = cursor;
        for n in 0..plan.size {
            let index = origin + n;
            let w = plan.window[n];
            let a = &mut self.input[index % HISTORY];
            if a.source != index {
                *a = Frame {
                    source: index,
                    ..Default::default()
                };
            }
            a.sum[0] += unshifted[n].re * (w / plan.size as f32);
            a.sum[1] += unshifted[n].im * (w / plan.size as f32);
            a.weight += w * w;
            // Each input frame can contribute to 48 output taps before
            // the next window is added. Normalize once for all of them.
            a.normalization = 1. / a.weight.max(0.015);
            if n >= skip {
                let b = &mut self.output[ring];
                b.sum[0] += shifted[n].re * (w / plan.size as f32);
                b.sum[1] += shifted[n].im * (w / plan.size as f32);
                b.weight += w * w;
                // Only the audible suffix advances the output ring after a seek.
                ring += 1;
                if ring == plan.size {
                    ring = 0;
                }
            }
        }
    }
    #[inline]
    pub(super) fn at(&self, i: usize) -> Stereo {
        let frame = self.input[i % HISTORY];
        if frame.source != i || frame.weight < 0.00001 {
            return [0.; 2];
        }
        let w = frame.normalization;
        [frame.sum[0] * w, frame.sum[1] * w]
    }
    #[inline]
    pub(super) fn read(
        &self,
        ring: usize,
        pos: f64,
        speed: f64,
        resample: &mut resample::Reader,
        clip: Option<&Clip>,
    ) -> Stereo {
        let b = self.output[ring];
        let gain = 1. / b.weight.max(0.015);
        let ramp = (b.weight * gain).min(1.);
        let rest = if let Some(clip) = clip {
            if pos == 0. {
                return clip.frame(0);
            }
            resample.interpolate(pos, speed, |i| {
                let i = i.min(clip.frames() - 1);
                let x = clip.frame(i);
                let y = self.at(i);
                [x[0] - y[0] * ramp, x[1] - y[1] * ramp]
            })
        } else {
            let y = resample.interpolate(pos, speed, |i| self.at(i));
            [-y[0] * ramp, -y[1] * ramp]
        };
        [rest[0] + b.sum[0] * gain, rest[1] + b.sum[1] * gain]
    }
    pub(super) fn consume(&mut self, i: usize) {
        self.output[i] = Frame::default();
    }
}

impl Synth {
    pub(super) fn harmonic_window(&mut self, head: Head, channel: usize, skip: usize) {
        let bins = match channel {
            0 => &self.bins,
            1 => &self.drums,
            2 => &self.vocals,
            _ => &self.bass,
        };
        for (k, &bin) in bins.iter().enumerate() {
            let turn = self.rotation[k];
            self.work[k] = bin * turn;
            self.in_phase[k] = if turn == C::default() {
                C::default()
            } else {
                bin
            };
        }
        for data in [&mut self.work, &mut self.in_phase] {
            self.plan
                .inverse
                .process_with_scratch(data, &mut self.scratch);
        }
        self.layers[channel].add(
            self.plan,
            head.start as usize,
            &self.work,
            &self.in_phase,
            (self.ring, skip),
        );
    }

    pub(super) fn combined(
        &self,
        clip: &Clip,
        position: f64,
        speed: f64,
        i: usize,
        sampler: &mut resample::Reader,
        reader: &mut parts::Reader,
    ) -> (Stereo, parts::Estimate) {
        if let Some(grain) = self.grain {
            let taps = grain.taps(i);
            let mix = |layer: &Layer, raw: [Stereo; 2]| {
                let b = layer.output[i];
                let norm = 1. / b.weight.max(0.015);
                let ramp = (b.weight * norm).min(1.);
                let mut y = [b.sum[0] * norm, b.sum[1] * norm];
                for ((j, weight), x) in taps.into_iter().zip(raw) {
                    let h = layer.at(j);
                    for ch in 0..2 {
                        y[ch] += weight * (x[ch] - ramp * h[ch]);
                    }
                }
                y
            };
            let dry = mix(&self.layers[0], taps.map(|(j, _)| clip.frame(j)));
            let mut parts = parts::Estimate::default();
            if self.parts_on {
                let pair = taps.map(|(j, _)| reader.sample(clip, j as f64));
                parts.drums = mix(&self.layers[1], pair.map(|x| x.drums));
                parts.vocal = mix(&self.layers[2], pair.map(|x| x.vocal));
                parts.bass = mix(&self.layers[3], pair.map(|x| x.bass));
            }
            return (dry, parts);
        }
        let position = if position == 0. {
            position
        } else {
            self.edge.apply(position)
        };
        let dry = self.layers[0].read(i, position, speed, sampler, Some(clip));
        let mut parts = parts::Estimate::default();
        if self.parts_on {
            parts = reader.sample(clip, position);
            let drums = self.layers[1].read(i, position, speed, sampler, None);
            let vocals = self.layers[2].read(i, position, speed, sampler, None);
            let bass = self.layers[3].read(i, position, speed, sampler, None);
            for k in 0..2 {
                parts.drums[k] += drums[k];
                parts.vocal[k] += vocals[k];
                parts.bass[k] += bass[k];
            }
        }
        (dry, parts)
    }
}
