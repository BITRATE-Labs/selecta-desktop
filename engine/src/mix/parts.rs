//! Deterministic, on-demand separation for a local stereo edit. Analyze a
//! small neighbourhood of the *source* position so a scratch, loop, or seek
//! hears the same split in either direction. No latency, file writes, model,
//! or allocation on the render path. These are estimates, with audible bleed.
use super::*;
use rustfft::{Fft, FftPlanner, num_complex::Complex32 as C};
use std::{f32::consts::PI, sync::OnceLock};

pub const DRUMS: u8 = 1;
pub const VOCAL: u8 = 2;
pub const INST: u8 = 4;
// Legacy recordings and three-button controllers use INST for the pair.
// Only a split pair needs a new wire value. Expand before set operations.
pub const BASS: u8 = 8;
pub const OTHER: u8 = 16;
pub fn valid(mask: u8) -> bool {
    matches!(mask,0..=11 | 16..=19)
}
pub fn expand(mask: u8) -> u8 {
    if mask & INST != 0 {
        (mask & !INST) | BASS | OTHER
    } else {
        mask
    }
}
pub fn pack(mask: u8) -> u8 {
    if mask & (BASS | OTHER) == (BASS | OTHER) {
        (mask & !(BASS | OTHER)) | INST
    } else {
        mask
    }
}
pub fn toggle(mask: u8, button: u8) -> u8 {
    let active = expand(mask);
    let group = expand(button);
    pack(if active & group != 0 {
        active & !group
    } else {
        active | group
    })
}
pub fn overlaps(a: u8, b: u8) -> bool {
    expand(a) & expand(b) != 0
}
pub const ALL: u8 = DRUMS | VOCAL | INST;
pub fn all() -> u8 {
    ALL
}
pub fn full(bits: &u8) -> bool {
    *bits == ALL
}

const N: usize = 2048;
const HOP: usize = N / 4;
const HALF: usize = N / 2;
const BINS: usize = HALF + 1;
const RADIUS: usize = 3;
const BAND: usize = 2 * RADIUS + 1;
const NEAR: [i64; 7] = [-9, -5, -2, 0, 2, 5, 9];
// Two overlapping time-stretch read heads can be several hops apart.
const SPECTRA: usize = 41;
const TILES: usize = 23;

struct Plan {
    forward: Arc<dyn Fft<f32>>,
    inverse: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    register: Vec<f32>,
}
impl Plan {
    fn get() -> &'static Self {
        static PLAN: OnceLock<Plan> = OnceLock::new();
        PLAN.get_or_init(|| {
            let mut planner = FftPlanner::new();
            Plan {
                forward: planner.plan_fft_forward(N),
                inverse: planner.plan_fft_inverse(N),
                window: (0..N)
                    .map(|n| (PI * (n as f32 + 0.5) / N as f32).sin().powi(2))
                    .collect(),
                // Every analysis frame uses the same vocal frequency range.
                register: (0..BINS)
                    .map(|k| {
                        let hz = k as f32 * (RATE as f32 / N as f32);
                        ((hz - 83.) / 105.).clamp(0., 1.) * ((9200. - hz) / 5000.).clamp(0., 1.)
                    })
                    .collect(),
            }
        })
    }
}

// One complex transform encodes both stereo channels. The symmetric gain in
// each bin retains their relative phase. The instrument estimate is the exact
// residual in the time domain, including the bass and wide stereo material.
#[derive(Clone)]
struct Spectrum {
    number: i64,
    bins: Vec<C>,
    // Duplicate edge bins once per spectrum so each seven-bin median
    // reads a contiguous window, including at DC and the Nyquist limit.
    power: Vec<f32>,
}
impl Default for Spectrum {
    fn default() -> Self {
        Self {
            number: i64::MIN,
            bins: vec![C::default(); N],
            power: vec![0.; BINS + 2 * RADIUS],
        }
    }
}
impl Spectrum {
    fn fill(&mut self, plan: &Plan, number: i64, input: &Clip, scratch: &mut [C]) {
        if self.number == number {
            return;
        }
        self.number = number;
        let start = number * HOP as i64;
        for (j, z) in self.bins.iter_mut().enumerate() {
            let [l, r] = input.frame((start + j as i64) as usize);
            *z = C::new(l, r) * plan.window[j];
        }
        plan.forward.process_with_scratch(&mut self.bins, scratch);
        let (low, rest) = self.power.split_at_mut(RADIUS);
        let (power, high) = rest.split_at_mut(BINS);
        for (k, p) in power.iter_mut().enumerate() {
            *p = self.bins[k].norm_sqr() + self.bins[(N - k) % N].norm_sqr();
        }
        low.fill(power[0]);
        high.fill(power[HALF]);
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Estimate {
    pub(super) drums: Stereo,
    pub(super) vocal: Stereo,
    pub(super) bass: Stereo,
}
impl Estimate {
    pub(super) fn accumulate(&mut self, value: Self, scale: f32) {
        for k in 0..2 {
            self.drums[k] += value.drums[k] * scale;
            self.vocal[k] += value.vocal[k] * scale;
            self.bass[k] += value.bass[k] * scale;
        }
    }
    fn add(&mut self, value: Self) {
        for k in 0..2 {
            self.drums[k] += value.drums[k];
            self.vocal[k] += value.vocal[k];
            self.bass[k] += value.bass[k];
        }
    }
    pub fn blend(self, b: Self, w: f32) -> Self {
        let lerp = |a: Stereo, b: Stereo| std::array::from_fn(|k| a[k] + (b[k] - a[k]) * w);
        Self {
            drums: lerp(self.drums, b.drums),
            vocal: lerp(self.vocal, b.vocal),
            bass: lerp(self.bass, b.bass),
        }
    }
    pub fn select(self, dry: Stereo, bits: u8) -> Stereo {
        match bits {
            0 => [0.; 2],
            DRUMS => self.drums,
            VOCAL => self.vocal,
            INST => std::array::from_fn(|k| dry[k] - self.drums[k] - self.vocal[k]),
            3 => std::array::from_fn(|k| self.drums[k] + self.vocal[k]),
            5 => std::array::from_fn(|k| dry[k] - self.vocal[k]),
            6 => std::array::from_fn(|k| dry[k] - self.drums[k]),
            ALL => dry,
            _ => {
                let base = self.select(dry, bits & (DRUMS | VOCAL));
                std::array::from_fn(|k| {
                    base[k]
                        + if bits & BASS != 0 {
                            self.bass[k]
                        } else {
                            dry[k] - self.drums[k] - self.vocal[k] - self.bass[k]
                        }
                })
            }
        }
    }
}
#[derive(Clone)]
struct Tile {
    number: i64,
    data: Vec<Estimate>,
}
impl Default for Tile {
    fn default() -> Self {
        Self {
            number: i64::MIN,
            data: vec![Estimate::default(); N],
        }
    }
}

#[derive(Clone)]
pub(super) struct Reader {
    plan: &'static Plan,
    pub(super) detail: Option<detail::Span>,
    switching: Option<(Option<detail::Span>, usize)>,
    id: Id,
    bins: Vec<Spectrum>,
    tiles: Vec<Tile>,
    scratch: Vec<C>,
    drums: Vec<C>,
    vocal: Vec<C>,
    index: i64,
    chunk: Vec<Estimate>,
    last_index: i64,
    last_chunk: Vec<Estimate>,
}
impl Default for Reader {
    fn default() -> Self {
        let plan = Plan::get();
        let temp = plan
            .forward
            .get_inplace_scratch_len()
            .max(plan.inverse.get_inplace_scratch_len());
        Self {
            plan,
            detail: None,
            switching: None,
            id: Id::default(),
            bins: (0..SPECTRA).map(|_| Spectrum::default()).collect(),
            tiles: (0..TILES).map(|_| Tile::default()).collect(),
            scratch: vec![C::default(); temp],
            drums: vec![C::default(); N],
            vocal: vec![C::default(); N],
            index: i64::MIN,
            chunk: vec![Estimate::default(); HOP + 1],
            last_index: i64::MIN,
            last_chunk: vec![Estimate::default(); HOP + 1],
        }
    }
}

fn median(power: [f32; 7]) -> f32 {
    // FFT power is nonnegative, so unsigned IEEE bits have exactly the
    // same order. Compare ranks without a floating-point NaN check at
    // every step. Keep float min/max behavior for nonnumeric input.
    let ranks = power.map(f32::to_bits);
    if ranks.iter().any(|&rank| rank > f32::INFINITY.to_bits()) {
        return middle(power, |a, b| (a.min(b), a.max(b)));
    }
    f32::from_bits(middle(ranks, |a, b| (a.min(b), a.max(b))))
}

#[inline]
fn middle<T: Copy>(mut values: [T; 7], ordered: impl Fn(T, T) -> (T, T)) -> T {
    for i in 1..7 {
        for j in (1..=i).rev() {
            (values[j - 1], values[j]) = ordered(values[j - 1], values[j]);
        }
    }
    values[3]
}

impl Reader {
    fn tile(&mut self, number: i64, input: &Clip) -> usize {
        let slot = number.rem_euclid(TILES as i64) as usize;
        let tile = &mut self.tiles[slot];
        if tile.number == number {
            return slot;
        }
        let ids = NEAR.map(|d| {
            let n = number + d;
            let i = n.rem_euclid(SPECTRA as i64) as usize;
            self.bins[i].fill(self.plan, n, input, &mut self.scratch);
            i
        });
        let mid = &self.bins[ids[3]];
        let near = ids.map(|i| &self.bins[i].power[RADIUS..RADIUS + BINS]);
        for (k, &band) in mid.power.array_windows::<BAND>().enumerate() {
            let mirror = (N - k) % N;
            let a = mid.bins[k];
            let b = mid.bins[mirror];
            let power = band[RADIUS];
            // Time-stable narrow peaks are harmonic. Broadband vertical
            // ridges with a sudden rise in energy belong to percussion.
            let steady = median(near.map(|power| power[k]));
            let wide = median(band);
            let transient = ((power - steady * 1.18) / (power + 1e-12)).clamp(0., 1.);
            let broadband = wide / (wide + steady * 1.6 + 1e-12);
            let drum = (transient * (0.42 + 0.58 * broadband) + 0.28 * broadband).clamp(0., 1.);
            // L+R and L-R from a complex stereo FFT. A centre-panned
            // harmonic in the voice register gets the highest vocal weight.
            let left = a + b.conj();
            let right = C::new((a - b.conj()).im, -(a - b.conj()).re);
            let common = (left + right).norm_sqr();
            let side = (left - right).norm_sqr();
            let centre = common / (common + 6. * side + 1e-12);
            let voice = (1. - drum) * centre * self.plan.register[k] * (1. - 0.58 * broadband);
            self.drums[k] = a * drum;
            self.drums[mirror] = b * drum;
            self.vocal[k] = a * voice;
            self.vocal[mirror] = b * voice;
        }
        self.plan
            .inverse
            .process_with_scratch(&mut self.drums, &mut self.scratch);
        self.plan
            .inverse
            .process_with_scratch(&mut self.vocal, &mut self.scratch);
        for (k, v) in tile.data.iter_mut().enumerate() {
            // Four Hann analysis/synthesis overlaps sum to 1.5.
            let w = self.plan.window[k] / (1.5 * N as f32);
            let drum = self.drums[k] * w;
            let voice = self.vocal[k] * w;
            *v = Estimate {
                drums: [drum.re, drum.im],
                vocal: [voice.re, voice.im],
                bass: [0.; 2],
            };
        }
        tile.number = number;
        slot
    }
    fn chunk_at(&mut self, number: i64, clip: &Clip) {
        if self.id != clip.id {
            for t in &mut self.tiles {
                t.number = i64::MIN
            }
            for s in &mut self.bins {
                s.number = i64::MIN
            }
            self.id = clip.id;
            self.index = i64::MIN;
            self.last_index = i64::MIN;
        }
        std::mem::swap(&mut self.chunk, &mut self.last_chunk);
        std::mem::swap(&mut self.index, &mut self.last_index);
        if self.index == number {
            return;
        }
        self.index = number;
        self.chunk.fill(Estimate::default());
        for offset in 0..4 {
            let slot = self.tile(number - offset as i64, clip);
            let a = &self.tiles[slot].data[offset * HOP..];
            for (out, s) in self.chunk.iter_mut().zip(a) {
                out.add(*s)
            }
        }
        // The next hop starts with a nonzero half-sample window. Use the
        // complete next frame for fractional interpolation across that edge.
        let next = self.tile(number + 1, clip);
        self.chunk[HOP].add(self.tiles[next].data[0]);
    }
    // Quality can change half-way through a sounding transient. Blend only
    // for continuous raw reads. Locked audio already has overlapping windows.
    pub(super) fn quality(&mut self, next: Option<detail::Span>, smooth: bool) {
        if !smooth {
            self.switching = None;
        } else if next != self.detail {
            self.switching = Some((self.detail, 0));
        }
        self.detail = next;
    }
    pub fn sample(&mut self, clip: &Clip, p: f64) -> Estimate {
        let current = self.at_quality(clip, p);
        let Some((old, frame)) = self.switching else {
            return current;
        };
        let new = self.detail;
        self.detail = old;
        let former = self.at_quality(clip, p);
        self.detail = new;
        const FADE: usize = crate::RATE as usize / 100;
        self.switching = (frame + 1 < FADE).then_some((old, frame + 1));
        former.blend(current, frame as f32 / FADE as f32)
    }
    fn at_quality(&mut self, clip: &Clip, p: f64) -> Estimate {
        if let Some(range) = self.detail
            && let Some((ready, weight)) = clip.prepared_parts(range, p)
        {
            return if weight == 1. {
                ready
            } else {
                self.quick(clip, p).blend(ready, weight)
            };
        }
        self.quick(clip, p)
    }
    fn quick(&mut self, clip: &Clip, p: f64) -> Estimate {
        if p < 0. || p >= clip.frames() as f64 {
            return Estimate::default();
        }
        let frame = p as usize;
        let index = (frame / HOP) as i64;
        if self.index != index || self.id != clip.id {
            self.chunk_at(index, clip)
        }
        let n = frame % HOP;
        let a = self.chunk[n];
        if frame + 1 == clip.frames() || p == frame as f64 {
            return a;
        }
        a.blend(self.chunk[n + 1], (p - frame as f64) as f32)
    }
}

#[cfg(test)]
#[test]
fn spectral_windows_replicate_both_edges_when_a_slot_is_reused() {
    let samples = (0..N + HOP)
        .map(|i| {
            let ramp = i as f32 / N as f32;
            [ramp, if i % 2 == 0 { ramp } else { -ramp }]
        })
        .collect();
    let clip = Clip::new(Id([4; 32]), samples);
    let plan = Plan::get();
    let mut spectrum = Spectrum::default();
    let mut scratch = vec![C::default(); plan.forward.get_inplace_scratch_len()];
    for number in [0, 1] {
        spectrum.fill(plan, number, &clip, &mut scratch);
        let windows = spectrum.power.array_windows::<BAND>();
        assert_eq!(windows.len(), BINS);
        for (k, band) in windows.enumerate() {
            let expected = std::array::from_fn(|j| {
                let i = (k + j).saturating_sub(RADIUS).min(HALF);
                spectrum.bins[i].norm_sqr() + spectrum.bins[(N - i) % N].norm_sqr()
            });
            assert_eq!(*band, expected);
        }
    }
}

#[cfg(test)]
#[test]
fn ordered_power_ranks_keep_the_float_median_on_ties_and_unusual_inputs() {
    let levels = [
        0.,
        f32::MIN_POSITIVE,
        0.25,
        1.,
        100.,
        f32::MAX,
        f32::INFINITY,
    ];
    // Every location may switch between low and high power independently.
    for i in 0..levels.len() - 1 {
        for mask in 0..128u8 {
            let powers = std::array::from_fn(|j| levels[i + usize::from(mask & (1 << j) != 0)]);
            let majority = usize::from(mask.count_ones() >= 4);
            assert_eq!(median(powers), levels[i + majority]);
        }
    }
    assert_eq!(median([f32::NAN, 1., 2., 3., 4., 5., 6.]), 3.);
}
