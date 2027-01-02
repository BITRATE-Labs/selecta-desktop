//! One sample clock for every deck. No dependency on an audio device or a library.
use super::*;
use socket::{Bytes, Input, Packet, Port};
use std::{net::TcpListener, sync::atomic::AtomicUsize};
mod asking;
mod connect;
mod dispatch;
mod handoff;
mod health;
mod marks;
mod members;
mod mic;
mod pace;
pub(super) use mic::{keep, prune};
mod samples;
mod split;
mod studio;
pub(super) use handoff::{Standby, standby};
mod transfer;
mod visits;
use health::{Flow, Health};
use members::Membership;
use transfer::Slot;
use wait::{Early, Wait, Waiting};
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
    replace: Option<LibraryReplacement>,
    match_loudness: bool,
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
    // Only included in the roster sent to DJs, never in a saved profile.
    contact: Option<String>,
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
    /// The parts of each waveform this DJ has, one bit each.
    waves: HashMap<Key, u64>,
    /// Older pages this DJ still needs to replay the set exactly.
    backfill: media::Backfill,
    /// Tracks this DJ compares with a file of their own, and until when the
    /// pages they need only later wait for that.
    checking: HashMap<Key, u64>,
    hints: [Option<Key>; 2],
    rtt_seen: u64,
    /// The usual round trip, in ms. A shorter one counts at once. A lasting
    /// change of path becomes the new usual within seconds.
    rtt_usual: Option<u32>,
    pace: pace::Pace,
    transfer: Option<(Key, usize, Instant)>,
    reacted: Option<u64>,
    annotated: Option<u64>,
    chatted: Option<u64>,
    mark_edits: (u64, u32),
    drawn: (u64, u32),
    pinged: (u64, u32),
    mark_revision: u64,
    /// A listener who joined with the room code, not from the public list.
    coded: bool,
    /// They were a listener when the current connection opened.
    listens: bool,
}
/// Frames between two pings.
const PING: u64 = 4_800;
/// Keep the person's place while a fresh pair of sockets arrives.
const RECONNECT: Duration = Duration::from_secs(4);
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
        if late {
            0
        } else {
            let pages = self.pace.pages(self.rtt_usual.unwrap_or(0));
            pages.clamp(1, transfer::SPARE_WINDOW)
        }
    }
    fn has(&self, key: Key, i: usize) -> bool {
        self.has
            .get(&key)
            .is_some_and(|pages| pages.get(i) == Some(&true))
    }
    fn checking(&self, key: Key, now: u64) -> bool {
        self.checking.get(&key).is_some_and(|until| now < *until)
    }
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
    visits: visits::Visits,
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
    waits: Vec<Wait>,
    early: Early,
    hints: [predict::Hints; DECKS],
    hint_since: [[u64; 8]; DECKS],
    regions: [transfer::Regions; DECKS],
    journal: VecDeque<Move>,
    air: mic::Air,
    future: BTreeMap<(u64, u64), (Actor, Change)>,
    // Two consecutive moves, validated together again when their beat arrives.
    paired_bass: HashSet<u64>,
    order: u64,
    roster_changed: bool,
    load_changed: bool,
    /// Who keeps each deck on Instant stems, as last told.
    studio_waiting: [Vec<Actor>; DECKS],
    /// Someone went live and hasn't been told where the decks have Studio.
    studio_joined: bool,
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
    asking: asking::Asking,
    reactions: (u64, u32),
    annotations: (u64, u32),
    drawings: (u64, u32),
    pings: (u64, u32),
    marks: VecDeque<RoomMessage>,
    chat: VecDeque<annotations::Said>,
    mark_revision: u64,
}
/// Each listener costs the leader's upload and relay messages. See
/// docs/Rooms.md before raising this.
const MAX_LISTENERS: usize = 8;
/// What the clock's own loop keeps between two rounds.
struct Beat {
    /// The last copy of the time on the audio sockets.
    copied: u64,
    /// When a DJ was last connected, and how long an empty room stays open.
    seen: u64,
    empty: u64,
    local: Option<Actor>,
    hosted_here: bool,
    guard: CloseGuard,
}
impl Clock {
    fn new() -> Self {
        Self {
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
        let mut beat = Beat {
            copied: base,
            seen: base,
            empty: (empty_timeout.as_secs_f64() * HZ) as u64,
            local: self.turn.timing.leader,
            hosted_here: self.turn.timing.generation > 0,
            guard: CloseGuard::default(),
        };
        loop {
            if self.turn.finished {
                // Drop the old listening socket once the final ordered frame
                // has left the send queues. This clock is no longer active.
                thread::sleep(Duration::from_millis(450));
                break;
            }
            let now = (base + elapsed(epoch)).max(self.now);
            if !self.beat(now, &mut beat)? {
                break;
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
    /// Everything that is due by now. False once the room is over.
    fn beat(&mut self, now: u64, beat: &mut Beat) -> Result<bool> {
        let pulse = self.playout.pulse();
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
            if self.playout == Playout::Internet && now - beat.copied >= 3 * pulse {
                beat.copied = now;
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
            if !self.has_connected_dj() {
                let patience = beat.empty.max(if self.next == 0 {
                    30 * u64::from(RATE)
                } else {
                    0
                });
                if now >= beat.seen + patience {
                    return Ok(false);
                }
            } else {
                beat.seen = now;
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
            beat.guard.update(
                beat.hosted_here && self.participants.keys().any(|id| Some(*id) != beat.local),
            );
            self.roster();
        }
        if self.load_changed || now >= self.last_load + 7200 {
            self.expire_marks();
            self.last_load = now;
            self.load_changed = false;
            self.watch();
            self.progress();
        }
        Ok(true)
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
            Input::Download(..) => unreachable!("Only a guest unpacks audio"),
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
    fn has_connected_dj(&self) -> bool {
        self.participants
            .values()
            .any(|p| p.person.connected && p.person.access != Access::Listener)
    }
    fn roster(&mut self) {
        self.send_visits();
        let people = self
            .participants
            .values()
            .map(|p| Person {
                contact: None,
                ..p.person.clone()
            })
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
                    .filter(|_| self.has_connected_dj())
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
        let mut roster = Msg::Roster {
            people,
            voting: self.members.poll.is_some(),
            timing: self.turn.timing,
            first_seq: self.journal.front().map_or(0, |item| item.event.seq),
            settings,
            requests: self.asks.clone(),
        };
        self.send_roster(&mut roster);
        self.ballots();
        self.sync_marks();
    }
    fn send_roster(&self, roster: &mut Msg) {
        let Ok(public) = socket::pack(roster) else {
            return;
        };
        let own = self.quiet_rosters(roster);
        let mut changed = false;
        if let Msg::Roster { people, .. } = roster {
            for person in people {
                if person.access != Access::Listener && person.connected && person.live {
                    person
                        .contact
                        .clone_from(&self.participants[&person.role].contact);
                    changed |= person.contact.is_some();
                }
            }
        }
        let performers = changed.then(|| socket::pack(roster).ok()).flatten();
        for peer in self.participants.values().filter(|p| p.person.connected) {
            if let Some(data) = own.get(&peer.person.role) {
                peer.ports.bytes(data);
            } else if peer.person.live && peer.person.access != Access::Listener {
                peer.ports.bytes(performers.as_ref().unwrap_or(&public));
            } else {
                peer.ports.bytes(&public);
            }
        }
    }

    /// Reactions are decoration. Drop any above one per second per person
    /// or eight per second in the room, and never queue them behind music.
    fn react(&mut self, who: Actor, kind: Reaction, deck: Option<DeckTarget>) {
        if deck.is_some_and(|d| !self.settings.deck_reactions || !d.playing(&self.board)) {
            return;
        }
        let second = self.now / u64::from(RATE);
        if self.reactions.0 != second {
            self.reactions = (second, 0);
        }
        let Some(p) = self.participants.get_mut(&who) else {
            return;
        };
        if !self.settings.reactions
            || !p.person.live
            || !p.person.connected
            || p.reacted.is_some_and(|t| t + u64::from(RATE) > self.now)
            || self.reactions.1 >= 8
        {
            return;
        }
        p.reacted = Some(self.now);
        self.reactions.1 += 1;
        let msg = match deck {
            Some(d) => Msg::ReactedOn(who, kind, d),
            None => Msg::Reacted(who, kind),
        };
        self.send_feedback(msg);
    }
    fn disconnect(&mut self, pair: u64, leave: bool) {
        self.pending.remove(&pair);
        let Some(who) = self.links.remove(&pair) else {
            return;
        };
        self.interrupt("A connection changed. Leadership not passed.");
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
        p.contact = None;
        p.pair = None;
        p.joining = false;
        p.left = Some(Instant::now());
        // A reconnect with this cookie still owns its verified, immutable
        // pages. Only unacknowledged work is requested again.
        p.receiving.retain(self.now, |_| false);
        p.issued.retain(self.now, |_| false);
        p.backfill.clear();
        p.checking.clear();
        p.hints = [None; 2];
        self.future.retain(|&(_, order), (a, _)| {
            if *a == who {
                self.paired_bass.remove(&order);
            }
            *a != who
        });
        self.cancel_waits(who);
        self.leave_mic(who);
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
        self.answer_quietly();
        self.progress_handoff();
        self.quiet_mic();
        self.pending
            .retain(|_, p| p.since.elapsed() < Duration::from_secs(5));
        let gone: Vec<_> = self
            .participants
            .iter()
            .filter(|(_, p)| p.left.is_some_and(|x| x.elapsed() >= RECONNECT))
            .map(|(a, _)| *a)
            .collect();
        for who in gone {
            crate::log(format!("room: {who:?} departed (did not return)"));
            self.depart(who)
        }
    }
    fn cancel_waits(&mut self, who: Actor) {
        self.early.forget(&self.board, who);
        let decks = &self.board.decks;
        self.waits
            .retain(|w| w.who != who && w.sides().all(|i| decks[i].owner != Some(who)));
    }
    fn depart(&mut self, who: Actor) {
        self.cancel_waits(who);
        self.pointers.forget(who);
        self.asker_left(who);
        self.settings.deck_grants.retain(|a| *a != who);
        if let Some(slots) = &mut self.settings.split_decks {
            slots.remove(&who);
        }
        let Some(peer) = self.participants.remove(&who) else {
            return;
        };
        // Pins belong to this room until explicitly unpinned. Moderators
        // can release them even after the DJ who made them has left.
        self.remove_marks(|entry| entry.role == who && !entry.message.pinned());
        self.visits.departed(&peer.person);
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

/// The room's own clock on made up time, for a simulated network.
#[cfg(test)]
pub(super) struct Bench(Clock, Beat);
#[cfg(test)]
impl Bench {
    pub fn new() -> Self {
        let mut clock = Clock::new();
        clock.playout = Playout::Internet;
        clock
            .commit(Actor::System, Change::new(0, Op::Headroom, -6.))
            .unwrap();
        let beat = Beat {
            copied: 0,
            seen: 0,
            empty: u64::MAX / 2,
            local: None,
            hosted_here: false,
            guard: CloseGuard::default(),
        };
        Self(clock, beat)
    }
    pub fn input(&mut self, m: Input) {
        self.0.input(m);
    }
    pub fn depart(&mut self, who: Actor) {
        self.0.depart(who);
    }
    pub fn step(&mut self, now: u64) -> Result<()> {
        self.0.tick(now)?;
        self.0.beat(now, &mut self.1).map(drop)
    }
    pub fn path(&self, who: Actor) -> String {
        let p = &self.0.participants[&who];
        format!(
            "{:.0} kB/s, answers {} ms usually {:?}, {} pages under way, window {}, {} kB arrived",
            p.pace.speed() / 1000.,
            p.person.rtt_ms,
            p.rtt_usual,
            p.receiving.len(),
            p.window(true, self.0.now),
            p.receiving.total.1 / 1000,
        )
    }
    pub fn board(&self) -> &Board {
        &self.0.board
    }
    /// Pages of the track on this deck that this person has.
    pub fn holds(&self, who: Actor, side: usize) -> usize {
        let Some(key) = self.0.tracks[side] else {
            return 0;
        };
        let n = self.0.cache[&key].card.frames.div_ceil(PAGE);
        (0..n).filter(|&j| self.0.cached_by(who, key, j)).count()
    }
}
