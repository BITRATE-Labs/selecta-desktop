use super::*;
#[path = "health_tests.rs"]
mod health_tests;
#[path = "load_tests.rs"]
mod load_tests;
#[path = "playing_seek_tests.rs"]
mod playing_seek_tests;
#[path = "press_tests.rs"]
mod press_tests;
#[path = "start_tests.rs"]
mod start_tests;
#[path = "studio_tests.rs"]
mod studio_tests;
#[path = "test_guests.rs"]
mod test_guests;
#[path = "test_room.rs"]
mod test_room;
#[path = "transport_tests.rs"]
mod transport_tests;
#[path = "waveform_tests.rs"]
mod waveform_tests;
use test_room::*;

const OWNER: Actor = Actor::Dj(1);
const FRIEND: Actor = Actor::Dj(2);
#[test]
fn cue_maps_belong_to_the_selection_even_when_audio_is_cached() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 41)?;
    select(&mut c, FRIEND, 1, 41)?;
    publish(&mut c, key, 0..12)?;
    let publish = |rev| Manage::DeckCues {
        side: 1,
        id: Id([41; 32]),
        rev,
        points: DeckCues {
            grid_origin: Some(GridOrigin::Provider),
            phrases: None,
            primary_drop: None,
            saved: vec![(100, Some(1), None)],
        },
    };
    let rev = c.board.decks[1].rev;
    assert!(c.manage(OWNER, publish(rev)).is_err());
    assert!(c.manage(FRIEND, publish(rev + 1)).is_err());
    let mut invalid = publish(rev);
    if let Manage::DeckCues { points, .. } = &mut invalid {
        points.saved[0].0 = 48 * PAGE;
    }
    assert!(c.manage(FRIEND, invalid).is_err());
    c.manage(FRIEND, publish(rev))?;
    assert!(c.loading(0).unwrap().deck_cues.is_none());
    let report = c.loading(1).unwrap();
    assert_eq!(report.cue_source, Some(FRIEND));
    assert_eq!(report.deck_cues.unwrap().saved[0].1, Some(1));
    select(&mut c, FRIEND, 1, 42)?;
    assert!(c.loading(1).unwrap().deck_cues.is_none());
    assert!(c.manage(FRIEND, publish(rev)).is_err());
    Ok(())
}

#[test]
fn loader_stays_with_each_selection_when_audio_is_shared() -> Result<()> {
    let mut c = room();
    c.participants.get_mut(&OWNER).unwrap().person.name = "Ada".into();
    c.participants.get_mut(&FRIEND).unwrap().person.name = "Bea".into();
    let key = select(&mut c, OWNER, 0, 41)?;
    assert_eq!(select(&mut c, FRIEND, 1, 41)?, key);
    assert_eq!(c.loading(1).unwrap().source, OWNER);
    act(&mut c, OWNER, 0, Op::Release, 0.)?;
    act(&mut c, FRIEND, 0, Op::Claim, 0.)?;
    let first = serde_json::to_value(c.loading(0))?;
    let second = serde_json::to_value(c.loading(1))?;
    assert_eq!(first["loaded_by"], "Ada");
    assert_eq!(second["loaded_by"], "Bea");
    Ok(())
}
#[test]
fn two_suppliers_can_leave_at_different_transfer_states() -> Result<()> {
    let (mut c, pending) = two_suppliers()?;
    c.depart(OWNER);
    let view = c.loading(0).unwrap();
    assert!(view.incomplete && !view.failed && !view.waiting);
    assert_eq!(view.available, [0, 12 * PAGE]);
    assert!(c.loading(2).unwrap().failed);
    assert!(c.cache[&pending].failed);
    assert!(c.board.decks[0].playing && c.board.decks[0].offered);
    act(&mut c, FRIEND, 0, Op::Claim, 0.)?;
    for n in 1..=11 {
        c.advance((n * PAGE) as u64)?
    }
    assert!(!c.board.decks[0].playing);
    assert!(c.board.decks[1].playing);
    assert_eq!(c.board.decks[1].pos, (11 * PAGE) as f64);
    assert!(act(&mut c, FRIEND, 0, Op::Seek, (30 * PAGE) as f64).is_err());
    assert!(c.waiting(0).is_none());
    act(&mut c, FRIEND, 0, Op::Seek, (4 * PAGE) as f64)?;
    c.apply_ready();
    act(&mut c, FRIEND, 0, Op::Play, 0.)?;
    assert!(c.board.decks[0].playing);
    c.depart(FRIEND);
    assert!(!c.loading(1).unwrap().incomplete);
    Ok(())
}
// Found in review: a browser DJ closed the page with a track half shared. The
// deck stopped where the audio ends, and from then on nobody could join.
#[test]
fn a_half_shared_track_left_behind_keeps_nobody_out() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 41)?;
    publish(&mut c, key, 0..12)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    let guest = Actor::Dj(3);
    let (port, _sent) = Port::queued(false, Build::default(), 0)?;
    let mut peer = Peer::default();
    peer.person.role = guest;
    peer.person.connected = true;
    peer.ports.control = Some(port);
    peer.has
        .insert(key, (0..48).map(|page| page < 12).collect());
    c.participants.insert(guest, peer);
    for n in 1..=11 {
        c.advance((n * PAGE) as u64)?
    }
    assert!(!c.board.decks[0].playing);
    c.admit();
    assert!(!c.participants[&guest].joining, "the rest can still come");
    c.depart(OWNER);
    c.admit();
    assert!(c.participants[&guest].joining);
    Ok(())
}
#[test]
fn revised_edit_and_seek_preempt_stale_audio_without_arming_play() -> Result<()> {
    let mut c = room();
    let stale = select(&mut c, OWNER, 0, 50)?;
    let current = select(&mut c, OWNER, 0, 51)?;
    assert_ne!(stale, current);
    assert!(!c.cache.contains_key(&stale));
    c.publish(
        OWNER,
        Spec {
            key: stale,
            id: Id([50; 32]),
            frames: 24 * PAGE,
            peaks: vec![],
            audio: None,
            grid: None,
            match_gain: None,
        },
    )?;
    act(&mut c, OWNER, 0, Op::Seek, 24. * PAGE as f64)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    act(&mut c, OWNER, 0, Op::Pause, 0.)?;
    publish(&mut c, current, 22..29)?;
    let d = c.board.decks[0];
    assert!(d.ready() && !d.playing);
    assert_eq!(d.pos, 24. * PAGE as f64);
    assert_eq!(d.id, Id([51; 32]));
    assert_eq!(c.loading(0).unwrap().available, [22 * PAGE, 29 * PAGE]);
    assert_eq!(c.priority()[0].page, 24);
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    let duplicate = c.participants[&OWNER].ticket;
    c.command(
        OWNER,
        Msg::Action {
            ticket: duplicate,
            m: Box::new(Change::new(0, Op::Play, 0.).on(&d)),
            card: None,
        },
    )?;
    assert_eq!(c.board.decks[0].starts, 1);
    // A second press on a button that has not changed yet.
    let before = c.seq;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    assert_eq!((c.board.decks[0].starts, c.seq), (1, before));
    Ok(())
}

#[test]
fn friend_fader_key_is_scheduled_once_and_records_absolute_levels() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, FRIEND, 1, 77)?;
    publish(&mut c, key, 0..12)?;
    act(&mut c, FRIEND, 1, Op::Play, 0.)?;
    for value in [1., 0., 1.] {
        c.advance(c.now + 960)?;
        let at = c.now + c.board.next_beat_delay();
        assert!(at > c.now);
        let mut m = Change::new(1, Op::ToggleFader, 0.).on(&c.board.decks[1]);
        m.next_beat = true;
        let ticket = c.participants[&FRIEND].ticket + 1;
        for _ in 0..2 {
            c.command(
                FRIEND,
                Msg::Action {
                    ticket,
                    m: Box::new(m),
                    card: None,
                },
            )?;
        }
        assert_eq!(c.future.len(), 1);
        c.advance(at - 1)?;
        assert_ne!(c.board.decks[1].fader, value);
        let before = c.seq;
        c.advance(at)?;
        assert_eq!(c.seq, before + 1);
        assert_eq!(c.board.decks[1].fader, value);
        let logged = &c.journal.back().unwrap().event;
        assert_eq!(logged.at, at);
        assert_eq!(logged.change.op, Op::Fader);
        assert_eq!(logged.change.value, value as f64);
        assert!(logged.change.next_beat);
    }
    Ok(())
}

#[test]
fn changing_a_stopped_position_cancels_a_pending_beat_start() -> Result<()> {
    let mut c = room();
    for (i, actor) in [OWNER, FRIEND].into_iter().enumerate() {
        let k = select(&mut c, actor, i, 101 + i as u8)?;
        publish(&mut c, k, 0..12)?;
    }
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    c.advance(9_600)?;
    let beat = c.now + c.board.next_beat_delay();
    let mut m = Change::new(1, Op::Play, 0.).on(&c.board.decks[1]);
    m.next_beat = true;
    let play = |c: &mut Clock| {
        let ticket = c.participants[&FRIEND].ticket + 1;
        c.command(
            FRIEND,
            Msg::Action {
                ticket,
                m: Box::new(m),
                card: None,
            },
        )
    };
    play(&mut c)?;
    assert_eq!(c.future.len(), 1);
    act(&mut c, FRIEND, 1, Op::Seek, PAGE as f64)?;
    assert!(c.future.is_empty());
    c.apply_ready();
    c.advance(beat)?;
    assert!(c.board.decks[0].playing);
    assert_eq!(c.board.decks[1].pos, PAGE as f64);
    assert_eq!(c.board.decks[1].starts, 0);
    play(&mut c)?;
    assert_eq!(c.board.decks[1].starts, 1);
    Ok(())
}

#[test]
fn a_seek_preempts_spare_traffic_during_the_large_room_cooldown() -> Result<()> {
    assert_eq!(spare_period(2), 0);
    assert_eq!(spare_period(4), 0);
    assert_eq!(spare_period(8), 384);
    assert_eq!(spare_period(20), 1536);
    assert_eq!(spare_period(usize::MAX), 1920);
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 80)?;
    publish(&mut c, key, 0..20)?;
    let friend = c.participants.get_mut(&FRIEND).unwrap();
    friend.next_spare = c.now + spare_period(20);
    friend.has.get_mut(&key).unwrap()[12] = false;
    // Page 12 is inside the wide prepare region but outside the ready range.
    c.distribute()?;
    assert!(!c.participants[&FRIEND].receiving.contains(&(key, 12)));
    act(&mut c, OWNER, 0, Op::Seek, (PAGE * 12) as f64)?;
    c.distribute()?;
    assert!(c.participants[&FRIEND].receiving.contains(&(key, 12)));
    assert!(!c.board.decks[0].playing);
    assert!(!c.ready_at(key, 12 * PAGE));
    Ok(())
}

// Pages share the path with the clock's pulses. While a DJ's answers are
// late, only the pages near a playhead still go to it and come from it.
#[test]
fn late_timing_holds_background_pages_and_never_urgent_ones() -> Result<()> {
    let (mut c, key) = spare_queue()?;
    answer(&mut c, 30);
    assert!(!sent(&mut c).is_empty(), "background pages on a good path");
    answer(&mut c, 250);
    assert_eq!(sent(&mut c), [0; 0], "a late answer holds them");
    // A new playhead's pages still go.
    let has = c.participants.get_mut(&FRIEND).unwrap().has.get_mut(&key);
    has.unwrap()[..5].fill(false);
    let urgent = sent(&mut c);
    assert!(!urgent.is_empty() && urgent.iter().all(|j| *j < 5));
    let has = c.participants.get_mut(&FRIEND).unwrap().has.get_mut(&key);
    has.unwrap()[..5].fill(true);
    answer(&mut c, 30);
    assert!(!sent(&mut c).is_empty(), "they go on once it is in time");
    // No answer at all is late too, before the next one arrives.
    c.now += PING + 20 * 48;
    assert!(!sent(&mut c).is_empty());
    c.now += 50 * 48;
    assert_eq!(sent(&mut c), [0; 0], "an overdue answer holds them");
    // A path that stays longer becomes the usual one within ten seconds.
    for _ in 0..100 {
        answer(&mut c, 250);
    }
    assert!(!sent(&mut c).is_empty(), "never held for good");
    // The supplier's own late answers hold background requests to it.
    for page in &mut c.cache.get_mut(&key).unwrap().pages[20..] {
        *page = None;
    }
    c.command(OWNER, Msg::Pong(c.now))?;
    c.now += 1000 * 48;
    c.distribute()?;
    c.fill_spare(0);
    assert_eq!(c.participants[&OWNER].issued.len(), 0);
    answer(&mut c, 0);
    c.fill_spare(0);
    assert_ne!(c.participants[&OWNER].issued.len(), 0);
    Ok(())
}

// Nobody else hears that one DJ's computer is late. It has a gap and catches
// up. The supplier's own pages still have to reach the clock.
#[test]
fn a_dj_who_runs_out_of_pages_never_stops_the_deck_for_the_others() -> Result<()> {
    for (source, stops) in [(OWNER, false), (FRIEND, true)] {
        let mut c = room();
        let key = select(&mut c, source, 0, 9)?;
        publish(&mut c, key, 0..5)?;
        act(&mut c, source, 0, Op::Play, 0.)?;
        let mut mail = Mail::new();
        let mut has = false;
        for ms in (0..8000).step_by(20) {
            // Bea's link is down for almost five seconds.
            let down = (200..5000).contains(&ms);
            deliver(&mut c, &mut mail, 100, down)?;
            c.advance(c.now + 960)?;
            let page = c.board.decks[0].pos as usize / PAGE;
            has = c.participants[&FRIEND].has(key, page);
            assert!(!(ms == 4900 && has), "the simulation never ran out");
        }
        assert_eq!(c.board.decks[0].playing, !stops);
        if !stops {
            assert_eq!(c.board.decks[0].pos, c.now as f64);
            assert!(has, "Bea has the music again");
        }
    }
    Ok(())
}

// A DJ who runs out of pages hears a gap, and one who supplies them stops the
// deck. A late DJ must still hold enough of a playing deck to outlast a stall, as
// its receiver and as its supplier.
#[test]
fn a_late_dj_keeps_a_playing_deck_through_a_two_second_stall() -> Result<()> {
    for source in [OWNER, FRIEND] {
        let mut c = room();
        late(&mut c)?;
        // The same track also waits on a stopped deck.
        let key = select(&mut c, source, 0, 9)?;
        select(&mut c, source, 1, 9)?;
        publish(&mut c, key, 0..5)?;
        act(&mut c, source, 1, Op::Play, 0.)?;
        assert!(c.board.decks[1].playing);
        let mut mail = Mail::new();
        for ms in (0..5000).step_by(20) {
            let down = ms >= 3000;
            if ms % 500 == 0 && !down {
                c.command(FRIEND, Msg::Pong(c.now - 250 * 48))?;
            }
            deliver(&mut c, &mut mail, 250, down)?;
            if ms == 3000 {
                let far = c.cache[&key].loaded(40) && c.participants[&FRIEND].has(key, 40);
                assert!(!far, "the rest of the track still waits");
            }
            c.advance(c.now + 960)?;
            assert!(c.board.decks[1].playing, "paused at {ms} ms");
        }
    }
    Ok(())
}

// Nobody can strike a pad until everyone has all of it.
#[test]
fn late_timing_does_not_hold_a_pad() -> Result<()> {
    for source in [OWNER, FRIEND] {
        let mut c = room();
        late(&mut c)?;
        let cut = SampleCut {
            source: Id([45; 32]),
            start: 0,
            end: 48 * PAGE as u32,
        };
        c.command(
            source,
            Msg::Assign {
                ticket: 1,
                index: 0,
                previous: None,
                sample: Some((cut, "Phrase".into())),
            },
        )?;
        let key = c.samples[0].key;
        publish(&mut c, key, 0..0)?;
        let mut mail = Mail::new();
        for _ in 0..100 {
            deliver(&mut c, &mut mail, 0, false)?;
        }
        assert!(c.room_pads()[0].ready);
    }
    Ok(())
}

#[test]
fn distinct_background_pages_leave_credits_for_a_new_seek() -> Result<()> {
    let mut clock = room();
    let key = select(&mut clock, OWNER, 0, 75)?;
    publish(&mut clock, key, 0..20)?;
    clock.distribute()?;
    clock.now += u64::from(RATE);
    for _ in 0..media::DEPTH {
        clock.fill_spare(0);
        clock.now += FILL_INTERVAL;
    }
    let in_flight = &clock.participants[&OWNER].issued;
    assert_eq!(in_flight.len(), SPARE_WINDOW);
    assert!((20..20 + SPARE_WINDOW).all(|j| in_flight.contains(&(key, j))));
    act(&mut clock, OWNER, 0, Op::Seek, (PAGE * 40) as f64)?;
    clock.distribute()?;
    let in_flight = &clock.participants[&OWNER].issued;
    assert_eq!(in_flight.len(), media::DEPTH);
    assert!(in_flight.contains(&(key, 40)));
    assert!(!clock.board.decks[0].playing);
    Ok(())
}

#[test]
fn a_blocked_sample_needs_a_new_press_and_the_exact_cut() -> Result<()> {
    let mut c = room();
    c.turn.timing.leader = Some(OWNER);
    let cut = SampleCut {
        source: Id([45; 32]),
        start: 100,
        end: 100 + 48 * PAGE as u32,
    };
    let offer = |ticket| Msg::Assign {
        ticket,
        index: 15,
        previous: None,
        sample: Some((cut, "Short phrase".into())),
    };
    c.command(OWNER, offer(1))?;
    let key = c.samples[0].key;
    assert!(c.describe_audio().is_err());
    let mut m = Change::new(0, Op::Sample, 16.);
    m.cut = Some(cut);
    let strike = |m, ticket| Msg::Action {
        ticket,
        m: Box::new(m),
        card: None,
    };
    assert!(c.command(OWNER, strike(m, 2)).is_err());
    assert_eq!(c.board.sampler.mask, 0);
    publish(&mut c, key, 0..48)?;
    assert!(c.room_pads()[0].ready);
    assert_eq!(c.describe_audio()?.len(), 1);
    assert!(c.command(OWNER, offer(3)).is_err());
    c.command(OWNER, strike(m, 2))?;
    assert_eq!(c.board.sampler.mask, 0);
    assert!(
        c.command(OWNER, strike(Change { cut: None, ..m }, 4))
            .is_err()
    );
    assert!(
        c.command(
            OWNER,
            strike(
                Change {
                    cut: Some(SampleCut { start: 0, ..cut }),
                    ..m
                },
                5
            )
        )
        .is_err()
    );
    c.command(OWNER, strike(m, 6))?;
    assert_eq!(c.board.sampler.mask, 1 << 15);
    let seq = c.seq;
    c.command(OWNER, strike(m, 6))?;
    assert_eq!(c.seq, seq);
    let clear = |ticket| Msg::Assign {
        ticket,
        index: 15,
        previous: Some(key),
        sample: None,
    };
    assert!(c.command(OWNER, clear(7)).is_err());
    act(&mut c, OWNER, 0, Op::Sample, -16.)?;
    c.command(OWNER, clear(9))?;
    assert!(!c.cache.contains_key(&key));
    assert!(c.command(OWNER, strike(m, 10)).is_err());
    assert_eq!(c.board.sampler.mask, 0);
    Ok(())
}
#[test]
fn spare_transfer_fills_the_predicted_stem_context_before_the_background_sweep() {
    let n = 200 * PAGE;
    let mut hints = [None; 8];
    hints[0] = Some(132 * PAGE);
    let pages: Vec<_> = spare_pages(n, 0, Marks::default(), hints, Regions::default()).collect();
    let background = pages.iter().position(|&p| p == 60).unwrap();
    assert_eq!(pages[0], 0);
    // Pages 120 through 143 form chunk 5, with 0.9s of context either side.
    assert!((116..148).all(|p| pages[..background].contains(&p)));
    assert!((0..200).all(|p| pages.contains(&p)));
    assert!(pages.iter().all(|&p| p < 200));
}
#[test]
fn reports_disjoint_audio_without_marking_gaps_ready() {
    let (count, ranges) = media::coverage(9 * PAGE + 7, |i| matches!(i, 0..=2 | 7..=9));
    assert_eq!(count, 6);
    assert_eq!(ranges, [[0, 3 * PAGE], [7 * PAGE, 9 * PAGE + 7]]);
    let (count, ranges) = media::coverage(300 * PAGE, |i| i % 2 == 1);
    assert_eq!(count, 150);
    assert_eq!(ranges.len(), 64);
    assert!(ranges.iter().all(|[a, b]| b - a == PAGE));
}
#[test]
fn predictors_never_claim_urgent_credits_or_jump_the_playing_guard() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 63)?;
    publish(&mut c, key, 0..8)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    c.hints[0][0] = Some(35 * PAGE);
    let needs = c.priority();
    assert_eq!(needs[0].page, 0);
    assert!(needs[0].urgent);
    assert!(needs.iter().any(|n| n.page == 35 && !n.urgent));
    assert!(needs.iter().any(|n| n.page == 34 && !n.urgent));
    assert!(needs.iter().any(|n| n.page == 39 && !n.urgent));
    Ok(())
}
#[test]
fn predictions_rotate_by_rank_and_only_stable_landmarks_expand_to_stems() -> Result<()> {
    let mut c = room();
    let mut keys = Vec::new();
    for (side, source) in [OWNER, FRIEND].into_iter().enumerate() {
        let key = select(&mut c, source, side, 11 + side as u8)?;
        publish(&mut c, key, 0..8)?;
        keys.push(key);
        let d = &mut c.board.decks[side];
        d.starts = 1;
        let (id, rev) = (d.id, d.rev);
        c.command(
            source,
            Msg::BufferHints {
                side,
                id,
                rev,
                regions: BufferRegions::default(),
                positions: [
                    Some(24 * PAGE),
                    Some(38 * PAGE),
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                ],
            },
        )?;
        assert_eq!(c.stem_hints(side), [None; 8]);
    }
    for first in [0, 1] {
        c.rotation = first;
        let needs = c.priority();
        let rank = |deck: usize, page| {
            needs
                .iter()
                .position(|n| n.key == keys[deck] && n.page == page)
                .unwrap()
        };
        assert!(rank(first, 24) < rank(1 - first, 24));
        assert!(rank(1 - first, 24) < rank(first, 38));
        assert!(rank(first, 24) < rank(first, 22));
        assert!(
            needs
                .iter()
                .filter(|n| n.page >= 22)
                .all(|n| n.spare && !n.urgent)
        );
    }
    c.now += u64::from(RATE);
    assert_eq!(c.stem_hints(0)[0], Some(24 * PAGE));
    let d = c.board.decks[0];
    let update = || Msg::BufferHints {
        side: 0,
        id: d.id,
        rev: d.rev,
        regions: BufferRegions::default(),
        positions: [
            Some(38 * PAGE),
            Some(25 * PAGE),
            None,
            None,
            None,
            None,
            None,
            None,
        ],
    };
    c.command(OWNER, update())?;
    assert_eq!(c.stem_hints(0)[..2], [Some(38 * PAGE), None]);
    c.now += u64::from(RATE) / 2;
    c.command(OWNER, update())?;
    c.now += u64::from(RATE) / 2;
    assert_eq!(c.stem_hints(0)[1], Some(25 * PAGE));
    Ok(())
}

#[test]
fn a_listener_without_the_audio_never_holds_up_a_deck() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 60)?;
    publish(&mut c, key, 0..48)?;
    // A browser that has nothing yet, live in the room.
    let listener = Actor::Dj(3);
    c.participants.insert(
        listener,
        Peer {
            person: Person {
                role: listener,
                live: true,
                connected: true,
                access: Access::Listener,
                ..Default::default()
            },
            ..Default::default()
        },
    );
    assert!(c.ready_at(key, 0));
    assert!(c.loading(0).unwrap().waiting_on.is_empty());
    assert_eq!(c.loading(0).unwrap().available_ranges, [[0, 48 * PAGE]]);
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    for n in 1..=8 {
        c.advance((n * PAGE) as u64)?
    }
    assert!(c.board.decks[0].playing, "A listener paused the deck");
    // A DJ without the audio still holds it up.
    c.participants.get_mut(&listener).unwrap().person.access = Access::Member;
    assert!(!c.ready_at(key, 0));
    assert!(c.loading(0).unwrap().available_ranges.is_empty());
    Ok(())
}

#[test]
fn studio_requires_all_live_clients_and_matching_regions() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 5)?;
    publish(&mut c, key, 0..48)?;
    c.distribute()?;
    let d = c.board.decks[0];
    assert!(d.ready());
    let report = |stamp| studio_report(&d, stamp);
    c.command(OWNER, report(6))?;
    c.refresh_studio()?;
    assert!(c.board.decks[0].detail.is_none());
    c.command(FRIEND, report(8))?;
    c.refresh_studio()?;
    assert!(c.board.decks[0].detail.is_none());
    c.command(FRIEND, report(6))?;
    c.refresh_studio()?;
    assert_eq!(
        c.board.decks[0].detail,
        Some(detail::Span { from: 0, until: 2 })
    );
    assert_eq!(c.board.decks[0].owner, d.owner);
    let seq = c.seq;
    c.refresh_studio()?;
    assert_eq!(c.seq, seq);
    let history = c.journal.back().unwrap().instant_history();
    assert!(history.event.board.decks[0].detail.is_none());
    assert!(history.event.change.detail.is_none());
    assert!(
        c.journal.back().unwrap().event.board.decks[0]
            .detail
            .is_some()
    );
    let guest = Actor::Dj(3);
    c.participants.insert(
        guest,
        Peer {
            person: Person {
                role: guest,
                connected: true,
                ..Default::default()
            },
            ..Default::default()
        },
    );
    c.refresh_studio()?;
    assert!(c.board.decks[0].detail.is_none());
    c.participants.remove(&guest);
    c.refresh_studio()?;
    assert!(c.board.decks[0].detail.is_some());
    c.participants.get_mut(&FRIEND).unwrap().studio[0] = None;
    c.refresh_studio()?;
    assert!(c.board.decks[0].detail.is_none());
    Ok(())
}
#[test]
fn buffer_hints_belong_to_one_current_deck_and_supplier() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 5)?;
    publish(&mut c, key, 0..7)?;
    let d = c.board.decks[0];
    let hints = |rev| Msg::BufferHints {
        side: 0,
        id: d.id,
        rev,
        regions: BufferRegions::default(),
        positions: [Some(PAGE * 36); 8],
    };
    c.command(FRIEND, hints(d.rev))?;
    c.command(OWNER, hints(d.rev + 1))?;
    assert_eq!(c.hints[0], [None; 8]);
    c.command(OWNER, hints(d.rev))?;
    assert_eq!(c.hints[0][0], Some(PAGE * 36));
    select(&mut c, OWNER, 0, 6)?;
    assert_eq!(c.hints[0], [None; 8]);
    Ok(())
}

#[test]
fn hover_uses_spare_credits_and_expires_even_without_a_leave_packet() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 70)?;
    publish(&mut c, key, 0..8)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    let d = c.board.decks[0];
    let hover = |rev| Msg::BufferHints {
        side: 0,
        id: d.id,
        rev,
        positions: [None; 8],
        regions: BufferRegions {
            hover: Some(39 * PAGE),
            first_drop: None,
        },
    };
    let rank = |clock: &Clock| {
        clock
            .priority()
            .iter()
            .position(|n| n.key == key && n.page == 39)
    };
    c.settings.open_control = false;
    c.command(FRIEND, hover(d.rev))?;
    c.command(OWNER, hover(d.rev + 1))?;
    assert_eq!(rank(&c), None);
    c.command(OWNER, hover(d.rev))?;
    let needs = c.priority();
    let i = rank(&c).unwrap();
    assert!(needs[i].spare && !needs[i].urgent);
    assert!(needs[..i].iter().any(|n| n.page == 16 && !n.spare));
    assert_eq!(c.board.decks[0], d);
    assert!(c.waiting(0).is_none());
    c.now += u64::from(RATE);
    assert_eq!(c.stem_hints(0), [None; 8]);
    c.command(OWNER, hover(d.rev))?;
    c.now += u64::from(RATE);
    assert!(rank(&c).is_some(), "same-page renewal");
    c.participants.get_mut(&OWNER).unwrap().person.connected = false;
    assert_eq!(rank(&c), None);
    c.participants.get_mut(&OWNER).unwrap().person.connected = true;
    c.now += u64::from(RATE);
    assert_eq!(rank(&c), None);
    Ok(())
}

#[test]
fn hover_follows_deck_permission_without_replacing_the_suppliers_cues() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 88)?;
    publish(&mut c, key, 0..8)?;
    let d = c.board.decks[0];
    let hint = |at: usize, rev| Msg::BufferHints {
        side: 0,
        id: d.id,
        rev,
        positions: [Some(at * PAGE); 8],
        regions: BufferRegions {
            hover: Some(at * PAGE),
            first_drop: None,
        },
    };
    let targets = |c: &Clock| {
        c.active_regions(0, &c.cache[&key])
            .landings(None)
            .take(2)
            .collect::<Vec<_>>()
    };
    c.settings.open_control = true;
    c.command(OWNER, hint(23, d.rev))?;
    c.command(FRIEND, hint(40, d.rev + 1))?;
    assert!(!targets(&c).contains(&(40 * PAGE)));
    c.command(FRIEND, hint(40, d.rev))?;
    assert_eq!(targets(&c), [23 * PAGE, 40 * PAGE]);
    assert_eq!(c.hints[0][0], Some(23 * PAGE));
    c.command(OWNER, hint(24, d.rev))?;
    assert_eq!(targets(&c), [24 * PAGE, 40 * PAGE]);
    c.settings.open_control = false;
    assert!(!targets(&c).contains(&(40 * PAGE)));
    c.board.decks[0].owner = Some(FRIEND);
    c.command(FRIEND, hint(44, d.rev))?;
    assert!(targets(&c).contains(&(44 * PAGE)));
    c.participants.get_mut(&FRIEND).unwrap().person.access = Access::Listener;
    assert!(!targets(&c).contains(&(44 * PAGE)));
    c.participants.get_mut(&FRIEND).unwrap().person.access = Access::Member;
    c.command(FRIEND, hint(47, d.rev))?;
    c.participants.get_mut(&FRIEND).unwrap().person.connected = false;
    assert!(!targets(&c).contains(&(47 * PAGE)));
    c.now += 2 * u64::from(RATE);
    c.participants.get_mut(&FRIEND).unwrap().person.connected = true;
    assert!(targets(&c).is_empty());
    Ok(())
}

#[test]
fn prefetch_regions_remain_optional_on_the_wire() -> Result<()> {
    let packet = Msg::BufferHints {
        side: 0,
        id: Id([2; 32]),
        rev: 1,
        positions: [None; 8],
        regions: BufferRegions::default(),
    };
    let json = serde_json::to_value(packet)?;
    assert!(json["BufferHints"].get("regions").is_none());
    let Msg::BufferHints { regions, .. } = serde_json::from_value(json)? else {
        unreachable!()
    };
    assert_eq!(regions, BufferRegions::default());
    Ok(())
}

#[test]
fn ejecting_frees_the_deck_and_its_audio_for_the_room() {
    let mut c = room();
    let key = select(&mut c, OWNER, 1, 7).unwrap();
    let change = Change::new(1, Op::Unload, 0.).on(&c.board.decks[1]);
    let eject = |ticket| Msg::Action {
        ticket,
        m: Box::new(change),
        card: None,
    };
    assert!(c.command(FRIEND, eject(5)).is_err());
    assert_eq!(c.tracks[1], Some(key), "a refused eject changes nothing");
    c.command(OWNER, eject(6)).unwrap();
    assert!(c.tracks[1].is_none() && !c.cache.contains_key(&key));
    assert_eq!(c.board.decks[1].owner, None);
    // The others get the emptied board in the ordinary commit.
    let sent = c.journal.back().unwrap();
    assert!(sent.slots[1].is_none() && sent.event.board == c.board);
    select(&mut c, FRIEND, 1, 8).unwrap();
}

#[test]
fn shared_load_requires_matching_consent_and_keeps_requester_in_control() {
    let mut c = room();
    let id = Id([44; 32]);
    assert!(c.command(OWNER, approve(1, 1, id)).is_err());
    c.command(FRIEND, Msg::LibraryRequest(OWNER, 1, id, 0, true))
        .unwrap();
    assert!(c.command(OWNER, approve(2, 0, id)).is_err());
    assert!(c.command(OWNER, approve(3, 1, Id([45; 32]))).is_err());
    assert!(c.tracks[1].is_none());
    // A track from someone else leaves the switches of the deck alone.
    (c.board.decks[1].sync, c.board.decks[1].lock) = (true, true);
    c.command(OWNER, approve(4, 1, id)).unwrap();
    assert!(c.board.decks[1].sync && c.board.decks[1].lock);
    assert_eq!(c.board.decks[1].owner, Some(FRIEND));
    let key = c.tracks[1].unwrap();
    assert_eq!(c.cache[&key].source, OWNER);
    // The grid its owner measures while preparing it is everyone's.
    assert!(c.board.decks[1].no_tempo);
    publish(&mut c, key, 0..0).unwrap();
    c.cache.get_mut(&key).unwrap().spec.as_mut().unwrap().grid = Some(Marks {
        bpm: 174.,
        grid: 960.,
        ..Default::default()
    });
    c.cache
        .get_mut(&key)
        .unwrap()
        .spec
        .as_mut()
        .unwrap()
        .match_gain = Some(1.25);
    publish(&mut c, key, 0..12).unwrap();
    // Its loudness too, because the requester matches it.
    assert_eq!(c.board.decks[1].match_gain, Some(1.25));
    assert_eq!(c.board.tempo(1), Some(174.));
    assert_eq!(c.board.decks[1].has_grid, Some(true));
    assert!(c.command(OWNER, approve(5, 1, id)).is_err());
    c.settings.open_control = false;
    assert!(
        c.command(OWNER, Msg::LibraryRequest(FRIEND, 1, id, 1, true))
            .is_err()
    );
    c.command(FRIEND, Msg::LibraryRequest(OWNER, 0, id, 0, true))
        .unwrap();
    select(&mut c, FRIEND, 0, 46).unwrap();
    assert!(c.command(OWNER, approve(6, 0, id)).is_err());
    c.command(FRIEND, Msg::LibraryRequest(OWNER, 2, id, 0, true))
        .unwrap();
    c.now += 30 * RATE as u64;
    assert!(c.command(OWNER, approve(7, 2, id)).is_err());
}

#[test]
fn library_channel_excludes_listeners_and_spoofed_senders() {
    let mut c = room();
    let send = || Msg::Library(FRIEND, "[]".into());
    c.command(OWNER, send()).unwrap();
    assert!(c.command(FRIEND, send()).is_err());
    assert!(
        c.command(OWNER, Msg::Library(FRIEND, " ".repeat(65537)))
            .is_err()
    );
    for actor in [OWNER, FRIEND] {
        c.participants.get_mut(&actor).unwrap().person.access = Access::Listener;
        assert!(c.command(OWNER, send()).is_err());
        c.participants.get_mut(&actor).unwrap().person.access = Access::Member;
    }
}

#[test]
fn phrase_snapshots_use_the_verified_track_bounds_and_keep_explicit_silence() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, FRIEND, 1, 41)?;
    publish(&mut c, key, 0..12)?;
    let rev = c.board.decks[1].rev;
    let send = |phrases: serde_json::Value| Manage::DeckCues {
        side: 1,
        id: Id([41; 32]),
        rev,
        points: serde_json::from_value(serde_json::json!({
            "saved": [], "phrases": phrases,
        }))
        .unwrap(),
    };
    let marker = |at: usize, bass: usize| serde_json::json!({"at":at, "kind":"drop", "origin":"manual", "bass_at":bass});
    let valid = serde_json::json!([marker(0, 6), marker(1, 7)]);
    let mut update = send(valid.clone());
    if let Manage::DeckCues { points, .. } = &mut update {
        points.primary_drop = Some(2);
    }
    assert!(c.manage(FRIEND, update.clone()).is_err());
    if let Manage::DeckCues { points, .. } = &mut update {
        points.primary_drop = Some(0);
    }
    c.manage(FRIEND, update)?;
    let before = serde_json::to_value(c.loading(1))?;
    assert_eq!(before["deck_cues"]["phrases"], valid);
    assert_eq!(before["cue_rev"], rev);
    assert_eq!(before["deck_cues"]["primary_drop"], 0);
    for invalid in [
        serde_json::json!([marker(0, 48 * PAGE)]),
        serde_json::json!([marker(48 * PAGE, 48 * PAGE + 1)]),
        serde_json::json!([marker(10, 9)]),
        serde_json::json!([marker(10, 11), marker(0, 2)]),
        serde_json::json!([{"at":0,"kind":"hype","origin":"manual","bass_at":5}]),
        serde_json::json!(vec![marker(0, 1); 1025]),
    ] {
        assert!(c.manage(FRIEND, send(invalid)).is_err());
    }
    assert_eq!(
        serde_json::to_value(c.loading(1))?["deck_cues"],
        before["deck_cues"]
    );
    c.manage(FRIEND, send(serde_json::json!([])))?;
    assert_eq!(
        serde_json::to_value(c.loading(1))?["deck_cues"]["phrases"],
        serde_json::json!([])
    );
    Ok(())
}

// A desktop that can finish the replay later needs only what is around the
// playhead to start. Every earlier page the room played is named for later.
#[test]
fn desktop_admission_waits_only_for_the_sound_around_the_playhead() -> Result<()> {
    let (mut c, key) = test_guests::played_regions()?;
    let guest = Actor::Dj(3);
    let (sent, _pages) = test_guests::waiting_desktop(&mut c, guest, key)?;
    c.admit();
    assert!(
        !c.participants[&guest].joining,
        "old desktop waits for every page"
    );
    let peer = c.participants.get_mut(&guest).unwrap();
    peer.ports.control.as_mut().unwrap().backfill = true;
    peer.has.get_mut(&key).unwrap()[41] = false;
    c.admit();
    assert!(
        !c.participants[&guest].joining,
        "still needs the sound at the playhead"
    );
    let peer = c.participants.get_mut(&guest).unwrap();
    peer.has.get_mut(&key).unwrap()[41] = true;
    c.admit();
    assert!(c.participants[&guest].joining);
    test_guests::check_backfill(&mut c, &sent, guest, key)
}

// A guest that joins at "now" (Hello::skip) replays only its preroll: it gets
// the last board before that and what follows, not the whole set. A browser DJ
// asks for the rest once it is live, a few moves at a time.
#[test]
fn a_skip_join_receives_only_the_journal_tail() -> Result<()> {
    health_tests::listen();
    let mut c = test_guests::long_set()?;
    let mut history = |skip, older| test_guests::guest_history(&mut c, skip, older);
    let all = history(false, None)?;
    let tail = history(true, None)?;
    let older = history(true, Some(tail[0].event.seq))?;
    let first = history(true, Some(all[0].event.seq))?;
    assert_eq!(all.len(), c.journal.len());
    assert_eq!(tail.len(), 1, "the board before the preroll, no older");
    assert!(tail[0].event.at + PAGE as u64 <= c.now);
    assert_eq!(tail[0].event.seq, c.seq);
    let seq = |m: &Move| m.event.seq;
    let before: Vec<_> = older[1..].iter().map(seq).collect();
    assert_eq!(before, (c.seq - 8..c.seq).collect::<Vec<_>>());
    assert_eq!(first.len(), 1, "nothing before the first");
    health_tests::line("with 1 of 200 moves, ");
    health_tests::line("with 200 of 200 moves, ");
    Ok(())
}

#[test]
fn an_own_copy_ends_the_download_only_when_the_hash_matches() -> Result<()> {
    use test_guests::OTHER;
    let (mut c, lanes) = test_guests::group()?;
    let (audio, wrong) = (Id([1; 32]), Id([2; 32]));
    let key = test_guests::check_hashes(&mut c, &lanes, audio, wrong)?;
    test_guests::check_inherited(&mut c, key, audio)?;

    // Another supplier finishes the track. No hash is sure to fit all of it.
    c.participants.get_mut(&FRIEND).unwrap().has.clear();
    c.depart(OWNER);
    select(&mut c, OTHER, 1, 41)?;
    assert_eq!(c.cache[&key].source, OTHER);
    c.command(OTHER, Msg::Decoded(key, audio))?;
    c.command(FRIEND, Msg::Decoded(key, audio))?;
    assert!(!c.cached_by(FRIEND, key, 12));
    // It has only some pages until it has prepared the file itself.
    c.distribute()?;
    assert_eq!(c.participants[&OTHER].issued.len(), 0);
    c.ack(OTHER, key, usize::MAX, Id([41; 32]))?;
    c.distribute()?;
    assert!(c.participants[&OTHER].issued.len() > 0);
    Ok(())
}

// Only what is near the playhead travels while a DJ checks their own copy.
// "No", no answer in time or a lost connection bring the rest.
#[test]
fn the_download_waits_for_a_dj_who_checks_their_own_copy() -> Result<()> {
    let near: HashSet<usize> = (0..=media::LEAD).collect();
    for end in ["proved", "refused", "late"] {
        let mut c = room();
        let key = select(&mut c, OWNER, 0, 41)?;
        publish(&mut c, key, 0..0)?;
        c.command(FRIEND, Msg::Checking(key, true))?;
        assert_eq!(test_guests::pages_requested(&mut c, 100)?, near, "{end}");
        assert!(c.board.decks[0].ready(), "playable at once");
        match end {
            "proved" => {
                let audio = Id([1; 32]);
                c.command(OWNER, Msg::Decoded(key, audio))?;
                c.command(FRIEND, Msg::Decoded(key, audio))?;
                assert!(
                    test_guests::pages_requested(&mut c, 2000)?.is_empty(),
                    "nobody needs the rest"
                );
                assert_eq!(c.loading(0).unwrap().prepared, 48);
                test_guests::check_new_guest(&mut c, key)?;
            }
            "refused" => {
                c.command(FRIEND, Msg::Checking(key, false))?;
                assert_eq!(
                    test_guests::pages_requested(&mut c, 2000)?.len(),
                    48 - near.len()
                );
            }
            _ => {
                c.now += CHECK;
                assert_eq!(
                    test_guests::pages_requested(&mut c, 2000)?.len(),
                    48 - near.len()
                );
            }
        }
    }
    Ok(())
}

#[test]
fn quick_loads_never_wait_for_the_pages_of_a_track_that_is_gone() -> Result<()> {
    let mut c = room();
    let old = select(&mut c, OWNER, 0, 1)?;
    publish(&mut c, old, 0..0)?;
    c.distribute()?;
    assert!(c.participants[&OWNER].issued.len() >= media::LEAD);
    let next = select(&mut c, OWNER, 0, 2)?;
    assert_eq!(c.participants[&OWNER].issued.len(), 0);
    publish(&mut c, next, 0..0)?;
    c.distribute()?;
    assert!(c.participants[&OWNER].issued.len() <= media::DEPTH);
    // A page from the old track can still be on its way.
    let page = media::pack(old, 0, &[[0.; 2]; PAGE]);
    c.upload(OWNER, page.clone(), media::digest(&page))
}

#[test]
fn a_broken_link_keeps_the_buffered_audio_for_later_guests() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 84)?;
    publish(&mut c, key, 0..12)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    for n in 1..=11 {
        c.advance((n * PAGE) as u64)?;
    }
    assert!(!c.board.decks[0].playing);
    c.fail(key, "No more audio".into());
    let guest = Actor::Dj(3);
    test_guests::downloads_from_cache(&mut c, guest, key)?;
    assert!(c.participants[&guest].joining);
    assert_eq!(c.participants[&OWNER].issued.len(), 0);
    Ok(())
}

#[test]
fn a_stalled_link_leaves_the_other_deck_its_window() -> Result<()> {
    let mut c = room();
    let Spec { key, id, .. } = linked_track(&mut c, 82)?;
    c.ack(FRIEND, key, usize::MAX - 1, id)?;
    let other = select(&mut c, OWNER, 1, 83)?;
    publish(&mut c, other, 0..0)?;
    for _ in 0..5 {
        c.distribute()?;
    }
    let issued = &c.participants[&OWNER].issued;
    let stalled = issued.iter().filter(|(k, _)| *k == key).count();
    assert_eq!(stalled, media::LEAD + 1);
    assert!((media::LEAD + 1..=media::DEPTH).contains(&(issued.len() - stalled)));
    c.fail(key, "Link stopped".into());
    assert!(
        c.participants[&OWNER]
            .issued
            .iter()
            .all(|(k, _)| *k == other)
    );
    Ok(())
}

#[test]
fn a_supplier_still_copying_must_have_the_playhead_too() -> Result<()> {
    let mut c = room();
    c.depart(FRIEND);
    let spec = linked_track(&mut c, 81)?;
    let (id, key) = (spec.id, spec.key);
    let clip = first_pages(&mut c, &spec)?;
    // Rejoining and passing the clock both keep the same partial coverage.
    c.ack(OWNER, key, usize::MAX - 1, id)?;
    let mut next = room();
    next.depart(FRIEND);
    next.tracks = c.tracks;
    next.board = c.board;
    next.inherit_audio(
        c.describe_audio()?,
        &rejoin::Clips::from([(key, Arc::new(clip))]),
        &HashMap::from([(key, spec)]),
    )?;
    for room in [&mut c, &mut next] {
        test_guests::check_remaining_playback(room, key, id)?;
    }
    Ok(())
}
