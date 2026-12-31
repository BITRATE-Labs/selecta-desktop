use selecta_engine::{
    take::{History, Live, Player, Recorder},
    *,
};
use std::{
    collections::HashMap,
    path::Path,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

fn signal(n: usize) -> Stereo {
    let x = n as f32 * std::f32::consts::TAU / RATE as f32;
    [
        0.22 * (137. * x).sin() + 0.09 * (2541. * x).cos(),
        0.20 * (349. * x).cos(),
    ]
}
fn source(n: usize) -> Live {
    let mut l = Live::default();
    let id = Id([33; 32]);
    l.mix
        .board
        .apply(Actor::Solo, Change::select(0, id, Marks::default(), 1))
        .unwrap();
    let m = Change::new(0, Op::Ready, n as f64).on(&l.mix.board.decks[0]);
    l.mix.board.apply(Actor::System, m).unwrap();
    l.mix.clips[0] = Some(Arc::new(Clip::new(id, (0..n).map(signal).collect())));
    l
}
fn act(l: &mut Live, op: Op, value: f64) {
    let mut change = Change::new(0, op, value)
        .on(&l.mix.board.decks[0])
        .resolve(&l.mix.board);
    if op == Op::Sample && value > 0. {
        let clip = l.mix.clips[0].as_ref().unwrap().clone();
        let start = 97 * value as u32;
        let cut = SampleCut {
            source: clip.id,
            start,
            end: start + 37000,
        };
        l.mix.prepare_sample(cut, clip).unwrap();
        change.cut = Some(cut);
    }
    let mut board = l.mix.board;
    board.apply(Actor::Solo, change).unwrap();
    l.mix
        .queue(Prepared {
            event: Event {
                seq: l.mix.seq + 1,
                at: l.mix.frame,
                who: Actor::Solo,
                change,
                board,
            },
            clips: l.mix.clips.clone(),
        })
        .unwrap();
    l.at_boundary();
}
fn play(l: &mut Live, n: usize) -> Vec<Output> {
    let mut out = vec![Output::default(); n];
    l.render(&mut out);
    out
}
fn deck(l: &Live) -> Deck {
    l.mix.board.decks[0]
}

#[test]
fn touch_stops_the_platter_and_reverse_audio_is_not_a_position_jump() {
    let mut l = source(48000);
    act(&mut l, Op::Seek, 12000.);
    act(&mut l, Op::Play, 0.);
    act(&mut l, Op::Touch, 1.);
    assert!(play(&mut l, 1500).iter().all(|s| s.master == [0.; 2]));
    assert_eq!(deck(&l).pos, 12000.);
    // Every start and stop under the hand fades for 240 frames.
    act(&mut l, Op::Wheel, -960.);
    let a = play(&mut l, 750);
    for (i, s) in a.iter().enumerate().take(480).skip(240) {
        assert_eq!(s.a, signal(12000 - 2 * i));
    }
    assert!(a[720..].iter().all(|s| s.master == [0.; 2]));
    act(&mut l, Op::Touch, 0.);
    assert_eq!(play(&mut l, 1)[0].a, signal(11040));
    assert!(deck(&l).playing);
    assert_eq!(deck(&l).starts, 1);
    act(&mut l, Op::Pause, 0.);
    act(&mut l, Op::Wheel, 480.);
    let a = play(&mut l, 800);
    assert_eq!(a[479].a, signal(11041 + 479));
    assert_eq!(a[720].a, [0.; 2]);
    assert_eq!(deck(&l).pos, 11521.);
    assert!(!deck(&l).playing);
}
#[test]
fn rim_bend_returns_to_tempo_and_slip_returns_to_the_uninterrupted_beat() {
    let mut l = source(250000);
    act(&mut l, Op::Play, 1.);
    act(&mut l, Op::Wheel, 900.);
    assert!(l.mix.board.speed(0) > 1.);
    let mut after = l.mix.board;
    after.advance(6000);
    play(&mut l, 6000);
    assert!((deck(&l).pos - after.decks[0].pos).abs() < 1e-6);
    assert_eq!(l.mix.board.speed(0), 1.);
    assert_eq!(deck(&l).pitch, 0.);
    act(&mut l, Op::Seek, 50000.);
    act(&mut l, Op::Reverse, 1.);
    assert_eq!(play(&mut l, 4000)[3999].a, signal(46001));
    act(&mut l, Op::Reverse, 0.);
    assert_eq!(deck(&l).pos, 54000.);
    act(&mut l, Op::Slip, 1.);
    act(&mut l, Op::Touch, 1.);
    act(&mut l, Op::Wheel, -960.);
    play(&mut l, 5000);
    assert_eq!(deck(&l).pos, 53040.);
    act(&mut l, Op::LetGo, 0.);
    assert_eq!(deck(&l).pos, 59000.);
    act(&mut l, Op::Loop, 1. / 64.);
    play(&mut l, 5000);
    act(&mut l, Op::Loop, 0.);
    assert_eq!(deck(&l).pos, 64000.);
}
#[test]
fn loop_buttons_mark_real_edges_then_half_and_double() {
    let mut l = source(96000);
    act(&mut l, Op::Play, 1.);
    play(&mut l, 1043);
    act(&mut l, Op::LoopIn, 0.);
    play(&mut l, 8000);
    act(&mut l, Op::LoopOut, 0.);
    assert_eq!((deck(&l).pos, deck(&l).loop_out), (1043., 9043.));
    play(&mut l, 6200);
    act(&mut l, Op::LoopIn, 0.);
    assert_eq!((deck(&l).pos, deck(&l).loop_out), (3243., 5043.));
    act(&mut l, Op::LoopOut, 0.);
    assert_eq!(deck(&l).loop_out, 9043.);
    act(&mut l, Op::ToggleLoop, 1.);
    assert!(!deck(&l).looping());
}
#[test]
fn beat_fx_display_follows_the_processing_clock() {
    let mut l = source(96000);
    act(&mut l, Op::Play, 1.);
    let b = &mut l.mix.board;
    b.decks[0].marks.bpm = 128.;
    b.decks[1] = b.decks[0];
    b.decks[1].playing = false;
    b.decks[1].marks.bpm = 174.;
    b.beat_fx.target = 1;
    assert_eq!(b.beat_fx_bpm(), 174.);
    b.decks[1].no_tempo = true;
    assert_eq!(b.beat_fx_bpm(), 128.);
    b.decks[1].no_tempo = false;
    for destination in [DECKS, SAMPLER, MIC] {
        b.beat_fx.target = destination;
        assert_eq!(b.beat_fx_bpm(), 128.);
    }
}

#[test]
fn fourteen_effects_run_on_channels_and_master_and_never_lift_private_cue() {
    let mut hashes = std::collections::HashSet::new();
    for effect in 0..14 {
        let mut l = source(96000);
        act(&mut l, Op::Play, 1.);
        act(&mut l, Op::BeatSelect, effect as f64);
        act(&mut l, Op::BeatTime, 3.);
        act(&mut l, Op::BeatTarget, 0.);
        act(&mut l, Op::BeatDepth, 0.);
        act(&mut l, Op::BeatToggle, 1.);
        for (i, x) in play(&mut l, 480).iter().enumerate() {
            assert_eq!(x.a, signal(i));
        }
        act(&mut l, Op::BeatDepth, 0.8);
        let output = play(&mut l, 49000);
        assert!(
            output
                .iter()
                .all(|x| x.a.iter().all(|v| v.is_finite() && v.abs() < 1.))
        );
        assert!(
            output
                .iter()
                .enumerate()
                .any(|(i, x)| (x.a[0] - signal(i + 480)[0]).abs() > 0.013),
            "{effect}"
        );
        let fingerprint: Vec<_> = output
            .iter()
            .step_by(100)
            .map(|x| x.a[0].to_bits())
            .collect();
        assert!(hashes.insert(fingerprint));
        act(&mut l, Op::BeatTarget, DECKS as f64);
        l.mix.phones.cue[0] = true;
        act(&mut l, Op::Fader, 0.);
        let private = play(&mut l, 17000);
        assert!(private.iter().all(|x| x.master == [0.; 2]));
        assert!(private.iter().any(|x| x.phones[0].abs() > 0.01));
    }
}
#[test]
fn an_echo_returns_after_one_beat_and_closed_master_does_not_replay_cue() {
    let mut l = source(60000);
    let mut samples = vec![[0.; 2]; 60000];
    samples[100] = [0.5, -0.5];
    l.mix.clips[0] = Some(Arc::new(Clip::new(deck(&l).id, samples)));
    act(&mut l, Op::Play, 0.);
    act(&mut l, Op::BeatDepth, 1.);
    act(&mut l, Op::BeatOn, 1.);
    let all = play(&mut l, 50000);
    assert!((all[24100].master[0] - 0.24).abs() < 1e-6);
    assert_eq!(all[24100].a, [0.; 2]);
    assert_eq!(all[24099].master, [0.; 2]);
    act(&mut l, Op::Seek, 0.);
    act(&mut l, Op::BeatOn, 0.);
    act(&mut l, Op::BeatOn, 1.);
    act(&mut l, Op::Fader, 0.);
    l.mix.phones.cue[0] = true;
    let isolated = play(&mut l, 1000);
    assert!(isolated[100].phones[0] > 0.);
    act(&mut l, Op::Fader, 1.);
    assert!(play(&mut l, 48000).iter().all(|s| s.master == [0.; 2]));
}
#[test]
fn wheel_and_beat_effects_reopen_mid_capture_without_audio_data() {
    let mut live = source(1000000);
    act(&mut live, Op::Play, 1.);
    act(&mut live, Op::BeatSelect, 1.);
    act(&mut live, Op::BeatOn, 1.);
    act(&mut live, Op::SelectFx, ColorFx::DubEcho.index() as f64);
    act(&mut live, Op::Color, 0.5);
    play(&mut live, 281230);
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!(
            "wheel-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
    let clip = live.mix.clips[0].clone().unwrap();
    live.recorder =
        Some(Recorder::start(root.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    let mut actual = play(&mut live, 23456);
    for (op, v, n) in [
        (Op::Wheel, -625., 3000),
        (Op::Touch, 1., 800),
        (Op::Wheel, -815., 1100),
        (Op::Touch, 0., 18000),
        (Op::BeatSelect, 7., 330000),
    ] {
        act(&mut live, op, v);
        actual.extend(play(&mut live, n));
    }
    live.recorder.take().unwrap().close().unwrap();
    assert!(!root.join("master.wav").exists());
    let history = Arc::new(History::open(&root).unwrap());
    let csv = root.join("audit.csv");
    history.export(&csv).unwrap();
    let timeline = std::fs::read_to_string(csv).unwrap();
    let actions = std::fs::read_to_string(root.join("audit.actions.csv")).unwrap();
    for s in [&timeline, &actions] {
        let (header, rest) = s.split_once('\n').unwrap();
        let cols = header.split(',').count();
        assert!(header.contains(
            "beat_fx,beat_target,beat_enabled,beat_length,beat_depth,sampler_level,sampler_mask"
        ));
        assert!(rest.lines().all(|l| l.split(',').count() == cols));
        assert!(rest.contains(",Flanger,Master,true,1,0.5,"));
    }
    assert!(
        actions.lines().any(|l| l.contains(",Touch,1,")
            && l.split(',').skip(26).take(3).eq(["true", "false", "false"]))
    );
    let mut player = Player::new(history, HashMap::from([(clip.id, clip)]));
    for at in [0, 23456, 25001, 27450, 30900, 336001] {
        player.seek(at as u64);
        player.playing = true;
        let mut check = vec![Output::default(); 2200];
        player.render(&mut check);
        for (i, x) in check.iter().enumerate() {
            let diff = (x.master[0] - actual[at + i].master[0]).abs();
            assert!(diff < 0.000002, "{at} + {i}: {diff}");
        }
    }
}

#[test]
fn key_steps_change_audible_frequency_without_moving_the_deck_clock() {
    let mut worst = 0.0f64;
    for n in -12..=12 {
        let step = n as f64;
        let hz = 349. * 2f64.powf(step / 12.);
        let mut l = source(120000);
        act(&mut l, Op::Transpose, step);
        act(&mut l, Op::Play, 0.);
        let heard = play(&mut l, 48000);
        let crossings = heard
            .windows(2)
            .filter(|pair| pair[0].a[1] < 0. && pair[1].a[1] >= 0.)
            .count();
        eprintln!("{step} semitones, measured {crossings}, expected {hz}");
        worst = worst.max((crossings as f64 - hz).abs());
        assert_eq!(deck(&l).pos, 48000.);
        assert_eq!(deck(&l).starts, 1);
        act(&mut l, Op::Lock, 0.);
        assert!(!deck(&l).lock);
        assert_eq!(deck(&l).semitones(), 0);
    }
    assert!(worst < 3., "Worst deviation {worst} Hz");
}
#[test]
fn preview_to_play_does_not_repeat_the_attack_or_drop_to_the_cue() {
    let mut l = source(120000);
    act(&mut l, Op::CueOn, 0.);
    play(&mut l, 1799);
    act(&mut l, Op::Play, 0.);
    act(&mut l, Op::CueOff, 0.);
    let d = deck(&l);
    assert!(d.playing && !d.holding);
    assert_eq!((d.pos, d.starts), (1799., 1));
    assert_eq!(play(&mut l, 1)[0].a, signal(1799));
    act(&mut l, Op::ReturnCue, 0.);
    assert_eq!(deck(&l).pos, 0.);
    assert!(!deck(&l).playing);
}
#[test]
fn releasing_an_older_performance_pad_does_not_cancel_a_newer_pad() {
    let mut l = source(120000);
    act(&mut l, Op::Transpose, -2.);
    act(&mut l, Op::Keyboard, 5.);
    act(&mut l, Op::Keyboard, 16.);
    act(&mut l, Op::Keyboard, -5.);
    assert!(deck(&l).holding);
    assert_eq!(deck(&l).semitones(), 12);
    act(&mut l, Op::Keyboard, -16.);
    assert_eq!(deck(&l).semitones(), -2);
    assert_eq!(deck(&l).pos, 0.);
    assert!(!deck(&l).playing);
    act(&mut l, Op::Play, 0.);
    act(&mut l, Op::PadFx, 2.);
    act(&mut l, Op::PadFx, 22.);
    act(&mut l, Op::PadFx, -2.);
    assert_eq!(deck(&l).pad_fx, 22);
    act(&mut l, Op::PadFx, -22.);
    for n in 1..=32 {
        act(&mut l, Op::PadFx, n as f64);
        assert!(
            play(&mut l, 1000)
                .iter()
                .all(|s| s.master.iter().all(|x| x.is_finite() && x.abs() <= 1.))
        );
        act(&mut l, Op::PadFx, -(n as f64));
        assert_eq!(deck(&l).pad_fx, 0);
    }
    assert_eq!(deck(&l).pos, 32000.);
}

#[test]
fn sampler_has_sixteen_distinct_reproducible_voices_and_master_never_repeats_a_private_hit() {
    let mut l = source(200000);
    let mut signatures = std::collections::HashSet::new();
    for i in 1..=16 {
        act(&mut l, Op::Sample, i as f64);
        let one = play(&mut l, 8192);
        assert!(one.iter().all(|frame| frame.a == [0.; 2]
            && frame.b == [0.; 2]
            && frame.c == [0.; 2]
            && frame.d == [0.; 2]
            && frame.master[0] == frame.sampler[0] * 0.8));
        let signature: Vec<_> = one
            .iter()
            .step_by(53)
            .map(|a| a.master[0].to_bits())
            .collect();
        assert!(signatures.insert(signature));
        act(&mut l, Op::Sample, i as f64);
        let again = play(&mut l, 8192);
        assert!(
            one.iter()
                .zip(again.iter())
                .all(|(a, b)| a.master == b.master)
        );
        act(&mut l, Op::Sample, -(i as f64));
        assert_eq!(play(&mut l, 1)[0].master, [0.; 2]);
    }
    l.mix.phones.sampler = true;
    act(&mut l, Op::BeatSelect, 1.);
    act(&mut l, Op::BeatOn, 1.);
    act(&mut l, Op::BeatDepth, 1.);
    act(&mut l, Op::SampleLevel, 0.);
    act(&mut l, Op::Sample, 9.);
    let only = play(&mut l, 23500);
    assert!(
        only.iter()
            .all(|a| a.master == [0.; 2] && a.sampler == [0.; 2])
    );
    assert!(only.iter().any(|a| a.phones[0].abs() > 0.04));
    act(&mut l, Op::SampleLevel, 1.);
    let audible = play(&mut l, 12000);
    for x in audible {
        assert!((x.sampler[0] * 0.7 * 0.8 - x.master[0]).abs() < 0.000001);
    }
    act(&mut l, Op::Sample, 0.);
    assert_eq!(l.mix.board.sampler.mask, 0);
}
#[test]
fn sample_and_beat_fx_resume_with_no_decoder_or_audio_recording() {
    let mut l = source(48000);
    act(&mut l, Op::BeatTarget, SAMPLER as f64);
    act(&mut l, Op::BeatOn, 1.);
    act(&mut l, Op::Sample, 9.);
    act(&mut l, Op::Sample, 3.);
    play(&mut l, 9599);
    let mut resumed = Live::default();
    for cut in l.mix.board.sampler.cuts.into_iter().flatten() {
        resumed
            .mix
            .prepare_sample(cut, l.mix.clips[0].as_ref().unwrap().clone())
            .unwrap();
    }
    resumed.mix.start_at(l.mix.frame);
    resumed.mix.install(Prepared {
        event: Event {
            at: l.mix.frame,
            seq: l.mix.seq,
            who: Actor::Solo,
            change: Change {
                cut: l.mix.board.sampler.cuts[2],
                ..Change::new(0, Op::Sample, 3.)
            },
            board: l.mix.board,
        },
        clips: l.mix.clips.clone(),
    });
    let a = play(&mut l, 48000);
    let b = play(&mut resumed, 48000);
    assert!(a.iter().zip(&b).all(|(x, y)| x.master == y.master));
    assert!(a[0].master[0].abs() > 0.00001);
    assert_eq!(l.mix.board.sampler.mask, 0);
    assert!(a[28000..].iter().all(|x| x.master == [0., 0.]));
}
