use selecta_engine::{
    take::{History, Live, Player, Recorder, RoomClock},
    *,
};
use std::{collections::HashMap, fs, sync::Arc};

fn playing(n: usize, waveform: impl Fn(usize) -> Stereo) -> Mixer {
    let clip = Arc::new(Clip::new(Id([91; 32]), (0..n).map(waveform).collect()));
    let mut m = Mixer::default();
    m.board
        .apply(Actor::Solo, Change::select(0, clip.id, Marks::default(), 1))
        .unwrap();
    let change = Change::new(0, Op::Ready, n as f64).on(&m.board.decks[0]);
    m.board.apply(Actor::System, change).unwrap();
    let change = Change::new(0, Op::Play, 0.).on(&m.board.decks[0]);
    m.board.apply(Actor::Solo, change).unwrap();
    m.board.master = 1.;
    m.clips[0] = Some(clip);
    m
}
fn close(a: f32, b: f32) {
    assert!((a - b).abs() < 0.00002, "{a} vs {b}");
}

#[test]
fn upward_lifts_quiet_music_without_lifting_silence_or_a_loud_chorus() {
    for (amp, expected_db) in [
        (0., 0.),
        (0.00002, 0.),
        (0.006, 4.),
        (0.02, 1.9897),
        (0.25, 0.),
    ] {
        let mut m = playing(99000, |_| [amp, -amp]);
        m.board.output.upward = true;
        let mut block = [Output::default(); BLOCK];
        for _ in 0..192 {
            m.render(&mut block);
        }
        let level = m.render(&mut block);
        assert!(
            (level.boost - expected_db).abs() < 0.02,
            "{} -> {}",
            amp,
            level.boost
        );
        close(
            block[BLOCK - 1].master[0],
            amp * 10f32.powf(expected_db / 20.),
        );
        close(block[BLOCK - 1].master[1], -block[BLOCK - 1].master[0]);
    }
}

#[test]
fn upward_controls_match_the_transfer_curve_and_trim_is_separate() {
    for (under, ratio, cap, makeup, expected) in [
        (6., 2., 12., 0., 3.),
        (6., 3., 12., -2., 4.),
        (6., 1., 12., 2., 0.),
        (6., 8., 2., 0., 2.),
        (-1., 8., 8., -1., 0.),
        (12., 4., 12., 0., 9.),
    ] {
        let amp = 10_f32.powf((-3. - under) / 20.);
        let mut m = playing(100_000, |_| [amp, -amp]);
        // Isolate this stage. A separate ceiling test below includes all three.
        m.board.output.limiter = false;
        for (op, value) in [
            (Op::Upward, 1.),
            (Op::LiftThreshold, -3.),
            (Op::LiftMax, cap),
            (Op::LiftRatio, ratio),
            (Op::LiftAttack, 10.),
            (Op::LiftRelease, 10.),
            (Op::LiftMakeup, makeup),
        ] {
            m.board
                .apply(Actor::Solo, Change::new(0, op, value))
                .unwrap();
        }
        assert!(m.board.output.valid());
        let mut warm = vec![Output::default(); 48_000];
        m.render(&mut warm);
        let mut tail = [Output::default(); BLOCK];
        let level = m.render(&mut tail);
        assert!(
            (level.boost - expected).abs() < 0.01,
            "{ratio} {under} -> {}",
            level.boost
        );
        let direct = amp * 10f32.powf((expected + makeup as f32) / 20.);
        assert!((tail[BLOCK - 1].master[0] - direct).abs() < 0.0003);
        close(tail[BLOCK - 1].master[1], -tail[BLOCK - 1].master[0]);
        m.board
            .apply(Actor::Solo, Change::new(0, Op::Upward, 0.))
            .unwrap();
        m.render(&mut warm);
        close(warm.last().unwrap().master[0], amp);
    }
}

#[test]
fn hot_double_stays_under_the_sample_ceiling_with_full_and_split_lift() {
    for split in [false, true] {
        let mut m = playing(100_000, |n| {
            let a = if n < 24_000 { 0.02 } else { 0.9 };
            let wave = a * (n as f32 * std::f32::consts::TAU * 80. / 48000.).sin();
            [wave, -wave]
        });
        m.board.decks[1] = m.board.decks[0];
        m.clips[1] = m.clips[0].clone();
        let opt = &mut m.board.output;
        opt.upward = true;
        opt.multiband = split;
        opt.lift_threshold = 0.;
        opt.lift_max = 12.;
        opt.lift_ratio = 12.;
        opt.lift_attack_ms = 10.;
        opt.lift_release_ms = 500.;
        opt.lift_makeup = 6.;
        opt.compressor = true;
        opt.ceiling = -1.5;
        let limit = 10f32.powf(opt.ceiling / 20.);
        let mut block = vec![Output::default(); 80_000];
        let levels = m.render(&mut block);
        assert!(levels.boost > 1. && levels.compression > 1. && levels.limiting > 1.);
        assert!(
            block
                .iter()
                .any(|o| o.a[0].abs() > 0.8 && o.b[0].abs() > 0.8)
        );
        assert!(block.iter().all(|o| {
            o.master
                .iter()
                .all(|v| v.is_finite() && v.abs() <= limit + 1e-6)
        }));
        assert!(block.iter().any(|o| o.master[0].abs() >= limit - 1e-5));
    }
}

#[test]
fn lift_envelope_builds_and_releases_at_independent_rates() {
    fn response(attack: f32, release: f32) -> (f32, f32) {
        let mut m = playing(100_000, |i| if i < 72_000 { [0.02; 2] } else { [0.45; 2] });
        let p = &mut m.board.output;
        p.upward = true;
        p.lift_threshold = -15.;
        p.lift_max = 6.;
        p.lift_attack_ms = attack;
        p.lift_release_ms = release;
        let mut block = vec![Output::default(); BLOCK];
        m.render(&mut vec![Output::default(); 4_800]);
        let start = m.render(&mut block).boost;
        m.render(&mut vec![Output::default(); 72_000 - 4_800 - BLOCK + 4_800]);
        (start, m.render(&mut block).boost)
    }
    let fast = response(5., 3.);
    let slow_attack = response(350., 3.);
    let slow_release = response(5., 220.);
    assert!(fast.0 > 5.9 && slow_attack.0 < 2. && fast.1 < 0.01 && slow_release.1 > 3.);
    close(fast.0, slow_release.0);
    close(fast.1, slow_attack.1);
}

#[test]
fn lift_defaults_and_range_preserve_old_profiles_and_reject_bad_values() {
    let mut opt: MasterBus =
        serde_json::from_str(r#"{"upward":true,"lift_threshold":-22.0,"lift_max":7.0}"#).unwrap();
    assert_eq!(
        (
            opt.lift_ratio,
            opt.lift_attack_ms,
            opt.lift_release_ms,
            opt.lift_makeup
        ),
        (2., 150., 4., 0.)
    );
    for (op, value) in [
        (Op::LiftThreshold, 5.),
        (Op::LiftAttack, -1.),
        (Op::LiftRelease, 5000.),
        (Op::LiftRatio, 0.),
        (Op::LiftMakeup, -20.),
    ] {
        assert!(opt.set(op, f64::NAN).is_err());
        opt.set(op, value).unwrap();
    }
    assert!(opt.valid());
    assert_eq!(
        (
            opt.lift_threshold,
            opt.lift_ratio,
            opt.lift_attack_ms,
            opt.lift_release_ms,
            opt.lift_makeup
        ),
        (0., 1., 0.5, 500., -12.)
    );
    opt.lift_threshold = 0.1;
    assert!(!opt.valid());
    opt.set(Op::ResetOutput, 0.).unwrap();
    assert_eq!(opt, MasterBus::performance());
}

#[test]
fn split_recombines_at_unity_and_bass_reduction_leaves_highs_alone() {
    for split in [false, true] {
        let mut m = playing(96000, |n| {
            let t = n as f32 * std::f32::consts::TAU / 48000.;
            [0.8 * (t * 45.).sin(), 0.06 * (t * 8000.).sin()]
        });
        m.board.output.multiband = split;
        let mut raw = vec![Output::default(); 4800];
        m.render(&mut raw);
        for s in raw.iter().skip(1000) {
            for k in 0..2 {
                close(s.a[k], s.master[k]);
            }
        }
        let opt = &mut m.board.output;
        opt.compressor = true;
        opt.threshold = -15.;
        opt.attack_ms = 2.;
        opt.ratio = 6.;
        let mut out = vec![Output::default(); 75000];
        let levels = m.render(&mut out);
        let ratio = (out[60000..]
            .iter()
            .map(|s| s.master[1] * s.master[1])
            .sum::<f32>()
            / out[60000..].iter().map(|s| s.a[1] * s.a[1]).sum::<f32>())
        .sqrt();
        if split {
            let b = levels.bands.unwrap();
            assert!(
                b[0][1] > 7. && b[2][1] < 0.1 && ratio > 0.92,
                "{b:?} high ratio {ratio}"
            );
        } else {
            assert!(ratio < 0.55, "{ratio}");
        }
    }
}

#[test]
fn disabling_limiters_preserves_float_peaks_without_changing_monitor_protection() {
    for split in [false, true] {
        let mut m = playing(20_000, |_| [0.87, -0.87]);
        m.board.output.multiband = split;
        m.board.decks[0].trim = 2.;
        m.phones.cue[0] = true;
        m.phones.level = 1.;
        let mut buf = vec![Output::default(); 4000];
        let ceiling = 10f32.powf(m.board.output.ceiling / 20.);
        for enabled in [true, false, true] {
            m.board
                .apply(
                    Actor::Solo,
                    Change::new(0, Op::Limiter, if enabled { 1. } else { 0. }),
                )
                .unwrap();
            let levels = m.render(&mut buf);
            assert!(buf.iter().all(|s| s.phones[0].abs() <= 0.891251));
            if enabled {
                assert!(levels.master <= ceiling + 2e-6);
            } else {
                close(buf[3900].master[0], 1.74);
                close(levels.limiting, 0.);
                assert!(
                    levels
                        .bands
                        .is_none_or(|b| b.iter().all(|row| row[2] == 0.))
                );
            }
        }
    }
    assert!(
        serde_json::from_str::<MasterBus>(r#"{"eq":{"low":4}}"#)
            .unwrap()
            .limiter
    );
}

#[test]
fn eight_band_filter_reaches_selected_gain_and_switches_without_crossfeed() {
    let mut m = playing(192000, |n| {
        [0.1 * (n as f32 * std::f32::consts::TAU / 48.).sin(), 0.]
    });
    let mut p = Change::new(0, Op::Equalizer, 4.);
    p.point = Some(EqPoint {
        gain: 6.,
        hz: 1000.,
        q: 1.4,
        shape: EqShape::Bell,
    });
    m.board.apply(Actor::Solo, p).unwrap();
    p.point.as_mut().unwrap().hz = 0.;
    assert!(m.board.apply(Actor::Solo, p).is_err());
    p.point.as_mut().unwrap().hz = 1000.;
    p.value = 8.;
    assert!(m.board.apply(Actor::Solo, p).is_err());
    for graphic in [false, true, false, true] {
        m.board.output.eq.graphic = graphic;
        let mut block = vec![Output::default(); 24000];
        m.render(&mut block);
        let peak = block[8000..]
            .iter()
            .map(|s| s.master[0])
            .fold(0.0, f32::max);
        close(
            peak,
            if graphic {
                0.1 * 10f32.powf(6. / 20.)
            } else {
                0.1
            },
        );
        assert!(
            block
                .iter()
                .all(|s| s.master[1] == 0. && s.master[0].abs() < 0.25)
        );
    }
}

#[test]
fn advanced_strip_restores_each_history_in_a_random_seek() {
    let mut l = Live::default();
    l.mix = playing(192000, |n| {
        let v = if n % 9_999 < 400 { 0.7 } else { 0.005 };
        [v, -0.9 * v]
    });
    let opt = &mut l.mix.board.output;
    opt.upward = true;
    opt.lift_threshold = -6.;
    opt.lift_ratio = 3.;
    opt.lift_attack_ms = 35.;
    opt.lift_release_ms = 8.;
    opt.lift_makeup = -1.5;
    opt.compressor = true;
    opt.multiband = true;
    opt.eq.graphic = true;
    opt.eq.points[0].gain = -3.;
    opt.eq.points[4].gain = 4.;
    opt.eq.points[7].gain = -2.;
    let clip = l.mix.clips[0].clone().unwrap();
    l.render(&mut vec![Output::default(); 8572]);
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!(
            "advanced-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
    fs::create_dir_all(root.parent().unwrap()).unwrap();
    l.recorder = Some(Recorder::start(root.clone(), true, false, Actor::Solo, &l.mix).unwrap());
    let mut expected = vec![Output::default(); 150000];
    l.render(&mut expected);
    l.recorder.take().unwrap().close().unwrap();
    let mut player = Player::new(
        Arc::new(History::open(&root).unwrap()),
        HashMap::from([(clip.id, clip)]),
    );
    for place in [129523, 465, 98432] {
        player.seek(place);
        player.playing = true;
        let mut got = vec![Output::default(); 2222];
        player.render(&mut got);
        for (a, b) in got.iter().zip(&expected[place as usize..]) {
            close(a.master[0], b.master[0]);
            close(a.master[1], b.master[1]);
        }
    }
}

#[test]
fn late_room_confirmations_preserve_the_wav_and_the_actual_device_gap() {
    // Repeat both observed clock gaps. Include the interval before the
    // control thread checks the backlog, plus an exact cut inside recovery.
    for (gap, elapsed) in [(7_920usize, 6_000usize), (10_800, 5_760)] {
        let make = || {
            let mut l = Live::default();
            l.mix = playing(48_000, |i| {
                let v = (i as f32 * 0.037).sin() * 0.45;
                [v, v * -0.5]
            });
            l
        };
        let mut live = make();
        let mut reference = make();
        let room = live.clock.insert(RoomClock::waiting());
        room.start(960, 960);
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("work")
            .join(format!(
                "room-gap-{}-{}-{gap}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
        fs::create_dir_all(dir.parent().unwrap()).unwrap();
        live.recorder =
            Some(Recorder::start(dir.clone(), true, true, Actor::Solo, &live.mix).unwrap());
        let mut device = [Output::default(); 240];
        for _ in 0..4 {
            live.render(&mut device);
        }
        for i in 0..gap / 240 {
            // The first block fades the last sample out in 5 ms.
            let last = device[239].master;
            live.render(&mut device);
            if i == 0 {
                assert!((device[0].master[0] - last[0]).abs() < 0.01);
                assert_eq!(device[239].master, [0.; 2]);
            } else {
                assert!(device.iter().all(|s| s.master == [0.; 2]));
            }
        }
        assert_eq!(live.mix.frame, 960);
        assert_eq!(
            live.recover_confirmed_chunk(),
            0,
            "never guess beyond confirmation"
        );
        let at = (960 + elapsed + 77) as u64;
        for l in [&mut live, &mut reference] {
            let change = Change::new(0, Op::Fader, 0.35).on(&l.mix.board.decks[0]);
            let mut board = l.mix.board;
            board.apply(Actor::Solo, change).unwrap();
            l.mix
                .queue(Prepared {
                    event: Event {
                        seq: l.mix.seq + 1,
                        at,
                        who: Actor::Solo,
                        change,
                        board,
                    },
                    clips: l.mix.clips.clone(),
                })
                .unwrap();
        }
        let n = 960 + gap + elapsed + 960;
        let mut expected = vec![Output::default(); n];
        reference.render(&mut expected);
        live.clock
            .as_mut()
            .unwrap()
            .confirm(n as u64, std::time::Duration::from_millis(gap as u64 / 48));
        for _ in 0..elapsed / 240 {
            live.render(&mut device);
        }
        for _ in 0..gap / 240 {
            assert_eq!(live.recover_confirmed_chunk(), 240);
        }
        assert_eq!(live.recover_confirmed_chunk(), 0, "one recovery only");
        assert_eq!(live.mix.frame as usize, n - 960);
        let state = live.clock.as_ref().unwrap();
        assert_eq!(
            (state.gaps, state.held, state.recovered),
            (1, gap as u64, gap as u64)
        );
        for i in 0..4 {
            let start = live.mix.frame as usize;
            let last = device[239].master;
            live.render(&mut device);
            if i == 0 {
                // Fades across the skipped part, then plays the exact mix.
                assert!((device[0].master[0] - last[0]).abs() < 0.01);
                assert_eq!(device[239].master, expected[start + 239].master);
                continue;
            }
            for (j, out) in device.iter().enumerate() {
                assert_eq!(out.master, expected[start + j].master);
            }
        }
        let recording = live.recorder.take().unwrap().close().unwrap();
        assert_eq!(recording.frames as usize, n);
        let samples: Vec<f32> = hound::WavReader::open(dir.join("master.wav"))
            .unwrap()
            .samples()
            .map(Result::unwrap)
            .collect();
        assert_eq!(
            samples,
            expected.iter().flat_map(|s| s.master).collect::<Vec<_>>()
        );
        for (file, first) in [
            ("output-holds.json", 960),
            ("output-recovery.json", 960 + elapsed),
        ] {
            let spans: Vec<(usize, usize)> =
                serde_json::from_slice(&fs::read(dir.join(file)).unwrap()).unwrap();
            assert_eq!(spans, vec![(first, gap)]);
        }
        let history = History::open(&dir).unwrap();
        assert_eq!(history.info.frames as usize, n);
    }
}

#[test]
fn stereo_linked_transient_starts_on_frame_zero_and_recovers_smoothly() {
    let mut m = playing(48000, |i| if i == 0 { [1., -0.25] } else { [0.1, -0.025] });
    m.board.decks[0].trim = 2.;
    let mut buf = vec![Output::default(); 48000];
    let levels = m.render(&mut buf);
    let target = 10f32.powf(-1.5 / 20.);
    close(levels.a, 2.);
    close(levels.master, target);
    close(levels.limiting, 20. * (2. / target).log10());
    close(buf[0].master[0], target);
    close(buf[0].master[1], -target / 4.);
    close(buf[240].master[0], target / 10.);
    assert!(buf[47999].master[0] > 0.1999);
    for pair in buf[1..].windows(2) {
        let [l, r] = pair[0].master;
        close(r, -l / 4.);
        let rise = pair[1].master[0] - l;
        assert!((0.0..0.00004).contains(&rise));
    }
}

#[test]
fn headroom_lowers_master_and_booth_but_not_the_channels() {
    let render = |headroom: f64| {
        let mut m = playing(9600, |_| [0.3, -0.2]);
        m.board
            .apply(Actor::Solo, Change::new(0, Op::Headroom, headroom))
            .unwrap();
        let mut buf = vec![Output::default(); 4800];
        m.render(&mut buf);
        buf[4000]
    };
    let (open, down) = (render(0.), render(6.));
    let gain = 10f32.powf(-6. / 20.);
    for k in 0..2 {
        close(down.master[k], open.master[k] * gain);
        close(down.booth[k], open.booth[k] * gain);
        assert_eq!(down.a[k], open.a[k]);
    }
    assert!(open.booth[0] > 0.1 && open.master[0] > 0.29);
}

fn spike_input(clip: bool) -> Vec<Output> {
    // One sample 6 dB over the ceiling on a steady level well below it.
    let ceiling = 10f32.powf(-1.5 / 20.);
    let mut m = playing(9600, |i| {
        let v = if i == 2400 { 2. * ceiling } else { 0.3 };
        [v, v]
    });
    m.board.output.clip = clip;
    let mut buf = vec![Output::default(); 4800];
    m.render(&mut buf);
    buf
}

#[test]
fn soft_clip_catches_a_single_sample_spike_without_ducking() {
    let ceiling = 10f32.powf(-1.5 / 20.);
    let buf = spike_input(true);
    assert!(buf.iter().all(|o| o.master[0].abs() <= ceiling));
    assert!(buf[2400].master[0] > 0.8);
    let later = 20. * (buf[2400 + 480].master[0] / 0.3).log10();
    assert!(later.abs() < 0.1, "{later} dB");
    // Without soft clip the instant limiter ducks the whole mix.
    let buf = spike_input(false);
    let later = 20. * (buf[2400 + 480].master[0] / 0.3).log10();
    assert!(later < -1., "{later} dB");
}

#[test]
fn soft_clip_settles_a_sustained_over_with_low_distortion() {
    let ceiling = 10f32.powf(-1.5 / 20.);
    let hz = 440.;
    let amp = 2. * ceiling;
    let mut m = playing(48000, |i| {
        let v = amp * (i as f32 * std::f32::consts::TAU * hz / 48000.).sin();
        [v, v]
    });
    m.board.output.clip = true;
    let mut buf = vec![Output::default(); 24000];
    m.render(&mut buf);
    assert!(buf.iter().all(|o| o.master[0].abs() <= ceiling));
    // Fundamental power share after the first 20 ms.
    let x: Vec<f64> = buf[960..].iter().map(|o| f64::from(o.master[0])).collect();
    let w = std::f64::consts::TAU * f64::from(hz) / 48000.;
    let (c, s) = x.iter().enumerate().fold((0., 0.), |(c, s), (i, v)| {
        (c + v * (w * i as f64).cos(), s + v * (w * i as f64).sin())
    });
    let fundamental = 2. * (c * c + s * s) / x.len() as f64;
    let total = x.iter().map(|v| v * v).sum::<f64>();
    assert!(fundamental / total >= 0.99, "{}", fundamental / total);
}

#[test]
fn soft_clip_holds_the_ceiling_on_long_noise_with_and_without_the_limiter() {
    for limiter in [true, false] {
        let mut seed = 99u32;
        let noise: Vec<Stereo> = (0..240_000)
            .map(|_| {
                let mut r = || {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    (seed >> 8) as f32 / 8388608. - 1.
                };
                [r() * 1.6, r() * 1.6]
            })
            .collect();
        let mut m = playing(noise.len(), |i| noise[i]);
        m.board.output.clip = true;
        m.board.output.limiter = limiter;
        m.board.output.ceiling = -3.;
        let ceiling = 10f32.powf(-3. / 20.);
        let mut buf = vec![Output::default(); 200_000];
        m.render(&mut buf);
        assert!(
            buf.iter()
                .all(|o| o.master.iter().all(|v| v.abs() <= ceiling))
        );
        assert!(buf.iter().any(|o| o.master[0].abs() > ceiling * 0.95));
    }
}

#[test]
fn old_settings_get_performance_headroom_and_soft_clip() {
    let opt: MasterBus = serde_json::from_str(r#"{"limiter":true}"#).unwrap();
    assert_eq!((opt.headroom, opt.clip), (5., true));
    let text = serde_json::to_string(&MasterBus::default()).unwrap();
    assert!(text.contains(r#""headroom":0.0"#) && text.contains(r#""clip":false"#));
    let p = MasterBus::performance();
    assert_eq!((p.headroom, p.clip), (5., true));
    let mut opt = MasterBus::default();
    assert!(opt.set(Op::Headroom, f64::NAN).is_err());
    opt.set(Op::Headroom, 20.).unwrap();
    opt.set(Op::Clip, 1.).unwrap();
    assert!(opt.valid() && opt.headroom == 12. && opt.clip);
    opt.headroom = -1.;
    assert!(!opt.valid());
}

/// Copy of the engine's rider release, dB given back per second.
const RIDER_RELEASE: f32 = 0.5;

/// A 100 Hz tone `over` dB above the ceiling for `loud` frames, then -20 dBFS.
fn riding(rider: bool, over: f32, loud: usize, blocks: &[usize]) -> (Vec<Output>, Vec<Levels>) {
    let amp = 10f32.powf((-1.5 + over) / 20.);
    let frames: usize = blocks.iter().sum();
    let mut m = playing(frames + 1, |i| {
        let a = if i < loud { amp } else { 0.1 };
        let v = a * (i as f32 * std::f32::consts::TAU * 100. / 48000.).sin();
        [v, v]
    });
    m.board.output.rider = rider;
    let mut out = vec![Output::default(); frames];
    let mut levels = vec![];
    let mut at = 0;
    for &n in blocks {
        levels.push(m.render(&mut out[at..at + n]));
        at += n;
    }
    (out, levels)
}

#[test]
fn rider_takes_sustained_limiting_off_the_limiter() {
    let blocks = [480; 2000];
    let (_, on) = riding(true, 4., usize::MAX, &blocks);
    let (_, off) = riding(false, 4., usize::MAX, &blocks);
    for l in &on[1900..] {
        assert!(l.limiting < 0.5, "{}", l.limiting);
        assert!((l.rider - 3.7).abs() < 0.3, "{}", l.rider);
    }
    for l in &off[1900..] {
        assert!(l.limiting > 3.5 && l.rider == 0.);
    }
}

/// Copy of the engine's freeze: seconds of quiet before the rider gives gain back anyway.
const RIDER_FREEZE: f32 = 20.;

/// A 100 Hz tone in sections of (seconds, dB over the ceiling), `None` for
/// silence, rendered in 10 ms blocks: one `Levels` per 10 ms.
fn sections(rider: bool, parts: &[(usize, Option<f32>)]) -> (Vec<Output>, Vec<Levels>) {
    let mut amps = vec![];
    for &(seconds, over) in parts {
        let a = over.map_or(0., |db| 10f32.powf((-1.5 + db) / 20.));
        amps.extend(std::iter::repeat_n(a, seconds * 48000));
    }
    let frames = amps.len();
    let mut m = playing(frames + 1, |i| {
        let a = amps.get(i).copied().unwrap_or(0.);
        let v = a * (i as f32 * std::f32::consts::TAU * 100. / 48000.).sin();
        [v, v]
    });
    m.board.output.rider = rider;
    let mut out = vec![Output::default(); frames];
    let levels = out.chunks_mut(480).map(|c| m.render(c)).collect();
    (out, levels)
}

/// 10 ms blocks from `from` until the rider is back at exactly unity.
fn back_after(levels: &[Levels], from: usize) -> f32 {
    levels[from..].iter().position(|l| l.rider == 0.).unwrap() as f32 / 100.
}

#[test]
fn rider_returns_to_exactly_unity_at_the_release_rate() {
    // Four loud tracks, then one at full level: within 3 dB of the
    // threshold, so the gain given back is tested and release is immediate.
    let parts = [(10, Some(4.)), (20, Some(-3.))];
    let (on, levels) = sections(true, &parts);
    let (off, _) = sections(false, &parts);
    let taken = levels[999].rider;
    assert!(taken > 3., "{taken}");
    let seconds = back_after(&levels, 1000);
    let expected = taken / RIDER_RELEASE;
    assert!(
        (expected - 0.1..=expected + 0.1).contains(&seconds),
        "{seconds} vs {expected}"
    );
    // Once back at unity, the output is exactly the rider-off output.
    let from = 1001 * 480 + (seconds * 48000.) as usize;
    for (a, b) in on[from..].iter().zip(&off[from..]) {
        assert_eq!(a.master, b.master);
    }
}

#[test]
fn rider_holds_through_a_quiet_breakdown_so_the_return_is_not_slammed() {
    // 18 dB under the ceiling for 12 s, then the full stack again.
    let parts = [(10, Some(4.)), (12, Some(-18.)), (8, Some(4.))];
    let (_, levels) = sections(true, &parts);
    let (_, off) = sections(false, &parts);
    let taken = levels[999].rider;
    let held = levels[2199].rider;
    // Only the second or so while the peak falls through the margin.
    assert!(taken - held < 1., "{taken} -> {held}");
    let entry = |l: &[Levels]| l[2200..2300].iter().map(|l| l.limiting).fold(0., f32::max);
    // Rider off, the return hits the limiter by the whole 4 dB.
    assert!(entry(&off) > 3.5, "{}", entry(&off));
    assert!(entry(&levels) < 1.5, "{}", entry(&levels));
    assert!(levels[2900..].iter().all(|l| (l.rider - taken).abs() < 0.3));
}

#[test]
fn rider_gives_gain_back_after_a_long_silence_but_holds_through_a_short_one() {
    let (_, long) = sections(true, &[(10, Some(4.)), (30, None), (5, Some(-3.))]);
    let taken = long[999].rider;
    // Frozen for the freeze time (counted once the peak has fallen below
    // the loud level, about 1.4 s in), then released at the normal rate.
    let freeze = 1000 + (RIDER_FREEZE * 100.) as usize;
    assert!(long[freeze].rider > taken - 0.7, "{}", long[freeze].rider);
    let seconds = back_after(&long, 1000);
    let expected = RIDER_FREEZE + taken / RIDER_RELEASE;
    assert!(
        (expected..=expected + 2.).contains(&seconds),
        "{seconds} vs {expected}"
    );
    // The new track starts at unity.
    assert!(long[4000..].iter().all(|l| l.rider == 0.));
    let (_, short) = sections(true, &[(10, Some(4.)), (5, None), (20, Some(-3.))]);
    let held = short[1499].rider;
    assert!(held > taken - 0.7, "{taken} -> {held}");
    // A new track at full level takes it straight back.
    let seconds = back_after(&short, 1500);
    let expected = held / RIDER_RELEASE;
    assert!(
        (expected - 0.1..=expected + 0.1).contains(&seconds),
        "{seconds} vs {expected}"
    );
}

#[test]
fn rider_tracks_a_quiet_section_and_backs_off_on_the_drop() {
    let parts = [(5, Some(-1.)), (12, Some(-18.)), (5, Some(-1.))];
    let (on, levels) = sections(true, &parts);
    let (off, _) = sections(false, &parts);
    assert!(levels[..500].iter().all(|l| l.rider == 0.));
    assert!(levels[1699].rider < -3., "lift {}", -levels[1699].rider);
    assert!(levels[1705].rider >= 0., "lift still active after 60 ms");
    assert!(
        levels[1700..]
            .iter()
            .all(|l| l.master <= 10f32.powf(-1.5 / 20.) + 1e-6)
    );
    // Booth bypasses the limiter and must match exactly. On master the
    // limiter's f32 release can settle a fraction of a hundredth of a dB low.
    let tail = &levels[2000..];
    assert!(tail.iter().all(|l| l.rider == 0. && l.limiting < 0.01));
    let tolerance = 10f32.powf(0.01 / 20.) - 1.;
    for (a, b) in on.iter().zip(&off).skip(20 * 48000) {
        assert_eq!(a.booth, b.booth);
        for (x, y) in a.master.into_iter().zip(b.master) {
            assert!((x - y).abs() <= tolerance * y.abs());
        }
    }
}

#[test]
fn rider_is_inert_when_the_limiter_is_not_pushed() {
    let blocks = [480; 500];
    let (on, levels) = riding(true, -1., usize::MAX, &blocks);
    let (off, _) = riding(false, -1., usize::MAX, &blocks);
    assert!(levels.iter().all(|l| l.rider == 0.));
    for (a, b) in on.iter().zip(&off) {
        assert_eq!((a.master, a.booth), (b.master, b.booth));
    }
}

#[test]
fn rider_output_does_not_depend_on_block_size() {
    let loud = 3 * 48000;
    let even = vec![4800; 60];
    let mut odd = vec![];
    let mut left = 288_000;
    for n in [1, 37, 997, 4800, 64].into_iter().cycle() {
        let n = n.min(left);
        odd.push(n);
        left -= n;
        if left == 0 {
            break;
        }
    }
    let (a, la) = riding(true, 6., loud, &even);
    let (b, _) = riding(true, 6., loud, &odd);
    assert!(la[29].rider > 1.);
    for (x, y) in a.iter().zip(&b) {
        assert_eq!((x.master, x.booth), (y.master, y.booth));
    }
    let (a, la) = riding(true, -18., usize::MAX, &even);
    let (b, _) = riding(true, -18., usize::MAX, &odd);
    assert!(la.last().unwrap().rider < -1.);
    for (x, y) in a.iter().zip(&b) {
        assert_eq!((x.master, x.booth), (y.master, y.booth));
    }
}

#[test]
fn rider_resets_with_its_switch_or_the_limiter_and_old_settings_ride() {
    for limiter in [false, true] {
        let mut m = playing(480_000, |i| {
            let v = 1.5 * (i as f32 * std::f32::consts::TAU * 100. / 48000.).sin();
            [v, v]
        });
        m.board.output.rider = true;
        let mut buf = vec![Output::default(); 48000];
        assert!(m.render(&mut buf).rider > 1.);
        if limiter {
            m.board
                .apply(Actor::Solo, Change::new(0, Op::Limiter, 0.))
                .unwrap();
        } else {
            m.board
                .apply(Actor::Solo, Change::new(0, Op::Rider, 0.))
                .unwrap();
        }
        assert_eq!(m.render(&mut buf[..1]).rider, 0.);
        m.board.output.limiter = true;
        m.board.output.rider = true;
        // Starts again from unity, not from the earlier attenuation.
        assert!(m.render(&mut buf[..4800]).rider < 1.);
    }
    let opt: MasterBus = serde_json::from_str(r#"{"limiter":true}"#).unwrap();
    assert!(opt.rider);
    assert!(!MasterBus::default().rider && MasterBus::performance().rider);
    let text = serde_json::to_string(&MasterBus::default()).unwrap();
    assert!(text.contains(r#""rider":false"#));
    let mut opt = MasterBus::default();
    opt.set(Op::Rider, 1.).unwrap();
    assert!(opt.rider && Op::Rider.output_setting());
}

#[test]
fn compressor_and_pre_eq_follow_the_static_curve_without_monitor_bleed() {
    let mut m = playing(50000, |_| [0.32, 0.08]);
    m.board.output = MasterBus {
        compressor: true,
        ratio: 4.,
        threshold: -18.,
        attack_ms: 1.,
        makeup: 1.5,
        eq: Tone {
            low: 6.,
            ..Tone::default()
        },
        ..MasterBus::default()
    };
    m.phones.cue[0] = true;
    m.phones.level = 1.;
    let mut buf = vec![Output::default(); 48000];
    let levels = m.render(&mut buf);
    let before = 20. * 0.32f32.log10() + 6.;
    let after = -18. + (before + 18.) / 4. + 1.5;
    let sample = buf.last().unwrap();
    assert!((levels.compression - (before + 18.) * 0.75).abs() < 0.001);
    close(levels.limiting, 0.);
    close(sample.master[0], 10f32.powf(after / 20.));
    close(sample.master[1], sample.master[0] / 4.);
    close(sample.phones[0], 0.32);
    close(sample.a[0], 0.32);
    m.board.decks[0].fader = 0.;
    m.render(&mut buf[..1200]);
    assert!(buf[1199].master[0].abs() < 1e-8);
    close(buf[1199].phones[0], 0.32);
}

#[test]
fn private_headphone_eq_cannot_change_the_master() {
    let make = || {
        playing(96000, |i| {
            [
                (i as f32 * std::f32::consts::TAU * 54. / 48000.).sin() * 0.14,
                0.,
            ]
        })
    };
    let mut a = make();
    let mut b = make();
    for m in [&mut a, &mut b] {
        m.phones.cue[0] = true;
        m.board.decks[0].fader = 0.;
        m.phones.level = 1.;
    }
    b.phones.eq.set(0, 6.).unwrap();
    let mut x = vec![Output::default(); 48000];
    let mut y = vec![Output::default(); 48000];
    for fader in [0., 1.] {
        a.board.decks[0].fader = fader;
        b.board.decks[0].fader = fader;
        let u = a.render(&mut x);
        let v = b.render(&mut y);
        assert!(v.phones > u.phones * 1.8);
        for (l, r) in x.iter().zip(&y) {
            assert_eq!(l.master, r.master);
            if fader == 0. {
                assert_eq!(r.master, [0.; 2]);
            }
            assert_eq!(r.phones[1], 0.);
        }
    }
}

#[test]
fn new_profiles_protect_samples_but_pre_effect_replays_keep_the_original_gain() {
    let mut m = playing(600, |_| [0.98, -0.2]);
    let mut file = serde_json::to_value(m.board).unwrap();
    file.as_object_mut().unwrap().remove("output");
    let legacy: Board = serde_json::from_value(file).unwrap();
    assert!(legacy.output.legacy);
    let mut out = [Output::default(); 1];
    assert!(m.render(&mut out).limiting > 1.);
    m.board = legacy;
    close(m.render(&mut out).limiting, 0.);
    close(out[0].master[0], 0.98);
    assert!(m.board.output.set(Op::Ceiling, f64::NAN).is_err());
    m.board.output.set(Op::Ceiling, 3.).unwrap();
    assert!(m.board.output.valid() && !m.board.output.legacy);
    close(m.board.output.ceiling, -0.5);
}

#[test]
fn random_replay_seek_preserves_a_running_limiter_without_a_wav_or_private_filter_history() {
    let mut live = Live::default();
    live.mix = playing(256000, |i| {
        let kick = if i % 10511 < 128 { 0.86 } else { 0. };
        let x = (i as f32 * 0.007).sin() * 0.24;
        [kick + x, x * 0.76]
    });
    live.mix.phones.cue[0] = true;
    live.mix.phones.eq.low = 5.;
    live.mix.board.decks[0].trim = 1.9;
    live.mix.board.output = MasterBus {
        compressor: true,
        threshold: -10.,
        makeup: 4.,
        eq: Tone {
            mid: -3.,
            ..Tone::default()
        },
        ..MasterBus::default()
    };
    live.render(&mut vec![Output::default(); 43070]);
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!(
            "pressure-replay-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
    fs::create_dir_all(dir.parent().unwrap()).unwrap();
    let clip = live.mix.clips[0].clone().unwrap();
    live.recorder =
        Some(Recorder::start(dir.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    let mut expected = vec![Output::default(); 210000];
    live.render(&mut expected);
    live.recorder.take().unwrap().close().unwrap();
    let log = fs::read_to_string(dir.join("readers.jsonl")).unwrap();
    assert!(log.contains("limiter") && !log.contains("monitor") && !log.contains("phones"));
    assert!(!dir.join("master.wav").exists());
    let history = Arc::new(History::open(&dir).unwrap());
    let csv = dir.join("timeline.csv");
    history.export(&csv).unwrap();
    for f in [csv.clone(), csv.with_extension("actions.csv")] {
        let data = fs::read_to_string(f).unwrap();
        let mut lines = data.lines();
        let header = lines.next().unwrap();
        assert!(header.contains("tempo_master"));
        assert!(lines.all(|s| s.split(',').count() == header.split(',').count()));
    }
    let mut player = Player::new(history, HashMap::from([(clip.id, clip)]));
    for t in [0, 169207, 114, 15236, 23809, 47827, 187217] {
        let mut actual = vec![Output::default(); 5100];
        player.seek(t as u64);
        player.playing = true;
        player.render(&mut actual);
        for (i, x) in actual.iter().enumerate() {
            assert_eq!(x.master, expected[t + i].master, "frame {}", t + i);
        }
    }
}

#[test]
fn independent_reconstruction_of_sustained_full_scale_tones_has_headroom() {
    // A separate 8x windowed-sinc interpolator estimates peaks between
    // samples after the limiter has settled. This is a regression test,
    // not a certification of arbitrary reconstructed audio.
    const HALF: i32 = 32;
    let kernel = |t: f64| {
        if t.abs() < 1e-10 {
            return 1.;
        }
        let x = std::f64::consts::PI * t;
        x.sin() / x * (0.5 + 0.5 * (x / HALF as f64).cos())
    };
    let bank: Vec<_> = (0..8)
        .map(|p| {
            let mut a = (-HALF + 1..=HALF)
                .map(|i| kernel(i as f64 - p as f64 / 8.))
                .collect::<Vec<_>>();
            let norm = a.iter().sum::<f64>();
            for x in &mut a {
                *x /= norm;
            }
            a
        })
        .collect();
    let mut max_peak = 0f64;
    for (f, shift) in [
        (54., 0.),
        (997., 0.3),
        (3000., 0.375),
        (9500., 0.1),
        (12000., 0.125),
        (16200., 0.),
        (18800., 0.25),
    ] {
        let mut m = playing(24000, |i| {
            let s = ((i as f64 / HZ * f + shift) * std::f64::consts::TAU).sin() as f32;
            [s, -s * 0.4]
        });
        m.board.decks[0].trim = 2.;
        m.board.master = 1.5;
        let mut buf = vec![Output::default(); 24000];
        let levels = m.render(&mut buf);
        assert!(levels.master <= 10f32.powf(-1.5 / 20.) + 1e-6);
        for window in buf[20000..].windows(2 * HALF as usize) {
            for phase in &bank {
                let x = window
                    .iter()
                    .zip(phase)
                    .map(|(v, a)| v.master[0] as f64 * a)
                    .sum::<f64>();
                max_peak = max_peak.max(x.abs());
            }
        }
        assert!(max_peak < 1., "estimated full-scale crossing at {f} Hz");
    }
    println!("Maximum of seven 8x reconstructed test tones = {max_peak:.6}");
}

#[test]
fn rider_lifts_sustained_quiet_music_but_not_short_hits_or_silence() {
    let (_, levels) = sections(
        true,
        &[(2, Some(-18.)), (5, None), (17, Some(-24.)), (2, None)],
    );
    assert!(levels[..990].iter().all(|l| l.rider == 0.));
    let gain = -levels[2399].rider;
    assert!((5.95..=6.01).contains(&gain), "lift {gain}");
    assert!(levels.windows(2).all(|w| w[0].rider - w[1].rider < 0.0055));
    assert_eq!(levels.last().unwrap().rider, 0.);
    let (_, dip) = sections(true, &[(5, Some(-9.)), (1, Some(-18.))]);
    assert!(dip.iter().all(|l| l.rider == 0.));
    let (_, isolated) = sections(
        true,
        &[
            (1, None),
            (1, Some(-15.)),
            (1, None),
            (1, Some(-15.)),
            (1, None),
        ],
    );
    assert!(isolated.iter().all(|l| l.rider == 0.));
}

#[test]
fn rider_does_not_chase_master_volume_or_noise() {
    for (amplitude, level, upward) in [(0.9, 0.1, false), (0.9, 0.1, true), (0.0001, 1., false)] {
        let mut m = playing(288001, |_| [amplitude; 2]);
        m.board.master = level;
        m.board.output.rider = true;
        m.board.output.upward = upward;
        let mut buf = vec![Output::default(); 4800];
        for _ in 0..60 {
            assert_eq!(m.render(&mut buf).rider, 0.);
        }
    }
}

#[test]
fn rider_and_upward_share_dynamic_lift_in_both_modes() {
    for split in [false, true] {
        let mut m = playing(18 * 48000, |_| [0.03; 2]);
        m.board.output = MasterBus::performance();
        m.board.output.upward = true;
        m.board.output.multiband = split;
        m.board.output.lift_threshold = -14.;
        let mut buf = vec![Output::default(); 480];
        let mut both = false;
        for _ in 0..1700 {
            let l = m.render(&mut buf);
            both |= l.rider < -1. && l.boost > 1.;
            assert!(l.boost - l.rider <= 6.01);
        }
        assert!(both);
        let l = m.render(&mut buf);
        assert!(l.rider < -5.95 && l.boost < 0.01);
    }
}

#[test]
fn rider_can_lift_quiet_beats_with_short_peaks() {
    for split in [false, true] {
        // A 174 BPM beat with a short attack that exceeded the old peak veto.
        let mut m = playing(12 * 48000, |i| {
            let a = if i % 16552 < 240 { 0.58 } else { 0.06 };
            [a * (i as f32 * std::f32::consts::TAU * 100. / 48000.).sin(); 2]
        });
        m.board.output = MasterBus::performance();
        let mut buf = vec![Output::default(); 4800];
        // Isolate the slow rider from fast lift on individual bands.
        m.board.output.upward = false;
        m.board.output.multiband = split;
        let mut saw_lift = false;
        for _ in 0..110 {
            let block = m.render(&mut buf);
            saw_lift |=
                matches!(block.rider_state, Some(RiderState::Lifting)) && block.rider < -0.05;
        }
        assert!(saw_lift);
        let l = m.render(&mut buf);
        // The split detector measures -1.97 dB on this kick, full mix exceeds 2 dB.
        let expected = if split { -1.95 } else { -2. };
        assert!(l.rider < expected, "rider {}", l.rider);
        let report = serde_json::to_value(l).unwrap();
        assert!(report["rider"].as_f64().unwrap() < f64::from(expected));
        // A kick can pause further lift while existing gain remains audible.
        assert_eq!(report["rider_state"], "peak_guard");
    }
}

#[test]
fn combined_audio_stays_inside_lift_limit_sample_by_sample() {
    let mut m = playing(17 * 48000, |_| [0.03; 2]);
    m.board.output.rider = true;
    m.board.output.upward = true;
    m.board.output.lift_threshold = -14.;
    let mut buf = vec![Output::default(); 4800];
    let maximum = 0.03 * 10_f32.powf(6. / 20.);
    for _ in 0..160 {
        m.render(&mut buf);
        assert!(buf.iter().all(|frame| frame.master[0] <= maximum + 1e-6));
    }
    close(buf.last().unwrap().master[0], maximum);
}

#[test]
fn rider_cap_round_trips_and_drop_sheds_maximum_lift() {
    let older: MasterBus = serde_json::from_str(r#"{"rider":true}"#).unwrap();
    assert_eq!(older.rider_max, 6.);
    let quiet = 30 * 48000;
    let mut m = playing(quiet + 48001, |i| {
        let a = if i < quiet { 0.025 } else { 1. };
        [a * (i as f32 * std::f32::consts::TAU * 100. / 48000.).sin(); 2]
    });
    m.board.output.rider = true;
    m.board
        .apply(Actor::Solo, Change::new(0, Op::RiderMax, 16.))
        .unwrap();
    assert_eq!(m.board.output.rider_max, 12.);
    let saved = serde_json::to_string(&m.board.output).unwrap();
    let restored: MasterBus = serde_json::from_str(&saved).unwrap();
    assert!(restored.valid() && restored.rider_max == 12.);
    let mut buf = vec![Output::default(); 4800];
    for _ in 0..299 {
        m.render(&mut buf);
    }
    let lift = -m.render(&mut buf).rider;
    assert!((11.95..=12.01).contains(&lift), "lift {lift}");
    let drop = m.render(&mut buf[..2880]);
    assert!(drop.rider >= 0., "residual lift {}", -drop.rider);
    assert!(drop.master <= 10f32.powf(-1.5 / 20.) + 1e-6);
    m.board.output.set(Op::RiderMax, -1.).unwrap();
    assert_eq!(m.board.output.rider_max, 0.);
    m.board.output.set(Op::ResetOutput, 0.).unwrap();
    assert_eq!(m.board.output.rider_max, 6.);
}

#[test]
fn rider_zero_cap_keeps_cut_available() {
    let mut m = playing(8 * 48000 + 1, |i| {
        [if i < 6 * 48000 { 0.05 } else { 1.5 }; 2]
    });
    m.board.output.rider = true;
    m.board.output.rider_max = 0.;
    let mut buf = vec![Output::default(); 48000];
    for _ in 0..6 {
        assert_eq!(m.render(&mut buf).rider, 0.);
    }
    m.render(&mut buf);
    assert!(m.render(&mut buf).rider > 0.);
}

#[test]
fn rider_resumes_lift_from_average_energy_after_loud_music() {
    let (_, levels) = sections(true, &[(2, Some(-6.)), (5, Some(-24.))]);
    assert!(matches!(levels[199].rider_state, Some(RiderState::AtLevel)));
    assert!(matches!(levels[699].rider_state, Some(RiderState::Lifting)));
    assert!(levels[699].rider < -1.);
}

#[test]
fn performance_uses_three_bands_but_preserves_saved_full_mix() {
    assert!(MasterBus::performance().multiband);
    assert!(MasterBus::performance().upward);
    assert!(!MasterBus::default().upward);
    assert!(!MasterBus::default().multiband);
    let mut full = MasterBus::performance();
    full.set(Op::Multiband, 0.).unwrap();
    full.set(Op::Upward, 0.).unwrap();
    let saved = serde_json::to_string(&full).unwrap();
    assert!(!serde_json::from_str::<MasterBus>(&saved).unwrap().multiband);
    assert!(!serde_json::from_str::<MasterBus>(&saved).unwrap().upward);
}

#[test]
fn performance_lift_enters_gradually_and_backs_off_on_a_loud_return() {
    let mut m = playing(96001, |i| {
        let a = if i < 9600 {
            0.
        } else if i < 72000 {
            0.006
        } else {
            0.45
        };
        [a; 2]
    });
    m.board.output = MasterBus::performance();
    let mut buf = [Output::default(); 480];
    for i in 0..200 {
        let l = m.render(&mut buf);
        assert!(l.boost <= 2.001);
        if i < 20 {
            assert_eq!(l.boost, 0.);
        }
        if i == 24 {
            assert!(l.boost < 0.4);
        }
        if i == 149 {
            assert!(l.bands.unwrap()[0][0] > 1.8);
        }
        if i == 160 {
            assert!(l.bands.unwrap()[0][0] < 0.01);
        }
    }
}

#[test]
fn band_traces_measure_the_actual_dynamics_stages() {
    let mut m = playing(48001, |_| [0.25; 2]);
    m.board.output.multiband = true;
    m.board.output.compressor = true;
    m.board.output.threshold = -3.;
    m.board.output.makeup = 6.;
    m.board.output.limiter = false;
    let mut buf = vec![Output::default(); 4800];
    for _ in 0..9 {
        m.render(&mut buf);
    }
    let p = m.render(&mut buf).band_peaks.unwrap();
    assert!((p[0][0] - 0.25).abs() < 0.001);
    assert_eq!(p[0][0], p[0][1]);
    assert!((p[0][2] / p[0][1] - 10f32.powf(6. / 20.)).abs() < 0.001);
    assert_eq!(p[0][2], p[0][3]);
    assert!(p[1][0] < 0.001 && p[2][0] < 0.001);
}
