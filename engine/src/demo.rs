//! Four original, deterministic 174 BPM breakbeat studies. No samples or soundfonts.
use super::*;
use anyhow::Result;
use std::{f64::consts::TAU, path::Path};

pub const TITLES: [&str; 4] = [
    "Glass Orchard",
    "Daybreak Wire",
    "Thread the Rain",
    "Apricot Static",
];
pub const LENGTH: f64 = 96.;

fn osc(phase: f64) -> f64 {
    (TAU * phase).sin()
}
fn note(n: f64) -> f64 {
    440. * 2f64.powf((n - 69.) / 12.)
}

pub fn marks(index: usize) -> Marks {
    Marks {
        bpm: 174.,
        grid: 0.,
        cue: if index % 2 == 1 { bars(16.) as f64 } else { 0. },
        drop: bars(32.) as f64,
        ..Default::default()
    }
}

pub fn synth(index: usize, count: usize, emit: impl FnMut([i16; 2]) -> Result<()>) -> Result<()> {
    synth_at(index, 174., count, emit)
}

pub(crate) fn synth_at(
    index: usize,
    bpm: f64,
    count: usize,
    mut emit: impl FnMut([i16; 2]) -> Result<()>,
) -> Result<()> {
    let right = index % 2 == 1;
    let variant = index >= 2;
    let mut seed = 0x684e_b5d1u32.wrapping_add(index as u32 * 101);
    let mut prev = 0.;
    let mut echo = vec![0.; (beat(bpm) * 0.75).round() as usize];
    let mut delay = 0;
    let mut sub_phase = 0.;
    let mut pad_phase = 0.;
    let mut top_phase = 0.;
    let mut sweep = 0.;
    let roots = [26., 26., 22., 24., 26., 29., 22., 24.];
    let themes = [
        [
            12., 7., 0., 7., 15., 12., 7., 3., 0., 3., 12., 7., 5., 3., 0., -5.,
        ],
        [
            7., 3., 7., 10., 12., 10., 7., 3., 17., 15., 12., 7., 10., 7., 3., 7.,
        ],
        [
            0., 3., 7., 12., 19., 15., 12., 7., 5., 12., 15., 7., 0., 3., 7., 5.,
        ],
        [
            19., 15., 12., 10., 7., 12., 5., 3., 7., 12., 15., 19., 17., 12., 10., 7.,
        ],
    ];
    let spb = 60. / bpm;
    for i in 0..count {
        let sec = i as f64 / HZ;
        // Trigger the beat on its nearest sample, including rounded-down cue positions.
        let beats = (sec + 0.5 / HZ) / spb;
        let bar = (beats / 4.) as usize;
        let q = beats % 4.;
        let step = (q * 4.) as usize;
        let frac = (q * 4.).fract();
        let st = frac * spb / 4.;
        let root = roots[(bar / 2) % 8];
        let heavy = (32..64).contains(&bar) || (72..88).contains(&bar);
        let fill = bar % 8 == 7;
        let intro = (bar < 8 || (64..68).contains(&bar)) as u8 as f64;
        let build = if bar % 32 >= 28 && bar < 32 {
            (beats % 128. - 112.) / 16.
        } else {
            0.
        };
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        let noise = seed as f64 / 2147483648. - 1.;
        let white = noise - prev;
        prev = noise;
        let kick_at = if variant && bar % 2 == 1 { 2.25 } else { 2.5 };
        let kt = if q >= kick_at { q - kick_at } else { q } * spb;
        let punch = osc(49. * kt + 2.35 * (1. - (-57. * kt).exp()) + 0.088) * (-21. * kt).exp();
        let kick =
            (punch * 0.64 + 0.12 * white * (-390. * kt).exp()) * if right { 0.88 } else { 1. };
        let nt = ((q + 1.) % 2.) * spb;
        let snare = (osc((if right { 212. } else { 185. }) * nt + 0.6 * (1. - (-85. * nt).exp()))
            * 0.24
            * (-32. * nt).exp()
            + noise * 0.32 * (-21. * nt).exp())
            * (1. - intro * 0.45);
        let ghost = if (step == 7 && !right) || (step == 9 && right) || (fill && step >= 12) {
            noise * 0.105 * (-50. * st).exp()
        } else {
            0.
        };
        let accent = if step % 4 == 2 {
            0.085
        } else if step.is_multiple_of(2) {
            0.038
        } else {
            0.021
        };
        let hat = white * accent * (-if step == 14 { 20. } else { 88. } * st).exp();
        let roll = build * build * noise * 0.15 * (-35. * st).exp();
        let bass_note = if heavy && step >= 12 && bar % 2 == 1 {
            root + 7.
        } else {
            root
        };
        sub_phase = (sub_phase + note(bass_note) / HZ).fract();
        let wobble = 0.5 + 0.5 * osc(beats * if right { 0.75 } else { 0.5 } + 0.6);
        let grit = if heavy { 0.32 + 0.4 * wobble } else { 0.08 };
        let duck = (kt * 17.).min(1.) * (1. - 0.5 * (-18. * nt).exp());
        let bass = (osc(sub_phase)
            + grit * osc(2. * sub_phase + 0.21 * osc(3. * sub_phase))
            + 0.24 * grit * osc(5. * sub_phase))
            * duck
            * if heavy { 0.36 } else { 0.18 };
        pad_phase = (pad_phase + note(root + 24.) / HZ).fract();
        let pad = (osc(pad_phase) + 0.38 * osc(3. * pad_phase) + 0.20 * osc(5. * pad_phase))
            * (0.04 + 0.02 * osc(beats / 8.));
        let part = if right {
            (beats * 2.) as usize
        } else {
            beats as usize
        };
        let pitch = themes[index][part % 16];
        top_phase = (top_phase + note(62. + pitch + if variant { -12. } else { 0. }) / HZ).fract();
        let gate = if right {
            (beats * 2.).fract()
        } else {
            beats.fract()
        };
        let env = (gate * 32.).min(1.) * (-gate * if heavy { 4. } else { 3. }).exp();
        let call = if (bar / 2) % 2 == right as usize {
            0.16
        } else {
            0.055
        };
        let synth =
            (osc(top_phase) + 0.3 * osc(top_phase * 2. + 0.13 * osc(beats / 4.))) * call * env;
        let ringing = echo[delay];
        echo[delay] = synth + ringing * 0.36;
        delay = (delay + 1) % echo.len();
        sweep = (sweep + (150. + 1700. * build * build) / HZ).fract();
        let rise = build * (0.045 * osc(sweep) + 0.035 * noise);
        let pilot = 0.021 * osc([293.665, 440., 349.228, 523.251][index] * sec + 0.125);
        let out = (kick
            + snare
            + ghost
            + hat
            + roll
            + bass
            + pad
            + synth
            + ringing * 0.44
            + rise
            + pilot)
            * 0.58;
        let fade = ((count - i) as f64 / 2400.).min(1.);
        // Quantize to even units. Constant pan ratios let the test unmix the final WAV.
        let x = (out.tanh() * fade * 14500.).round() as i16;
        emit(if right { [x, 2 * x] } else { [2 * x, x] })?;
    }
    Ok(())
}

/// One study as the 16-bit WAV file `generate` writes, and the samples a
/// deck decodes from it. The browser builds its crate from this, in memory.
pub fn study(n: usize) -> Result<(Vec<u8>, Vec<Stereo>)> {
    let frames = bars(LENGTH) as usize;
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut file = std::io::Cursor::new(Vec::with_capacity(frames * 4 + 64));
    let mut data = Vec::with_capacity(frames);
    let mut wav = hound::WavWriter::new(&mut file, spec)?;
    synth(n, frames, |s| {
        wav.write_sample(s[0])?;
        wav.write_sample(s[1])?;
        data.push(s.map(|x| f32::from(x) / 32768.));
        Ok(())
    })?;
    wav.finalize()?;
    Ok((file.into_inner(), data))
}

pub fn generate(dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    let mut entries = vec![];
    for (n, name) in TITLES.iter().enumerate() {
        let file = format!("Selecta Lab - {name}.wav");
        let path = dir.join(&file);
        std::fs::write(&path, study(n)?.0)?;
        let mut e = scan(&path)?;
        e.path = file.into();
        e.marks = marks(n);
        e.tagged = true;
        e.has_grid = true;
        e.key = "Dm".into();
        entries.push(e);
    }
    std::fs::write(dir.join("crate.json"), serde_json::to_vec_pretty(&entries)?)?;
    Ok(())
}
