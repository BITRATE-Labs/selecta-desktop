use selecta_engine::*;
use std::sync::Arc;

#[path = "tempo/gestures.rs"]
mod gestures;
#[path = "tempo/reset.rs"]
mod reset;

#[test]
fn live_load_opener_is_ready_at_zero_without_moving_the_saved_cue() {
    let mut b = Board::default();
    let mut select = Change::select(
        0,
        Id([7; 32]),
        Marks {
            bpm: 174.,
            cue: 1_064_208.,
            ..Default::default()
        },
        1,
    );
    select.start_at_zero = true;
    b.apply(Actor::Solo, select).unwrap();
    let ready = Change::new(0, Op::Ready, 5_000_000.).on(&b.decks[0]);
    b.apply(Actor::System, ready).unwrap();
    assert_eq!(b.decks[0].pos, 0.);
    assert_eq!(b.decks[0].marks.cue, 1_064_208.);
    act(&mut b, 0, Op::Play, 1.);
    assert_eq!(b.decks[0].pos, 0.);
    load(&mut b, 1, 174., false);
    assert_eq!(b.decks[1].pos, 50521.);
}

fn load(b: &mut Board, i: usize, bpm: f64, sync: bool) {
    let seq = b.decks[i].rev + 1;
    let mut c = Change::select(
        i,
        Id([(10 * i + seq as usize) as u8; 32]),
        Marks {
            bpm,
            grid: 153. + (i * 27) as f64,
            cue: 50521.,
            ..Default::default()
        },
        seq,
    );
    c.load = LoadOptions {
        sync,
        lock: true,
        ..Default::default()
    };
    b.apply(Actor::Solo, c).unwrap();
    b.apply(
        Actor::System,
        Change::new(i, Op::Ready, 250_000.).on(&b.decks[i]),
    )
    .unwrap();
}
fn act(b: &mut Board, i: usize, op: Op, x: f64) {
    b.apply(Actor::Solo, Change::new(i, op, x).on(&b.decks[i]))
        .unwrap();
}
fn pair() -> Board {
    let mut b = Board::default();
    assert!(b.tempo_master.is_none());
    load(&mut b, 2, 174., true);
    assert_eq!(b.tempo_master, Some(2));
    assert!(b.decks[2].sync && b.decks[2].lock);
    load(&mut b, 1, 160., true);
    assert!(b.decks[1].follows(1) && b.decks[1].lock);
    for i in [2, 1] {
        act(&mut b, i, Op::Fader, 1.);
        act(&mut b, i, Op::Play, 1.);
    }
    b.advance(4711);
    b
}
fn phase(b: &Board, i: usize) -> f64 {
    let d = b.decks[i];
    (d.pos - d.marks.grid) / beat(d.marks.bpm)
}
fn aligned(b: &Board) {
    let diff = phase(b, 1) - phase(b, 2);
    assert!((diff - diff.round()).abs() < 1e-7, "{diff} beats");
    assert_eq!(b.decks[1].starts, 1);
    assert_eq!(b.decks[2].starts, 1);
}
#[test]
fn wide_holds_silently_and_resumes_both_decks_without_a_second_start() {
    for lock in [false, true] {
        let mut m = Mixer::default();
        m.board = pair();
        // The two starting cues are at different phases. Release the
        // follower on the grid before testing the fader alone.
        act(&mut m.board, 1, Op::Seek, 50521.);
        aligned(&m.board);
        for i in [1, 2] {
            let d = &mut m.board.decks[i];
            assert_eq!(d.range, 6.);
            d.lock = lock;
            m.phones.cue[i] = true;
            m.clips[i] = Some(Arc::new(Clip::new(
                d.id,
                (0..d.length)
                    .map(|n| [(n as f32 * 0.042).sin() * 0.2; 2])
                    .collect(),
            )));
            act(&mut m.board, i, Op::Range, 100.);
        }
        act(&mut m.board, 1, Op::Pitch, -100.);
        assert_eq!(m.board.bpm(1), 174.);
        act(&mut m.board, 1, Op::Range, 12.);
        assert_eq!(m.board.decks[1].pitch, -12.);
        assert_eq!(m.board.bpm(1), 174.);
        let mut frames = [Output::default(); BLOCK];
        assert!(m.render(&mut frames).master > 0.);
        act(&mut m.board, 2, Op::Pitch, -100.);
        let held = m.board;
        assert_eq!(held.clock_deck(), None);
        assert_eq!(held.next_beat_delay(), 0);
        assert_eq!(held.until_drop(2), None);
        assert_eq!(held.bpm(1), 0.);
        m.board.advance(48000);
        for _ in 0..12 {
            m.render(&mut frames);
            assert!(frames.iter().all(|s| s.b == [0.; 2] && s.c == [0.; 2]));
        }
        assert!(
            frames
                .iter()
                .all(|s| s.master == [0.; 2] && s.phones == [0.; 2])
        );
        for i in [1, 2] {
            assert_eq!(m.board.decks[i].pos, held.decks[i].pos);
            assert!(m.board.decks[i].playing);
        }
        assert_eq!(m.board.tempo_master, Some(2));
        act(&mut m.board, 2, Op::Pitch, 100.);
        assert_eq!(m.board.bpm(1), 348.);
        let levels = m.render(&mut frames);
        assert!(levels.master > 0. && levels.phones > 0.);
        assert_eq!(m.board.decks[2].pos, held.decks[2].pos + (2 * BLOCK) as f64);
        aligned(&m.board);
    }
}

#[test]
fn near_stop_cannot_queue_a_quantized_play_minutes_into_the_future() {
    let mut b = pair();
    act(&mut b, 2, Op::Range, 100.);
    act(&mut b, 2, Op::Pitch, -99.99);
    assert!(b.next_beat_delay() > 60 * u64::from(RATE));
    assert!(b.button_delay().is_err());
    act(&mut b, 2, Op::Pitch, 0.);
    assert!(b.button_delay().is_ok());
}

#[test]
fn queued_master_handoff_preserves_both_wide_endpoints() {
    for percent in [-100., 100.] {
        let mut board = Board::default();
        load(&mut board, 2, 360., true);
        load(&mut board, 0, 240., true);
        act(&mut board, 2, Op::Range, 100.);
        act(&mut board, 2, Op::Pitch, percent);
        act(&mut board, 2, Op::Play, 1.);
        act(&mut board, 0, Op::Play, 1.);
        let expected = if percent < 0. { 0. } else { 720. };
        assert_eq!(board.tempo_master, Some(0));
        assert_eq!(board.decks[0].held_bpm, Some(expected));
        assert_eq!(board.bpm(2), expected);
        let clips = board.decks.map(|d| {
            d.ready()
                .then(|| Arc::new(Clip::new(d.id, vec![[0.; 2]; d.length])))
        });
        let mut queued = Prepared {
            event: Event {
                at: 0,
                seq: 1,
                who: Actor::Solo,
                change: Change::new(0, Op::Play, 1.).on(&board.decks[0]),
                board,
            },
            clips,
        };
        queued.validate().unwrap();
        for invalid in [-0.1, 720.1, f64::NAN] {
            queued.event.board.decks[0].held_bpm = Some(invalid);
            assert!(queued.validate().is_err());
        }
    }
}

#[test]
fn adopting_an_imported_grid_keeps_an_unstarted_deck_at_its_corrected_cue() {
    let mut b = Board::default();
    load(&mut b, 0, 174., false);
    let mut grid = Change::new(0, Op::Grid, 0.).on(&b.decks[0]);
    grid.automatic_grid = true;
    grid.marks = Some(Marks {
        cue: 50000.,
        grid: 80.,
        ..b.decks[0].marks
    });
    let mut parked = b;
    act(&mut parked, 0, Op::Seek, 0.);
    let mut opener = grid;
    opener.start_at_zero = true;
    parked.apply(Actor::Solo, opener).unwrap();
    assert_eq!(parked.decks[0].pos, 0.);
    b.apply(Actor::Solo, grid).unwrap();
    assert_eq!(b.decks[0].pos, 50000.);
    assert!(!b.decks[0].playing);
    act(&mut b, 0, Op::Play, 1.);
    assert!(b.apply(Actor::Solo, grid).is_err());
    act(&mut b, 0, Op::Pause, 0.);
    assert!(b.apply(Actor::Solo, grid).is_err());
}

#[test]
fn master_handoff_never_adopts_the_followers_parked_fader() {
    for op in [Op::Pause, Op::Fader, Op::Cross, Op::Trim, Op::TempoMaster] {
        let mut b = pair();
        act(&mut b, 2, Op::Pitch, 5.);
        act(&mut b, 1, Op::Pitch, -5.);
        act(&mut b, 1, Op::Range, 4.);
        let bpm = b.bpm(2);
        if op == Op::TempoMaster {
            act(&mut b, 1, op, 1.);
        } else {
            act(&mut b, 2, op, if op == Op::Cross { 1. } else { 0. });
        }
        assert_eq!(b.tempo_master, Some(1), "{op:?}");
        assert_eq!(b.bpm(1), bpm);
        assert_eq!(b.bpm(2), bpm);
        assert_eq!(b.decks[2].leader, 1);
        act(&mut b, 1, Op::Sync, 0.);
        assert_eq!(b.bpm(2), bpm);
        // Beyond this fader's range. It starts from the playing tempo.
        act(&mut b, 1, Op::Pitch, -4.);
        assert!((b.bpm(2) - bpm).abs() < 1e-9);
        act(&mut b, 1, Op::Range, 16.);
        act(&mut b, 1, Op::Pitch, 15.);
        assert_eq!(b.bpm(2), 160. * 1.15);
    }
}
#[test]
fn end_and_replacement_keep_audible_sources_and_reject_stale_actions() {
    let mut b = pair();
    act(&mut b, 2, Op::Seek, 249900.);
    b.advance(110);
    assert_eq!(b.tempo_master, Some(1));
    assert_eq!(b.bpm(1), 174.);
    let stale = Change::new(2, Op::Scrub, 1.).on(&b.decks[2]);
    load(&mut b, 2, 140., false);
    assert!(!b.decks[2].sync && b.decks[2].lock);
    assert!(b.apply(Actor::Solo, stale).is_err());
    act(&mut b, 1, Op::Sync, 0.);
    let mut join = Change::new(2, Op::Sync, 3.).on(&b.decks[2]);
    join.source_rev = Some(0);
    assert!(b.apply(Actor::Solo, join).is_err());
    act(&mut b, 2, Op::Sync, 1.);
    assert_eq!(b.bpm(2), 174.);
}
#[test]
fn master_will_not_pass_to_a_headphone_preview_or_closed_channel() {
    let mut b = pair();
    load(&mut b, 0, 152., false);
    act(&mut b, 0, Op::CueOn, 1.);
    act(&mut b, 1, Op::Fader, 0.);
    act(&mut b, 2, Op::Pause, 0.);
    assert_eq!(b.tempo_master, Some(2));
    act(&mut b, 0, Op::Play, 1.);
    assert_eq!(b.tempo_master, Some(0));
    assert_eq!(b.bpm(0), 152.);
    assert_eq!(b.bpm(1), 152.);
    assert_eq!(b.bpm(2), 152.);
    act(&mut b, 0, Op::Sync, 1.);
    assert!(b.decks[0].sync && !b.decks[0].follows(0));
}
#[test]
fn no_accidental_replacement_even_between_load_and_ready() {
    let mut b = Board::default();
    let mut c = Change::select(0, Id([21; 32]), Marks::default(), 1);
    c.empty_only = true;
    b.apply(Actor::Solo, c).unwrap();
    c.rev += 1;
    c.id = Id([22; 32]);
    assert!(b.apply(Actor::Solo, c).is_err());
    assert_eq!(b.decks[0].id, Id([21; 32]));
}

#[test]
fn synced_marker_jump_never_lands_after_the_attack() {
    for tick in 0..128 {
        for target in [0.0_f64, 50521., 102300.] {
            let mut b = pair();
            b.decks[1].marks.cue = target.min(50521.);
            b.decks[1].marks.drop = 102300.;
            b.decks[2].pos =
                b.decks[2].marks.grid + beat(b.decks[2].marks.bpm) * (5. + f64::from(tick) / 128.);
            let original = b.decks[2].pos;
            let step = beat(b.decks[1].marks.bpm);
            act(&mut b, 1, Op::Seek, target);
            let landed = b.decks[1].pos;
            assert!(
                landed <= target && target - landed < step,
                "tick {tick} at {landed}, expected attack at {target}"
            );
            assert_eq!(b.decks[2].pos, original);
            if target == 0. {
                assert_eq!(landed, 0.);
                assert!(!b.decks[1].sync);
                assert_eq!(b.bpm(1), 174.);
            } else {
                aligned(&b);
            }
            b.advance(beat(b.decks[2].marks.bpm).ceil() as u64);
            assert!(b.decks[1].pos >= target && b.decks[1].playing);
            assert_eq!(b.decks[1].starts, 1);
        }
    }
}

#[test]
fn zero_lock_is_a_latch_not_an_override_of_the_shared_clock() {
    let mut b = pair();
    act(&mut b, 2, Op::Pitch, 3.);
    let shared = b.bpm(2);
    act(&mut b, 1, Op::TempoLock, 1.);
    act(&mut b, 1, Op::Pitch, -6.);
    act(&mut b, 1, Op::Range, 4.);
    assert!(b.decks[1].tempo_lock);
    assert_eq!(b.decks[1].pitch, 0.);
    assert_eq!(b.bpm(1), shared);
    act(&mut b, 1, Op::Sync, 0.);
    assert!(!b.decks[1].tempo_lock);
    assert_eq!(b.bpm(1), shared);
    act(&mut b, 1, Op::TempoLock, 1.);
    assert_eq!(b.bpm(1), 160.);
    assert_eq!(b.bpm(2), shared);
    act(&mut b, 2, Op::TempoLock, 1.);
    act(&mut b, 2, Op::Pitch, 4.);
    assert_eq!(b.bpm(2), 174.);
    act(&mut b, 2, Op::TempoLock, 0.);
    act(&mut b, 2, Op::Pitch, 4.);
    assert!(b.bpm(2) > 174.);
}

#[test]
fn align_moves_the_second_deck_even_when_it_is_the_tempo_master() {
    let mut b = pair();
    let anchor = b.decks[1];
    let old = b.decks[2];
    let mut m = Change::new(2, Op::AlignPoint, 170_000.).on(&old);
    m.align = Some(Alignment {
        leader: 1,
        id: anchor.id,
        rev: anchor.rev,
        at: 110_000.,
    });
    b.apply(Actor::Solo, m).unwrap();
    assert_eq!(b.tempo_master, Some(2));
    assert_eq!(b.decks[1], anchor);
    assert_ne!(old.pos, b.decks[2].pos);
    assert_eq!(old.starts, b.decks[2].starts);
    aligned(&b);
    let raw = 170_000. - (110_000. - anchor.pos) * b.speed(2) / b.speed(1);
    assert!((b.decks[2].pos - raw).abs() <= beat(old.marks.bpm) / 2.);
    let aligned = b.decks;
    for invalid in [2, DECKS, usize::MAX] {
        m.align.as_mut().unwrap().leader = invalid;
        assert!(b.apply(Actor::Solo, m).is_err());
        assert_eq!(b.decks, aligned);
    }
}

#[test]
fn smart_load_closes_the_fader_only_when_alignment_starts_the_new_track() {
    let mut b = pair();
    act(&mut b, 1, Op::Pause, 0.);
    act(&mut b, 1, Op::Fader, 0.75);
    load(&mut b, 1, 160., true);
    let anchor = b.decks[2];
    let mut align = Change::new(1, Op::AlignPoint, 170_000.).on(&b.decks[1]);
    align.mute_on_load = true;
    align.align = Some(Alignment {
        leader: 2,
        id: anchor.id,
        rev: anchor.rev,
        at: 110_000.,
    });
    assert!(!b.decks[1].playing);
    assert_eq!(b.decks[1].fader, 0.75);
    let mut stale = b;
    act(&mut stale, 2, Op::Pause, 0.);
    assert!(stale.apply(Actor::Solo, align).is_err());
    assert!(!stale.decks[1].playing);
    assert_eq!(stale.decks[1].fader, 0.75);
    let mut changed = b;
    act(&mut changed, 1, Op::Play, 1.);
    assert!(changed.apply(Actor::Solo, align).is_err());
    assert_eq!(changed.decks[1].fader, 0.75);
    b.apply(Actor::Solo, align).unwrap();
    assert!(b.decks[1].playing);
    assert_eq!(b.decks[1].fader, 0.);
    assert_eq!(b.decks[2], anchor);
    aligned(&b);
}

#[test]
fn overview_snap_can_return_to_an_earlier_phrase_without_relaxing_auto_load() {
    for playing in [false, true] {
        let mut b = pair();
        if !playing {
            act(&mut b, 1, Op::Pause, 0.);
        }
        act(&mut b, 1, Op::Seek, 190_000.);
        act(&mut b, 1, Op::Fader, 0.75);
        let anchor = b.decks[2];
        let mut snap = Change::new(1, Op::AlignPoint, 40_000.).on(&b.decks[1]);
        snap.align = Some(Alignment {
            leader: 2,
            id: anchor.id,
            rev: anchor.rev,
            at: anchor.pos - 8000.,
        });
        snap.mute_on_load = !playing;
        assert!(b.apply(Actor::Solo, snap).is_err());
        snap.overview_snap = Some(if playing {
            OverviewSnap::Playing
        } else {
            OverviewSnap::Paused
        });
        let mut stale = b;
        act(&mut stale, 2, Op::Pause, 0.);
        assert!(stale.apply(Actor::Solo, snap).is_err());
        let mut stale = b;
        act(
            &mut stale,
            1,
            if playing { Op::Pause } else { Op::Play },
            1.,
        );
        assert!(stale.apply(Actor::Solo, snap).is_err());
        assert_eq!(stale.decks[1].fader, 0.75);
        let event = serde_json::from_value(serde_json::to_value(snap).unwrap()).unwrap();
        b.apply(Actor::Solo, event).unwrap();
        assert_eq!(b.decks[2], anchor);
        assert!((30_000.0..65_000.0).contains(&b.decks[1].pos));
        assert!(b.decks[1].playing);
        assert_eq!(b.decks[1].fader, if playing { 0.75 } else { 0. });
        let diff = phase(&b, 1) - phase(&b, 2);
        assert!((diff - diff.round()).abs() < 1e-7, "{diff} beats");
        assert_eq!(b.decks[1].starts, if playing { 1 } else { 2 });
    }
}

#[test]
fn align_matches_reference_transport_and_preserves_the_chosen_markers() {
    let mut b = pair();
    act(&mut b, 1, Op::Sync, 0.);
    let source = b.decks[2];
    let starts = b.decks[1].starts;
    let mut m = Change::new(1, Op::AlignPoint, 170000.).on(&b.decks[1]);
    m.align = Some(Alignment {
        leader: 2,
        id: source.id,
        rev: source.rev,
        at: 110000.,
    });
    b.apply(Actor::Solo, m).unwrap();
    assert_eq!(b.decks[1].starts, starts);
    assert!(
        ((170000. - b.decks[1].pos) / b.speed(1) - (110000. - b.decks[2].pos) / b.speed(2)).abs()
            < 1e-6
    );
    assert_eq!(b.decks[2].pos, source.pos);
    act(&mut b, 1, Op::Pause, 0.);
    b.apply(Actor::Solo, m).unwrap();
    assert!(b.decks[1].playing);
    assert_eq!(b.decks[1].starts, starts + 1);
    assert!(
        ((170000. - b.decks[1].pos) / b.speed(1) - (110000. - source.pos) / b.speed(2)).abs()
            < 1e-6
    );
    act(&mut b, 2, Op::Pause, 0.);
    let reference = b.decks[2];
    b.apply(Actor::Solo, m).unwrap();
    assert!(!b.decks[1].playing);
    assert_eq!(b.decks[2], reference);
    assert_eq!(b.decks[1].starts, starts + 1);
    m.align.as_mut().unwrap().rev += 1;
    assert!(b.apply(Actor::Solo, m).is_err());
}

#[test]
fn loop_start_survives_a_beat_jump_until_the_end_is_set() {
    let mut b = Board::default();
    load(&mut b, 0, 174., false);
    let at = b.decks[0].pos;
    act(&mut b, 0, Op::LoopIn, 0.);
    act(&mut b, 0, Op::BeatJump, 4.);
    act(&mut b, 0, Op::LoopOut, 0.);
    let full = beat(174.) * 4.;
    assert_eq!(b.decks[0].loop_in, at);
    assert!((b.decks[0].loop_out - at - full).abs() < 1e-6);
    act(&mut b, 0, Op::LoopIn, 0.);
    assert!((b.decks[0].loop_out - at - full * 0.5).abs() < 1e-6);
    act(&mut b, 0, Op::LoopOut, 0.);
    assert!((b.decks[0].loop_out - at - full).abs() < 1e-6);
    act(&mut b, 0, Op::Loop, 0.);
    assert!(b.decks[0].jog.pin.is_none());
}

#[test]
fn eject_is_explicit_owner_only_preserves_levels_and_cannot_target_a_newer_edit() {
    let mut b = pair();
    act(&mut b, 2, Op::Low, 0.45);
    let old = b.decks[2];
    let tempo = b.bpm(1);
    let remove = Change::new(2, Op::Unload, 0.).on(&old);
    assert!(b.apply(Actor::Solo, remove).is_err());
    assert_eq!(b.decks[2], old);
    let explicit = Change::new(2, Op::Unload, 1.).on(&old);
    assert!(b.apply(Actor::Friend, explicit).is_err());
    assert!(
        b.apply(
            Actor::Solo,
            Change::select(2, Id([71; 32]), Marks::default(), old.rev + 1)
        )
        .is_err()
    );
    b.apply(Actor::Solo, explicit).unwrap();
    let empty = b.decks[2];
    assert_eq!(empty.id, Id::default());
    assert_eq!((empty.low, empty.fader), (old.low, old.fader));
    assert!(empty.rev > old.rev && !empty.ready() && !empty.playing);
    assert_eq!(b.tempo_master, Some(1));
    assert_eq!(b.bpm(1), tempo);
    assert!(b.decks[1].playing);
    load(&mut b, 2, 128., false);
    assert!(b.apply(Actor::Solo, explicit).is_err());
    assert_eq!(b.bpm(1), tempo);
    act(&mut b, 2, Op::Unload, 0.);
    assert!(!b.decks[2].ready());
}

#[test]
fn a_dj_in_a_room_ejects_only_their_own_deck() {
    let mut b = pair();
    b.decks[2].owner = Some(Actor::Dj(1));
    b.decks[2].playing = true;
    let live = Change::new(2, Op::Unload, 1.).on(&b.decks[2]);
    let eject = Change::new(2, Op::Unload, 0.).on(&b.decks[2]);
    assert!(b.apply(Actor::Dj(1), eject).is_err(), "it plays");
    for playing in [true, false] {
        b.decks[2].playing = playing;
        for other in [Actor::Dj(2), Actor::Solo] {
            assert!(b.apply(other, live).is_err());
            assert!(b.apply_shared(other, live).is_err());
        }
        let mut b = b;
        b.apply(Actor::Dj(1), if playing { live } else { eject })
            .unwrap();
        assert_eq!((b.decks[2].id, b.decks[2].owner), (Id::default(), None));
    }
}

#[test]
fn muted_select_is_opt_in_on_empty_and_stopped_decks_and_persists_through_ready() {
    for (empty, smart) in [(true, false), (false, false), (false, true)] {
        for mute in [false, true] {
            let mut b = Board::default();
            if !empty {
                load(&mut b, 0, 174., false);
            }
            act(&mut b, 0, Op::Fader, 0.75);
            act(&mut b, 0, Op::Trim, 1.25);
            act(&mut b, 1, Op::Fader, 0.5);
            let before = b.decks[0].rev;
            let mut c = Change::select(0, Id([42; 32]), Marks::default(), before + 1);
            c.empty_only = empty;
            c.smart_before = smart.then_some(before);
            c.mute_on_load = mute;
            b.apply(Actor::Solo, c).unwrap();
            let expected = if mute { 0. } else { 0.75 };
            assert_eq!(b.decks[0].fader, expected);
            b.apply(
                Actor::System,
                Change::new(0, Op::Ready, 480_000.).on(&b.decks[0]),
            )
            .unwrap();
            assert_eq!(b.decks[0].fader, expected);
            assert_eq!(b.decks[0].trim, 1.25);
            assert_eq!(b.decks[1].fader, 0.5);
            assert!(!b.decks[0].playing);
        }
    }
}

#[test]
fn mute_on_load_never_authorizes_replacing_audible_or_stale_decks() {
    let mut b = Board::default();
    load(&mut b, 0, 174., false);
    act(&mut b, 0, Op::Fader, 0.75);
    let mut c = Change::select(0, Id([42; 32]), Marks::default(), 2);
    c.mute_on_load = true;
    c.smart_before = Some(0);
    assert!(b.apply(Actor::Solo, c).is_err());
    assert_eq!(b.decks[0].fader, 0.75);
    act(&mut b, 0, Op::Play, 1.);
    for smart in [None, Some(1)] {
        c.smart_before = smart;
        assert!(b.apply(Actor::Solo, c).is_err());
        assert!(b.decks[0].playing);
        assert_eq!(b.decks[0].fader, 0.75);
    }
}

#[test]
fn confirmed_live_load_is_bound_to_one_playing_revision_and_preserves_or_mutes_the_fader() {
    for mute in [false, true] {
        let mut b = Board::default();
        load(&mut b, 0, 174., false);
        act(&mut b, 0, Op::Fader, 0.75);
        act(&mut b, 0, Op::Play, 1.);
        let mut c = Change::select(0, Id([42; 32]), Marks::default(), 2);
        c.replace_before = Some(0);
        c.mute_on_load = mute;
        assert!(b.apply(Actor::Solo, c).is_err());
        assert!(b.decks[0].playing);
        assert_eq!(b.decks[0].fader, 0.75);
        c.replace_before = Some(1);
        b.apply(Actor::Solo, c).unwrap();
        assert!(!b.decks[0].playing);
        assert_eq!(b.decks[0].fader, if mute { 0. } else { 0.75 });
        assert_eq!(b.decks[0].id, c.id);
        c.rev = 3;
        assert!(b.apply(Actor::Solo, c).is_err());
    }
}

#[test]
fn a_quiet_track_still_needs_confirmation_if_its_channel_reaches_master() {
    let mut b = Board::default();
    load(&mut b, 0, 174., false);
    act(&mut b, 0, Op::Play, 1.);
    act(&mut b, 0, Op::Fader, 0.001);
    let mut c = Change::select(0, Id([42; 32]), Marks::default(), 2);
    c.replace_before = Some(1);
    c.off_master_only = true;
    let mut pause = Change::new(0, Op::Pause, 0.).on(&b.decks[0]);
    pause.off_master_only = true;
    assert!(b.apply(Actor::Solo, c).is_err());
    assert!(b.apply(Actor::Solo, pause).is_err());
    assert!(b.decks[0].playing);

    for route in 0..5 {
        let mut cut = b;
        match route {
            0 => cut.decks[0].fader = 0.,
            1 => {
                cut.decks[0].assign = -1;
                cut.cross = 1.;
            }
            2 => cut.decks[0].trim = 0.,
            3 => cut.master = 0.,
            _ => cut.decks[0].parts = 0,
        }
        assert!(!cut.on_master(0));
        let mut stale = c;
        stale.replace_before = Some(0);
        assert!(cut.apply(Actor::Solo, stale).is_err());
        let level = cut.decks[0].fader;
        cut.apply(Actor::Solo, c).unwrap();
        assert_eq!(cut.decks[0].id, c.id);
        assert_eq!(cut.decks[0].fader, level);
        assert!(!cut.decks[0].playing);
    }
}

#[test]
fn smart_load_checks_the_actual_fader_and_revision_at_commit() {
    let mut b = Board::default();
    load(&mut b, 0, 174., false);
    act(&mut b, 0, Op::Play, 1.);
    act(&mut b, 0, Op::Fader, 0.);
    let mut c = Change::select(0, Id([42; 32]), Marks::default(), 2);
    assert!(b.apply(Actor::Solo, c).is_err());
    c.smart_before = Some(1);
    act(&mut b, 0, Op::Fader, 0.001);
    assert!(b.apply(Actor::Solo, c).is_err());
    assert!(b.decks[0].playing);
    act(&mut b, 0, Op::Fader, 0.);
    b.apply(Actor::Solo, c).unwrap();
    assert!(!b.decks[0].playing);
    assert_eq!(b.decks[0].fader, 0.);
    c.rev = 3;
    assert!(b.apply(Actor::Solo, c).is_err());
}

#[test]
fn room_snap_moves_only_the_djs_own_target() {
    let mut b = pair();
    b.decks[1].owner = Some(Actor::Dj(1));
    b.decks[2].owner = Some(Actor::Dj(2));
    let source = b.decks[2];
    let mut m = Change::new(1, Op::AlignPoint, 170000.).on(&b.decks[1]);
    m.align = Some(Alignment {
        leader: 2,
        id: source.id,
        rev: source.rev,
        at: 110000.,
    });
    assert!(b.apply(Actor::Dj(2), m).is_err());
    b.apply(Actor::Dj(1), m).unwrap();
    assert_eq!(source, b.decks[2]);
    aligned(&b);
}

#[test]
fn raw_and_precorrected_align_share_the_same_final_beat() {
    for error in [-480., 480.] {
        let mut b = pair();
        let source = b.decks[2];
        let target = b.decks[1];
        let at = source.marks.grid + 6.25 * beat(source.marks.bpm);
        let exact = target.marks.grid + 9.25 * beat(target.marks.bpm);
        act(&mut b, 1, Op::Pause, 0.);
        let mut m = Change::new(1, Op::AlignPoint, exact + error).on(&target);
        m.align = Some(Alignment {
            leader: 2,
            id: source.id,
            rev: source.rev,
            at,
        });
        let mut smart = b;
        b.apply(Actor::Solo, m).unwrap();
        m.value = exact;
        smart.apply(Actor::Solo, m).unwrap();
        assert!((b.decks[1].pos - smart.decks[1].pos).abs() < 1e-6);
        assert_eq!(b.decks[2], source);
        assert_eq!(b.decks[1].marks, target.marks);
        assert!(b.decks[1].playing && b.decks[1].follows(1));
        assert_eq!(b.decks[1].starts, target.starts + 1);
    }
}

#[test]
fn aligning_master_keeps_the_reference_and_other_followers_in_phase() {
    let mut b = pair();
    load(&mut b, 0, 174., true);
    act(&mut b, 0, Op::Play, 1.);
    let source = b.decks[1];
    let step = beat(b.decks[2].marks.bpm);
    let pos = b.decks[2].pos;
    let mut m = Change::new(2, Op::AlignPoint, pos + 2.5 * step).on(&b.decks[2]);
    m.align = Some(Alignment {
        leader: 1,
        id: source.id,
        rev: source.rev,
        at: source.pos,
    });
    b.apply(Actor::Solo, m).unwrap();
    assert_eq!(b.decks[1], source);
    assert!((b.decks[2].pos - pos - 2. * step).abs() < 1e-6);
    let gap = phase(&b, 0) - phase(&b, 2);
    assert!((gap - gap.round()).abs() < 1e-7);
    aligned(&b);
}

#[test]
fn dropped_track_starts_once_in_sync_at_the_existing_fader_even_after_dispatch_delay() {
    for level in [0., 0.43, 1.] {
        let mut b = Board::default();
        load(&mut b, 2, 174., true);
        act(&mut b, 2, Op::Play, 1.);
        load(&mut b, 1, 170., false);
        act(&mut b, 1, Op::Fader, level);
        let mut sync = Change::new(1, Op::Sync, 4.).on(&b.decks[1]);
        sync.source_rev = Some(b.decks[2].rev);
        b.apply(Actor::Solo, sync).unwrap();
        assert!(!b.decks[1].playing);
        let lead = b.decks[2];
        let at = lead.marks.grid + 9. * beat(174.);
        let target = b.decks[1].marks.grid + 11. * beat(170.);
        // The imported cue sits just after the phase-corrected drop.
        let cue = target + 0.1 * beat(170.);
        b.decks[1].marks.cue = cue;
        b.decks[1].pos = cue;
        let mut m = Change::new(1, Op::AlignPoint, target).on(&b.decks[1]);
        m.align = Some(Alignment {
            leader: 2,
            id: lead.id,
            rev: lead.rev,
            at,
        });
        let mut moved = b;
        moved.decks[1].pos += 1.;
        assert!(moved.apply(Actor::Solo, m).is_err());
        b.advance(4173);
        let reference = b.decks[2];
        b.apply(Actor::Solo, m).unwrap();
        assert_eq!(b.decks[2], reference);
        assert!(b.decks[1].playing && b.decks[1].follows(1));
        assert_eq!(b.decks[1].marks.cue, cue);
        assert_eq!(b.decks[1].fader, level as f32);
        aligned(&b);
        b.advance((at - reference.pos).round() as u64);
        assert!((b.decks[1].pos - target).abs() < 1.);
        assert!((b.decks[2].pos - at).abs() < 1.);
    }
}

#[test]
fn play_after_the_end_restarts_at_frame_zero_even_when_synced() {
    for sync in [false, true] {
        let mut b = Board::default();
        load(&mut b, 0, 174., true);
        load(&mut b, 1, 174., sync);
        act(&mut b, 1, Op::Play, 1.);
        b.advance(300_000);
        assert_eq!(b.decks[1].pos, 250_000.);
        act(&mut b, 0, Op::Play, 1.);
        b.advance(3000);
        let other = b.decks[0].pos;
        act(&mut b, 1, Op::Play, 1.);
        assert_eq!(b.decks[1].pos, 0.);
        assert_eq!(b.decks[0].pos, other);
        assert_eq!(b.decks[1].starts, 2);
        assert!(b.decks[1].playing);
        assert_eq!(b.decks[1].marks.cue, 50521.);
        b.advance(300);
        act(&mut b, 1, Op::Pause, 0.);
        let paused = b.decks[1].pos;
        act(&mut b, 1, Op::Play, 1.);
        assert!(b.decks[1].pos >= paused);
    }
}
