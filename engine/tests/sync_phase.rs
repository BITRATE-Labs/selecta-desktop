//! Sync holds beat phase across Play, hand-set loops and loop exit.
use selecta_engine::*;

const CUE: f64 = 50521.;

fn load(b: &mut Board, i: usize, bpm: f64, sync: bool) {
    let seq = b.decks[i].rev + 1;
    let mut c = Change::select(
        i,
        Id([(10 * i + seq as usize) as u8; 32]),
        Marks {
            bpm,
            grid: 153. + (i * 27) as f64,
            cue: CUE,
            ..Default::default()
        },
        seq,
    );
    c.load = LoadOptions { sync, lock: false };
    b.apply(Actor::Solo, c).unwrap();
    b.apply(
        Actor::System,
        Change::new(i, Op::Ready, 8_000_000.).on(&b.decks[i]),
    )
    .unwrap();
    b.apply(Actor::Solo, Change::new(i, Op::Fader, 1.).on(&b.decks[i]))
        .unwrap();
}
fn act(b: &mut Board, i: usize, op: Op, x: f64) {
    b.apply(Actor::Solo, Change::new(i, op, x).on(&b.decks[i]))
        .unwrap();
}
fn step(b: &Board, i: usize) -> f64 {
    beat(b.decks[i].marks.bpm)
}
/// Follower deck 1 minus master deck 2, in beats.
fn offset(b: &Board) -> f64 {
    let phase = |i: usize| (b.decks[i].pos - b.decks[i].marks.grid) / step(b, i);
    phase(1) - phase(2)
}
/// In phase to within `unit` beats (1 = on a beat, 0.5 = on a half beat).
fn in_phase(b: &Board, unit: f64) -> bool {
    let x = offset(b) / unit;
    (x - x.round()).abs() < 1e-6
}
/// Master deck 2 playing at 174 BPM. Follower deck 1 (160 BPM) parked at its
/// cue. `sync` covers both the follower's switch and the master's.
fn parked(sync: bool) -> Board {
    let mut b = Board::default();
    load(&mut b, 2, 174., false);
    load(&mut b, 1, 160., sync);
    act(&mut b, 2, Op::Play, 1.);
    b.advance(4711);
    b
}
fn running() -> Board {
    let mut b = parked(true);
    act(&mut b, 1, Op::Play, 1.);
    assert!(in_phase(&b, 1.));
    b
}

#[test]
fn late_play_lands_on_the_masters_nearest_beat_and_stays_there() {
    for ms in [0, 9, 17, 33, 50, 81, 117, 150, 173, 200] {
        let mut b = parked(true);
        b.advance(ms * 48);
        let master = b.decks[2].pos;
        act(&mut b, 1, Op::Play, 1.);
        let moved = b.decks[1].pos - CUE;
        assert!(in_phase(&b, 1.), "{ms} ms late: {} beats", offset(&b));
        assert!(
            moved.abs() <= step(&b, 1) / 2. + 1e-9,
            "{ms} ms late moved {moved} frames"
        );
        assert_eq!(b.decks[2].pos, master, "the master never moves");
        assert_eq!(b.decks[1].starts, 1);
        // Sync holds tempo exactly, so the phase cannot drift afterwards.
        for n in [1, 480, 4800, 48_000, 480_000] {
            b.advance(n);
            assert!(in_phase(&b, 1.), "{ms} ms late drifted by {}", offset(&b));
        }
    }
}

#[test]
fn hand_set_loops_round_to_a_pad_length_and_never_slip() {
    // (beats wanted, error in ms): short and long, both directions, plus a
    // half-beat roll that only lines up on half beats until it is left.
    for (beats, ms) in [
        (1., -30.7),
        (1., 18.2),
        (16., -30.7),
        (16., 18.2),
        (0.5, 9.),
    ] {
        // The looping deck may be the follower or a master without Sync.
        for looper in [1, 2] {
            let mut b = running();
            let len = beats * step(&b, looper);
            act(&mut b, looper, Op::LoopIn, 0.);
            let start = b.decks[looper].pos;
            let hand = len + ms * 48. * b.speed(looper);
            b.advance((hand / b.speed(looper)).round() as u64);
            act(&mut b, looper, Op::LoopOut, 0.);
            let d = b.decks[looper];
            assert_eq!(d.loop_in, start);
            assert!(
                (d.loop_out - d.loop_in - len).abs() < 1e-6,
                "{beats} beats {ms} ms on deck {looper}: {} frames",
                d.loop_out - d.loop_in
            );
            let unit = beats.min(1.);
            let pass = (len / b.speed(looper)).ceil() as u64;
            for p in 0..16 {
                b.advance(pass + 37 * p);
                assert!(
                    in_phase(&b, unit),
                    "pass {p}, {beats} beats on deck {looper}: {}",
                    offset(&b)
                );
            }
            act(&mut b, looper, Op::Loop, 0.);
            assert!(!b.decks[looper].looping());
            assert!(in_phase(&b, 1.), "exit: {}", offset(&b));
            b.advance(19 * 48_000);
            assert!(in_phase(&b, 1.), "after exit: {}", offset(&b));
        }
    }
}

#[test]
fn sync_off_keeps_the_pressed_play_and_the_exact_hand_loop() {
    for ms in [9, 81, 200] {
        let mut b = parked(false);
        b.advance(ms * 48);
        act(&mut b, 1, Op::Play, 1.);
        assert_eq!(b.decks[1].pos, CUE);
        b.advance(1234);
        let pos = b.decks[1].pos;
        assert_eq!(pos, CUE + 1234.);
        act(&mut b, 1, Op::LoopIn, 0.);
        b.advance(31_111);
        let out = b.decks[1].pos;
        act(&mut b, 1, Op::LoopOut, 0.);
        assert_eq!(
            (b.decks[1].loop_in, b.decks[1].loop_out),
            (pos, out),
            "unrounded"
        );
        b.advance(77_777);
        let inside = b.decks[1].pos;
        act(&mut b, 1, Op::Loop, 0.);
        assert_eq!(b.decks[1].pos, inside, "exit stays where it was");
        assert_eq!(b.decks[1].pos, pos + (31_111. + 77_777.) % 31_111.);
    }
}

#[test]
fn synced_loop_uses_the_nearest_length_that_fits() {
    for (hand, room, want) in [(1.45, 5., 1.), (1.9, 1.95, 1.)] {
        let mut b = running();
        let step = step(&b, 1);
        let start = b.decks[1].pos;
        b.decks[1].length = (start + room * step) as usize;
        act(&mut b, 1, Op::LoopIn, 0.);
        b.advance((hand * step / b.speed(1)).round() as u64);
        act(&mut b, 1, Op::LoopOut, 0.);
        assert_eq!(b.decks[1].loop_out, start + want * step);
    }
}

#[test]
fn synced_half_beat_exit_smooths_the_phase_jump() {
    let mut m = Mixer::default();
    m.board = running();
    let start = m.board.decks[1].pos;
    let beat = step(&m.board, 1);
    let data = (0..150_000)
        .map(|i| {
            let phase = (i as f64 - start) / beat;
            [(0.5 * (phase * std::f64::consts::TAU).cos()) as f32; 2]
        })
        .collect();
    let id = m.board.decks[1].id;
    m.clips[1] = Some(std::sync::Arc::new(Clip::new(id, data)));
    act(&mut m.board, 1, Op::LoopIn, 0.);
    m.board.advance((beat * 0.51 / m.board.speed(1)) as u64);
    act(&mut m.board, 1, Op::LoopOut, 0.);
    let mut buf = [Output::default(); 256];
    m.render(&mut buf);
    let before = buf[255].b[0];
    act(&mut m.board, 1, Op::Loop, 0.);
    assert!(in_phase(&m.board, 1.));
    m.render(&mut buf);
    assert!(before * buf[255].b[0] < -0.05);
    let mut last = before;
    for frame in buf {
        assert!((frame.b[0] - last).abs() < 0.02, "{last} -> {}", frame.b[0]);
        last = frame.b[0];
    }
}

fn checked_load(b: &mut Board, i: usize, bpm: f64, grid: bool, sync: bool, detected: bool) {
    let marks = Marks {
        bpm,
        grid: 0.,
        ..Default::default()
    };
    let mut c = Change::select(i, Id([i as u8 + 1; 32]), marks, 1);
    c.has_grid = Some(grid);
    c.load.sync = sync;
    b.apply(Actor::Solo, c).unwrap();
    let mut ready = Change::new(i, Op::Ready, 8_000_000.).on(&b.decks[i]);
    ready.marks = detected.then_some(marks);
    b.apply(Actor::System, ready).unwrap();
}

#[test]
fn planet_dust_without_a_grid_never_borrows_the_master_tempo() {
    let mut b = Board::default();
    checked_load(&mut b, 0, 174., true, false, false);
    checked_load(&mut b, 1, 109., false, true, false);
    assert!(!b.decks[1].sync);
    assert_eq!(b.bpm(1), 109.);
    assert_eq!(b.speed(1), 1.);
    act(&mut b, 1, Op::Range, 100.);
    let err = b
        .apply(Actor::Solo, Change::new(1, Op::Sync, 1.).on(&b.decks[1]))
        .unwrap_err()
        .to_string();
    assert!(err.contains("no beat grid") && err.contains("Grid & cues"));
    assert_eq!(b.speed(1), 1.);
    let mut edit = Change::new(1, Op::Grid, 0.).on(&b.decks[1]);
    edit.marks = Some(b.decks[1].marks);
    b.apply(Actor::Solo, edit).unwrap();
    act(&mut b, 1, Op::Sync, 1.);
    assert_eq!(b.bpm(1), 174.);
}

#[test]
fn sync_holds_at_any_distance_and_leaves_the_range_alone() {
    let mut b = Board::default();
    checked_load(&mut b, 0, 128., true, false, false);
    checked_load(&mut b, 1, 105.11, true, true, false);
    assert!(b.decks[1].sync, "Sync on load");
    act(&mut b, 1, Op::Sync, 0.);
    act(&mut b, 1, Op::ResetPitch, 0.);
    act(&mut b, 1, Op::Sync, 1.);
    assert_eq!((b.bpm(1), b.decks[1].range), (128., 6.));
    // Every way the shared tempo can move away.
    act(&mut b, 0, Op::Range, 100.);
    for percent in [60., -70., 100.] {
        act(&mut b, 0, Op::Pitch, percent);
        assert!(b.decks[1].sync);
        assert_eq!(b.bpm(1), b.bpm(0));
    }
    checked_load(&mut b, 2, 174., true, false, false);
    act(&mut b, 2, Op::TempoMaster, 1.);
    assert_eq!((b.bpm(1), b.decks[1].range), (174., 6.));
    // An analyzed grid at zero counts. A missing one still refuses.
    checked_load(&mut b, 3, 105., false, true, true);
    assert_eq!(b.bpm(3), 174.);
    checked_load(&mut b, 4, 174., false, false, false);
    let before = b;
    act(&mut b, 4, Op::TempoMaster, 1.);
    assert!(b.sync_notice(&before, 3).unwrap().contains("no beat grid"));
    assert!(!b.decks[1].sync && !b.decks[3].sync);
    assert_eq!(b.bpm(1), 174.);
}

#[test]
fn the_fader_takes_over_without_a_jump_after_sync() {
    let synced = |bpm: f64, pitch: f64| {
        let mut b = Board::default();
        checked_load(&mut b, 0, 128., true, false, false);
        checked_load(&mut b, 1, bpm, true, true, false);
        act(&mut b, 1, Op::Pitch, pitch);
        act(&mut b, 1, Op::Sync, 0.);
        assert!(!b.decks[1].sync);
        assert_eq!(b.bpm(1), 128.);
        b
    };
    // Within the range the tempo waits until the fader reaches it.
    let mut b = synced(125., -4.);
    for (pitch, bpm) in [(0., 128.), (2., 128.), (2.41, 128.0125), (1., 126.25)] {
        act(&mut b, 1, Op::Pitch, pitch);
        assert!((b.bpm(1) - bpm).abs() < 1e-9, "{pitch}: {}", b.bpm(1));
    }
    // Beyond it, each move of the fader shifts the tempo by as much.
    for (track, back) in [(105.11, -6.), (160., 6.)] {
        let mut b = synced(track, 0.);
        for pitch in [0., 1., -2., 0.3, back] {
            act(&mut b, 1, Op::Pitch, pitch);
            let shifted = 128. + track * pitch / 100.;
            assert!((b.bpm(1) - shifted).abs() < 1e-9, "{pitch}");
        }
        assert_eq!(b.decks[1].range, 6.);
        // A wider range has a place for it again.
        let before = b.bpm(1);
        act(&mut b, 1, Op::Range, 100.);
        act(&mut b, 1, Op::Pitch, 0.);
        assert_eq!(b.bpm(1), before);
        let mark = (before / track - 1.) * 100.;
        act(&mut b, 1, Op::Pitch, mark * 1.01);
        assert!((b.bpm(1) - before).abs() < 0.3);
        assert_eq!(b.decks[1].held_bpm, None);
    }
    // The fader already rests on the tempo. A controller's fader may not, so
    // the deck still says that its tempo waits to be picked up.
    let mut b = synced(128., 0.);
    assert_eq!(b.decks[1].held_bpm, Some(128.));
    act(&mut b, 1, Op::Pitch, 1.);
    assert_eq!((b.bpm(1), b.decks[1].held_bpm), (129.28, None));
}

#[test]
fn correcting_the_grid_after_sync_never_changes_the_speed() {
    let mut b = Board::default();
    checked_load(&mut b, 0, 128., true, false, false);
    checked_load(&mut b, 1, 125., true, true, false);
    act(&mut b, 1, Op::Sync, 0.);
    let mut double = Change::new(1, Op::Grid, 0.).on(&b.decks[1]);
    double.marks = Some(Marks {
        bpm: 250.,
        ..b.decks[1].marks
    });
    b.apply(Actor::Solo, double).unwrap();
    assert_eq!((b.speed(1), b.bpm(1)), (1.024, 256.));
}

#[test]
fn grid_loop_edges_follow_offset_beats_with_or_without_sync() {
    for sync in [true, false] {
        let mut b = parked(sync);
        b.decks[1].has_grid = Some(true);
        let beat = step(&b, 1);
        let start = b.decks[1].marks.grid + 4. * beat;
        b.decks[1].pos = start - 0.15 * beat;
        let original = b.decks[1].pos;
        act(&mut b, 1, Op::LoopIn, 1.);
        assert_eq!(b.decks[1].jog.pin, Some(start));
        assert_eq!(b.decks[1].pos, original);
        b.decks[1].pos = start + 3.11 * beat;
        act(&mut b, 1, Op::LoopOut, 1.);
        assert_eq!(b.decks[1].loop_in, start);
        assert_eq!(b.decks[1].loop_out, start + 3. * beat);
        assert_eq!(b.decks[1].jog.pin, None);
    }
}

#[test]
fn grid_loop_edges_respect_track_bounds_and_missing_grids() {
    let mut b = parked(false);
    let d = &mut b.decks[1];
    let beat = beat(d.marks.bpm);
    d.has_grid = Some(true);
    d.marks.grid = 0.8 * beat;
    d.pos = 0.;
    d.length = (3.6 * beat) as usize;
    act(&mut b, 1, Op::LoopIn, 1.);
    assert_eq!(b.decks[1].jog.pin, Some(0.8 * beat));
    b.decks[1].pos = 3.55 * beat;
    act(&mut b, 1, Op::LoopOut, 1.);
    assert_eq!(b.decks[1].loop_out, 2.8 * beat);
    act(&mut b, 1, Op::Loop, 0.);
    b.decks[1].has_grid = Some(false);
    b.decks[1].pos = 300.;
    act(&mut b, 1, Op::LoopIn, 1.);
    assert_eq!(b.decks[1].jog.pin, Some(300.));
    b.decks[1].pos = 9000.;
    act(&mut b, 1, Op::LoopOut, 1.);
    assert_eq!(b.decks[1].loop_out, 9000.);
}

/// Deck 0 leads at `lead`, deck 1 follows on the grid of `track`.
fn pair(lead: f64, track: f64) -> Board {
    let mut b = Board::default();
    checked_load(&mut b, 0, lead, true, false, false);
    checked_load(&mut b, 1, track, true, true, false);
    assert!(b.decks[1].sync);
    b
}

#[test]
fn half_and_double_count_as_the_same_music() {
    for (lead, track, bpm) in [
        (174., 87., 87.),
        (174., 86.9, 87.),
        (174., 88., 87.),
        (174., 95., 87.),
        (160., 87., 80.),
        (140., 70., 70.),
        (87., 174., 174.),
        (87., 170., 174.),
        // Different music. Sync pulls it all the way.
        (174., 97., 174.),
        (174., 105., 174.),
        (174., 128., 174.),
        (128., 105.11, 128.),
        (87., 105., 87.),
    ] {
        let b = pair(lead, track);
        assert_eq!(b.bpm(1), bpm, "{track} under {lead}");
        assert_eq!(b.speed(1), bpm / track);
    }
}

/// Beats of deck `i` since its grid line.
fn beats(b: &Board, i: usize) -> f64 {
    (b.decks[i].pos - b.decks[i].marks.grid) / step(b, i)
}
/// The same in beats of the faster deck of the two.
fn fast_beats(b: &Board, i: usize) -> f64 {
    let slower = b.decks[i].marks.bpm < b.decks[1 - i].marks.bpm;
    beats(b, i) * if slower { 2. } else { 1. }
}
fn whole(x: f64) -> bool {
    (x - x.round()).abs() < 1e-6
}

#[test]
fn a_half_time_deck_lands_on_every_second_beat_and_stays() {
    for (lead, track) in [(174., 87.), (87., 174.), (170., 88.)] {
        for wait in [0, 4_000, 9_000, 14_000, 20_000, 31_000] {
            let mut b = pair(lead, track);
            act(&mut b, 0, Op::Play, 1.);
            b.advance(100_000 + wait);
            act(&mut b, 1, Op::Play, 1.);
            // In beats of the slower deck.
            let on = |b: &Board| {
                let (a, d) = (beats(b, 0), beats(b, 1));
                whole(if lead > track { a / 2. - d } else { a - d / 2. })
            };
            assert!(on(&b), "{track} under {lead}, {wait}");
            b.advance(5_000_000);
            assert!(on(&b));
            // One beat of the faster deck is a jump the DJ meant.
            let fast = usize::from(lead < track);
            let before = [b.decks[0].pos, b.decks[1].pos];
            act(&mut b, fast, Op::BeatJump, 1.);
            assert!((b.decks[fast].pos - before[fast] - step(&b, fast)).abs() < 1e-3);
            assert!((b.decks[1 - fast].pos - before[1 - fast]).abs() < 1e-3);
            assert!(b.decks[1].sync && !on(&b));
            // Play lands on the second beat again.
            act(&mut b, 1, Op::Pause, 0.);
            b.advance(1_234);
            act(&mut b, 1, Op::Play, 1.);
            assert!(on(&b));
            // A loop of one beat on either deck, and out of it, never slips.
            for looper in [0, 1] {
                for beats in [0.25, 0.] {
                    act(&mut b, looper, Op::Loop, beats);
                    b.advance(123_456);
                    let apart = fast_beats(&b, 0) - fast_beats(&b, 1);
                    assert!(whole(apart), "loop {beats} on {looper}");
                    assert!(b.decks[1].sync);
                }
            }
        }
    }
}

#[test]
fn nudging_and_rejoining_a_half_time_pair_leaves_the_other_deck_alone() {
    for (lead, track) in [(174., 87.), (87., 174.)] {
        for side in [0, 1] {
            for wait in (100_000..140_000).step_by(500) {
                let mut b = pair(lead, track);
                for i in 0..2 {
                    act(&mut b, i, Op::Fader, 1.);
                    act(&mut b, i, Op::Play, 1.);
                }
                b.advance(wait);
                let pos = b.decks.map(|d| d.pos);
                act(&mut b, side, Op::Nudge, 0.04);
                assert!(b.decks[side].loose);
                assert_eq!(b.decks[1 - side].pos, pos[1 - side]);
                act(&mut b, side, Op::Sync, 1.);
                assert!(!b.decks[side].loose);
                assert!((b.decks[side].pos - pos[side]).abs() < 1e-3);
                assert_eq!(b.decks[1 - side].pos, pos[1 - side]);
                assert_eq!([b.speed(0), b.speed(1)], [1., 1.]);

                // Rejoining from an independent tempo must use the new count
                // for the first correction, or it can land a whole beat away.
                act(&mut b, 1, Op::Sync, 0.);
                act(&mut b, 1, Op::Nudge, 0.04);
                act(&mut b, 1, Op::Sync, 1.);
                assert!((b.decks[1].pos - pos[1]).abs() < 1e-3, "{lead} {wait}");
                assert_eq!([b.speed(0), b.speed(1)], [1., 1.]);
            }
        }
    }
}

#[test]
fn a_master_change_between_half_and_double_changes_nothing_you_hear() {
    for (first, second) in [(174., 87.), (87., 174.)] {
        let mut b = pair(first, second);
        act(&mut b, 0, Op::Sync, 1.);
        // Pulled up to 174 beside them.
        checked_load(&mut b, 2, 105., true, true, false);
        for i in 0..3 {
            act(&mut b, i, Op::Fader, 1.);
            act(&mut b, i, Op::Play, 1.);
        }
        b.advance(777_777);
        // Also far from both tempos, and there and back.
        act(&mut b, 0, Op::Range, 100.);
        for percent in [0., -20., 30.] {
            act(&mut b, 0, Op::Pitch, percent);
            let speeds = [0, 1, 2].map(|i| b.speed(i));
            assert!((speeds[0] - speeds[1]).abs() < 1e-9);
            for next in [1, 2, 0] {
                let pos = b.decks.map(|d| d.pos);
                act(&mut b, next, Op::TempoMaster, 1.);
                assert_eq!(b.tempo_master, Some(next));
                for i in 0..3 {
                    assert!((b.speed(i) - speeds[i]).abs() < 1e-9, "{i} under {next}");
                    assert!((b.decks[i].pos - pos[i]).abs() < 1e-3, "{i} moved");
                }
            }
            act(&mut b, 0, Op::ResetPitch, 0.);
        }
        // Sync off keeps the speed, and on again too.
        let speed = b.speed(1);
        for on in [0., 1.] {
            act(&mut b, 1, Op::Sync, on);
            assert_eq!((b.bpm(1), b.speed(1)), (second, speed));
        }
        // So does unloading the master.
        act(&mut b, 1, Op::Sync, 2.);
        act(&mut b, 0, Op::Pause, 0.);
        act(&mut b, 0, Op::Unload, 0.);
        assert!((b.speed(1) - speed).abs() < 1e-9);
    }
}

#[test]
fn two_drops_meet_on_any_beat_of_the_faster_deck() {
    for (lead, track) in [(174., 87.), (87., 174.)] {
        for odd in [0., 1.] {
            let mut b = pair(lead, track);
            act(&mut b, 0, Op::Play, 1.);
            b.advance(100_000);
            // The drops, in beats from each grid line. `odd` is one at 174.
            let drop = |b: &Board, i: usize| {
                let d = b.decks[i].marks;
                let beats = if d.bpm == 87. { 64. } else { 128. + odd };
                d.grid + beats * beat(d.bpm)
            };
            let mut m = Change::new(1, Op::AlignPoint, drop(&b, 1)).on(&b.decks[1]);
            m.align = Some(Alignment {
                leader: 0,
                id: b.decks[0].id,
                rev: b.decks[0].rev,
                at: drop(&b, 0),
            });
            b.apply(Actor::Solo, m).unwrap();
            assert!(b.decks[1].playing && b.decks[1].sync);
            b.advance((drop(&b, 0) - b.decks[0].pos).round() as u64);
            for i in [0, 1] {
                assert!((b.decks[i].pos - drop(&b, i)).abs() < 1.);
            }
        }
    }
}

#[test]
fn pressing_sync_brings_a_deck_left_at_double_speed_back() {
    let mut b = pair(105., 174.);
    act(&mut b, 0, Op::Fader, 1.);
    act(&mut b, 1, Op::Fader, 1.);
    act(&mut b, 0, Op::Play, 1.);
    act(&mut b, 1, Op::Play, 1.);
    // 174 BPM pulled down to 94 leads the next track of 174 BPM.
    act(&mut b, 1, Op::TempoMaster, 1.);
    act(&mut b, 1, Op::Range, 100.);
    act(&mut b, 1, Op::Pitch, -46.);
    checked_load(&mut b, 2, 174., true, true, false);
    act(&mut b, 2, Op::Play, 1.);
    assert!((b.speed(2) - 2. * b.speed(1)).abs() < 1e-9);
    // Back at its own tempo, the next one is far too fast until Sync.
    act(&mut b, 1, Op::ResetPitch, 0.);
    assert_eq!(b.bpm(2), 348.);
    act(&mut b, 2, Op::Sync, 1.);
    assert_eq!((b.bpm(2), b.speed(2)), (174., 1.));
}

#[test]
fn halving_or_doubling_the_grid_of_a_synced_deck_keeps_the_speed() {
    for changed in [0, 1] {
        for master in [0., -20.] {
            let mut b = pair(174., 87.);
            act(&mut b, 0, Op::Range, 100.);
            act(&mut b, 0, Op::Pitch, master);
            for factor in [2., 0.5, 0.5, 2.] {
                let speeds = [b.speed(0), b.speed(1)];
                let mut c = Change::new(changed, Op::Grid, 0.).on(&b.decks[changed]);
                let marks = b.decks[changed].marks;
                c.marks = Some(Marks {
                    bpm: marks.bpm * factor,
                    ..marks
                });
                b.apply(Actor::Solo, c).unwrap();
                assert!(b.decks[1].sync);
                assert!((b.speed(0) - speeds[0]).abs() < 1e-9);
                assert!((b.speed(1) - speeds[1]).abs() < 1e-9);
            }
        }
    }
}

#[test]
fn an_older_recording_keeps_the_literal_tempo() {
    let mut b = Board {
        range_ends_sync: true,
        ..Default::default()
    };
    checked_load(&mut b, 0, 174., true, false, false);
    checked_load(&mut b, 1, 87., true, false, false);
    act(&mut b, 1, Op::Range, 100.);
    act(&mut b, 1, Op::Sync, 1.);
    act(&mut b, 0, Op::Sync, 1.);
    act(&mut b, 1, Op::TempoMaster, 1.);
    assert_eq!((b.bpm(0), b.bpm(1)), (174., 174.));
}

#[test]
fn an_unknown_tempo_is_never_shown_followed_or_given_away() {
    let mut b = Board::default();
    let mut c = Change::select(0, Id([1; 32]), Marks::default(), 1);
    (c.has_grid, c.no_tempo, c.load.sync) = (Some(false), true, true);
    b.apply(Actor::Solo, c).unwrap();
    let measured = Marks {
        bpm: 172.,
        grid: 960.,
        ..Default::default()
    };
    // Measured while it loaded: the deck is ready with its grid.
    let mut quick = b;
    let mut ready = Change::new(0, Op::Ready, 8_000_000.).on(&b.decks[0]);
    ready.marks = b.decks[0].first_grid(Some(measured));
    quick.apply(Actor::System, ready).unwrap();
    assert_eq!(quick.tempo(0), Some(172.));
    assert!(quick.decks[0].sync && quick.tempo_master == Some(0));

    ready.marks = None;
    b.apply(Actor::System, ready).unwrap();
    act(&mut b, 0, Op::Play, 1.);
    assert_eq!(
        (b.tempo(0), b.clock_deck(), b.tempo_master),
        (None, None, None)
    );
    assert!(selecta_engine::take::excerpt::recording_grid(&b, 4800).is_none());
    for op in [Op::Sync, Op::TempoMaster] {
        assert!(
            b.apply(Actor::Solo, Change::new(0, op, 1.).on(&b.decks[0]))
                .is_err()
        );
    }
    checked_load(&mut b, 1, 174., true, true, false);
    assert_eq!((b.tempo_master, b.tempo(1)), (Some(1), Some(174.)));

    // Known at last: nothing that plays moves.
    b.advance(48_000);
    let (pos, speed) = (b.decks[0].pos, b.speed(0));
    let mut grid = Change::new(0, Op::Grid, 0.).on(&b.decks[0]);
    grid.marks = Some(measured);
    b.apply(Actor::Solo, grid).unwrap();
    assert_eq!((b.decks[0].pos, b.speed(0)), (pos, speed));
    assert_eq!((b.tempo(0), b.tempo(1)), (Some(172.), Some(174.)));
}
