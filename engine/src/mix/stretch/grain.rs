//! Join short pieces of the sound left over after separating the held notes.
//! Inside a piece the sample rate is unchanged, including noise and resonances.
use super::*;

// A 1.75 ms search either side of the transport keeps the splice local.
pub(super) const SEEK: usize = 84;
const SIDE: usize = H / 4;
const CANDIDATES: usize = 2 * SEEK + 1;
type Reference = [Stereo; 2 * SIDE];
type Search = [Stereo; 2 * SIDE + 2 * SEEK];

// Accumulate neighbouring candidates together. Their dot products are
// independent, so the compiler can vectorize across offsets while preserving
// the order of every addition within each candidate.
fn correlations(a: &Reference, b: &Search) -> [f32; CANDIDATES] {
    let power: f32 = a.iter().map(|x| x[0] * x[0] + x[1] * x[1]).sum();
    let mut dot = [0.; CANDIDATES];
    let mut energy = [0.; CANDIDATES];
    for (i, x) in a.iter().enumerate() {
        let offsets = &b[i..i + CANDIDATES];
        for k in 0..CANDIDATES {
            let y = offsets[k];
            dot[k] += x[0] * y[0] + x[1] * y[1];
            energy[k] += y[0] * y[0] + y[1] * y[1];
        }
    }
    std::array::from_fn(|k| 2. * dot[k] / (power + energy[k] + 1e-10))
}

fn choose(values: &[f32; CANDIDATES], left: usize, expected: usize) -> (usize, f32) {
    let mut best = -f32::INFINITY;
    let mut picked = (expected, 0.);
    let base = expected.saturating_sub(SEEK);
    for (k, &rho) in values.iter().enumerate() {
        let bx = base + k;
        let error = bx.abs_diff(expected) as f32 / SEEK as f32;
        // Re-reading the identical interval always gives a perfect
        // match. Permit it only within 15 samples of the transport.
        if left == bx && bx.abs_diff(expected) > 15 {
            continue;
        }
        let score = rho - 0.20 * error * error;
        if score > best {
            best = score;
            picked = (bx, rho.max(0.));
        }
    }
    picked
}

#[cfg(test)]
mod tests;

#[derive(Clone, Copy)]
pub(super) struct Grain {
    left: usize,
    right: usize,
    start: usize,
    correlation: f32,
    fade_by: usize,
}
impl Grain {
    pub(super) fn new(
        clip: &Clip,
        layer: &percussion::Layer,
        ring: usize,
        pos: f64,
        speed: f64,
        prior: Option<usize>,
        attack: Option<usize>,
    ) -> Self {
        let expected = (pos + (speed - 1.) * H as f64).round() as usize;
        let at = pos.round() as usize;
        let left = prior.filter(|p| p.abs_diff(at) <= H + SEEK).unwrap_or(at);
        if let Some(peak) = attack {
            // Put the attack on the closest output sample. Finish the
            // overlap before either read head reaches it, even when the
            // slower deck would otherwise repeat the hit on the next hop.
            let time = ((peak as f64 - pos) / speed).round();
            let right = (peak as f64 - time).clamp(at.saturating_sub(H) as f64, (at + H * 2) as f64)
                as usize;
            let fade_by = peak
                .saturating_sub(right.max(left))
                .saturating_sub(8)
                .min(H);
            return Self {
                left,
                right,
                start: ring,
                correlation: 1.,
                fade_by,
            };
        }
        // Match both channels at once. A loud sustained note already has
        // its own phase, so exclude it from the overlap search.
        let residual = |i: usize| {
            let dry = clip.frame(i);
            let note = layer.at(i);
            [dry[0] - note[0], dry[1] - note[1]]
        };
        let base = expected.saturating_sub(SEEK);
        let mut a = [[0f32; 2]; 2 * SIDE];
        let mut b = [[0f32; 2]; 2 * SIDE + 2 * SEEK];
        for (i, s) in a.iter_mut().enumerate() {
            *s = residual(left + SIDE + i);
        }
        for (i, s) in b.iter_mut().enumerate() {
            *s = residual(base + SIDE + i);
        }
        let (right, correlation) = choose(&correlations(&a, &b), left, expected);
        Self {
            left,
            right,
            start: ring,
            correlation,
            fade_by: H,
        }
    }
    pub(super) fn next(self) -> usize {
        self.right + H
    }
    pub(super) fn taps(self, ring: usize) -> [(usize, f32); 2] {
        let i = (ring + N - self.start) % N;
        if self.left == self.right || i >= self.fade_by {
            return [(self.right + i, 1.), (self.right + i, 0.)];
        }
        let u = i as f32 / self.fade_by as f32;
        let b = u * u * (3. - 2. * u);
        let a = 1. - b;
        // Equal power for unrelated slices, unity for identical ones.
        let norm = 1. / (1. - 2. * a * b * (1. - self.correlation)).sqrt();
        [(self.left + i, a * norm), (self.right + i, b * norm)]
    }
}
