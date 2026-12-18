use super::*;
const OWNER: Actor = Actor::Dj(1);
const DJ: Actor = Actor::Dj(2);
const MOD: Actor = Actor::Dj(3);
const EXTRA: Actor = Actor::Dj(4);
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
    assert!(c.manage(DJ, yes).is_err());
    assert!(c.manage(EXTRA, yes).is_err());
    add(&mut c, 5);
    assert!(c.manage(Actor::Dj(5), yes).is_err());
    c.manage(MOD, no)?;
    assert!(c.manage(MOD, yes).is_err());
    c.manage(OWNER, no)?;
    assert!(c.members.poll.is_none());
    assert!(c.manage(DJ, Manage::Propose { target: EXTRA }).is_err());
    c.now += COOLDOWN;
    c.manage(DJ, Manage::Propose { target: EXTRA })?;
    assert!(c.manage(MOD, yes).is_err());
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
    assert_eq!(c.deny([4; 16], fresh), Some(Exit::Removed));
    assert_eq!(c.deny([8; 16], old), Some(Exit::Expired));
    assert_eq!(c.deny([8; 16], fresh), None);
    assert_eq!(c.deny([2; 16], old), None);
    assert!(c.command(EXTRA, Msg::Manage(remove(DJ))).is_err());
    Ok(())
}
