use super::*;

/// A desktop guest's client on queued sockets, and what it sends.
pub(super) fn guest() -> Result<(Client, SessionLink, Arc<socket::Outbox>)> {
    let route = Route {
        coded: false,
        room: None,
        network: Network::default(),
        addr: std::net::SocketAddrV4::new(Ipv4Addr::LOCALHOST, 1),
        key: [0; 32],
        admission: [0; 16],
    };
    let (_session, c, _, _) = Client::new(
        Library::default(),
        route,
        "Guest".into(),
        None,
        Faults::default(),
        [1; 16],
    );
    let (control, sent) = Port::queued(false, Build::default(), 0)?;
    let (bulk, _pages) = Port::queued(true, Build::default(), 0)?;
    let link = SessionLink {
        pair: 1,
        control,
        bulk,
    };
    Ok((c, link, sent))
}

fn step(at: u64, seq: u64) -> Move {
    Move {
        event: Event {
            at,
            seq,
            who: Actor::System,
            change: Change::new(0, Op::Headroom, 0.),
            board: Board::default(),
        },
        slots: [None; DECKS],
    }
}

// A real set: 27 minutes of journal, and a slower computer that mixes
// only twice as fast as real time joins at its end. The join replays the
// 20 s preroll, not the set, and goes live at the newest pulse.
#[test]
fn a_late_desktop_join_mixes_the_preroll_and_goes_live_in_time() -> Result<()> {
    let (mut c, link, _sent) = guest()?;
    c.playout = Playout::Internet;
    let span = 27 * 60 * u64::from(RATE);
    let mut seq = 400;
    let mut host = span + u64::from(RATE);
    c.message(&link, Msg::First(host))?;
    c.message(
        &link,
        Msg::History((1..=seq).map(|s| step(s * span / seq, s)).collect()),
    )?;
    c.message(&link, Msg::CatchUp(host))?;
    let (.., w) = c.warm.as_ref().context("a desktop join warms in steps")?;
    assert_eq!(
        host - w.mix.frame,
        rejoin::SETTLE,
        "replays only the preroll"
    );
    let mut steps = 0;
    while c.warm.is_some() {
        // The room moves on while this computer mixes one step. A move
        // can land between two pulses.
        host += WARM_STEP / 2;
        c.message(&link, Msg::Pulse(host))?;
        seq += 1;
        c.message(&link, Msg::Commit(Box::new(step(host + 100, seq))))?;
        c.chase(&link)?;
        steps += 1;
        assert!(steps < 1000, "never caught up");
    }
    // The pulses that arrived during the last step.
    host += WARM_STEP / 2;
    c.message(&link, Msg::Pulse(host))?;
    c.measure()?;
    seq += 1;
    c.message(&link, Msg::Commit(Box::new(step(host, seq))))?;
    assert_eq!(c.live.lock().mix.accepted_sequence(), seq);
    Ok(())
}

// Seen in a real room: a 14-bit crossfader sweep reached the room as 27
// commits in 50 ms. A sweep now sends its first and newest positions at
// most once per interval, and a press still follows the moves before it.
#[test]
fn a_crossfader_sweep_sends_one_move_per_interval() -> Result<()> {
    let (mut c, link, sent) = guest()?;
    let moves = || -> Result<Vec<(Op, f64)>> {
        let mut out = vec![];
        for b in sent.try_iter() {
            if let Msg::Action { m, .. } = serde_json::from_slice(&b)? {
                out.push((m.op, m.value));
            }
        }
        Ok(out)
    };
    let cross = |v: f64| Local::Change(Box::new(Change::new(0, Op::Cross, v)), false);
    // Not live: dropped, never held for later.
    c.local(&link, cross(0.5));
    c.settle(&link, true);
    assert!(moves()?.is_empty());
    c.status.lock().online = true;
    let mut swept = vec![];
    for i in 0..27 {
        c.given = i as f64 * 50. / 27.;
        c.local(&link, cross(0.826 + i as f64 * 0.174 / 26.));
        c.settle(&link, false);
        // Each leaves at once: what waits gives way (`Outbox`).
        swept.append(&mut moves()?);
    }
    // Sent at 0 ms and 31 ms; the newest waits out its interval.
    assert_eq!(swept.len(), 2, "{swept:?}");
    assert_eq!(swept[0], (Op::Cross, 0.826));
    c.given = 62.;
    c.settle(&link, false);
    let last = moves()?;
    assert_eq!(last.len(), 1);
    assert!((last[0].1 - 1.).abs() < 1e-9, "the last position arrives");
    c.given = 70.;
    c.local(&link, cross(0.2));
    c.local(
        &link,
        Local::Change(Box::new(Change::new(1, Op::Pause, 0.)), false),
    );
    assert_eq!(moves()?, [(Op::Cross, 0.2), (Op::Pause, 0.)]);
    // A quantised kill right after a knob move is sent, never merged.
    let low = |v: f64, q: bool| {
        let mut m = Change::new(0, Op::Low, v);
        m.next_beat = q;
        Local::Change(Box::new(m), false)
    };
    c.local(&link, low(0.4, false));
    c.local(&link, low(0., true));
    c.local(&link, low(0.3, false));
    c.given = 200.;
    c.settle(&link, false);
    assert_eq!(moves()?, [(Op::Low, 0.4), (Op::Low, 0.), (Op::Low, 0.3)]);
    Ok(())
}
