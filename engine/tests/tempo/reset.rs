//! Back to the track's own tempo, from Sync, from a source and while playing.
use super::*;

fn reset(b: &mut Board, i: usize) {
    act(b, i, Op::ResetPitch, TEMPO_RESET);
}
fn settle(b: &mut Board) {
    b.advance(14_400);
}

#[test]
fn a_follower_leaves_sync_and_the_others_play_on() {
    let mut b = pair();
    let (tempo, source) = (b.bpm(1), b.decks[2]);
    reset(&mut b, 1);
    assert!(!b.decks[1].sync && b.tempo_master == Some(2));
    // Nothing jumps. It is halfway back after 150 ms.
    assert!((b.bpm(1) - tempo).abs() < 1e-9);
    b.advance(7200);
    assert!((b.bpm(1) - 167.).abs() < 1e-6, "{}", b.bpm(1));
    b.advance(7200);
    assert_eq!((b.bpm(1), b.speed(1), b.decks[1].returning), (160., 1., 0));
    assert_eq!(b.bpm(2), 174.);
    assert!((b.decks[2].pos - source.pos - 14_400.).abs() < 1e-6);
    // At its own tempo there is nothing to reset, so Sync stays.
    let mut same = Board::default();
    load(&mut same, 0, 174., true);
    load(&mut same, 1, 174., true);
    reset(&mut same, 1);
    assert!(same.decks[1].follows(1));
}

#[test]
fn the_decks_on_a_source_follow_it_back_on_the_beat() {
    let mut b = pair();
    act(&mut b, 2, Op::Range, 100.);
    act(&mut b, 2, Op::Pitch, 8.);
    reset(&mut b, 2);
    for frames in [1, 479, 480, 777, 12_663, 5000] {
        b.advance(frames);
        assert_eq!(b.bpm(1), b.bpm(2));
        aligned(&b);
    }
    assert_eq!(b.bpm(2), 174.);
    assert!(b.decks[1].follows(1));
    // Also when the source is silent and stopped.
    act(&mut b, 2, Op::Pitch, 6.);
    act(&mut b, 2, Op::Pause, 0.);
    act(&mut b, 2, Op::TempoMaster, 1.);
    act(&mut b, 1, Op::Sync, 1.);
    assert_eq!(b.bpm(1), b.bpm(2));
    let tempo = b.bpm(1);
    reset(&mut b, 2);
    assert_eq!(b.bpm(1), tempo);
    settle(&mut b);
    assert_eq!((b.bpm(1), b.bpm(2)), (174., 174.));
}

#[test]
fn every_block_size_and_the_mixer_travel_the_same_way_back() {
    let mut b = pair();
    act(&mut b, 2, Op::Pitch, 6.);
    reset(&mut b, 2);
    let mut whole = b;
    whole.advance(20_000);
    let mut mix = Mixer::default();
    mix.board = b;
    let mut left = 20_000;
    while left > 0 {
        let n = left.min(333);
        b.advance(n as u64);
        mix.render(&mut vec![Output::default(); n]);
        left -= n;
    }
    for i in [1, 2] {
        assert!((b.decks[i].pos - whole.decks[i].pos).abs() < 1e-6);
        assert!((mix.board.decks[i].pos - whole.decks[i].pos).abs() < 1e-6);
    }
    assert_eq!(mix.board.decks[2].held_bpm, whole.decks[2].held_bpm);
}

#[test]
fn a_reset_holds_until_a_fader_passes_zero() {
    let mut b = pair();
    reset(&mut b, 1);
    // What a controller still has to come past, from the first moment on.
    assert_eq!(b.decks[1].pickup_bpm(), Some(160.));
    settle(&mut b);
    assert_eq!(b.decks[1].pickup_bpm(), Some(160.));
    act(&mut b, 1, Op::Pitch, 1.);
    assert_eq!((b.bpm(1), b.decks[1].pickup_bpm()), (161.6, None));
    // A hand on the fader wins at once over the way back.
    reset(&mut b, 1);
    b.advance(960);
    act(&mut b, 1, Op::Pitch, -2.);
    settle(&mut b);
    assert_eq!(b.bpm(1), 156.8);
    // A stopped deck has nothing to smooth.
    act(&mut b, 1, Op::Pause, 0.);
    reset(&mut b, 1);
    assert_eq!((b.bpm(1), b.decks[1].returning), (160., 0));
}

#[test]
fn nothing_but_the_dj_moves_a_deck_while_its_reset_is_on() {
    let mut b = pair();
    act(&mut b, 2, Op::Pitch, 4.);
    act(&mut b, 1, Op::TempoLock, TEMPO_RESET);
    settle(&mut b);
    let own = |b: &Board| {
        assert!(b.decks[1].tempo_locked(1) && !b.decks[1].sync);
        assert_eq!(b.bpm(1), 160.);
    };
    for (op, x) in [
        (Op::Pitch, 5.),
        (Op::Range, 100.),
        (Op::Pitch, 0.),
        (Op::ResetPitch, 0.),
    ] {
        act(&mut b, 1, op, x);
        own(&b);
    }
    act(&mut b, 1, Op::TempoLock, TEMPO_RESET);
    // It can lead. The deck that then follows it does not move it either.
    act(&mut b, 1, Op::TempoMaster, 1.);
    act(&mut b, 2, Op::Pitch, -3.);
    own(&b);
    assert_eq!(b.bpm(2), 160.);
    // Nor does the next Master, by hand or when the fader closes.
    act(&mut b, 2, Op::TempoMaster, 1.);
    own(&b);
    act(&mut b, 1, Op::TempoMaster, 1.);
    act(&mut b, 1, Op::Fader, 0.);
    b.advance(4800);
    own(&b);
    // A source that had Sync on would have gone along with the next one.
    act(&mut b, 2, Op::TempoMaster, 1.);
    assert!(b.decks[2].sync);
    act(&mut b, 2, Op::TempoLock, TEMPO_RESET);
    settle(&mut b);
    act(&mut b, 1, Op::TempoMaster, 1.);
    assert_eq!((b.bpm(2), b.decks[2].tempo_locked(2)), (174., true));
    // Off: no jump, and the fader counts again from zero.
    act(&mut b, 1, Op::TempoLock, 0.);
    assert_eq!((b.bpm(1), b.decks[1].pickup_bpm()), (160., Some(160.)));
    act(&mut b, 1, Op::Pitch, 1.);
    assert_eq!(b.bpm(1), 161.6);
}

#[test]
fn sync_and_the_next_track_turn_the_reset_off() {
    let mut b = pair();
    act(&mut b, 1, Op::TempoLock, TEMPO_RESET);
    act(&mut b, 1, Op::Sync, 1.);
    settle(&mut b);
    act(&mut b, 1, Op::Sync, 0.);
    b.advance(480);
    assert_eq!((b.bpm(1), b.decks[1].returning), (174., 0));
    assert!(!b.decks[1].tempo_lock);
    act(&mut b, 1, Op::TempoLock, TEMPO_RESET);
    act(&mut b, 1, Op::Pause, 0.);
    load(&mut b, 1, 150., true);
    assert!(!b.decks[1].tempo_lock && b.decks[1].follows(1));
}

#[test]
fn the_sound_slides_back_without_a_click() {
    for lock in [false, true] {
        let id = Id([9; 32]);
        let sine = |n: usize| [(n as f32 * 0.03).sin() * 0.5; 2];
        let mut m = Mixer::default();
        m.board.decks[0] = Deck {
            id,
            length: 200_000,
            playing: true,
            lock,
            pitch: 6.,
            ..Default::default()
        };
        m.clips[0] = Some(Arc::new(Clip::new(id, (0..200_000).map(sine).collect())));
        let mut out = vec![Output::default(); 24_000];
        m.render(&mut out);
        let peak = |out: &[Output]| {
            let step = |w: &[Output]| (w[1].a[0] - w[0].a[0]).abs();
            out.windows(2).map(step).fold(0., f32::max)
        };
        let steady = peak(&out[12_000..]);
        reset(&mut m.board, 0);
        let last = out[23_999];
        m.render(&mut out);
        let returning = peak(&[&[last], &out[..]].concat());
        assert!(
            returning < steady * 1.1,
            "key lock {lock}: {returning} after {steady}"
        );
        assert_eq!(m.board.speed(0), 1.);
    }
}
