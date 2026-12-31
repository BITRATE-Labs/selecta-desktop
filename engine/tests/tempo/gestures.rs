use super::*;

#[test]
fn fine_pointer_turns_bend_the_rim_and_cannot_scratch_a_stopped_or_touched_deck() {
    for direction in [-1., 1.] {
        let mut b = Board::default();
        load(&mut b, 0, 174., false);
        act(&mut b, 0, Op::Play, 1.);
        let mut turn = Change::new(0, Op::Wheel, direction * 240.).on(&b.decks[0]);
        turn.rim_only = true;
        turn.jog_breaks_sync = Some(false);
        let start = b.decks[0];
        for _ in 0..6 {
            b.apply(Actor::Solo, turn).unwrap();
            let speed = b.speed(0);
            assert!((speed - 1.) * direction > 0. && speed >= 0.65);
            assert!(b.decks[0].playing && !b.decks[0].jog.touch && !b.decks[0].jog.scratch);
            b.advance(800);
        }
        b.advance(4800);
        assert_eq!(b.speed(0), 1.);
        assert!((b.decks[0].pos - (start.pos + 9600. + 6. * turn.value * 0.16)).abs() < 0.01);
        assert_eq!(b.decks[0].starts, start.starts);
        assert_eq!(b.decks[0].pitch, start.pitch);
        act(&mut b, 0, Op::Touch, 1.);
        let held = b.decks[0].pos;
        b.apply(Actor::Solo, turn).unwrap();
        b.advance(1200);
        assert_eq!(b.decks[0].pos, held);
        act(&mut b, 0, Op::Touch, 0.);
        act(&mut b, 0, Op::Pause, 0.);
        let paused = b.decks[0].pos;
        b.apply(Actor::Solo, turn).unwrap();
        assert!(!b.decks[0].playing);
        assert_eq!(b.decks[0].velocity(0.), 0.);
        b.advance(4800);
        assert_eq!(b.decks[0].pos, paused);
        assert!(!b.decks[0].jog.moving());
    }
}

#[test]
fn backspin_between_controller_reports_is_continuous_and_preserves_distance() {
    for step in [240, 480, 720, 960] {
        let mut b = Board::default();
        load(&mut b, 0, 174., false);
        act(&mut b, 0, Op::Seek, 200_000.);
        act(&mut b, 0, Op::Touch, 1.);
        for _ in 0..30 {
            let mut wheel = Change::new(0, Op::Wheel, -900.).on(&b.decks[0]);
            wheel.jog_breaks_sync = Some(false);
            b.apply(Actor::Solo, wheel).unwrap();
            b.advance(step - 1);
            assert!(b.decks[0].velocity(0.) < 0., "silent gap at {step} frames");
            b.advance(1);
        }
        b.advance(4800);
        assert!((b.decks[0].pos - (200_000. - 30. * 900.)).abs() < 0.01);
        assert_eq!(b.decks[0].velocity(0.), 0.);
    }
}

#[test]
fn pointer_stops_at_its_target_without_waiting_for_another_ui_frame() {
    for overview in [false, true] {
        let mut b = Board::default();
        load(&mut b, 0, 174., false);
        act(&mut b, 0, Op::Seek, 200_000.);
        if overview {
            act(&mut b, 0, Op::Play, 1.);
        }
        let start = b.decks[0].pos;
        let target = if overview { 12_000. } else { start - 1_200. };
        let mut m = Change::new(0, Op::ScrubTo, target).on(&b.decks[0]);
        m.pointer_move = Some(PointerMove {
            level: 18,
            frames: 960,
            overview,
        });
        b.apply(Actor::Solo, m).unwrap();
        assert!(b.decks[0].jog.velocity < 0.);
        let mut split = b;
        b.advance(960);
        assert_eq!(b.decks[0].pos, target);
        assert!(b.decks[0].jog.pointer);
        assert!(!b.decks[0].sounding());
        b.advance(3359);
        assert_eq!(b.decks[0].pos, target);
        assert!(b.decks[0].jog.pointer);
        b.advance(1);
        assert!(b.decks[0].jog.empty());
        for n in [123, 901, 3296] {
            split.advance(n);
        }
        assert_eq!(b.decks[0], split.decks[0]);
        m.pointer_move.as_mut().unwrap().level = 101;
        assert!(b.apply(Actor::Solo, m).is_err());
        assert_eq!(b.decks[0], split.decks[0]);
    }
}

#[test]
fn a_late_overview_drag_cannot_audition_a_paused_deck() {
    let mut b = Board::default();
    load(&mut b, 0, 174., false);
    act(&mut b, 0, Op::Seek, 200_000.);
    act(&mut b, 0, Op::Play, 1.);
    let mut m = Change::new(0, Op::ScrubTo, 24_000.).on(&b.decks[0]);
    m.pointer_move = Some(PointerMove {
        level: 100,
        frames: 960,
        overview: true,
    });
    act(&mut b, 0, Op::Pause, 0.);
    let paused = b.decks[0];
    b.apply(Actor::Solo, m).unwrap();
    b.advance(480);
    assert!(!b.decks[0].sounding());
    assert_eq!(b.decks[0].pos, paused.pos);
    assert!(b.decks[0].jog.empty());
    let mut end = Change::new(0, Op::EndScrub, 0.).on(&b.decks[0]);
    end.scrub_end = Some(24_001);
    b.apply(Actor::Solo, end).unwrap();
    assert_eq!(b.decks[0].pos, 24_001.);
    assert!(!b.decks[0].sounding());
}

#[test]
fn reverse_flick_slows_on_the_sample_clock_and_slip_keeps_the_song_running() {
    for slip in [true, false] {
        let mut b = Board::default();
        load(&mut b, 0, 174., false);
        act(&mut b, 0, Op::Seek, 200_000.);
        act(&mut b, 0, Op::Play, 1.);
        if slip {
            act(&mut b, 0, Op::Slip, 1.);
        }
        let mut m = Change::new(0, Op::EndScrub, -4.).on(&b.decks[0]);
        m.scrub_end = Some(180_000);
        m.pointer_move = Some(PointerMove {
            level: 18,
            frames: 0,
            overview: false,
        });
        let event = serde_json::from_value(serde_json::to_value(m).unwrap()).unwrap();
        b.apply(Actor::Solo, event).unwrap();
        let mut whole = b;
        whole.advance(19_200);
        let mut last = -5.;
        for _ in 0..80 {
            let rate = b.decks[0].velocity(1.);
            assert!(rate > last && rate < 0.);
            last = rate;
            b.advance(240);
        }
        assert_eq!(whole.decks[0], b.decks[0]);
        let d = &b.decks[0];
        assert!(d.playing && !d.jog.pointer && d.jog.tail.is_none());
        let expected = if slip {
            219_200.
        } else {
            180_000. - 240. * 4. * 40.5
        };
        assert!((d.pos - expected).abs() < 1e-6);
    }
}

#[test]
fn backspin_length_obeys_the_sample_clock_and_rejects_invalid_releases() {
    for frames in [0, 4800, 19200, 36000, 48000, 1, 4700, 48960, 5001] {
        let mut b = Board::default();
        load(&mut b, 0, 174., false);
        act(&mut b, 0, Op::Play, 1.);
        let mut spin = Change::new(0, Op::EndScrub, -3.).on(&b.decks[0]);
        spin.scrub_end = Some(150_000);
        spin.pointer_move = Some(PointerMove {
            level: 18,
            frames,
            overview: false,
        });
        let before = b.decks[0];
        let result = b.apply(Actor::Solo, spin);
        if !matches!(frames, 0 | 4800 | 19200 | 36000 | 48000) {
            assert!(result.is_err());
            assert_eq!(before, b.decks[0]);
            continue;
        }
        result.unwrap();
        let length = if frames == 0 {
            19200
        } else {
            u64::from(frames)
        };
        b.advance(length - 1);
        assert!(b.speed(0) < 0.);
        b.advance(1);
        assert_eq!(b.speed(0), 1.);
        assert!(b.decks[0].playing && !b.decks[0].jog.moving());
    }
}

#[test]
fn fast_rewind_lands_on_release_and_never_steals_slip_or_a_platter() {
    for playing in [false, true] {
        for delay in [0, 512, 5000] {
            let mut b = Board::default();
            load(&mut b, 0, 174., false);
            act(&mut b, 0, Op::Seek, 200_000.);
            if playing {
                act(&mut b, 0, Op::Play, 1.);
            }
            let mut end = Change::new(0, Op::EndScrub, 0.).on(&b.decks[0]);
            end.scrub_end = Some(0);
            let starts = b.decks[0].starts;
            if delay != 0 {
                act(&mut b, 0, Op::Scrub, -7.);
                b.advance(delay);
            }
            b.apply(Actor::Solo, end).unwrap();
            assert_eq!(b.decks[0].pos, 0.);
            assert_eq!(b.decks[0].playing, playing);
            assert_eq!(b.decks[0].starts, starts);
            assert!(b.decks[0].jog.empty());
            act(&mut b, 0, Op::Touch, 1.);
            end.scrub_end = Some(50_000);
            b.apply(Actor::Solo, end).unwrap();
            assert!(b.decks[0].jog.touch);
            assert_eq!(b.decks[0].pos, 0.);
            act(&mut b, 0, Op::Touch, 0.);
            act(&mut b, 0, Op::Slip, 1.);
            act(&mut b, 0, Op::Scrub, -7.);
            b.advance(700);
            b.apply(Actor::Solo, end).unwrap();
            assert_eq!(b.decks[0].pos, if playing { 700. } else { 50_000. });
        }
    }
}

#[test]
fn waveform_release_keeps_the_rendered_frame_and_clears_velocity() {
    for playing in [false, true] {
        for (op, value) in [(Op::Scrub, 7.), (Op::Scrub, -7.), (Op::ScrubTo, 77777.)] {
            let mut b = Board::default();
            load(&mut b, 0, 174., false);
            if playing {
                act(&mut b, 0, Op::Play, 1.);
            }
            let starts = b.decks[0].starts;
            act(&mut b, 0, op, value);
            b.advance(719);
            let rendered = b.decks[0].pos;
            assert!(b.decks[0].jog.pointer);
            act(&mut b, 0, Op::EndScrub, 0.);
            assert_eq!(b.decks[0].pos, rendered);
            assert!(b.decks[0].jog.empty());
            assert_eq!(b.decks[0].playing, playing);
            assert_eq!(b.decks[0].starts, starts);
            b.advance(4800);
            assert_eq!(b.decks[0].pos, rendered + if playing { 4800. } else { 0. });
        }
    }
}

#[test]
fn synced_pointer_release_chooses_the_nearest_phase_on_either_side_of_the_beat() {
    for fraction in [-0.51, -0.49, -0.02, 0., 0.02, 0.49, 0.51] {
        for elapsed in [0, 240, 960, 3800] {
            let mut b = pair();
            act(&mut b, 1, Op::Scrub, 0.);
            b.advance(elapsed);
            let base = phase(&b, 2) + 3.;
            let d = &mut b.decks[1];
            let step = beat(d.marks.bpm);
            d.pos = d.marks.grid + (base + fraction) * step;
            let master = b.decks[2].pos;
            act(&mut b, 1, Op::EndScrub, 0.);
            assert_eq!(b.decks[2].pos, master);
            assert!((phase(&b, 1) - base - fraction.round()).abs() < 1e-7);
        }
    }
}

#[test]
fn a_drag_moves_only_its_own_deck_and_a_seek_never_the_master() {
    for side in [1, 2] {
        for op in [Op::Scrub, Op::ScrubTo, Op::Seek] {
            let mut b = pair();
            let target = if op == Op::Scrub { -1.5 } else { 73070. };
            act(&mut b, side, op, target);
            b.advance(719);
            let other = if op == Op::Seek { 2 } else { 3 - side };
            let still = b.decks[other].pos;
            if op != Op::Seek {
                act(&mut b, side, Op::EndScrub, 0.);
            }
            assert_eq!(b.decks[other].pos, still);
            aligned(&b);
            b.advance(85005);
            aligned(&b);
        }
    }
}
fn check_waveform_release(master: usize, grabbed: usize, end: Op) {
    let mut b = Board::default();
    load(&mut b, master, 174., false);
    act(&mut b, master, Op::Fader, 1.);
    act(&mut b, master, Op::Play, 1.);
    for i in (0..DECKS).filter(|&i| i != master) {
        load(&mut b, i, 159. + i as f64, true);
        act(&mut b, i, Op::Fader, 0.);
        b.advance(1103);
        act(&mut b, i, Op::Play, 1.);
    }
    let start = b.decks[master].pos;
    act(&mut b, grabbed, Op::ScrubTo, 77777.);
    b.advance(723);
    act(&mut b, grabbed, Op::Scrub, -1.);
    b.advance(333);
    let destination = if grabbed != master {
        start + 1056.
    } else if end == Op::Seek {
        90123.
    } else {
        77777. + 723. - 333.
    };
    act(
        &mut b,
        grabbed,
        end,
        if end == Op::Seek { 90123. } else { 0. },
    );
    assert_eq!(b.tempo_master, Some(master));
    assert_eq!(b.decks[master].pos, destination);
    for i in 0..DECKS {
        let offset = phase(&b, i) - phase(&b, master);
        assert!(
            (offset - offset.round()).abs() < 1e-7,
            "master {master}, dragged {grabbed}, {end:?}, deck {i} missed by {offset} beats"
        );
        assert_eq!(b.decks[i].starts, 1);
    }
}

#[test]
fn releasing_any_waveform_aligns_silent_decks_to_the_running_master() {
    for master in 0..DECKS {
        for grabbed in 0..DECKS {
            for end in [Op::EndScrub, Op::Seek] {
                check_waveform_release(master, grabbed, end);
            }
        }
    }
}

#[test]
fn scratching_a_follower_cannot_change_a_single_master_sample() {
    let mut baseline = Mixer::default();
    let mut scrubbed = Mixer::default();
    let mut board = pair();
    act(&mut board, 2, Op::Pitch, 3.2);
    for i in [1, 2] {
        let clip = Arc::new(Clip::new(
            board.decks[i].id,
            (0..board.decks[i].length)
                .map(|n| {
                    let x = n as f32;
                    [(x * 0.017).sin() * 0.4, (x * 0.024).cos() * 0.2]
                })
                .collect(),
        ));
        baseline.clips[i] = Some(clip.clone());
        scrubbed.clips[i] = Some(clip);
    }
    baseline.board = board;
    scrubbed.board = board;
    let mut reference = [Output::default(); BLOCK];
    let mut actual = [Output::default(); BLOCK];
    for n in 0..45 {
        match n {
            5 => act(&mut scrubbed.board, 1, Op::Scrub, -1.9),
            10 => act(&mut scrubbed.board, 1, Op::EndScrub, 0.),
            17 => act(&mut scrubbed.board, 1, Op::ScrubTo, 100021.),
            19 => act(&mut scrubbed.board, 1, Op::Seek, 83129.),
            24 => act(&mut scrubbed.board, 1, Op::Scrub, 0.), // Lost pointer.
            _ => (),
        }
        baseline.render(&mut reference);
        scrubbed.render(&mut actual);
        assert_eq!(scrubbed.board.decks[2], baseline.board.decks[2]);
        for (a, b) in reference.iter().zip(&actual) {
            assert_eq!(a.c, b.c);
        }
    }
    aligned(&scrubbed.board);
}
#[test]
fn parked_cues_are_safe_and_a_lost_drag_expires_at_the_same_sample() {
    let mut b = pair();
    act(&mut b, 1, Op::Pause, 0.);
    act(&mut b, 1, Op::Seek, 52001.);
    act(&mut b, 2, Op::Seek, 70007.);
    assert_eq!(b.decks[1].pos, 52001.);
    act(&mut b, 1, Op::Scrub, -1.);
    b.advance(12000);
    assert_eq!(b.decks[1].pos, 52001. - 4320.);
    assert!(!b.decks[1].playing && !b.decks[1].jog.moving());
    let mut b = pair();
    act(&mut b, 2, Op::Scrub, 3.5);
    let mut m = Mixer::default();
    m.board = b;
    for i in [1, 2] {
        m.clips[i] = Some(Arc::new(Clip::new(
            b.decks[i].id,
            vec![[0.2; 2]; b.decks[i].length],
        )));
    }
    let mut buf = [Output::default(); 4999];
    m.render(&mut buf);
    b.advance(buf.len() as u64);
    aligned(&b);
    aligned(&m.board);
    for i in [1, 2] {
        assert!((m.board.decks[i].pos - b.decks[i].pos).abs() < 1e-5);
    }
    assert!(buf[..4320].iter().all(|x| x.c[0] <= 0.051));
    assert!(buf[4400..].iter().any(|x| x.c[0] > 0.15));
    assert!(
        b.apply(Actor::Solo, Change::new(2, Op::Scrub, 7.1).on(&b.decks[2]))
            .is_err()
    );
    b.apply(Actor::Solo, Change::new(2, Op::Scrub, -7.).on(&b.decks[2]))
        .unwrap();
}

#[test]
fn letting_go_of_a_slow_turn_does_not_hold_the_record() {
    let mut b = Board::default();
    load(&mut b, 0, 174., false);
    act(&mut b, 0, Op::Play, 1.);
    act(&mut b, 0, Op::Touch, 1.);
    let held = b.decks[0].pos;
    let mut turn = Change::new(0, Op::Wheel, 120.).on(&b.decks[0]);
    for glide in [0, 1199, 19201] {
        turn.glide = Some(glide);
        assert!(b.apply(Actor::Solo, turn).is_err());
    }
    turn.glide = Some(19_200);
    b.apply(Actor::Solo, turn).unwrap();
    b.advance(9_600);
    assert!((b.decks[0].pos - held - 60.).abs() < 0.01);
    act(&mut b, 0, Op::Touch, 0.);
    b.advance(1_200);
    assert!((b.decks[0].pos - held - 120.).abs() < 0.01);
    assert!(!b.decks[0].jog.moving() && b.speed(0) == 1.);
}
