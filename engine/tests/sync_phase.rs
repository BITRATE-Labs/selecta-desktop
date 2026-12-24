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
fn hand_offsets_hold_while_touched_and_the_release_rule_is_explicit() {
    // Nudge has no release. Keep the deliberate offset and matched tempo.
    let mut b = running();
    let tempo = b.bpm(1);
    act(&mut b, 1, Op::Nudge, 0.04);
    assert!(!b.decks[1].sync);
    assert_eq!(b.bpm(1), tempo);
    b.advance(48_000);
    assert!((offset(&b) - offset(&b).round() - 0.04).abs() < 1e-6);

    // Touch and scratch: phase is the DJ's while held, realigned on release.
    let mut b = running();
    act(&mut b, 1, Op::Touch, 1.);
    act(&mut b, 1, Op::Wheel, 3000.);
    b.advance(200);
    assert!(!in_phase(&b, 1.));
    act(&mut b, 1, Op::Wheel, -900.);
    b.advance(5000);
    assert!(!in_phase(&b, 1.), "a held platter keeps its offset");
    act(&mut b, 1, Op::Touch, 0.);
    assert!(in_phase(&b, 1.), "touch release realigns");

    // Rim bend: offset during the bend, realigned when its lease ends.
    let mut b = running();
    act(&mut b, 1, Op::Wheel, 2000.);
    b.advance(1000);
    assert!(!in_phase(&b, 1.));
    b.advance(2000);
    assert!(in_phase(&b, 1.), "bend release realigns");

    // Waveform drag: offset while dragged, realigned on release.
    let mut b = running();
    act(&mut b, 1, Op::Scrub, 1.5);
    b.advance(700);
    assert!(!in_phase(&b, 1.));
    act(&mut b, 1, Op::EndScrub, 0.);
    assert!(in_phase(&b, 1.));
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
fn range_checks_joins_and_accepts_an_analyzed_grid_at_zero() {
    let mut b = Board::default();
    checked_load(&mut b, 0, 174., true, false, false);
    checked_load(&mut b, 1, 160., true, true, false);
    assert!(!b.decks[1].sync);
    let err = b
        .apply(Actor::Solo, Change::new(1, Op::Sync, 1.).on(&b.decks[1]))
        .unwrap_err()
        .to_string();
    assert!(err.contains("160") && err.contains("174") && err.contains("6%"));
    act(&mut b, 1, Op::Range, 12.);
    act(&mut b, 1, Op::Sync, 1.);
    assert_eq!(b.bpm(1), 174.);
    checked_load(&mut b, 2, 170., false, true, true);
    assert_eq!(b.bpm(2), 174.);
    checked_load(&mut b, 3, 174., false, false, false);
    let before = b;
    act(&mut b, 3, Op::TempoMaster, 1.);
    assert!(b.sync_notice(&before, 2).unwrap().contains("no beat grid"));
    assert!(!b.decks[1].sync && !b.decks[2].sync);
}

#[test]
fn crossing_the_range_releases_at_the_last_matched_tempo() {
    let mut b = Board::default();
    checked_load(&mut b, 0, 174., true, false, false);
    checked_load(&mut b, 1, 174., true, true, false);
    act(&mut b, 0, Op::Range, 16.);
    act(&mut b, 0, Op::Pitch, 6.);
    assert!(b.decks[1].sync);
    let before = b;
    act(&mut b, 0, Op::Pitch, 7.);
    assert!(!b.decks[1].sync);
    assert_eq!(b.bpm(1), before.bpm(1));
    assert!(b.sync_notice(&before, 1).unwrap().contains("186.18"));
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
