//! Keep the unpitched part of a break on a single, uninterrupted playhead.
//! The normal phase vocoder would overlap eight different pieces of a
//! cymbal tail or a snare. Instead, subtract only the sustained partials
//! from the original on its own clock. Add those partials back on the
//! pitch-locked clock. A shared mask and phase keep left and right together.
use super::*;

/// Consecutive transforms usually share seven eighths of their source.
/// Reuse those exact split samples, never a mixture across a new edit
/// or a change in which prepared regions are audible.
pub(super) struct PartWindow {
    previous: Option<(Id, Option<detail::Span>, usize)>,
    data: Vec<parts::Estimate>,
}
impl Default for PartWindow {
    fn default() -> Self {
        Self {
            previous: None,
            data: vec![parts::Estimate::default(); N],
        }
    }
}
impl PartWindow {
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
            .unwrap_or(N)
            .min(N);
        self.data.copy_within(skip.., 0);
        for (i, sample) in self.data.iter_mut().enumerate().skip(N - skip) {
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
    shift: f64,
}
impl Edge {
    const RADIUS: usize = 64;
    pub(super) fn find(clip: &Clip, position: f64, speed: f64) -> Self {
        let start = (position as usize).saturating_sub(Self::RADIUS);
        let end = (position + H as f64 * speed) as usize + Self::RADIUS;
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
impl Default for Layer {
    fn default() -> Self {
        Self {
            input: vec![Frame::default(); HISTORY],
            output: vec![Frame::default(); N],
        }
    }
}
impl Layer {
    pub(super) fn copy_from(&mut self, other: &Self) {
        self.input.copy_from_slice(&other.input);
        self.output.copy_from_slice(&other.output);
    }
    pub(super) fn clear(&mut self) {
        self.input.fill(Frame::default());
        self.output.fill(Frame::default());
    }
    pub(super) fn add(
        &mut self,
        plan: &Plan,
        origin: usize,
        shifted: &[C],
        unshifted: &[C],
        cursor: (usize, usize),
    ) {
        let (ring, skip) = cursor;
        for n in 0..N {
            let index = origin + n;
            let w = plan.window[n];
            let a = &mut self.input[index % HISTORY];
            if a.source != index {
                *a = Frame {
                    source: index,
                    ..Default::default()
                };
            }
            a.sum[0] += unshifted[n].re * (w / N as f32);
            a.sum[1] += unshifted[n].im * (w / N as f32);
            a.weight += w * w;
            // Each input frame can contribute to 48 output taps before
            // the next window is added. Normalize once for all of them.
            a.normalization = 1. / a.weight.max(0.015);
            if n >= skip {
                let b = &mut self.output[(ring + n - skip) % N];
                b.sum[0] += shifted[n].re * (w / N as f32);
                b.sum[1] += shifted[n].im * (w / N as f32);
                b.weight += w * w;
            }
        }
    }
    #[inline]
    fn at(&self, i: usize) -> Stereo {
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
            _ => &self.vocals,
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
            for k in 0..2 {
                parts.drums[k] += drums[k];
                parts.vocal[k] += vocals[k];
            }
        }
        (dry, parts)
    }
}
