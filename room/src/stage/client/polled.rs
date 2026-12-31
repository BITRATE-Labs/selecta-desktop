//! A DJ in a room for a caller without threads or blocking sockets, such as
//! a web page: the caller opens and closes WebSockets when asked (`Action`),
//! passes their frames in (`receive`) and calls `tick` often. Every message
//! is handled by the same `Client` the desktop runs; only the socket pumps
//! and the loaders are stepped here instead of threads.
//! A load waits until the caller hands the library the decoded clip
//! (`wanted`, `refuse`), as a polled practice session does.
use super::*;
use guest::{AUDIO, CONTROL, Guest};
use socket::Hello;

/// What the caller should do with its sockets. `u32` names one pair.
#[derive(Debug)]
pub enum Action {
    /// Open both lanes of a pair to this endpoint (`relay:<room id>` or a
    /// loopback `ws://` address).
    Dial(u32, String),
    Send(u32, usize, Vec<u8>),
    Close(u32),
}

/// One pair of sockets: the room's, or the next clock's during a handoff.
struct Line {
    conn: u32,
    guest: Guest,
    key: [u8; 32],
    hello: Hello,
    route: Route,
    opened: f64,
    /// Bound once both lanes are open: what the client writes to each lane.
    ports: Option<[Arc<socket::Outbox>; 2]>,
    net: Sender<Input>,
    inbox: Option<Receiver<Input>>,
    /// A handoff's pair, until the next clock confirms this DJ.
    next: Option<Epoch>,
    link: Option<SessionLink>,
    /// A confirmed handoff's pair, waiting for the cut.
    ready: Option<Epoch>,
    /// When the next audio page may leave on a relayed link: the desktop pump
    /// spreads them at the same rate.
    send_after: f64,
}

pub struct PolledRoom {
    client: Client,
    work: Queue,
    background: Queue,
    loads: Vec<(Key, LoadJob)>,
    refused: Vec<(Id, String)>,
    link: Option<(SessionLink, Receiver<Input>)>,
    main: u64,
    lines: Vec<Line>,
    redial: Option<f64>,
    report: f64,
    serial: u32,
    actions: VecDeque<Action>,
}

/// Milliseconds between pages: a web page can only send whole ones.
const PACE: f64 = 18.;

pub(in crate::stage) fn open(
    lib: Library,
    route: Route,
    name: String,
    cookie: Option<Cookie>,
) -> Session {
    let (mut session, mut client, work, background) = Client::new(
        lib,
        route,
        name,
        None,
        Faults::default(),
        cookie.unwrap_or_else(random),
    );
    client.polled = true;
    session.room = Some(Box::new(Mutex::new(PolledRoom {
        client,
        work,
        background,
        loads: vec![],
        refused: vec![],
        link: None,
        main: 0,
        lines: vec![],
        redial: Some(0.),
        report: -10_000.,
        serial: 0,
        actions: VecDeque::new(),
    })));
    session
}

impl PolledRoom {
    /// The time the caller last gave, in milliseconds.
    pub fn now(&self) -> f64 {
        self.client.given
    }

    /// A share of the room's exact mix, for a caller with time to spare.
    pub fn catch_up(&mut self) {
        if let Some((link, _)) = &self.link
            && let Err(e) = self.client.replay_step(link)
        {
            self.client.notice(e);
        }
    }

    /// The next thing to do with the sockets.
    pub fn action(&mut self) -> Option<Action> {
        self.actions.pop_front()
    }

    /// Edits the room waits for this computer to decode, once each.
    pub fn wanted(&self) -> Vec<Id> {
        let mut ids: Vec<Id> = vec![];
        for (_, job) in &self.loads {
            if job.current() && !ids.contains(&job.id) {
                ids.push(job.id)
            }
        }
        ids
    }

    pub fn refuse(&mut self, id: Id, why: String) {
        self.refused.push((id, why));
    }

    /// Leave the room: say so to the clock and close the sockets.
    pub fn leave(&mut self) {
        if let Some((link, _)) = &self.link {
            let _ = link.control.send(&Msg::Leave);
        }
        self.flush();
        for l in std::mem::take(&mut self.lines) {
            self.actions.push_back(Action::Close(l.conn));
        }
        self.link = None;
        self.redial = None;
    }

    /// One frame from a socket of pair `conn`.
    pub fn receive(&mut self, conn: u32, lane: usize, packet: &[u8], now: f64) {
        self.client.given = now;
        let Some(i) = self.lines.iter().position(|l| l.conn == conn) else {
            return;
        };
        if let Err(e) = self.read(i, lane, packet, now) {
            self.fail(conn, e);
        }
        self.flush();
    }

    /// The socket of pair `conn` closed, with the relay's close code.
    pub fn closed(&mut self, conn: u32, code: u16) {
        if !self.lines.iter().any(|l| l.conn == conn) {
            return;
        }
        let e = if code == 4404 {
            anyhow::Error::new(edge::Missing)
        } else {
            anyhow!("Connection lost")
        };
        self.fail(conn, e);
    }

    /// Keepalives, loads, the join and the room's own steps. Call often
    /// (every audio callback) with the page's time in milliseconds.
    pub fn tick(&mut self, now: f64) {
        self.client.given = now;
        if self.link.is_none() && self.lines.is_empty() && self.redial.is_some_and(|t| t <= now) {
            self.redial = None;
            self.client.transfer = Default::default();
            let route = self.client.route;
            self.dial(route, self.client.cookie, None, now);
        }
        for i in (0..self.lines.len()).rev() {
            let l = &mut self.lines[i];
            let late = (l.ports.is_none() || l.next.is_some()) && now - l.opened > 6000.;
            let result = if late {
                Err(anyhow!("Could not reach the room"))
            } else {
                l.guest.keepalive(now)
            };
            if let Err(e) = result {
                let conn = l.conn;
                self.fail(conn, e);
            }
        }
        if let Some((id, route, cookie)) = self.client.dialing.take() {
            self.dial(route, cookie, Some(id), now);
        }
        self.handoff();
        if let Err(e) = self.step() {
            let conn = self.main().map(|l| l.conn);
            if let Some(conn) = conn {
                self.fail(conn, e);
            }
        }
        self.flush();
    }

    fn main(&self) -> Option<&Line> {
        self.lines.iter().find(|l| l.guest.pair == self.main)
    }

    fn dial(&mut self, route: Route, cookie: Cookie, next: Option<Epoch>, now: f64) {
        self.serial += 1;
        let (net, inbox) = bounded(1024);
        let endpoint = if route.remote() {
            format!("relay:{}", route.relay_room())
        } else {
            format!("ws://{}/selecta", route.addr)
        };
        self.lines.push(Line {
            conn: self.serial,
            guest: Guest::new(now),
            key: route.key,
            hello: Hello {
                profile: None,
                cookie,
                admission: route.admission,
                pair: 0,
                bulk: false,
                name: self.client.name.clone(),
                skip: true,
                backfill: false,
                callouts: true,
                chat_and_pins: true,
                squeeze: true,
            },
            route,
            opened: now,
            ports: None,
            net,
            inbox: Some(inbox),
            next,
            link: None,
            ready: None,
            send_after: now,
        });
        self.actions.push_back(Action::Dial(self.serial, endpoint));
    }

    fn read(&mut self, i: usize, lane: usize, packet: &[u8], now: f64) -> Result<()> {
        let l = &mut self.lines[i];
        let Some(bytes) = l.guest.receive(lane, packet, now, l.key, &l.hello)? else {
            if l.ports.is_none() && l.guest.open(CONTROL) && l.guest.open(AUDIO) {
                self.bind(i)?;
            }
            return Ok(());
        };
        let pair = l.guest.pair;
        let input = if lane == AUDIO {
            let digest = media::digest(&bytes);
            Input::Page(pair, bytes.into(), digest)
        } else {
            Input::Json(pair, Box::new(serde_json::from_slice(&bytes)?))
        };
        l.net
            .try_send(input)
            .map_err(|_| anyhow!("Room inbox full"))
    }

    /// Both lanes are open: the client can write to them.
    fn bind(&mut self, i: usize) -> Result<()> {
        let l = &mut self.lines[i];
        let peer = l.guest.peers[CONTROL].clone().unwrap_or_default();
        let (control, a) = Port::queued(false, peer.clone(), l.guest.handshake_ms)?;
        let (bulk, b) = Port::queued(true, peer, l.guest.handshake_ms)?;
        l.ports = Some([a, b]);
        let link = SessionLink {
            pair: l.guest.pair,
            control,
            bulk,
        };
        if l.next.is_some() {
            l.link = Some(link);
            return Ok(());
        }
        let inbox = l.inbox.take().unwrap();
        self.main = link.pair;
        self.link = Some((link, inbox));
        self.client.linked();
        Ok(())
    }

    /// The next clock's pair is open: it must confirm this DJ first.
    fn handoff(&mut self) {
        let Some(i) = self
            .lines
            .iter()
            .position(|l| l.next.is_some() && l.link.is_some())
        else {
            return;
        };
        let l = &mut self.lines[i];
        let Ok(first) = l.inbox.as_ref().unwrap().try_recv() else {
            return;
        };
        let (id, role) = (l.next.unwrap(), self.client.role);
        let confirmed = matches!(&first, Input::Json(n, m) if *n == l.guest.pair
            && matches!(&**m, Msg::Bridge(b) if matches!(**b, Bridge::Registered(t, r) if t == id && r == role)));
        let result = if confirmed {
            l.ready = l.next.take();
            Ok(handoff::PreparedLink::Connected(Box::new(handoff::Next {
                route: l.route,
                cookie: l.hello.cookie,
                link: l.link.take().unwrap(),
                net: l.inbox.take().unwrap(),
            })))
        } else {
            let conn = l.conn;
            self.lines.remove(i);
            self.actions.push_back(Action::Close(conn));
            Err(anyhow!("Unconfirmed DJ on the next clock"))
        };
        if let Some((link, _)) = &self.link
            && let Err(e) = self.client.staged(link, id, result)
        {
            self.client.notice(e);
        }
    }

    /// What the desktop's room thread does between waits, without waiting.
    fn step(&mut self) -> Result<()> {
        let Some((mut link, mut net)) = self.link.take() else {
            return Ok(());
        };
        let result = self.pass(&mut link, &mut net);
        let pair = link.pair;
        self.link = Some((link, net));
        // A handoff's cut moved the room to the next clock's pair.
        if pair != self.main {
            let old = self.main;
            self.main = pair;
            for l in self.lines.iter_mut() {
                if l.guest.pair == pair {
                    l.ready = None;
                }
            }
            self.close(|l| l.guest.pair == old);
        }
        // A cancelled handoff leaves its pair behind.
        let current = self.client.transfer_id();
        self.close(|l| l.next.or(l.ready).is_some_and(|id| Some(id) != current));
        result
    }

    fn close(&mut self, which: impl Fn(&Line) -> bool) {
        // Every audio callback checks for a cancelled handoff. Keep the
        // socket storage in place while the same connection plays on.
        self.lines.retain(|line| {
            if !which(line) {
                return true;
            }
            self.actions.push_back(Action::Close(line.conn));
            false
        });
    }

    fn pass(&mut self, link: &mut SessionLink, net: &mut Receiver<Input>) -> Result<()> {
        let c = &mut self.client;
        if c.cut.swap(false, Ordering::AcqRel) {
            bail!("Link interrupted")
        }
        while let Ok(a) = c.rx.try_recv() {
            c.local(link, a);
        }
        c.settle(link, false);
        // Loads: a job waits for its clip from the caller, or its refusal.
        while let Ok(job) = self.work.try_recv().or_else(|_| self.background.try_recv()) {
            if job.1.claim() {
                self.loads.push(job);
            }
        }
        let mut i = 0;
        while i < self.loads.len() {
            let (_, job) = &self.loads[i];
            let refusal = self.refused.iter().find(|(id, _)| *id == job.id);
            if job.current() && refusal.is_none() && c.lib.cached(job.id).is_none() {
                i += 1;
                continue;
            }
            let (key, job) = self.loads.swap_remove(i);
            if !job.current() {
                continue;
            }
            let result = match refusal {
                Some((_, why)) => Err(anyhow!("{why}")),
                None => job.prepare(&c.lib),
            };
            c.complete(link, Done::Source(key, job, result))?;
        }
        self.refused.clear();
        c.chase(link)?;
        while let Ok(m) = net.try_recv() {
            c.input(link, net, m)?;
            // Drain each answer before the next message, as the pump threads
            // would: a burst of page requests never fills a lane's queue.
            Self::drain(&mut self.lines, c.given);
        }
        c.periodic()
    }

    /// Seal what the client wrote to each bound control lane.
    fn drain(lines: &mut [Line], now: f64) {
        for l in lines.iter_mut() {
            let Some(ports) = &l.ports else { continue };
            while let Some(m) = ports[CONTROL].pop(true) {
                let _ = l.guest.seal(CONTROL, &m, now);
            }
        }
    }

    fn flush(&mut self) {
        let now = self.client.given;
        Self::drain(&mut self.lines, now);
        for l in self.lines.iter_mut() {
            let pace = l.route.remote();
            while let Some(m) = l
                .ports
                .as_ref()
                .and_then(|p| p[AUDIO].pop(!pace || l.send_after <= now))
            {
                if l.guest.seal(AUDIO, &m, now).is_err() {
                    break;
                }
                if pace {
                    l.send_after = l.send_after.max(now) + PACE;
                }
            }
            while let Some((lane, data)) = l.guest.out.pop_front() {
                self.actions.push_back(Action::Send(l.conn, lane, data));
            }
        }
    }

    /// Pair `conn` failed: a handoff's pair fails the handoff; the room's
    /// own pair ends this connection, and the client decides what next.
    fn fail(&mut self, conn: u32, e: anyhow::Error) {
        let Some(i) = self.lines.iter().position(|l| l.conn == conn) else {
            return;
        };
        let line = self.lines.remove(i);
        self.actions.push_back(Action::Close(conn));
        if let Some(id) = line.next.or(line.ready) {
            if let Some((link, _)) = &self.link
                && let Err(e) = self.client.staged(link, id, Err(e))
            {
                self.client.notice(e);
            }
            return;
        }
        if self.link.is_some() && line.guest.pair != self.main {
            return;
        }
        self.link = None;
        for l in std::mem::take(&mut self.lines) {
            self.actions.push_back(Action::Close(l.conn));
        }
        if self.client.stop.load(Ordering::Acquire) {
            return;
        }
        let mut report = self.report;
        let wait = self.client.closed(Err(e), &mut report);
        self.report = report;
        self.redial = wait.map(|w| self.client.given + w.as_secs_f64() * 1000.);
    }
}
