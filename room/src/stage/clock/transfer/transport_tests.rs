use super::*;

#[test]
fn shared_replacement_waits_for_approval_and_rechecks_the_master_route() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, FRIEND, 1, 42)?;
    publish(&mut c, key, 0..12)?;
    act(&mut c, FRIEND, 1, Op::Play, 1.)?;
    let id = Id([44; 32]);
    let before = c.board.decks[1].rev;
    let replace = |mute, off_master_only| {
        Msg::LibraryReplace(
            OWNER,
            1,
            id,
            LibraryReplacement {
                before,
                mute,
                off_master_only,
            },
            true,
        )
    };
    act(&mut c, FRIEND, 1, Op::Fader, 0.25)?;
    assert!(
        c.board.on_master(1),
        "starting deck: {:?}",
        c.board.decks[1]
    );
    // A live channel or a plain load without a decision cannot be overwritten.
    assert!(c.command(FRIEND, replace(false, true)).is_err());
    assert!(
        c.command(FRIEND, Msg::LibraryRequest(OWNER, 1, id, before, true))
            .is_err()
    );
    act(&mut c, FRIEND, 1, Op::Fader, 0.)?;
    c.command(FRIEND, replace(false, true))?;
    assert!(c.board.decks[1].playing);
    act(&mut c, FRIEND, 1, Op::Fader, 0.25)?;
    assert!(c.command(OWNER, approve(2, 1, id)).is_err());
    assert_eq!(c.tracks[1], Some(key));
    assert!(c.board.decks[1].playing);
    c.command(FRIEND, replace(true, false))?;
    assert_eq!(c.board.decks[1].fader, 0.25);
    assert!(c.board.decks[1].playing);
    let old = c.seq;
    c.command(OWNER, approve(3, 1, id))?;
    let events: Vec<_> = c
        .journal
        .iter()
        .filter(|item| item.event.seq > old)
        .map(|item| &item.event)
        .collect();
    assert_eq!(
        events
            .iter()
            .map(|event| event.change.op)
            .collect::<Vec<_>>(),
        [Op::Pause, Op::Fader, Op::Select]
    );
    assert!(events.iter().all(|e| e.at == events[0].at));
    let d = c.board.decks[1];
    assert_eq!(d.id, id);
    assert!(!d.playing && d.fader == 0.);
    assert_eq!(d.owner, Some(FRIEND));
    assert!(c.command(FRIEND, replace(true, false)).is_err());
    Ok(())
}

#[test]
fn a_cut_channel_can_receive_a_shared_track_without_a_separate_pause() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, FRIEND, 1, 42)?;
    publish(&mut c, key, 0..12)?;
    act(&mut c, FRIEND, 1, Op::Play, 1.)?;
    act(&mut c, FRIEND, 1, Op::Fader, 0.)?;
    let id = Id([44; 32]);
    let replace = LibraryReplacement {
        before: c.board.decks[1].rev,
        mute: false,
        off_master_only: true,
    };
    let seq = c.seq;
    c.command(FRIEND, Msg::LibraryReplace(OWNER, 1, id, replace, true))?;
    c.command(OWNER, approve(2, 1, id))?;
    assert_eq!(c.seq, seq + 1);
    assert_eq!(c.board.decks[1].id, id);
    assert_eq!(c.board.decks[1].fader, 0.);
    Ok(())
}

#[test]
fn stop_all_lands_on_one_room_frame_skips_changed_owners_and_cancels_queued_play() -> Result<()> {
    let mut c = room();
    for i in 0..DECKS {
        let who = if i == 1 { FRIEND } else { OWNER };
        let key = select(&mut c, who, i, (i + 1) as u8)?;
        publish(&mut c, key, 0..12)?;
        if i != 3 {
            act(&mut c, who, i, Op::Play, 0.)?;
        }
    }
    c.advance(961)?;
    let mut decks: Vec<_> = c
        .board
        .decks
        .iter()
        .enumerate()
        .map(|(i, d)| (i, d.id, d.rev))
        .collect();
    decks[2].2 += 1;
    let queued = Change::new(3, Op::Play, 0.).on(&c.board.decks[3]);
    c.future.insert((1500, 1234), (OWNER, queued));
    let ticket = c.participants[&OWNER].ticket + 1;
    let press = DeckPress {
        action: Transport::Stop { sampler: false },
        decks,
        input: InputSource::Keyboard,
    };
    let old = c.seq;
    for _ in 0..2 {
        c.command(
            OWNER,
            Msg::Transport {
                ticket,
                press: press.clone(),
            },
        )?;
    }
    assert_eq!(c.seq - old, 6);
    for m in c.journal.iter().filter(|m| m.event.seq > old) {
        assert_eq!(m.event.at, 961);
        assert_eq!(m.event.change.op, Op::Pause);
        assert_eq!(m.event.change.input, InputSource::Keyboard);
    }
    c.advance(2048)?;
    for (i, d) in c.board.decks.iter().enumerate() {
        assert_eq!(d.playing, i == 1 || i == 2);
    }
    Ok(())
}

#[test]
fn bass_pair_lands_on_the_same_beat_or_leaves_both_controls_alone() -> Result<()> {
    for stale in [false, true] {
        let mut c = room();
        for i in 0..2 {
            let key = select(&mut c, OWNER, i, (i + 1) as u8)?;
            publish(&mut c, key, 0..12)?;
            act(&mut c, OWNER, i, Op::Play, 0.)?;
        }
        act(&mut c, OWNER, 1, Op::Low, 0.)?;
        c.advance(901)?;
        let ticket = c.participants[&OWNER].ticket + 1;
        let press = DeckPress {
            action: Transport::SwapBass {
                on: 1,
                next_beat: true,
            },
            decks: (0..2)
                .map(|i| (i, c.board.decks[i].id, c.board.decks[i].rev))
                .collect(),
            input: InputSource::Keyboard,
        };
        c.command(OWNER, Msg::Transport { ticket, press })?;
        let at = c.now + c.board.next_beat_delay();
        assert_eq!(c.future.len(), 2);
        c.advance(at - 1)?;
        assert_eq!((c.board.decks[0].low, c.board.decks[1].low), (1., 0.));
        if stale {
            c.board.decks[1].rev += 1;
        }
        let before = c.seq;
        c.advance(at)?;
        assert!(c.future.is_empty() && c.paired_bass.is_empty());
        if stale {
            assert_eq!(c.seq, before);
            assert_eq!((c.board.decks[0].low, c.board.decks[1].low), (1., 0.));
        } else {
            assert_eq!(c.seq, before + 2);
            assert_eq!((c.board.decks[0].low, c.board.decks[1].low), (0., 1.));
            assert!(c.journal.iter().rev().take(2).all(|m| m.event.at == at));
        }
    }
    Ok(())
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
