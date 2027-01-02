use super::*;

/// Deck 0 plays from the start. FRIEND lacks its audio from page `from` on.
fn rolling_to(from: usize) -> Result<(Clock, Key)> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 71)?;
    publish(&mut c, key, 0..48)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    has(&mut c, key, from, false);
    Ok((c, key))
}
fn rolling() -> Result<(Clock, Key)> {
    rolling_to(20)
}
fn has(c: &mut Clock, key: Key, from: usize, yes: bool) {
    let pages = c.participants.get_mut(&FRIEND).unwrap().has.get_mut(&key);
    pages.unwrap()[from..].fill(yes);
}
fn arrive(c: &mut Clock, key: Key) {
    has(c, key, 0, true);
    c.apply_ready();
}
fn marker(c: &Clock, side: usize) -> Option<PendingPosition> {
    c.loading(side).unwrap().pending_seek
}
fn send(c: &mut Clock, m: Change) -> Result<()> {
    let ticket = c.participants[&OWNER].ticket + 1;
    c.command(
        OWNER,
        Msg::Action {
            ticket,
            m: Box::new(m),
            card: None,
        },
    )
}

#[test]
fn paused_pointer_coalescing_limits_the_recorded_leg_and_lands_in_silence() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 71)?;
    publish(&mut c, key, 0..48)?;
    let start = 4 * PAGE;
    act(&mut c, OWNER, 0, Op::Seek, start as f64)?;
    for direction in [1., -1.] {
        let before = c.board;
        let mut m = Change::new(0, Op::ScrubTo, before.decks[0].pos + direction * 18000.)
            .on(&before.decks[0]);
        m.pointer_move = Some(selecta_engine::mix::PointerMove {
            frames: 960,
            level: 20,
            overview: false,
        });
        send(&mut c, m)?;
        let event = &c.journal.back().unwrap().event;
        assert_eq!(event.change.value, before.decks[0].pos + direction * 2400.);
        let mut replay = before;
        replay.apply(event.who, event.change)?;
        assert_eq!(replay.decks[0], c.board.decks[0]);
        assert_eq!(c.board.decks[0].jog.velocity, direction * 2.5);
        c.advance(c.now + 960)?;
        assert!(!c.board.decks[0].sounding());
    }
    let mut end = Change::new(0, Op::EndScrub, 0.).on(&c.board.decks[0]);
    end.scrub_end = Some((12 * PAGE) as u64);
    send(&mut c, end)?;
    c.advance(c.now + 48_000)?;
    assert_eq!(c.board.decks[0].pos, (12 * PAGE) as f64);
    assert!(c.board.decks[0].jog.empty());
    assert!(!c.board.decks[0].sounding());
    Ok(())
}

#[test]
fn latest_playing_seek_waits_for_all_djs_and_commits_once() -> Result<()> {
    let (mut c, key) = rolling()?;
    let start = c.seq;
    act(&mut c, OWNER, 0, Op::Seek, (24 * PAGE) as f64)?;
    act(&mut c, OWNER, 0, Op::Seek, (32 * PAGE) as f64)?;
    c.advance(PAGE as u64)?;
    c.apply_ready();
    assert_eq!(c.board.decks[0].pos, PAGE as f64);
    assert_eq!(c.seq, start);
    arrive(&mut c, key);
    c.apply_ready();
    assert_eq!(c.board.decks[0].pos, (32 * PAGE) as f64);
    assert!(c.board.decks[0].playing);
    assert_eq!(c.seq, start + 1);
    Ok(())
}
#[test]
fn expiry_keeps_a_reclickable_position_and_never_fires_late() -> Result<()> {
    let (mut c, key) = rolling()?;
    let at = (24 * PAGE) as f64;
    act(&mut c, OWNER, 0, Op::Seek, at)?;
    let view = c.loading(0).unwrap();
    let p = view.pending_seek.unwrap();
    assert!(p.automatic && !p.ready && !view.waiting);
    assert_eq!(view.focus, 0);
    assert!(c.priority().iter().any(|n| n.page == 24 && n.urgent));
    c.advance(2 * u64::from(RATE))?;
    arrive(&mut c, key);
    let p = marker(&c, 0).unwrap();
    assert!(!p.automatic && p.ready);
    assert_eq!(p.at, at);
    assert_eq!(c.board.decks[0].pos, 2. * f64::from(RATE));
    act(&mut c, OWNER, 0, Op::Seek, p.at)?;
    assert_eq!(c.board.decks[0].pos, at);
    assert!(marker(&c, 0).is_none());
    Ok(())
}
#[test]
fn synced_pending_seek_advances_in_source_beats_and_freezes_at_timeout() -> Result<()> {
    let deadline = 2 * u64::from(RATE);
    for elapsed in [deadline - 1, deadline, deadline + u64::from(RATE)] {
        let (mut c, key) = rolling()?;
        c.board.decks[0].sync = true;
        c.board.decks[0].leader = 0;
        c.board.tempo_master = Some(0);
        c.board.decks[0].pitch = 5.;
        let start = (24 * PAGE) as f64;
        // Older senders may still send a per-deck timeout. The room
        // clock applies the same deadline to every participant.
        let mut old = serde_json::json!(Change::new(0, Op::Seek, start).on(&c.board.decks[0]));
        old["seek_timeout_ms"] = serde_json::json!(if elapsed < deadline { 0 } else { 5000 });
        let m: Change = serde_json::from_value(old)?;
        send(&mut c, m)?;
        c.advance(elapsed)?;
        let expected = start + elapsed.min(deadline) as f64 * 1.05;
        let p = marker(&c, 0).unwrap();
        assert!((p.at - expected).abs() < 0.001);
        assert_eq!(p.automatic, elapsed < deadline);
        arrive(&mut c, key);
        if elapsed >= deadline {
            assert!(!marker(&c, 0).unwrap().automatic);
            assert!(c.board.decks[0].pos < start);
        } else {
            assert!(marker(&c, 0).is_none());
            assert!((c.board.decks[0].pos - expected).abs() < 0.001);
        }
    }
    Ok(())
}
#[test]
fn explicit_transport_or_departure_invalidates_pending_seek_but_mixing_does_not() -> Result<()> {
    for op in [Op::Pause, Op::Seek, Op::Offer] {
        let (mut c, key) = rolling()?;
        act(&mut c, OWNER, 0, Op::Seek, (24 * PAGE) as f64)?;
        act(&mut c, OWNER, 0, Op::Fader, 0.3)?;
        assert!(marker(&c, 0).is_some());
        act(&mut c, OWNER, 0, op, 1.)?;
        assert!(marker(&c, 0).is_none());
        arrive(&mut c, key);
        assert!(c.board.decks[0].pos < 2.);
    }
    let (mut c, key) = rolling()?;
    act(&mut c, OWNER, 0, Op::Seek, (24 * PAGE) as f64)?;
    c.depart(OWNER);
    arrive(&mut c, key);
    assert_eq!(c.board.decks[0].pos, 0.);
    assert!(marker(&c, 0).is_none());
    Ok(())
}

#[test]
fn stale_seek_cannot_replace_an_accepted_request_and_reconnect_cannot_revive_it() -> Result<()> {
    let (mut c, key) = rolling()?;
    let at = (24 * PAGE) as f64;
    act(&mut c, OWNER, 0, Op::Seek, at)?;
    let mut m = Change::new(0, Op::Seek, 0.).on(&c.board.decks[0]);
    m.rev += 1;
    assert!(
        c.command(
            OWNER,
            Msg::Action {
                ticket: 100,
                m: Box::new(m),
                card: None
            }
        )
        .is_err()
    );
    assert_eq!(marker(&c, 0).unwrap().at, at);
    c.links.insert(999, OWNER);
    c.disconnect(999, false);
    assert!(marker(&c, 0).is_none());
    let peer = c.participants.get_mut(&OWNER).unwrap();
    peer.person.connected = true;
    peer.person.live = true;
    arrive(&mut c, key);
    assert_eq!(c.board.decks[0].pos, 0.);
    Ok(())
}

#[test]
fn replacing_a_deck_never_retargets_the_previous_seek() -> Result<()> {
    let (mut c, _) = rolling()?;
    act(&mut c, OWNER, 0, Op::Seek, (24 * PAGE) as f64)?;
    act(&mut c, OWNER, 0, Op::Pause, 0.)?;
    let new = select(&mut c, OWNER, 0, 91)?;
    publish(&mut c, new, 0..48)?;
    assert!(marker(&c, 0).is_none());
    assert_eq!(c.board.decks[0].pos, 0.);
    Ok(())
}

#[test]
fn shared_seek_never_fires_after_owner_disables_open_control() -> Result<()> {
    let (mut c, key) = rolling()?;
    c.settings.open_control = true;
    act(&mut c, FRIEND, 0, Op::Seek, (24 * PAGE) as f64)?;
    assert_eq!(marker(&c, 0).unwrap().who, FRIEND);
    c.settings.open_control = false;
    arrive(&mut c, key);
    assert!(marker(&c, 0).is_none());
    assert_eq!(c.board.decks[0].pos, 0.);
    Ok(())
}

#[test]
fn follower_seek_keeps_its_phase_while_the_master_changes_speed() -> Result<()> {
    let (mut c, key) = rolling()?;
    let other = select(&mut c, OWNER, 1, 92)?;
    publish(&mut c, other, 0..48)?;
    act(&mut c, OWNER, 1, Op::Play, 0.)?;
    act(&mut c, OWNER, 1, Op::TempoMaster, 1.)?;
    let mut sync = Change::new(0, Op::Sync, 3.).on(&c.board.decks[0]);
    sync.source_rev = Some(c.board.decks[1].rev);
    c.command(
        OWNER,
        Msg::Action {
            ticket: 100,
            m: Box::new(sync),
            card: None,
        },
    )?;
    let target = (24 * PAGE) as f64;
    act(&mut c, OWNER, 0, Op::Seek, target)?;
    let corrected = marker(&c, 0).unwrap().at;
    c.advance(PAGE as u64)?;
    act(&mut c, OWNER, 1, Op::Pitch, 4.)?;
    c.advance(2 * PAGE as u64)?;
    let expected = corrected + PAGE as f64 * 2.04;
    let ghost = marker(&c, 0).unwrap().at;
    assert!((ghost - expected).abs() < 0.001);
    arrive(&mut c, key);
    assert!((c.board.decks[0].pos - expected).abs() < 0.001);
    assert!(c.board.decks[0].sync);
    Ok(())
}

/// The same move in a room that has the audio and in one that gets it 0.7 s
/// later. From then on both rooms must be at the same place.
#[test]
fn a_move_that_waited_ends_where_it_would_have_been() -> Result<()> {
    let page = PAGE as f64;
    let mut saved = Change::new(0, Op::CueLoop, 24. * page);
    saved.loop_end = Some(28 * PAGE as u64);
    let sync = Change::new(0, Op::Sync, 1.);
    for (setup, m) in [
        (None, Change::new(0, Op::BeatJump, 12.)),
        (None, Change::new(0, Op::Jump, 3.)),
        (Some(sync), Change::new(0, Op::Seek, 24. * page)),
        (Some(sync), saved),
        // A jump out of a loop, which goes on turning meanwhile.
        (
            Some(Change::new(0, Op::Loop, 0.25)),
            Change::new(0, Op::BeatJump, 12.),
        ),
    ] {
        let mut ends = vec![];
        for late in [false, true] {
            let (mut c, key) = rolling_to(if late { 20 } else { 48 })?;
            c.advance(PAGE as u64 / 3)?;
            if let Some(first) = setup {
                let first = first.on(&c.board.decks[0]);
                send(&mut c, first)?;
            }
            let seq = c.seq;
            let m = m.on(&c.board.decks[0]);
            send(&mut c, m)?;
            c.advance(c.now + 33_600)?;
            assert_eq!(c.seq, seq + u64::from(!late), "{:?}", m.op);
            assert_eq!(marker(&c, 0).is_some(), late);
            let prior = c.board;
            arrive(&mut c, key);
            assert!(marker(&c, 0).is_none());
            if late {
                // A recording plays the moves again, not the boards.
                let mut again = prior;
                let logged = c.journal.back().unwrap().event;
                again.apply(OWNER, logged.change)?;
                assert_eq!(again, logged.board);
            }
            c.advance(c.now + 4800)?;
            ends.push(c.board.decks[0]);
        }
        let [a, b] = ends[..] else { unreachable!() };
        assert!(
            (a.pos - b.pos).abs() < 0.001,
            "{:?} {} {}",
            m.op,
            a.pos,
            b.pos
        );
        assert_eq!(
            (a.loop_in, a.loop_out),
            (b.loop_in, b.loop_out),
            "{:?}",
            m.op
        );
        assert!(b.playing);
    }
    Ok(())
}

#[test]
fn another_beat_jump_adds_to_the_one_that_waits() -> Result<()> {
    let (mut c, key) = rolling()?;
    let beat = beat(c.board.decks[0].marks.bpm);
    for beats in [8., 8., -2.] {
        act(&mut c, OWNER, 0, Op::BeatJump, beats)?;
        c.advance(c.now + 4800)?;
    }
    let pos = c.board.decks[0].pos;
    assert_eq!(pos, 3. * 4800.);
    assert_eq!(marker(&c, 0).unwrap().at, pos + 14. * beat);
    arrive(&mut c, key);
    assert_eq!(c.board.decks[0].pos, pos + 14. * beat);
    // Back where it plays: nothing is left to wait for.
    has(&mut c, key, 40, false);
    act(&mut c, OWNER, 0, Op::BeatJump, 4.)?;
    assert!(marker(&c, 0).is_some());
    act(&mut c, OWNER, 0, Op::BeatJump, -4.)?;
    assert!(marker(&c, 0).is_none());
    assert_eq!(c.board.decks[0].pos, pos + 14. * beat);
    Ok(())
}

#[test]
fn linked_decks_jump_together_when_both_have_their_audio() -> Result<()> {
    let (mut c, a) = rolling()?;
    let b = select(&mut c, OWNER, 2, 72)?;
    publish(&mut c, b, 0..48)?;
    act(&mut c, OWNER, 2, Op::Play, 0.)?;
    has(&mut c, b, 20, false);
    let jump = Change::new(0, Op::BeatJump, 12.).on(&c.board.decks[0]);
    let jump = jump.paired(&c.board.decks[2]);
    send(&mut c, jump)?;
    assert!(marker(&c, 0).is_some() && marker(&c, 2).is_some());
    arrive(&mut c, a);
    assert_eq!(c.board.decks.map(|d| d.pos), [0.; DECKS]);
    arrive(&mut c, b);
    let at = 12. * beat(c.board.decks[0].marks.bpm);
    assert_eq!([c.board.decks[0].pos, c.board.decks[2].pos], [at; 2]);
    assert!(marker(&c, 0).is_none() && marker(&c, 2).is_none());
    // Stopping one of them ends it for both.
    for key in [a, b] {
        has(&mut c, key, 34, false);
    }
    send(&mut c, Change { value: 6., ..jump })?;
    act(&mut c, OWNER, 2, Op::Pause, 0.)?;
    assert!(marker(&c, 0).is_none());
    Ok(())
}

/// Deck 0 stands still at the start. Its cue is on page 24.
fn parked() -> Result<(Clock, Key)> {
    let (mut c, key) = rolling()?;
    act(&mut c, OWNER, 0, Op::Pause, 0.)?;
    c.board.decks[0].marks.cue = (24 * PAGE) as f64;
    Ok((c, key))
}

#[test]
fn a_held_preview_never_sounds_after_its_release() -> Result<()> {
    let cue = (24 * PAGE) as f64;
    for (press, release, pad) in [
        (Op::CueOn, Op::CueOff, 0.),
        (Op::Keyboard, Op::Keyboard, 5.),
    ] {
        let (mut c, key) = parked()?;
        act(&mut c, OWNER, 0, press, pad)?;
        c.advance(4800)?;
        act(&mut c, OWNER, 0, release, -pad)?;
        c.advance(9600)?;
        arrive(&mut c, key);
        let d = c.board.decks[0];
        assert!(!d.playing && !d.holding && d.pos == cue && d.starts == 1);
        // Still held when the audio comes, it starts at the cue.
        let (mut c, key) = parked()?;
        act(&mut c, OWNER, 0, press, pad)?;
        c.advance(4800)?;
        arrive(&mut c, key);
        assert!(c.board.decks[0].playing && c.board.decks[0].holding);
        assert_eq!(c.board.decks[0].pos, cue);
        act(&mut c, OWNER, 0, release, -pad)?;
        assert!(!c.board.decks[0].playing);
    }
    Ok(())
}

#[test]
fn return_to_cue_stops_the_sound_at_once() -> Result<()> {
    let (mut c, key) = rolling()?;
    c.board.decks[0].marks.cue = (24 * PAGE) as f64;
    act(&mut c, OWNER, 0, Op::ReturnCue, 0.)?;
    assert!(!c.board.decks[0].playing);
    // The controller sends this when the same button comes up.
    act(&mut c, OWNER, 0, Op::CueOff, 0.)?;
    c.advance(5 * u64::from(RATE))?;
    arrive(&mut c, key);
    let d = c.board.decks[0];
    assert!(!d.playing && d.pos == (24 * PAGE) as f64);
    Ok(())
}

#[test]
fn play_starts_a_stopped_deck_at_the_place_it_waits_for() -> Result<()> {
    let at = (24 * PAGE) as f64;
    for expired in [false, true] {
        let (mut c, key) = parked()?;
        act(&mut c, OWNER, 0, Op::Seek, at)?;
        act(&mut c, OWNER, 0, Op::Play, 0.)?;
        c.advance(if expired { 3 } else { 1 } * u64::from(RATE))?;
        arrive(&mut c, key);
        assert_eq!(c.board.decks[0].playing, !expired);
        if expired {
            act(&mut c, OWNER, 0, Op::Play, 0.)?;
        }
        assert!(c.board.decks[0].playing && c.board.decks[0].pos == at);
    }
    Ok(())
}

#[test]
fn a_quantized_play_survives_the_arrival_and_keeps_its_beat() -> Result<()> {
    let (mut c, key) = rolling()?;
    let other = select(&mut c, OWNER, 1, 73)?;
    publish(&mut c, other, 0..48)?;
    act(&mut c, OWNER, 1, Op::Seek, (24 * PAGE) as f64)?;
    act(&mut c, OWNER, 1, Op::Pause, 0.)?;
    has(&mut c, other, 20, false);
    act(&mut c, OWNER, 1, Op::Seek, (28 * PAGE) as f64)?;
    c.advance(4800)?;
    let mut play = Change::new(1, Op::Play, 0.).on(&c.board.decks[1]);
    play.next_beat = true;
    send(&mut c, play)?;
    c.advance(c.now + 4800)?;
    assert!(!c.board.decks[1].playing);
    arrive(&mut c, key);
    arrive(&mut c, other);
    // It starts with the audio, where the press would have taken it by now.
    c.advance(c.now + 4800)?;
    assert_eq!(c.board.decks[1].pos, 28. * PAGE as f64 + c.now as f64);
    Ok(())
}

fn synced_at_start() -> Result<Clock> {
    let (mut c, first) = rolling()?;
    arrive(&mut c, first);
    let second = select(&mut c, OWNER, 1, 72)?;
    publish(&mut c, second, 0..48)?;
    act(&mut c, OWNER, 1, Op::Sync, 1.)?;
    Ok(c)
}

#[test]
fn play_from_zero_waits_for_the_clock_instead_of_skipping_the_attack() -> Result<()> {
    for quantize in [false, true] {
        let mut c = synced_at_start()?;
        c.advance(6_000)?;
        let mut play = Change::new(1, Op::Play, 1.).on(&c.board.decks[1]);
        play.next_beat = quantize;
        let wait = c.board.press_delay(&play)?;
        assert!(wait > 0 && wait < u64::from(RATE));
        let lands = c.now + wait;
        let before = c.seq;
        send(&mut c, play)?;
        c.advance(lands - 1)?;
        assert!(!c.board.decks[1].playing);
        c.advance(lands)?;
        let d = c.board.decks[1];
        assert_eq!((c.seq, d.pos, d.starts), (before + 1, 0., 1));
        assert!(d.follows(1) && d.playing && !d.loose);
        assert_eq!(c.board.decks[0].pos, lands as f64);
    }
    Ok(())
}

#[test]
fn a_synced_hot_cue_at_zero_keeps_the_attack_in_the_room() -> Result<()> {
    let mut c = synced_at_start()?;
    act(&mut c, OWNER, 1, Op::Play, 0.)?;
    c.advance(6_000)?;
    let mut pad = Change::new(1, Op::Seek, 0.).on(&c.board.decks[1]);
    pad.hot_cue = true;
    let wait = c.board.hot_cue_delay(&pad)?;
    assert!(wait > 0);
    let lands = c.now + wait;
    let before = c.seq;
    send(&mut c, pad)?;
    c.advance(lands - 1)?;
    assert_eq!(c.seq, before);
    let mut expected = c.board;
    expected.advance(1);
    c.advance(lands)?;
    assert_eq!(c.seq, before + 1);
    assert_eq!(c.board.decks[0], expected.decks[0]);
    let d = c.board.decks[1];
    assert!(d.follows(1) && d.playing && d.pos < 1.001);
    Ok(())
}

#[test]
fn a_slip_return_waits_without_a_deadline() -> Result<()> {
    let (mut c, key) = rolling_to(8)?;
    act(&mut c, OWNER, 0, Op::Slip, 1.)?;
    act(&mut c, OWNER, 0, Op::Loop, 0.25)?;
    c.advance(10 * PAGE as u64)?;
    assert!(c.priority().iter().any(|n| n.page == 12 && n.urgent));
    act(&mut c, OWNER, 0, Op::ToggleLoop, 1.)?;
    assert!(c.board.decks[0].looping());
    c.advance(20 * PAGE as u64)?;
    arrive(&mut c, key);
    assert!(!c.board.decks[0].looping());
    assert_eq!(c.board.decks[0].pos, (20 * PAGE) as f64);
    Ok(())
}

#[test]
fn a_new_place_replaces_the_one_that_waits_even_if_nothing_moves() -> Result<()> {
    let (mut c, key) = parked()?;
    act(&mut c, OWNER, 0, Op::Seek, (24 * PAGE) as f64)?;
    act(&mut c, OWNER, 0, Op::Seek, 0.)?;
    arrive(&mut c, key);
    assert_eq!(c.board.decks[0].pos, 0.);
    Ok(())
}

#[test]
fn saved_cues_are_sent_before_the_rest_of_the_track() -> Result<()> {
    let (mut c, _) = rolling()?;
    c.cue_maps[0].1 = Some(DeckCues {
        saved: vec![
            (30 * PAGE, Some(0), None),
            (40 * PAGE, None, Some(44 * PAGE)),
        ],
        ..Default::default()
    });
    let wanted = c.priority();
    for page in (28..35).chain(38..45) {
        assert!(wanted.iter().any(|n| n.page == page && !n.urgent), "{page}");
    }
    Ok(())
}

#[test]
fn a_hand_back_on_the_platter_ends_its_waiting_release() -> Result<()> {
    let (mut c, key) = rolling_to(8)?;
    act(&mut c, OWNER, 0, Op::Slip, 1.)?;
    act(&mut c, OWNER, 0, Op::Touch, 1.)?;
    c.advance(10 * PAGE as u64)?;
    act(&mut c, OWNER, 0, Op::Touch, 0.)?;
    // A fader or a platter that still turns leaves the release alone.
    act(&mut c, OWNER, 0, Op::Fader, 0.5)?;
    act(&mut c, OWNER, 0, Op::Wheel, 100.)?;
    assert!(marker(&c, 0).is_some());
    act(&mut c, OWNER, 0, Op::Touch, 1.)?;
    assert!(marker(&c, 0).is_none());
    arrive(&mut c, key);
    assert!(c.board.decks[0].jog.touch && c.board.decks[0].pos < PAGE as f64);
    Ok(())
}

#[test]
fn another_deck_never_ends_a_waiting_jump() -> Result<()> {
    let (mut c, _) = rolling()?;
    let other = select(&mut c, OWNER, 1, 92)?;
    publish(&mut c, other, 0..48)?;
    act(&mut c, OWNER, 1, Op::Fader, 0.)?;
    act(&mut c, OWNER, 1, Op::Play, 0.)?;
    act(&mut c, OWNER, 1, Op::Sync, 1.)?;
    has(&mut c, other, 20, false);
    act(&mut c, OWNER, 1, Op::BeatJump, 12.)?;
    // The master is moved off its beat, then the fade changes the master.
    act(&mut c, OWNER, 0, Op::Seek, 1000.)?;
    assert!(marker(&c, 1).is_some());
    act(&mut c, OWNER, 1, Op::Fader, 1.)?;
    act(&mut c, OWNER, 0, Op::Fader, 0.)?;
    assert_eq!(c.board.tempo_master, Some(1));
    assert!(marker(&c, 1).is_some());
    let before = c.board.decks[1].pos;
    arrive(&mut c, other);
    let d = c.board.decks[1];
    let step = beat(d.marks.bpm);
    assert!((d.pos - before - 12. * step).abs() <= step / 2.);
    Ok(())
}

#[test]
fn jumps_add_up_to_a_place_even_at_the_end_of_the_track() -> Result<()> {
    let (mut c, key) = rolling_to(48)?;
    act(&mut c, OWNER, 0, Op::Seek, (47 * PAGE) as f64)?;
    let step = beat(c.board.decks[0].marks.bpm);
    let pages = c.participants.get_mut(&FRIEND).unwrap().has.get_mut(&key);
    pages.unwrap()[..40].fill(false);
    act(&mut c, OWNER, 0, Op::BeatJump, -20.)?;
    act(&mut c, OWNER, 0, Op::BeatJump, 4.)?;
    arrive(&mut c, key);
    assert_eq!(c.board.decks[0].pos, (47 * PAGE) as f64 - 16. * step);
    Ok(())
}

#[test]
fn a_jump_on_one_layer_goes_on_from_the_linked_jump() -> Result<()> {
    let (mut c, a) = rolling()?;
    let b = select(&mut c, OWNER, 2, 72)?;
    publish(&mut c, b, 0..48)?;
    act(&mut c, OWNER, 2, Op::Play, 0.)?;
    has(&mut c, b, 20, false);
    let step = beat(c.board.decks[0].marks.bpm);
    act(&mut c, OWNER, 2, Op::BeatJump, 10.)?;
    let jump = Change::new(0, Op::BeatJump, 12.).on(&c.board.decks[0]);
    let jump = jump.paired(&c.board.decks[2]);
    send(&mut c, jump)?;
    assert_eq!(marker(&c, 0).unwrap().at, 12. * step);
    assert_eq!(marker(&c, 2).unwrap().at, 22. * step);
    arrive(&mut c, a);
    arrive(&mut c, b);
    assert_eq!(c.board.decks[0].pos, 12. * step);
    assert_eq!(c.board.decks[2].pos, 22. * step);
    Ok(())
}

#[test]
fn a_loop_on_a_stopped_deck_is_set_at_the_place_it_waits_for() -> Result<()> {
    let at = (24 * PAGE) as f64;
    let (mut c, key) = parked()?;
    act(&mut c, OWNER, 0, Op::Seek, at)?;
    act(&mut c, OWNER, 0, Op::Loop, 1.)?;
    arrive(&mut c, key);
    let d = c.board.decks[0];
    assert!(d.looping() && d.pos == at && (d.loop_in..d.loop_out).contains(&at));
    Ok(())
}

/// 120 BPM follows the other DJ's 180. The fader's range stays at 6 percent.
#[test]
fn sync_and_its_fader_never_jump_in_a_room_however_far_the_tempos() -> Result<()> {
    let mut c = room();
    for (who, side) in [(OWNER, 0), (FRIEND, 1)] {
        let key = select(&mut c, who, side, 90 + side as u8)?;
        publish(&mut c, key, 0..48)?;
        act(&mut c, who, side, Op::Play, 0.)?;
    }
    act(&mut c, OWNER, 0, Op::Range, 100.)?;
    act(&mut c, OWNER, 0, Op::Pitch, 50.)?;
    act(&mut c, FRIEND, 1, Op::Sync, 1.)?;
    c.advance(PAGE as u64)?;
    assert_eq!((c.board.bpm(1), c.board.decks[1].range), (180., 6.));
    act(&mut c, FRIEND, 1, Op::Sync, 0.)?;
    assert_eq!(c.board.bpm(1), 180.);
    act(&mut c, FRIEND, 1, Op::Pitch, -1.)?;
    assert!((c.board.bpm(1) - 178.8).abs() < 1e-9);
    Ok(())
}

fn synced_pair(late: bool, pitch: f64) -> Result<(Clock, Key)> {
    let (mut c, key) = rolling_to(if late { 20 } else { 48 })?;
    let other = select(&mut c, OWNER, 1, 92)?;
    publish(&mut c, other, 0..48)?;
    act(&mut c, OWNER, 1, Op::Range, 100.)?;
    act(&mut c, OWNER, 1, Op::Pitch, pitch)?;
    act(&mut c, OWNER, 1, Op::Play, 0.)?;
    act(&mut c, OWNER, 1, Op::TempoMaster, 1.)?;
    act(&mut c, OWNER, 0, Op::Sync, 1.)?;
    assert_eq!(c.board.base_speed(0), 1.);
    c.advance(c.now + PAGE as u64 / 3)?;
    Ok((c, key))
}

fn synced_landing(late: bool, pitch: f64, count: f64, m: Change) -> Result<Deck> {
    let (mut c, key) = synced_pair(late, pitch)?;
    let m = m.on(&c.board.decks[0]);
    send(&mut c, m)?;
    assert_eq!(marker(&c, 0).is_some(), late);
    c.advance(c.now + 14_400)?;
    act(&mut c, OWNER, 1, Op::Pitch, pitch * 0.98)?;
    assert_eq!(c.board.bpm(0), c.board.bpm(1) * count);
    c.advance(c.now + 14_400)?;
    arrive(&mut c, key);
    assert!(marker(&c, 0).is_none());
    c.advance(c.now + 4800)?;
    assert!(c.board.decks[0].sync && c.board.decks[0].playing);
    Ok(c.board.decks[0])
}

/// 120 BPM under 240 and over 60: a waiting move runs at the deck's own speed
/// and lands on the beat, also when the leader's tempo changes meanwhile.
#[test]
fn a_deck_at_half_or_double_tempo_lands_where_it_would_have_been() -> Result<()> {
    let page = PAGE as f64;
    let mut saved = Change::new(0, Op::CueLoop, 24. * page);
    saved.loop_end = Some(28 * PAGE as u64);
    for (pitch, count) in [(100., 0.5), (-50., 2.)] {
        for m in [
            Change::new(0, Op::BeatJump, 13.),
            Change::new(0, Op::Jump, 3.),
            Change::new(0, Op::Seek, 24. * page + 5000.),
            saved,
        ] {
            let mut ends = vec![];
            for late in [false, true] {
                ends.push(synced_landing(late, pitch, count, m)?);
            }
            let [a, b] = ends[..] else { unreachable!() };
            assert!(
                (a.pos - b.pos).abs() < 0.001 && a.loop_in == b.loop_in,
                "{:?} at {pitch}: {} {}",
                m.op,
                a.pos,
                b.pos
            );
        }
    }
    Ok(())
}

#[test]
fn autoplay_waits_for_the_first_audio_and_never_joins_what_plays() -> Result<()> {
    for taken in [false, true] {
        let mut c = room();
        let other = select(&mut c, FRIEND, 1, 72)?;
        publish(&mut c, other, 0..48)?;
        let key = select_at(&mut c, OWNER, 0, 71, 20 * PAGE)?;
        publish(&mut c, key, 0..48)?;
        c.participants
            .get_mut(&FRIEND)
            .unwrap()
            .has
            .get_mut(&key)
            .unwrap()[..12]
            .fill(false);
        act(&mut c, OWNER, 0, Op::Fader, 0.)?;
        c.board.decks[0].solo_fader = Some(SoloFader::Waiting);
        act(&mut c, OWNER, 0, Op::Seek, 0.)?;
        let mut play = Change::new(0, Op::Play, 0.).on(&c.board.decks[0]);
        play.play_if_idle = true;
        play.solo_fader = true;
        send(&mut c, play)?;
        assert!(!c.board.decks[0].playing, "its audio is still coming");
        if taken {
            act(&mut c, FRIEND, 1, Op::Play, 0.)?;
        }
        arrive(&mut c, key);
        let d = c.board.decks[0];
        assert_eq!((d.playing, d.fader == 1.), (!taken, !taken));
        if !taken {
            assert_eq!(d.pos, 0.);
        }
    }
    Ok(())
}
