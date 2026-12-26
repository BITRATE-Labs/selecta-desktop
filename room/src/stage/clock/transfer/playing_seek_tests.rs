use super::*;

fn rolling() -> Result<(Clock, Key)> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 71)?;
    publish(&mut c, key, 0..48)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    c.participants
        .get_mut(&FRIEND)
        .unwrap()
        .has
        .get_mut(&key)
        .unwrap()[20..]
        .fill(false);
    Ok((c, key))
}
fn arrive(c: &mut Clock, key: Key) {
    c.participants
        .get_mut(&FRIEND)
        .unwrap()
        .has
        .get_mut(&key)
        .unwrap()[20..]
        .fill(true);
    c.apply_ready();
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
    let p = c.loading(0).unwrap().pending_seek.unwrap();
    assert!(!p.automatic && p.ready);
    assert_eq!(p.at, at);
    assert_eq!(c.board.decks[0].pos, 2. * f64::from(RATE));
    act(&mut c, OWNER, 0, Op::Seek, p.at)?;
    assert_eq!(c.board.decks[0].pos, at);
    assert!(c.loading(0).unwrap().pending_seek.is_none());
    Ok(())
}
#[test]
fn synced_pending_seek_advances_in_source_beats_and_freezes_at_timeout() -> Result<()> {
    for delay in [0, 250, 1000] {
        let (mut c, key) = rolling()?;
        c.board.decks[0].sync = true;
        c.board.decks[0].leader = 0;
        c.board.tempo_master = Some(0);
        c.board.decks[0].pitch = 5.;
        let start = (24 * PAGE) as f64;
        let mut m = Change::new(0, Op::Seek, start).on(&c.board.decks[0]);
        m.seek_timeout_ms = Some(delay);
        c.command(
            OWNER,
            Msg::Action {
                ticket: 100,
                m: Box::new(m),
                card: None,
            },
        )?;
        c.advance(2 * PAGE as u64)?;
        let expected = start + (f64::from(delay.min(500)) * 48.) * 1.05;
        let p = c.loading(0).unwrap().pending_seek.unwrap();
        assert!((p.at - expected).abs() < 0.001);
        arrive(&mut c, key);
        if delay <= 500 {
            assert!(!c.loading(0).unwrap().pending_seek.unwrap().automatic);
            assert!(c.board.decks[0].pos < start);
        } else {
            assert!(c.loading(0).unwrap().pending_seek.is_none());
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
        assert!(c.aims[0].pending.is_some());
        act(&mut c, OWNER, 0, op, 1.)?;
        assert!(c.aims[0].pending.is_none());
        arrive(&mut c, key);
        assert!(c.board.decks[0].pos < 2.);
    }
    let (mut c, key) = rolling()?;
    act(&mut c, OWNER, 0, Op::Seek, (24 * PAGE) as f64)?;
    c.depart(OWNER);
    arrive(&mut c, key);
    assert_eq!(c.board.decks[0].pos, 0.);
    assert!(c.aims[0].pending.is_none());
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
    assert_eq!(c.aims[0].pending.unwrap().at, at);
    c.links.insert(999, OWNER);
    c.disconnect(999, false);
    assert!(c.aims[0].pending.is_none());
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
    assert!(c.aims[0].pending.is_none());
    assert_eq!(c.board.decks[0].pos, 0.);
    Ok(())
}

#[test]
fn shared_seek_never_fires_after_owner_disables_open_control() -> Result<()> {
    let (mut c, key) = rolling()?;
    c.settings.open_control = true;
    act(&mut c, FRIEND, 0, Op::Seek, (24 * PAGE) as f64)?;
    assert_eq!(c.loading(0).unwrap().pending_seek.unwrap().who, FRIEND);
    c.settings.open_control = false;
    arrive(&mut c, key);
    assert!(c.aims[0].pending.is_none());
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
    let corrected = c.loading(0).unwrap().pending_seek.unwrap().at;
    c.advance(PAGE as u64)?;
    act(&mut c, OWNER, 1, Op::Pitch, 4.)?;
    c.advance(2 * PAGE as u64)?;
    let expected = corrected + PAGE as f64 * 2.04;
    let ghost = c.loading(0).unwrap().pending_seek.unwrap().at;
    assert!((ghost - expected).abs() < 0.001);
    arrive(&mut c, key);
    assert!((c.board.decks[0].pos - expected).abs() < 0.001);
    assert!(c.board.decks[0].sync);
    Ok(())
}

#[test]
fn older_client_without_ghost_support_needs_an_explicit_retry() -> Result<()> {
    let (mut c, key) = rolling()?;
    let mut m = Change::new(0, Op::Seek, (24 * PAGE) as f64).on(&c.board.decks[0]);
    m.seek_timeout_ms = None;
    let err = c
        .command(
            OWNER,
            Msg::Action {
                ticket: 100,
                m: Box::new(m),
                card: None,
            },
        )
        .unwrap_err();
    assert!(err.to_string().contains("Press again"));
    arrive(&mut c, key);
    assert!(c.aims[0].pending.is_none());
    assert_eq!(c.board.decks[0].pos, 0.);
    Ok(())
}
