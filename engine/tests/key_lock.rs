//! Check pitch in *each* voice, especially sub bass. Counting zero crossings
//! of a single mid-range sine doesn't find unlocked lows or smeared chords.
use selecta_engine::*;
use std::{f64::consts::TAU, sync::Arc};

fn render(input: Vec<Stereo>, pitch: f64, seconds: usize) -> Vec<Stereo> {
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
    m.clips[0] = Some(Arc::new(Clip::new(id, input)));
    let mut out = vec![Output::default(); seconds * RATE as usize];
    m.render(&mut out);
    assert!((m.board.decks[0].pos - seconds as f64 * HZ * (1. + pitch / 100.)).abs() < 0.01);
    out.into_iter().map(|o| o.a).collect()
}
fn tone(n: usize, hz: f64) -> f32 {
    (TAU * hz * n as f64 / HZ).sin() as f32
}
fn amplitude(out: &[Stereo], hz: f64, channel: usize) -> f64 {
    let (mut a, mut b) = (0., 0.);
    for (n, s) in out.iter().enumerate() {
        let (i, q) = (TAU * hz * n as f64 / HZ).sin_cos();
        a += s[channel] as f64 * i;
        b += s[channel] as f64 * q;
    }
    a.hypot(b) * 2. / out.len() as f64
}
#[test]
fn locked_sub_and_high_notes_do_not_follow_tempo() {
    let mut worst = 1.0_f64;
    for (hz, pitch) in [
        (50., 8.),
        (100., 8.),
        (440., 8.),
        (43., 4.7),
        (55., -6.),
        (997., -8.),
    ] {
        let input = (0..RATE as usize * 2)
            .map(|i| [tone(i, hz) * 0.3; 2])
            .collect();
        let out = render(input, pitch, 1);
        let target = amplitude(&out, hz, 0);
        let off = amplitude(&out, hz * (1. + pitch / 100.), 0);
        let power = out.iter().map(|s| f64::from(s[0]).powi(2)).sum::<f64>() / HZ;
        let purity = target.powi(2) / (2. * power);
        eprintln!(
            "{hz} Hz at {pitch:+}%: level={target:.4}, target power={:.3}%, shifted={off:.4}",
            purity * 100.
        );
        assert!(out.iter().all(|s| (s[0] - s[1]).abs() < 0.00002));
        worst = worst.min(purity).min(target / 0.30);
    }
    assert!(worst > 0.97, "weak or detuned note: {worst}");
}
#[test]
fn stereo_chord_preserves_all_partials_and_width() {
    let notes = [
        (50., 0.22),
        (247., 0.13),
        (311., 0.125),
        (370., 0.1),
        (1103., 0.09),
        (7211., 0.06),
    ];
    let mut worst = 1_f64;
    for pitch in [8., -6., 3.5, 16.] {
        let input = (0..RATE as usize * 3)
            .map(|i| {
                let mut s = [0., 0.];
                for (k, (hz, gain)) in notes.into_iter().enumerate() {
                    let y = tone(i, hz) * gain;
                    s[0] += y;
                    s[1] += if k == 3 || k == 5 { -y } else { y };
                }
                s
            })
            .collect();
        let out = render(input, pitch, 2);
        let ratios = notes.map(|(f, g)| amplitude(&out, f, 0) / f64::from(g));
        eprintln!("chord {pitch:+}%: {ratios:.3?}");
        for (k, (f, g)) in notes.iter().enumerate() {
            worst = worst
                .min(ratios[k])
                .min(amplitude(&out, *f, 1) / f64::from(*g));
        }
        let mono: Vec<_> = out.iter().map(|s| [s[0] + s[1]; 2]).collect();
        assert!(amplitude(&mono, 370., 0) < 0.004);
    }
    assert!(worst > 0.88, "lost a note: {worst}");
}
#[test]
fn returning_the_fader_to_zero_does_not_jump_phase() {
    let id = Id([7; 32]);
    let mut m = Mixer::default();
    let n = 48000;
    m.clips[0] = Some(Arc::new(Clip::new(
        id,
        (0..n).map(|i| [0.5 * tone(i, 50.); 2]).collect(),
    )));
    m.board.decks[0] = Deck {
        id,
        length: n,
        lock: true,
        pitch: 8.,
        playing: true,
        ..Default::default()
    };
    let mut audio = vec![Output::default(); n / 2];
    m.render(&mut audio[..15531]);
    m.board.decks[0].pitch = 0.;
    m.render(&mut audio[15531..]);
    let peak = audio
        .windows(2)
        .map(|v| (v[0].a[0] - v[1].a[0]).abs())
        .fold(0_f32, f32::max);
    assert!(peak < 0.012, "phase step {peak}");
    // The playhead has a fractional position after returning the fader.
    // Compare with the analytic tone, independent of the interpolation.
    for (i, frame) in audio.iter().enumerate().skip(19200) {
        let pos = m.board.decks[0].pos - (audio.len() - i) as f64;
        let expected = (TAU * 50. * pos / HZ).sin() as f32 * 0.5;
        assert!((frame.a[0] - expected).abs() < 0.000002, "position {pos}");
    }
}

#[test]
fn fractional_alignment_at_original_speed_preserves_cymbal_frequencies() {
    let mut m = Mixer::default();
    let id = Id([79; 32]);
    let input = (0..60000)
        .map(|n| [0.3 * tone(n, 15500.); 2])
        .collect::<Vec<_>>();
    m.board.decks[0] = Deck {
        id,
        length: input.len(),
        playing: true,
        lock: true,
        pos: 126.5,
        ..Default::default()
    };
    m.clips[0] = Some(Arc::new(Clip::new(id, input)));
    let mut frames = vec![Output::default(); 48000];
    m.render(&mut frames);
    let stereo: Vec<_> = frames.iter().map(|f| f.a).collect();
    let actual = amplitude(&stereo, 15500., 0);
    eprintln!("fractional sync at original speed: {actual:.4}, expected 0.3");
    assert!((actual - 0.3).abs() < 0.001);
}

#[test]
fn bringing_a_running_second_deck_up_to_174_keeps_the_bass_in_tune() {
    let mut m = Mixer::default();
    m.board.tempo_master = Some(0);
    let mut seed = 0x31f3c211;
    for (i, bpm) in [174., 164.].into_iter().enumerate() {
        let id = Id([83 + i as u8; 32]);
        let input = (0..144000)
            .map(|n| {
                if i == 0 {
                    [0.22 * tone(n, 82.); 2]
                } else {
                    break_and_bass(n, &mut seed)
                }
            })
            .collect::<Vec<_>>();
        m.board.decks[i] = Deck {
            id,
            length: input.len(),
            playing: true,
            lock: true,
            marks: Marks {
                bpm,
                ..Default::default()
            },
            ..Default::default()
        };
        m.clips[i] = Some(Arc::new(Clip::new(id, input)));
    }
    let mut frames = vec![Output::default(); 96000];
    let mut expected = 0.;
    for (k, block) in frames.chunks_mut(480).enumerate() {
        let up = ((k as f64 - 10.) / 50.).clamp(0., 1.);
        m.board.decks[1].pitch = up * 100. * (174. / 164. - 1.);
        if k == 60 {
            m.board.decks[1].leader = 0;
            m.board.decks[1].sync = true;
        }
        expected += 480. * (1. + up * (174. / 164. - 1.));
        m.render(block);
    }
    assert_eq!(m.board.decks[0].pos, 96000.);
    assert!((m.board.decks[1].pos - expected).abs() < 0.001);
    assert!(
        frames
            .iter()
            .enumerate()
            .all(|(n, f)| f.a == [0.22 * tone(n, 82.); 2])
    );
    let bed: Vec<_> = frames.iter().map(|s| s.b).collect();
    let after = &bed[48000..];
    let low = amplitude(after, 46., 0);
    let shifted = amplitude(after, 46. * 174. / 164., 0);
    let weakest = bed
        .windows(12000)
        .step_by(2400)
        .map(|x| amplitude(x, 46., 0))
        .fold(1., f64::min);
    eprintln!(
        "164 to 174 in motion: 46 Hz level {low:.4}, weakest 250ms {weakest:.4}, shifted {shifted:.4}"
    );
    assert!(low > 0.18 && weakest > 0.163 && shifted < 0.025);
}
#[test]
fn isolated_attacks_land_once_on_the_output_grid() {
    let mut worst = 0;
    for pitch in [8., -8., 16., 3.5] {
        let mut input = vec![[0.; 2]; RATE as usize * 3];
        let step = beat(174.) / 2.;
        for n in 0..11 {
            let i = (n as f64 * step).round() as usize;
            input[i] = [0.8, -0.4];
        }
        let out = render(input, pitch, 2);
        assert!((out[0][0] - 0.8).abs() < 0.00001);
        for n in 1..11 {
            let aim = (n as f64 * step / (1. + pitch / 100.)).round() as usize;
            let window = &out[aim - 2000..aim + 2000];
            let (index, peak) = window
                .iter()
                .enumerate()
                .max_by(|(_, a), (_, b)| a[0].abs().total_cmp(&b[0].abs()))
                .unwrap();
            let late = index.abs_diff(2000);
            worst = worst.max(late);
            let ghost = window
                .iter()
                .enumerate()
                .filter(|(j, _)| j.abs_diff(index) > 96)
                .map(|(_, s)| s[0].abs())
                .fold(0.0_f32, f32::max);
            assert!(
                peak[0] > 0.52 && ghost < 0.08,
                "{pitch}, hit {n}, offset {late}, peak {peak:?}, secondary {ghost}"
            );
        }
    }
    eprintln!("worst attack error {worst} frames");
    assert!(worst <= 24);
}

#[test]
fn bass_is_stable_under_percussion() {
    let mut x = vec![[0.; 2]; RATE as usize * 3];
    for (n, s) in x.iter_mut().enumerate() {
        let y =
            0.23 * tone(n, 50.) + 0.12 * tone(n, 354.) + 0.1 * tone(n, 440.) + 0.09 * tone(n, 636.);
        let k = n % (beat(174.) as usize / 2);
        let hit = (k as f32 * -0.015).exp()
            * ((n as u32).wrapping_mul(0x80f369f1).rotate_left(15) as i32 as f32 / i32::MAX as f32);
        *s = [y + 0.68 * hit, y + 0.39 * hit];
    }
    let y = render(x, 8., 2);
    let ratios = [(50., 0.23), (354., 0.12), (440., 0.1), (636., 0.09)]
        .map(|(hz, g)| amplitude(&y, hz, 0) / g);
    eprintln!("drums + sub + chord at +8%: {ratios:.4?}");
    assert!(ratios.iter().all(|r| *r > 0.86));
}

// A bright stereo rhythm playing under a sustained sub and a changing synth.
// This is deliberately *not* a train of isolated impulses separated by silence.
fn break_and_bass(n: usize, state: &mut u32) -> Stereo {
    let mut noise = || {
        *state ^= *state << 13;
        *state ^= *state >> 17;
        *state ^= *state << 5;
        *state as i32 as f32 / i32::MAX as f32
    };
    let beat = n as f64 / beat(164.);
    let hat = ((beat * 4.).fract() * -1.7).exp() as f32;
    let snare = (((beat + 1.) % 2.) * -6.1).exp() as f32;
    let bed = 0.19 * tone(n, 46.)
        + 0.12 * tone(n, 248.)
        + 0.073 * tone(n, 372.)
        + 0.07 * tone(n, 1861.) * tone(n, 3.);
    let common = (0.19 * snare + 0.08 * hat) * noise();
    let width = 0.065 * hat * noise();
    [bed + common - width, bed + common + width]
}

#[test]
fn a_faster_break_keeps_the_top_end_and_stereo_bed() {
    let mut seed = 0x1eaf3a21;
    let input: Vec<_> = (0..RATE as usize * 2)
        .map(|n| break_and_bass(n, &mut seed))
        .collect();
    let energy = |x: &[Stereo]| {
        let mut side = 0.;
        let mut bright = 0.;
        for w in x.windows(2) {
            side += f64::from(w[0][0] - w[0][1]).powi(2);
            bright += f64::from(w[0][0] + w[0][1] - w[1][0] - w[1][1]).powi(2);
        }
        [side / x.len() as f64, bright / x.len() as f64]
    };
    let mut worst = 0.0_f64;
    for rate in [174. / 172., 174. / 164., 1.08, 0.96] {
        let output = render(input.clone(), (rate - 1.) * 100., 1);
        let heard = energy(&output[4800..]);
        let truth = energy(&input[(4800. * rate) as usize..(HZ * rate) as usize]);
        let change: [f64; 2] = std::array::from_fn(|i| 10. * (heard[i] / truth[i]).log10());
        eprintln!("tempo {rate:.5}, stereo side / bright rhythm change {change:.2?} dB");
        for v in change {
            worst = worst.max(v.abs());
        }
        assert!(amplitude(&output, 46., 0) > 0.17);
    }
    assert!(
        worst < 1.6,
        "lost percussion or stereo width by {worst:.2} dB"
    );
}

#[test]
fn key_lock_keeps_a_continuous_bright_layer_between_accents() {
    // A sustained stereo cymbal wash. The phase is diffuse and has no
    // stable pitched peaks; the sub underneath it must still stay pitched.
    let mut seed = 0x17dc1821_u32;
    let input: Vec<Stereo> = (0..RATE as usize * 2)
        .map(|n| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let width = (seed as i32 as f32 / i32::MAX as f32) * 0.11;
            let center = 0.23 * tone(n, 50.) + 0.15 * tone(n, 320.) + 0.085 * tone(n, 650.);
            [center + width, center - width]
        })
        .collect();
    let rms = |x: &[Stereo]| {
        let e = x
            .iter()
            .map(|s| f64::from(s[0] - s[1]).powi(2))
            .sum::<f64>()
            / x.len() as f64;
        10. * e.log10()
    };
    let mut worst = 0.0_f64;
    for pitch in [0.58, 1.1, 3.5, 6.1, 8., -6.] {
        let y = render(input.clone(), pitch, 1);
        let reference = rms(&input);
        let avg = rms(&y[4800..]) - reference;
        let quiet = y[4800..]
            .as_chunks::<2400>()
            .0
            .iter()
            .map(|s| rms(s) - reference)
            .fold(0., f64::min);
        eprintln!("wash {pitch:+}%: level change {avg:.2} dB, weakest 50ms {quiet:.2} dB");
        worst = worst.max(avg.abs()).max(quiet.abs());
        assert!(amplitude(&y, 50., 0) > 0.205);
    }
    assert!(
        worst < 1.8,
        "continuous cymbals lost {worst:.2} dB with Key Lock"
    );
}

#[test]
fn unlocked_fader_preserves_the_high_end_without_foldback() {
    let mut m = Mixer::default();
    let id = Id([76; 32]);
    let input = (0..RATE as usize * 2)
        .map(|i| [0.3 * tone(i, 15500.), 0.3 * tone(i, 23500.)])
        .collect::<Vec<_>>();
    m.board.decks[0] = Deck {
        id,
        length: input.len(),
        playing: true,
        pitch: 10.,
        ..Default::default()
    };
    m.clips[0] = Some(Arc::new(Clip::new(id, input)));
    let mut frames = vec![Output::default(); RATE as usize];
    m.render(&mut frames);
    let y: Vec<_> = frames.iter().map(|f| f.a).collect();
    let actual = amplitude(&y, 15500. * 1.1, 0);
    let image = amplitude(&y, HZ - 23500. * 1.1, 1);
    eprintln!("unlocked +10%: 15.5 kHz tone {actual:.4} (expected 0.3), alias {image:.4}");
    assert!((actual - 0.3).abs() < 0.01);
    assert!(image < 0.03);
}
