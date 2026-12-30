use super::*;

#[test]
fn owner_sets_decks_per_dj_and_clock_enforces_limits_without_reassigning() -> Result<()> {
    let mut c = setup(3);
    let set = |default, max| Manage::SplitDecks {
        enabled: true,
        deck_limits: Some(DeckLimits { default, max }),
    };
    let request = || Manage::RequestDecks {
        preferred: vec![0, 1, 2, 3],
    };
    assert!(c.manage(DJ, set(2, 4)).is_err());
    assert!(c.manage(OWNER, set(4, 2)).is_err());
    assert!(c.manage(OWNER, set(3, 4)).is_err());
    assert!(c.settings.split_decks.is_none());
    c.manage(OWNER, set(2, 4))?;
    c.manage(OWNER, request())?;
    c.manage(OWNER, set(2, 2))?;
    c.manage(DJ, request())?;
    c.manage(DJ, request())?;
    c.manage(MOD, request())?;
    let seats = c.settings.split_decks.as_ref().unwrap();
    assert_eq!(seats[&OWNER], [0, 1, 2, 3]);
    assert_eq!(seats[&DJ], [4, 5]);
    assert_eq!(seats[&MOD], [6, 7]);
    let snapshot: Settings = serde_json::from_value(serde_json::to_value(&c.settings)?)?;
    assert_eq!(
        snapshot.deck_limits,
        Some(DeckLimits { default: 2, max: 2 })
    );
    c.manage(
        OWNER,
        serde_json::from_str(r#"{"action":"split_decks","enabled":false}"#)?,
    )?;
    assert!(c.settings.deck_limits.is_none());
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
    assert!(
        c.manage(
            DJ,
            Manage::SplitDecks {
                enabled: true,
                deck_limits: None
            }
        )
        .is_err()
    );
    c.manage(
        OWNER,
        Manage::SplitDecks {
            enabled: true,
            deck_limits: None,
        },
    )?;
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
    c.manage(
        OWNER,
        Manage::SplitDecks {
            enabled: false,
            deck_limits: None,
        },
    )?;
    assert!(c.settings.split_decks.is_none());
    assert!(c.board.decks.iter().all(|d| d.owner.is_none()));
    assert!(!c.settings.open_control);
    Ok(())
}
