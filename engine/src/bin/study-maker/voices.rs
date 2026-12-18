use super::Study;
use anyhow::Result;
use std::{f64::consts::TAU, io::Write};

fn tone(cycle: f64) -> f64 {
    (TAU * cycle).sin()
}
fn note(key: f64) -> f64 {
    440. * 2f64.powf((key - 69.) / 12.)
}
fn release(t: f64, attack: f64, tail: f64) -> f64 {
    (t / attack).min(1.) * (-t / tail).exp()
}
const PATTERNS: [[i8; 16]; 5] = [
    [0, -1, 7, 12, 3, -1, 10, -1, 12, 7, 3, -1, 14, 12, 10, -1],
    [-1, 12, 14, 19, -1, 10, 7, -1, 15, -1, 17, 19, 15, 12, 10, 7],
    [7, -1, 5, 3, 0, -1, 12, 7, 10, 7, -1, 0, 3, 5, 7, -1],
    [12, 19, -1, 15, 22, -1, 12, 7, 5, 10, 12, -1, 5, 7, -1, 10],
    [3, 7, 10, 14, 7, 10, -1, 5, 12, 14, 17, 15, -1, 14, 12, -1],
];
const BASS: [[i8; 8]; 5] = [
    [0, 0, 12, 0, 7, 0, 3, 5],
    [12, 0, 0, 7, 5, 5, 0, 10],
    [0, 7, 3, 0, 0, 12, 10, 7],
    [0, 0, 5, 7, 3, 0, 12, 0],
    [0, 0, 7, 10, 12, 0, 7, 0],
];
pub(super) fn render(spec: &Study, out: &mut impl Write) -> Result<()> {
    let variant = spec.style;
    let rate = f64::from(spec.rate());
    let beats = f64::from(spec.bpm) / 60.;
    let frames = (spec.duration() * rate).round() as usize;
    let mut seed = 0x739faadbu32.wrapping_add(11831 * variant as u32);
    let mut old = 0.;
    let mut previous = 0.;
    let mut delay = vec![[0., 0.]; (rate * 0.75 / beats).round() as usize];
    let mut width = 0.;
    let house = variant >= 16;
    let airy = !(4..14).contains(&variant);
    let bar_pattern = if variant % 4 < 2 {
        [0, -2, 3, 5, 0, 3, -2, -5]
    } else {
        [0, -5, -2, 0, 3, -2, 5, 0]
    };
    let mut kick_at = -2.;
    let mut snare_at = -2.;
    let mut key_at = -2.;
    let mut key_hz = 0.;
    let mut sub = 0.;
    let mut bass_hz = 0.;
    let mut last_step = usize::MAX;
    let mut chord = [0.; 4];
    let mut noise_low = 0.;
    let mut phase = [0.; 4];
    let harmonic = if airy { 0.4 } else { 0.86 };
    for frame in 0..frames {
        let sec = frame as f64 / rate;
        let tick = (sec + 0.5 / rate) * beats;
        let sixteenth = (tick * 4.) as usize;
        let bar = sixteenth / 16;
        let step = sixteenth % 16;
        let phrase = bar / 8;
        let part = sixteenth / 2;
        let drop = matches!(phrase, 2..=4 | 6);
        let quiet = phrase == 5 || (phrase == 0 && variant % 3 == 1 && bar > 1);
        let roll = bar % 8 == 7 && step >= 12;
        if last_step != sixteenth {
            last_step = sixteenth;
            let root = spec.midi as f64 + bar_pattern[(bar / 2) % 8] as f64;
            let bass = BASS[variant % 5][(part + bar + variant) % 8];
            if step.is_multiple_of(2) {
                bass_hz = note(root + f64::from(bass));
                let n = PATTERNS[(variant + phrase / 3) % 5][(part + variant * 3) % 16];
                if n >= 0 && (!quiet || part.is_multiple_of(2)) {
                    key_hz = note(root + 24. + f64::from(n));
                    key_at = sec;
                }
            }
            if step == 0 {
                let minor = if [0, 5].contains(&bar_pattern[(bar / 2) % 8]) {
                    3.
                } else {
                    4.
                };
                chord = [
                    0.,
                    minor,
                    7.,
                    if variant.is_multiple_of(2) { 10. } else { 14. },
                ]
                .map(|n| note(root + 24. + n));
            }
            let kick = if house {
                step.is_multiple_of(4)
            } else {
                step == 0
                    || step == if variant.is_multiple_of(3) { 9 } else { 10 }
                    || (bar % 4 == 3 && step == 6)
                    || (drop && variant % 3 == 2 && step == 3)
            };
            if kick && (!quiet || step == 0) {
                kick_at = sec;
            }
            if ((!quiet || step == 12) && matches!(step, 4 | 12))
                || roll && drop && step.is_multiple_of(2)
            {
                snare_at = sec;
            }
        }
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        let white = 2. * f64::from(seed) / u32::MAX as f64 - 1.;
        noise_low += 0.25 * (white - noise_low);
        let air = white - 0.85 * old - 0.15 * previous;
        previous = old;
        old = white;
        let k = sec - kick_at;
        let drum = (tone(k * 51.5 + 1.72 * (1. - (-38. * k).exp()))
            + 0.22 * air * (-k * 230.).exp())
            * release(k, 0.001, 0.080)
            * 0.82;
        let s = sec - snare_at;
        let snare = ((white - noise_low) * 0.34
            + noise_low * 0.43
            + tone(179. * s + 0.27 * (1. - (-57. * s).exp())) * (-s * 12.).exp() * 0.38)
            * release(s, 0.0005, if house { 0.045 } else { 0.068 })
            * if roll { 0.7 } else { 1. };
        let time = (tick * 4.).fract() / (beats * 4.);
        let hat = air
            * release(time, 0.00045, if step % 4 == 2 { 0.043 } else { 0.017 })
            * (if step % 4 == 2 {
                0.115
            } else if step.is_multiple_of(2) {
                0.066
            } else {
                0.034
            })
            * if quiet { 0.27 } else { 1. };
        let pl = sec - key_at;
        let m = key_hz * pl;
        let bell = (tone(m + 0.12 * tone(m * 2.004) * (-pl * 10.).exp())
            + 0.22 * tone(1.002 * m + 0.008))
            * release(pl, 0.004, if airy { 0.19 } else { 0.105 })
            * if phrase == 0 { 0.09 } else { 0.148 };
        let bar_t = (tick % 4.) / beats;
        let pad_env = release(
            bar_t,
            if airy { 0.16 } else { 0.052 },
            if airy { 2.1 } else { 0.72 },
        ) * (1. - (1. - (4. / beats - bar_t) / 0.051).clamp(0., 1.));
        let mut pad = [0., 0.];
        for j in 0..4 {
            phase[j] = (phase[j] + chord[j] * (1. + (j as f64 - 1.5) * 0.0009) / rate).fract();
            pad[j % 2] += tone(phase[j] + 0.041 * tone(phase[j] * 2.))
                * pad_env
                * if quiet || airy { 0.058 } else { 0.04 };
        }
        sub = (sub + bass_hz / rate).fract();
        let wub = tone(tick * if variant.is_multiple_of(3) { 0.75 } else { 0.5 }) * 0.5 + 0.5;
        let release_time = (tick * 2.).fract();
        let low_env = (release_time * 22.).min(1.)
            * ((1. - release_time) * 12.).min(1.)
            * (1. - 0.78 * (-k * 19.).exp());
        let low = (tone(sub)
            + harmonic * (0.12 + 0.19 * wub) * tone(2. * sub + 0.1 * wub * tone(4. * sub)))
            * low_env
            * if drop {
                0.42
            } else if quiet {
                0.04
            } else {
                0.175
            };
        let lift = if matches!(phrase, 1 | 5) {
            let p = (bar % 8) as f64 / 8. + (tick % 4.) / 32.;
            0.082 * p * p * (white - noise_low)
        } else {
            0.
        };
        let echo = delay[frame % delay.len()];
        let pan = tone(tick / 16. + variant as f64 * 0.31);
        let dry = [
            bell * (1. + pan * 0.44) + pad[0],
            bell * (1. - pan * 0.44) + pad[1],
        ];
        let pos = frame % delay.len();
        delay[pos] = [dry[1] + 0.34 * echo[1], dry[0] + 0.34 * echo[0]];
        width += 0.53 * (hat - width);
        let fade = ((frames - frame) as f64 / (rate * 0.07)).min(1.);
        for j in 0..2 {
            let hats = if j == 0 {
                hat * 0.95
            } else {
                0.65 * hat + 0.5 * width
            };
            let value =
                (drum + snare + low + hats + lift + dry[j] + 0.35 * echo[j]).tanh() * 0.77 * fade;
            out.write_all(&((value * 32767.).round() as i16).to_le_bytes())?;
        }
    }
    Ok(())
}
