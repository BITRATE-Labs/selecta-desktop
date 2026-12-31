use super::*;
const OWNER: Actor = Actor::Dj(1);
const MOD: Actor = Actor::Dj(2);
const LEADER: Actor = Actor::Dj(3);
const DJ: Actor = Actor::Dj(4);
const FAN: Actor = Actor::Dj(9);

fn person(c: &mut Clock, i: u32, name: &str, access: Access) -> Actor {
    let role = Actor::Dj(i);
    c.identities.insert([i as u8; 16], role);
    c.links.insert(i.into(), role);
    let person = Person {
        role,
        name: label(name, 28),
        live: true,
        connected: true,
        access,
        ..Default::default()
    };
    let pair = Some(i.into());
    let peer = Peer {
        person,
        pair,
        ..Default::default()
    };
    c.participants.insert(role, peer);
    role
}
fn room() -> Clock {
    let mut c = Clock::new();
    c.now = 100 * COOLDOWN;
    person(&mut c, 1, "Owner", Access::Owner);
    person(&mut c, 2, "Mod", Access::Moderator);
    person(&mut c, 3, "Leader", Access::Member);
    person(&mut c, 4, "Guest DJ", Access::Member);
    c.turn.timing.leader = Some(LEADER);
    person(&mut c, 9, "Sam", Access::Listener);
    c
}
fn app(n: u8) -> Id {
    Id([n; 32])
}
/// As the app of a listener does it: ask, and answer the clock's question.
fn ask(c: &mut Clock, who: Actor, from: Id) -> Result<()> {
    c.command(who, Msg::Manage(Manage::Request))?;
    c.command(who, Msg::Manage(Manage::Handle { id: from }))
}
fn answer(c: &mut Clock, who: Actor, target: Actor, accept: bool, never: bool) -> Result<()> {
    c.command(
        who,
        Msg::Manage(Manage::Answer {
            target,
            accept,
            never,
        }),
    )
}
fn hear(c: &mut Clock, who: Actor) -> Arc<socket::Outbox> {
    let (port, sent) = Port::queued(false, Build::default(), 0).unwrap();
    c.participants.get_mut(&who).unwrap().ports.control = Some(port);
    sent
}
fn heard(sent: &socket::Outbox) -> Vec<Msg> {
    sent.try_iter()
        .map(|p| serde_json::from_slice(&p).unwrap())
        .collect()
}
/// What a person's own window makes of it: waiting or not, and the messages.
fn seen(c: &mut Clock, who: Actor, sent: &socket::Outbox) -> (bool, Vec<String>) {
    c.roster();
    let mut waits = false;
    let mut said = vec![];
    for m in heard(sent) {
        match m {
            Msg::Roster { requests, .. } => waits = requests.contains(&who),
            Msg::Notice(t) | Msg::Update(t) => said.push(t),
            _ => (),
        }
    }
    (waits, said)
}

#[test]
fn owner_moderators_and_the_leader_answer_once_for_everybody() -> Result<()> {
    for (who, may) in [
        (OWNER, true),
        (MOD, true),
        (LEADER, true),
        (DJ, false),
        (FAN, false),
    ] {
        let mut c = room();
        ask(&mut c, FAN, app(9))?;
        assert_eq!(c.asks, [FAN]);
        assert_eq!(
            answer(&mut c, who, FAN, true, false).is_ok(),
            may,
            "{who:?}"
        );
        assert_eq!(c.asks.is_empty(), may);
        assert_eq!(c.access(FAN) == Access::Member, may);
        if may {
            assert!(answer(&mut c, OWNER, FAN, false, false).is_err());
            assert_eq!(c.access(FAN), Access::Member, "the first answer counts");
        }
    }
    Ok(())
}

#[test]
fn a_request_waits_for_the_apps_handle_and_takes_only_one() -> Result<()> {
    let mut c = room();
    let sent = hear(&mut c, FAN);
    c.command(FAN, Msg::Manage(Manage::Handle { id: app(1) }))?;
    assert!(c.asking.handles.is_empty(), "nobody asked for it");
    c.command(FAN, Msg::Manage(Manage::Request))?;
    assert!(c.asks.is_empty());
    let scope = c.asking.scope;
    assert!(
        heard(&sent)
            .iter()
            .any(|m| matches!(m, Msg::AskAs(s) if *s == scope))
    );
    c.command(FAN, Msg::Manage(Manage::Handle { id: app(9) }))?;
    c.command(FAN, Msg::Manage(Manage::Handle { id: app(8) }))?;
    assert_eq!(
        (c.asks.clone(), c.asking.handles[&FAN]),
        (vec![FAN], app(9))
    );
    Ok(())
}

#[test]
fn never_survives_a_new_name_and_looks_like_a_decline() -> Result<()> {
    let mut c = room();
    let owner = hear(&mut c, OWNER);
    let moderator = hear(&mut c, MOD);
    ask(&mut c, FAN, app(9))?;
    answer(&mut c, MOD, FAN, false, true)?;
    assert_eq!(c.asking.nevers[0].name, "Sam");
    assert!(
        heard(&owner)
            .iter()
            .any(|m| matches!(m, Msg::Nevers(n) if n.people.len() == 1))
    );
    assert!(
        !heard(&moderator)
            .iter()
            .any(|m| matches!(m, Msg::Nevers(_)))
    );
    c.depart(FAN);

    // The same app under another name, and somebody new, side by side.
    let again = person(&mut c, 10, "Totally New", Access::Listener);
    let other = person(&mut c, 11, "Totally New", Access::Listener);
    c.now += COOLDOWN;
    let mut views = vec![];
    for (who, id) in [(again, app(9)), (other, app(11))] {
        let sent = hear(&mut c, who);
        ask(&mut c, who, id)?;
        let waiting = seen(&mut c, who, &sent);
        if who == other {
            answer(&mut c, OWNER, who, false, false)?;
        } else {
            assert!(!c.asks.contains(&who), "no host hears of it");
            let (requests, _) = seen(&mut c, OWNER, &owner);
            assert!(!requests);
            c.now += 20 * u64::from(RATE);
            c.answer_quietly();
        }
        let declined = seen(&mut c, who, &sent);
        let tired = c.command(who, Msg::Manage(Manage::Request)).unwrap_err();
        let name = String::from(who).replace("dj-", "DJ ");
        views.push(format!("{waiting:?} {declined:?} {tired}").replace(&name, "NAME"));
    }
    assert_eq!(views[0], views[1]);
    assert!(views[0].contains("(true") && views[0].contains(DECLINED));
    assert_eq!(c.access(again), Access::Listener);
    Ok(())
}

#[test]
fn automatic_approval_never_lets_in_who_may_not_ask() -> Result<()> {
    let mut c = room();
    ask(&mut c, FAN, app(9))?;
    answer(&mut c, OWNER, FAN, false, true)?;
    c.manage(OWNER, Manage::AutoApprove { enabled: true })?;
    c.now += COOLDOWN;
    c.command(FAN, Msg::Manage(Manage::Request))?;
    assert_eq!(c.access(FAN), Access::Listener);
    let new = person(&mut c, 10, "New", Access::Listener);
    ask(&mut c, new, app(10))?;
    assert_eq!(c.access(new), Access::Member);
    Ok(())
}

#[test]
fn a_silent_listener_can_be_refused_before_they_ask() -> Result<()> {
    let mut c = room();
    let sent = hear(&mut c, FAN);
    answer(&mut c, OWNER, FAN, false, true)?;
    assert!(c.asking.nevers.is_empty(), "their app has not answered yet");
    assert_eq!(heard(&sent).len(), 1, "one question, no notice");
    // An app that never answers is refused all the same.
    c.command(FAN, Msg::Manage(Manage::Request))?;
    assert!(c.asks.is_empty());
    c.command(FAN, Msg::Manage(Manage::Handle { id: app(9) }))?;
    assert_eq!(c.asking.nevers.len(), 1);
    c.command(FAN, Msg::Manage(Manage::Request))?;
    assert!(c.asks.is_empty());
    assert!(
        answer(&mut c, OWNER, DJ, false, true).is_err(),
        "a DJ plays already"
    );
    assert!(answer(&mut c, OWNER, FAN, true, true).is_err());
    Ok(())
}

#[test]
fn the_owners_list_comes_along_and_only_the_owner_changes_it() -> Result<()> {
    let mut c = room();
    let row = |n: u8| Never {
        id: app(n),
        name: "Old\u{202e} friend".into(),
        at_ms: 5,
    };
    let list = |people| Manage::Nevers {
        list: Nevers {
            scope: app(200),
            people,
        },
    };
    for who in [MOD, LEADER, DJ, FAN] {
        assert!(c.command(who, Msg::Manage(list(vec![row(9)]))).is_err());
        assert!(
            c.command(who, Msg::Manage(Manage::Forgive { id: app(9) }))
                .is_err()
        );
    }
    assert!(c.manage(OWNER, list(vec![row(9); MAX_NEVERS + 1])).is_err());
    // Somebody asked before the list came: the clock asks their app again.
    c.command(FAN, Msg::Manage(Manage::Request))?;
    let sent = hear(&mut c, FAN);
    c.manage(OWNER, list(vec![row(9)]))?;
    assert_eq!(c.asking.nevers[0].name, "Old friend");
    assert!(matches!(heard(&sent)[..], [Msg::AskAs(s)] if s == app(200)));
    c.command(FAN, Msg::Manage(Manage::Handle { id: app(9) }))?;
    assert!(c.asks.is_empty());
    c.manage(OWNER, Manage::Forgive { id: app(9) })?;
    c.now += 20 * u64::from(RATE);
    c.answer_quietly();
    c.now += COOLDOWN;
    c.command(FAN, Msg::Manage(Manage::Request))?;
    assert_eq!(c.asks, [FAN]);
    // The next owner's rooms are another matter.
    c.manage(OWNER, list(vec![row(9)]))?;
    c.manage(OWNER, Manage::Transfer { target: DJ })?;
    c.manage(
        DJ,
        Manage::Nevers {
            list: Nevers {
                scope: app(201),
                people: vec![],
            },
        },
    )?;
    assert!(c.asking.nevers.is_empty() && c.asking.scope == app(201));
    Ok(())
}

#[test]
fn asking_in_vain_takes_longer_each_time_also_for_a_new_arrival() -> Result<()> {
    let mut c = room();
    let mut who = FAN;
    for n in 1..=17u32 {
        ask(&mut c, who, app(9))?;
        assert_eq!(c.asks, [who]);
        // Withdraw, leave or be declined: it counts the same.
        match n % 3 {
            0 => c.command(who, Msg::Manage(Manage::Withdraw))?,
            1 => c.depart(who),
            _ => answer(&mut c, OWNER, who, false, false)?,
        }
        assert!(c.asks.is_empty());
        if n % 3 != 1 {
            c.depart(who);
        }
        who = person(&mut c, 100 + n, "Someone else", Access::Listener);
        c.now += COOLDOWN * u64::from(n.min(15)) - 1;
        assert!(ask(&mut c, who, app(9)).is_err(), "{n}");
        c.now += 1;
    }
    // A long time without asking starts over.
    c.now += 40 * COOLDOWN;
    ask(&mut c, who, app(9))?;
    c.command(who, Msg::Manage(Manage::Withdraw))?;
    c.now += COOLDOWN;
    c.command(who, Msg::Manage(Manage::Request))?;
    assert_eq!(c.asks, [who]);
    Ok(())
}

#[test]
fn eight_wait_at_most_and_one_app_only_once() -> Result<()> {
    let mut c = room();
    ask(&mut c, FAN, app(9))?;
    assert!(c.command(FAN, Msg::Manage(Manage::Request)).is_err());
    let twin = person(&mut c, 10, "Second tab", Access::Listener);
    assert!(ask(&mut c, twin, app(9)).is_err());
    for i in 11..18 {
        let who = person(&mut c, i, "Fan", Access::Listener);
        ask(&mut c, who, app(i as u8))?;
    }
    assert_eq!(c.asks.len(), MAX_ASKS);
    let late = person(&mut c, 30, "Late", Access::Listener);
    assert!(ask(&mut c, late, app(30)).is_err());
    c.depart(FAN);
    c.command(late, Msg::Manage(Manage::Request))?;
    assert_eq!(c.asks.len(), MAX_ASKS);
    c.stop_asking();
    assert!(c.asks.is_empty());
    Ok(())
}

#[test]
fn a_name_shows_something_and_stays_short() {
    for (raw, name) in [
        ("  Sam  ", "Sam"),
        ("\u{202e}maS\u{200b}", "maS"),
        ("\u{200b}\u{2800}\u{3164} ", ""),
        ("\u{200d}\u{200d}", ""),
        ("a/b\\c\nd", "abcd"),
        ("Zoë 👩‍🎤", "Zoë 👩‍🎤"),
        ("می‌خواهم", "می‌خواهم"),
    ] {
        assert_eq!(label(raw, 28), name, "{raw:?}");
    }
    assert_eq!(label(&"x".repeat(5000), 28).len(), 28);
    let mut c = room();
    let blank = person(&mut c, 10, "\u{200b}\u{200d}", Access::Listener);
    assert!(c.command(blank, Msg::Manage(Manage::Request)).is_err());
}

#[test]
fn two_owners_get_different_handles_from_one_app() {
    let (a, b) = (roles::handle(app(1)), roles::handle(app(2)));
    assert_ne!(a, b);
    assert_eq!(a, roles::handle(app(1)));
}
