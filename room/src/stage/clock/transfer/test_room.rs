//! Small rooms, simulated page delivery and reusable transfer setups.
use super::*;

pub(super) fn room() -> Clock {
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
#[test]
fn a_public_preview_never_supplies_a_private_loads_label() -> Result<()> {
    let mut c = room();
    let card = Card {
        id: Id([97; 32]),
        title: "Public label".into(),
        artist: "Artist".into(),
        key: "4B".into(),
        sound: Some("alternate label".into()),
        ..Default::default()
    };
    let original = c.reserve(OWNER, card.clone(), Reason::Hover, 1)?;
    let mut locked = card.clone();
    locked.masked = true;
    let hidden = c.reserve(OWNER, locked, Reason::Load, 2)?;
    assert_ne!(hidden, original);
    let prepared = &c.cache[&hidden].card;
    assert_eq!(prepared.title, "Private track");
    assert!(prepared.artist.is_empty() && prepared.sound.is_none());
    assert_eq!(prepared.key, card.key);
    assert_eq!(c.reserve(OWNER, card, Reason::Load, 3)?, original);
    Ok(())
}

pub(super) fn select(c: &mut Clock, who: Actor, side: usize, stamp: u8) -> Result<Key> {
    select_at(c, who, side, stamp, 0)
}
pub(super) fn select_at(
    c: &mut Clock,
    who: Actor,
    side: usize,
    stamp: u8,
    cue: usize,
) -> Result<Key> {
    let id = Id([stamp; 32]);
    let marks = Marks {
        cue: cue as f64,
        ..Default::default()
    };
    let ticket = c.participants[&who].ticket + 1;
    let rev = c.board.decks[side].rev + 1;
    c.command(
        who,
        Msg::Action {
            m: Box::new(Change::select(side, id, marks, rev)),
            card: Some(Box::new(Card {
                id,
                cue,
                frames: 48 * PAGE,
                ..Card::default()
            })),
            ticket,
        },
    )?;
    Ok(c.tracks[side].unwrap())
}
pub(super) fn publish(c: &mut Clock, key: Key, ready: std::ops::Range<usize>) -> Result<()> {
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
            audio: None,
            grid: None,
            match_gain: None,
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
            .insert((key, index), c.now);
        c.upload(who, b, digest)?;
        c.participants
            .get_mut(&other)
            .unwrap()
            .receiving
            .insert((key, index), c.now);
        c.ack(other, key, index, digest)?;
    }
    c.apply_ready();
    Ok(())
}
pub(super) fn act(c: &mut Clock, who: Actor, side: usize, op: Op, x: f64) -> Result<()> {
    let ticket = c.participants[&who].ticket + 1;
    c.command(
        who,
        Msg::Action {
            ticket,
            m: Box::new(Change::new(side, op, x).on(&c.board.decks[side])),
            card: None,
        },
    )
}

pub(super) fn two_suppliers() -> Result<(Clock, Key)> {
    let mut c = room();
    let partial = select(&mut c, OWNER, 0, 41)?;
    publish(&mut c, partial, 0..12)?;
    let complete = select(&mut c, FRIEND, 1, 42)?;
    publish(&mut c, complete, 0..48)?;
    let pending = select(&mut c, OWNER, 2, 43)?;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    act(&mut c, FRIEND, 1, Op::Play, 0.)?;
    Ok((c, pending))
}

/// Pages on the wire, with their arrival time.
pub(super) type Mail = std::collections::BTreeMap<(Actor, Key, usize), u64>;
/// Send what the clock wants now. FRIEND's pages take `ms`,
/// or wait while its link is `down`. OWNER's take no time.
pub(super) fn deliver(c: &mut Clock, mail: &mut Mail, ms: u64, down: bool) -> Result<()> {
    c.distribute()?;
    for who in [OWNER, FRIEND] {
        let delay = if who == FRIEND { ms * 48 } else { 0 };
        let p = &c.participants[&who];
        let wire: Vec<_> = p
            .issued
            .iter()
            .map(|page| (page, true))
            .chain(p.receiving.iter().map(|page| (page, false)))
            .map(|(&(key, page), up)| (key, page, up))
            .collect();
        for (key, page, up) in wire {
            let due = *mail.entry((who, key, page)).or_insert(c.now + delay);
            if c.now < due || down && who == FRIEND {
                continue;
            }
            mail.remove(&(who, key, page));
            let b = media::pack(key, page, &vec![[0.125, -0.5]; PAGE]);
            let digest = media::digest(&b);
            if up {
                c.upload(who, b, digest)?;
            } else {
                c.ack(who, key, page, digest)?;
            }
        }
    }
    Ok(())
}
/// Between two answers in these rooms.
const HALF: u64 = 24_000;
pub(super) fn late(c: &mut Clock) -> Result<()> {
    c.now += u64::from(RATE);
    for ms in [30, 250] {
        c.command(FRIEND, Msg::Pong(c.now - ms * 48))?;
        c.now += HALF;
    }
    Ok(())
}

pub(super) fn spare_queue() -> Result<(Clock, Key)> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 9)?;
    publish(&mut c, key, 0..12)?;
    for j in 12..48 {
        let b = media::pack(key, j, &vec![[0.; 2]; PAGE]);
        let digest = media::digest(&b);
        c.cache.get_mut(&key).unwrap().pages[j] = Some(Page::Packed(b, digest));
    }
    Ok((c, key))
}

pub(super) fn answer(c: &mut Clock, ms: u64) {
    c.now += HALF;
    for who in [OWNER, FRIEND] {
        c.command(who, Msg::Pong(c.now - ms * 48)).unwrap();
    }
}

pub(super) fn sent(c: &mut Clock) -> Vec<usize> {
    c.distribute().unwrap();
    c.fill_spare(0);
    let p = c.participants.get_mut(&FRIEND).unwrap();
    p.next_spare = 0;
    let mut pages: Vec<_> = p.receiving.drain().map(|(_, j)| j).collect();
    pages.sort_unstable();
    pages
}

pub(super) fn linked_track(c: &mut Clock, stamp: u8) -> Result<Spec> {
    let key = select(c, OWNER, 0, stamp)?;
    let id = c.cache[&key].card.id;
    let spec = Spec {
        key,
        id,
        frames: 48 * PAGE,
        peaks: vec![],
        audio: None,
        grid: None,
        match_gain: None,
    };
    c.publish(OWNER, spec.clone())?;
    c.ack(OWNER, key, usize::MAX - 1, id)?;
    Ok(spec)
}

pub(super) fn first_pages(c: &mut Clock, spec: &Spec) -> Result<Clip> {
    let key = spec.key;
    let id = spec.id;
    c.distribute()?;
    assert!(!c.board.decks[0].ready());
    let mut pages: Vec<_> = c.participants[&OWNER].issued.iter().copied().collect();
    pages.sort_unstable();
    assert_eq!(
        pages,
        (0..=media::LEAD).map(|i| (key, i)).collect::<Vec<_>>()
    );
    let clip = Clip::paged(id, spec.frames, vec![])?;
    for (_, i) in pages {
        let samples = vec![[0.125, -0.5]; PAGE];
        let bytes = media::pack(key, i, &samples);
        clip.publish(i, samples.into())?;
        c.upload(OWNER, bytes.clone(), media::digest(&bytes))?;
    }
    c.distribute()?;
    assert!(c.board.decks[0].ready());
    assert_eq!(c.loading(0).unwrap().prepared, media::LEAD + 1);
    assert_eq!(c.participants[&OWNER].receiving.len(), 0);
    Ok(clip)
}

pub(super) fn studio_report(d: &Deck, stamp: u8) -> Msg {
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
}

pub(super) fn approve(ticket: u64, side: usize, id: Id) -> Msg {
    Msg::LibraryApproval {
        ticket,
        requester: FRIEND,
        side,
        card: Box::new(Card {
            id,
            ..Default::default()
        }),
        marks: Box::default(),
        has_grid: false,
        no_tempo: true,
    }
}
