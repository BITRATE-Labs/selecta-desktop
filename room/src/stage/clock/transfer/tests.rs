use super::*;
#[path = "playing_seek_tests.rs"]
mod playing_seek_tests;
const OWNER: Actor = Actor::Dj(1);
const FRIEND: Actor = Actor::Dj(2);
fn room() -> Clock {
    let mut c = Clock::new();
    for role in [OWNER, FRIEND] {
        c.participants.insert(
            role,
            Peer {
                person: Person {
                    role,
                    live: true,
                    connected: true,
                    ..Default::default()
                },
                ..Default::default()
            },
        );
    }
    c
}
fn select(c: &mut Clock, who: Actor, side: usize, stamp: u8) -> Result<Key> {
    let id = Id([stamp; 32]);
    let ticket = c.participants[&who].ticket + 1;
    let rev = c.board.decks[side].rev + 1;
    c.command(
        who,
        Msg::Action {
            m: Box::new(Change::select(side, id, Marks::default(), rev)),
            card: Some(Box::new(Card {
                id,
                frames: 48 * PAGE,
                ..Card::default()
            })),
            ticket,
        },
    )?;
    Ok(c.tracks[side].unwrap())
}
fn publish(c: &mut Clock, key: Key, ready: std::ops::Range<usize>) -> Result<()> {
    let s = &c.cache[&key];
    let who = s.source;
    let id = s.card.id;
    c.publish(
        who,
        Spec {
            key,
            id,
            frames: 48 * PAGE,
            peaks: vec![],
        },
    )?;
    c.ack(who, key, usize::MAX, id)?;
    c.ack(
        if who == OWNER { FRIEND } else { OWNER },
        key,
        usize::MAX - 1,
        id,
    )?;
    let Some(other) = c.participants.keys().copied().find(|a| *a != who) else {
        bail!("Missing test peer")
    };
    for index in ready {
        let b = media::pack(key, index, &vec![[0.125, -0.5]; PAGE]);
        let digest = media::digest(&b);
        c.participants
            .get_mut(&who)
            .unwrap()
            .issued
            .insert((key, index));
        c.upload(who, b, digest)?;
        c.participants
            .get_mut(&other)
            .unwrap()
            .receiving
            .insert((key, index));
        c.ack(other, key, index, digest)?;
    }
    c.apply_ready();
    Ok(())
}
fn act(c: &mut Clock, who: Actor, side: usize, op: Op, x: f64) -> Result<()> {
    let ticket = c.participants[&who].ticket + 1;
    c.command(
        who,
        Msg::Action {
            ticket,
            m: Box::new(Change {
                seek_timeout_ms: (op == Op::Seek).then_some(2000),
                ..Change::new(side, op, x).on(&c.board.decks[side])
            }),
            card: None,
        },
    )
}
#[test]
fn eight_distinct_decks_play_on_one_room_clock() -> Result<()> {
    let mut c = room();
    for i in 0..DECKS {
        let who = if i % 2 == 0 { OWNER } else { FRIEND };
        let key = select(&mut c, who, i, (i + 1) as u8)?;
        publish(&mut c, key, 0..12)?;
        act(&mut c, who, i, Op::Play, 0.)?;
    }
    c.advance(960)?;
    for (i, deck) in c.board.decks.iter().enumerate() {
        assert_eq!(deck.id, Id([(i + 1) as u8; 32]));
        assert!(deck.playing && deck.pos == 960.);
    }
    Ok(())
}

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
            auto: vec![(200, CueKind::Drop, Some(220))],
        },
    };
    let rev = c.board.decks[1].rev;
    assert!(c.manage(OWNER, publish(rev)).is_err());
    assert!(c.manage(FRIEND, publish(rev + 1)).is_err());
    let mut invalid = publish(rev);
    if let Manage::DeckCues { points, .. } = &mut invalid {
        points.auto[0].2 = Some(48 * PAGE);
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
    let mut legacy = second;
    legacy.as_object_mut().unwrap().remove("loaded_by");
    let old: Loading = serde_json::from_value(legacy)?;
    assert!(old.loaded_by.is_empty());
    Ok(())
}
#[test]
fn two_suppliers_can_leave_at_different_transfer_states() -> Result<()> {
    let mut c = room();
    let partial = select(&mut c, OWNER, 0, 41)?;
    publish(&mut c, partial, 0..12)?;
    let complete = select(&mut c, FRIEND, 1, 42)?;
    publish(&mut c, complete, 0..48)?;
    let pending = select(&mut c, OWNER, 2, 43)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    act(&mut c, FRIEND, 1, Op::Play, 0.)?;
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
    assert!(c.aims[0].seek.is_none());
    act(&mut c, FRIEND, 0, Op::Seek, (4 * PAGE) as f64)?;
    c.apply_ready();
    act(&mut c, FRIEND, 0, Op::Play, 0.)?;
    assert!(c.board.decks[0].playing);
    c.depart(FRIEND);
    assert!(!c.loading(1).unwrap().incomplete);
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
        },
    )?;
    act(&mut c, OWNER, 0, Op::Seek, 24. * PAGE as f64)?;
    assert!(act(&mut c, OWNER, 0, Op::Play, 0.).is_err());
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
    c.advance(960)?;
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
    assert!(play(&mut c).is_err());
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
    let pages: Vec<_> = spare_pages(n, 0, Marks::default(), hints).collect();
    let background = pages.iter().position(|&p| p == 60).unwrap();
    assert_eq!(pages[0], 0);
    // Pages 120 through 143 form chunk 5, with 0.9s of context either side.
    assert!((116..148).all(|p| pages[..background].contains(&p)));
    assert!((0..200).all(|p| pages.contains(&p)));
    assert!(pages.iter().all(|&p| p < 200));
}
#[test]
fn reports_disjoint_audio_without_marking_gaps_ready() {
    let (count, ranges) = coverage(9 * PAGE + 7, |i| matches!(i, 0..=2 | 7..=9));
    assert_eq!(count, 6);
    assert_eq!(ranges, [[0, 3 * PAGE], [7 * PAGE, 9 * PAGE + 7]]);
    let (count, ranges) = coverage(300 * PAGE, |i| i % 2 == 1);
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
    c.aims[0].hints[0] = Some(35 * PAGE);
    let needs = c.priority();
    assert_eq!(needs[0].page, 0);
    assert!(needs[0].urgent);
    assert!(needs.iter().any(|n| n.page == 35 && !n.urgent));
    assert!(needs.iter().any(|n| n.page == 34 && !n.urgent));
    assert!(needs.iter().any(|n| n.page == 39 && !n.urgent));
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
    let report = |stamp| {
        Msg::Studio(StudioReport {
            side: 0,
            id: d.id,
            rev: d.rev,
            first: 0,
            regions: [
                Some(Id([stamp; 32])),
                Some(Id([7; 32])),
                None,
                None,
                None,
                None,
            ],
        })
    };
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
        positions: [Some(PAGE * 36); 8],
    };
    c.command(FRIEND, hints(d.rev))?;
    c.command(OWNER, hints(d.rev + 1))?;
    assert_eq!(c.aims[0].hints, [None; 8]);
    c.command(OWNER, hints(d.rev))?;
    assert_eq!(c.aims[0].hints[0], Some(PAGE * 36));
    select(&mut c, OWNER, 0, 6)?;
    assert_eq!(c.aims[0].hints, [None; 8]);
    Ok(())
}

#[test]
fn shared_load_requires_matching_consent_and_keeps_requester_in_control() {
    let mut c = room();
    let id = Id([44; 32]);
    let approve = |ticket, side, id| Msg::LibraryApproval {
        ticket,
        requester: FRIEND,
        side,
        card: Box::new(Card {
            id,
            ..Default::default()
        }),
        marks: Box::default(),
        has_grid: false,
    };
    assert!(c.command(OWNER, approve(1, 1, id)).is_err());
    c.command(FRIEND, Msg::LibraryRequest(OWNER, 1, id, 0))
        .unwrap();
    assert!(c.command(OWNER, approve(2, 0, id)).is_err());
    assert!(c.command(OWNER, approve(3, 1, Id([45; 32]))).is_err());
    assert!(c.tracks[1].is_none());
    c.command(OWNER, approve(4, 1, id)).unwrap();
    assert_eq!(c.board.decks[1].owner, Some(FRIEND));
    assert_eq!(c.cache[&c.tracks[1].unwrap()].source, OWNER);
    assert!(c.command(OWNER, approve(5, 1, id)).is_err());
    c.settings.open_control = false;
    assert!(
        c.command(OWNER, Msg::LibraryRequest(FRIEND, 1, id, 1))
            .is_err()
    );
    c.command(FRIEND, Msg::LibraryRequest(OWNER, 0, id, 0))
        .unwrap();
    select(&mut c, FRIEND, 0, 46).unwrap();
    assert!(c.command(OWNER, approve(6, 0, id)).is_err());
    c.command(FRIEND, Msg::LibraryRequest(OWNER, 2, id, 0))
        .unwrap();
    c.now += 30 * RATE as u64;
    assert!(c.command(OWNER, approve(7, 2, id)).is_err());
}

#[test]
fn library_channel_excludes_listeners_legacy_and_spoofed_senders() {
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
        let p = &mut c.participants.get_mut(&actor).unwrap().person;
        p.access = Access::Member;
        p.build.network.minor = 11;
        assert!(c.command(OWNER, send()).is_err());
        c.participants.get_mut(&actor).unwrap().person.build = Build::default();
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
            "saved": [], "auto": [], "phrases": phrases,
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

#[test]
fn downgrade_preserves_late_manual_markers_and_delayed_drops() -> Result<()> {
    let mut rows: Vec<_> = (0..140)
        .map(|at| PhraseMarker {
            at,
            kind: PhraseKind::Phrase,
            origin: Origin::Estimated,
            bass_at: None,
        })
        .collect();
    rows[138].kind = PhraseKind::Build;
    rows[138].origin = Origin::Manual;
    rows[139].kind = PhraseKind::Drop;
    rows[139].origin = Origin::Detected;
    rows[139].bass_at = Some(141);
    let mut points = DeckCues {
        phrases: Some(rows),
        primary_drop: Some(139),
        ..Default::default()
    };
    points.downgrade();
    assert_eq!(points.auto.len(), 128);
    assert_eq!(
        points.auto[126..],
        [
            (138, CueKind::Change, None),
            (139, CueKind::Drop, Some(141))
        ]
    );
    let wire = serde_json::to_value(&points)?;
    assert!(wire.get("phrases").is_none() && wire.get("primary_drop").is_none());
    let legacy: DeckCues = serde_json::from_value(wire)?;
    assert_eq!(legacy.auto, points.auto);
    Ok(())
}
