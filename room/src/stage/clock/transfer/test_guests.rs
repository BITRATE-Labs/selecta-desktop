//! Joining, checking a local copy and taking over a partial transfer.
use super::*;

pub(super) const OTHER: Actor = Actor::Dj(3);

#[test]
fn replay_borrows_spare_bandwidth_but_stops_on_a_late_link() -> Result<()> {
    let (mut c, key) = played_regions()?;
    for id in 3..=20 {
        let who = Actor::Dj(id);
        waiting_desktop(&mut c, who, key)?;
        c.participants.get_mut(&who).unwrap().person.live = true;
    }
    let recovering = c.participants.get_mut(&OTHER).unwrap();
    recovering.backfill = vec![(key, vec![[9, 12]])];
    c.distribute()?;
    let ordinary = Actor::Dj(4);
    let next = c.participants[&OTHER].next_spare;
    assert!(c.participants[&OTHER].receiving.contains(&(key, 9)));
    assert!(next < c.now + spare_period(20));
    assert!(c.participants[&ordinary].next_spare > c.now + spare_period(20));

    c.now = next;
    let peer = c.participants.get_mut(&OTHER).unwrap();
    peer.rtt_usual = Some(30);
    peer.rtt_seen = c.now;
    peer.person.rtt_ms = 250;
    c.distribute()?;
    assert!(!c.participants[&OTHER].receiving.contains(&(key, 10)));
    c.participants.get_mut(&OTHER).unwrap().person.rtt_ms = 30;
    c.distribute()?;
    assert!(c.participants[&OTHER].receiving.contains(&(key, 10)));
    assert!(!c.participants[&ordinary].receiving.contains(&(key, 10)));
    Ok(())
}

#[test]
fn a_complete_transfer_starts_sending_again_as_soon_as_a_guest_needs_audio() -> Result<()> {
    let (mut c, key) = played_regions()?;
    assert!(c.delivered());
    let (_control, pages) = waiting_desktop(&mut c, OTHER, key)?;
    assert!(!c.delivered());
    c.distribute()?;
    assert!(pages.try_iter().next().is_some());
    Ok(())
}

pub(super) fn played_regions() -> Result<(Clock, Key)> {
    let mut c = room();
    let key = select(&mut c, OWNER, 0, 41)?;
    publish(&mut c, key, 0..48)?;
    let play = |c: &mut Clock, page: usize| -> Result<()> {
        act(c, OWNER, 0, Op::Seek, (page * PAGE) as f64)?;
        c.apply_ready();
        act(c, OWNER, 0, Op::Play, 0.)?;
        c.advance(c.now + 960)?;
        assert_eq!(c.board.decks[0].pos as usize / PAGE, page);
        Ok(())
    };
    play(&mut c, 10)?;
    act(&mut c, OWNER, 0, Op::Pause, 0.)?;
    c.advance(135 * u64::from(RATE))?;
    play(&mut c, 22)?;
    act(&mut c, OWNER, 0, Op::Pause, 0.)?;
    play(&mut c, 41)?;
    Ok((c, key))
}

pub(super) fn waiting_desktop(
    c: &mut Clock,
    guest: Actor,
    key: Key,
) -> Result<(Arc<socket::Outbox>, Arc<socket::Outbox>)> {
    let (mut control, sent) = Port::queued(false, Build::default(), 0)?;
    control.skip = false;
    let (bulk, pages) = Port::queued(true, Build::default(), 0)?;
    let mut peer = Peer::default();
    peer.person.role = guest;
    peer.person.connected = true;
    peer.ports = Channel {
        control: Some(control),
        bulk: Some(bulk),
    };
    let mut has = vec![true; 48];
    has[9..12].fill(false);
    peer.has.insert(key, has);
    c.participants.insert(guest, peer);
    Ok((sent, pages))
}

pub(super) fn check_backfill(
    c: &mut Clock,
    sent: &socket::Outbox,
    guest: Actor,
    key: Key,
) -> Result<()> {
    let messages = sent
        .try_iter()
        .map(|bytes| serde_json::from_slice::<Msg>(&bytes))
        .collect::<Result<Vec<_>, _>>()?;
    assert!(matches!(messages.first(), Some(Msg::First(_))));
    let Some(Msg::Settle(at, missing)) = messages.last() else {
        bail!("missing replay ranges")
    };
    assert_eq!(*at, c.now);
    assert_eq!(missing, &[(key, vec![[9, 12]])]);
    c.distribute()?;
    assert!(c.participants[&guest].receiving.contains(&(key, 9)));
    // An out-of-order acknowledgement leaves the gap. The key can remain
    // loaded for a cue after leaving the deck, until the room forgets it.
    let peer = c.participants.get_mut(&guest).unwrap();
    peer.has.get_mut(&key).unwrap()[10] = true;
    peer.hints[0] = Some(key);
    c.tracks[0] = None;
    c.prune();
    c.distribute()?;
    assert_eq!(&c.participants[&guest].backfill, missing);
    let peer = c.participants.get_mut(&guest).unwrap();
    peer.has.get_mut(&key).unwrap()[9] = true;
    c.distribute()?;
    assert_eq!(c.participants[&guest].backfill, [(key, vec![[11, 12]])]);
    c.participants.get_mut(&guest).unwrap().hints[0] = None;
    c.prune();
    assert!(c.participants[&guest].backfill.is_empty());
    Ok(())
}

pub(super) fn long_set() -> Result<Clock> {
    let mut c = room();
    let span = 27 * 60 * u64::from(RATE);
    for i in 1..=200 {
        c.advance(i * span / 200)?;
        c.commit(Actor::System, Change::new(0, Op::Headroom, (i % 2) as f64))?;
    }
    c.advance(span + u64::from(RATE))?;
    Ok(c)
}

fn replay(c: &mut Clock, skip: bool, older: Option<u64>) -> Result<Arc<socket::Outbox>> {
    let who = Actor::Dj(3);
    let (mut port, sent) = Port::queued(false, Build::default(), 0)?;
    port.skip = skip;
    let peer = Peer {
        person: Person {
            role: who,
            connected: true,
            ..Default::default()
        },
        ports: Channel {
            control: Some(port),
            bulk: None,
        },
        ..Default::default()
    };
    c.participants.insert(who, peer);
    c.admit();
    if let Some(seq) = older {
        c.command(who, Msg::Older(seq))?;
    }
    c.participants.remove(&who);
    Ok(sent)
}

pub(super) fn guest_history(c: &mut Clock, skip: bool, older: Option<u64>) -> Result<Vec<Move>> {
    let sent = replay(c, skip, older)?;
    let mut moves = vec![];
    for b in sent.try_iter() {
        if let Msg::History(mut part) = serde_json::from_slice(&b)? {
            moves.append(&mut part)
        }
    }
    Ok(moves)
}

#[test]
fn a_guest_receives_ordered_batches_of_moves_then_speech() -> Result<()> {
    let mut c = long_set()?;
    let mut coder = Coder::default();
    for i in 0..513 {
        let at = i * SPOKEN as u64;
        c.air
            .spoken
            .push_back(Spoken::new(at, &[900; SPOKEN], &mut coder));
    }
    let sent = replay(&mut c, false, None)?;
    let mut messages = sent
        .try_iter()
        .map(|b| serde_json::from_slice::<Msg>(&b).unwrap());
    assert!(matches!(messages.next(), Some(Msg::First(at)) if at == c.now));
    let mut moves = c.journal.iter();
    for size in [48, 48, 48, 48, 8] {
        let Some(Msg::History(batch)) = messages.next() else {
            bail!("Expected moves")
        };
        assert_eq!(batch.len(), size);
        for m in batch {
            assert_eq!(m.event.seq, moves.next().unwrap().event.seq);
        }
    }
    assert!(moves.next().is_none());
    let mut voice = c.air.spoken.iter();
    for size in [256, 256, 1] {
        let Some(Msg::Spoken(batch)) = messages.next() else {
            bail!("Expected voice")
        };
        assert_eq!(batch.len(), size);
        for s in batch {
            assert_eq!(s.at, voice.next().unwrap().at);
        }
    }
    assert!(voice.next().is_none());
    assert!(matches!(messages.next(), Some(Msg::CatchUp(at)) if at == c.now));
    assert!(messages.next().is_none());
    Ok(())
}

pub(super) fn group() -> Result<(Clock, Vec<Arc<socket::Outbox>>)> {
    let mut c = room();
    c.participants.insert(OTHER, Peer::default());
    let mut lanes = vec![];
    for who in [OWNER, FRIEND, OTHER] {
        let (control, sent) = Port::queued(false, Build::default(), 0)?;
        let p = c.participants.get_mut(&who).unwrap();
        p.person = Person {
            role: who,
            live: true,
            connected: true,
            ..Default::default()
        };
        p.ports.control = Some(control);
        lanes.push(sent);
    }
    Ok((c, lanes))
}

pub(super) fn check_hashes(
    c: &mut Clock,
    lanes: &[Arc<socket::Outbox>],
    audio: Id,
    wrong: Id,
) -> Result<Key> {
    let told = |lane: &Arc<socket::Outbox>| {
        let decoded = |b: &Bytes| b.starts_with(b"{\"Decoded\"");
        lane.try_iter().filter(decoded).count()
    };
    let key = select(c, OWNER, 0, 41)?;
    c.command(OWNER, Msg::Decoded(key, audio))?;
    assert!(c.cache[&key].spec.is_none(), "nothing to describe yet");
    publish(c, key, 0..12)?;
    // A guest cannot name the hash, and an unknown track is no error.
    c.command(FRIEND, Msg::Decoded(key, audio))?;
    c.command(FRIEND, Msg::Decoded(99, audio))?;
    assert!(!c.cached_by(FRIEND, key, 12) && !c.cached_by(OTHER, key, 0));
    c.command(OWNER, Msg::Decoded(key, audio))?;
    c.command(OWNER, Msg::Decoded(key, wrong))?;
    let counts: Vec<_> = lanes.iter().map(told).collect();
    assert_eq!(counts, [0, 1, 1], "once each");
    c.command(FRIEND, Msg::Decoded(key, wrong))?;
    assert!(!c.cached_by(FRIEND, key, 12));
    c.command(FRIEND, Msg::Decoded(key, audio))?;
    assert!((0..48).all(|i| c.cached_by(FRIEND, key, i)));
    assert!(!c.cached_by(OTHER, key, 0), "the others still download");
    assert!(!c.all_have(key, 12, false), "one DJ still needs it");
    Ok(key)
}

pub(super) fn check_inherited(c: &mut Clock, key: Key, audio: Id) -> Result<()> {
    // The clock moves to that guest. It has its own copy to give, but the new
    // clock only counts what this one had, until it is told again.
    c.participants
        .get_mut(&OTHER)
        .unwrap()
        .has
        .insert(key, (0..48).map(|i| i < 12).collect());
    c.apply_ready();
    let edits = c.describe_audio()?;
    assert_eq!(edits[0].covered, [[0, 12]]);
    let spec = c.cache[&key].spec.clone().unwrap();
    let clip = Clip::paged(spec.id, spec.frames, vec![])?;
    clip.adopt(Arc::new(Clip::new(
        spec.id,
        vec![[0.125, -0.5]; spec.frames],
    )))?;
    let mut next = room();
    next.tracks = c.tracks;
    next.inherit_audio(
        edits,
        &rejoin::Clips::from([(key, Arc::new(clip))]),
        &HashMap::from([(key, spec)]),
    )?;
    let same = media::pack(key, 5, &vec![[0.125, -0.5]; PAGE]);
    assert_eq!(next.cache[&key].bytes(key, 5), same);
    assert!(!next.cached_by(FRIEND, key, 12));
    next.command(FRIEND, Msg::Decoded(key, audio))?;
    assert!((0..48).all(|i| next.cached_by(FRIEND, key, i)));
    Ok(())
}

pub(super) fn pages_requested(c: &mut Clock, steps: usize) -> Result<HashSet<usize>> {
    let mut asked = HashSet::new();
    for _ in 0..steps {
        c.now += FILL_INTERVAL;
        c.distribute()?;
        let wanted: Vec<_> = c.participants[&OWNER].issued.iter().copied().collect();
        for (key, i) in wanted {
            asked.insert(i);
            let b = media::pack(key, i, &vec![[0.125, -0.5]; PAGE]);
            let digest = media::digest(&b);
            c.upload(OWNER, b, digest)?;
        }
        let sent: Vec<_> = c.participants[&FRIEND].receiving.iter().copied().collect();
        for (key, i) in sent {
            let digest = media::digest(&c.cache[&key].bytes(key, i));
            c.ack(FRIEND, key, i, digest)?;
        }
    }
    Ok(asked)
}

pub(super) fn check_new_guest(c: &mut Clock, key: Key) -> Result<()> {
    // The supplier leaves. The other DJ has it for a new one, and
    // a listener who has it too is never asked.
    let mut listener = Peer::default();
    listener.person.connected = true;
    listener.person.access = Access::Listener;
    listener.has.insert(key, vec![true; 48]);
    c.participants.insert(Actor::Dj(0), listener);
    c.depart(OWNER);
    assert!(!c.loading(0).unwrap().incomplete);
    let late = Actor::Dj(3);
    c.participants.insert(late, Peer::default());
    c.participants.get_mut(&late).unwrap().person.connected = true;
    c.ack(late, key, usize::MAX - 1, Id([41; 32]))?;
    c.distribute()?;
    assert!(c.participants[&FRIEND].issued.len() > 0);
    Ok(())
}

pub(super) fn downloads_from_cache(c: &mut Clock, guest: Actor, key: Key) -> Result<()> {
    let (bulk, pages) = Port::queued(true, Build::default(), 0)?;
    let mut peer = Peer::default();
    peer.person.role = guest;
    peer.person.connected = true;
    peer.ports.bulk = Some(bulk);
    c.participants.insert(guest, peer);
    c.ack(guest, key, usize::MAX - 1, c.cache[&key].card.id)?;
    for _ in 0..10 {
        c.distribute()?;
        for page in pages.try_iter() {
            let (k, i) = media::inspect(&page)?;
            c.ack(guest, k, i, media::digest(&page))?;
        }
    }
    Ok(())
}

pub(super) fn check_remaining_playback(room: &mut Clock, key: Key, id: Id) -> Result<()> {
    assert!(!room.ready_at(key, 20 * PAGE));
    act(room, OWNER, 0, Op::Play, 0.)?;
    room.distribute()?;
    assert!(room.participants[&OWNER].issued.len() > 0);
    for n in 1..=5 {
        room.advance((n * PAGE) as u64)?;
    }
    assert!(!room.board.decks[0].playing);
    assert!(room.board.decks[0].pos < 5. * PAGE as f64);
    room.ack(OWNER, key, usize::MAX, id)?;
    assert!(room.ready_at(key, 20 * PAGE));
    Ok(())
}
