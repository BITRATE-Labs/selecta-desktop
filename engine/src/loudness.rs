//! Loudness of a whole recording by ITU-R BS.1770, in LUFS.
use crate::{RATE, Stereo};

/// Direct form II transposed, both channels at once.
#[derive(Default)]
struct Biquad([[f64; 2]; 2]);
impl Biquad {
    #[inline(always)]
    fn run(&mut self, x: [f64; 2], [b0, b1, b2, a1, a2]: [f64; 5]) -> [f64; 2] {
        let [s1, s2] = &mut self.0;
        std::array::from_fn(|k| {
            let y = b0 * x[k] + s1[k];
            s1[k] = b1 * x[k] - a1 * y + s2[k];
            s2[k] = b2 * x[k] - a2 * y;
            y
        })
    }
}
/// The standard's head and low-cut filters at 48 kHz.
const HEAD: [f64; 5] = [
    1.53512485958697,
    -2.69169618940638,
    1.19839281085285,
    -1.69065929318241,
    0.73248077421585,
];
const CUT: [f64; 5] = [1., -2., 1., -1.99004745483398, 0.99007225036621];
/// Windows advance by 100 ms.
const STEP: usize = RATE as usize / 10;

/// LUFS a matched track plays at. Half a dB below the median of a large library
/// of released dance music, so quiet, dynamic tracks fit under the limiter too.
const TARGET: f32 = -4.5;
const MOST_BOOST_DB: f32 = 6.;

/// Loudness of every window of `n` times 100 ms, one starting each 100 ms.
pub fn windows(data: &[Stereo], n: usize) -> Vec<f64> {
    let (mut head, mut cut) = (Biquad::default(), Biquad::default());
    let steps: Vec<f64> = data
        .as_chunks::<STEP>()
        .0
        .iter()
        .map(|part| {
            let mut sum = [0.; 2];
            for x in part {
                let y = cut.run(head.run(x.map(f64::from), HEAD), CUT);
                sum[0] += y[0] * y[0];
                sum[1] += y[1] * y[1];
            }
            (sum[0] + sum[1]) / STEP as f64
        })
        .collect();
    let n = n.min(steps.len()).max(1);
    steps
        .windows(n)
        .map(|w| 10. * (w.iter().sum::<f64>() / n as f64).log10() - 0.691)
        .collect()
}

/// How loud the loud part of a track is: the 90th percentile of its short-term
/// (3 s) loudness above the absolute gate. Integrated loudness also counts how
/// long the breakdowns are, which leaves drops three times as far apart.
/// About 0.2 ms for each second of music, so never on an audio thread.
pub fn measure(data: &[Stereo]) -> Option<f32> {
    let mut heard = windows(data, 30);
    heard.retain(|&x| x > -70.);
    heard.sort_by(f64::total_cmp);
    let at = heard.len().checked_sub(1)? as f64 * 0.9;
    // As it is saved, so a measured and a remembered track play alike.
    Some((heard[at.round() as usize] * 100.).round() as f32 / 100.)
}

/// Linear gain that brings a track of this loudness to the common one.
pub fn gain(lufs: f32) -> f32 {
    10f32.powf((TARGET - lufs).min(MOST_BOOST_DB) / 20.)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hz: f64, dbfs: f64, seconds: usize) -> impl Iterator<Item = Stereo> {
        let (level, step) = (10f64.powf(dbfs / 20.), std::f64::consts::TAU * hz / 48000.);
        (0..seconds * RATE as usize).map(move |i| [(level * (step * i as f64).sin()) as f32; 2])
    }

    #[test]
    fn the_reference_tones_of_ebu_tech_3341_read_as_specified() {
        for (dbfs, lufs) in [(-23., -23.), (-33., -33.)] {
            let found = measure(&tone(1000., dbfs, 20).collect::<Vec<_>>()).unwrap();
            assert!((found - lufs).abs() < 0.1, "{found}");
        }
        // Bass counts less and treble more, as in ffmpeg's ebur128.
        for (hz, lufs) in [(40., -29.3), (8000., -19.7)] {
            let found = measure(&tone(hz, -23., 20).collect::<Vec<_>>()).unwrap();
            assert!((found - lufs).abs() < 0.1, "{hz} Hz: {found}");
        }
    }

    #[test]
    fn breakdowns_do_not_count_and_silence_has_no_loudness() {
        let drop = tone(1000., -10., 60);
        let track: Vec<_> = tone(1000., -30., 120).chain(drop).collect();
        assert!((measure(&track).unwrap() + 10.).abs() < 0.1);
        assert_eq!(measure(&vec![[0.; 2]; 480_000]), None);
        assert_eq!(measure(&[]), None);
        assert_eq!(gain(-40.), gain(-4.5 - 6.));
        assert!((gain(-1.5) - 0.7079).abs() < 1e-3);
    }
}
