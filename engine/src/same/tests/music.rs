//! The engine compares stereo samples. Desktop library tests write mono WAVs.
//! Keep the original noise streams and phase rounding of both fixtures.
use std::f32::consts::TAU;

pub fn samples(
    seconds: usize,
    rate: usize,
    mut seed: u32,
    stereo: bool,
) -> impl Iterator<Item = [f32; 2]> {
    let mut noise = move || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 8) as f32 / 8388608. - 1.
    };
    let mut chord = [0f32; 6];
    let (mut last, mut side) = (0., 0.);
    (0..seconds * rate).map(move |i| {
        if i.is_multiple_of(18_000) {
            chord = std::array::from_fn(|k| (90. * 2f32.powf(k as f32 + noise() * 0.5)).round());
        }
        let hit = 0.2 * (-((i % 9_000) as f32) / 1800.).exp();
        let t = (i % rate) as f32 / rate as f32;
        last += 0.5 * (hit * noise() - last);
        if stereo {
            side += 0.3 * (hit * noise() - side);
            let tone: f32 = chord.iter().map(|f| (f * t * TAU).sin()).sum();
            let mid = last + 0.04 * tone;
            [mid + side * 0.3, mid - side * 0.3]
        } else {
            let angle = t * TAU;
            let mono = last + 0.04 * chord.iter().map(|f| (angle * f).sin()).sum::<f32>();
            [mono; 2]
        }
    })
}
