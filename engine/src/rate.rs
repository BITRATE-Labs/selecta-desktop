//! One band-limited converter for file preparation and device callbacks.
//! Coefficients are prepared before playback. Every stereo pair reads the
//! same instant, even when an output follows a slightly different clock.
use crate::Stereo;
use std::f64::consts::PI;

pub(crate) struct Kernel {
    pub width: usize,
    pub phases: usize,
    weights: Vec<f32>,
}
impl Kernel {
    pub fn new(ratio: f64, phases: usize) -> Self {
        // Symmetric Blackman-windowed sinc. Expand the support when
        // downsampling to reject frequencies above the new Nyquist limit.
        let scale = ratio.max(1.);
        let radius = ((64. * scale).ceil() as usize).next_multiple_of(4);
        let width = 2 * radius;
        let cutoff = 0.95 / scale;
        let mut weights = Vec::with_capacity(width * (phases + 1));
        let mut row = Vec::with_capacity(width);
        for p in 0..=phases {
            let fraction = p as f64 / phases as f64;
            row.clear();
            for i in 0..width {
                let t = (i + 1) as f64 - radius as f64 - fraction;
                let x = PI * t * cutoff;
                let angle = PI * t / radius as f64;
                let window = 0.42 + 0.5 * angle.cos() + 0.08 * (2. * angle).cos();
                let sinc = if x == 0. { 1. } else { x.sin() / x };
                row.push(window * sinc);
            }
            let dc = row.iter().sum::<f64>();
            weights.extend(row.iter().map(|w| (w / dc) as f32));
        }
        Self {
            width,
            phases,
            weights,
        }
    }
    #[inline]
    pub fn at(&self, samples: &[Stereo], phase: f64) -> Stereo {
        let start = phase as usize * self.width;
        let bank = &self.weights[start..];
        let mut v = dot(samples, &bank[..self.width]);
        let part = phase.fract() as f32;
        if part > 0. {
            let w = dot(samples, &bank[self.width..2 * self.width]);
            for c in 0..2 {
                v[c] += (w[c] - v[c]) * part;
            }
        }
        v
    }
}

#[inline]
fn dot(samples: &[Stereo], taps: &[f32]) -> Stereo {
    // Independent short accumulators keep rounding error small and permit
    // vectorized multiply/add without changing the order of operations.
    debug_assert!(taps.len().is_multiple_of(8));
    debug_assert_eq!(taps.len(), samples.len());
    let mut sum = [[0.; 2]; 8];
    for (chunk, w) in samples
        .as_chunks::<8>()
        .0
        .iter()
        .zip(taps.as_chunks::<8>().0)
    {
        for i in 0..8 {
            sum[i][0] += chunk[i][0] * w[i];
            sum[i][1] += chunk[i][1] * w[i];
        }
    }
    reduce_taps(&sum)
}

// Keep the same pairwise rounding for a single stereo frame and a group
// of four output frames.
#[inline]
fn reduce_taps<const N: usize>(sum: &[[f32; N]; 8]) -> [f32; N] {
    std::array::from_fn(|k| {
        ((sum[0][k] + sum[1][k]) + (sum[2][k] + sum[3][k]))
            + ((sum[4][k] + sum[5][k]) + (sum[6][k] + sum[7][k]))
    })
}

/// Four neighboring 44.1 kHz file outputs share one vector of four
/// coefficients per tap. The 147/160 input clock repeats after 40 groups.
type Taps = [[f32; 4]; 128];
pub(crate) struct Groups44100(Vec<Taps>);

impl Groups44100 {
    pub(crate) fn new(rate: usize, kernel: &Kernel) -> Option<Self> {
        if rate != 44_100 || kernel.phases != 160 || kernel.width != 128 {
            return None;
        }
        let rows = kernel.weights.as_chunks::<128>().0;
        let groups = (0..40)
            .map(|group| {
                std::array::from_fn(|tap| {
                    std::array::from_fn(|i| rows[((group * 4 + i) * 147) % 160][tap])
                })
            })
            .collect();
        Some(Self(groups))
    }

    /// The four windows start at most three samples apart. The caller
    /// uses the ordinary filter for a short group or an unaligned start.
    #[inline]
    pub(crate) fn at(&self, planes: &[f32], offset: usize, frame: usize) -> Option<[Stereo; 4]> {
        debug_assert!(frame.is_multiple_of(4));
        let (left, right) = planes.split_at(planes.len() / 2);
        let group = frame / 4 % 40;
        let taps = &self.0[group];
        // Adding 147/160 advances one input unless the phase is below
        // 13/160. At most one pair repeats an input in a group of four.
        let apply = |input: &[f32; 131]| match (group * 4 * 147) % 160 {
            0..13 => four::<1>(input, taps),
            13..26 => four::<2>(input, taps),
            26..39 => four::<3>(input, taps),
            _ => four::<4>(input, taps),
        };
        let l = apply(left.get(offset..)?.first_chunk()?);
        let r = apply(right.get(offset..)?.first_chunk()?);
        Some(std::array::from_fn(|i| [l[i], r[i]]))
    }
}

// Each lane is an independent output. Preserve dot's eight accumulators
// and reduction order. REPEAT = 4 means all four input offsets differ.
#[inline]
fn four<const REPEAT: usize>(samples: &[f32; 131], taps: &Taps) -> [f32; 4] {
    let mut sum = [[0.; 4]; 8];
    for i in (0..128).step_by(8) {
        for j in 0..8 {
            for k in 0..4 {
                let offset = k - usize::from(k >= REPEAT);
                sum[j][k] += samples[i + j + offset] * taps[i + j][k];
            }
        }
    }
    reduce_taps(&sum)
}

/// Short, buffered analysis regions use the same compensated sinc filter
/// as a file load. Endpoint padding is outside the returned time axis.
pub fn offline(input: &[Stereo], from: u32, to: u32) -> Vec<Stereo> {
    if input.is_empty() || from == 0 || to == 0 {
        return vec![];
    }
    if from == to {
        return input.to_vec();
    }
    let count = (input.len() * to as usize + from as usize / 2) / from as usize;
    let kernel = Kernel::new(from as f64 / to as f64, 512);
    let mut padded = vec![[0.; 2]; kernel.width / 2 - 1];
    padded.extend_from_slice(input);
    padded.resize(input.len() + kernel.width, [0.; 2]);
    (0..count)
        .map(|i| {
            let pos = i * from as usize;
            let j = pos / to as usize;
            let phase = (pos % to as usize) as f64 * kernel.phases as f64 / to as f64;
            kernel.at(&padded[j..j + kernel.width], phase)
        })
        .collect()
}

/// A fixed-size, causal window for live devices. The loader compensates
/// for the filter delay using future samples. A live callback instead delays
/// the whole bus by one half-window. Equal rates bypass the filter in solo.
pub struct DeviceRate<const N: usize> {
    kernel: Kernel,
    ring: [Vec<Stereo>; N],
    head: usize,
    last: [Stereo; N],
    age: u8,
    equal: bool,
    active: bool,
}
impl<const N: usize> DeviceRate<N> {
    /// Build on the control thread. Never construct this in a callback.
    pub fn new(input: u32, output: u32) -> Self {
        let ratio = (input as f64 / output.max(1) as f64).clamp(1. / 48., 48.);
        let kernel = Kernel::new(ratio, 512);
        Self {
            ring: std::array::from_fn(|_| vec![[0.; 2]; 2 * kernel.width]),
            kernel,
            head: 0,
            last: [[0.; 2]; N],
            age: 0,
            equal: input == output,
            active: input != output,
        }
    }
    /// Stay on the filtered timeline while following the room, including
    /// moments of zero drift. Varying the delay mid-song would shift a beat.
    pub fn follow(&mut self, clock: bool) {
        let active = clock || !self.equal;
        if self.active != active {
            self.active = active;
            self.head = 0;
            self.age = 0;
            self.last = [[0.; 2]; N];
        }
    }
    pub fn delay(&self) -> usize {
        if self.active {
            self.kernel.width / 2
        } else {
            0
        }
    }
    pub fn push(&mut self, samples: [Stereo; N]) {
        self.last = samples;
        if !self.active {
            return;
        }
        let n = self.kernel.width;
        if self.age == 0 {
            // Extend the first sample over the missing left edge.
            for (ring, s) in self.ring.iter_mut().zip(samples) {
                ring.fill(s);
            }
            self.age = 1;
            return;
        }
        self.age = 2;
        // Duplicate the ring so each inner product has a contiguous span.
        for (ring, s) in self.ring.iter_mut().zip(samples) {
            ring[self.head] = s;
            ring[self.head + n] = s;
        }
        self.head += 1;
        if self.head == n {
            self.head = 0;
        }
    }
    #[inline]
    pub fn at(&self, fraction: f64) -> [Stereo; N] {
        if !self.active || self.age < 2 {
            return self.last;
        }
        let phase = fraction.clamp(0., 1.) * self.kernel.phases as f64;
        std::array::from_fn(|i| {
            self.kernel.at(
                &self.ring[i][self.head..self.head + self.kernel.width],
                phase,
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RATE;

    #[test]
    fn hardware_adapter_matches_one_clock_across_all_pairs() {
        for (device, follow, speed) in [
            (32000, false, 1.),
            (44100, false, 1.),
            (48000, false, 1.),
            (48000, true, 1.),
            (48000, true, 1.003),
            (48000, true, 0.997),
            (96000, false, 1.),
            (192000, false, 1.),
        ] {
            let mut filter = DeviceRate::<3>::new(RATE, device);
            filter.follow(follow);
            let delay = filter.delay();
            assert!(delay <= 96);
            assert_eq!(delay == 0, device == RATE && !follow);
            let step = RATE as f64 * speed / device as f64;
            let mut next = 0;
            let tone = |at: f64, hz: f64| (2. * PI * hz * at / RATE as f64).sin() as f32;
            let treble = if device == 32000 { 12000. } else { 19000. };
            for output in 0..12000 {
                let t = output as f64 * step;
                while (next as f64) <= t {
                    let s = next as f64;
                    filter.push([
                        [tone(s, 1000.), tone(s, treble)],
                        [0., 0.],
                        [tone(s, 19000.), tone(s, 1000.)],
                    ]);
                    next += 1;
                }
                let [main, booth, hp] = filter.at(t.fract());
                assert_eq!(booth, [0.; 2]);
                assert_eq!(main[0], hp[1]);
                if t > 2. * delay as f64 {
                    let pos = t - delay as f64;
                    let expected = if device == 32000 {
                        0.
                    } else {
                        tone(pos, 19000.)
                    };
                    for (v, want) in [
                        (main[0], tone(pos, 1000.)),
                        (main[1], tone(pos, treble)),
                        (hp[0], expected),
                    ] {
                        assert!(
                            (v - want).abs() < 0.001,
                            "{device} {follow} {speed} {output} {v} {want}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn device_delay_stays_fixed_until_leaving_the_room() {
        let mut r = DeviceRate::<1>::new(RATE, RATE);
        let frame = [[0.17, -0.5]];
        r.push(frame);
        assert_eq!(r.at(0.), frame);
        r.follow(true);
        let n = r.delay();
        assert_eq!(n, 64);
        for j in 0..3 * n {
            r.follow(true);
            r.push(if j == n { frame } else { [[0.; 2]] });
            let value = r.at(0.)[0][1];
            assert_eq!(value.abs() > 0.4, j == 2 * n);
        }
        r.follow(false);
        assert_eq!(r.at(0.), [[0.; 2]]);
        assert_eq!(r.delay(), 0);
    }
}
