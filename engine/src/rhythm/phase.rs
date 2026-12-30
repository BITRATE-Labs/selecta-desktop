//! Find a repeating beat without using imported grids or cues.
use super::{Band, HZ};

pub(super) const RES: usize = 128;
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
pub(super) fn phases(data: &[Band], period: f64, opening: Option<usize>) -> (usize, f32) {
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
    let scores = std::array::from_fn(|phase| {
        // Let both halves vote, with more weight on the beat itself.
        smooth(phase) + 0.32 * smooth(phase + RES / 2)
    });
    let tick = pick(&scores, opening);
    (tick, scores[tick] / 20.)
}

fn pick(scores: &[f32; RES], opening: Option<usize>) -> usize {
    let best = |a: usize, b: usize| if scores[a] >= scores[b] { a } else { b };
    let winner = (1..RES).fold(0, best);
    let Some(hit) = opening else {
        return winner;
    };
    // Limit an opening transient to breaking a close tie between two
    // half-beat alternatives. Never pull a well established beat to a pickup.
    let other = (winner + RES / 2) % RES;
    let distance = hit.abs_diff(other);
    if distance.min(RES - distance) > RES / 20 {
        return winner;
    }
    let window = RES / 32;
    let candidate = (RES + other - window..=RES + other + window)
        .map(|i| i % RES)
        .fold(other, best);
    if scores[candidate] >= 0.9 * scores[winner] {
        candidate
    } else {
        winner
    }
}

const DELAY: f64 = 0.006 * HZ;

pub(super) fn onset(tick: usize, step: f64) -> f64 {
    tick as f64 / RES as f64 * step - DELAY
}

pub(super) fn opening_tick(peaks: &[[u8; 4]], stride: usize, step: f64) -> Option<usize> {
    let peak = f32::from(peaks.iter().map(|p| p[0]).max()?);
    let i = peaks.iter().position(|p| f32::from(p[0]) > 0.15 * peak)?;
    let length = (0.035 * HZ) as usize / stride + 1;
    let burst = &peaks[i..(i + length).min(peaks.len())];
    // A cut in the middle of a note, a fade-in or an isolated hat is poor
    // evidence. Require body and bass and a peak within 3 dB of the song.
    let strong = burst
        .iter()
        .any(|p| f32::from(p[0]) >= std::f32::consts::FRAC_1_SQRT_2 * peak);
    let full = burst
        .iter()
        .any(|p| f32::from(p[1]) >= 0.28 * peak && f32::from(p[2]) >= 0.18 * peak);
    if !(strong && full) {
        return None;
    }
    Some((((i * stride) as f64 + DELAY) * RES as f64 / step).round() as usize % RES)
}

pub(super) fn confirmed(
    data: &[Band],
    period: f64,
    step: f64,
    tick: usize,
    pulse: f32,
    downbeat: f32,
) -> bool {
    if downbeat <= 0.075 || pulse < 0.12 {
        return false;
    }
    let size = data.len() / 3;
    let offsets = std::array::from_fn(|i| {
        let at = i * size;
        let (x, strength) = phases(&data[at..at + size], period, None);
        let delta = at as f64 / period + (x as f64 - tick as f64) / RES as f64;
        let seconds = (delta - delta.round()).abs() * step / HZ;
        (strength, seconds)
    });
    consistent(offsets, pulse, downbeat)
}

fn consistent(offsets: [(f32, f64); 3], pulse: f32, downbeat: f32) -> bool {
    let votes = |min, max| {
        offsets
            .iter()
            .filter(|&&(strength, error)| strength >= min && error < max)
            .count()
    };
    if pulse >= 0.13 {
        return votes(0.2, 0.020) >= 2;
    }
    // A less regular pattern can still keep excellent time. Require a clear
    // bar, three strong sections in phase and two within half the tolerance.
    downbeat > 0.15 && votes(0.3, 0.020) == 3 && votes(0.3, 0.010) >= 2
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_marginal_pulse_needs_stronger_independent_evidence() {
        let mut offsets = [(0.7, 0.002), (0.4, 0.004), (0.5, 0.018)];
        assert!(consistent(offsets, 0.125, 0.2));
        assert!(!consistent(offsets, 0.125, 0.1));
        offsets[1].1 = 0.013;
        assert!(!consistent(offsets, 0.125, 0.2));
        offsets[1].1 = 0.003;
        offsets[2].0 = 0.25;
        assert!(!consistent(offsets, 0.125, 0.2));
        offsets[2] = (0.8, 0.024);
        assert!(!consistent(offsets, 0.125, 0.2));
        assert!(consistent(offsets, 0.2, 0.1));
    }

    #[test]
    fn a_close_offbeat_loses_to_a_clear_opening_but_a_pickup_cannot_move_a_strong_beat() {
        let mut scores = [0.; RES];
        scores[75] = 20.;
        scores[12] = 19.8;
        assert_eq!(pick(&scores, None), 75);
        assert_eq!(pick(&scores, Some(10)), 12);
        assert_eq!(pick(&scores, Some(35)), 75);
        scores[12] = 14.;
        assert_eq!(pick(&scores, Some(10)), 75);
    }

    #[test]
    fn a_soft_pickup_abstains_and_an_opening_burst_survives_gain_changes() {
        let mut peaks = vec![[0; 4]; 256];
        peaks[48] = [150, 100, 88, 50];
        peaks[180] = [248, 205, 155, 79];
        assert_eq!(opening_tick(&peaks, 150, 19200.), None);
        peaks[50] = [210, 184, 117, 65];
        for _ in 0..3 {
            assert_eq!(opening_tick(&peaks, 150, 19200.), Some(50));
            for x in peaks.iter_mut().flatten() {
                *x /= 2;
            }
        }
    }

    #[test]
    fn a_hat_alone_does_not_choose_the_grid_and_phase_wraps_across_zero() {
        let mut peaks = vec![[0; 4]; 200];
        peaks[64] = [210, 8, 24, 206];
        assert_eq!(opening_tick(&peaks, 150, 19200.), None);
        peaks[65] = [207, 191, 132, 42];
        assert_eq!(opening_tick(&peaks, 150, 19200.), Some(66));
        let mut scores = [0.; RES];
        scores[64] = 100.;
        scores[127] = 97.;
        assert_eq!(pick(&scores, Some(1)), 127);
    }
}
