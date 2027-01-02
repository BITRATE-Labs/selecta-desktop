//! Presses the clock can't answer at once: it answers as soon as it can.
use super::*;
use selecta_engine::mix::{Alignment, InputSource, OverviewSnap, PointerMove};

const AT: f64 = 1.9 * PAGE as f64;

fn send(c: &mut Clock, m: Change) -> Result<()> {
    let ticket = c.participants[&OWNER].ticket + 1;
    let m = Box::new(m);
    let card = None;
    c.command(OWNER, Msg::Action { ticket, m, card })
}
fn on(c: &Clock, side: usize, op: Op, x: f64) -> Change {
    let m = Change::new(side, op, x);
    Change {
        input: InputSource::Mouse,
        ..m.on(&c.board.decks[side])
    }
}
/// A stopped deck whose other DJ has the audio up to page 6.
fn stopped() -> Result<(Clock, Key)> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 71)?;
    publish(&mut c, key, 0..48)?;
    has(&mut c, key, false);
    act(&mut c, OWNER, 0, Op::Seek, AT)?;
    assert_eq!(c.board.decks[0].pos, AT);
    Ok((c, key))
}
fn has(c: &mut Clock, key: Key, yes: bool) {
    let pages = c.participants.get_mut(&FRIEND).unwrap().has.get_mut(&key);
    pages.unwrap()[6..].fill(yes);
    c.apply_ready();
}

#[test]
fn a_drag_past_the_audio_lands_where_it_was_let_go() -> Result<()> {
    let (mut c, key) = stopped()?;
    let drag = PointerMove {
        frames: 960,
        level: 20,
        overview: false,
    };
    for _ in 0..3 {
        let mut m = on(&c, 0, Op::ScrubTo, 20. * PAGE as f64);
        m.pointer_move = Some(drag);
        send(&mut c, m)?;
        c.advance(c.now + 960)?;
    }
    // One step brought it to the end of what is here.
    assert_eq!(c.board.decks[0].pos, AT + 2400.);
    let mut end = on(&c, 0, Op::EndScrub, 0.);
    end.scrub_end = Some(20 * PAGE as u64);
    send(&mut c, end)?;
    c.advance(c.now + 5 * u64::from(RATE))?;
    assert_eq!(c.board.decks[0].pos, AT + 2400.);
    has(&mut c, key, true);
    assert_eq!(c.board.decks[0].pos, 20. * PAGE as f64);
    assert!(!c.board.decks[0].sounding());
    Ok(())
}

#[test]
fn a_wheel_turned_past_the_audio_keeps_every_turn() -> Result<()> {
    let (mut c, key) = stopped()?;
    act(&mut c, OWNER, 0, Op::Touch, 1.)?;
    // The first turn reaches the end of what is here.
    act(&mut c, OWNER, 0, Op::Wheel, 2400.)?;
    c.advance(c.now + 4800)?;
    let from = c.board.decks[0].pos;
    assert!((from - AT - 2400.).abs() < 1.);
    for _ in 0..3 {
        act(&mut c, OWNER, 0, Op::Wheel, 4000.)?;
    }
    assert_eq!(
        c.loading(0).unwrap().pending_seek.unwrap().at,
        from + 12000.
    );
    act(&mut c, OWNER, 0, Op::Touch, 0.)?;
    assert_eq!(c.board.decks[0].pos, from);
    // A long way takes more than one grip.
    act(&mut c, OWNER, 0, Op::Touch, 1.)?;
    act(&mut c, OWNER, 0, Op::Wheel, 12000.)?;
    act(&mut c, OWNER, 0, Op::Touch, 0.)?;
    has(&mut c, key, true);
    let d = c.board.decks[0];
    assert_eq!(d.pos, from + 24000.);
    assert!(!d.sounding());
    Ok(())
}

/// The track of deck 1 is still on its way.
fn loading() -> Result<(Clock, Key)> {
    let mut c = room();
    let live = select(&mut c, OWNER, 0, 90)?;
    publish(&mut c, live, 0..48)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    let key = select(&mut c, OWNER, 1, 91)?;
    Ok((c, key))
}
fn soon(c: &mut Clock, key: Key) -> Result<Deck> {
    c.advance(c.now + 4800)?;
    publish(c, key, 0..48)?;
    Ok(c.board.decks[1])
}

#[test]
fn presses_on_a_loading_deck_happen_when_it_is_ready() -> Result<()> {
    let (mut c, key) = loading()?;
    for op in [Op::Lock, Op::Play] {
        act(&mut c, OWNER, 1, op, 1.)?;
    }
    // Hands on a record that is not there.
    act(&mut c, OWNER, 1, Op::Touch, 1.)?;
    act(&mut c, OWNER, 1, Op::Wheel, 100.)?;
    assert!(!c.board.decks[1].playing);
    let d = soon(&mut c, key)?;
    assert!(d.ready() && d.playing && d.lock && !d.jog.touch);
    Ok(())
}

#[test]
fn a_waiting_start_can_be_taken_back() -> Result<()> {
    for (op, x) in [(Op::Pause, 0.), (Op::Seek, PAGE as f64)] {
        let (mut c, key) = loading()?;
        act(&mut c, OWNER, 1, Op::Play, 0.)?;
        act(&mut c, OWNER, 1, op, x)?;
        let d = soon(&mut c, key)?;
        assert!(d.ready() && !d.playing, "{op:?}");
    }
    // Cue plays only while it is held. Stop all stops this too.
    let (mut c, key) = loading()?;
    act(&mut c, OWNER, 1, Op::CueOn, 0.)?;
    act(&mut c, OWNER, 1, Op::CueOff, 0.)?;
    act(&mut c, OWNER, 1, Op::Play, 0.)?;
    let d = c.board.decks[1];
    let press = DeckPress {
        action: Transport::Stop { sampler: false },
        decks: vec![(1, d.id, d.rev)],
        input: InputSource::Mouse,
    };
    let ticket = c.participants[&OWNER].ticket + 1;
    c.command(OWNER, Msg::Transport { ticket, press })?;
    assert!(!soon(&mut c, key)?.playing);
    Ok(())
}

#[test]
fn a_waiting_start_never_comes_late_or_on_another_track() -> Result<()> {
    let (mut c, key) = loading()?;
    act(&mut c, OWNER, 1, Op::Play, 0.)?;
    c.advance(c.now + 2 * u64::from(RATE))?;
    assert!(!soon(&mut c, key)?.playing);

    // Nor on the beat after that.
    let (mut c, key) = loading()?;
    let mut m = on(&c, 1, Op::Play, 0.);
    m.next_beat = true;
    send(&mut c, m)?;
    c.advance(c.now + 2 * u64::from(RATE) - 4801)?;
    assert!(soon(&mut c, key)?.ready() && c.future.is_empty());

    let (mut c, _) = loading()?;
    act(&mut c, OWNER, 1, Op::Play, 0.)?;
    let next = select(&mut c, OWNER, 1, 92)?;
    let d = soon(&mut c, next)?;
    assert!(d.ready() && !d.playing);
    Ok(())
}

fn align(c: &Clock, value: usize, at: usize) -> Change {
    let lead = c.board.decks[0];
    let mut m = on(c, 1, Op::AlignPoint, value as f64);
    m.align = Some(Alignment {
        leader: 0,
        id: lead.id,
        rev: lead.rev,
        at: at as f64,
    });
    m
}

#[test]
fn a_click_on_a_deck_that_just_stopped_moves_it_there() -> Result<()> {
    for lead in [false, true] {
        let (mut c, key) = loading()?;
        soon(&mut c, key)?;
        act(&mut c, OWNER, 1, Op::Play, 0.)?;
        let mut m = align(&c, 20 * PAGE, 10 * PAGE);
        m.overview_snap = Some(OverviewSnap::Playing);
        // The deck stops, or the one it was lined up with.
        act(&mut c, OWNER, usize::from(!lead), Op::Pause, 0.)?;
        let to = 10. * PAGE as f64 + c.board.decks[0].pos;
        let mut unknown = m;
        unknown.input = InputSource::Unknown;
        assert!(send(&mut c, unknown).is_err());
        send(&mut c, m)?;
        let d = c.board.decks[1];
        assert_eq!((d.pos, d.playing), (to, lead));
        // An older version in the room repeats it.
        assert_eq!(c.journal.back().unwrap().event.change.op, Op::Seek);
    }
    Ok(())
}

#[test]
fn a_start_that_waited_past_its_beat_comes_in_on_the_same_beat() -> Result<()> {
    let (mut c, key) = loading()?;
    soon(&mut c, key)?;
    let peer = c.participants.get_mut(&FRIEND).unwrap();
    peer.has.get_mut(&key).unwrap()[18..].fill(false);
    let at = c.board.decks[0].pos as usize + 480;
    let m = align(&c, 20 * PAGE, at);
    send(&mut c, m)?;
    c.advance(c.now + 24_000)?;
    assert!(!c.board.decks[1].playing);
    let peer = c.participants.get_mut(&FRIEND).unwrap();
    peer.has.get_mut(&key).unwrap().fill(true);
    let before = c.board;
    c.apply_ready();
    let [lead, d, ..] = c.board.decks;
    assert!(d.playing);
    assert_eq!(d.pos, 20. * PAGE as f64 + lead.pos - at as f64);
    // Its moment is never in the past, which 0.8.9 would refuse.
    let event = &c.journal.back().unwrap().event;
    assert_eq!(event.change.align.unwrap().at, before.decks[0].pos);

    // Seconds later it is not the start they asked for.
    act(&mut c, OWNER, 1, Op::Pause, 0.)?;
    c.advance(c.now + 97_000)?;
    let m = align(&c, 20 * PAGE, at);
    assert!(send(&mut c, m).is_err());
    Ok(())
}

/// Play is pressed on deck 2 and waits for the friend's audio, or its beat.
fn waiting_start(beat: bool) -> Result<(Clock, Key)> {
    let (mut c, key) = loading()?;
    if beat {
        soon(&mut c, key)?;
        // Too late for the last one.
        c.advance(c.now + 4800)?;
        let mut m = on(&c, 1, Op::Play, 0.);
        m.next_beat = true;
        send(&mut c, m)?;
        assert_eq!(c.future.len(), 1);
    } else {
        act(&mut c, OWNER, 1, Op::Play, 0.)?;
    }
    Ok((c, key))
}
fn never_starts(mut c: Clock, key: Key, how: &str) -> Result<()> {
    if !c.board.decks[1].ready() {
        soon(&mut c, key)?;
    }
    c.advance(c.now + 2 * u64::from(RATE))?;
    c.apply_ready();
    let d = c.board.decks[1];
    assert!(d.ready() && !d.playing && d.starts == 0, "{how}");
    Ok(())
}

#[test]
fn nobody_starts_a_deck_after_its_start_was_taken_back() -> Result<()> {
    for beat in [false, true] {
        let (c, _) = waiting_start(beat)?;
        assert!(!c.board.decks[1].playing);
        for (who, op) in [
            (OWNER, Op::Pause),
            (OWNER, Op::ReturnCue),
            (FRIEND, Op::Pause),
        ] {
            let (mut c, key) = waiting_start(beat)?;
            act(&mut c, who, 1, op, 0.)?;
            never_starts(c, key, &format!("{beat} {who:?} {op:?}"))?;
        }
        // Without the right to this deck it is not theirs to stop.
        let (mut c, key) = waiting_start(beat)?;
        c.settings.open_control = false;
        assert!(act(&mut c, FRIEND, 1, Op::Pause, 0.).is_err());
        if !beat {
            soon(&mut c, key)?;
        }
        c.advance(c.now + u64::from(RATE))?;
        assert!(c.board.decks[1].playing);
    }
    Ok(())
}

#[test]
fn a_loop_joins_a_start_that_waits_for_audio_or_its_beat() -> Result<()> {
    for beat in [false, true] {
        // Before the beat, or after it.
        for ms in [20, 700] {
            let (mut c, key) = if beat {
                waiting_start(true)?
            } else {
                let (mut c, key) = loading()?;
                soon(&mut c, key)?;
                (c, key)
            };
            // The loop begins just before the place of the deck.
            let d = &mut c.board.decks[1];
            (d.pos, d.marks.grid) = (1_000., 500.);
            let has = |c: &mut Clock, yes| {
                let friend = c.participants.get_mut(&FRIEND).unwrap();
                friend.has.get_mut(&key).unwrap().fill(yes);
                c.apply_ready();
            };
            has(&mut c, false);
            if !beat {
                act(&mut c, OWNER, 1, Op::Play, 0.)?;
                assert_eq!(c.waits.len(), 1);
            }
            act(&mut c, OWNER, 1, Op::ToggleLoop, 4.)?;
            c.advance(c.now + ms * 48)?;
            assert!(!c.board.decks[1].playing, "{beat} {ms}");
            has(&mut c, true);
            c.advance(c.now + u64::from(RATE))?;
            let d = c.board.decks[1];
            assert!(d.playing && d.starts == 1 && d.looping(), "{beat} {ms}");
        }
    }
    Ok(())
}

#[test]
fn a_dj_who_drops_out_or_passes_the_deck_leaves_no_start_behind() -> Result<()> {
    for leave in [false, true] {
        // The track is here, and only the friend still waits for it.
        let (mut c, key) = loading()?;
        publish(&mut c, key, 0..48)?;
        c.participants.get_mut(&FRIEND).unwrap().has.clear();
        let key = select(&mut c, OWNER, 2, 91)?;
        act(&mut c, OWNER, 2, Op::Play, 0.)?;
        assert!(!c.board.decks[2].ready());
        if leave {
            act(&mut c, OWNER, 2, Op::Release, 0.)?;
        } else {
            c.links.insert(7, OWNER);
            c.disconnect(7, false);
            assert!(!c.participants[&OWNER].person.connected);
        }
        let friend = c.participants.get_mut(&FRIEND).unwrap();
        friend.has.insert(key, vec![true; 48]);
        c.apply_ready();
        let d = c.board.decks[2];
        assert!(d.ready() && !d.playing && d.starts == 0, "{leave}");
    }
    Ok(())
}

#[test]
fn a_hot_cue_that_waits_for_its_beat_ends_with_a_pause() -> Result<()> {
    let (mut c, key) = loading()?;
    soon(&mut c, key)?;
    act(&mut c, OWNER, 1, Op::Play, 0.)?;
    let mut m = on(&c, 1, Op::Seek, 0.);
    m.hot_cue = true;
    c.order += 1;
    c.future.insert((c.now + 4800, c.order), (OWNER, m));
    act(&mut c, OWNER, 1, Op::Pause, 0.)?;
    c.advance(c.now + 9600)?;
    assert!(!c.board.decks[1].playing);
    Ok(())
}

/// A called memory cue: the jump, then the place Cue returns to.
#[test]
fn a_called_cue_lands_with_its_jump_when_the_audio_comes() -> Result<()> {
    for playing in [false, true] {
        let (mut c, key) = stopped()?;
        if playing {
            act(&mut c, OWNER, 0, Op::Play, 0.)?;
        }
        let before = c.board.decks[0];
        let at = 20. * PAGE as f64;
        act(&mut c, OWNER, 0, Op::Seek, at)?;
        let mut cue = on(&c, 0, Op::Grid, 0.);
        cue.marks = Some(Marks {
            cue: at,
            ..before.marks
        });
        cue.has_grid = before.has_grid;
        send(&mut c, cue)?;
        assert_eq!(c.board.decks[0].marks.cue, at);
        assert_eq!(c.board.decks[0].pos, before.pos);
        c.advance(c.now + 480)?;
        has(&mut c, key, true);
        let d = c.board.decks[0];
        assert_eq!((d.pos, d.playing), (at, playing));
        act(&mut c, OWNER, 0, Op::ReturnCue, 0.)?;
        assert_eq!(c.board.decks[0].pos, at);
    }
    Ok(())
}

/// With Quantize a hot cue on a deck without Sync keeps the beat, also when
/// its audio is late. A room that knows no `keep_beat` jumps to the cue.
#[test]
fn a_quantized_hot_cue_keeps_the_beat_of_its_deck() -> Result<()> {
    for late in [false, true] {
        for known in [true, false] {
            let (mut c, key) = stopped()?;
            act(&mut c, OWNER, 0, Op::Play, 0.)?;
            c.advance(c.now + 1000)?;
            has(&mut c, key, !late);
            let at = 20. * PAGE as f64;
            let mut pad = on(&c, 0, Op::Seek, at);
            pad.hot_cue = true;
            let older = serde_json::to_value(pad)?;
            pad.keep_beat = true;
            let mut sent = serde_json::to_value(pad)?;
            if !known {
                sent.as_object_mut().unwrap().remove("keep_beat");
                assert_eq!(sent, older, "nothing else tells an older room");
            }
            let mut steady = c.board;
            let mut meant = c.board;
            meant.apply(OWNER, pad)?;
            send(&mut c, serde_json::from_value(sent)?)?;
            let wait = if late { 30_000 } else { 0 };
            c.advance(c.now + wait)?;
            steady.advance(wait);
            meant.advance(wait);
            has(&mut c, key, true);
            let (d, old) = (c.board.decks[0], steady.decks[0]);
            assert!(d.playing && !d.sync);
            if known {
                let beats = (d.pos - old.pos) / beat(d.marks.bpm);
                assert!((beats - beats.round()).abs() < 1e-6, "{late} {beats}");
                // As if its audio had been here at the press.
                assert!((d.pos - meant.decks[0].pos).abs() < 1e-5);
            } else {
                assert_eq!(d.pos, at);
            }
        }
    }
    Ok(())
}

#[test]
fn another_pad_takes_the_place_of_one_that_waits_for_its_beat() -> Result<()> {
    for hot in [true, false] {
        let (mut c, key) = stopped()?;
        act(&mut c, OWNER, 0, Op::Play, 0.)?;
        c.advance(c.now + 1000)?;
        has(&mut c, key, true);
        let mut first = on(&c, 0, Op::Seek, 0.);
        (first.hot_cue, first.keep_beat) = (true, true);
        assert!(c.board.press_delay(&first)? > 0);
        send(&mut c, first)?;
        let at = 20. * PAGE as f64;
        let mut next = on(&c, 0, Op::Seek, at);
        (next.hot_cue, next.keep_beat) = (hot, hot);
        send(&mut c, next)?;
        c.advance(c.now + 48_000)?;
        assert!((c.board.decks[0].pos - at - 48_000.).abs() < 24_000.);
    }
    Ok(())
}

/// The audio of a track, at the friend's computer or not.
fn heard(c: &mut Clock, key: Key, yes: bool) {
    let friend = c.participants.get_mut(&FRIEND).unwrap();
    friend.has.get_mut(&key).unwrap().fill(yes);
    c.apply_ready();
}

#[test]
fn a_loop_is_set_after_a_start_that_ran_out() -> Result<()> {
    for before in [false, true] {
        let (mut c, key) = loading()?;
        soon(&mut c, key)?;
        heard(&mut c, key, false);
        act(&mut c, OWNER, 1, Op::Play, 0.)?;
        c.advance(c.now + 3 * u64::from(RATE))?;
        if !before {
            heard(&mut c, key, true);
        }
        act(&mut c, OWNER, 1, Op::ToggleLoop, 4.)?;
        heard(&mut c, key, true);
        let d = c.board.decks[1];
        assert!(d.looping() && !d.playing, "{before}");
    }
    Ok(())
}

#[test]
fn a_second_press_turns_over_what_the_first_will_do() -> Result<()> {
    for there in [false, true] {
        for presses in 1..4 {
            let (mut c, key) = loading()?;
            if there {
                soon(&mut c, key)?;
                heard(&mut c, key, false);
            }
            act(&mut c, OWNER, 1, Op::Play, 0.)?;
            for _ in 0..presses {
                act(&mut c, OWNER, 1, Op::ToggleLoop, 4.)?;
                c.advance(c.now + 480)?;
            }
            if there {
                heard(&mut c, key, true);
            } else {
                soon(&mut c, key)?;
            }
            let d = c.board.decks[1];
            assert!(d.playing && d.starts == 1, "{there} {presses}");
            assert_eq!(d.looping(), presses % 2 == 1, "{there} {presses}");
        }
    }
    let (mut c, key) = loading()?;
    for side in [0, 1] {
        for part in [1., 4., 2., 4.] {
            act(&mut c, OWNER, side, Op::TogglePart, part)?;
        }
    }
    let d = soon(&mut c, key)?;
    assert_ne!(d.parts, Deck::default().parts);
    assert_eq!(d.parts, c.board.decks[0].parts);
    Ok(())
}

/// Play was pressed for decks 2 and 4 and waits for their beat, or for audio.
fn both_wait(beat: bool) -> Result<(Clock, [Key; 2])> {
    let (mut c, key) = loading()?;
    soon(&mut c, key)?;
    let other = select(&mut c, OWNER, 3, 93)?;
    publish(&mut c, other, 0..48)?;
    // Too late for the last beat.
    c.advance(c.now + 4800)?;
    if !beat {
        heard(&mut c, key, false);
        heard(&mut c, other, false);
    }
    let mut m = on(&c, 1, Op::Play, 0.).paired(&c.board.decks[3]);
    m.next_beat = beat;
    send(&mut c, m)?;
    assert_eq!(
        (c.future.len(), c.waits.len()),
        (beat.into(), (!beat).into())
    );
    Ok((c, [key, other]))
}

#[test]
fn a_press_for_one_layer_leaves_the_start_of_the_other() -> Result<()> {
    for beat in [true, false] {
        let run = |way: &dyn Fn(&mut Clock) -> Result<()>| -> Result<_> {
            let (mut c, keys) = both_wait(beat)?;
            way(&mut c)?;
            c.advance(c.now + 480)?;
            for key in keys {
                heard(&mut c, key, true);
            }
            c.advance(c.now + u64::from(RATE))?;
            Ok([1, 3].map(|i| {
                let d = c.board.decks[i];
                (d.playing && !d.holding, d.pos)
            }))
        };
        let both = run(&|_| Ok(()))?;
        assert!(both[0].0 && both[1].0, "{beat}");
        for (n, side) in [1, 3].into_iter().enumerate() {
            let cue = |c: &mut Clock| {
                let mut m = on(c, side, Op::Seek, 4_000.);
                m.hot_cue = true;
                send(c, m)
            };
            let after = run(&cue)?;
            assert!(after[n].0, "{beat} {side}");
            assert_eq!(after[1 - n], both[1 - n], "{beat} {side}");
            let after = run(&|c| act(c, OWNER, side, Op::Pause, 0.))?;
            assert!(!after[n].0, "{beat} {side}");
            assert_eq!(after[1 - n], both[1 - n], "{beat} {side}");
        }
        // A press for both ends both.
        let after = run(&|c| {
            let m = on(c, 1, Op::Pause, 0.).paired(&c.board.decks[3]);
            send(c, m)
        })?;
        assert!(!after[0].0 && !after[1].0, "{beat}");
        // A loop for both joins each start.
        let (mut c, keys) = both_wait(beat)?;
        let mut cue = on(&c, 1, Op::Seek, 4_000.);
        cue.hot_cue = true;
        send(&mut c, cue)?;
        let m = on(&c, 1, Op::ToggleLoop, 4.).paired(&c.board.decks[3]);
        send(&mut c, m)?;
        for key in keys {
            heard(&mut c, key, true);
        }
        c.advance(c.now + u64::from(RATE))?;
        for d in [1, 3].map(|i| c.board.decks[i]) {
            assert!(d.playing && d.looping(), "{beat}");
        }
    }
    Ok(())
}

/// Play for both layers brings in the one that stands still.
#[test]
fn play_brings_in_the_layer_that_stands_still() -> Result<()> {
    for beat in [true, false] {
        for side in [1, 3] {
            for hot in [false, true] {
                let case = format!("{beat} {side} {hot}");
                let (mut c, keys) = both_wait(beat)?;
                let other = side ^ 2;
                let mut m = on(&c, side, Op::Seek, 4_000.);
                m.hot_cue = hot;
                send(&mut c, m)?;
                for key in keys {
                    heard(&mut c, key, true);
                }
                c.advance(c.now + u64::from(RATE))?;
                if hot {
                    act(&mut c, OWNER, side, Op::Pause, 0.)?;
                }
                let plays = |c: &Clock| [side, other].map(|i| c.board.decks[i].playing);
                assert_eq!(plays(&c), [false, true], "{case}");
                let mut m = on(&c, side, Op::Play, 0.).paired(&c.board.decks[other]);
                m.next_beat = beat;
                send(&mut c, m)?;
                c.advance(c.now + u64::from(RATE))?;
                assert_eq!(plays(&c), [true; 2], "{case}");
                assert_eq!(c.board.decks[other].starts, 1, "{case}");
            }
        }
    }
    Ok(())
}

#[test]
fn a_loop_for_both_layers_joins_the_start_of_one() -> Result<()> {
    for side in [1, 3] {
        for there in [true, false] {
            let (mut c, keys) = both_wait(false)?;
            let m = on(&c, 1, Op::Pause, 0.).paired(&c.board.decks[3]);
            send(&mut c, m)?;
            heard(&mut c, keys[1], there);
            let mut m = on(&c, 1, Op::Seek, 4_000.);
            m.hot_cue = true;
            send(&mut c, m)?;
            let m = on(&c, side, Op::ToggleLoop, 4.).paired(&c.board.decks[side ^ 2]);
            send(&mut c, m)?;
            for key in keys {
                heard(&mut c, key, true);
            }
            c.advance(c.now + u64::from(RATE))?;
            let [d, other] = [1, 3].map(|i| c.board.decks[i]);
            assert!(d.playing && d.looping(), "{side} {there}");
            assert!(!other.playing && other.looping(), "{side} {there}");
        }
    }
    Ok(())
}

#[test]
fn a_place_chosen_during_a_load_ends_the_loop_before_it() -> Result<()> {
    for op in [Op::Seek, Op::CueOn, Op::BeatJump] {
        for hot in [false, true] {
            for again in [false, true] {
                if hot && op != Op::Seek {
                    continue;
                }
                let (mut c, key) = loading()?;
                act(&mut c, OWNER, 1, Op::ToggleLoop, 4.)?;
                let mut m = on(&c, 1, op, 8.);
                m.hot_cue = hot;
                send(&mut c, m)?;
                if again {
                    act(&mut c, OWNER, 1, Op::ToggleLoop, 4.)?;
                }
                let d = soon(&mut c, key)?;
                assert_eq!(d.looping(), again, "{op:?} {hot}");
                assert_eq!(d.playing, hot || op == Op::CueOn, "{op:?} {again}");
            }
        }
    }
    Ok(())
}
#[test]
fn a_place_chosen_during_a_load_ends_the_jump_before_it() -> Result<()> {
    for hot in [false, true] {
        let go = |jump: bool| -> Result<_> {
            let (mut c, key) = loading()?;
            if jump {
                act(&mut c, OWNER, 1, Op::BeatJump, 4.)?;
            }
            let mut m = on(&c, 1, Op::Seek, 30_000.);
            m.hot_cue = hot;
            send(&mut c, m)?;
            let d = soon(&mut c, key)?;
            Ok((d.pos as i64, d.playing))
        };
        let (at, playing) = go(true)?;
        assert_eq!((at, playing), go(false)?);
        assert_eq!(playing, hot);
    }
    Ok(())
}
/// The clock starts a deck before the DJ hears it. Cue pressed in between is
/// for a deck that still looks stopped.
#[test]
fn cue_stops_a_start_that_nobody_hears_yet() -> Result<()> {
    // The assistant asked for a stopped deck. Its Cue is refused.
    for input in [InputSource::Mouse, InputSource::Unknown] {
        let asked = input == InputSource::Unknown;
        let (mut c, key) = loading()?;
        soon(&mut c, key)?;
        act(&mut c, OWNER, 1, Op::Play, 0.)?;
        c.advance(c.now + 4800)?;
        assert!(c.board.decks[1].playing);
        let m = on(&c, 1, Op::CueOn, 0.);
        assert_eq!(send(&mut c, Change { input, ..m }).is_err(), asked);
        let m = on(&c, 1, Op::CueOff, 0.);
        send(&mut c, Change { input, ..m })?;
        c.advance(c.now + 4800)?;
        let d = c.board.decks[1];
        assert_eq!((d.playing, d.pos == d.marks.cue), (asked, !asked));
    }
    Ok(())
}
