use super::*;

fn report(c: &Clock, first: usize, ready: bool) -> StudioReport {
    let d = &c.board.decks[0];
    StudioReport {
        side: 0,
        id: d.id,
        rev: d.rev,
        first,
        regions: [ready.then_some(Id([9; 32])); 6],
    }
}

#[test]
fn the_room_names_who_keeps_a_deck_on_instant() -> Result<()> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 81)?;
    publish(&mut c, key, 0..12)?;
    let waiting = |c: &mut Clock, reports: [Option<StudioReport>; 2]| -> Result<_> {
        for (who, report) in [OWNER, FRIEND].into_iter().zip(reports) {
            c.participants.get_mut(&who).unwrap().studio[0] = report;
        }
        c.refresh_studio()?;
        let shown = c.loading(0).unwrap().studio_waiting;
        Ok((shown, c.board.decks[0].detail.is_some()))
    };
    let ready = Some(report(&c, 0, true));
    let none = Some(report(&c, 0, false));
    let elsewhere = Some(report(&c, 40, true));
    // Nobody waits for stems that no one has yet.
    assert_eq!(waiting(&mut c, [None, none])?, (vec![], false));
    c.load_changed = false;
    for missing in [None, none, elsewhere] {
        assert_eq!(waiting(&mut c, [ready, missing])?, (vec![FRIEND], false));
    }
    assert!(c.load_changed, "DJs hear about it");
    assert_eq!(waiting(&mut c, [none, ready])?, (vec![OWNER], false));
    assert_eq!(waiting(&mut c, [ready, ready])?, (vec![], true));
    c.participants.get_mut(&FRIEND).unwrap().person.live = false;
    assert_eq!(waiting(&mut c, [ready, ready])?, (vec![FRIEND], false));
    c.participants.get_mut(&FRIEND).unwrap().person.connected = false;
    assert_eq!(waiting(&mut c, [ready, None])?, (vec![], true));
    Ok(())
}

/// The DJ has Studio ready on deck A. The friend only listens.
fn with_listener() -> Result<(Clock, Key)> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 81)?;
    publish(&mut c, key, 0..12)?;
    let ready = report(&c, 0, true);
    c.participants.get_mut(&OWNER).unwrap().studio[0] = Some(ready);
    c.participants.get_mut(&FRIEND).unwrap().person.access = Access::Listener;
    Ok((c, key))
}

#[test]
fn a_listener_does_not_hold_up_studio_until_they_play() -> Result<()> {
    let (mut c, _) = with_listener()?;
    c.refresh_studio()?;
    assert!(c.board.decks[0].detail.is_some());
    assert!(c.studio_waiting[0].is_empty());
    // Once they play, their mix has to match.
    c.participants.get_mut(&FRIEND).unwrap().person.access = Access::Member;
    c.refresh_studio()?;
    assert!(c.board.decks[0].detail.is_none());
    assert_eq!(c.studio_waiting[0], [FRIEND]);
    Ok(())
}

#[test]
fn a_listener_holds_up_studio_on_a_deck_they_play_or_supply() -> Result<()> {
    for supplies in [false, true] {
        let (mut c, key) = with_listener()?;
        if supplies {
            c.cache.get_mut(&key).unwrap().source = FRIEND;
        } else {
            c.board.decks[0].owner = Some(FRIEND);
        }
        c.refresh_studio()?;
        assert!(c.board.decks[0].detail.is_none());
        assert_eq!(c.studio_waiting[0], [FRIEND]);
        let ready = report(&c, 0, true);
        c.participants.get_mut(&FRIEND).unwrap().studio[0] = Some(ready);
        c.refresh_studio()?;
        assert!(c.board.decks[0].detail.is_some());
        assert!(c.studio_waiting[0].is_empty());
    }
    Ok(())
}

#[test]
fn a_listener_who_goes_live_hears_where_studio_is() -> Result<()> {
    let (mut c, _) = with_listener()?;
    c.refresh_studio()?;
    let detail = c.board.decks[0].detail;
    assert!(detail.is_some());
    let guest = c.participants.get_mut(&FRIEND).unwrap();
    guest.person.live = false;
    guest.joining = true;
    let seq = c.seq;
    c.command(FRIEND, Msg::Live(c.now))?;
    // Their copy of the set has no Studio, so the current span goes out again.
    for _ in 0..2 {
        c.refresh_studio()?;
        assert_eq!(c.seq, seq + 1);
    }
    let last = c.journal.back().unwrap().event;
    assert_eq!(last.change.op, Op::DetailedParts);
    assert_eq!(last.board.decks[0].detail, detail);
    Ok(())
}
