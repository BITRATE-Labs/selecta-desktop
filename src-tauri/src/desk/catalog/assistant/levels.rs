use super::{RATE, Stereo};

const STEP: usize = RATE as usize / 100; // 10 ms
const SIDE: usize = 8;

// Compare the same mono signal the model will hear. Use only samples inside
// the approved section. These are level changes, not a classification of a cue.
fn envelope(frames: &[Stereo]) -> Vec<[f64; 2]> {
    let pole = 1. - (-std::f64::consts::TAU * 150. / RATE as f64).exp();
    let mut low = 0.;
    frames
        .as_chunks::<STEP>()
        .0
        .iter()
        .map(|chunk| {
            let mut band = [0., 0.];
            for [l, r] in chunk {
                let x = f64::from((l + r) * 0.5);
                low += pole * (x - low);
                band[0] += x * x;
                band[1] += low * low;
            }
            band.map(|sum| sum / STEP as f64)
        })
        .collect()
}

fn edges(levels: &[[f64; 2]], band: usize) -> [Option<usize>; 2] {
    let mut strongest = [0.0_f64; 2];
    let mut result = [None; 2];
    for (index, both) in levels.windows(SIDE * 2).enumerate() {
        let rms =
            |part: &[[f64; 2]]| (part.iter().map(|v| v[band]).sum::<f64>() / SIDE as f64).sqrt();
        let before = rms(&both[..SIDE]);
        let after = rms(&both[SIDE..]);
        let change = (after - before).abs();
        let direction = usize::from(after < before);
        if change > strongest[direction].max(0.01) && before.max(after) > 2. * before.min(after) {
            strongest[direction] = change;
            result[direction] = Some((index + SIDE) * STEP);
        }
    }
    result
}

pub(super) fn label(start: usize, frames: &[Stereo]) -> String {
    let seconds = |i: usize| (start + i) as f64 / RATE as f64;
    let mut text = format!(
        "Source seconds {:.4} to {:.4}",
        seconds(0),
        seconds(frames.len())
    );
    let levels = envelope(frames);
    let mut hints = Vec::new();
    for (i, band) in ["RMS", "low"].iter().enumerate() {
        for (edge, at) in ["rise", "fall"].into_iter().zip(edges(&levels, i)) {
            if let Some(at) = at {
                hints.push(format!("{band} {edge} {:.3}s", seconds(at)));
            }
        }
    }
    if !hints.is_empty() {
        text.push_str(". Level cues only. ");
        text.push_str(&hints.join(", "));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assistant_level_changes_use_absolute_source_time_without_reading_outside_the_excerpt() {
        let mut audio = vec![[0., 0.]; 6 * RATE as usize];
        audio[325 * STEP..550 * STEP].fill([0.5, 0.5]);
        let text = label(121 * RATE as usize, &audio);
        assert!(text.contains("RMS rise 124.250s"), "{text}");
        assert!(text.contains("RMS fall 126.500s"), "{text}");
        assert!(text.contains("low rise 124.250s"), "{text}");
        assert!(text.len() <= 160);
        assert_eq!(
            label(0, &audio[..300 * STEP]),
            "Source seconds 0.0000 to 3.0000"
        );
        audio.fill([0.5, -0.5]);
        assert!(!label(0, &audio).contains("rise"));
    }

    #[test]
    fn assistant_level_changes_distinguish_a_high_frequency_transient_from_a_bass_hit() {
        let mut audio = vec![[0., 0.]; RATE as usize];
        for (i, frame) in audio[50 * STEP..].iter_mut().enumerate() {
            *frame = [if i % 2 == 0 { 0.5 } else { -0.5 }; 2];
        }
        let text = label(0, &audio);
        assert!(text.contains("RMS rise 0.500s"), "{text}");
        assert!(!text.contains("low rise"));
    }
}
