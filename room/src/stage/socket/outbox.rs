//! What waits to leave on one socket. A burst can outrun a connection for a
//! while. What a newer message makes useless then gives way to it, and the
//! rest waits its turn: whoever is at the other end stays in the room.
use super::*;

/// Decides what may give way while it waits. Nothing already sent changes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    /// Arrives, once and in order.
    Must,
    /// The same, but as large as the set is long. The room holds it anyway,
    /// so it does not count toward `LIMIT`.
    History,
    /// How something is right now. Only the newest one matters.
    State(State),
    /// Where a continuous mixer control is, from the DJ who moves it.
    Move(Op, usize),
    /// One page of a track in the room.
    Page(Key),
    /// A copy of the clock's report between audio pages.
    Timing,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Pulse,
    Ping,
    Pong,
    Roster,
    Marks,
    Visits,
    Progress,
}
impl Kind {
    fn of(m: &Msg) -> Self {
        Self::State(match m {
            Msg::Pulse(_) => State::Pulse,
            Msg::Ping(_) => State::Ping,
            Msg::Pong(_) => State::Pong,
            Msg::Roster { .. } => State::Roster,
            Msg::Marks(_) => State::Marks,
            Msg::Visits(_) => State::Visits,
            Msg::Progress { .. } => State::Progress,
            Msg::History(_) | Msg::Spoken(_) => return Self::History,
            // The room's own moves (Commit) all arrive, or two mixes differ.
            Msg::Action { m, card: None, .. } if client::continuous(m) && !m.next_beat => {
                return Self::Move(m.op, m.side);
            }
            _ => return Self::Must,
        })
    }
    /// Nothing may change places with these.
    fn fixed(self) -> bool {
        matches!(self, Self::Must | Self::History)
    }
}
#[derive(Clone)]
pub(in crate::stage) struct Packet {
    kind: Kind,
    data: Bytes,
    /// When it joined the queue.
    at: Duration,
}
impl Packet {
    fn of(kind: Kind, data: Bytes) -> Self {
        let at = clock();
        Self { kind, data, at }
    }
    pub fn new(m: &Msg) -> Result<Self> {
        Ok(Self::of(Kind::of(m), Arc::from(serde_json::to_vec(m)?)))
    }
    pub fn len(&self) -> usize {
        self.data.len()
    }
    pub fn page(key: Key, data: Bytes) -> Self {
        Self::of(Kind::Page(key), data)
    }
}
/// A message already in bytes, never given up.
impl From<Bytes> for Packet {
    fn from(data: Bytes) -> Self {
        Self::of(Kind::Must, data)
    }
}

/// This much waiting is minutes behind: more than 8000 moves, or 80 pages.
const LIMIT: [usize; 2] = [32 << 20, 8 << 20];
/// Someone who hears of a move this late plays another set than the room, and
/// holds up every load. They come back in time after a new connection.
const LATE: Duration = STUCK;

/// Only moves forward. A page has no such clock, and needs none: it seals
/// each message as soon as it is written.
fn clock() -> Duration {
    #[cfg(target_arch = "wasm32")]
    return Duration::ZERO;
    #[cfg(not(target_arch = "wasm32"))]
    {
        static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
        START.get_or_init(Instant::now).elapsed()
    }
}

#[derive(Default)]
struct Queue {
    items: VecDeque<Packet>,
    /// Bytes that count toward the limit.
    size: usize,
    /// The socket takes nothing at the moment.
    blocked: bool,
    /// Parts of the set so far that still wait for someone who joins.
    history: usize,
    /// What waited behind those counts as late only from here on.
    joined: Option<Duration>,
}
impl Queue {
    fn cost(p: &Packet) -> usize {
        if p.kind == Kind::History {
            0
        } else {
            p.len() + size_of::<Packet>()
        }
    }
    /// Whether something that must arrive has waited too long. A link can move
    /// all the time and still be slower than the room.
    fn late(&self, now: Duration) -> bool {
        let first = || self.items.iter().find(|p| p.kind == Kind::Must);
        self.history == 0
            && first().is_some_and(|p| {
                let since = self.joined.map_or(p.at, |t| t.max(p.at));
                now.saturating_sub(since) > LATE
            })
    }
    fn remove(&mut self, i: usize) {
        if let Some(p) = self.items.remove(i) {
            self.size -= Self::cost(&p);
        }
    }
    fn add(&mut self, p: Packet) {
        self.size += Self::cost(&p);
        self.items.push_back(p);
    }
    fn replace(&mut self, i: usize, p: Packet) {
        self.size += Self::cost(&p);
        self.size -= Self::cost(&std::mem::replace(&mut self.items[i], p));
    }
}
pub(in crate::stage) struct Outbox {
    limit: usize,
    queue: Mutex<Queue>,
}
impl Outbox {
    pub fn new(bulk: bool) -> Self {
        Self {
            limit: LIMIT[usize::from(bulk)],
            queue: Default::default(),
        }
    }
    pub fn len(&self) -> usize {
        self.queue.lock().items.len()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    /// False once the other end is hopelessly behind.
    pub fn push(&self, p: Packet) -> bool {
        self.push_at(p, clock())
    }
    fn push_at(&self, mut p: Packet, now: Duration) -> bool {
        p.at = now;
        let mut q = self.queue.lock();
        q.history += usize::from(p.kind == Kind::History);
        // Waiting ones of the same kind, newest first, and whether anything
        // that keeps its place came after them.
        let mut fixed = false;
        let mut same = [None; 2];
        if !p.kind.fixed() && !matches!(p.kind, Kind::Page(_)) {
            let mut found = 0;
            for (i, waiting) in q.items.iter().enumerate().rev() {
                if waiting.kind == p.kind {
                    same[found] = Some((i, fixed));
                    found += 1;
                    if found == 2 {
                        break;
                    }
                }
                fixed |= waiting.kind.fixed();
                if fixed
                    && !matches!(
                        p.kind,
                        Kind::State(State::Roster | State::Visits | State::Progress | State::Marks)
                    )
                {
                    break;
                }
            }
        }
        match (p.kind, same) {
            // The room ignores a press older than the last one it got, so the
            // new position goes to the end, never ahead of another control.
            (Kind::Move(..), [Some((i, false)), _]) => {
                q.remove(i);
                q.add(p);
            }
            (Kind::State(_) | Kind::Timing, [Some((i, false)), _]) => q.replace(i, p),
            // Large, and one comes with every move. The oldest keeps its
            // turn, so on a slow link one still gets through.
            (
                Kind::State(State::Roster | State::Visits | State::Progress | State::Marks),
                [Some((i, _)), Some(_)],
            ) => {
                q.remove(i);
                q.add(p);
            }
            _ => q.add(p),
        }
        q.size <= self.limit && !q.late(now)
    }
    /// A copy of the clock's report. On a paced lane it goes in the idle time
    /// before the next page. It never waits behind one.
    pub fn timing(&self, data: Bytes, paced: bool) {
        let mut q = self.queue.lock();
        if q.blocked || !paced && !q.items.is_empty() {
            return;
        }
        let p = Packet::of(Kind::Timing, data);
        if q.items.front().is_some_and(|x| x.kind == Kind::Timing) {
            q.replace(0, p);
        } else {
            q.size += Queue::cost(&p);
            q.items.push_front(p);
        }
    }
    /// The room dropped this track: its waiting pages are of no use.
    pub fn forget(&self, key: Key) {
        let mut q = self.queue.lock();
        q.items.retain(|p| p.kind != Kind::Page(key));
        q.size = q.items.iter().map(Queue::cost).sum();
    }
    pub fn block(&self, blocked: bool) {
        self.queue.lock().blocked = blocked;
    }
    /// The next message, unless it is a page and pages must wait.
    pub fn pop(&self, pages: bool) -> Option<Bytes> {
        self.pop_at(pages, clock())
    }
    fn pop_at(&self, pages: bool, now: Duration) -> Option<Bytes> {
        let mut q = self.queue.lock();
        let next = q.items.front()?;
        if !pages && matches!(next.kind, Kind::Page(_)) {
            return None;
        }
        let p = q.items.pop_front()?;
        q.size -= Queue::cost(&p);
        if p.kind == Kind::History {
            q.history -= 1;
            q.joined = Some(now);
        }
        Some(p.data)
    }
    #[cfg(test)]
    pub fn try_iter(&self) -> impl Iterator<Item = Bytes> {
        std::iter::from_fn(|| self.pop(true))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(ticket: u64, op: Op, side: usize, value: f64) -> Msg {
        Msg::Action {
            ticket,
            m: Box::new(Change::new(side, op, value)),
            card: None,
        }
    }
    fn commit(seq: u64) -> Msg {
        Msg::Commit(Box::new(Move {
            event: selecta_engine::Event {
                at: seq,
                seq,
                who: Actor::Dj(1),
                change: Change::new(0, Op::Fader, 0.5),
                board: Board::default(),
            },
            slots: [None; DECKS],
        }))
    }
    fn progress() -> Msg {
        Msg::Progress {
            decks: Default::default(),
            samples: vec![],
            transfers: vec![],
        }
    }
    fn names(out: &Outbox) -> Vec<String> {
        out.try_iter()
            .map(|b| match serde_json::from_slice(&b).unwrap() {
                Msg::Action { ticket, m, .. } => {
                    format!("{ticket} {:?} {} {}", m.op, m.side, m.value)
                }
                Msg::Commit(m) => format!("Commit {}", m.event.seq),
                Msg::Progress { .. } => "Progress".into(),
                m => format!("{m:?}"),
            })
            .collect()
    }

    #[test]
    fn waiting_moves_collapse_without_passing_a_press() -> Result<()> {
        let out = Outbox::new(false);
        for m in [
            press(1, Op::Fader, 0, 0.1),
            press(2, Op::Fader, 1, 0.2),
            press(3, Op::Fader, 0, 0.3),
            press(4, Op::Play, 0, 0.),
            press(5, Op::Fader, 0, 0.5),
            press(6, Op::Low, 0, 0.6),
            press(7, Op::Fader, 0, 0.7),
        ] {
            assert!(out.push(Packet::new(&m)?));
        }
        assert_eq!(
            names(&out),
            [
                "2 Fader 1 0.2",
                "3 Fader 0 0.3",
                "4 Play 0 0",
                "6 Low 0 0.6",
                "7 Fader 0 0.7"
            ],
            "tickets rise, and the press keeps its place"
        );
        Ok(())
    }

    #[test]
    fn every_commit_arrives_in_order_and_reports_give_way() -> Result<()> {
        let out = Outbox::new(false);
        for i in 1..=3 {
            for m in [
                Msg::Pulse(i * 10),
                progress(),
                Msg::Pulse(i * 10 + 1),
                commit(i),
            ] {
                assert!(out.push(Packet::new(&m)?));
            }
        }
        assert_eq!(
            names(&out),
            [
                "Pulse(11)",
                "Progress",
                "Commit 1",
                "Pulse(21)",
                "Commit 2",
                "Pulse(31)",
                "Progress",
                "Commit 3"
            ]
        );
        assert_eq!(out.queue.lock().size, 0);
        Ok(())
    }

    #[test]
    fn a_dropped_track_takes_its_pages_and_timing_overtakes_the_rest() {
        let out = Outbox::new(true);
        let page = |key, n: u8| Packet::page(key, Arc::from([n]));
        for (key, n) in [(1, 1), (2, 2), (1, 3), (2, 4)] {
            assert!(out.push(page(key, n)));
        }
        out.forget(1);
        out.timing(Arc::from([9]), false);
        out.timing(Arc::from([8]), true);
        out.timing(Arc::from([7]), true);
        assert_eq!(out.pop(false).as_deref(), Some(&[7][..]));
        assert_eq!(out.pop(false), None, "a page waits for its slot");
        out.block(true);
        out.timing(Arc::from([6]), true);
        let left: Vec<_> = out.try_iter().map(|b| b[0]).collect();
        assert_eq!(left, [2, 4]);
        assert_eq!(out.queue.lock().size, 0);
    }

    // Two DJs ride two controls each. Time is made up, so this takes none.
    #[test]
    fn a_link_slower_than_the_room_ends_before_it_is_far_behind() -> Result<()> {
        const RATE: u64 = 4 * 33;
        let at = Duration::from_millis;
        let move_ = Packet::new(&commit(1))?;
        // When the link ends, if it sends this many moves in each second.
        let run = |out: &Outbox, from: u64, until: u64, speed: &dyn Fn(u64) -> u64| {
            let (mut due, mut room) = (0, 0);
            (from..until).find(|&ms| {
                due += RATE;
                room = (room + speed(ms)).min(64_000);
                while room >= 1000 && out.pop_at(true, at(ms)).is_some() {
                    room -= 1000;
                }
                let kept = due < 1000 || out.push_at(move_.clone(), at(ms));
                due %= 1000;
                !kept
            })
        };
        let slow = |_: u64| RATE * 6 / 10;
        let end = run(&Outbox::new(false), 0, 120_000, &slow).unwrap();
        assert!((20_000..30_000).contains(&end), "{end}");
        // Nothing for nine seconds, then twice as fast as the room.
        let stall = |ms: u64| if ms < 9000 { 0 } else { RATE * 2 };
        assert_eq!(run(&Outbox::new(false), 0, 120_000, &stall), None);

        // Someone joins. The set so far takes 30 s, and what the room did in
        // that time comes after it.
        let join = |speed: u64| {
            let out = Outbox::new(false);
            for _ in 0..3 {
                let part = Packet::of(Kind::History, Arc::from([0]));
                assert!(out.push_at(part, at(0)));
            }
            assert_eq!(run(&out, 0, 30_000, &|_| 0), None, "still on its way");
            run(&out, 30_000, 200_000, &|_| speed)
        };
        assert_eq!(join(RATE * 5), None);
        let end = join(RATE * 11 / 10).unwrap();
        assert!((40_000..41_000).contains(&end), "{end}");
        Ok(())
    }

    #[test]
    fn only_a_hopeless_backlog_ends_a_link() -> Result<()> {
        let out = Outbox::new(false);
        let history = Packet::of(Kind::History, Arc::from(vec![0; 2 * LIMIT[0]]));
        assert!(out.push(history), "a long set is no backlog");
        let move_ = Packet::new(&commit(1))?;
        let n = (1..100_000).find(|_| !out.push(move_.clone())).unwrap();
        // Over a minute of two DJs riding two faders each.
        assert!(n > 60 * 4 * 33, "{n}");
        assert!(n * move_.len() <= LIMIT[0], "bounded");
        Ok(())
    }

    // The other DJ's computer stands still for a moment while the room goes
    // on: tracks come and go, faders move. It stays in the room, gets every
    // move in order, and none of the pages nobody needs any more.
    #[test]
    fn a_link_survives_a_burst_while_its_reader_stands_still() -> Result<()> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let route = Route {
            coded: false,
            room: None,
            network: ROOM,
            addr: SocketAddrV4::new(Ipv4Addr::LOCALHOST, listener.local_addr()?.port()),
            key: random(),
            admission: random(),
        };
        let (tx, clock) = bounded(64);
        let stop = Arc::new(AtomicBool::new(false));
        accept(listener, route, tx, stop.clone())?;
        let (tx, guest) = bounded(16);
        let (_, control, _bulk) = dial(route, [1; 16], "Guest", None, tx, Duration::ZERO)?;
        let mut ports = [None, None];
        for _ in 0..2 {
            if let Input::Open { port, .. } = clock.recv_timeout(Duration::from_secs(5))? {
                let i = usize::from(port.bulk);
                ports[i] = Some(port);
            }
        }
        let [Some(a), Some(b)] = ports else {
            bail!("Both lanes open")
        };
        // Use full-size float pages. The guest socket validates and unpacks
        // audio before handing it to the reader, including pages in flight.
        let samples = vec![[0.1; 2]; PAGE];
        for seq in 1..=2000 {
            a.send(&commit(seq))?;
            a.send(&progress())?;
            a.send(&Msg::Pulse(seq))?;
            if seq % 10 == 0 {
                let bytes = media::pack(seq, 0, &samples);
                for _ in 0..media::DEPTH {
                    b.bytes(Packet::page(seq, bytes.clone()))?;
                }
                b.forget(seq);
            }
        }
        thread::sleep(Duration::from_millis(3500));
        let last = media::pack(9999, 0, &[[0.5; 2]]);
        b.bytes(Packet::page(9999, last.clone()))?;
        let (mut seq, mut pulse, mut progress, mut pages) = (0, 0, 0, 0);
        while seq < 2000 || pulse < 2000 || pages == 0 {
            match guest.recv_timeout(Duration::from_secs(20))? {
                Input::Json(_, m) => match *m {
                    Msg::Commit(m) => {
                        seq += 1;
                        assert_eq!(m.event.seq, seq);
                    }
                    Msg::Pulse(t) => {
                        assert!(t > pulse && t <= seq, "{t} after {seq}");
                        pulse = t;
                    }
                    Msg::Progress { .. } => progress += 1,
                    _ => {}
                },
                Input::Download(_, audio) if audio.key == 9999 => {
                    assert_eq!(audio.digest, media::digest(&last));
                    assert_eq!(&*audio.samples, &[[0.5; 2]]);
                    pages += 1;
                }
                Input::Download(_, audio) => assert_eq!(&*audio.samples, samples.as_slice()),
                _ => bail!("The link ended"),
            }
        }
        assert!(progress < 2000, "old reports gave way");
        // The way back worked all along.
        control.send(&Msg::Leave)?;
        while !matches!(clock.recv_timeout(Duration::from_secs(5))?, Input::Json(_, m) if matches!(*m, Msg::Leave))
        {
        }
        // A connection that is gone still ends the link.
        drop(control);
        let from = Instant::now();
        while a.send(&Msg::Leave).is_ok() {
            assert!(from.elapsed() < Duration::from_secs(5));
            thread::sleep(Duration::from_millis(5));
        }
        stop.store(true, Ordering::Release);
        Ok(())
    }
}
