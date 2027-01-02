//! Stereo-linked, identity phase-locked time scaling at the mixer's clock.
//! Speed moves the source centre. A single phase rotation for both channels
//! advances each partial by the *output* hop. Nearby bins use the rotation
//! of their spectral peak, preserving the waveform within that band.
//! See Driedger & Müller (2016), Applied Sciences 6(2), §5.
//! All workspaces are allocated before playback. The source is random access,
//! so we can read ahead without delaying the first kick or the transport.
use super::*;
use rustfft::{Fft, FftPlanner, num_complex::Complex32 as C};
use std::{
    f64::consts::{PI, TAU},
    sync::OnceLock,
};

#[cfg(test)]
mod bypass;
mod grain;
#[cfg(test)]
mod listening;
mod percussion;
// Replay 3 and 4 store phase coordinates in the old frequency grid.
const ORIGINAL: usize = 4096;
const N: usize = 6144;
const OVERLAP: usize = 8;
const H: usize = N / OVERLAP;
const PEAKS: usize = 96;

// A position and phase map are enough to restart after a seek. Rebuild
// magnitudes from the exact clip during warm-up. No samples in checkpoints.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub(super) struct Head {
    start: f64,
    used: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tail: Option<usize>,
    first: bool,
    #[serde(with = "packed")]
    rotations: [u32; PEAKS],
}
impl Head {
    /// Only the next splice depends on the saved tail address. A different
    /// address during seek pre-roll can reuse all accumulated phase history.
    pub(super) fn same_phase(self, other: Self) -> bool {
        Self {
            tail: other.tail,
            ..self
        } == other
    }
}
mod packed {
    use super::*;
    pub(super) fn serialize<S: serde::Serializer>(
        items: &[u32; PEAKS],
        s: S,
    ) -> Result<S::Ok, S::Error> {
        let len = items.partition_point(|v| *v != 0);
        let mut bytes = Vec::with_capacity(len * 4);
        for word in &items[..len] {
            bytes.extend_from_slice(&word.to_le_bytes())
        }
        s.serialize_str(&hex::encode(bytes))
    }
    pub(super) fn deserialize<'de, D: serde::Deserializer<'de>>(
        d: D,
    ) -> Result<[u32; PEAKS], D::Error> {
        use serde::de::Error;
        let text = String::deserialize(d)?;
        if text.len() > PEAKS * 8 || text.len() % 8 != 0 {
            return Err(D::Error::custom("Bad spectral pointer"));
        }
        let mut map = [0; PEAKS];
        let mut last = 0;
        for (word, b) in map.iter_mut().zip(
            hex::decode(text)
                .map_err(D::Error::custom)?
                .as_chunks::<4>()
                .0,
        ) {
            *word = u32::from_le_bytes(*b);
            let k = *word >> 16;
            if k <= last || k >= (N / 2) as u32 {
                return Err(D::Error::custom("Bad spectral peak"));
            }
            last = k;
        }
        Ok(map)
    }
}
struct Plan {
    size: usize,
    hop: usize,
    forward: Arc<dyn Fft<f32>>,
    inverse: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    prime: Vec<f32>,
}
impl Plan {
    fn get(size: usize) -> &'static Self {
        static STANDARD: OnceLock<Plan> = OnceLock::new();
        static EARLY: OnceLock<Plan> = OnceLock::new();
        let plan = if size == ORIGINAL { &EARLY } else { &STANDARD };
        plan.get_or_init(|| {
            let hop = size / OVERLAP;
            let mut f = FftPlanner::new();
            let window: Vec<_> = (0..size)
                .map(|i| (PI * (i as f64 + 0.5) / size as f64).sin().powi(2) as f32)
                .collect();
            // Initially there are no preceding overlaps. Fill that part of
            // the window with the exact commanded source, then fade it out.
            let prime = (0..size)
                .map(|i| {
                    window[i + 1..]
                        .iter()
                        .skip(hop - 1)
                        .step_by(hop)
                        .map(|w| w * w / 3.)
                        .sum()
                })
                .collect();
            Plan {
                size,
                hop,
                forward: f.plan_fft_forward(size),
                inverse: f.plan_fft_inverse(size),
                window,
                prime,
            }
        })
    }
}
#[derive(Clone)]
pub(super) struct Bank {
    pub parts: parts::Reader,
    pub synth: Synth,
    pub legacy: bool,
    pub modern: bool,
    pub resample: resample::Reader,
    pub(super) fade: Release,
}
impl Default for Bank {
    fn default() -> Self {
        Self {
            parts: Default::default(),
            synth: Default::default(),
            legacy: false,
            modern: true,
            resample: Default::default(),
            fade: Default::default(),
        }
    }
}

#[derive(Clone)]
pub(super) struct Synth {
    plan: &'static Plan,
    previous: Vec<C>,
    bins: Vec<C>,
    work: Vec<C>,
    in_phase: Vec<C>,
    layers: [percussion::Layer; 4],
    part_window: percussion::PartWindow,
    edge: percussion::Edge,
    grain: Option<grain::Grain>,
    hybrid: bool,
    last_speed: f64,
    drums: Vec<C>,
    vocals: Vec<C>,
    bass: Vec<C>,
    power: Vec<f32>,
    peaks: Vec<usize>,
    rotation: Vec<C>,
    scratch: Vec<C>,
    out: Vec<Stereo>,
    stems: Vec<parts::Estimate>,
    parts_on: bool,
    history: [Option<Head>; OVERLAP],
    ring: usize,
    restore: bool,
}
impl Default for Synth {
    fn default() -> Self {
        Self::new(N)
    }
}
impl Synth {
    fn new(size: usize) -> Self {
        let plan = Plan::get(size);
        let scratch = vec![
            C::default();
            plan.forward
                .get_inplace_scratch_len()
                .max(plan.inverse.get_inplace_scratch_len())
        ];
        Self {
            plan,
            previous: vec![C::default(); size],
            bins: vec![C::default(); size],
            work: vec![C::default(); size],
            in_phase: vec![C::default(); size],
            layers: std::array::from_fn(|_| percussion::Layer::new(size)),
            part_window: percussion::PartWindow::new(size),
            edge: Default::default(),
            grain: None,
            hybrid: false,
            last_speed: 1.,
            drums: vec![C::default(); size],
            vocals: vec![C::default(); size],
            bass: vec![C::default(); size],
            power: vec![0.; size / 2 + 1],
            peaks: Vec::with_capacity(size / 2),
            rotation: vec![C::default(); size],
            scratch,
            out: vec![[0.; 2]; size],
            stems: vec![parts::Estimate::default(); size],
            parts_on: false,
            history: [None; OVERLAP],
            ring: 0,
            restore: false,
        }
    }
    // Chosen before rendering starts. No FFT planning or allocation in read().
    pub(super) fn replay_version(&mut self, version: u32) {
        let size = if version < 5 { ORIGINAL } else { N };
        if self.plan.size != size {
            *self = Self::new(size);
        }
    }
    pub(super) fn invalidate(&mut self) {
        self.restore = true;
    }
    pub(super) fn copy_from(&mut self, other: &Self) {
        self.part_window.clear();
        self.hybrid = other.hybrid;
        self.edge = other.edge;
        self.grain = other.grain;
        debug_assert_eq!(self.plan.size, other.plan.size);
        self.last_speed = other.last_speed;
        for (to, from) in self.layers.iter_mut().zip(&other.layers) {
            to.copy_from(from);
        }
        self.previous.copy_from_slice(&other.previous);
        self.out.copy_from_slice(&other.out);
        self.stems.copy_from_slice(&other.stems);
        self.parts_on = other.parts_on;
        self.history = other.history;
        self.ring = other.ring;
        self.restore = other.restore;
    }
    fn clear(&mut self) {
        self.part_window.clear();
        for layer in &mut self.layers {
            layer.clear();
        }
        self.out.fill([0.; 2]);
        self.stems.fill(parts::Estimate::default());
        self.parts_on = false;
        self.history.fill(None);
        self.grain = None;
        self.ring = 0;
        self.restore = false;
    }
    fn analyze(&mut self, clip: &Clip, start: f64, ratio: f64) {
        let base = start as i64;
        let exact = ratio == 1. && start == base as f64;
        for (n, (z, w)) in self.bins.iter_mut().zip(&self.plan.window).enumerate() {
            let [l, r] = if exact {
                clip.frame((base + n as i64) as usize)
            } else {
                clip.sample(start + n as f64 * ratio)
            };
            *z = C::new(l, r) * *w;
        }
        self.plan
            .forward
            .process_with_scratch(&mut self.bins, &mut self.scratch);
    }
    fn rotations(
        &mut self,
        prev: Option<Head>,
        start: f64,
        ratio: f64,
        attack: bool,
    ) -> [u32; PEAKS] {
        let mut map = [0; PEAKS];
        if !self.hybrid && prev.is_none() {
            return map;
        }
        let size = self.plan.size;
        let half = size / 2;
        let first = prev.is_none();
        let prev = prev.unwrap_or(Head {
            start: start - self.plan.hop as f64,
            first: true,
            used: 0,
            tail: None,
            rotations: map,
        });
        let advance = (start - prev.start) / ratio;
        if advance <= 0. || advance > size as f64 {
            return map;
        }
        let mut top = 0_f32;
        for (k, p) in self.power.iter_mut().enumerate() {
            *p = self.bins[k].norm_sqr() + self.bins[(size - k) % size].norm_sqr();
            top = top.max(*p);
        }
        if top < 1e-10 {
            return map;
        }
        // A dense bass line or chord can put another real note right
        // where a single-peak detector expects the noise floor. Require
        // extra energy above the entire spectrum before accepting it.
        let tonal = self.power.iter().sum::<f32>() * (5. / half as f32);
        self.peaks.clear();
        for k in 1..half {
            let p = self.power[k];
            if p > self.power[k - 1] && p >= self.power[k + 1] && p > top * 1e-7 {
                if self.hybrid {
                    // Measure just outside the main lobe of the Hann
                    // window. More distant bins can be the next *note*
                    // in a chord and would mask each other.
                    let floor = |d| self.power[k.saturating_sub(d)] + self.power[(k + d).min(half)];
                    let background = floor(2) + floor(3);
                    let grouped = size == N
                        && k * RATE as usize <= 5_000 * size
                        && p >= tonal
                        && p >= background * 0.14;
                    if !grouped && p < background * 2. {
                        continue;
                    }
                }
                self.peaks.push(k);
            }
        }
        if self.peaks.len() > PEAKS {
            self.peaks.select_nth_unstable_by(PEAKS, |a, b| {
                self.power[*b].total_cmp(&self.power[*a]).then(a.cmp(b))
            });
            self.peaks.truncate(PEAKS);
            self.peaks.sort_unstable();
        }
        let mut old = 0;
        let mut count = 0;
        for &k in &self.peaks {
            if first {
                map[count] = (k as u32) << 16;
                count += 1;
                continue;
            }
            let power = self.power[k];
            let strength = self.previous[k].norm_sqr() + self.previous[size - k].norm_sqr();
            // A new broadband attack has its own phase. Don't restart the
            // sustained bass or chord underneath it.
            if strength < power * 0.018
                || (attack
                    && (strength < power * 0.32
                        || self.power[k.saturating_sub(3)] + self.power[(k + 3).min(half)]
                            > power * 0.42))
            {
                continue;
            }
            let z = self.bins[k] * self.previous[k].conj()
                + self.bins[size - k].conj() * self.previous[size - k];
            if z.norm_sqr() < strength * power * 0.05 {
                continue;
            }
            while old + 1 < PEAKS
                && prev.rotations[old + 1] != 0
                && ((prev.rotations[old + 1] >> 16) as usize).abs_diff(k)
                    < ((prev.rotations[old] >> 16) as usize).abs_diff(k)
            {
                old += 1;
            }
            let anchor = prev.rotations[old];
            let inherited = if ((anchor >> 16) as usize).abs_diff(k) <= 4 {
                angle(anchor)
            } else {
                0.
            };
            let omega = TAU * k as f64 / size as f64;
            let drift = (z.arg() as f64 - omega * advance + PI).rem_euclid(TAU) - PI;
            let theta = inherited + (omega + drift / advance) * (self.plan.hop as f64 - advance);
            let turns = (theta / TAU * 65536.).round() as i64 as u16;
            map[count] = ((k as u32) << 16) | u32::from(turns);
            count += 1;
        }
        map
    }
    fn expand(&mut self, head: Head) {
        let id = C::new(1., 0.);
        self.rotation
            .fill(if self.hybrid { C::default() } else { id });
        let mut left = 0;
        for (j, &entry) in head.rotations.iter().enumerate() {
            if entry == 0 {
                break;
            }
            let k = (entry >> 16) as usize;
            let next = head.rotations.get(j + 1).map_or(0, |v| (v >> 16) as usize);
            let end = if next > 0 {
                (k + next) / 2
            } else {
                self.plan.size / 2 - 1
            };
            let z = C::from_polar(1., angle(entry) as f32);
            // Let diffuse or newly percussive energy through in its original
            // phase when there is no strong, nearby tracked partial.
            let width = if self.hybrid { 2 } else { 4 };
            let lo = (left + 1).max(k.saturating_sub(width));
            let hi = end.min(k + width);
            self.rotation[lo..=hi].fill(z);
            self.rotation[self.plan.size - hi..=self.plan.size - lo].fill(z.conj());
            left = end;
        }
    }
    fn dry_window(&mut self, clip: &Clip, head: Head, ratio: f64) {
        for ((out, x), r) in self.work.iter_mut().zip(&self.bins).zip(&self.rotation) {
            *out = *x * *r
        }
        self.plan
            .inverse
            .process_with_scratch(&mut self.work, &mut self.scratch);
        for (n, x) in self.work.iter().enumerate() {
            let dest = &mut self.out[(self.ring + n) % self.plan.size];
            let w = self.plan.window[n] / (3. * self.plan.size as f32);
            dest[0] += x.re * w;
            dest[1] += x.im * w;
            if head.first {
                let raw = clip.sample(head.start + n as f64 * ratio);
                for ch in 0..2 {
                    dest[ch] += raw[ch] * self.plan.prime[n]
                }
            }
        }
    }
    fn part_window(
        &mut self,
        clip: &Clip,
        head: Head,
        ratio: f64,
        reader: &mut parts::Reader,
        offset: usize,
    ) {
        self.expand(head);
        let mut has_bass = false;
        let cached = self
            .hybrid
            .then(|| self.part_window.read(clip, reader, head.start as usize));
        for n in 0..self.plan.size {
            let v = match cached {
                Some(samples) => samples[n],
                None => reader.sample(clip, head.start + n as f64 * ratio),
            };
            let w = self.plan.window[n];
            self.drums[n] = C::new(v.drums[0], v.drums[1]) * w;
            self.vocals[n] = C::new(v.vocal[0], v.vocal[1]) * w;
            has_bass |= v.bass != [0.; 2];
            self.bass[n] = C::new(v.bass[0], v.bass[1]) * w;
            if !self.hybrid && head.first && n >= offset {
                self.stems[(self.ring + n + self.plan.size - offset) % self.plan.size]
                    .accumulate(v, self.plan.prime[n])
            }
        }
        // Instant and legacy pages have no bass estimate. Skip the extra FFT.
        for input in [&mut self.drums, &mut self.vocals, &mut self.bass]
            .into_iter()
            .take(if has_bass { 3 } else { 2 })
        {
            self.plan
                .forward
                .process_with_scratch(input, &mut self.scratch);
            if self.hybrid {
                continue;
            }
            for (x, r) in input.iter_mut().zip(&self.rotation) {
                *x *= *r
            }
            self.plan
                .inverse
                .process_with_scratch(input, &mut self.scratch);
        }
        if self.hybrid {
            self.harmonic_window(head, 1, offset);
            self.harmonic_window(head, 2, offset);
            if has_bass {
                self.harmonic_window(head, 3, offset);
            }
            return;
        }
        for n in offset..self.plan.size {
            let a = self.drums[n];
            let b = self.vocals[n];
            let e = parts::Estimate {
                drums: [a.re, a.im],
                vocal: [b.re, b.im],
                bass: [self.bass[n].re, self.bass[n].im],
            };
            self.stems[(self.ring + n + self.plan.size - offset) % self.plan.size]
                .accumulate(e, self.plan.window[n] / (3. * self.plan.size as f32));
        }
    }
    fn window(
        &mut self,
        clip: &Clip,
        position: f64,
        speed: f64,
        ratio: f64,
        prev: Option<Head>,
        reader: &mut parts::Reader,
    ) -> Head {
        let (start, attack) = if self.hybrid {
            self.edge = percussion::Edge::find(clip, position, speed, self.plan.hop);
            // Keep the centres of the input and output windows on the
            // same beat. Ease into a large offset when a fader jumps.
            let correction = (speed - 1.) * (self.plan.size / 2) as f64;
            let offset = match prev {
                None => 0.,
                Some(_) if self.plan.size == ORIGINAL => correction.clamp(-320., 320.),
                Some(head) => {
                    let step = self.plan.hop as f64 * speed;
                    let recent = head.start + step - position;
                    let delta = self.plan.hop as f64 / 3.;
                    correction.clamp(recent - delta.min(step * 0.5), recent + delta)
                }
            };
            ((position + offset).round().max(0.), false)
        } else if prev.is_none() {
            (position, false)
        } else {
            anchor(clip, position, speed, ratio, self.plan)
        };
        self.analyze(clip, start, ratio);
        let mut head = Head {
            start,
            used: 0,
            tail: None,
            first: prev.is_none(),
            rotations: self.rotations(prev, start, ratio, attack),
        };
        self.expand(head);
        if self.hybrid {
            self.harmonic_window(head, 0, 0);
            self.grain = (self.plan.size == N).then(|| {
                grain::Grain::new(
                    clip,
                    &self.layers[0],
                    self.ring,
                    position,
                    speed,
                    prev.and_then(|h| h.tail),
                    self.edge.attack,
                )
            });
            head.tail = self.grain.map(grain::Grain::next);
        } else {
            self.dry_window(clip, head, ratio);
        }
        if self.parts_on {
            self.part_window(clip, head, ratio, reader, 0)
        }
        std::mem::swap(&mut self.previous, &mut self.bins);
        self.history.rotate_right(1);
        self.history[0] = Some(head);
        head
    }
}
fn angle(word: u32) -> f64 {
    (word as i16) as f64 * (TAU / 65536.)
}

// Pin a short, sudden edge to the *same output sample* in every overlapping
// window. Drift is paid back away from the edge. A steady loud bass alone
// must never be classified as a fresh drum hit.
fn anchor(clip: &Clip, position: f64, speed: f64, ratio: f64, plan: &Plan) -> (f64, bool) {
    const STEP: i64 = 64;
    let centre = position + (plan.size / 2) as f64 * speed;
    let nominal = centre - (plan.size / 2) as f64 * ratio;
    // Measure changes in short, fixed SOURCE blocks. Looking only for one
    // high peak misses sustained noisy snares. Their different phases then
    // comb-filter every hop and produce an audible metallic pitch.
    let first = (centre as i64 / STEP - 48) * STEP;
    let mut prior = clip.frame((first - 1) as usize);
    let mut energy = [0_f32; 4];
    let mut loudest = 1e-6_f32;
    let mut hit = None;
    for block in 0..92 {
        let addr = first + block * STEP;
        let mut level = 0.;
        let mut max = 0.;
        let mut edge = 0;
        for n in 0..STEP {
            let v = clip.frame((addr + n) as usize);
            let d = (v[0] - prior[0]).powi(2) + (v[1] - prior[1]).powi(2);
            level += d;
            if d > max {
                max = d;
                edge = n
            }
            prior = v;
        }
        let before = energy.iter().sum::<f32>() * 0.25;
        energy[block as usize % 4] = level;
        if block < 4 || level < before * 3.5 {
            continue;
        }
        let at = (addr + edge) as f64;
        let weight = (1. - (at - centre).abs() as f32 / 3000.).max(0.);
        let score = (level - before * 3.) * weight * weight;
        if score > loudest {
            loudest = score;
            hit = Some(at)
        }
    }
    if let Some(addr) = hit {
        let i = ((addr - position) / speed).round();
        let pinned = addr - i * ratio;
        if (pinned - nominal).abs() < plan.hop as f64 * 0.84 {
            return (pinned, true);
        }
    }
    // Break up equal inter-grain spacings on diffuse tails. A run of
    // identical shifts otherwise filters broadband material like a delay.
    // Phase propagation always uses the actual hop, including this offset.
    let h = (centre.round() as u32)
        .wrapping_mul(0x9e3779b9)
        .rotate_left(13);
    let drift = h as i32 as f64 / i32::MAX as f64 * ((speed - ratio).abs() * 960.).min(82.);
    let origin = nominal + drift;
    (if ratio == 1. { origin.round() } else { origin }, false)
}

// A reset to the physical tempo or a new key can have a different phase
// from the outgoing note. Keep just the next 5 ms, never across a seek,
// load, change of parts or cue. The cursor itself stays at the true sample.
const RELEASE: usize = 240;
#[derive(Clone)]
pub(super) struct Release {
    left: usize,
    stream: Vec<(Stereo, parts::Estimate)>,
}
impl Default for Release {
    fn default() -> Self {
        Self {
            left: 0,
            stream: vec![Default::default(); RELEASE],
        }
    }
}
impl Release {
    pub(super) fn blend_from(&mut self, tail: (Stereo, parts::Estimate)) {
        self.stream.fill(tail);
        self.left = RELEASE;
    }

    pub(super) fn apply(&mut self, dry: &mut Stereo, estimate: &mut parts::Estimate) {
        if self.left == 0 {
            return;
        }
        let i = RELEASE - self.left;
        let u = i as f32 / RELEASE as f32;
        let w = u * u * (3. - 2. * u);
        let (s, e) = self.stream[i];
        for k in 0..2 {
            dry[k] = s[k] + (dry[k] - s[k]) * w
        }
        *estimate = e.blend(*estimate, w);
        self.left -= 1;
    }
}
impl Bank {
    pub(super) fn transition(&mut self, clip: &Clip, position: f64, smooth: bool) {
        if !smooth || !self.synth.hybrid {
            self.fade_out(smooth);
            return;
        }
        self.fade.left = RELEASE;
        let step = self.synth.last_speed;
        for (i, x) in self.fade.stream.iter_mut().enumerate() {
            *x = self.synth.combined(
                clip,
                position + i as f64 * step,
                step,
                (self.synth.ring + i) % self.synth.plan.size,
                &mut self.resample,
                &mut self.parts,
            );
        }
    }
    pub(super) fn fade_out(&mut self, on: bool) {
        self.fade.left = if on { RELEASE } else { 0 };
        if on {
            for (i, x) in self.fade.stream.iter_mut().enumerate() {
                let at = (self.synth.ring + i) % self.synth.plan.size;
                *x = (self.synth.out[at], self.synth.stems[at]);
            }
        }
    }
    #[inline]
    pub(super) fn read(
        &mut self,
        voice: &mut Voice,
        clip: &Clip,
        position: f64,
        speed: f64,
        parts: bool,
    ) -> (Stereo, parts::Estimate) {
        let synth = &mut self.synth;
        let ratio = voice.ratio;
        synth.hybrid = self.modern && ratio == 1.;
        synth.last_speed = speed;
        if let Some(head) = voice.spectral {
            if synth.restore {
                synth.clear();
                synth.analyze(clip, head.start, ratio);
                std::mem::swap(&mut synth.previous, &mut synth.bins);
                synth.history[0] = Some(head);
            }
        } else {
            synth.clear();
        }
        if !parts {
            synth.parts_on = false
        }
        if parts && !synth.parts_on {
            synth.parts_on = true;
            synth.stems.fill(parts::Estimate::default());
            for layer in &mut synth.layers[1..] {
                layer.clear();
            }
            // A mute or split must take effect even in the middle of a hop.
            // Reconstruct the active overlaps with the exact dry rotations.
            let used = voice
                .spectral
                .as_ref()
                .map_or(0, |h| h.used.min(synth.plan.hop));
            for j in (0..OVERLAP).rev() {
                if let Some(head) = synth.history[j] {
                    let skip = j * synth.plan.hop + used;
                    if skip < synth.plan.size {
                        synth.part_window(clip, head, ratio, &mut self.parts, skip)
                    }
                }
            }
        }
        if voice
            .spectral
            .as_ref()
            .is_none_or(|head| head.used >= synth.plan.hop)
        {
            voice.spectral = Some(synth.window(
                clip,
                position,
                speed,
                ratio,
                voice.spectral.take(),
                &mut self.parts,
            ));
        }
        voice.spectral.as_mut().unwrap().used += 1;
        let i = synth.ring;
        synth.ring = (i + 1) % synth.plan.size;
        if synth.hybrid {
            let frame = synth.combined(
                clip,
                position,
                speed,
                i,
                &mut self.resample,
                &mut self.parts,
            );
            for layer in &mut synth.layers {
                layer.consume(i);
            }
            return frame;
        }
        (
            std::mem::take(&mut synth.out[i]),
            std::mem::take(&mut synth.stems[i]),
        )
    }
}
