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

#[test]
fn transport_uses_one_ticket() -> Result<()> {
    let (mut client, link, sent) = guest()?;
    let who = client.status.lock().role;
    let press = DeckPress {
        decks: (0..4)
            .map(|i| {
                let id = Id([i as u8 + 12; 32]);
                client.live.lock().mix.board.decks[i] = Deck {
                    id,
                    owner: Some(who),
                    rev: 1,
                    length: 48000,
                    playing: true,
                    ..Deck::default()
                };
                (i, id, 1)
            })
            .collect(),
        action: Transport::Stop { sampler: false },
        input: InputSource::Mouse,
    };
    client.action(&link, Local::Transport(press))?;
    assert!(
        matches!(serde_json::from_slice::<Msg>(&sent.pop(true).unwrap())?,Msg::Transport{press,..} if press.decks.len()==4)
    );
    assert!(sent.pop(true).is_none());
    Ok(())
}

#[test]
fn a_private_load_removes_labels_before_writing_to_the_socket() -> Result<()> {
    let (mut client, link, sent) = guest()?;
    let id = Id([43; 32]);
    let entry = Entry {
        id,
        title: "Hidden title".into(),
        artist: "Hidden artist".into(),
        key: "8A".into(),
        path: "Hidden path".into(),
        marks: Marks {
            bpm: 137.,
            cue: 86.,
            drop: 103.,
            ..Default::default()
        },
        has_grid: true,
        tagged: true,
        meta: [("TotalTime".into(), "180".into())].into(),
    };
    let load = Change::select(0, id, entry.marks, 1);
    client.lib.entries.write().insert(id, entry);
    for delivery in [Delivery::HideTitle, Delivery::Once] {
        client.action(&link, Local::Change(Box::new(load), delivery))?;
        let bytes = sent.pop(true).unwrap();
        let Msg::Action {
            m, card: Some(c), ..
        } = serde_json::from_slice(&bytes)?
        else {
            panic!("missing selection")
        };
        assert_eq!(m.marks.unwrap().bpm, 137.);
        assert_eq!((c.cue, c.drop), (86, 103));
        assert_eq!(c.key, "8A");
        if delivery == Delivery::HideTitle {
            assert!(!String::from_utf8_lossy(&bytes).contains("Hidden"));
            assert_eq!(c.title, "Private track");
            assert!(c.masked && c.artist.is_empty() && c.sound.is_none());
        } else {
            assert_eq!(c.title, "Hidden title");
            assert_eq!(c.artist, "Hidden artist");
            assert!(!c.masked);
        }
    }
    Ok(())
}

fn download(value: f32, frames: usize) -> media::Download {
    let b = media::pack(7, 0, &vec![[value; 2]; frames]);
    media::Download::read(&b, media::digest(&b)).unwrap()
}

fn prepare_download(c: &mut Client, link: &SessionLink) -> Result<Arc<Clip>> {
    let spec = Spec {
        key: 7,
        id: Id([7; 32]),
        frames: 257,
        peaks: vec![],
        audio: None,
        grid: None,
        match_gain: None,
    };
    c.message(link, Msg::Prepare(spec))?;
    Ok(c.clips[&7].clone())
}

#[test]
fn downloaded_audio_and_the_clock_do_not_wait_for_the_waveform() -> Result<()> {
    let (mut c, mut link, sent) = guest()?;
    let (draw, pending) = bounded(1);
    c.waveforms = Some(draw);
    let clip = prepare_download(&mut c, &link)?;
    sent.try_iter().for_each(drop);
    let current = Input::Download(link.pair, download(0.5, 257));
    c.input(&mut link, &mut crossbeam_channel::never(), current)?;
    assert_eq!(clip.frame(0), [0.5; 2]);
    assert!(!clip.picture().whole);
    let receipt: Msg = serde_json::from_slice(&sent.pop(true).unwrap())?;
    assert!(matches!(receipt, Msg::Have(7, 0, _)));
    c.syncing = false;
    c.message(&link, Msg::Pulse(960))?;
    assert_eq!(c.live.lock().clock.as_ref().unwrap().through, 960);
    let (weak, page) = pending.try_recv()?;
    weak.upgrade().unwrap().measure(page);
    assert!(clip.picture().whole);
    Ok(())
}

#[test]
fn downloaded_pages_belong_to_one_connection_and_cannot_change() -> Result<()> {
    let (mut c, mut link, sent) = guest()?;
    let clip = prepare_download(&mut c, &link)?;
    sent.try_iter().for_each(drop);
    let stale = Input::Download(link.pair + 1, download(0.5, 257));
    c.input(&mut link, &mut crossbeam_channel::never(), stale)?;
    assert!(c.downloaded(&link, download(0.5, 256)).is_err());
    assert!(clip.page(0).is_none() && sent.is_empty());
    c.downloaded(&link, download(0.5, 257))?;
    c.downloaded(&link, download(0.5, 257))?;
    assert_eq!(c.fetched[&7].0, 1);
    assert!(c.downloaded(&link, download(0.25, 257)).is_err());
    assert_eq!(clip.frame(0), [0.5; 2]);
    Ok(())
}

#[test]
fn a_full_waveform_queue_still_fills_the_picture() -> Result<()> {
    let (mut c, link, _) = guest()?;
    let clip = prepare_download(&mut c, &link)?;
    let (draw, _paused) = bounded(0);
    c.waveforms = Some(draw);
    c.downloaded(&link, download(0.25, 257))?;
    assert!(clip.picture().whole);
    Ok(())
}

#[test]
fn missing_file_explanation_stays_on_the_supplying_deck() -> Result<()> {
    let (mut c, link, sent) = guest()?;
    let id = Id([7; 32]);
    let interest = Interest::default();
    let job = interest.job(id);
    c.authorized.insert(
        23,
        LocalSource {
            _interest: interest,
            preview: None,
            problem: None,
        },
    );
    let mut selected = step(0, 1);
    selected.slots[0] = Some(23);
    selected.slots[1] = Some(24);
    for d in &mut selected.event.board.decks[..2] {
        d.id = id;
        d.rev = 5;
    }
    c.transfer.mirror.push_back(selected);
    let io = std::io::Error::new(std::io::ErrorKind::NotFound, "private path");
    c.complete(
        &link,
        Done::Source(23, job, Err(anyhow::Error::new(io).context("decode"))),
    )?;
    let report: Msg = serde_json::from_slice(&sent.pop(true).unwrap())?;
    assert!(matches!(report, Msg::Failed(23, why) if why.is_empty()));
    c.message(&link, Msg::Reject(vec![(0, id, 5), (1, id, 5)]))?;
    let error = |i: usize| c.status.lock().loading_error[i].as_ref().unwrap().2.clone();
    assert!(error(0).contains("File missing"));
    assert!(!error(0).contains("private path"));
    assert!(!error(1).contains("File missing"));
    assert!(c.local_problem(0, id, 4).is_none());
    assert!(c.local_problem(0, Id([9; 32]), 5).is_none());
    c.authorized.clear();
    assert!(c.local_problem(0, id, 5).is_none());
    Ok(())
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
    let cross = |v: f64| Local::Change(Box::new(Change::new(0, Op::Cross, v)), Delivery::Once);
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
        Local::Change(Box::new(Change::new(1, Op::Pause, 0.)), Delivery::Once),
    );
    assert_eq!(moves()?, [(Op::Cross, 0.2), (Op::Pause, 0.)]);
    // A quantised kill right after a knob move is sent, never merged.
    let low = |v: f64, q: bool| {
        let mut m = Change::new(0, Op::Low, v);
        m.next_beat = q;
        Local::Change(Box::new(m), Delivery::Once)
    };
    c.local(&link, low(0.4, false));
    c.local(&link, low(0., true));
    c.local(&link, low(0.3, false));
    c.given = 200.;
    c.settle(&link, false);
    assert_eq!(moves()?, [(Op::Low, 0.4), (Op::Low, 0.), (Op::Low, 0.3)]);
    Ok(())
}

/// A wheel reports up to a thousand times a second. The room gets the same
/// distance in a few moves, before anything that comes after it.
#[test]
fn a_turning_wheel_sends_its_distance_in_few_moves() -> Result<()> {
    let (mut c, link, sent) = guest()?;
    c.status.lock().online = true;
    let turn = |v: f64, edit: &dyn Fn(&mut Change)| {
        let mut m = Change::new(0, Op::Wheel, v);
        edit(&mut m);
        Local::Change(Box::new(m), Delivery::Once)
    };
    let press = |op| Local::Change(Box::new(Change::new(0, op, 0.)), Delivery::Once);
    let moves = || -> Vec<(Op, f64)> {
        let read = |b: socket::Bytes| match serde_json::from_slice(&b).unwrap() {
            Msg::Action { m, .. } => Some((m.op, m.value)),
            _ => None,
        };
        sent.try_iter().filter_map(read).collect()
    };
    // The first leaves at once.
    c.local(&link, turn(3.5, &|_| ()));
    assert_eq!(moves(), [(Op::Wheel, 3.5)]);
    let mut out = vec![];
    for ms in 1..=1000 {
        c.given = f64::from(ms);
        c.local(&link, turn(if ms % 7 == 0 { -9.25 } else { 4.5 }, &|_| ()));
        c.settle(&link, false);
        out.append(&mut moves());
    }
    c.local(&link, press(Op::LetGo));
    out.append(&mut moves());
    assert_eq!(out.pop(), Some((Op::LetGo, 0.)));
    assert!((60..=68).contains(&out.len()), "{}", out.len());
    let distance: f64 = out.iter().map(|m| m.1).sum();
    assert_eq!(distance, 142. * -9.25 + 858. * 4.5);
    // Turned back within one interval: nothing to say.
    c.given += 1.;
    c.local(&link, turn(2., &|_| ()));
    c.given += 1.;
    c.local(&link, turn(-2., &|_| ()));
    c.given += 50.;
    c.settle(&link, false);
    assert_eq!(moves(), []);
    // Another gesture, and a distance too long for one move, stay apart.
    c.given += 50.;
    for v in [1., 2., 3.] {
        c.local(&link, turn(v, &|_| ()));
    }
    c.local(&link, turn(4., &|m| m.rim_only = true));
    c.local(&link, turn(HZ, &|m| m.rim_only = true));
    c.settle(&link, true);
    let last: Vec<_> = moves().iter().map(|m| m.1).collect();
    assert_eq!(last, [1., 5., 4., HZ]);
    Ok(())
}
