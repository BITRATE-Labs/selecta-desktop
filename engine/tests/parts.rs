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

use std::f32::consts::TAU;
fn tone(n: usize, hz: f32) -> f32 {
    (TAU * (n % 48000) as f32 * hz / 48000.).sin()
}
// Three deliberately independent sources. A panned instrument and mono
// bass share a mix with a centered harmonic and short, seeded drum hits.
fn signal(n: usize) -> Stereo {
    let v = 0.24 * tone(n, 997.);
    let ins = 0.17 * tone(n, 351.);
    let bass = 0.18 * tone(n, 52.);
    let noise =
        ((n as u32).wrapping_mul(0x9e3779b9).rotate_left(17) as i32) as f32 / i32::MAX as f32;
    let hit = 0.66 * noise * (-((n % 12000) as f32) / 170.).exp();
    [v + ins + bass + hit, v - ins + bass + hit]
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
    let change = Change::new(0, op, value)
        .on(&l.mix.board.decks[0])
        .resolve(&l.mix.board);
    apply(l, change);
}
fn apply(l: &mut Live, change: Change) {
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

fn dry(n: usize, mask: u8) -> Vec<Stereo> {
    let mut l = source(150000);
    act(&mut l, Op::Parts, mask as f64);
    act(&mut l, Op::Play, 0.);
    play(&mut l, n).iter().map(|o| o.a).collect()
}
fn amplitude(v: &[Stereo], hz: f32) -> f32 {
    2. * v
        .iter()
        .enumerate()
        .map(|(n, x)| tone(n, hz) * x[0])
        .sum::<f32>()
        / v.len() as f32
}
#[test]
fn measures_bleed_recombination_and_independent_gains() {
    let n = 48000;
    let full = dry(n, 7);
    let drums = dry(n, 1);
    let voice = dry(n, 2);
    let inst = dry(n, 4);
    let silence = dry(n, 0);
    let mut l = source(150000);
    act(&mut l, Op::TogglePartEq, 1.);
    act(&mut l, Op::Low, 0.);
    act(&mut l, Op::Mid, 0.5);
    act(&mut l, Op::High, 1.5);
    act(&mut l, Op::Play, 0.);
    let eq = play(&mut l, n);
    let mut worst = 0f32;
    let mut hit = [0f64; 4];
    for i in 0..n {
        assert_eq!(full[i], signal(i));
        assert_eq!(silence[i], [0.; 2]);
        for k in 0..2 {
            let sum = drums[i][k] + voice[i][k] + inst[i][k];
            worst = worst.max((full[i][k] - sum).abs());
            assert!((eq[i].a[k] - 0.5 * inst[i][k] - 1.5 * voice[i][k]).abs() < 1e-6);
        }
        if i % 12000 < 240 && i >= 12000 {
            let truth =
                (full[i][0] - 0.24 * tone(i, 997.) - 0.17 * tone(i, 351.) - 0.18 * tone(i, 52.))
                    as f64;
            for (p, part) in [drums[i][0], voice[i][0], inst[i][0], truth as f32]
                .into_iter()
                .enumerate()
            {
                hit[p] += part as f64 * truth;
            }
        }
    }
    assert!(worst < 2e-7);
    let ratios = hit.map(|x| x / hit[3]);
    println!("Peak reversal error {worst}, drum impulse projection {ratios:?}");
    assert!(ratios[0] > 0.80 && ratios[1].abs() < 0.12 && ratios[2].abs() < 0.20);
    for (name, hz, selected) in [
        ("voice", 997., 1),
        ("instrument", 351., 2),
        ("bass", 52., 2),
    ] {
        let gain = [&drums, &voice, &inst].map(|x| amplitude(x, hz) / amplitude(&full, hz));
        println!("{name} projection to drums / vocal / instruments {gain:?}");
        assert!(gain[selected] > 0.83);
        for (p, x) in gain.into_iter().enumerate() {
            if p != selected {
                assert!(x.abs() < 0.17)
            }
        }
    }
}

#[test]
fn split_goes_to_the_chosen_deck_and_rejects_stale_or_unsafe_targets() {
    let mut live = source(48000);
    act(&mut live, Op::Sync, 1.);
    act(&mut live, Op::Play, 1.);
    play(&mut live, 1073);
    let original = live.mix.board;
    for target in 1..DECKS {
        let mut b = original;
        let bit = 1 << ((target - 1) % 3);
        let mut change = Change::new(0, Op::Split, f64::from(bit))
            .on(&b.decks[0])
            .paired(&b.decks[target]);
        change.destination = Some(target);
        let request: Change =
            serde_json::from_str(&serde_json::to_string(&change).unwrap()).unwrap();
        b.apply(Actor::Solo, request).unwrap();
        assert_eq!(request.partner_side(), target);
        let moved = b.decks[target];
        assert_eq!(moved.parts, bit);
        assert_eq!(moved.pos, original.decks[0].pos);
        assert_eq!(moved.id, original.decks[0].id);
        assert_eq!(moved.fader, original.decks[target].fader);
        assert!(moved.playing && moved.follows(target));
        assert_eq!(b.decks[0].parts & bit, 0);
        for i in 1..DECKS {
            if i != target {
                assert_eq!(b.decks[i], original.decks[i]);
            }
        }
        let mut stale = original;
        stale.decks[target].rev += 1;
        let before = stale;
        assert!(stale.apply(Actor::Solo, request).is_err());
        assert_eq!(stale, before);
        for dest in [0, DECKS] {
            let mut wrong = original;
            change.destination = Some(dest);
            assert!(wrong.apply(Actor::Solo, change).is_err());
            assert_eq!(wrong, original);
        }
    }
}

#[test]
fn moving_a_part_keeps_the_grain_phase_of_a_playing_key_locked_track() {
    for (pitch, shift) in [(4.7, 0.), (0., 3.), (-5.5, -4.)] {
        let mut reference = source(120000);
        let mut split = source(120000);
        for l in [&mut reference, &mut split] {
            act(l, Op::Play, 0.);
            act(l, Op::Pitch, pitch);
            act(l, Op::Lock, 1.);
            act(l, Op::Transpose, shift);
            play(l, 23817);
        }
        let mut board = split.mix.board;
        board.decks[2].fader = 1.;
        split.mix.board = board;
        let change = Change::new(0, Op::Split, 2.)
            .on(&board.decks[0])
            .paired(&board.decks[2]);
        board.apply(Actor::Solo, change).unwrap();
        let mut clips = split.mix.clips.clone();
        clips[2] = clips[0].clone();
        split
            .mix
            .queue(Prepared {
                event: Event {
                    seq: split.mix.seq + 1,
                    at: split.mix.frame,
                    who: Actor::Solo,
                    change,
                    board,
                },
                clips,
            })
            .unwrap();
        split.at_boundary();
        let expected = play(&mut reference, 27213);
        let actual = play(&mut split, 27213);
        let worst = expected
            .iter()
            .zip(actual)
            .flat_map(|(e, a)| [0, 1].map(|k| (e.master[k] - a.master[k]).abs()))
            .fold(0_f32, f32::max);
        assert!(
            worst < 1e-6,
            "pitch={pitch},shift={shift},peak difference={worst}"
        );
    }
}

#[test]
fn fx_mask_does_not_change_a_bypassed_voice_or_leak_into_a_closed_channel() {
    let mut l = source(220000);
    act(&mut l, Op::Play, 0.);
    act(&mut l, Op::Parts, 2.);
    act(&mut l, Op::SoloFxPart, 1.);
    act(&mut l, Op::SelectFx, ColorFx::Noise.index() as f64);
    act(&mut l, Op::Color, 0.95);
    act(&mut l, Op::BeatSelect, 6.);
    act(&mut l, Op::BeatDepth, 0.9);
    act(&mut l, Op::BeatOn, 1.);
    let reference = dry(56000, 2);
    for (i, o) in play(&mut l, 31000).iter().enumerate() {
        assert_eq!(reference[i], o.a);
        assert_eq!(o.master, o.a.map(|x| x * 0.8));
    }
    act(&mut l, Op::ToggleFxPart, 2.);
    let changed = play(&mut l, 25000);
    assert!(
        changed
            .iter()
            .enumerate()
            .any(|(i, o)| (o.a[0] - reference[31000 + i][0]).abs() > 0.02)
    );
    l.mix.phones.cue[0] = true;
    act(&mut l, Op::Fader, 0.);
    let private = play(&mut l, 30000);
    assert!(private.iter().any(|o| o.phones[0].abs() > 0.01));
    assert!(
        private
            .iter()
            .all(|o| o.master == [0.; 2] && o.a == [0.; 2])
    );
    act(&mut l, Op::TogglePart, 2.);
    act(&mut l, Op::Fader, 1.);
    assert!(
        play(&mut l, 10000)
            .iter()
            .all(|o| o.phones == [0.; 2] && o.master == [0.; 2])
    );
}

#[test]
fn copying_across_the_mixer_is_read_only_on_the_source_and_requires_a_new_play() {
    let mut l = source(160000);
    act(&mut l, Op::Play, 1.);
    play(&mut l, 9413);
    let mut b = l.mix.board;
    b.decks[0].owner = Some(Actor::Friend);
    b.decks[1].fader = 0.23;
    b.decks[1].low = 0.;
    let before = b;
    let m = Change::new(0, Op::CopyDeck, 0.)
        .on(&b.decks[0])
        .paired(&b.decks[1]);
    b.apply(Actor::Host, m).unwrap();
    let [a, t, c, d, ..] = b.decks;
    assert_eq!(a, before.decks[0]);
    assert_eq!((c, d), (before.decks[2], before.decks[3]));
    assert_eq!((a.id, a.pos, a.marks), (t.id, t.pos, t.marks));
    assert_eq!(
        (t.playing, t.starts, t.rev, t.owner),
        (false, 0, 1, Some(Actor::Host))
    );
    assert_eq!((t.low, t.fader), (0., 0.23));
    assert!(b.apply(Actor::Host, m).is_err());
    let mut playing = before;
    playing.decks[1].playing = true;
    assert!(playing.apply(Actor::Host, m).is_err());
    let mut busy = before;
    busy.decks[1].owner = Some(Actor::Friend);
    assert!(busy.apply(Actor::Host, m).is_err());
    let mut leader = before;
    leader.decks[0].sync = true;
    leader.decks[0].leader = 1;
    assert!(leader.apply(Actor::Host, m).is_err());
    assert_eq!(leader.decks[1], before.decks[1]);
}

#[test]
fn split_and_dual_moves_are_atomic_and_revision_checked() {
    let mut l = source(1000000);
    act(&mut l, Op::Play, 1.);
    play(&mut l, 20123);
    let mut b = l.mix.board;
    let original = b;
    let m = Change::new(0, Op::Split, 1.)
        .on(&b.decks[0])
        .paired(&b.decks[2]);
    b.apply(Actor::Solo, m).unwrap();
    let [a, _, c, ..] = b.decks;
    assert_eq!(a.pos, c.pos);
    assert_eq!(a.id, c.id);
    assert_eq!((a.parts, c.parts, c.fader, c.rev), (6, 1, 0., 1));
    assert!(a.playing && c.playing);
    assert!(b.apply(Actor::Solo, m).is_err());
    let pause = Change::new(0, Op::Pause, 0.).on(&a).paired(&c);
    let mut changed = b;
    changed.decks[2].owner = Some(Actor::Friend);
    assert!(changed.apply(Actor::Solo, pause).is_err());
    assert!(changed.decks[0].playing);
    let stale = Change::new(0, Op::BeatJump, 8.)
        .on(&a)
        .paired(&original.decks[2]);
    assert!(b.apply(Actor::Solo, stale).is_err());
    let again = Change::new(0, Op::Split, 2.).on(&a).paired(&c);
    assert!(b.apply(Actor::Solo, again).is_err());
    assert_eq!(b.decks[0].parts, 6);
    b.apply(Actor::Solo, pause).unwrap();
    let jump = Change::new(0, Op::BeatJump, 8.).on(&a).paired(&c);
    b.apply(Actor::Solo, jump).unwrap();
    assert!(b.decks[0].pos > a.pos);
    assert_eq!(b.decks[0].pos, b.decks[2].pos);
    assert!(!b.decks[2].playing && !b.decks[0].playing);
    b.decks[2].pos = 999999.;
    let before = b;
    assert!(b.apply(Actor::Solo, jump).is_err());
    assert_eq!(before, b);
}

fn replay_root() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!(
            "parts-replay-{}-{:?}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            std::thread::current().id()
        ))
}

#[test]
fn newly_prepared_audio_cannot_rewrite_the_start_of_a_recording() {
    check_studio_replay(1., &[0, 8, 0, 8, 0, 0, 0, 0]);
}

#[test]
fn bass_replays_after_studio_switch_with_key_lock() {
    check_studio_replay(8., &[0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 8]);
}

fn check_studio_replay(mask: f64, frame: &[u8]) {
    use detail::{CHUNK, SAMPLES, Span};
    let mut live = source(CHUNK * 2);
    let clip = live.mix.clips[0].clone().unwrap();
    act(&mut live, Op::Parts, mask);
    act(&mut live, Op::Pitch, 6.);
    act(&mut live, Op::Lock, 1.);
    act(&mut live, Op::Play, 1.);
    let root = replay_root();
    live.recorder =
        Some(Recorder::start(root.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    let mut original = play(&mut live, 12500);
    let page = frame.repeat(SAMPLES);
    clip.detail_publish(0, &page).unwrap();
    let mut enable = Change::new(0, Op::DetailedParts, 0.).on(&live.mix.board.decks[0]);
    enable.detail = Some(Span { from: 0, until: 1 });
    apply(&mut live, enable);
    original.extend(play(&mut live, 39800));
    act(&mut live, Op::DetailedParts, 0.);
    original.extend(play(&mut live, 13300));
    live.recorder.take().unwrap().close().unwrap();
    assert!(!root.join("master.wav").exists());
    let history = Arc::new(History::open(&root).unwrap());
    let fresh = source(CHUNK * 2).mix.clips[0].clone().unwrap();
    let mut player = Player::new(history, HashMap::from([(fresh.id, fresh.clone())]));
    assert!(
        !player.complete(),
        "do not substitute instant audio for a missing region"
    );
    fresh.detail_publish(0, &page).unwrap();
    fresh.detail_publish(1, &page).unwrap();
    assert!(player.complete());
    for start in [0, 12000, 27000, 51900, 57300] {
        player.seek(start as u64);
        player.playing = true;
        let mut samples = vec![Output::default(); 4500];
        player.render(&mut samples);
        for (j, s) in samples.iter().enumerate() {
            for k in 0..2 {
                let err = (s.master[k] - original[start + j].master[k]).abs();
                assert!(err < 0.000003, "{start} + {j}, error {err}");
            }
        }
    }
}

#[test]
fn retraces_a_split_under_stretch_and_echo_after_a_seek_without_storing_audio() {
    let mut live = source(900000);
    for (op, value) in [
        (Op::Play, 1.),
        (Op::Parts, 6.),
        (Op::Transpose, 2.),
        (Op::FxParts, 2.),
        (Op::BeatOn, 1.),
        (Op::BeatDepth, 0.73),
        (Op::SelectFx, ColorFx::DubEcho.index() as f64),
        (Op::Color, 0.49),
    ] {
        act(&mut live, op, value)
    }
    play(&mut live, 264579);
    let root = replay_root();
    let clip = live.mix.clips[0].clone().unwrap();
    live.recorder =
        Some(Recorder::start(root.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    let mut original = play(&mut live, 35789);
    for (op, v, n) in [
        (Op::TogglePart, 1., 50000),
        (Op::TogglePartEq, 1., 5000),
        (Op::Low, 0.4, 51000),
        (Op::FxParts, 1., 285000),
    ] {
        act(&mut live, op, v);
        original.extend(play(&mut live, n));
    }
    live.recorder.take().unwrap().close().unwrap();
    assert!(!root.join("master.wav").exists());
    let history = Arc::new(History::open(&root).unwrap());
    let csv = root.join("parts.csv");
    history.export(&csv).unwrap();
    let actions = std::fs::read_to_string(root.join("parts.actions.csv")).unwrap();
    assert!(
        actions.contains(",Parts,7,")
            && actions.contains(",FxParts,1,")
            && actions.contains(",PartEq,1,")
    );
    let mut player = Player::new(history, HashMap::from([(clip.id, clip)]));
    for start in [0, 35000, 86000, 140500, 383000] {
        player.seek(start as u64);
        player.playing = true;
        let mut frames = vec![Output::default(); 3000];
        player.render(&mut frames);
        for (n, x) in frames.iter().enumerate() {
            for k in 0..2 {
                let err = (x.master[k] - original[start + n].master[k]).abs();
                assert!(err < 0.000003, "{start} + {n}, error {err}");
            }
        }
    }
}

#[test]
fn copy_to_an_explicit_deck_preserves_mix_and_rejects_a_live_or_stale_target() {
    let mut l = source(160000);
    act(&mut l, Op::Play, 1.);
    play(&mut l, 9413);
    let mut b = l.mix.board;
    b.decks[3].fader = 0.2;
    let before = b;
    let mut m = Change::new(0, Op::CopyDeck, 0.)
        .on(&b.decks[0])
        .paired(&b.decks[3]);
    m.destination = Some(3);
    b.apply(Actor::Solo, m).unwrap();
    assert_eq!(b.decks[0], before.decks[0]);
    assert_eq!(b.decks[1], before.decks[1]);
    assert_eq!(b.decks[3].id, b.decks[0].id);
    assert_eq!(b.decks[3].pos, b.decks[0].pos);
    assert_eq!(b.decks[3].fader, 0.2);
    assert!(!b.decks[3].playing);
    assert!(b.apply(Actor::Solo, m).is_err());
    b.decks[3].playing = true;
    assert!(b.apply(Actor::Solo, m.paired(&b.decks[3])).is_err());
    m.destination = Some(0);
    assert!(b.apply(Actor::Solo, m.paired(&b.decks[0])).is_err());
}

#[test]
fn studio_bass_and_other_recombine_and_hardware_operates_the_pair() {
    let mut live = source(48000);
    let clip = live.mix.clips[0].clone().unwrap();
    let bytes = [0, 0, 0, 0, 0, 0, 0, 0, 0, 16, 0, 16].repeat(detail::SAMPLES);
    clip.detail_publish(0, &bytes).unwrap();
    let mut enable = Change::new(0, Op::DetailedParts, 0.).on(&live.mix.board.decks[0]);
    enable.detail = Some(detail::Span { from: 0, until: 1 });
    apply(&mut live, enable);
    act(&mut live, Op::TogglePart, 16.);
    assert_eq!(live.mix.board.decks[0].parts, 11);
    act(&mut live, Op::TogglePart, 4.);
    assert_eq!(live.mix.board.decks[0].parts, 3);
    act(&mut live, Op::TogglePart, 4.);
    assert_eq!(live.mix.board.decks[0].parts, 7);
    act(&mut live, Op::Parts, 8.);
    act(&mut live, Op::Play, 0.);
    let audio = play(&mut live, 12000);
    assert!((audio[11000].a[0] - 0.25).abs() < 0.001);
    act(&mut live, Op::TogglePart, 16.);
    assert_eq!(live.mix.board.decks[0].parts, 4);
}

/// Deck A plays a track that this computer has no Studio stems of. The DJs
/// may have them.
fn unprepared(remote: bool, studio: bool, mask: f64) -> anyhow::Result<Live> {
    let mut live = source(2 * PAGE);
    if remote {
        let clip = Clip::paged(Id([33; 32]), 2 * PAGE, vec![])?;
        for i in 0..2 {
            clip.publish(i, (i * PAGE..(i + 1) * PAGE).map(signal).collect())?;
        }
        live.mix.clips[0] = Some(Arc::new(clip));
    }
    act(&mut live, Op::Parts, mask);
    act(&mut live, Op::Play, 0.);
    if studio {
        let deck = &live.mix.board.decks[0];
        let mut change = Change::new(0, Op::DetailedParts, 0.).on(deck);
        change.detail = Some(detail::Span { from: 0, until: 1 });
        let (at, seq, mut board, clips) = live.mix.forecast();
        board.apply(Actor::System, change)?;
        let event = Event {
            at,
            seq: seq + 1,
            who: Actor::System,
            change,
            board,
        };
        live.mix.queue(Prepared { event, clips })?;
        live.at_boundary();
    }
    Ok(live)
}

/// Only a room track can lack a section that the DJs prepared.
#[test]
fn a_listener_hears_instant_where_the_djs_have_studio() {
    let render = |remote: bool, studio: bool, mask: f64| -> anyhow::Result<Vec<Output>> {
        Ok(play(&mut unprepared(remote, studio, mask)?, 12000))
    };
    assert!(
        render(false, true, 3.).is_err(),
        "a local copy still needs it"
    );
    // Drums and vocal, then everything but the bass.
    for mask in [3., 19.] {
        let instant = render(true, false, mask).unwrap();
        let listener = render(true, true, mask).unwrap();
        assert!(instant.iter().any(|x| x.master[0].abs() > 0.01));
        for (a, b) in instant.iter().zip(&listener) {
            assert!((a.master[0] - b.master[0]).abs() < 0.00001);
        }
    }
    // They have no bass of its own, so it comes with the instruments.
    let instruments = render(true, false, 4.).unwrap();
    let solo = render(true, true, 8.).unwrap();
    assert!(solo.iter().any(|x| x.master[0].abs() > 0.01));
    for (a, b) in instruments.iter().zip(&solo) {
        assert!((a.master[0] - b.master[0]).abs() < 0.00001);
    }
}

#[test]
fn a_listener_hears_a_track_split_over_two_decks_once() {
    // Move the bass, then the instruments without it.
    for part in [8., 16.] {
        let mut whole = unprepared(true, true, 7.).unwrap();
        let mut split = unprepared(true, true, 7.).unwrap();
        split.mix.board.decks[2].fader = 1.;
        let mut board = split.mix.board;
        let change = Change::new(0, Op::Split, part)
            .on(&board.decks[0])
            .paired(&board.decks[2]);
        board.apply(Actor::Solo, change).unwrap();
        let mut clips = split.mix.clips.clone();
        clips[2] = clips[0].clone();
        let event = Event {
            at: split.mix.frame,
            seq: split.mix.seq + 1,
            who: Actor::Solo,
            change,
            board,
        };
        split.mix.queue(Prepared { event, clips }).unwrap();
        let expected = play(&mut whole, 12000);
        assert!(expected.iter().any(|x| x.master[0].abs() > 0.01));
        for (a, b) in expected.iter().zip(play(&mut split, 12000)) {
            assert!((a.master[0] - b.master[0]).abs() < 0.00001);
        }
        if part == 8. {
            // Fading out the instruments leaves the bass deck to be heard.
            split.mix.board.decks[0].fader = 0.;
            let alone = play(&mut split, 6000);
            assert!(alone[3000..].iter().any(|x| x.master[0].abs() > 0.01));
        }
    }
}

#[test]
fn a_listeners_recording_replays_what_they_heard() {
    let mut live = unprepared(true, true, 8.).unwrap();
    let root = replay_root();
    live.recorder =
        Some(Recorder::start(root.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    let mut original = play(&mut live, 12000);
    act(&mut live, Op::Parts, 9.);
    original.extend(play(&mut live, 6000));
    assert!(live.mix.board.decks[0].detail.is_some());
    live.recorder.take().unwrap().close().unwrap();
    let history = Arc::new(History::open(&root).unwrap());
    let clip = source(2 * PAGE).mix.clips[0].clone().unwrap();
    let mut player = Player::new(history, HashMap::from([(clip.id, clip)]));
    assert!(player.complete());
    for start in [0, 7000, 14000] {
        player.seek(start as u64);
        player.playing = true;
        let mut samples = vec![Output::default(); 3000];
        player.render(&mut samples);
        assert!(samples.iter().any(|x| x.master[0].abs() > 0.01));
        for (a, b) in samples.iter().zip(&original[start..]) {
            assert!((a.master[0] - b.master[0]).abs() < 0.00001);
        }
    }
}
