use super::*;

use crate::stage::socket::Outbox;

fn attach_peers(c: &mut Clock) -> Result<[std::sync::Arc<Outbox>; 4]> {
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
    Ok([owner, peer, old, listener])
}

fn draw() -> Msg {
    Msg::Annotate(Annotation::Drawing {
        places: vec![(0, 333, 666)],
        points: vec![(-102, 72), (102, -72)],
        times: vec![0, 700],
        pinned: true,
    })
}
fn clear(all: bool) -> Msg {
    Msg::Annotate(Annotation::ClearDrawings {
        all,
        include_pinned: false,
    })
}
fn chat() -> Msg {
    Msg::Annotate(Annotation::Chat {
        text: "Ready?".into(),
    })
}

fn release(id: u64) -> Msg {
    Msg::Annotate(Annotation::SetPin { id, pinned: false })
}
fn dismiss(id: u64) -> Msg {
    Msg::Annotate(Annotation::Dismiss { id })
}

fn check_pinned(c: &mut Clock, owner: &Outbox, old: &Outbox, listener: &Outbox) -> Result<()> {
    c.command(LISTENER, draw())?;
    c.command(LISTENER, chat())?;
    assert!(owner.is_empty());
    for (actor, action) in [
        (DJ, draw()),
        (OWNER, draw()),
        (DJ, chat()),
        (DJ, clear(true)),
        (LISTENER, clear(true)),
        (DJ, clear(false)),
        (OWNER, clear(true)),
        (MOD, dismiss(1)),
        (DJ, release(2)),
        (DJ, dismiss(2)),
        (OWNER, dismiss(1)),
        (DJ, dismiss(1)),
    ] {
        c.command(actor, action)?;
    }
    assert_eq!(c.mark_revision, 2);
    assert!(
        matches!(serde_json::from_slice(&owner.try_iter().next().unwrap())?,
        Msg::Marks(layer) if layer.len() == 2 && layer[0].role == DJ && layer[1].role == OWNER && layer.iter().all(|m| m.message.pinned()))
    );
    assert!(
        matches!(serde_json::from_slice(&owner.try_iter().next().unwrap())?,
        Msg::Said(DJ, _, text) if text == "Ready?")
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
    Ok(())
}

fn check_reconnect(c: &mut Clock, peer: &Outbox, old: &Outbox, listener: &Outbox) -> Result<()> {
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
    Ok(())
}

#[test]
fn everyone_can_dismiss_after_the_author_or_a_moderator_unpins() -> Result<()> {
    let mut c = setup(4);
    c.participants.get_mut(&MOD).unwrap().person.access = Access::Moderator;
    listen(&mut c, 9, "");
    let [owner, peer, old, listener] = attach_peers(&mut c)?;
    check_pinned(&mut c, &owner, &old, &listener)?;
    check_reconnect(&mut c, &peer, &old, &listener)?;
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
fn only_moderators_and_owners_can_clear_pinned_and_temporary_drawings_together() -> Result<()> {
    let old: Annotation = serde_json::from_str(r#"{"kind":"clear_drawings","all":true}"#)?;
    assert!(matches!(
        old,
        Annotation::ClearDrawings {
            include_pinned: false,
            ..
        }
    ));
    for actor in [OWNER, MOD] {
        let mut c = setup(3);
        c.participants.get_mut(&MOD).unwrap().person.access = Access::Moderator;
        let clear = || {
            Msg::Annotate(Annotation::ClearDrawings {
                all: true,
                include_pinned: true,
            })
        };
        let draw = |pinned| {
            Msg::Annotate(Annotation::Drawing {
                places: vec![(0, 20, 20)],
                points: vec![(-5, 2), (5, -2)],
                times: vec![0, 700],
                pinned,
            })
        };
        c.command(OWNER, draw(true))?;
        c.command(DJ, draw(true))?;
        c.command(DJ, draw(false))?;
        c.command(
            MOD,
            Msg::Annotate(Annotation::Note {
                text: "Keep me".into(),
                places: vec![(0, 10, 10)],
                pinned: true,
            }),
        )?;
        assert_eq!(c.marks.len(), 4);
        let revision = c.mark_revision;
        c.command(DJ, clear())?;
        c.command(
            DJ,
            Msg::Annotate(Annotation::ClearDrawings {
                all: false,
                include_pinned: true,
            }),
        )?;
        assert_eq!(c.mark_revision, revision);
        assert_eq!(c.marks.len(), 4);
        c.command(actor, Msg::Annotate(old.clone()))?;
        assert_eq!(c.marks.len(), 3);
        c.command(DJ, draw(false))?;
        let before = c.mark_revision;
        c.command(actor, clear())?;
        assert_eq!(c.mark_revision, before + 1);
        assert_eq!(c.marks.len(), 1);
        assert!(matches!(
            &c.marks[0].message,
            Annotation::Note { pinned: true, .. }
        ));
    }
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
            times: vec![0, 700],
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
        Msg::Annotate(Annotation::ClearDrawings {
            all: true,
            include_pinned: false,
        }),
    )?;
    assert_eq!(c.marks.len(), annotations::MAX_PINS);
    assert!(c.marks.iter().all(|m| m.message.pinned()));
    Ok(())
}

fn say(c: &mut Clock, who: Actor, text: &str) -> Result<u64> {
    c.now += 2 * u64::from(RATE);
    c.command(who, Msg::Annotate(Annotation::Chat { text: text.into() }))?;
    Ok(c.chat.back().unwrap().id)
}

#[test]
fn only_the_author_or_a_moderator_deletes_a_message_and_the_clock_keeps_no_text() -> Result<()> {
    let mut c = setup(4);
    c.participants.get_mut(&MOD).unwrap().person.access = Access::Moderator;
    listen(&mut c, 9, "");
    let [owner, peer, _, listener] = attach_peers(&mut c)?;
    let read = |out: &Outbox| -> Result<Vec<Msg>> {
        out.try_iter()
            .map(|p| Ok(serde_json::from_slice(&p)?))
            .collect()
    };
    let delete = |id| Msg::Annotate(Annotation::DeleteChat { id });
    let mine = say(&mut c, DJ, "First")?;
    let theirs = say(&mut c, OWNER, "Second")?;
    let third = say(&mut c, DJ, "Third")?;
    assert!(mine < theirs && theirs < third);
    let got = read(&owner)?;
    assert!(matches!(&got[..], [Msg::Said(DJ, id, _), Msg::Said(OWNER, ..), _] if *id == mine));
    peer.try_iter().for_each(drop);

    c.command(DJ, delete(theirs))?;
    c.command(EXTRA, delete(mine))?;
    c.command(LISTENER, delete(mine))?;
    assert!(owner.is_empty(), "Not theirs to delete");
    c.command(DJ, delete(mine))?;
    c.command(OWNER, delete(mine))?;
    c.command(MOD, delete(theirs))?;
    c.command(OWNER, delete(third))?;
    let gone: Vec<_> = read(&owner)?
        .into_iter()
        .map(|m| match m {
            Msg::Annotated(who, Annotation::DeleteChat { id }) => (who, id),
            _ => panic!("Unexpected message"),
        })
        .collect();
    assert_eq!(gone, [(DJ, mine), (MOD, theirs), (OWNER, third)]);
    assert!(listener.is_empty());
    let kept = serde_json::to_string(&c.chat)?;
    assert!(!kept.contains("First") && !kept.contains("Second"));

    // A desk that was away learns what was deleted.
    peer.try_iter().for_each(drop);
    let p = c.participants.get_mut(&DJ).unwrap();
    p.joining = true;
    p.person.live = false;
    c.command(DJ, Msg::Live(0))?;
    let back = read(&peer)?
        .into_iter()
        .filter(|m| matches!(m, Msg::Annotated(_, Annotation::DeleteChat { .. })))
        .count();
    assert_eq!(back, 3);
    for _ in 0..30 {
        say(&mut c, DJ, "More")?;
    }
    assert_eq!(c.chat.len(), annotations::MAX_CHAT);
    c.manage(OWNER, Manage::Annotations { enabled: false })?;
    assert!(c.chat.is_empty());
    Ok(())
}

#[test]
fn pings_reach_the_other_djs_and_are_limited() -> Result<()> {
    let mut c = setup(4);
    listen(&mut c, 9, "");
    let [owner, sender, _, listener] = attach_peers(&mut c)?;
    let ping = || {
        Msg::Annotate(Annotation::Ping {
            places: vec![(12, 250, 750), (0, 100, 900)],
        })
    };
    let got = |out: &Outbox| out.try_iter().count();
    c.command(LISTENER, ping())?;
    assert_eq!(got(&owner), 0, "a listener cannot annotate or ping");
    c.command(DJ, ping())?;
    let bytes = owner.try_iter().next().unwrap();
    assert!(matches!(
        serde_json::from_slice(&bytes)?,
        Msg::Annotated(DJ, Annotation::Ping { places }) if places[0] == (12, 250, 750)
    ));
    assert_eq!((got(&sender), got(&listener)), (0, 0));
    c.now += u64::from(RATE);
    let mut seen = 0;
    for _ in 0..9 {
        c.command(DJ, ping())?;
        seen += got(&owner);
    }
    assert_eq!(seen, 4);
    c.now += u64::from(RATE);
    c.command(DJ, ping())?;
    assert_eq!(got(&owner), 1);
    assert!(c.marks.is_empty());
    assert_eq!((c.mark_revision, c.seq), (0, 0));
    c.manage(OWNER, Manage::Annotations { enabled: false })?;
    c.command(DJ, ping())?;
    assert_eq!(got(&owner), 0);
    Ok(())
}
