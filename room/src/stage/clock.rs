//! One sample clock for every deck. No dependency on an audio device or a library.
use super::*;
use socket::{Bytes, Input, Packet, Port};
use std::{net::TcpListener, sync::atomic::AtomicUsize};
mod dispatch;
mod handoff;
mod health;
mod members;
mod samples;
mod studio;
pub(super) use handoff::{Standby, standby};
mod transfer;
use health::{Flow, Health};
use members::Membership;
use transfer::Slot;
// A clock accepted from a peer runs in this process. Its lifetime is
// independent of this DJ's deck session, including after Leave or removal.
// The creator's original SelectaClock process does not need a desktop guard.
static DEPENDENT_ROOMS: AtomicUsize = AtomicUsize::new(0);

pub fn keeping_time_for_others() -> bool {
    DEPENDENT_ROOMS.load(Ordering::Acquire) != 0
}

#[derive(Default)]
struct CloseGuard(bool);
impl CloseGuard {
    fn update(&mut self, needed: bool) {
        if self.0 != needed {
            if needed {
                DEPENDENT_ROOMS.fetch_add(1, Ordering::AcqRel);
            } else {
                DEPENDENT_ROOMS.fetch_sub(1, Ordering::AcqRel);
            }
            self.0 = needed;
        }
    }
}
impl Drop for CloseGuard {
    fn drop(&mut self) {
        self.update(false);
    }
}

pub struct Relay {
    owner_claim: Option<Cookie>,
    output: MasterBus,
    edge: Option<edge::Listener>,
    listener: TcpListener,
    route: Route,
    playout: Playout,
}
impl Relay {
    pub fn bind(ip: Ipv4Addr, port: u16) -> Result<Self> {
        ensure!(
            private(ip),
            "Choose a private IPv4 address on this computer"
        );
        let listener = TcpListener::bind((ip, port))?;
        let route = Route {
            coded: false,
            room: None,
            network: ROOM,
            addr: SocketAddrV4::new(ip, listener.local_addr()?.port()),
            key: random(),
            admission: random(),
        };
        Ok(Self {
            owner_claim: None,
            output: MasterBus::performance(),
            edge: None,
            listener,
            route,
            playout: Playout::default(),
        })
    }
    pub fn coded() -> Result<Self> {
        let mut relay = Self::bind(Ipv4Addr::LOCALHOST, 0)?;
        relay.route.coded = true;
        relay.route.admission = edge::ticket();
        relay.edge = Some(edge::Listener::register(relay.route.admission)?);
        Ok(relay)
    }
    /// Return a private bootstrap ticket for the authenticated creator.
    /// This includes their reconnect cookie and must never be shared or logged.
    pub fn hosted() -> Result<(Self, String)> {
        let mut relay = Self::coded()?.with_playout(Playout::Internet);
        let claim: Cookie = random();
        relay.owner_claim = Some(claim);
        let ticket = format!(
            "promoted///{}/{}/",
            hex::encode(relay.route.admission),
            hex::encode(claim)
        );
        Ok((relay, ticket))
    }
    /// For the parent desktop process only. The clipboard and room peers
    /// always receive invite(), never the local listener credentials.
    pub fn bootstrap(&self) -> String {
        if self.route.coded {
            format!("local/{}", self.route.direct())
        } else {
            self.invite()
        }
    }
    pub fn with_output(mut self, output: MasterBus) -> Self {
        if output.valid() && !output.legacy {
            self.output = output;
        }
        self
    }
    pub fn with_playout(mut self, playout: Playout) -> Self {
        self.playout = playout;
        self
    }
    pub fn invite(&self) -> String {
        self.route.invite()
    }
    /// Negotiate as an earlier release did.
    #[cfg(test)]
    pub(super) fn speaking(mut self, minor: u16) -> Self {
        self.route.network.minor = minor;
        self
    }
    pub fn run(self, empty_timeout: Duration) -> Result<()> {
        crate::tag_clock();
        crate::log(format!("room: clock started · {}", crate::version::APP));
        let (tx, rx) = bounded(1024);
        let stop = Arc::new(AtomicBool::new(false));
        let registration = self
            .edge
            .map(|listener| listener.listen(socket::relayed(tx.clone())))
            .transpose()?;
        socket::accept(self.listener, self.route, tx, stop.clone())?;
        scheduler::playback();
        let mut clock = Clock::new();
        clock.board.output = self.output;
        // A joining mixer is rebuilt from the journal, even before anyone
        // has touched a deck. Seed the initial board with a neutral edit.
        clock.commit(
            Actor::System,
            Change::new(0, Op::Headroom, self.output.headroom.into()),
        )?;
        clock.registration = registration;
        clock.turn.timing.hosted = self.owner_claim.is_some();
        clock.owner_claim = self.owner_claim;
        clock.playout = self.playout;
        clock.members.admission = self.route.admission;
        let result = clock.serve(rx, empty_timeout);
        stop.store(true, Ordering::Release);
        result
    }
}
#[derive(Default)]
struct Channel {
    control: Option<Port>,
    bulk: Option<Port>,
}
impl Channel {
    fn send(&self, m: &Msg) {
        if let Some(p) = &self.control {
            let _ = p.send(m);
        }
    }
    fn bytes(&self, data: &Packet) {
        if let Some(p) = &self.control {
            let _ = p.bytes(data.clone());
        }
    }
}
struct Pending {
    listener: bool,
    cookie: Cookie,
    admission: Cookie,
    name: String,
    ports: Channel,
    since: Instant,
}
#[derive(Clone, Copy)]
struct LibraryRequest {
    owner: Actor,
    id: Id,
    rev: u64,
    until: u64,
}
#[derive(Default)]
struct Peer {
    library_requests: [Option<LibraryRequest>; DECKS],
    studio: [Option<StudioReport>; DECKS],
    person: Person,
    vote_after: u64,
    ports: Channel,
    pair: Option<u64>,
    left: Option<Instant>,
    joining: bool,
    ticket: u64,
    issued: Flow,
    receiving: Flow,
    /// When the current connection opened, and the pages received before it.
    since: u64,
    before: (u64, u64),
    live_at: u64,
    next_spare: u64,
    has: HashMap<Key, Vec<bool>>,
    hints: [Option<Key>; 2],
    rtt_seen: u64,
    /// The usual round trip, in ms. A shorter one counts at once. A lasting
    /// change of path becomes the new usual within seconds.
    rtt_usual: Option<u32>,
    transfer: Option<(Key, usize, Instant)>,
    reacted: Option<u64>,
    /// A listener who joined with the room code, not from the public list.
    coded: bool,
}
/// Frames between two pings.
const PING: u64 = 24_000;
/// Within the least reserve a guest keeps (`Playout::transit`, 56 ms).
const LATE_MS: u32 = 40;
impl Peer {
    fn active(&self) -> bool {
        self.person.connected && (self.person.live || self.joining)
    }
    fn send(&self, m: &Msg) {
        self.ports.send(m)
    }
    /// Pages that are not urgent allowed on the wire. No `spare` ones while
    /// this peer's timing is late: pages and pulses have separate sockets, but
    /// share the path between the computers, and pages can fill it.
    fn window(&self, spare: bool, now: u64) -> usize {
        let late = spare
            && self.rtt_usual.is_some_and(|ms| {
                let limit = ms + LATE_MS;
                // The latest answer, or the next one, which is overdue.
                self.person.rtt_ms > limit || now > self.rtt_seen + PING + u64::from(limit) * 48
            });
        if late { 0 } else { transfer::SPARE_WINDOW }
    }
    fn has(&self, key: Key, i: usize) -> bool {
        self.has
            .get(&key)
            .is_some_and(|pages| pages.get(i) == Some(&true))
    }
}
#[derive(Clone, Copy)]
struct PendingSeek {
    who: Actor,
    input: selecta_engine::mix::InputSource,
    at: f64,
    until: u64,
}
#[derive(Clone, Copy, Default)]
struct Aim {
    // Audio keeps playing at the original position while this fills.
    pending: Option<PendingSeek>,
    // A drag on a paused deck is held until the selected samples are present.
    seek: Option<(Actor, f64)>,
    extra: Option<(usize, u64)>,
    hints: [Option<usize>; 8],
}
#[derive(Default)]
struct Clock {
    owner_claim: Option<Cookie>,
    registration: Option<edge::Registration>,
    // The owner's opt-in belongs to this clock, never a handoff or recording.
    listener_name: Option<String>,
    samples: Vec<RoomPad>,
    playout: Playout,
    now: u64,
    seq: u64,
    board: Board,
    participants: BTreeMap<Actor, Peer>,
    members: Membership,
    health: Health,
    turn: handoff::Turn,
    identities: HashMap<Cookie, Actor>,
    links: HashMap<u64, Actor>,
    pending: HashMap<u64, Pending>,
    next: u32,
    tracks: [Option<Key>; DECKS],
    // Several decks can share one cached edit but have different loaders.
    loaded_by: [String; DECKS],
    cue_maps: [(Option<Actor>, Option<DeckCues>); DECKS],
    cache: BTreeMap<Key, Slot>,
    next_key: Key,
    aims: [Aim; DECKS],
    journal: VecDeque<Move>,
    future: BTreeMap<(u64, u64), (Actor, Change)>,
    order: u64,
    roster_changed: bool,
    load_changed: bool,
    dirty: bool,
    last: u64,
    last_load: u64,
    last_ping: u64,
    pointers: pointers::Pending,
    last_data: u64,
    last_roster: u64,
    background: u64,
    rotation: usize,
    settings: Settings,
    asks: Vec<Actor>,
    cooldown: HashMap<Actor, u64>,
    reactions: (u64, u32),
}
/// Each listener costs the leader's upload and relay messages. See
/// docs/Rooms.md before raising this.
const MAX_LISTENERS: usize = 8;
impl Clock {
    fn new() -> Self {
        Self {
            settings: Settings {
                close_room: true,
                auto_approve: Some(false),
                deck_grants: Some(Vec::new()),
                ..Settings::default()
            },
            board: Board {
                output: MasterBus::performance(),
                ..Default::default()
            },
            ..Default::default()
        }
    }
    fn serve(&mut self, rx: Receiver<Input>, empty_timeout: Duration) -> Result<()> {
        let epoch = Instant::now();
        let base = self.now;
        let pulse = self.playout.pulse();
        let mut last_copy = base;
        let mut seen = epoch;
        let local = self.turn.timing.leader;
        let hosted_here = self.turn.timing.generation > 0;
        let mut guard = CloseGuard::default();
        loop {
            if self.turn.finished {
                // Drop the old listening socket once the final ordered frame
                // has left the send queues. This clock is no longer active.
                thread::sleep(Duration::from_millis(450));
                break;
            }
            let now = (base + elapsed(epoch)).max(self.now);
            // Confirm the shared timeline twice as often for the short buffer.
            // A client's audio thread cannot consume any later command early.
            if now >= self.last + pulse {
                self.tick(now)?;
                if !self.moving() {
                    self.refresh_studio()?;
                }
                self.last = now;
                self.broadcast(&Msg::Pulse(now), true);
                // A copy every third report can bridge a delayed control
                // socket. Never interrupt an audio upload to make room.
                if self.playout == Playout::Internet && now - last_copy >= 3 * pulse {
                    last_copy = now;
                    let report = timing::Report {
                        through: now,
                        seq: self.seq,
                    }
                    .encode();
                    for peer in self.participants.values() {
                        if peer.person.live
                            && peer.person.connected
                            && Some(peer.person.role) != self.turn.timing.leader
                            && let Some(port) = &peer.ports.bulk
                        {
                            port.timing(&report);
                        }
                    }
                }
            }
            if let Some(mut frame) = self.pointers.take(now) {
                frame.retain(|(who, _)| {
                    self.participants
                        .get(who)
                        .is_some_and(|p| p.person.live && p.person.connected)
                });
                if !frame.is_empty()
                    && let Ok(bytes) = socket::pack(&Msg::Pointers(frame))
                {
                    for peer in self
                        .participants
                        .values()
                        .filter(|p| p.person.live && p.person.connected)
                    {
                        if let Some(port) = &peer.ports.control {
                            port.pointer(&bytes);
                        }
                    }
                }
            }
            if self.last_ping + PING <= now {
                self.last_ping = now;
                self.broadcast(&Msg::Ping(now), false);
                self.expire();
                if self.links.is_empty()
                    || (self.turn.timing.hosted
                        && !self
                            .participants
                            .values()
                            .any(|p| p.person.connected && p.person.access != Access::Listener))
                {
                    if seen.elapsed()
                        >= empty_timeout.max(if self.next == 0 {
                            Duration::from_secs(30)
                        } else {
                            Duration::ZERO
                        })
                    {
                        break;
                    }
                } else {
                    seen = Instant::now();
                }
            }
            if (self.dirty && now >= self.last_data + 72) || now >= self.last_data + 384 {
                self.last_data = now;
                self.dirty = false;
                self.distribute()?;
            }
            if self.roster_changed || now >= self.last_roster + 48000 {
                self.last_roster = now;
                self.roster_changed = false;
                guard.update(hosted_here && self.participants.keys().any(|id| Some(*id) != local));
                self.roster();
            }
            if self.load_changed || now >= self.last_load + 7200 {
                self.last_load = now;
                self.load_changed = false;
                self.watch();
                self.progress();
            }
            let wait = Duration::from_secs_f64(
                ((self.last + pulse).saturating_sub(base + elapsed(epoch))) as f64 / HZ,
            );
            if let Ok(packet) = rx.try_recv() {
                let then = base + elapsed(epoch);
                if then > self.now {
                    self.tick(then)?
                }
                self.input(packet);
                // Don't let a queue of acknowledgements starve the clock.
                for item in rx.try_iter().take(15) {
                    if self.turn.finished {
                        break;
                    }
                    self.input(item)
                }
            } else {
                thread::sleep(wait.min(Duration::from_micros(650)));
            }
        }
        Ok(())
    }
    fn broadcast(&self, msg: &Msg, only_active: bool) {
        if let Ok(bytes) = socket::pack(msg) {
            for p in self
                .participants
                .values()
                .filter(|p| p.person.connected && (!only_active || p.active()))
            {
                p.ports.bytes(&bytes)
            }
        }
    }
    fn notice(&self, who: Actor, err: impl ToString) {
        if let Some(peer) = self.participants.get(&who) {
            peer.send(&Msg::Notice(err.to_string()))
        }
    }
    fn input(&mut self, packet: Input) {
        let (who, result) = match packet {
            Input::Open {
                pair,
                cookie,
                admission,
                name,
                port,
            } => {
                self.connect(pair, cookie, admission, name, port);
                return;
            }
            Input::End(pair) => {
                self.disconnect(pair, false);
                return;
            }
            Input::Page(pair, bytes, digest) => {
                let Some(&who) = self.links.get(&pair) else {
                    return;
                };
                (who, self.upload(who, bytes, digest))
            }
            Input::Json(pair, msg) => {
                let Some(&who) = self.links.get(&pair) else {
                    return;
                };
                (who, self.command(who, *msg))
            }
        };
        if let Err(e) = result {
            self.notice(who, e)
        }
    }
    fn connect(&mut self, pair: u64, cookie: Cookie, admission: Cookie, name: String, port: Port) {
        if self.links.contains_key(&pair) {
            return;
        }
        let pending = self.pending.entry(pair).or_insert_with(|| Pending {
            listener: port.listener,
            cookie,
            admission,
            name: label(&name, 28),
            ports: Channel::default(),
            since: Instant::now(),
        });
        if pending.cookie != cookie
            || pending.admission != admission
            || pending.listener != port.listener
        {
            return;
        }
        if port.bulk {
            pending.ports.bulk = Some(port)
        } else {
            pending.ports.control = Some(port)
        }
        if pending.ports.control.is_none() || pending.ports.bulk.is_none() {
            return;
        }
        let Pending {
            name,
            ports,
            listener,
            ..
        } = self.pending.remove(&pair).unwrap();
        let a = ports.control.as_ref().unwrap();
        let b = ports.bulk.as_ref().unwrap();
        if a.peer != b.peer || a.profile != b.profile {
            return;
        }
        let build = a.peer.clone();
        // A late join replays recent boards, including transitions back to all parts.
        if build.network.minor < FOUR_PART_MINOR
            && (has_split_bass(&self.board)
                || self
                    .journal
                    .iter()
                    .any(|row| has_split_bass(&row.event.board)))
        {
            crate::log(format!(
                "room: a guest was turned away ({:?})",
                Exit::UpdateApp
            ));
            self.members.finish(ports, Exit::UpdateApp);
            return;
        }
        let profile = a.profile.clone();
        if self.turn.standby.is_some() && !self.identities.contains_key(&cookie) {
            return;
        }
        let returning = self.identities.contains_key(&cookie);
        let reason = self.deny(cookie, admission, listener).or_else(|| {
            let listeners = self
                .participants
                .values()
                .filter(|p| p.person.access == Access::Listener && p.person.connected)
                .count();
            let djs = self
                .participants
                .values()
                .any(|p| p.person.access != Access::Listener);
            // A listener never opens or owns a room.
            (listener && !returning && (listeners >= MAX_LISTENERS || !djs)).then_some(if djs {
                Exit::Full
            } else {
                Exit::Expired
            })
        });
        if let Some(reason) = reason {
            crate::log(format!("room: a guest was turned away ({reason:?})"));
            self.members.finish(ports, reason);
            return;
        }
        self.interrupt("The room changed. Try passing the clock again.");
        let who = *self.identities.entry(cookie).or_insert_with(|| {
            self.next += 1;
            Actor::Dj(self.next)
        });
        if let Some(old) = self.participants.get(&who).and_then(|m| m.pair) {
            self.disconnect(old, false)
        }
        let first = self.participants.is_empty();
        let fresh = !self.participants.contains_key(&who);
        let peer = self.participants.entry(who).or_default();
        peer.person = Person {
            build,
            profile,
            role: who,
            access: if first {
                Access::Owner
            } else if fresh && listener {
                Access::Listener
            } else {
                peer.person.access
            },
            name,
            connected: true,
            ..Default::default()
        };
        peer.left = None;
        peer.rtt_usual = None;
        peer.since = self.now;
        peer.before = peer.receiving.total;
        peer.ports = ports;
        peer.pair = Some(pair);
        peer.coded = listener && admission == self.members.admission;
        self.links.insert(pair, who);
        let skip = peer.ports.control.as_ref().is_some_and(|p| p.skip);
        crate::log(format!(
            "room: {who:?} {} as {:?}{}",
            if fresh { "joined" } else { "rejoined" },
            peer.person.access,
            if skip { ", at now" } else { "" }
        ));
        if let Some(id) = self.turn.standby {
            peer.person.live = true;
            peer.send(&Msg::Bridge(Box::new(Bridge::Registered(id, who))));
            return;
        }
        if first {
            self.owner_claim = None;
            if !self.turn.timing.hosted {
                self.turn.timing.leader = Some(who);
            }
        }
        peer.send(&Msg::Welcome(
            who,
            self.cache.keys().copied().collect(),
            self.playout,
        ));
        // The code admits DJs. Listeners never receive it.
        if admission != self.members.admission && !listener {
            peer.send(&Msg::Admission(self.members.admission));
        }
        for slot in self.cache.values() {
            if let Some(spec) = &slot.spec {
                peer.send(&Msg::Prepare(spec.clone()))
            }
        }
        self.roster_changed = true;
        self.load_changed = true;
        self.dirty = true;
    }
    fn roster(&self) {
        let people = self
            .participants
            .values()
            .map(|p| p.person.clone())
            .collect();
        let mut settings = self.settings.clone();
        if let Some(door) = &self.registration {
            let unlisted = settings.listing.is_none();
            settings.listed = door.report(unlisted, self.listener_name.is_some());
            door.list(
                settings
                    .listing
                    .as_ref()
                    .or(self.listener_name.as_ref())
                    .map(|name| edge::Listing {
                        unlisted,
                        name: name.clone(),
                        dj: self
                            .participants
                            .values()
                            .find(|p| p.person.access == Access::Owner)
                            .map_or_else(String::new, |p| p.person.name.clone()),
                        listeners: self
                            .participants
                            .values()
                            .filter(|p| p.person.access == Access::Listener && p.person.connected)
                            .count(),
                        requests: settings.requests,
                    }),
            );
        }
        self.broadcast(
            &Msg::Roster {
                people,
                voting: self.members.poll.is_some(),
                timing: self.turn.timing,
                first_seq: self.journal.front().map_or(0, |item| item.event.seq),
                settings,
                requests: self.asks.clone(),
            },
            false,
        );
        self.ballots()
    }
    /// Reactions are decoration. Drop any above one per second per person
    /// or eight per second in the room, and never queue them behind music.
    fn react(&mut self, who: Actor, kind: Reaction) {
        let second = self.now / u64::from(RATE);
        if self.reactions.0 != second {
            self.reactions = (second, 0);
        }
        let Some(p) = self.participants.get_mut(&who) else {
            return;
        };
        if !self.settings.reactions
            || !p.person.live
            || (p.person.access == Access::Listener && p.person.name.is_empty())
            || p.reacted.is_some_and(|t| t + u64::from(RATE) > self.now)
            || self.reactions.1 >= 8
        {
            return;
        }
        p.reacted = Some(self.now);
        self.reactions.1 += 1;
        if let Ok(bytes) = socket::pack(&Msg::Reacted(who, kind)) {
            for peer in self.participants.values().filter(|p| p.person.connected) {
                if let Some(port) = &peer.ports.control {
                    port.pointer(&bytes);
                }
            }
        }
    }
    fn disconnect(&mut self, pair: u64, leave: bool) {
        self.pending.remove(&pair);
        let Some(who) = self.links.remove(&pair) else {
            return;
        };
        self.interrupt("A connection changed. The clock stayed here.");
        self.pointers.forget(who);
        for (&actor, peer) in &mut self.participants {
            for request in &mut peer.library_requests {
                if actor == who || request.is_some_and(|r| r.owner == who) {
                    *request = None;
                }
            }
        }
        crate::log(format!(
            "room: {who:?} {}",
            if leave {
                "departed"
            } else {
                "dropped (connection ended)"
            }
        ));
        crate::log(self.person(who, None));
        let p = self.participants.get_mut(&who).unwrap();
        p.studio = Default::default();
        p.ports = Channel::default();
        p.person.live = false;
        p.person.connected = false;
        p.pair = None;
        p.joining = false;
        p.left = Some(Instant::now());
        // A reconnect with this cookie still owns its verified, immutable
        // pages. Only unacknowledged work is requested again.
        p.receiving.retain(self.now, |_| false);
        p.issued.retain(self.now, |_| false);
        p.hints = [None; 2];
        self.future.retain(|_, (a, _)| *a != who);
        self.cancel_peer_seeks(who);
        self.dirty = true;
        self.roster_changed = true;
        self.load_changed = true;
        self.prune();
        if leave {
            self.depart(who)
        }
    }
    fn expire(&mut self) {
        self.members
            .retiring
            .retain(|(when, _)| when.elapsed() < Duration::from_secs(1));
        self.finish_poll();
        self.expire_handoff();
        self.pending
            .retain(|_, p| p.since.elapsed() < Duration::from_secs(5));
        let gone: Vec<_> = self
            .participants
            .iter()
            .filter(|(_, p)| {
                p.left
                    .is_some_and(|x| x.elapsed() >= Duration::from_secs(4))
            })
            .map(|(a, _)| *a)
            .collect();
        for who in gone {
            crate::log(format!("room: {who:?} departed (did not return)"));
            self.depart(who)
        }
    }
    fn cancel_peer_seeks(&mut self, who: Actor) {
        for (i, aim) in self.aims.iter_mut().enumerate() {
            if aim
                .pending
                .is_some_and(|p| p.who == who || self.board.decks[i].owner == Some(who))
            {
                aim.pending = None;
            }
        }
    }
    fn depart(&mut self, who: Actor) {
        self.cancel_peer_seeks(who);
        self.pointers.forget(who);
        self.asks.retain(|a| *a != who);
        if let Some(ids) = &mut self.settings.deck_grants {
            ids.retain(|a| *a != who);
        }
        let Some(peer) = self.participants.remove(&who) else {
            return;
        };
        if self.turn.timing.leader == Some(who) {
            self.turn.timing.leader = None;
        }
        self.successor(who, peer.person.access);
        self.supplier_left(who);
        self.identities.retain(|_, role| *role != who);
        for i in 0..DECKS {
            let d = self.board.decks[i];
            if d.owner == Some(who) {
                let op = if d.playing || d.jog.moving() {
                    Op::Offer
                } else {
                    Op::Release
                };
                let _ = self.commit(who, Change::new(i, op, 1.).on(&d));
            }
            if self.aims[i].seek.is_some_and(|(a, _)| a == who) {
                self.aims[i].seek = None;
            }
            // A named invitation never becomes a public one if the recipient leaves.
            if d.recipient == Some(who) {
                let _ = self.commit(who, Change::new(i, Op::Decline, 0.).on(&d));
            }
        }

        self.roster_changed = true;
        self.load_changed = true;
    }
}
fn elapsed(epoch: Instant) -> u64 {
    (epoch.elapsed().as_nanos() * u128::from(RATE) / 1_000_000_000) as u64
}
