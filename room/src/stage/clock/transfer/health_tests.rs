use super::*;
const SECOND: u64 = RATE as u64;
thread_local!(static LINES: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) });
pub(super) fn listen() {
    let _ = crate::LOG.set(|text| LINES.with_borrow_mut(|l| l.push(text.to_owned())));
    LINES.take();
}
/// The one line with this text, out of everything logged since listen().
pub(super) fn line(text: &str) -> String {
    let found = LINES.with_borrow(|l| l.iter().find(|x| x.contains(text)).cloned());
    found.unwrap_or_else(|| panic!("no {text:?} in {:#?}", LINES.take()))
}
/// OWNER leads. Both people have been in the room for a minute.
fn settled(source: Actor) -> Result<(Clock, Key, Inbox)> {
    listen();
    let mut c = room();
    c.turn.timing.leader = Some(OWNER);
    c.participants.get_mut(&FRIEND).unwrap().person.name = "Bea".into();
    let (port, _) = socket::Port::queued(false, Build::default(), 0)?;
    c.participants.get_mut(&OWNER).unwrap().ports.control = Some(port);
    // Its pages are counted when they leave. deliver() confirms them.
    let (bulk, _) = socket::Port::queued(true, Build::default(), 0)?;
    c.participants.get_mut(&FRIEND).unwrap().ports.bulk = Some(bulk);
    c.now = 60 * u64::from(RATE);
    c.watch();
    let key = select(&mut c, source, 0, 9)?;
    publish(&mut c, key, 0..5)?;
    Ok((c, key, Inbox::default()))
}
// Model the socket writer each tick, even if the receiver doesn't acknowledge
// a page. The simulation controls its latency independently of CPU load.
#[derive(Default)]
struct Inbox(Vec<String>);
impl Inbox {
    fn receive(&mut self, c: &Clock) -> Result<()> {
        if let Some(port) = &c.participants[&FRIEND].ports.bulk {
            port.outgoing().for_each(drop);
        }
        if let Some(port) = &c.participants[&OWNER].ports.control {
            for b in port.outgoing() {
                if let Msg::Update(text) = serde_json::from_slice::<Msg>(&b)? {
                    self.0.push(text);
                }
            }
        }
        Ok(())
    }
    fn run(&mut self, c: &mut Clock, seconds: u64, down: bool) -> Result<()> {
        let mut mail = Mail::new();
        for _ in 0..seconds * 50 {
            deliver(c, &mut mail, 100, down)?;
            c.advance(c.now + 960)?;
            c.watch();
            self.receive(c)?;
        }
        Ok(())
    }
    fn told(&mut self) -> Vec<String> {
        std::mem::take(&mut self.0)
    }
}

#[test]
fn a_pause_names_who_had_the_page_and_tells_the_leader_once() -> Result<()> {
    for (source, what, role) in [
        (OWNER, "gap in", "on the way to the receiver"),
        (FRIEND, "paused", "at the supplier"),
    ] {
        let (mut c, _, mut inbox) = settled(source)?;
        act(&mut c, source, 0, Op::Play, 0.)?;
        inbox.run(&mut c, 1, false)?;
        assert!(c.board.decks[0].playing);
        listen();
        inbox.run(&mut c, 8, true)?;
        // The deck goes on without its receiver, never without its supplier.
        assert_eq!(c.board.decks[0].playing, source == OWNER);
        act(&mut c, source, 0, Op::Pause, 0.)?;
        inbox.run(&mut c, 4, true)?;
        let why = line(&format!("room: {what} deck 1: "));
        assert!(why.contains(&format!("stuck {role} Dj(2)")), "{why}");
        // Everyone's state follows at once, and says how long it was stuck.
        let state = line("room: Dj(2) Member");
        assert!(state.contains(" waiting up to "), "{state}");
        assert!(state.contains(" s of deck 1 "), "{state}");
        assert_eq!(inbox.told(), [""; 0], "one stall is not a slow connection");
        listen();
        for _ in 0..3 {
            assert!(act(&mut c, source, 0, Op::Scrub, 1.).is_err());
        }
        line("room: refused a move on deck 1: ");
        let refusals = LINES.with_borrow(|l| l.iter().filter(|x| x.contains("refused")).count());
        assert_eq!(refusals, 1, "a held button is one report");
        inbox.run(&mut c, 3, true)?;
        assert_eq!(
            inbox.told(),
            ["The connection between you and Bea can’t keep up. Decks may pause."]
        );
        for _ in 0..4 {
            inbox.run(&mut c, 6, true)?;
            assert!(act(&mut c, source, 0, Op::Scrub, 1.).is_err());
        }
        inbox.run(&mut c, 3, true)?;
        assert_eq!(inbox.told(), [""; 0], "once every five minutes");
        assert!(line("more since the last report").contains("2 more"));
        LINES.with_borrow(|l| assert!(l.iter().all(|x| !x.contains("Bea")), "{l:#?}"));
    }
    Ok(())
}

#[test]
fn a_join_never_blames_a_connection() -> Result<()> {
    for just_in in [true, false] {
        let (mut c, _, mut inbox) = settled(OWNER)?;
        act(&mut c, OWNER, 0, Op::Play, 0.)?;
        if just_in {
            c.participants.get_mut(&FRIEND).unwrap().live_at = c.now;
        } else {
            let mut peer = Peer::default();
            peer.person.role = Actor::Dj(3);
            peer.person.connected = true;
            c.participants.insert(Actor::Dj(3), peer);
        }
        inbox.run(&mut c, 7, true)?;
        act(&mut c, OWNER, 0, Op::Pause, 0.)?;
        for _ in 0..3 {
            inbox.run(&mut c, 6, true)?;
            assert!(act(&mut c, OWNER, 0, Op::Scrub, 1.).is_err());
        }
        line("room: gap in deck 1: ");
        assert_eq!(inbox.told(), [""; 0]);
    }
    Ok(())
}

#[test]
fn a_waiting_deck_says_for_whom_and_for_how_long() -> Result<()> {
    listen();
    let mut c = room();
    let mut inbox = Inbox::default();
    let key = select(&mut c, FRIEND, 0, 9)?;
    c.advance(c.now + 2 * u64::from(RATE))?;
    c.watch();
    c.advance(c.now + 2 * u64::from(RATE))?;
    c.watch();
    line("room: deck 1 has waited 2.0 s: the supplier Dj(2) is still preparing the track");
    publish(&mut c, key, 0..0)?;
    inbox.run(&mut c, 3, true)?;
    line("page 0 is stuck at the supplier Dj(2)");
    inbox.run(&mut c, 2, false)?;
    line("room: deck 1 stopped waiting after ");
    Ok(())
}

#[test]
fn the_minute_report_times_only_queued_pages_in_both_directions() -> Result<()> {
    for source in [OWNER, FRIEND] {
        let (mut c, _, mut inbox) = settled(source)?;
        c.command(FRIEND, Msg::Pong(c.now - 38 * 48))?;
        act(&mut c, source, 0, Op::Play, 0.)?;
        inbox.run(&mut c, 5, false)?;
        listen();
        c.board.decks[0].playing = false;
        inbox.run(&mut c, 56, false)?;
        let text = line("room: Dj(2) Member, round trip 38 ms (usual 38)");
        let side = if source == OWNER {
            "to them: "
        } else {
            "from them: "
        };
        let flow = text.split(side).nth(1).unwrap();
        let number = |unit: &str| -> f64 {
            let before = flow.split(unit).next().unwrap();
            before.rsplit(' ').next().unwrap().parse().unwrap()
        };
        assert!(number(" pages") >= 30., "{text}");
        assert!((0.1..20.).contains(&number(" s queued")), "{text}");
        assert!(number(" kB/s") > 100., "{text}");
    }
    Ok(())
}

fn add_supplier(c: &mut Clock, role: Actor) -> Result<Key> {
    let peer = Peer {
        person: Person {
            role,
            name: "Cy".into(),
            live: true,
            connected: true,
            ..Default::default()
        },
        ..Default::default()
    };
    c.participants.insert(role, peer);
    let key = select(c, role, 1, 8)?;
    publish(c, key, 0..5)?;
    Ok(key)
}

fn slow_supplier_tick(
    c: &mut Clock,
    supplier: Actor,
    key: Key,
    next: &mut u64,
    mail: &mut Mail,
) -> Result<()> {
    c.distribute()?;
    let page = |j| {
        let b = media::pack(key, j, &vec![[0.125, -0.5]; PAGE]);
        (media::digest(&b), b)
    };
    let first = c.participants[&supplier].issued.iter().map(|p| p.1).min();
    if let Some(j) = first.filter(|_| c.now >= *next) {
        *next = c.now + 21_600;
        let (digest, b) = page(j);
        c.upload(supplier, b, digest)?;
    }
    for (who, ms) in [(OWNER, 0), (FRIEND, 200)] {
        let sent: Vec<_> = c.participants[&who].receiving.iter().copied().collect();
        for (k, j) in sent.into_iter().filter(|p| p.0 == key) {
            if c.now >= *mail.entry((who, k, j)).or_insert(c.now + ms * 48) {
                c.ack(who, k, j, page(j).0)?;
            }
        }
    }
    Ok(())
}

#[test]
fn a_page_that_came_late_is_the_suppliers_fault() -> Result<()> {
    const CY: Actor = Actor::Dj(3);
    let (mut c, _, mut inbox) = settled(OWNER)?;
    let key = add_supplier(&mut c, CY)?;
    // Cy sends a page every 0.45 s. Bea confirms each one after 0.2 s.
    let (mut next, mut paused) = (c.now, 0);
    let mut mail = Mail::new();
    listen();
    c.ack(FRIEND, key, usize::MAX - 1, Id([8; 32]))?;
    for _ in 0..15 * 50 {
        slow_supplier_tick(&mut c, CY, key, &mut next, &mut mail)?;
        c.advance(c.now + 960)?;
        c.watch();
        inbox.receive(&c)?;
        let d = &c.board.decks[1];
        if d.ready() && !d.playing && c.ready_at(key, d.pos as usize) {
            paused += 1;
            act(&mut c, CY, 1, Op::Play, 0.)?;
        }
    }
    assert!(paused > 2);
    LINES.with_borrow(|l| {
        let mut why = l
            .iter()
            .filter(|x| x.contains("paused deck 2") || x.contains("gap in deck 2"));
        assert!(
            why.clone().all(|x| x.contains("the supplier Dj(3)")),
            "{l:#?}"
        );
        assert!(
            why.any(|x| x.contains(" reached the clock only 0.")),
            "{l:#?}"
        );
    });
    assert_eq!(
        inbox.told(),
        ["The connection between you and Cy can’t keep up. Decks may pause."]
    );
    Ok(())
}

#[test]
fn a_frozen_clock_blames_nobody() -> Result<()> {
    let (mut c, _, mut inbox) = settled(OWNER)?;
    for n in 10..13 {
        let key = select(&mut c, OWNER, 0, n)?;
        publish(&mut c, key, 0..5)?;
        act(&mut c, OWNER, 0, Op::Play, 0.)?;
        // Pages are on their way when the clock's computer freezes.
        c.distribute()?;
        listen();
        c.tick(c.now + 2 * SECOND)?;
        line("room: the clock itself stood still for 2.0 s");
        let why = line("room: paused deck 1: ");
        assert!(why.ends_with("the clock itself stood still just before"));
        inbox.run(&mut c, 6, false)?;
    }
    assert_eq!(inbox.told(), [""; 0]);
    Ok(())
}

#[test]
fn a_new_clock_gives_everyone_time_to_settle() -> Result<()> {
    let (mut c, _, _inbox) = settled(OWNER)?;
    let at = c.now + 3600 * SECOND;
    c.activate(
        crate::stage::bridge::State {
            visits: Default::default(),
            chat: Default::default(),
            split_decks: None,
            deck_limits: None,
            open_control: true,
            loaded_by: Default::default(),
            cue_maps: Default::default(),
            at,
            seq: c.seq,
            board: c.board,
            next_key: c.next_key,
            next: c.next,
            leader: FRIEND,
            generation: 1,
            next_poll: 0,
            order: c.order,
            first_seq: c.journal.front().map_or(0, |m| m.event.seq),
            future: vec![],
            paired_bass: Default::default(),
            tickets: vec![],
            used: vec![],
        },
        (c.journal.clone(), Default::default()),
    )?;
    assert!(c.participants.values().all(|p| p.live_at == at));
    // Everyone hears the name. The log has the role.
    line("room: Dj(2) is leading. ");
    Ok(())
}

#[test]
fn a_long_round_trip_is_not_a_slow_connection() {
    let (mut flow, trip) = (Flow::default(), SECOND / 4);
    // One page at a time: each takes the round trip and 10 ms.
    for j in 0..40 {
        let at = j as u64 * SECOND;
        flow.insert((1, j), at);
        flow.size((1, j), 40_000);
        flow.arrived((1, j), at + trip + 480);
    }
    let text = flow.text(40 * SECOND, trip);
    assert!(text.contains("too little queued to tell"), "{text}");
    // Ten pages sent at once at 160 kB/s.
    flow.restart(50 * SECOND);
    for j in 0..10 {
        flow.insert((1, j), 50 * SECOND);
        flow.size((1, j), 40_000);
    }
    for j in 0..10 {
        flow.arrived((1, j), 50 * SECOND + trip + (j as u64 + 1) * SECOND / 4);
    }
    let text = flow.text(60 * SECOND, trip);
    assert!(text.contains(" at 160 kB/s over 2.5 s queued"), "{text}");
}

#[test]
fn each_clock_marks_its_own_lines() {
    let clock = || {
        crate::tag_clock();
        let own = crate::clock_tag();
        let socket = thread::spawn(crate::tagged(crate::clock_tag));
        assert_eq!(socket.join().unwrap(), own);
        listen();
        crate::log("room: Dj(1) joined".into());
        line(&format!("{own}: Dj(1) joined"));
        own
    };
    let rooms = [thread::spawn(clock), thread::spawn(clock)].map(|t| t.join().unwrap());
    assert_ne!(rooms[0], rooms[1]);
    listen();
    crate::log("room: caught up".into());
    line("room: caught up");
}
