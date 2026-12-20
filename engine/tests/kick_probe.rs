//! Where does a lone kick's energy go under Key Lock? Compares every output
//! hit with its source hit: level, peak and waveform correlation.
//! cargo test --release -p selecta-engine --test kick_probe -- --ignored --nocapture
use selecta_engine::*;
use std::{f64::consts::TAU, sync::Arc};

const PERIOD: usize = 16552; // 174 BPM
// The first 50 ms of a hit must be the same kick. Later, a stretcher has to
// shorten or lengthen the decay somewhere.
const HEAD: usize = 2400;

fn kick(i: usize, drive: f64, sweep: f64) -> f32 {
    let t = (i % PERIOD) as f64 / HZ;
    let x = (TAU * (48. * t + sweep * (1. - (-t * 30.).exp()) / 30.)).sin() * (-t * 9.).exp();
    if drive > 0. {
        (x * drive).tanh() as f32 * 0.5
    } else {
        x as f32 * 0.5
    }
}

fn render(input: &[Stereo], pitch: f64, seconds: usize) -> Vec<f32> {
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
    m.clips[0] = Some(Arc::new(Clip::new(id, input.to_vec())));
    let mut out = vec![Output::default(); seconds * RATE as usize];
    m.render(&mut out);
    out.into_iter().map(|o| o.a[0]).collect()
}

struct Hit {
    lag: i64,
    rms: f64,
    peak: f64,
    ncc: f64,
    early_rms: f64,
    peak_at: usize,
}

/// Best-aligned comparison of output[at..] with source[src..], `len` long.
fn compare(out: &[f32], at: usize, src: &[f32], len: usize) -> Hit {
    let db = |x: f64| 10. * x.log10();
    let s = &src[..HEAD];
    let es: f64 = s.iter().map(|x| f64::from(*x).powi(2)).sum();
    let mut best = (f64::MIN, 0i64);
    for lag in -300i64..=300 {
        let o = &out[(at as i64 + lag) as usize..][..HEAD];
        let dot: f64 = o
            .iter()
            .zip(s)
            .map(|(a, b)| f64::from(*a) * f64::from(*b))
            .sum();
        let eo: f64 = o.iter().map(|x| f64::from(*x).powi(2)).sum();
        let r = dot / (es * eo).sqrt();
        if r > best.0 {
            best = (r, lag);
        }
    }
    let (o, s) = (&out[(at as i64 + best.1) as usize..][..len], &src[..len]);
    let eo: f64 = o.iter().map(|x| f64::from(*x).powi(2)).sum();
    let es: f64 = s.iter().map(|x| f64::from(*x).powi(2)).sum();
    let pk = |x: &[f32]| x.iter().fold(0f32, |a, b| a.max(b.abs())) as f64;
    let e2 = |x: &[f32]| x[..HEAD].iter().map(|v| f64::from(*v).powi(2)).sum::<f64>();
    Hit {
        lag: best.1,
        rms: db(eo / es),
        peak: 2. * db(pk(o) / pk(s)),
        ncc: best.0,
        early_rms: db(e2(o) / e2(s)),
        peak_at: (0..len)
            .max_by(|a, b| o[*a].abs().total_cmp(&o[*b].abs()))
            .unwrap(),
    }
}

#[test]
#[ignore = "diagnostic print"]
fn kick_hits() {
    for (name, drive, sweep) in [
        ("tanh kick", 3., 90.),
        ("clean kick", 0., 90.),
        ("clean 48 Hz no sweep", 0., 0.),
    ] {
        let input: Vec<Stereo> = (0..RATE as usize * 8)
            .map(|i| [kick(i, drive, sweep); 2])
            .collect();
        let mono: Vec<f32> = input.iter().map(|s| s[0]).collect();
        for pitch in [6., -6., 2.] {
            let speed = 1. + pitch / 100.;
            let out = render(&input, pitch, 5);
            let mut rows = Vec::new();
            for k in 1.. {
                let at = (k as f64 * PERIOD as f64 / speed).round() as usize;
                if at + PERIOD + 400 > out.len() {
                    break;
                }
                // A full hit at the slower speed still fits in one period.
                let len = (PERIOD as f64 / speed.max(1.)) as usize - 400;
                let h = compare(&out, at, &mono[k * PERIOD..], len);
                rows.push((at % 768, h));
            }
            let mean = |f: &dyn Fn(&Hit) -> f64| {
                rows.iter().map(|(_, h)| f(h)).sum::<f64>() / rows.len() as f64
            };
            println!(
                "{name:22} {pitch:+}%: mean hit rms {:+.2} dB, head rms {:+.2} dB, peak {:+.2} dB, head ncc {:.4}, worst ncc {:.4}, worst |lag| {}",
                mean(&|h| h.rms),
                mean(&|h| h.early_rms),
                mean(&|h| h.peak),
                mean(&|h| h.ncc),
                rows.iter().map(|(_, h)| h.ncc).fold(1., f64::min),
                rows.iter().map(|(_, h)| h.lag.abs()).max().unwrap()
            );
            for (phase, h) in &rows {
                println!(
                    "    hop phase {phase:3} lag {:+4} rms {:+.2} early {:+.2} peak {:+.2} ncc {:.4} peak at {}",
                    h.lag, h.rms, h.early_rms, h.peak, h.ncc, h.peak_at
                );
            }
        }
    }
}

fn amplitude(out: &[f32], hz: f64) -> f64 {
    let (mut a, mut b) = (0., 0.);
    for (n, s) in out.iter().enumerate() {
        let (i, q) = (TAU * hz * n as f64 / HZ).sin_cos();
        a += f64::from(*s) * i;
        b += f64::from(*s) * q;
    }
    a.hypot(b) * 2. / out.len() as f64
}

/// A held sub under the kicks must keep its pitch. Tracked phases may not
/// restart at every hit.
#[test]
#[ignore = "diagnostic print"]
fn sub_under_kicks() {
    for (hz, level) in [(55., 0.25f64), (41., 0.25), (98., 0.15)] {
        let input: Vec<Stereo> = (0..RATE as usize * 8)
            .map(|i| {
                [kick(i, 3., 90.) * 0.8 + (level * (TAU * hz * i as f64 / HZ).sin()) as f32; 2]
            })
            .collect();
        for pitch in [6., -6., 2.] {
            let out = render(&input, pitch, 4);
            let out = &out[RATE as usize..];
            let on = amplitude(out, hz) / level;
            let off = amplitude(out, hz * (1. + pitch / 100.)) / level;
            // The weakest quarter second shows a dip where hits restart it.
            let weakest = out
                .windows(12000)
                .step_by(1200)
                .map(|w| amplitude(w, hz) / level)
                .fold(9., f64::min);
            println!(
                "{hz} Hz sub under kicks {pitch:+}%: level {on:.4}, weakest 250ms {weakest:.4}, shifted {off:.4}"
            );
        }
    }
}
