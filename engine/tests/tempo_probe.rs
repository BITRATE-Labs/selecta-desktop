//! Level and limiter probe for tempo changes on real music.
//! SELECTA_PROBE=<audio file> cargo test --release -p selecta-engine --test tempo_probe -- --ignored --nocapture
//! Optional SELECTA_PROBE_OUT=<dir> keeps the master renders for listening.
use selecta_engine::*;

#[test]
#[ignore = "needs a real track in SELECTA_PROBE"]
fn level_and_limiter_across_tempo() -> anyhow::Result<()> {
    let Some(path) = std::env::var_os("SELECTA_PROBE") else {
        return Ok(());
    };
    let out_dir = std::env::var_os("SELECTA_PROBE_OUT").map(std::path::PathBuf::from);
    let entry = scan(std::path::Path::new(&path))?;
    let clip = decode(&entry)?;
    let seconds = 20;
    let start = (clip.frames() / 3) as f64;
    println!(
        "lock pitch | deck peak  rms  crest dB | over-ceiling % | limiter busy % mean/max GR dB | master peak dBFS, % samples in soft clip"
    );
    // With an output folder, also keep each render with the limiter off.
    // Every file is 8 dB down, so the pairs compare at the same level.
    let limiters: &[bool] = if out_dir.is_some() {
        &[true, false]
    } else {
        &[true]
    };
    for (lock, pitch, &limiter) in [false, true]
        .into_iter()
        .flat_map(|l| [0., 2., 6., -6., 8.].map(|p| (l, p)))
        .flat_map(|(l, p)| limiters.iter().map(move |x| (l, p, x)))
    {
        {
            let mut m = Mixer::default();
            m.board.output = MasterBus {
                limiter,
                ..MasterBus::performance()
            };
            m.clips[0] = Some(clip.clone());
            m.board.decks[0] = Deck {
                id: entry.id,
                length: clip.frames(),
                playing: true,
                pos: start,
                marks: entry.marks,
                rev: 1,
                starts: 1,
                lock,
                pitch,
                ..Default::default()
            };
            let mut frames = vec![Output::default(); BLOCK];
            let (mut peak, mut power, mut n, mut over) = (0f32, 0f64, 0usize, 0usize);
            let (mut busy, mut total, mut worst, mut blocks) = (0usize, 0f64, 0f32, 0usize);
            let (mut master_peak, mut clipped) = (0f32, 0usize);
            let knee = 10f32.powf((m.board.output.ceiling - 1.5) / 20.);
            let mut wav = match &out_dir {
                Some(dir) => {
                    std::fs::create_dir_all(dir)?;
                    Some(hound::WavWriter::create(
                        dir.join(format!(
                            "{}{pitch:+} limiter {}.wav",
                            if lock { "lock" } else { "free" },
                            if limiter { "on" } else { "off" }
                        )),
                        hound::WavSpec {
                            channels: 2,
                            sample_rate: RATE,
                            bits_per_sample: 24,
                            sample_format: hound::SampleFormat::Int,
                        },
                    )?)
                }
                None => None,
            };
            while n < seconds * RATE as usize {
                let levels = m.render(&mut frames);
                blocks += 1;
                busy += usize::from(levels.limiting > 0.05);
                total += f64::from(levels.limiting);
                worst = worst.max(levels.limiting);
                for f in &frames {
                    for x in f.a {
                        peak = peak.max(x.abs());
                        power += f64::from(x * x);
                        over += usize::from(x.abs() > 0.8414);
                    }
                    for x in f.master {
                        master_peak = master_peak.max(x.abs());
                        clipped += usize::from(x.abs() > knee);
                    }
                    if let Some(w) = &mut wav {
                        for x in f.master {
                            w.write_sample(
                                (x * 0.4).clamp(-1., 1.).mul_add(8388607., 0.).round() as i32
                            )?;
                        }
                    }
                }
                n += frames.len();
            }
            if let Some(w) = wav {
                w.finalize()?;
            }
            let rms = 10. * (power / (2 * n) as f64).log10();
            let pk = 20. * peak.log10();
            if !limiter {
                continue;
            }
            println!(
                "{:4} {pitch:+5.1} | {pk:6.2} {rms:6.2} {:5.2} | {:6.3} | {:5.1} {:5.2} {:5.2} | {:6.2} {:6.3}",
                if lock { "on" } else { "off" },
                f64::from(pk) - rms,
                100. * over as f64 / (2 * n) as f64,
                100. * busy as f64 / blocks as f64,
                total / blocks as f64,
                worst,
                20. * master_peak.log10(),
                100. * clipped as f64 / (2 * n) as f64
            );
        }
    }
    Ok(())
}

fn crest(x: &[Stereo]) -> (f64, f64) {
    let peak = x.iter().flatten().fold(0f32, |a, b| a.max(b.abs()));
    let power = x
        .iter()
        .flatten()
        .map(|v| f64::from(*v).powi(2))
        .sum::<f64>()
        / (2 * x.len()) as f64;
    (20. * f64::from(peak).log10(), 10. * power.log10())
}

/// Where does the extra peak come from? Flat-topped notes, a kick, noise.
#[test]
#[ignore = "diagnostic print"]
fn crest_by_material() {
    use std::f64::consts::TAU;
    let n = RATE as usize * 6;
    let mut seed = 7u32;
    let mut noise = move || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 8) as f32 / 8388608. - 1.
    };
    let clipped = |hz: f64, i: usize| ((TAU * hz * i as f64 / HZ).sin() * 6.).tanh() as f32 * 0.5;
    let kick = |i: usize| {
        let t = (i % 16552) as f64 / HZ; // 174 BPM
        ((TAU * (48. * t + 90. * (1. - (-t * 30.).exp()) / 30.)).sin() * (-t * 9.).exp() * 3.)
            .tanh() as f32
            * 0.5
    };
    let cases: Vec<(&str, Vec<Stereo>)> = vec![
        (
            "clipped 55 Hz note",
            (0..n).map(|i| [clipped(55., i); 2]).collect(),
        ),
        (
            "clipped 55+82.4 Hz",
            (0..n)
                .map(|i| [(clipped(55., i) + clipped(82.4, i)) * 0.5; 2])
                .collect(),
        ),
        (
            "clipped 440 Hz note",
            (0..n).map(|i| [clipped(440., i); 2]).collect(),
        ),
        ("kick only", (0..n).map(|i| [kick(i); 2]).collect()),
        (
            "kick over clipped 55",
            (0..n)
                .map(|i| [(kick(i) + clipped(55., i)).clamp(-0.5, 0.5); 2])
                .collect(),
        ),
        ("white noise", (0..n).map(|_| [noise() * 0.3; 2]).collect()),
    ];
    for (name, input) in cases {
        let (p0, r0) = crest(&input[RATE as usize..RATE as usize * 4]);
        print!("{name:22} in crest {:5.2}", p0 - r0);
        for pitch in [0.5, 2., 6., -6.] {
            let mut m = Mixer::default();
            let id = Id([43; 32]);
            m.board.decks[0] = Deck {
                id,
                length: input.len(),
                playing: true,
                lock: true,
                pitch,
                ..Default::default()
            };
            m.clips[0] = Some(std::sync::Arc::new(Clip::new(id, input.clone())));
            let mut out = vec![Output::default(); RATE as usize * 4];
            m.render(&mut out);
            let a: Vec<Stereo> = out[RATE as usize..].iter().map(|o| o.a).collect();
            let (p, r) = crest(&a);
            print!(
                " | {pitch:+}%: crest {:+5.2} rms {:+5.2}",
                p - r - (p0 - r0),
                r - r0
            );
        }
        println!();
    }
}
