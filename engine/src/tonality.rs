//! Estimate a missing musical key from tonal peaks across the track.
//! Never called by an audio callback. Results are Camelot labels.
use crate::{HZ, Stereo};
use rustfft::{FftPlanner, num_complex::Complex32};

const N: usize = 16384;
const MAJOR: [&str; 12] = [
    "8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B",
];
const MINOR: [&str; 12] = [
    "5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A",
];

pub fn estimate(data: &[Stereo], current: &dyn Fn() -> bool) -> Option<&'static str> {
    if data.len() < N * 4 {
        return None;
    }
    let fft = FftPlanner::new().plan_fft_forward(N);
    let mut block = vec![Complex32::default(); N];
    let mut scratch = vec![Complex32::default(); fft.get_inplace_scratch_len()];
    let window: Vec<_> = (0..N)
        .map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / N as f32).cos())
        .collect();
    let mut chroma = [0f32; 12];
    let count = (data.len() / N).min(96);
    let mut used = 0;
    for i in 0..count {
        if !current() {
            return None;
        }
        let start = ((data.len() - N) as u64 * (2 * i + 1) as u64 / (2 * count) as u64) as usize;
        for ((out, frame), w) in block.iter_mut().zip(&data[start..]).zip(&window) {
            *out = Complex32::new((frame[0] + frame[1]) * 0.5 * w, 0.);
        }
        fft.process_with_scratch(&mut block, &mut scratch);
        let mut bins = [0f32; 12];
        for j in 14..550 {
            let [a, b, c] = [j - 1, j, j + 1].map(|k| block[k].norm());
            if b < 0.2 || b <= a || b < c {
                continue;
            }
            let peak = j as f32 + 0.5 * (a - c) / (a - 2. * b + c);
            let note = 69. + 12. * (peak * HZ as f32 / (N as f32 * 440.)).log2();
            let weight = (1. - 2. * (note - note.round()).abs()).max(0.);
            bins[note.round() as usize % 12] += weight * b.sqrt();
        }
        let sum = bins.iter().sum::<f32>();
        if sum < 2. {
            continue;
        }
        used += 1;
        for (dest, x) in chroma.iter_mut().zip(bins) {
            *dest += x / sum;
        }
    }
    if used < 4 {
        return None;
    }
    classify(chroma)
}

fn classify(mut bins: [f32; 12]) -> Option<&'static str> {
    let mean = bins.iter().sum::<f32>() / 12.;
    if !mean.is_finite() || mean <= 0. || bins.iter().filter(|&&x| x > mean).count() < 3 {
        return None;
    }
    for x in &mut bins {
        *x -= mean;
    }
    let norm = bins.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm < mean * 0.45 {
        return None;
    }
    let mut best = (0f32, "");
    let mut runner = 0f32;
    for (names, profile) in [
        (
            MAJOR,
            [
                6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
            ],
        ),
        (
            MINOR,
            [
                6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
            ],
        ),
    ] {
        let avg = profile.iter().sum::<f32>() / 12.;
        let scale = profile
            .iter()
            .map(|x| (x - avg).powi(2))
            .sum::<f32>()
            .sqrt()
            * norm;
        for (root, name) in names.into_iter().enumerate() {
            let score = profile
                .iter()
                .enumerate()
                .map(|(i, x)| (x - avg) * bins[(root + i) % 12])
                .sum::<f32>()
                / scale;
            if score > best.0 {
                runner = best.0;
                best = (score, name);
            } else {
                runner = runner.max(score);
            }
        }
    }
    (best.0 > 0.55 && best.0 - runner > 0.045).then_some(best.1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognizes_both_modes_and_rejects_silence_and_ambiguous_audio() {
        for (notes, key) in [
            ([60., 64., 67.], "8B"),
            ([57., 60., 64.], "8A"),
            ([56., 59., 63.], "1A"),
        ] {
            let audio: Vec<_> = (0..N * 8)
                .map(|i| {
                    let x = notes
                        .iter()
                        .map(|n| {
                            (std::f64::consts::TAU * 440. * 2f64.powf((n - 69.) / 12.) * i as f64
                                / HZ)
                                .sin()
                        })
                        .sum::<f64>() as f32;
                    [x * 0.1; 2]
                })
                .collect();
            assert_eq!(estimate(&audio, &|| true), Some(key));
            assert_eq!(estimate(&audio, &|| false), None);
        }
        assert_eq!(estimate(&vec![[0.; 2]; N * 6], &|| true), None);
        assert_eq!(classify([1.; 12]), None);
    }
    #[test]
    #[ignore = "local calibration against supplied audio"]
    fn compare_files() {
        for path in std::env::var("SELECTA_KEY_FILES").unwrap().lines() {
            let entry = crate::scan(std::path::Path::new(path)).unwrap();
            let clip = crate::decode(&entry).unwrap();
            println!("estimate {:?}", estimate(&clip.data, &|| true));
        }
    }
}
