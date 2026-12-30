use super::*;
const OWNER: Actor = Actor::Dj(1);
const DJ: Actor = Actor::Dj(2);
const MOD: Actor = Actor::Dj(3);
const EXTRA: Actor = Actor::Dj(4);

#[test]
fn only_live_owner_or_current_dj_leader_can_end_the_room() -> Result<()> {
    let mut c = setup(4);
    c.turn.timing.leader = Some(DJ);
    c.turn.timing.generation = 2;
    c.manage(OWNER, Manage::Grant { target: MOD })?;
    let close = |generation| Msg::Manage(Manage::CloseRoom { generation });
    for who in [EXTRA, MOD] {
        assert!(c.command(who, close(2)).is_err());
    }
    assert!(c.command(DJ, close(1)).is_err());
    c.participants.get_mut(&DJ).unwrap().person.access = Access::Listener;
    assert!(c.command(DJ, close(2)).is_err());
    c.participants.get_mut(&DJ).unwrap().person.access = Access::Member;
    c.participants.get_mut(&DJ).unwrap().person.connected = false;
    assert!(c.manage(DJ, Manage::CloseRoom { generation: 2 }).is_err());
    c.participants.get_mut(&DJ).unwrap().person.connected = true;
    assert!(!c.turn.finished);
    let (door, rx) = edge::Registration::fixture();
    c.registration = Some(door);
    c.command(DJ, close(2))?;
    assert!(c.turn.finished);
    assert!(matches!(rx.try_recv()?, edge::Door::List(None)));
    assert!(matches!(
        rx.try_recv(),
        Err(crossbeam_channel::TryRecvError::Disconnected)
    ));

    let mut hosted = setup(2);
    hosted.turn.timing.hosted = true;
    hosted.turn.timing.leader = Some(DJ);
    assert!(hosted.command(DJ, close(0)).is_err());
    hosted.command(OWNER, close(0))?;
    assert!(hosted.turn.finished);
    Ok(())
}

#[test]
fn split_decks_follow_channels_and_hold_places_through_reconnect() -> Result<()> {
    let mut c = setup(5);
    let last = Actor::Dj(5);
    let ask = |preferred: &[usize]| Manage::RequestDecks {
        preferred: preferred.to_vec(),
    };
    assert!(c.manage(OWNER, ask(&[0, 1])).is_err());
    assert!(c.manage(DJ, Manage::SplitDecks { enabled: true }).is_err());
    c.manage(OWNER, Manage::SplitDecks { enabled: true })?;
    assert!(c.manage(DJ, ask(&[0, 8])).is_err());
    assert!(c.manage(DJ, ask(&[0, 1, 2, 3, 4])).is_err());
    c.manage(OWNER, ask(&[4, 7, 0, 3]))?;
    c.manage(DJ, ask(&[0, 1]))?;
    c.manage(MOD, ask(&[0, 1, 2, 3]))?;
    c.manage(EXTRA, ask(&[0, 1]))?;
    let seats = c.settings.split_decks.as_ref().unwrap();
    assert_eq!(seats[&OWNER], [4, 7, 0, 3]);
    assert_eq!(seats[&DJ], [1, 2]);
    assert_eq!(seats[&MOD], [5, 6]);
    assert!(seats[&EXTRA].is_empty());
    let copy: Settings = serde_json::from_value(serde_json::to_value(&c.settings)?)?;
    assert_eq!(copy, c.settings);
    assert_eq!(c.board.decks[4].owner, Some(OWNER));
    assert!(c.shared_control(DJ));
    c.manage(OWNER, Manage::OpenControl { enabled: false })?;
    assert!(!c.shared_control(DJ));
    assert!(c.trial(DJ, Change::new(4, Op::Fader, 0.5)).is_err());
    c.participants.get_mut(&last).unwrap().person.access = Access::Listener;
    assert!(c.manage(last, ask(&[0, 1])).is_err());
    c.disconnect(2, false);
    c.manage(EXTRA, ask(&[1, 2]))?;
    assert!(c.settings.split_decks.as_ref().unwrap()[&EXTRA].is_empty());
    c.depart(DJ);
    c.manage(EXTRA, ask(&[2, 1]))?;
    assert_eq!(c.settings.split_decks.as_ref().unwrap()[&EXTRA], [2, 1]);
    c.manage(OWNER, Manage::SplitDecks { enabled: false })?;
    assert!(c.settings.split_decks.is_none());
    assert!(c.board.decks.iter().all(|d| d.owner.is_none()));
    assert!(!c.settings.open_control);
    Ok(())
}

#[test]
fn hosted_room_reserves_its_owner_and_keeps_time_after_they_go() -> Result<()> {
    let mut c = setup(0);
    c.turn.timing.hosted = true;
    c.owner_claim = Some([1; 16]);
    let admission = c.members.admission;
    assert_eq!(c.deny([2; 16], admission, false), Some(Exit::Expired));
    assert_eq!(c.deny([1; 16], admission, true), Some(Exit::Expired));
    assert_eq!(c.deny([1; 16], admission, false), None);
    add(&mut c, 1);
    c.owner_claim = None;
    assert_eq!(c.deny([2; 16], admission, false), None);
    add(&mut c, 2);
    assert!(c.lead(OWNER, Lead::HostHere).is_err());
    assert!(c.lead(OWNER, Lead::Offer { target: DJ }).is_err());
    c.depart(OWNER);
    assert_eq!(c.access(DJ), Access::Owner);
    assert!(c.turn.timing.hosted && c.turn.timing.leader.is_none());
    assert!(c.lead(DJ, Lead::HostHere).is_err());
    c.depart(DJ);
    assert_eq!(c.deny([1; 16], admission, false), Some(Exit::Expired));
    Ok(())
}
#[test]
fn unlisted_listener_sharing_is_owner_only_and_expires_on_owner_change() -> Result<()> {
    let mut c = setup(3);
    let share = || Manage::ListenerCode {
        name: Some("Private set".into()),
    };
    assert!(c.manage(OWNER, share()).is_err());
    let (door, rx) = edge::Registration::fixture();
    assert_eq!(door.report(true, false), "Listener code off");
    c.registration = Some(door);
    c.roster();
    assert!(matches!(rx.try_recv()?, edge::Door::List(None)));
    c.manage(OWNER, Manage::Grant { target: MOD })?;
    for who in [DJ, MOD] {
        assert!(c.manage(who, share()).is_err());
    }
    c.manage(OWNER, share())?;
    assert!(c.settings.listing.is_none());
    c.roster();
    assert!(
        matches!(rx.try_recv()?,edge::Door::List(Some(l)) if l.unlisted&&l.name=="Private set")
    );
    let registration = c.registration.as_ref().unwrap();
    assert_eq!(registration.report(true, true), "Starting listener code");
    *registration.status.lock() = "Listener code active".into();
    assert_eq!(registration.report(true, true), "Listener code active");
    c.manage(OWNER, Manage::ListenerCode { name: None })?;
    c.roster();
    assert!(matches!(rx.try_recv()?, edge::Door::List(None)));
    c.manage(OWNER, share())?;
    c.manage(
        OWNER,
        Manage::Listing {
            name: Some("Public".into()),
        },
    )?;
    assert!(c.listener_name.is_none());
    assert!(c.manage(OWNER, share()).is_err());
    c.roster();
    assert!(matches!(rx.try_recv()?,edge::Door::List(Some(l)) if !l.unlisted));
    c.manage(OWNER, Manage::Listing { name: None })?;
    c.manage(OWNER, share())?;
    c.manage(OWNER, Manage::Transfer { target: DJ })?;
    assert!(c.listener_name.is_none());
    Ok(())
}
fn setup(count: u32) -> Clock {
    let mut c = Clock::new();
    c.members.admission = random();
    for i in 1..=count {
        add(&mut c, i);
    }
    c
}
fn add(c: &mut Clock, i: u32) {
    let role = Actor::Dj(i);
    let access = if i == 1 {
        Access::Owner
    } else {
        Access::Member
    };
    c.identities.insert([i as u8; 16], role);
    c.links.insert(i as u64, role);
    c.participants.insert(
        role,
        Peer {
            person: Person {
                role,
                name: "Alex".into(),
                live: true,
                connected: true,
                access,
                ..Default::default()
            },
            pair: Some(i as u64),
            ..Default::default()
        },
    );
}
fn remove(target: Actor) -> Manage {
    Manage::Remove {
        target,
        expected: Access::Member,
    }
}

#[test]
fn roles_are_independent_and_permissions_live_on_the_clock() -> Result<()> {
    let mut c = setup(4);
    assert!(
        c.command(DJ, Msg::Manage(Manage::Grant { target: MOD }))
            .is_err()
    );
    assert!(c.manage(DJ, remove(EXTRA)).is_err());
    c.manage(OWNER, Manage::Grant { target: MOD })?;
    assert_eq!(c.access(MOD), Access::Moderator);
    assert!(c.manage(MOD, Manage::Transfer { target: DJ }).is_err());
    assert!(
        c.manage(
            MOD,
            Manage::Remove {
                target: OWNER,
                expected: Access::Owner
            }
        )
        .is_err()
    );
    assert_eq!(c.access(MOD), Access::Moderator);
    c.manage(OWNER, Manage::Grant { target: DJ })?;
    assert!(c.manage(OWNER, remove(DJ)).is_err());
    assert!(
        c.manage(
            MOD,
            Manage::Remove {
                target: DJ,
                expected: Access::Moderator
            }
        )
        .is_err()
    );
    c.manage(OWNER, Manage::Revoke { target: DJ })?;
    c.manage(OWNER, Manage::Transfer { target: MOD })?;
    assert_eq!(c.access(MOD), Access::Owner);
    assert_eq!(c.access(OWNER), Access::Member);
    assert!(c.manage(OWNER, Manage::Grant { target: DJ }).is_err());
    assert_eq!(
        c.participants
            .values()
            .filter(|p| p.person.access == Access::Owner)
            .count(),
        1
    );
    Ok(())
}

#[test]
fn brief_outage_preserves_roles_and_departure_prefers_a_connected_moderator() -> Result<()> {
    let mut c = setup(4);
    c.manage(OWNER, Manage::Grant { target: MOD })?;
    c.disconnect(1, false);
    c.expire();
    assert_eq!(c.access(OWNER), Access::Owner);
    c.participants.get_mut(&OWNER).unwrap().left = Some(Instant::now() - Duration::from_secs(5));
    c.expire();
    assert_eq!(c.access(MOD), Access::Owner);
    Ok(())
}
#[test]
fn vote_uses_frozen_electorate_one_answer_per_dj_and_a_deadline() -> Result<()> {
    let mut c = setup(2);
    assert!(c.manage(OWNER, Manage::Propose { target: DJ }).is_err());
    add(&mut c, 3);
    add(&mut c, 4);
    assert!(c.manage(DJ, Manage::Propose { target: OWNER }).is_err());
    assert!(c.manage(DJ, Manage::Propose { target: DJ }).is_err());
    c.manage(DJ, Manage::Propose { target: EXTRA })?;
    let poll = c.members.poll.as_ref().unwrap();
    assert_eq!(poll.needed, 2);
    let id = poll.id;
    let yes = Manage::Vote {
        poll: id,
        yes: true,
    };
    let no = Manage::Vote {
        poll: id,
        yes: false,
    };
    assert!(c.manage(MOD, Manage::Propose { target: EXTRA }).is_err());
    assert!(c.manage(DJ, yes.clone()).is_err());
    assert!(c.manage(EXTRA, yes.clone()).is_err());
    add(&mut c, 5);
    assert!(c.manage(Actor::Dj(5), yes.clone()).is_err());
    c.manage(MOD, no.clone())?;
    assert!(c.manage(MOD, yes.clone()).is_err());
    c.manage(OWNER, no.clone())?;
    assert!(c.members.poll.is_none());
    assert!(c.manage(DJ, Manage::Propose { target: EXTRA }).is_err());
    c.now += COOLDOWN;
    c.manage(DJ, Manage::Propose { target: EXTRA })?;
    assert!(c.manage(MOD, yes.clone()).is_err());
    let next = c.members.poll.as_ref().unwrap();
    assert_eq!(next.needed, 3);
    let next_id = next.id;
    c.now += VOTING;
    assert!(
        c.manage(
            MOD,
            Manage::Vote {
                poll: next_id,
                yes: true
            }
        )
        .is_err()
    );
    assert!(c.members.poll.is_none());
    assert!(c.live(EXTRA));
    Ok(())
}
#[test]
fn voted_removal_rotates_admission_and_cancels_pending_commands() -> Result<()> {
    let mut c = setup(4);
    let old = c.members.admission;
    let m = Change::new(0, Op::Play, 1.);
    c.future.insert((200, 1), (EXTRA, m));
    c.manage(MOD, Manage::Propose { target: EXTRA })?;
    c.manage(DJ, Manage::Vote { poll: 1, yes: true })?;
    assert!(!c.live(EXTRA));
    assert!(c.members.poll.is_none());
    assert!(c.future.is_empty());
    assert!(!c.links.contains_key(&4));
    let fresh = c.members.admission;
    assert_ne!(fresh, old);
    assert_eq!(c.deny([4; 16], fresh, false), Some(Exit::Removed));
    assert_eq!(c.deny([8; 16], old, false), Some(Exit::Expired));
    assert_eq!(c.deny([8; 16], fresh, false), None);
    assert_eq!(c.deny([2; 16], old, false), None);
    assert!(c.command(EXTRA, Msg::Manage(remove(DJ))).is_err());
    Ok(())
}

const LISTENER: Actor = Actor::Dj(9);
const QUIET: Actor = Actor::Dj(10);
fn listen(c: &mut Clock, i: u32, name: &str) {
    add(c, i);
    let p = c.participants.get_mut(&Actor::Dj(i)).unwrap();
    p.person.access = Access::Listener;
    p.person.name = name.into();
}
#[test]
fn only_the_same_listener_with_the_code_can_resume_at_the_previous_address() -> Result<()> {
    let mut c = setup(4);
    let (door, _rx) = edge::Registration::fixture();
    c.registration = Some(door);
    listen(&mut c, 9, "Guest");
    listen(&mut c, 10, "Public");
    c.participants.get_mut(&LISTENER).unwrap().coded = true;
    c.disconnect(9, false);
    let old = c.members.admission;
    c.manage(OWNER, remove(EXTRA))?;
    let next = c.members.admission;
    let mut pair = 20;
    let mut visit = |c: &mut Clock, id: u8, listener, admission| -> Result<Vec<Msg>> {
        pair += 1;
        let mut out = vec![];
        for bulk in [true, false] {
            let (mut port, sent) = Port::queued(bulk, Build::default(), 0)?;
            port.listener = listener;
            port.relay_admission = Some(old);
            c.connect(pair, [id; 16], admission, String::new(), port);
            for p in sent.try_iter() {
                out.push(serde_json::from_slice(&p)?);
            }
        }
        Ok(out)
    };
    // A new arrival, a DJ (including the removed one), and a listener from
    // the public list cannot use this address to join or learn the new code.
    for (id, listener, admission) in [
        (11, true, old),
        (11, true, next),
        (2, false, old),
        (4, true, old),
        (10, true, old),
        (9, false, old),
    ] {
        let reply = visit(&mut c, id, listener, admission)?;
        assert!(matches!(reply.as_slice(), [Msg::Ended(_)]));
    }
    let reply = visit(&mut c, 9, true, old)?;
    assert!(
        matches!(reply.as_slice(), [Msg::Welcome(LISTENER, ..), Msg::Admission(t)] if *t == next)
    );
    assert_eq!(c.access(LISTENER), Access::Listener);
    c.members.previous = Some((old, Instant::now()));
    let reply = visit(&mut c, 9, true, old)?;
    assert!(matches!(reply.as_slice(), [Msg::Ended(Exit::Expired)]));
    Ok(())
}
fn act(c: &mut Clock, who: Actor, ticket: u64, m: Change) -> Result<()> {
    c.command(
        who,
        Msg::Action {
            ticket,
            m: Box::new(m),
            card: None,
        },
    )
}

#[test]
fn listeners_cannot_steer_the_room_until_a_deck_is_passed_to_them() -> Result<()> {
    let mut c = setup(2);
    listen(&mut c, 9, "Sam");
    let claim = |c: &Clock, side: usize| Change::new(side, Op::Claim, 1.).on(&c.board.decks[side]);
    assert!(
        {
            let m = claim(&c, 1);
            act(&mut c, LISTENER, 1, m)
        }
        .is_err()
    );
    assert!(c.board.decks[1].owner.is_none());
    for m in [
        Manage::Grant { target: DJ },
        Manage::Propose { target: DJ },
        Manage::Settings {
            requests: false,
            reactions: false,
        },
        Manage::Answer {
            target: LISTENER,
            accept: true,
        },
    ] {
        assert!(c.command(LISTENER, Msg::Manage(m)).is_err());
    }
    assert!(
        c.command(LISTENER, Msg::Lead(Lead::Offer { target: OWNER }))
            .is_err()
    );
    // Nobody can hand the clock, ownership or a vote to a listener.
    assert!(
        c.manage(OWNER, Manage::Transfer { target: LISTENER })
            .is_err()
    );
    assert!(c.manage(DJ, Manage::Propose { target: LISTENER }).is_err());
    assert!(c.lead(OWNER, Lead::Offer { target: LISTENER }).is_err());
    // The deliberate handoff still works for a listener.
    {
        let m = claim(&c, 0);
        act(&mut c, OWNER, 1, m)
    }?;
    let mut offer = Change::new(0, Op::Offer, 1.).on(&c.board.decks[0]);
    offer.recipient = Some(LISTENER);
    act(&mut c, OWNER, 2, offer)?;
    {
        let m = claim(&c, 0);
        act(&mut c, LISTENER, 2, m)
    }?;
    assert_eq!(c.board.decks[0].owner, Some(LISTENER));
    assert!(
        {
            let m = claim(&c, 1);
            act(&mut c, LISTENER, 3, m)
        }
        .is_err()
    );
    // Removing a listener keeps the code DJs already have.
    let code = c.members.admission;
    c.manage(
        OWNER,
        Manage::Remove {
            target: LISTENER,
            expected: Access::Listener,
        },
    )?;
    assert_eq!(c.members.admission, code);
    assert!(!c.participants.contains_key(&LISTENER));
    Ok(())
}

#[test]
fn owner_can_admit_one_named_listener_and_grant_decks_without_opening_the_room() -> Result<()> {
    let mut c = setup(3);
    c.manage(OWNER, Manage::OpenControl { enabled: false })?;
    listen(&mut c, 9, "Sam");
    listen(&mut c, 10, "");
    let grant = |target, enabled| Manage::DeckAccess { target, enabled };
    assert!(c.manage(DJ, grant(LISTENER, true)).is_err());
    assert!(c.manage(OWNER, grant(QUIET, true)).is_err());
    assert!(c.manage(OWNER, grant(LISTENER, false)).is_err());
    c.manage(OWNER, grant(LISTENER, true))?;
    assert_eq!(c.access(LISTENER), Access::Member);
    assert!(c.shared_control(LISTENER) && c.may_edit_mixer(LISTENER));
    assert!(!c.shared_control(DJ));
    c.manage(OWNER, grant(LISTENER, false))?;
    assert!(!c.shared_control(LISTENER));
    assert_eq!(c.access(LISTENER), Access::Member);
    c.manage(OWNER, grant(LISTENER, true))?;
    c.depart(LISTENER);
    assert!(c.settings.deck_grants.is_empty());
    Ok(())
}

#[test]
fn only_the_owner_can_offer_and_withdraw_colors() -> Result<()> {
    let mut c = setup(3);
    c.manage(OWNER, Manage::Grant { target: MOD })?;
    listen(&mut c, 9, "Guest");
    let before = c.settings.clone();
    assert_eq!(before.theme, None);
    let theme = RoomTheme {
        light: true,
        colors: Some([[0, 10, 255]; 3]),
        decks: [[12, 24, 31]; 8],
        vocal: [43, 45, 109],
    };
    for offer in [Some(theme), None] {
        let change = Manage::Theme { theme: offer };
        for actor in [DJ, MOD, LISTENER] {
            assert!(c.command(actor, Msg::Manage(change.clone())).is_err());
        }
        c.roster_changed = false;
        c.manage(OWNER, change)?;
        assert!(c.roster_changed);
        assert_eq!(c.settings.theme, offer);
        let sent = serde_json::to_value(&c.settings)?;
        assert_eq!(serde_json::from_value::<Settings>(sent)?, c.settings);
    }
    assert_eq!(c.settings, before);
    Ok(())
}

#[test]
fn room_theme_rejects_non_color_data() {
    let value = serde_json::json!({
        "action":"theme",
        "theme":{"light":false,"colors":null,"vocal":[1,2,3],"decks":([[0_u8; 3]; 8])}
    });
    let parse = |v| serde_json::from_value::<Manage>(v);
    assert!(parse(value.clone()).is_ok());
    for (field, bad) in [
        ("background", serde_json::json!("url(...)")),
        ("vocal", serde_json::json!([1, 2, 256])),
        ("colors", serde_json::json!([[1, 2, 3]])),
        ("decks", serde_json::json!([])),
        ("light", serde_json::json!(1)),
    ] {
        let mut v = value.clone();
        v["theme"][field] = bad;
        assert!(parse(v).is_err());
    }
}

#[test]
fn only_the_owner_can_invite_library_sharing_without_changing_access() -> Result<()> {
    let mut c = setup(3);
    let before = c.settings.clone();
    assert!(!before.ask_library);
    let ask = |enabled| Manage::AskLibrary { enabled };
    c.manage(OWNER, Manage::Grant { target: MOD })?;
    listen(&mut c, 9, "Guest");
    for actor in [DJ, MOD, LISTENER] {
        assert!(c.command(actor, Msg::Manage(ask(true))).is_err());
    }
    c.manage(OWNER, ask(true))?;
    assert!(c.settings.ask_library);
    assert_eq!(c.access(LISTENER), Access::Listener);
    c.manage(OWNER, ask(false))?;
    assert_eq!(c.settings, before);
    Ok(())
}

#[test]
fn automatic_answers_need_owner_consent_and_an_eligible_new_request() -> Result<()> {
    let mut c = setup(3);
    let enable = || Manage::AutoApprove { enabled: true };
    assert!(!c.settings.auto_approve);
    c.manage(OWNER, Manage::Grant { target: MOD })?;
    listen(&mut c, 9, "Sam");
    listen(&mut c, 10, "");
    for actor in [DJ, MOD, LISTENER] {
        assert!(c.command(actor, Msg::Manage(enable())).is_err());
    }
    c.command(LISTENER, Msg::Manage(Manage::Request))?;
    c.manage(OWNER, enable())?;
    assert_eq!(c.access(LISTENER), Access::Listener);
    assert_eq!(c.asks, vec![LISTENER]);
    assert!(c.command(QUIET, Msg::Manage(Manage::Request)).is_err());
    c.manage(
        OWNER,
        Manage::Answer {
            target: LISTENER,
            accept: false,
        },
    )?;
    assert!(c.command(LISTENER, Msg::Manage(Manage::Request)).is_err());
    c.now += COOLDOWN;
    c.command(LISTENER, Msg::Manage(Manage::Request))?;
    assert_eq!(c.access(LISTENER), Access::Member);
    assert!(c.asks.is_empty());
    assert!(c.command(LISTENER, Msg::Manage(Manage::Request)).is_err());
    c.manage(
        MOD,
        Manage::Settings {
            requests: false,
            reactions: true,
        },
    )?;
    assert!(!c.settings.auto_approve);
    assert!(c.manage(OWNER, enable()).is_err());
    c.manage(
        OWNER,
        Manage::Settings {
            requests: true,
            reactions: true,
        },
    )?;
    assert!(!c.settings.auto_approve);
    c.manage(OWNER, enable())?;
    c.manage(OWNER, Manage::Transfer { target: DJ })?;
    assert!(!c.settings.auto_approve);
    Ok(())
}
#[test]
fn named_listeners_ask_to_play_and_a_decline_changes_nothing_on_the_decks() -> Result<()> {
    let mut c = setup(3);
    c.manage(OWNER, Manage::Grant { target: MOD })?;
    listen(&mut c, 9, "Sam");
    listen(&mut c, 10, "");
    assert!(c.manage(QUIET, Manage::Request).is_err());
    assert!(c.manage(DJ, Manage::Request).is_err());
    c.manage(LISTENER, Manage::Request)?;
    assert!(c.manage(LISTENER, Manage::Request).is_err());
    assert!(
        c.manage(
            DJ,
            Manage::Answer {
                target: LISTENER,
                accept: true
            }
        )
        .is_err()
    );
    let (seq, board) = (c.seq, format!("{:?}", c.board.decks));
    c.manage(
        OWNER,
        Manage::Answer {
            target: LISTENER,
            accept: false,
        },
    )?;
    assert_eq!((c.seq, format!("{:?}", c.board.decks)), (seq, board));
    assert!(c.asks.is_empty());
    assert!(c.manage(LISTENER, Manage::Request).is_err());
    c.now += COOLDOWN;
    c.manage(LISTENER, Manage::Request)?;
    // Turning requests off clears the queue and refuses new ones.
    c.manage(
        MOD,
        Manage::Settings {
            requests: false,
            reactions: true,
        },
    )?;
    assert!(c.asks.is_empty());
    assert!(c.manage(LISTENER, Manage::Request).is_err());
    c.manage(
        OWNER,
        Manage::Settings {
            requests: true,
            reactions: true,
        },
    )?;
    c.manage(LISTENER, Manage::Request)?;
    for i in 11..20 {
        listen(&mut c, i, "Fan");
        let _ = c.manage(Actor::Dj(i), Manage::Request);
    }
    assert_eq!(c.asks.len(), MAX_ASKS);
    c.manage(
        OWNER,
        Manage::Answer {
            target: LISTENER,
            accept: true,
        },
    )?;
    assert_eq!(c.access(LISTENER), Access::Member);
    // A promoted guest can take a free deck like any DJ.
    let claim = Change::new(1, Op::Claim, 1.).on(&c.board.decks[1]);
    act(&mut c, LISTENER, 1, claim)?;
    Ok(())
}

// Found in review: the web page of an accepted listener becomes a desk, which
// starts without the audio the listener had. The clock sent none of it again:
// four seconds of silence there, and the room paused the playing deck.
#[test]
fn an_accepted_listeners_desk_gets_its_audio_again() -> Result<()> {
    let mut c = setup(2);
    listen(&mut c, 9, "Sam");
    c.manage(LISTENER, Manage::Request)?;
    let back = |c: &mut Clock, pair| -> Result<bool> {
        let peer = c.participants.get_mut(&LISTENER).unwrap();
        peer.has.insert(1, vec![true]);
        for bulk in [false, true] {
            let (port, _) = Port::queued(bulk, Build::default(), 0)?;
            c.connect(pair, [9; 16], [0; 16], "Sam".into(), port);
        }
        assert_eq!(c.participants[&LISTENER].pair, Some(pair));
        Ok(c.participants[&LISTENER].has(1, 0))
    };
    assert!(back(&mut c, 90)?, "a listener keeps its audio over a drop");
    let target = LISTENER;
    c.manage(
        OWNER,
        Manage::Answer {
            target,
            accept: true,
        },
    )?;
    assert!(!back(&mut c, 91)?);
    assert!(back(&mut c, 92)?, "the desk keeps its own over a drop");
    Ok(())
}

#[test]
fn deck_reactions_follow_one_load_and_share_the_room_limit() -> Result<()> {
    let mut c = setup(3);
    listen(&mut c, 9, "");
    let (mut port, sent) = Port::queued(false, Build::default(), 0)?;
    port.callouts = true;
    c.participants.get_mut(&OWNER).unwrap().ports.control = Some(port);
    let (legacy, old) = Port::queued(false, Build::default(), 0)?;
    c.participants.get_mut(&MOD).unwrap().ports.control = Some(legacy);
    let deck = DeckTarget {
        side: 7,
        id: Id([1; 32]),
        rev: 9,
    };
    let react = |deck| Msg::ReactOn(Reaction::Fire, deck);
    c.command(LISTENER, react(deck))?;
    let d = &mut c.board.decks[deck.side];
    d.id = deck.id;
    d.rev = deck.rev;
    d.length = 64_000;
    c.command(LISTENER, react(deck))?;
    c.board.decks[deck.side].playing = true;
    c.command(LISTENER, react(DeckTarget { rev: 8, ..deck }))?;
    c.command(
        LISTENER,
        react(DeckTarget {
            id: Id([2; 32]),
            ..deck
        }),
    )?;
    c.command(
        LISTENER,
        react(DeckTarget {
            side: DECKS,
            ..deck
        }),
    )?;
    assert_eq!(sent.len(), 0);
    c.command(LISTENER, react(deck))?;
    c.command(LISTENER, Msg::React(Reaction::Heart))?;
    assert_eq!(sent.len(), 1);
    assert_eq!(old.len(), 0);
    let bytes = sent.try_iter().next().unwrap();
    assert!(
        matches!(serde_json::from_slice(&bytes)?, Msg::ReactedOn(LISTENER,Reaction::Fire, target) if target == deck)
    );
    c.command(DJ, Msg::React(Reaction::Heart))?;
    assert_eq!(old.len(), 1);
    c.settings.reactions = false;
    c.command(OWNER, react(deck))?;
    assert_eq!(sent.len(), 1);
    assert_eq!(c.seq, 0);
    Ok(())
}

#[test]
fn temporary_friend_cards_only_reach_connected_djs() -> Result<()> {
    let mut c = setup(3);
    listen(&mut c, 9, "Guest");
    let card = "b7".repeat(24);
    let publish = || Manage::Contact {
        card: Some(card.clone()),
    };
    assert!(c.manage(LISTENER, publish()).is_err());
    assert!(
        c.manage(
            DJ,
            Manage::Contact {
                card: Some("bad".into())
            }
        )
        .is_err()
    );
    c.manage(DJ, publish())?;
    c.roster_changed = false;
    c.manage(DJ, publish())?;
    assert!(!c.roster_changed);
    let inspect = |c: &mut Clock, who| -> Result<_> {
        let (port, out) = Port::queued(false, Build::default(), 0)?;
        c.participants.get_mut(&who).unwrap().ports.control = Some(port);
        c.roster();
        for bytes in out.try_iter() {
            if let Msg::Roster { people, .. } = serde_json::from_slice(&bytes)? {
                assert!(people.iter().all(|p| p.role == DJ || p.contact.is_none()));
                return Ok(people.into_iter().find(|p| p.role == DJ).unwrap().contact);
            }
        }
        anyhow::bail!("Missing roster")
    };
    assert_eq!(inspect(&mut c, OWNER)?, Some(card.clone()));
    assert_eq!(inspect(&mut c, LISTENER)?, None);
    c.manage(DJ, Manage::Contact { card: None })?;
    assert_eq!(inspect(&mut c, OWNER)?, None);
    c.manage(DJ, publish())?;
    c.disconnect(c.participants[&DJ].pair.unwrap(), false);
    assert_eq!(inspect(&mut c, OWNER)?, None);
    Ok(())
}

#[test]
fn djs_can_only_color_themselves_and_can_return_to_the_default() -> Result<()> {
    let mut c = setup(3);
    listen(&mut c, 9, "Guest");
    let color = Some([0, 50, 255]);
    let set = Manage::DjColor { color };
    assert!(c.manage(LISTENER, set.clone()).is_err());
    c.roster_changed = false;
    c.manage(DJ, set.clone())?;
    assert!(c.roster_changed);
    assert_eq!(c.participants[&DJ].person.color, color);
    assert_eq!(c.participants[&OWNER].person.color, None);
    c.roster_changed = false;
    c.manage(DJ, set)?;
    assert!(!c.roster_changed);
    c.manage(DJ, Manage::DjColor { color: None })?;
    assert_eq!(c.participants[&DJ].person.color, None);
    Ok(())
}

#[test]
fn only_djs_can_send_and_receive_temporary_messages_and_cut_is_not_a_command() -> Result<()> {
    let mut c = setup(3);
    listen(&mut c, 9, "");
    let mut attach = |who, supported| -> Result<_> {
        let (mut port, out) = Port::queued(false, Build::default(), 0)?;
        port.callouts = supported;
        c.participants.get_mut(&who).unwrap().ports.control = Some(port);
        Ok(out)
    };
    let owner = attach(OWNER, true)?;
    let listener = attach(LISTENER, true)?;
    let old = attach(MOD, false)?;
    let note = || {
        Msg::Annotate(Annotation::Note {
            pinned: false,
            places: vec![(123, 200, 10), (0, 170, 340)],
            text: "Great pick!".into(),
        })
    };
    let switch = |enabled| Manage::Annotations { enabled };
    let draw = || {
        Msg::Annotate(Annotation::Drawing {
            places: vec![(0, 300, 210)],
            points: vec![(-102, 73), (102, -73)],
            pinned: false,
        })
    };
    assert!(c.manage(DJ, switch(false)).is_err());
    c.command(LISTENER, note())?;
    c.command(LISTENER, draw())?;
    c.manage(OWNER, switch(false))?;
    c.command(DJ, note())?;
    c.command(DJ, draw())?;
    assert_eq!(owner.len(), 0);
    c.manage(OWNER, switch(true))?;
    c.settings.cursors = Some(false);
    let mut strokes = 0;
    for _ in 0..9 {
        c.command(DJ, draw())?;
        strokes += owner.try_iter().count();
    }
    assert_eq!(strokes, 5);
    c.command(DJ, note())?;
    c.command(DJ, note())?;
    assert_eq!(owner.len(), 1);
    let bytes = owner.try_iter().next().unwrap();
    assert!(
        matches!(serde_json::from_slice(&bytes)?, Msg::Annotated(DJ, Annotation::Note { text, .. }) if text == "Great pick!")
    );
    c.now += 2 * u64::from(RATE);
    let d = &mut c.board.decks[1];
    d.id = Id([4; 32]);
    d.rev = 3;
    d.playing = true;
    d.length = 64_000;
    let deck = DeckTarget {
        side: 1,
        id: d.id,
        rev: d.rev,
    };
    c.command(
        DJ,
        Msg::Annotate(Annotation::Cut {
            deck: DeckTarget { rev: 1, ..deck },
        }),
    )?;
    assert_eq!(owner.len(), 0);
    c.command(DJ, Msg::Annotate(Annotation::Cut { deck }))?;
    assert_eq!(owner.len(), 1);
    assert_eq!(listener.len(), 0);
    assert_eq!(old.len(), 0);
    assert!(c.board.decks[1].playing);
    assert_eq!(c.seq, 0);
    assert!(c.journal.is_empty());
    Ok(())
}

#[test]
fn everyone_can_dismiss_after_the_author_or_a_moderator_unpins() -> Result<()> {
    let mut c = setup(4);
    c.participants.get_mut(&MOD).unwrap().person.access = Access::Moderator;
    listen(&mut c, 9, "");
    let mut attach = |who, supported| -> Result<_> {
        let (mut port, out) = Port::queued(false, Build::default(), 0)?;
        port.callouts = true;
        port.chat_and_pins = supported;
        c.participants.get_mut(&who).unwrap().ports.control = Some(port);
        Ok(out)
    };
    let owner = attach(OWNER, true)?;
    let peer = attach(DJ, true)?;
    let old = attach(EXTRA, false)?;
    let listener = attach(LISTENER, true)?;
    let draw = || {
        Msg::Annotate(Annotation::Drawing {
            places: vec![(0, 333, 666)],
            points: vec![(-102, 72), (102, -72)],
            pinned: true,
        })
    };
    let clear = |all| Msg::Annotate(Annotation::ClearDrawings { all });
    let release = |id| Msg::Annotate(Annotation::SetPin { id, pinned: false });
    let dismiss = |id| Msg::Annotate(Annotation::Dismiss { id });
    let chat = || {
        Msg::Annotate(Annotation::Chat {
            text: "Ready?".into(),
        })
    };
    c.command(LISTENER, draw())?;
    c.command(LISTENER, chat())?;
    assert!(owner.is_empty());
    c.command(DJ, draw())?;
    c.command(OWNER, draw())?;
    c.command(DJ, chat())?;
    c.command(DJ, clear(true))?;
    c.command(LISTENER, clear(true))?;
    c.command(DJ, clear(false))?;
    c.command(OWNER, clear(true))?;
    c.command(MOD, dismiss(1))?;
    c.command(DJ, release(2))?;
    c.command(DJ, dismiss(2))?;
    c.command(OWNER, dismiss(1))?;
    c.command(DJ, dismiss(1))?;
    assert_eq!(c.mark_revision, 2);
    assert!(
        matches!(serde_json::from_slice(&owner.try_iter().next().unwrap())?,
        Msg::Marks(layer) if layer.len() == 2 && layer[0].role == DJ && layer[1].role == OWNER && layer.iter().all(|m| m.message.pinned()))
    );
    assert!(
        matches!(serde_json::from_slice(&owner.try_iter().next().unwrap())?,
        Msg::Annotated(DJ, Annotation::Chat { text }) if text == "Ready?")
    );
    assert!(owner.is_empty());
    assert!(old.is_empty() && listener.is_empty());
    c.command(DJ, release(1))?;
    c.command(DJ, release(1))?;
    assert_eq!(c.mark_revision, 3);
    c.command(LISTENER, dismiss(1))?;
    assert_eq!(c.marks.len(), 2);
    c.command(EXTRA, dismiss(1))?;
    assert!(
        matches!(serde_json::from_slice(&owner.try_iter().next().unwrap())?,
        Msg::Marks(layer) if layer.len() == 1 && layer[0].role == OWNER)
    );
    assert!(old.is_empty() && listener.is_empty());
    peer.try_iter().for_each(drop);
    c.sync_marks();
    assert!(peer.is_empty(), "no resend on an ordinary roster refresh");
    // A refreshed connection sees the current layer, without past chat.
    c.participants.get_mut(&DJ).unwrap().mark_revision = 0;
    c.sync_marks();
    assert!(
        matches!(serde_json::from_slice(&peer.try_iter().next().unwrap())?,
        Msg::Marks(layer) if layer.len() == 1 && layer[0].role == OWNER)
    );
    assert!(peer.is_empty());
    c.command(MOD, release(2))?;
    c.command(DJ, clear(true))?;
    assert_eq!(c.marks.len(), 1);
    c.command(MOD, clear(true))?;
    assert!(
        matches!(serde_json::from_slice(&peer.try_iter().next().unwrap())?,
        Msg::Marks(layer) if layer.is_empty())
    );
    assert!(old.is_empty() && listener.is_empty());
    c.command(DJ, draw())?;
    c.command(OWNER, draw())?;
    let id = c.marks[0].id;
    assert!(id > 2);
    c.disconnect(2, false);
    assert_eq!(c.marks.len(), 2, "a momentary drop preserves both drawings");
    c.depart(DJ);
    assert_eq!(c.marks.len(), 2);
    c.command(OWNER, release(id))?;
    c.command(EXTRA, dismiss(1))?;
    assert_eq!(c.marks.len(), 2, "an old click cannot dismiss a new mark");
    c.command(EXTRA, dismiss(id))?;
    assert_eq!(c.marks[0].role, OWNER);
    c.manage(OWNER, Manage::Annotations { enabled: false })?;
    c.command(OWNER, draw())?;
    assert!(c.marks.is_empty());
    assert!(c.journal.is_empty());
    Ok(())
}

#[test]
fn note_expiry_is_shared_and_restarts_after_unpin() -> Result<()> {
    let mut c = setup(3);
    let note = |pinned| {
        Msg::Annotate(Annotation::Note {
            pinned,
            text: "Try this".into(),
            places: vec![(0, 250, 250)],
        })
    };
    let pin = |pinned| Msg::Annotate(Annotation::SetPin { id: 1, pinned });
    c.command(DJ, note(false))?;
    c.command(MOD, pin(true))?;
    assert!(!c.marks[0].message.pinned());
    c.command(DJ, pin(true))?;
    c.command(OWNER, note(true))?;
    c.now += u64::from(RATE) * 9;
    c.expire_marks();
    assert_eq!(c.marks.len(), 2);
    c.command(OWNER, pin(false))?;
    c.now += u64::from(RATE) * 6;
    c.expire_marks();
    assert_eq!(c.marks.len(), 2);
    c.now += u64::from(RATE);
    c.expire_marks();
    assert_eq!(c.marks.len(), 1);
    assert_eq!(c.marks[0].role, OWNER);
    Ok(())
}

#[test]
fn short_strokes_and_full_boards_never_evict_pinned_marks() -> Result<()> {
    let mut c = setup(3);
    let stroke = |pinned| {
        Msg::Annotate(Annotation::Drawing {
            places: vec![(0, 500, 500)],
            points: vec![(-2, 1), (2, -1)],
            pinned,
        })
    };
    for who in [OWNER, DJ, MOD] {
        for _ in 0..15 {
            c.now += u64::from(RATE);
            c.command(who, stroke(true))?;
            c.command(who, stroke(false))?;
        }
    }
    let pins = c.marks.iter().filter(|m| m.message.pinned());
    assert_eq!(pins.clone().count(), annotations::MAX_PINS);
    assert_eq!(c.marks[0].id, 1);
    assert_eq!(
        pins.filter(|d| d.role == DJ).count(),
        annotations::PINS_PER_DJ
    );
    c.command(
        OWNER,
        Msg::Annotate(Annotation::ClearDrawings { all: true }),
    )?;
    assert_eq!(c.marks.len(), annotations::MAX_PINS);
    assert!(c.marks.iter().all(|m| m.message.pinned()));
    Ok(())
}

#[test]
fn anonymous_and_named_reactions_share_the_same_limits() -> Result<()> {
    let mut c = setup(2);
    listen(&mut c, 9, "Sam");
    listen(&mut c, 10, "");
    c.now = 10 * u64::from(RATE);
    c.command(QUIET, Msg::React(Reaction::Fire))?;
    assert_eq!(c.participants[&QUIET].reacted, Some(c.now));
    assert!(c.manage(QUIET, Manage::Request).is_err());
    c.command(LISTENER, Msg::React(Reaction::Fire))?;
    c.now += 100;
    c.command(LISTENER, Msg::React(Reaction::Heart))?;
    assert_eq!(c.reactions.1, 2, "one per second per person");
    for i in 11..21 {
        listen(&mut c, i, "Fan");
        c.command(Actor::Dj(i), Msg::React(Reaction::Hands))?;
    }
    assert_eq!(c.reactions.1, 8, "eight per second per room");
    c.now += u64::from(RATE);
    c.manage(
        OWNER,
        Manage::Settings {
            requests: true,
            reactions: false,
        },
    )?;
    c.command(DJ, Msg::React(Reaction::Wave))?;
    assert!(c.participants[&DJ].reacted.is_none());
    Ok(())
}

#[test]
fn public_listing_tracks_connected_djs_through_a_drop_and_a_handoff() -> Result<()> {
    let mut c = setup(2);
    listen(&mut c, 9, "");
    let (door, rx) = edge::Registration::fixture();
    c.registration = Some(door);
    c.manage(
        OWNER,
        Manage::Listing {
            name: Some("Set".into()),
        },
    )?;
    c.disconnect(1, true);
    c.roster();
    assert_eq!(c.access(DJ), Access::Owner);
    assert!(matches!(rx.try_recv()?, edge::Door::List(Some(l)) if l.listeners == 1));
    c.disconnect(2, false);
    c.roster();
    assert!(matches!(rx.try_recv()?, edge::Door::List(None)));
    assert!(!c.turn.finished);
    let peer = c.participants.get_mut(&DJ).unwrap();
    peer.left = None;
    peer.person.connected = true;
    peer.person.live = true;
    peer.pair = Some(20);
    c.links.insert(20, DJ);
    c.roster();
    assert!(matches!(rx.try_recv()?, edge::Door::List(Some(l)) if l.name == "Set"));
    c.disconnect(20, true);
    assert!(matches!(rx.try_recv()?, edge::Door::List(None)));
    assert!(c.turn.finished);
    assert!(c.settings.listing.is_none());
    Ok(())
}

#[test]
fn last_dj_expiry_ends_a_room_with_a_connected_listener() -> Result<()> {
    let mut c = setup(1);
    listen(&mut c, 9, "");
    let (door, rx) = edge::Registration::fixture();
    c.registration = Some(door);
    c.manage(
        OWNER,
        Manage::ListenerCode {
            name: Some("Set".into()),
        },
    )?;
    c.disconnect(1, false);
    c.roster();
    assert!(matches!(rx.try_recv()?, edge::Door::List(None)));
    c.expire();
    assert!(!c.turn.finished);
    c.participants.get_mut(&OWNER).unwrap().left = Some(Instant::now() - RECONNECT);
    c.expire();
    assert!(c.turn.finished);
    assert!(c.registration.is_none());
    Ok(())
}

#[test]
fn listeners_never_inherit_the_room() {
    let mut c = setup(1);
    listen(&mut c, 9, "Sam");
    c.depart(OWNER);
    assert_eq!(c.access(LISTENER), Access::Listener);
}

// A connected listener used to cancel the move it was sent away for, and the
// clock then stopped: the room ended for everyone.
#[test]
fn passing_the_clock_sends_listeners_away_and_keeps_the_room() -> Result<()> {
    let mut c = setup(2);
    c.turn.timing.leader = Some(OWNER);
    listen(&mut c, 9, "Sam");
    c.lead(OWNER, Lead::Offer { target: DJ })?;
    let id = c.turn.timing.proposal.context("offered")?.id;
    c.lead(DJ, Lead::Accept { id })?;
    assert!(!c.participants.contains_key(&LISTENER));
    let p = c.turn.timing.proposal.context("still moving")?;
    assert_eq!(p.step, Step::Connecting);
    Ok(())
}

#[test]
fn an_accepted_handoff_keeps_listeners_until_earlier_audio_arrives() -> Result<()> {
    for cancel in [false, true] {
        let mut c = setup(2);
        c.turn.timing.leader = Some(OWNER);
        listen(&mut c, 9, "Listener");
        c.participants.get_mut(&DJ).unwrap().backfill = vec![(1, vec![[0, 2]])];
        c.lead(OWNER, Lead::Offer { target: DJ })?;
        let id = c.turn.timing.proposal.context("offered")?.id;
        c.lead(DJ, Lead::Accept { id })?;
        assert!(c.participants.contains_key(&LISTENER) && !c.moving());
        c.participants.get_mut(&DJ).unwrap().backfill.clear();
        if cancel {
            c.lead(DJ, Lead::Cancel { id })?;
        }
        c.progress_handoff();
        assert_eq!(c.moving(), !cancel);
        assert_eq!(c.participants.contains_key(&LISTENER), cancel);
    }
    Ok(())
}

#[test]
fn an_open_audience_mic_keeps_the_clock_and_the_audience() -> Result<()> {
    let mut c = setup(2);
    c.turn.timing.leader = Some(OWNER);
    listen(&mut c, 9, "Sam");
    c.commit(DJ, Change::new(0, Op::Mic, 1.))?;
    if c.lead(OWNER, Lead::Offer { target: DJ }).is_ok() {
        let id = c.turn.timing.proposal.context("offered")?.id;
        let _ = c.lead(DJ, Lead::Accept { id });
    }
    assert!(c.participants.contains_key(&LISTENER));
    assert!(c.turn.timing.proposal.is_none());
    Ok(())
}

#[test]
fn open_control_covers_fx_routed_to_another_djs_deck() -> Result<()> {
    let mut c = setup(2);
    let d = &mut c.board.decks[2];
    d.owner = Some(OWNER);
    d.playing = true;
    d.color = 0.4;
    for (op, value) in [(Op::BeatTarget, 2.), (Op::SelectFx, 1.), (Op::FxParts, 1.)] {
        let change = Change::new(0, op, value);
        c.manage(OWNER, Manage::OpenControl { enabled: false })?;
        assert!(c.commit(DJ, change).is_err());
        c.manage(OWNER, Manage::OpenControl { enabled: true })?;
        c.commit(DJ, change)?;
        assert_eq!(c.board.decks[2].owner, Some(OWNER));
    }
    Ok(())
}

#[test]
fn open_control_allows_room_sampler_edits_without_taking_a_deck() -> Result<()> {
    let mut c = setup(2);
    listen(&mut c, 9, "Audience");
    let clear = || Msg::Assign {
        ticket: 1,
        index: 0,
        previous: None,
        sample: None,
    };
    assert!(c.command(LISTENER, clear()).is_err());
    c.board.decks[0].owner = Some(LISTENER);
    assert!(!c.may_edit_mixer(LISTENER));
    c.command(DJ, clear())?;
    c.manage(OWNER, Manage::OpenControl { enabled: false })?;
    assert!(c.assign_sample(DJ, 2, 0, None, None).is_err());
    Ok(())
}

#[test]
fn open_control_defaults_on_only_owner_can_disable_and_listeners_are_excluded() -> Result<()> {
    let mut c = setup(3);
    c.board.decks[0].owner = Some(OWNER);
    let m = Change::new(0, Op::Fader, 0.25).on(&c.board.decks[0]);
    assert!(c.settings.open_control);
    c.commit(DJ, m)?;
    assert!(
        c.manage(DJ, Manage::OpenControl { enabled: false })
            .is_err()
    );
    c.manage(OWNER, Manage::OpenControl { enabled: false })?;
    assert!(c.commit(DJ, m).is_err());
    c.manage(OWNER, Manage::OpenControl { enabled: true })?;
    c.commit(DJ, m)?;
    assert_eq!(c.board.decks[0].owner, Some(OWNER));
    assert_eq!(c.board.decks[0].fader, 0.25);
    assert_eq!(c.journal.back().unwrap().event.who, DJ);
    c.participants.get_mut(&MOD).unwrap().person.access = Access::Listener;
    assert!(c.commit(MOD, m).is_err());
    assert!(
        c.commit(DJ, Change::new(0, Op::Release, 0.).on(&c.board.decks[0]))
            .is_err()
    );
    c.manage(OWNER, Manage::OpenControl { enabled: false })?;
    assert!(c.commit(DJ, m).is_err());
    Ok(())
}

#[test]
fn only_the_owner_can_stop_cursors_and_pending_clicks_do_not_return() -> Result<()> {
    let mut c = setup(3);
    let allow = |enabled| Manage::Cursors { enabled };
    c.manage(OWNER, Manage::Grant { target: MOD })?;
    listen(&mut c, 9, "Guest");
    for actor in [DJ, MOD, LISTENER] {
        assert!(c.command(actor, Msg::Manage(allow(false))).is_err());
    }
    let point = Pointer {
        target: 42,
        click: true,
        places: vec![(0, 250, 500)],
        ..Default::default()
    };
    let initial = c.settings.clone();
    assert_eq!(initial.cursors, Some(true));
    c.command(DJ, Msg::Pointer(point.clone()))?;
    c.manage(OWNER, allow(false))?;
    assert!(!c.settings.cursors_allowed());
    for actor in [OWNER, DJ, LISTENER] {
        c.command(actor, Msg::Pointer(point.clone()))?;
    }
    c.manage(OWNER, allow(true))?;
    assert_eq!(c.settings, initial);
    assert!(c.pointers.take(1920).is_none());
    c.command(DJ, Msg::Pointer(point.clone()))?;
    assert_eq!(c.pointers.take(3840), Some(vec![(DJ, point)]));
    let mut old = serde_json::to_value(&initial)?;
    old.as_object_mut().unwrap().remove("cursors");
    let settings: Settings = serde_json::from_value(old)?;
    assert!(settings.cursors_allowed() && settings.cursors.is_none());
    Ok(())
}

#[test]
fn listening_desk_can_point_without_owning_or_controlling_a_deck() -> Result<()> {
    let mut c = setup(1);
    listen(&mut c, 9, "Web guest");
    let point = Pointer {
        target: 42,
        x: 250,
        y: 500,
        click: true,
        places: vec![(0, 250, 500)],
    };
    c.command(LISTENER, Msg::Pointer(point.clone()))?;
    assert_eq!(c.pointers.take(0), Some(vec![(LISTENER, point.clone())]));
    let claim = Change::new(0, Op::Claim, 1.).on(&c.board.decks[0]);
    assert!(act(&mut c, LISTENER, 1, claim).is_err());
    assert!(c.board.decks[0].owner.is_none());
    c.command(LISTENER, Msg::Pointer(Pointer::default()))?;
    assert_eq!(
        c.pointers.take(1920),
        Some(vec![(LISTENER, Pointer::default())])
    );
    c.participants.get_mut(&LISTENER).unwrap().person.connected = false;
    c.command(LISTENER, Msg::Pointer(point))?;
    assert!(c.pointers.take(3840).is_none());
    Ok(())
}
