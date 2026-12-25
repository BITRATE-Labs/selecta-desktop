//! A receive-only room member for a caller that owns the sockets and the
//! audio callback, such as a web page. It uses the desktop guest's handshake,
//! messages, verified pages, clock and mixer, and never sends a deck action.
use super::*;
use guest::Guest;
pub use guest::{AUDIO, CONTROL};
use media::{inspect, unpack, valid};
use rejoin::Clips;
use selecta_engine::{
    rate::DeviceRate,
    take::{Live, RoomClock},
};
use sha2::{Digest, Sha256};
use socket::Hello;
#[cfg(not(target_arch = "wasm32"))]
pub mod host;

const BLOCK: usize = 96;
const WINDOW: u64 = RATE as u64;
/// Mixing before "now" after a skip, to settle stretchers and filters.
/// Within the page the clock keeps behind each playhead (media::LOOKBACK).
pub(super) const PREROLL: u64 = PAGE as u64;

/// One digest per second of mixer frames, with the device frame that
/// carried its first sample. Equal digests mean bit-identical mixes. The
/// envelope (mean |L|+|R| per 10 ms) compares mixes from different
/// floating-point libraries; `at` shows when each client played them.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Proof {
    pub window: u64,
    /// Listener: device frame that carried the first sample. Host: wall
    /// microseconds since the epoch when the first sample was rendered.
    pub at: u64,
    pub sha256: String,
    pub envelope: Vec<f32>,
}
const SEGMENT: u64 = WINDOW / 100;
#[derive(Default)]
pub struct Witness {
    open: Option<(u64, u64, Sha256, Vec<f32>)>,
    /// The next frame if the output goes on, and where its fade after the
    /// last stall ends.
    next: u64,
    clean: u64,
    pub proofs: Vec<Proof>,
}
impl Witness {
    /// Mixer frames `start..end` rendered into `out`, the first at `at`.
    pub fn note(&mut self, start: u64, end: u64, out: &[Output], at: u64) {
        let held = end != start + out.len() as u64;
        if held || start != self.next {
            // Held or caught up: restart at the next window.
            self.open = None;
            self.clean = end + RATE as u64 / 100;
        }
        self.next = end;
        if held {
            return;
        }
        for (i, s) in out.iter().enumerate() {
            let frame = start + i as u64;
            if frame.is_multiple_of(WINDOW) && frame >= self.clean {
                self.open = Some((frame / WINDOW, at, Sha256::new(), vec![0.; 100]));
            }
            if let Some((window, at, sha, envelope)) = &mut self.open {
                sha.update(s.master[0].to_le_bytes());
                sha.update(s.master[1].to_le_bytes());
                envelope[((frame % WINDOW) / SEGMENT) as usize] +=
                    (s.master[0].abs() + s.master[1].abs()) / SEGMENT as f32;
                if (frame + 1).is_multiple_of(WINDOW) {
                    self.proofs.push(Proof {
                        window: *window,
                        at: *at,
                        sha256: hex::encode(std::mem::take(sha).finalize()),
                        envelope: std::mem::take(envelope),
                    });
                    self.open = None;
                }
            }
        }
    }
}

pub struct Listener {
    route: Route,
    name: String,
    cookie: Cookie,
    /// Joined with the room code (not from the public list).
    coded: bool,
    guest: Guest,
    role: Actor,
    playout: Playout,
    welcomed: bool,
    syncing: bool,
    online: bool,
    reconnects: u32,
    buffer_at: u64,
    last_pulse: f64,
    /// Since when it catches up after a stall.
    behind: Option<f64>,
    clips: Clips,
    specs: HashMap<Key, Spec>,
    history: Vec<Move>,
    warm: Option<rejoin::Warm>,
    people: Vec<Person>,
    settings: Settings,
    requests: Vec<Actor>,
    reactions: VecDeque<Reacted>,
    pointers: HashMap<Actor, (Pointer, f64)>,
    /// Replay the room's whole history on join, as the desktop does, for a
    /// bit-identical mix. Off, the listener joins at "now" (`Warm::skip`)
    /// and the clock admits it with only the audio around each playhead.
    pub exact: bool,
    decks: [Option<Loading>; DECKS],
    leader: Option<Actor>,
    received: u64,
    /// The clock's latest answer to something this listener sent.
    notice: String,
    notices: u64,
    ended: Option<Exit>,
    pub live: Live,
    device: Device,
    pub witness: Witness,
}

/// Device output, as the desktop renderer: one conversion phase that
/// follows only the room clock. The mixer keeps exact 48 kHz frames.
pub struct Device {
    rate: DeviceRate<2>,
    block: [Output; BLOCK],
    at: usize,
    frac: f64,
    base: f64,
    /// Device frames rendered so far.
    pub frame: u64,
}
impl Device {
    pub fn new(device_rate: u32) -> Self {
        Self {
            rate: DeviceRate::new(RATE, device_rate),
            block: [Output::default(); BLOCK],
            at: BLOCK,
            frac: 1.,
            base: HZ / f64::from(device_rate.max(1)),
            frame: 0,
        }
    }
    /// Interleaved stereo master at the device rate, as the desktop renderer
    /// does; `witness` notes each second of mixer frames.
    pub fn render(&mut self, live: &mut Live, out: &mut [f32], witness: &mut Witness) {
        for frame in out.as_chunks_mut::<2>().0 {
            *frame = self.next_pair(live, witness)[0];
        }
    }

    /// Keep both local buses on the same room clock. Listener clients still
    /// receive only the master through render().
    pub fn render_dj(&mut self, live: &mut Live, out: &mut [Output], witness: &mut Witness) {
        for frame in out {
            [frame.master, frame.phones] = self.next_pair(live, witness);
        }
    }

    fn next_pair(&mut self, live: &mut Live, witness: &mut Witness) -> [[f32; 2]; 2] {
        while self.frac >= 1. {
            if self.at == BLOCK {
                self.rate.follow(live.clock.is_some());
                let start = live.mix.frame;
                live.render(&mut self.block);
                self.at = 0;
                // The filter delay is constant; the block enters it here.
                witness.note(start, live.mix.frame, &self.block, self.frame);
            }
            let s = self.block[self.at];
            self.rate.push([s.master, s.phones]);
            self.at += 1;
            self.frac -= 1.;
        }
        let [master, phones] = self.rate.at(self.frac);
        self.frac += self.base * live.clock.as_ref().map_or(1., RoomClock::ratio);
        self.frame += 1;
        [master, phones].map(|pair| pair.map(|x| x.clamp(-1., 1.)))
    }
}

impl Listener {
    /// `code` is a room code, a public listing's `listen/<room>/<key>`, or a
    /// direct loopback invite for local tests. Every way in proves the
    /// listener key, so the clock admits an `Access::Listener`: never a DJ,
    /// never counted in votes, never the next owner.
    pub fn new(code: &str, name: &str, device_rate: u32) -> Result<Self> {
        let mut live = Live::default();
        live.clock = Some(RoomClock::waiting());
        let mut route = Route::parse(code)?;
        let coded = route.room.is_none() && route.remote();
        if route.room.is_none() {
            if route.remote() {
                let mut id = [0; 32];
                hex::decode_to_slice(edge::lookup(route.admission), &mut id)?;
                route.room = Some(id);
            }
            route.key = edge::listen_key(route.admission);
        }
        Ok(Self {
            route,
            name: label(name, 28),
            cookie: random(),
            coded,
            guest: Guest::new(0.),
            role: Actor::Dj(0),
            playout: Playout::default(),
            welcomed: false,
            syncing: false,
            online: false,
            reconnects: 0,
            buffer_at: 0,
            last_pulse: 0.,
            behind: None,
            clips: Clips::new(),
            specs: HashMap::new(),
            history: vec![],
            warm: None,
            people: vec![],
            settings: Settings::default(),
            requests: vec![],
            reactions: VecDeque::new(),
            pointers: HashMap::new(),
            exact: false,
            decks: Default::default(),
            leader: None,
            received: 0,
            notice: String::new(),
            notices: 0,
            ended: None,
            live,
            device: Device::new(device_rate),
            witness: Witness::default(),
        })
    }

    /// Where the page should open both sockets: `relay:<room id>` for a
    /// code, or a loopback WebSocket address for a direct local invite.
    pub fn endpoint(&self) -> String {
        if self.route.remote() {
            format!("relay:{}", self.route.relay_room())
        } else {
            format!("ws://{}/selecta", self.route.addr)
        }
    }

    /// Start a new pair of sockets with the same identity and pages.
    pub fn restart(&mut self, now: f64) {
        if self.online {
            self.reconnects += 1;
        }
        self.pointers.clear();
        self.guest = Guest::new(now);
        self.welcomed = false;
        self.syncing = false;
        self.online = false;
        self.history.clear();
        self.warm = None;
        self.behind = None;
        self.buffer_at = 0;
        if let Some(clock) = &mut self.live.clock {
            clock.running = false;
        }
    }

    pub fn ended(&self) -> Option<Exit> {
        self.ended
    }

    /// In sync with the room and playing its mix: the page's "Live".
    pub fn live(&self) -> bool {
        self.online
    }

    /// The room fixes a name at join. Call `restart` after this to rejoin
    /// as the same person with the new name.
    pub fn rename(&mut self, name: &str) {
        self.name = label(name, 28);
    }

    /// The ticket that takes this person into the room as a DJ once the
    /// host accepts them (`Session::polled_room`): the same route and
    /// identity, so the clock keeps their place and their new access.
    pub fn promotion(&self) -> String {
        let r = &self.route;
        format!(
            "promoted/{}/{}/{}/{}/{}",
            r.room.map(hex::encode).unwrap_or_default(),
            hex::encode(r.key),
            hex::encode(r.admission),
            hex::encode(self.cookie),
            if r.remote() {
                String::new()
            } else {
                r.addr.to_string()
            }
        )
    }

    /// One of the room's fixed reactions, by its wire name ("fire", ...).
    /// The clock drops it if reactions are off or it comes too fast.
    pub fn react(&mut self, kind: &str, now: f64) -> Result<()> {
        let kind: Reaction = serde_json::from_value(kind.into()).context("Unknown reaction")?;
        ensure!(self.online, "Room is catching up");
        self.send(&Msg::React(kind), now)
    }

    /// Ask the host to play. The answer arrives in the roster.
    pub fn request(&mut self, now: f64) -> Result<()> {
        ensure!(self.online, "Room is catching up");
        self.send(&Msg::Manage(Manage::Request), now)
    }

    /// Sealed frames to send, tagged with their lane.
    pub fn outgoing(&mut self) -> Option<(usize, Vec<u8>)> {
        self.guest.out.pop_front()
    }

    fn seal(&mut self, lane: usize, plain: &[u8], now: f64) -> Result<()> {
        self.guest.seal(lane, plain, now)
    }

    fn send(&mut self, m: &Msg, now: f64) -> Result<()> {
        self.seal(CONTROL, &serde_json::to_vec(m)?, now)
    }

    /// One binary WebSocket message. An error means: close both sockets,
    /// wait, `restart` and dial again, unless `ended` is set.
    pub fn receive(&mut self, lane: usize, packet: &[u8], now: f64) -> Result<()> {
        let result = self.lane(lane, packet, now);
        if let Err(e) = &result
            && let Some(m) = e.downcast_ref::<Mismatch>()
        {
            self.ended = Some(match m {
                Mismatch::GuestTooOld => Exit::UpdateApp,
                Mismatch::RoomTooOld => Exit::UpdateRoom,
                _ => Exit::Incompatible,
            });
        }
        result
    }

    fn lane(&mut self, lane: usize, packet: &[u8], now: f64) -> Result<()> {
        let hello = Hello {
            profile: None,
            cookie: self.cookie,
            admission: self.route.admission,
            pair: 0,
            bulk: false,
            name: self.name.clone(),
            skip: !self.exact,
        };
        let Some(bytes) = self
            .guest
            .receive(lane, packet, now, self.route.key, &hello)?
        else {
            return Ok(());
        };
        if lane == AUDIO {
            self.page(&bytes, now)
        } else {
            match serde_json::from_slice(&bytes) {
                Ok(msg) => self.message(msg, now),
                // A newer clock of the same protocol version may add
                // message kinds. A listener can skip what it can't read.
                Err(e) if e.to_string().starts_with("unknown variant") => Ok(()),
                Err(e) => Err(e.into()),
            }
        }
    }

    fn page(&mut self, b: &[u8], now: f64) -> Result<()> {
        if let Some(copy) = timing::Report::read(b) {
            let minor = self.guest.peers[AUDIO]
                .as_ref()
                .map_or(0, |p| p.network.minor);
            if self.playout == Playout::Internet
                && minor >= timing::MINOR
                && self.welcomed
                && !self.syncing
                && copy.through > self.buffer_at
            {
                let seq = self.live.mix.accepted_sequence();
                let clock = self.live.clock.as_mut().unwrap();
                if clock.running && copy.usable(self.buffer_at, clock.through, seq) {
                    clock.confirm(copy.through, elapsed(now - self.last_pulse));
                    self.last_pulse = now;
                }
            }
            return Ok(());
        }
        let (key, page) = inspect(b)?;
        let Some(spec) = self.specs.get(&key) else {
            return Ok(());
        };
        valid(b, spec)?;
        let digest = media::digest(b);
        let clip = &self.clips[&key];
        if clip.page(page).is_none() {
            clip.publish(page, unpack(b)?)?
        } else {
            ensure!(
                media::digest(&media::pack(key, page, clip.page(page).unwrap())) == digest,
                "Changed page"
            )
        }
        self.received += b.len() as u64;
        self.send(&Msg::Have(key, page, digest), now)
    }

    fn message(&mut self, msg: Msg, now: f64) -> Result<()> {
        match msg {
            Msg::Welcome(who, keys, playout) => {
                self.playout = playout;
                if who != self.role {
                    self.clips.clear();
                    self.specs.clear();
                }
                self.clips.retain(|k, _| keys.contains(k));
                self.specs.retain(|k, _| keys.contains(k));
                self.role = who;
                self.welcomed = true;
            }
            Msg::Live(_) if self.welcomed && !self.syncing => self.online = true,
            Msg::Roster {
                people,
                timing,
                settings,
                requests,
                ..
            } => {
                let rtt = people
                    .iter()
                    .find(|p| p.role == self.role)
                    .map(|p| p.rtt_ms);
                self.people = people;
                self.settings = settings;
                self.requests = requests;
                self.leader = timing.leader;
                if self.playout == Playout::Internet
                    && let Some(ms) = rtt.filter(|ms| *ms > 0 || !self.route.remote())
                {
                    let clock = self.live.clock.as_mut().unwrap();
                    let target = self.playout.frames() - self.playout.transit(ms.into());
                    clock.target = (3 * clock.target + target) / 4;
                }
            }
            Msg::Progress { decks, .. } => self.decks = *decks,
            Msg::Ping(t) => self.send(&Msg::Pong(t), now)?,
            Msg::Pulse(t) => {
                ensure!(t >= self.buffer_at, "Clock moved backwards");
                self.buffer_at = t;
                if !self.syncing {
                    let clock = self.live.clock.as_mut().unwrap();
                    if t > clock.through {
                        clock.confirm(t, elapsed(now - self.last_pulse));
                    }
                }
                self.last_pulse = now;
            }
            Msg::Notice(text) => {
                self.notice = text;
                self.notices += 1;
            }
            Msg::Update(_) => {}
            // The code changed (a DJ was removed). A listener who joined
            // with the code follows the room to the new one.
            Msg::Admission(ticket) if self.coded => {
                let mut id = [0; 32];
                hex::decode_to_slice(edge::lookup(ticket), &mut id)?;
                self.route.room = Some(id);
                self.route.admission = ticket;
                self.route.key = edge::listen_key(ticket);
            }
            Msg::Ended(reason) => {
                self.ended = Some(reason);
                bail!("{}", reason.text());
            }
            Msg::Prepare(spec) => {
                ensure!(
                    (1..=MAX_FRAMES).contains(&spec.frames) && spec.peaks.len() <= 8192,
                    "Invalid track overview"
                );
                let (key, id, frames) = (spec.key, spec.id, spec.frames);
                if self
                    .clips
                    .get(&key)
                    .is_none_or(|c| c.id != id || c.frames() != frames)
                {
                    let clip = Clip::paged(id, frames, spec.peaks.clone())?;
                    self.clips.insert(key, Arc::new(clip));
                }
                self.specs.insert(key, spec);
                // "Send me this track" is the 64-bit desktop's usize::MAX - 1.
                // A wasm32 usize cannot hold it, so write that number directly.
                let mut want = serde_json::to_value(Msg::Have(key, 0, id))?;
                want["Have"][1] = (u64::MAX - 1).into();
                self.seal(CONTROL, &serde_json::to_vec(&want)?, now)?
            }
            Msg::Forget(key) => {
                self.clips.remove(&key);
                self.live.mix.keep_samples(&[]);
                self.specs.remove(&key);
            }
            Msg::First(t) => {
                self.syncing = true;
                self.buffer_at = t;
                self.history.clear();
                self.warm = None;
            }
            Msg::History(mut part) if self.syncing => self.history.append(&mut part),
            Msg::CatchUp(t) if self.syncing => {
                let history = std::mem::take(&mut self.history);
                let mut w = rejoin::Warm::new(history, t);
                // A long set would take seconds to fetch and replay on the
                // audio thread.
                if !self.exact {
                    w.skip(PREROLL, &self.clips)?;
                }
                self.warm = Some(w);
            }
            Msg::Commit(m) => {
                let p = rejoin::prepare(&m, &self.clips);
                if self.syncing {
                    p.validate()?;
                    match &mut self.warm {
                        Some(w) => w.history.push_back(*m),
                        None => self.history.push(*m),
                    }
                } else {
                    let mix = &mut self.live.mix;
                    ensure!(
                        mix.accepted_sequence() + 1 == p.event.seq && p.event.at >= mix.frame,
                        InterruptionKind::ControlOrder
                    );
                    rejoin::bind(mix, &p.event.board.sampler, &self.clips)?;
                    mix.queue(p)?;
                }
            }
            // As the desktop: ids count reactions seen on this computer.
            Msg::Reacted(role, kind) => {
                let id = self.reactions.back().map_or(1, |r| r.id + 1);
                self.reactions.push_back(Reacted { id, role, kind });
                if self.reactions.len() > 32 {
                    self.reactions.pop_front();
                }
            }
            // The clock sends listeners away before it moves. A DJ accepted
            // from the browser still holds no clock, so it rejoins.
            Msg::Bridge(_) => bail!("The room clock is moving. Reconnecting"),
            Msg::Pointers(points) => {
                for (role, point) in points {
                    if !point.valid()
                        || !self.people.iter().any(|p| {
                            p.role == role && p.connected && p.live && p.access != Access::Listener
                        })
                    {
                        continue;
                    }
                    if point.target == 0 {
                        self.pointers.remove(&role);
                    } else {
                        self.pointers.insert(role, (point, now));
                    }
                }
            }
            // Deck offers, ballots and supplier traffic are for
            // DJs with a desk. A listener has nothing to do with them.
            _ => {}
        }
        Ok(())
    }

    // The desktop guest warms on a worker thread while later controls and
    // timing reports queue. Here each tick warms a bounded step and chases
    // the latest report; the page reads its sockets between steps.
    fn start(&mut self, w: rejoin::Warm, now: f64) -> Result<()> {
        let mut mix = w.mix;
        for m in w.history {
            let p = rejoin::prepare(&m, &self.clips);
            ensure!(
                p.event.at >= mix.frame && p.event.seq == mix.seq + 1,
                "Room changed during join"
            );
            rejoin::forward(&mut mix, p.event.at);
            rejoin::bind(&mut mix, &p.event.board.sampler, &self.clips)?;
            mix.install(p)
        }
        rejoin::forward(&mut mix, self.buffer_at);
        mix.levels = Levels::default();
        let at = mix.frame;
        self.live.mix = mix;
        let flight = self.playout.transit(self.guest.handshake_ms);
        self.live
            .clock
            .as_mut()
            .unwrap()
            .start(at, self.playout.frames() - flight);
        self.syncing = false;
        self.last_pulse = now;
        self.witness.open = None;
        self.send(&Msg::Live(at), now)
    }

    /// Keepalives, timeouts and the desktop guest's clock checks. Call often.
    pub fn tick(&mut self, now: f64) -> Result<()> {
        self.pointers.retain(|_, (_, seen)| now - *seen < 1800.);
        self.guest.keepalive(now)?;
        if let Some(w) = &mut self.warm {
            w.target = w.target.max(self.buffer_at);
            // A quarter second of mixing per audio callback while joining.
            if !w.step(12_000, &self.clips)? || w.target < self.buffer_at {
                return Ok(());
            }
            let w = self.warm.take().unwrap();
            self.start(w, now)?;
        }
        // After a stall: a tenth of a second of mixing per audio callback.
        for _ in 0..20 {
            if self.live.recover_confirmed_chunk() == 0 {
                self.behind = None;
                break;
            }
            ensure!(
                now - *self.behind.get_or_insert(now) < client::CATCH_UP_MS,
                InterruptionKind::OutputBehind
            );
        }
        ensure!(
            !self.live.clock.as_ref().unwrap().running || now - self.last_pulse < client::PAUSED_MS,
            InterruptionKind::ClockPaused
        );
        Ok(())
    }

    /// Interleaved stereo at the device rate, as the desktop renderer does.
    pub fn render(&mut self, out: &mut [f32]) {
        self.device.render(&mut self.live, out, &mut self.witness)
    }

    /// A track's overview for the page to draw, four bytes a bin as the
    /// desktop's `waveform` gives it. The room sent it with `Prepare`.
    pub fn picture(&self, id: &str) -> Option<Vec<u8>> {
        let id = Id::try_from(id.to_owned()).ok()?;
        let clip = self.clips.values().find(|c| c.id == id)?;
        Some(clip.peaks.as_flattened().to_vec())
    }

    /// The page's view: names, decks and what is reaching the master.
    pub fn view(&mut self) -> serde_json::Value {
        let levels = std::mem::take(&mut self.live.monitor_levels);
        let name = |who: Option<Actor>| {
            who.and_then(|r| self.people.iter().find(|p| p.role == r))
                .map(|p| p.name.clone())
        };
        let board = &self.live.mix.board;
        let channels = levels.channels();
        let decks: Vec<_> = (0..DECKS)
            .map(|i| {
                let d = &board.decks[i];
                let card = self.decks[i].as_ref().map(|l| &l.card);
                let playing = d.ready() && d.sounding();
                let regular = !d.jog.touch && !d.jog.scratch && !d.jog.reverse;
                serde_json::json!({
                    // The desktop's `transport_view` head, at `frame`.
                    "id": d.id,
                    "rev": d.rev,
                    "pos": d.pos,
                    "speed": if playing { board.speed(i) } else { 0. },
                    "remaining": d.jog.frames,
                    "loop_in": if regular { d.loop_in } else { 0. },
                    "loop_out": if regular { d.loop_out } else { 0. },
                    "starts": d.starts,
                    "length": d.length,
                    // Whose title this is: the card can run ahead of the deck.
                    "card": card.map(|c| c.id),
                    "title": card.map(|c| c.title.as_str()),
                    "artist": card.map(|c| c.artist.as_str()),
                    "dj": name(d.owner),
                    "playing": playing,
                    "level": channels[i],
                })
            })
            .collect();
        let clock = self.live.clock.as_ref().unwrap();
        let people: Vec<_> = self
            .people
            .iter()
            .filter(|p| p.role != self.role && p.connected && p.access != Access::Listener)
            .map(|p| serde_json::json!({"name": p.name, "role": p.role, "leader": Some(p.role) == self.leader}))
            .collect();
        // The desktop's room group shape, so the page reuses its rules
        // (src/shell-rules.ts readRoom) for the audience, requests and
        // reactions.
        let group = serde_json::json!({
            "ended": self.ended,
            "people": self.people.iter().map(|p| serde_json::json!({
                "role": p.role, "name": p.name, "access": p.access,
                "live": p.live, "connected": p.connected,
            })).collect::<Vec<_>>(),
            "settings": self.settings,
            "requests": self.requests,
            "reactions": self.reactions,
        });
        serde_json::json!({
            "phase": if self.ended.is_some() { "ended" }
                else if self.online { "live" }
                else if self.syncing { "catching_up" }
                else if self.welcomed { "joining" }
                else { "connecting" },
            "ended": self.ended,
            "notice": self.notice,
            "notices": self.notices,
            "people": people,
            "pointers": self.pointers.iter().filter_map(|(&role,(p,_))| {
                let dj = self.people.iter().find(|dj| dj.role==role && dj.connected && dj.live && dj.access!=Access::Listener)?;
                Some(serde_json::json!({"role":role,"name":dj.name,"target":p.target,"x":p.x,"y":p.y,"click":p.click}))
            }).collect::<Vec<_>>(),
            "role": self.role,
            "group": group,
            "decks": decks,
            "master": levels.master,
            "buffer_ms": clock.through.saturating_sub(self.live.mix.frame) as f64 / 48.,
            "gaps": clock.gaps,
            "held": clock.held,
            "frame": self.live.mix.frame,
            "received": self.received,
            "reconnects": self.reconnects,
            "network": self.guest.peers[CONTROL].as_ref().map(|b| b.network.to_string()),
        })
    }
}

fn elapsed(ms: f64) -> Duration {
    Duration::from_micros((ms.max(0.) * 1000.) as u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    // A listener accepted as a DJ comes back as the same person on the same
    // route, by code or from the public list.
    #[test]
    fn spectator_link_uses_only_directory_id_and_cursors_expire() {
        let ticket = edge::ticket();
        let id = public_id(&edge::code(ticket)).unwrap();
        assert_eq!(id, edge::lookup(ticket));
        assert!(public_id("some invalid code").is_none());
        let mut ear =
            Listener::new(&format!("listen/{id}/{}", "cd".repeat(32)), "", 48000).unwrap();
        let who = Actor::Dj(1);
        ear.people.push(Person {
            role: who,
            live: true,
            connected: true,
            ..Default::default()
        });
        let point = Pointer {
            target: 123,
            x: 501,
            y: 99,
            click: true,
        };
        ear.message(Msg::Pointers(vec![(who, point)]), 5.).unwrap();
        assert_eq!(ear.view()["pointers"][0]["target"], 123);
        ear.tick(1900.).unwrap();
        assert_eq!(ear.view()["pointers"], serde_json::json!([]));
        ear.message(Msg::Pointers(vec![(who, point)]), 2000.)
            .unwrap();
        ear.restart(2010.);
        assert_eq!(ear.view()["pointers"], serde_json::json!([]));
    }
    // The page draws a track from its id, its place in the song and the
    // picture the room already sent.
    #[test]
    fn the_page_gets_each_track_its_place_and_its_picture() {
        let link = format!("listen/{}/{}", "ab".repeat(32), "cd".repeat(32));
        let mut ear = Listener::new(&link, "", 48000).unwrap();
        let hex = "07".repeat(32);
        let id = Id::try_from(hex.clone()).unwrap();
        ear.message(
            Msg::Prepare(Spec {
                key: Default::default(),
                id,
                frames: 96_000,
                peaks: vec![[1, 2, 3, 4], [5, 6, 7, 8]],
                audio: None,
            }),
            0.,
        )
        .unwrap_or_default(); // no socket to answer on
        assert_eq!(ear.picture(&hex), Some(vec![1, 2, 3, 4, 5, 6, 7, 8]));
        assert_eq!(ear.picture(&"08".repeat(32)), None);
        assert_eq!(ear.picture("not an id"), None);
        let deck = &mut ear.live.mix.board.decks[1];
        (deck.id, deck.rev, deck.pos, deck.length) = (id, 3, 4800., 96_000);
        let view = ear.view();
        let shown = &view["decks"][1];
        assert_eq!(shown["id"], hex);
        assert_eq!(shown["rev"], 3);
        assert_eq!(shown["pos"], 4800.);
        assert_eq!(shown["length"], 96_000);
        assert_eq!(shown["speed"], 0.);
        // The card can already name the next track while this one plays.
        assert!(shown["card"].is_null());
    }
    #[test]
    fn a_promotion_keeps_the_route_and_the_person() {
        for code in [
            edge::code(edge::ticket()),
            format!("listen/{}/{}", "ab".repeat(32), "cd".repeat(32)),
        ] {
            let ear = Listener::new(&code, "Ana", 48_000).unwrap();
            let ticket = ear.promotion();
            let (route, cookie) = promoted(ticket.strip_prefix("promoted/").unwrap()).unwrap();
            assert_eq!(cookie, Some(ear.cookie));
            assert!(route.remote());
            if ear.coded {
                // By code: back as a DJ with the code, to follow it.
                assert_eq!(route.invite(), code);
            } else {
                assert_eq!((route.key, route.room), (ear.route.key, ear.route.room));
                assert!(route.invite().is_empty());
                // Once a DJ, the room's code is the way back.
                let mut next = route;
                let ticket = edge::ticket();
                next.refresh(ticket);
                assert_eq!(next.invite(), edge::code(ticket));
            }
        }
    }
}
