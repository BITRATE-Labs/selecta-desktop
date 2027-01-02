//! A whole room on made up time: the real clock, a host beside it and guests
//! behind a shaped connection. Tracks leave the host while two decks play.
//! What the guests hear is compared with what the room plays.
use super::*;
use clock::Bench;
use std::collections::BinaryHeap;

/// One TCP segment on the wire, with its headers.
const MSS: usize = 1448;
const HEADERS: usize = 60;
/// A shared upload: what every guest's sockets wait in, one after another.
struct Uplink {
    /// Bytes per millisecond.
    speed: f64,
    /// When everything in the queue has left.
    free: f64,
    /// A home router holds this much before it drops.
    room: f64,
}
/// The path from the host to a guest, or back.
#[derive(Clone, Copy)]
pub(super) struct Path {
    pub mbit: f64,
    pub one_way: f64,
    pub jitter: [f64; 2],
    pub loss: f64,
}
/// The same numbers every time.
struct Dice(u64);
impl Dice {
    fn roll(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
}
impl Path {
    fn wander(self, dice: &mut Dice) -> f64 {
        self.one_way + self.jitter[0] + dice.roll() * (self.jitter[1] - self.jitter[0])
    }
}
/// One direction of one TCP connection. It keeps order: a lost segment holds
/// up what came after it.
struct Lane {
    bulk: bool,
    paced: bool,
    gap: Arc<std::sync::atomic::AtomicU32>,
    outbox: Arc<socket::Outbox>,
    squeeze: socket::Squeeze,
    slices: VecDeque<(usize, Option<socket::Bytes>)>,
    send_after: f64,
    sent: f64,
    /// Written to the socket and not yet sent.
    buffer: VecDeque<(usize, Option<socket::Bytes>)>,
    waiting: usize,
    /// When each segment under way is confirmed, and its size.
    flying: BinaryHeap<std::cmp::Reverse<(u64, usize)>>,
    flight: usize,
    window: f64,
    most: f64,
    since: f64,
    start: bool,
    last: f64,
    arrivals: VecDeque<(f64, socket::Bytes)>,
}
/// What a socket takes before it says it would block.
const SEND_BUFFER: usize = 64 << 10;
impl Lane {
    fn new(port: &Port, outbox: Arc<socket::Outbox>, bulk: bool, paced: bool) -> Self {
        Self {
            bulk,
            paced,
            gap: port.gap(),
            outbox,
            squeeze: socket::Squeeze::new(),
            slices: VecDeque::new(),
            send_after: 0.,
            sent: 0.,
            buffer: VecDeque::new(),
            waiting: 0,
            flying: BinaryHeap::new(),
            flight: 0,
            window: 10. * MSS as f64,
            most: 0.,
            since: 0.,
            start: true,
            last: 0.,
            arrivals: VecDeque::new(),
        }
    }
    /// `Pump::write_burst`, on made up time.
    fn write(&mut self, now: f64) {
        for _ in 0..64 {
            let blocked = self.waiting >= SEND_BUFFER;
            self.outbox.block(blocked);
            if blocked {
                return;
            }
            let open = !self.paced || now >= self.send_after;
            if self.slices.is_empty() {
                let Some(b) = self.outbox.pop(open) else {
                    return;
                };
                let size = {
                    let packed = if self.bulk {
                        None
                    } else {
                        self.squeeze.pack(&b).unwrap()
                    };
                    packed.map_or(b.len(), |p| p.len()) + 40
                };
                let size_of = if self.paced { media::SLICE } else { usize::MAX };
                let mut left = size;
                while left > 0 {
                    let n = left.min(size_of);
                    left -= n;
                    self.slices.push_back((n, (left == 0).then(|| b.clone())));
                }
            } else if !open {
                return;
            }
            let Some(slice) = self.slices.pop_front() else {
                return;
            };
            let part = slice.0.min(media::SLICE) as f64 / media::SLICE as f64;
            let gap = f64::from(self.gap.load(Ordering::Relaxed)) * part / 1000.;
            self.send_after = (self.send_after + gap).max(now);
            self.sent = now;
            self.waiting += slice.0;
            self.buffer.push_back(slice);
        }
    }
    /// TCP: as much as the window allows goes into the shared queue.
    fn send(&mut self, now: f64, up: &mut Uplink, path: Path, dice: &mut Dice) {
        let trip = 2. * path.one_way;
        while let Some(std::cmp::Reverse((at, n))) = self.flying.peek().copied()
            && at as f64 <= now
        {
            self.flying.pop();
            self.flight -= n;
            if self.start {
                self.window += n as f64;
            }
        }
        if !self.start {
            // CUBIC: back to the last good window, then beyond it.
            let k = (self.most / MSS as f64 * 0.3 / 0.4).cbrt();
            let t = (now - self.since) / 1000. - k;
            self.window = (0.4 * t * t * t * MSS as f64 + self.most).max(4. * MSS as f64);
        }
        while let Some((size, message)) = self.buffer.pop_front() {
            let mut left = size;
            let mut end = 0f64;
            while left > 0 {
                let n = left.min(MSS);
                if self.flight as f64 + n as f64 > self.window {
                    break;
                }
                let full = (up.free - now).max(0.) * up.speed > up.room;
                let lost = full || dice.roll() < path.loss;
                let wire = (n + HEADERS) as f64;
                if !full {
                    up.free = up.free.max(now) + wire / up.speed;
                }
                let mut at = up.free.max(now) + path.wander(dice);
                if lost {
                    // Three later segments, and it is sent again.
                    at += trip + 10.;
                    up.free = up.free.max(now) + wire / up.speed;
                    if now - self.since > trip || self.start {
                        self.most = self.window;
                        self.since = now;
                        self.start = false;
                        self.window *= 0.7;
                    }
                }
                end = end.max(at);
                self.last = self.last.max(at);
                self.flight += n;
                let done = (at + path.one_way) as u64;
                self.flying.push(std::cmp::Reverse((done, n)));
                left -= n;
                self.waiting -= n;
            }
            if left > 0 {
                self.buffer.push_front((left, message));
                break;
            }
            if let Some(b) = message {
                self.arrivals.push_back((self.last, b));
            }
        }
    }
    fn arrived(&mut self, now: f64) -> Option<socket::Bytes> {
        (self.arrivals.front()?.0 <= now).then(|| self.arrivals.pop_front().unwrap().1)
    }
}

/// A person in the room: a desktop, a page's desk or a page that listens.
enum Ear {
    Desk(Box<(Client, SessionLink)>),
    Page(Box<(listen::Listener, [crate::link::Cipher; 2])>),
}
struct Person {
    ear: Ear,
    pair: u64,
    /// To the clock and from it: controls, audio.
    up: [Lane; 2],
    down: [Lane; 2],
    remote: bool,
    owed: f64,
    heard: Heard,
}
#[derive(Default, Debug, Clone)]
pub(super) struct Heard {
    /// Milliseconds of silence while the room had music, and how often.
    pub silent: f64,
    pub gaps: u32,
    pub longest: f64,
    /// Blocks with sound that was missing from a deck.
    pub misses: u64,
    /// The largest step between two samples, in thousandths.
    pub step: f32,
    pub stepped: u64,
    pub skipped: u64,
    pub corrected: u64,
    quiet: u64,
    last: f32,
    pub frame: u64,
}
pub(super) struct Shaped {
    clock: Bench,
    people: Vec<Person>,
    uplinks: [Uplink; 2],
    path: Path,
    dice: Dice,
    pub ms: u64,
    clips: Vec<Arc<Clip>>,
    pub shaping: bool,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) enum Guest {
    Desk,
    Listener,
    PageDesk,
    PageListener,
}
const SECONDS: usize = 60;
fn tone(id: u8, hz: f32) -> Arc<Clip> {
    let n = SECONDS * RATE as usize;
    let one: Vec<Stereo> = (0..RATE as usize)
        .map(|i| {
            let v = (i as f32 * hz * std::f32::consts::TAU / RATE as f32).sin();
            [v * 0.3 + 0.0001; 2]
        })
        .collect();
    Arc::new(Clip::new(
        Id([id; 32]),
        (0..n).map(|i| one[i % RATE as usize]).collect(),
    ))
}
fn tones() -> Vec<Arc<Clip>> {
    static ALL: std::sync::OnceLock<Vec<Arc<Clip>>> = std::sync::OnceLock::new();
    let hz = [60., 90., 120., 150., 180.];
    let make = || (1..).zip(hz).map(|(i, hz)| tone(i, hz)).collect();
    ALL.get_or_init(make).clone()
}
impl Shaped {
    pub fn new(path: Path, seed: u64) -> Result<Self> {
        let speed = path.mbit * 125.;
        Ok(Self {
            clock: Bench::new(),
            people: vec![],
            uplinks: [speed, 2500.].map(|speed| Uplink {
                speed,
                free: 0.,
                room: 256. * 1024.,
            }),
            path,
            dice: Dice(seed * 2 + 1),
            ms: 0,
            clips: tones(),
            shaping: false,
        })
    }
    /// A pair of sockets reaches the clock. Returns what it sends them.
    fn dial(&mut self, guest: Guest, remote: bool, who: u64, pair: u64) -> Result<[Lane; 2]> {
        let mut down = vec![];
        for bulk in [false, true] {
            let (mut port, out) = Port::queued(bulk, Build::default(), 0)?;
            port.listener = matches!(guest, Guest::Listener | Guest::PageListener);
            if remote {
                port.relay();
            }
            port.skip = matches!(guest, Guest::PageDesk | Guest::PageListener);
            port.backfill = matches!(guest, Guest::Desk | Guest::Listener);
            down.push(Lane::new(&port, out, bulk, remote && bulk));
            self.clock.input(Input::Open {
                pair,
                cookie: [who as u8; 16],
                admission: Default::default(),
                name: format!("Guest {who}"),
                port,
            });
        }
        Ok(down.try_into().ok().unwrap())
    }
    /// Someone's line is dead for `ms`, longer than the room keeps their
    /// place. Then their app connects again.
    fn returns(&mut self, i: usize, guest: Guest, ms: u64) -> Result<()> {
        let pair = self.people[i].pair;
        self.clock.input(Input::End(pair));
        self.clock.depart(Actor::Dj(pair as u32));
        for _ in 0..ms {
            self.ms += 1;
            self.clock.step(self.ms * 48)?;
        }
        let back = pair + 100;
        self.people[i].down = self.dial(guest, true, pair, back)?;
        self.people[i].pair = back;
        let (control, a) = Port::queued(false, Build::default(), 0)?;
        let (bulk, b) = Port::queued(true, Build::default(), 0)?;
        self.people[i].up = [
            Lane::new(&control, a, false, false),
            Lane::new(&bulk, b, true, true),
        ];
        let (c, link) = self.desk(i);
        c.closed(Err(anyhow!("Room connection lost")), &mut 0.);
        *link = SessionLink {
            pair: back,
            control,
            bulk,
        };
        c.linked();
        Ok(())
    }
    pub fn join(&mut self, guest: Guest, remote: bool) -> Result<usize> {
        let pair = self.people.len() as u64 + 1;
        let down = self.dial(guest, remote, pair, pair)?;
        let (mut c, _, _) = tests::guest()?;
        c.polled = guest == Guest::PageDesk;
        c.far = remote;
        let (control, a) = Port::queued(false, Build::default(), 0)?;
        let (bulk, b) = Port::queued(true, Build::default(), 0)?;
        let up = [
            Lane::new(&control, a, false, false),
            Lane::new(&bulk, b, true, remote),
        ];
        let ear = if guest == Guest::PageListener {
            let code = format!("listen/{}/{}", "ab".repeat(32), "cd".repeat(32));
            let mut ear = listen::Listener::new(&code, "Page", RATE)?;
            let lanes = [0, 1].map(|lane| {
                // The clock's half of the handshake.
                let mut host = crate::link::Cipher::host([0xcd; 32], [7; 32]);
                ear.receive(lane, &[7; 32], 0.).unwrap();
                let binary = |b: Vec<u8>| tungstenite::Message::Binary(b.into());
                let nonce = host.open(binary(ear.outgoing().unwrap().1)).unwrap();
                let echo = host.seal(&nonce).unwrap().into_data();
                ear.receive(lane, &echo, 0.).unwrap();
                host.open(binary(ear.outgoing().unwrap().1)).unwrap();
                let build = serde_json::to_vec(&Build::default()).unwrap();
                let build = host.seal(&build).unwrap().into_data();
                ear.receive(lane, &build, 0.).unwrap();
                host.open(binary(ear.outgoing().unwrap().1)).unwrap();
                host
            });
            Ear::Page(Box::new((ear, lanes)))
        } else {
            c.linked();
            Ear::Desk(Box::new((
                c,
                SessionLink {
                    pair,
                    control,
                    bulk,
                },
            )))
        };
        self.people.push(Person {
            ear,
            pair,
            up,
            down,
            remote,
            owed: 0.,
            heard: Heard::default(),
        });
        Ok(self.people.len() - 1)
    }
    fn desk(&mut self, i: usize) -> &mut (Client, SessionLink) {
        let Ear::Desk(d) = &mut self.people[i].ear else {
            panic!("a page that listens has no desk")
        };
        d
    }
    /// The host presses something on their own computer.
    pub fn press(&mut self, m: Change, card: Option<Card>) {
        let pair = self.people[0].pair;
        let c = &mut self.desk(0).0;
        c.ticket += 1;
        let ticket = c.ticket;
        self.clock.input(Input::Json(
            pair,
            Box::new(Msg::Action {
                m: Box::new(m),
                card: card.map(Box::new),
                ticket,
            }),
        ));
    }
    pub fn load(&mut self, side: usize, track: usize) {
        let clip = self.clips[track].clone();
        let c = &mut self.desk(0).0;
        c.sample_offers.insert(c.ticket + 1, clip.clone());
        let rev = self.clock.board().decks[side].rev + 1;
        let marks = Marks {
            bpm: 174.,
            ..Default::default()
        };
        self.press(
            Change::select(side, clip.id, marks, rev),
            Some(Card {
                id: clip.id,
                frames: clip.frames(),
                ..Card::default()
            }),
        );
    }
    /// The host moves a control, as their desk sends it.
    pub fn act(&mut self, side: usize, op: Op, x: f64) {
        let m = Change::new(side, op, x).on(&self.clock.board().decks[side]);
        let (c, link) = self.desk(0);
        c.local(link, Local::Change(Box::new(m), Delivery::Once));
    }
    /// The host turns a jog wheel. It reports 900 times a second.
    pub fn turn(&mut self, side: usize, ms: u64) -> Result<()> {
        for n in 0..ms {
            if n % 10 != 0 {
                self.act(side, Op::Wheel, 4.);
            }
            self.step()?;
        }
        Ok(())
    }
    /// Milliseconds until this person is in the room.
    fn waits(&mut self, i: usize) -> Result<u64> {
        let from = self.ms;
        while !self.desk(i).0.status.lock().online {
            ensure!(self.ms - from < 60_000, "Nothing to hear for a minute");
            self.run(10)?;
        }
        Ok(self.ms - from)
    }
    /// How much of a deck's track this person has, from 0 to 1.
    pub fn has(&self, i: usize, side: usize) -> f64 {
        self.clock.holds(Actor::Dj(i as u32 + 1), side) as f64
            / (SECONDS * RATE as usize).div_ceil(PAGE) as f64
    }
    pub fn heard(&mut self, i: usize) -> Heard {
        let last = self.people[i].heard.last;
        let heard = std::mem::take(&mut self.people[i].heard);
        self.people[i].heard.last = last;
        heard
    }
    pub fn run(&mut self, ms: u64) -> Result<()> {
        for _ in 0..ms {
            self.step()?;
        }
        Ok(())
    }
    fn step(&mut self) -> Result<()> {
        self.ms += 1;
        let now = self.ms as f64;
        self.clock.step(self.ms * 48)?;
        let path = self.path;
        for p in &mut self.people {
            for (dir, lanes) in [&mut p.down, &mut p.up].into_iter().enumerate() {
                for lane in lanes {
                    if p.remote && now - lane.sent > 500. && lane.outbox.is_empty() {
                        lane.outbox
                            .push(socket::Packet::from(socket::Bytes::from([])));
                    }
                    if self.shaping && p.remote {
                        lane.write(now);
                        lane.send(now, &mut self.uplinks[dir], path, &mut self.dice);
                    } else {
                        let trip = if p.remote {
                            path.wander(&mut self.dice)
                        } else {
                            0.
                        };
                        while let Some(b) = lane.outbox.pop(true) {
                            lane.sent = now;
                            lane.last = lane.last.max(now + trip);
                            lane.arrivals.push_back((lane.last, b));
                        }
                    }
                }
            }
            for lane in 0..2 {
                while let Some(b) = p.up[lane].arrived(now) {
                    if b.is_empty() {
                        continue;
                    }
                    let m = if lane == 0 {
                        Input::Json(p.pair, Box::new(serde_json::from_slice(&b)?))
                    } else {
                        let digest = media::digest(&b);
                        Input::Page(p.pair, b, digest)
                    };
                    self.clock.input(m);
                }
            }
            match &mut p.ear {
                Ear::Desk(d) => {
                    let (c, link) = &mut **d;
                    c.given = now;
                    for (lane, down) in p.down.iter_mut().enumerate() {
                        while let Some(b) = down.arrived(now) {
                            if b.is_empty() {
                            } else if lane == 0 {
                                c.message(link, serde_json::from_slice(&b)?)?;
                            } else {
                                let digest = media::digest(&b);
                                c.receive_page(link, b, digest)?;
                            }
                        }
                    }
                    while let Ok(done) = c.results.try_recv() {
                        c.complete(link, done)?;
                    }
                    c.chase(link)?;
                    c.settle(link, false);
                    c.serve_waiting(link)?;
                    c.periodic()?;
                }
                Ear::Page(d) => {
                    let (c, seals) = &mut **d;
                    for (lane, down) in p.down.iter_mut().enumerate() {
                        while let Some(b) = down.arrived(now) {
                            let packet = seals[lane].seal(&b)?.into_data();
                            c.receive(lane, &packet, now)?;
                        }
                    }
                    c.tick(now)?;
                    while let Some((lane, b)) = c.outgoing() {
                        let plain = seals[lane].open(tungstenite::Message::Binary(b.into()))?;
                        if !plain.is_empty() {
                            p.up[lane]
                                .outbox
                                .push(socket::Packet::from(socket::Bytes::from(plain)));
                        }
                    }
                }
            }
            if self.ms.is_multiple_of(10) {
                p.device(self.clock.board());
            }
        }
        Ok(())
    }
}
impl Person {
    /// The sound device takes ten milliseconds at a time.
    fn device(&mut self, board: &Board) {
        let mut play = |live: &mut selecta_engine::take::Live| {
            let clock = live.clock.as_ref().unwrap();
            self.owed += 480. * clock.ratio();
            let began = clock.running;
            while self.owed >= 96. {
                self.owed -= 96.;
                let mut out = [Output::default(); 96];
                live.render(&mut out);
                let music = began && board.decks.iter().any(|d| d.playing && d.fader > 0.);
                self.heard.note(&out, music);
            }
            let clock = live.clock.as_ref().unwrap();
            self.heard.skipped = clock.recovered / 48;
            self.heard.frame = live.mix.frame;
        };
        match &mut self.ear {
            Ear::Desk(d) => {
                play(&mut d.0.live.lock());
                self.heard.corrected = d.0.ahead.corrected;
                self.heard.misses = d.0.clips.values().map(|c| c.misses()).sum();
            }
            Ear::Page(d) => play(&mut d.0.live),
        }
    }
}
impl Heard {
    fn note(&mut self, out: &[Output], music: bool) {
        for s in out {
            let v = s.master[0];
            let step = (v - self.last).abs() * 1000.;
            if step > self.step {
                (self.step, self.stepped) = (step, self.frame);
            }
            self.last = v;
            if s.master == [0.; 2] && music {
                self.quiet += 1;
            } else {
                if self.quiet > 48 {
                    let ms = self.quiet as f64 / 48.;
                    self.silent += ms;
                    self.gaps += 1;
                    self.longest = self.longest.max(ms);
                }
                self.quiet = 0;
            }
        }
    }
}

/// Two decks play. Their tracks are already here. Three more leave the host.
pub(super) fn evening(
    path: Path,
    guests: &[Guest],
    wheel: bool,
    seed: u64,
) -> Result<(Vec<Heard>, f64)> {
    let mut r = Shaped::new(path, seed)?;
    r.join(Guest::Desk, false)?;
    for g in guests {
        r.join(*g, true)?;
    }
    r.run(100)?;
    r.load(0, 0);
    r.run(200)?;
    r.load(1, 1);
    let whole = |r: &Shaped| (1..=guests.len()).all(|i| r.has(i, 0) + r.has(i, 1) == 2.);
    while !whole(&r) {
        r.run(500)?;
        ensure!(r.ms < 120_000, "The first two tracks never arrived");
    }
    for side in 0..2 {
        r.act(side, Op::Fader, 0.8);
        r.act(side, Op::Play, 0.);
    }
    r.shaping = true;
    r.run(4000)?;
    for i in 0..=guests.len() {
        r.heard(i);
    }
    let from = r.ms;
    for (ms, side, track) in [(0, 2, 2), (5000, 3, 3), (10_000, 2, 4)] {
        r.run(ms - (r.ms - from).min(ms))?;
        r.load(side, track);
        r.run(1000)?;
        if wheel {
            r.turn(0, 2500)?;
        }
        // The host mixes meanwhile.
        for n in 0..8 {
            r.act(0, Op::Fader, 0.8 - f64::from(n % 2) * 0.01);
            r.run(400)?;
        }
    }
    while r.ms < from + 40_000 {
        r.run(500)?;
        r.act(
            1,
            Op::Fader,
            0.8 - f64::from((r.ms / 500 % 2) as u32) * 0.01,
        );
    }
    Ok((
        (0..=guests.len()).map(|i| r.heard(i)).collect(),
        (1..=guests.len())
            .map(|i| 50. * (r.has(i, 2) + r.has(i, 3)))
            .fold(100., f64::min),
    ))
}

pub(super) const fn internet(mbit: f64, loss: f64) -> Path {
    Path {
        mbit,
        one_way: 50.,
        jitter: [0., 50.],
        loss,
    }
}

struct Turn(Receiver<()>);
impl Drop for Turn {
    fn drop(&mut self) {
        let _ = self.0.try_recv();
    }
}
/// SHAPED=all runs every kind of guest, which takes minutes.
#[test]
#[ignore = "one path, second by second"]
fn how_a_track_leaves() -> Result<()> {
    let mut r = Shaped::new(internet(10., 0.0005), 1)?;
    r.join(Guest::Desk, false)?;
    r.join(Guest::Desk, true)?;
    r.run(100)?;
    for ms in 0..60 {
        if ms == 5 || ms == 20 {
            r.load(usize::from(ms == 20), usize::from(ms == 20));
        }
        r.shaping = ms >= 10;
        r.run(500)?;
        println!(
            "{:>5}: {}, {:.2} {:.2}",
            r.ms,
            r.clock.path(Actor::Dj(2)),
            r.has(1, 0),
            r.has(1, 1)
        );
    }
    Ok(())
}

#[test]
#[ignore = "prints how guests hear a room, for the log of a change"]
fn how_a_guest_hears_tracks_leave_the_host() -> Result<()> {
    let all = std::env::var("SHAPED").is_ok();
    let guests = [
        Guest::Desk,
        Guest::PageListener,
        Guest::Listener,
        Guest::PageDesk,
    ];
    let cases = [false, true]
        .into_iter()
        .flat_map(|w| [0.01, 0.0005].map(|loss| (w, loss)))
        .flat_map(|(w, loss)| [5., 10., 20.].map(|mbit| (w, internet(mbit, loss))))
        .flat_map(|(w, path)| {
            guests[..if all { 4 } else { 2 }]
                .iter()
                .map(move |g| (w, path, *g))
        });
    let (tell, told) = bounded(6);
    let runs: Vec<_> = cases
        .map(|(wheel, path, g)| {
            // Six at a time.
            tell.send(()).unwrap();
            let told = told.clone();
            thread::spawn(move || {
                let _done = Turn(told);
                let wheel_text = if wheel { "wheel" } else { "still" };
                let (mbit, loss) = (path.mbit, path.loss * 100.);
                match evening(path, &[g], wheel, 1) {
                    Ok((h, here)) => format!(
                        "{mbit:>2} Mbit/s, {loss} % lost, {wheel_text} {g:?}: silent {:.0} ms in {} gaps, longest {:.0}, missing {}, skipped {} ms, corrected {}, step {:.0} at {}, {here:.0} % of the tracks here | host silent {:.0} ms",
                        h[1].silent,
                        h[1].gaps,
                        h[1].longest,
                        h[1].misses,
                        h[1].skipped,
                        h[1].corrected,
                        h[1].step,
                        h[1].stepped,
                        h[0].silent
                    ),
                    Err(e) => format!("{mbit:>2} Mbit/s, {loss} % lost, {wheel_text} {g:?}: ended: {e:#}"),
                }
            })
        })
        .collect();
    for run in runs {
        println!("{}", run.join().unwrap());
    }
    Ok(())
}

/// What a guest hears of a wheel under a hand, while a track leaves the host.
/// One count every `gap` ms on average, unevenly as an FLX4 reports them.
/// Returns the milliseconds in which the guest's record stood still, and how
/// far it ended from the host's.
fn slow_turn(gap: u64, glides: bool) -> Result<(Heard, u64, f64)> {
    let mut r = Shaped::new(internet(10., 0.0005), 1)?;
    r.join(Guest::Desk, false)?;
    r.join(Guest::Desk, true)?;
    r.run(100)?;
    r.load(0, 0);
    r.run(200)?;
    r.load(1, 1);
    r.run(15_000)?;
    for side in 0..2 {
        r.act(side, Op::Range, 16.);
        r.act(side, Op::Lock, 1.);
        r.act(side, Op::Pitch, 12.);
        r.act(side, Op::Fader, 0.8);
        r.act(side, Op::Play, 0.);
    }
    r.shaping = true;
    r.run(6000)?;
    r.load(2, 2);
    r.run(1000)?;
    r.act(0, Op::Touch, 1.);
    r.run(500)?;
    r.heard(1);
    let at = |r: &mut Shaped, i: usize| r.desk(i).0.live.lock().mix.board.decks[0].pos;
    let (mut next, mut n, mut still) = (0, 0, 0);
    for ms in 0..4000 {
        if ms == next {
            let wait = gap * [3, 1, 4, 4][n % 4] / 3;
            n += 1;
            next += wait.max(1);
            let mut m = Change::new(0, Op::Wheel, 24.).on(&r.clock.board().decks[0]);
            m.jog_breaks_sync = Some(false);
            // As `selecta_desk::jog` sets it for the longest of these gaps.
            let glide = (600 + gap * 4 / 3 * 96).clamp(1200, 19200) as u16;
            m.glide = glides.then_some(glide);
            let (c, link) = r.desk(0);
            c.local(link, Local::Change(Box::new(m), Delivery::Once));
        }
        let before = at(&mut r, 1);
        r.step()?;
        // The device takes its sound every 10 ms.
        if ms > 1000 && r.ms.is_multiple_of(10) && at(&mut r, 1) == before {
            still += 10;
        }
    }
    let heard = r.heard(1);
    r.run(1500)?;
    let missed = at(&mut r, 1) - at(&mut r, 0);
    Ok((heard, still, missed))
}
#[test]
fn a_slow_wheel_moves_a_guests_record_without_stops() -> Result<()> {
    for gap in [6, 60] {
        let (_, still, missed) = slow_turn(gap, true)?;
        assert!(
            still <= 30,
            "one count every {gap} ms: still for {still} ms"
        );
        assert!(missed.abs() < 0.01, "{missed}");
    }
    let (_, still, _) = slow_turn(60, false)?;
    assert!(still > 1000, "The wheel has to be slow enough to show it");
    Ok(())
}

// A listening desktop waited for all the sound of the set, a minute and more,
// a DJ's desktop for the last 20 s of it. Both join as fast as a page now, also
// when their place in the room was given up.
#[test]
fn a_desktop_hears_a_long_set_as_soon_as_a_page_does() -> Result<()> {
    let page = joins_a_set(Guest::PageDesk)?;
    for guest in [Guest::Desk, Guest::Listener] {
        let desktop = joins_a_set(guest)?;
        assert!(
            desktop < page + 500,
            "{guest:?} after {desktop} ms, a page after {page} ms"
        );
    }
    Ok(())
}
/// A loop can go round right after somebody joined. Its start has to be there.
#[test]
fn who_joins_during_a_loop_hears_it_go_round() -> Result<()> {
    for late in [0, 900, 1800] {
        let mut r = Shaped::new(internet(50., 0.0005), 1)?;
        r.join(Guest::Desk, false)?;
        r.run(100)?;
        for side in 0..4 {
            r.load(side, side);
            r.run(500)?;
            r.act(side, Op::Fader, 0.8);
            r.act(side, Op::Play, 0.);
        }
        r.run(10_000)?;
        r.act(0, Op::Loop, 8.);
        r.run(4000 + late)?;
        assert!(r.clock.board().decks[0].looping());
        r.shaping = true;
        let i = r.join(Guest::Desk, true)?;
        r.waits(i)?;
        r.run(4000)?;
        assert_eq!(r.heard(i).misses, 0, "joined {late} ms later");
    }
    Ok(())
}
/// Four decks have played for 25 s. Returns the milliseconds until the guest
/// hears them.
fn joins_a_set(guest: Guest) -> Result<u64> {
    let mut r = Shaped::new(internet(50., 0.0005), 1)?;
    r.join(Guest::Desk, false)?;
    r.run(100)?;
    for side in 0..4 {
        r.load(side, side);
        r.run(500)?;
    }
    for side in 0..4 {
        r.act(side, Op::Fader, 0.8);
        r.act(side, Op::Play, 0.);
    }
    r.run(25_000)?;
    assert!(r.clock.board().decks[..4].iter().all(|d| d.playing));
    r.shaping = true;
    let i = r.join(guest, true)?;
    let took = r.waits(i)?;
    println!("{guest:?} after {took} ms");
    // The rest follows, for the room's exact mix (client/exact.rs).
    assert_eq!(r.desk(i).0.replay.is_some(), guest != Guest::PageDesk);
    assert_eq!(r.heard(i).misses, 0, "{guest:?} mixed sound it lacks");
    if guest == Guest::Listener {
        r.run(5000)?;
        r.returns(i, guest, 8000)?;
        let again = r.waits(i)?;
        println!("{guest:?} back after {again} ms");
        assert!(again < took + 500, "{again} ms to come back");
        assert!(r.desk(i).0.replay.is_some());
        assert_eq!(r.heard(i).misses, 0, "mixed sound it lacks");
    }
    Ok(took)
}
