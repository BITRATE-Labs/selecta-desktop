//! A receive-only room member for a caller that owns the sockets and the
//! audio callback, such as a web page. It uses the desktop guest's handshake,
//! messages, verified pages, clock and mixer, and never sends a deck action.
use super::*;
use crate::link::Cipher;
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

pub const CONTROL: usize = 0;
pub const AUDIO: usize = 1;
const BLOCK: usize = 96;
const WINDOW: u64 = RATE as u64;
/// Mixing before "now" after a skip, to settle stretchers and filters.
/// Within the page the clock keeps behind each playhead (media::LOOKBACK).
const PREROLL: u64 = PAGE as u64;

enum Lane {
    Challenge,
    Echo(Cipher, [u8; 32], f64),
    Version(Cipher),
    Open(Cipher),
}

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
    pub proofs: Vec<Proof>,
}
impl Witness {
    /// Mixer frames `start..end` rendered into `out`, the first at `at`.
    pub fn note(&mut self, start: u64, end: u64, out: &[Output], at: u64) {
        if end != start + out.len() as u64 {
            self.open = None; // held or recovering: restart at the next window
            return;
        }
        for (i, s) in out.iter().enumerate() {
            let frame = start + i as u64;
            if frame.is_multiple_of(WINDOW) {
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
    pair: u64,
    lanes: [Lane; 2],
    peers: [Option<Build>; 2],
    out: VecDeque<(usize, Vec<u8>)>,
    sent: [f64; 2],
    heard: [f64; 2],
    handshake_ms: u64,
    role: Actor,
    playout: Playout,
    welcomed: bool,
    syncing: bool,
    online: bool,
    reconnects: u32,
    buffer_at: u64,
    last_pulse: f64,
    clips: Clips,
    specs: HashMap<Key, Spec>,
    history: Vec<Move>,
    warm: Option<rejoin::Warm>,
    people: Vec<Person>,
    settings: Settings,
    requests: Vec<Actor>,
    reactions: VecDeque<Reacted>,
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
    // Device output, as the desktop renderer: one conversion phase that
    // follows only the room clock. The mixer keeps exact 48 kHz frames.
    rate: DeviceRate<2>,
    block: [Output; BLOCK],
    at: usize,
    frac: f64,
    base: f64,
    device_frame: u64,
    pub witness: Witness,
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
            pair: u64::from_le_bytes(random()),
            lanes: [Lane::Challenge, Lane::Challenge],
            peers: [None, None],
            out: VecDeque::new(),
            sent: [0.; 2],
            heard: [0.; 2],
            handshake_ms: 0,
            role: Actor::Dj(0),
            playout: Playout::default(),
            welcomed: false,
            syncing: false,
            online: false,
            reconnects: 0,
            buffer_at: 0,
            last_pulse: 0.,
            clips: Clips::new(),
            specs: HashMap::new(),
            history: vec![],
            warm: None,
            people: vec![],
            settings: Settings::default(),
            requests: vec![],
            reactions: VecDeque::new(),
            exact: false,
            decks: Default::default(),
            leader: None,
            received: 0,
            notice: String::new(),
            notices: 0,
            ended: None,
            live,
            rate: DeviceRate::new(RATE, device_rate),
            block: [Output::default(); BLOCK],
            at: BLOCK,
            frac: 1.,
            base: HZ / f64::from(device_rate.max(1)),
            device_frame: 0,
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
        self.pair = u64::from_le_bytes(random());
        self.lanes = [Lane::Challenge, Lane::Challenge];
        self.peers = [None, None];
        self.out.clear();
        self.sent = [now; 2];
        self.heard = [now; 2];
        self.welcomed = false;
        self.syncing = false;
        self.online = false;
        self.history.clear();
        self.warm = None;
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
        self.out.pop_front()
    }

    fn seal(&mut self, lane: usize, plain: &[u8], now: f64) -> Result<()> {
        let (Lane::Echo(c, ..) | Lane::Version(c) | Lane::Open(c)) = &mut self.lanes[lane] else {
            bail!("Lane is not open")
        };
        let data = c.seal(plain)?.into_data().to_vec();
        self.out.push_back((lane, data));
        self.sent[lane] = now;
        Ok(())
    }

    fn send(&mut self, m: &Msg, now: f64) -> Result<()> {
        self.seal(CONTROL, &serde_json::to_vec(m)?, now)
    }

    /// One binary WebSocket message. An error means: close both sockets,
    /// wait, `restart` and dial again, unless `ended` is set.
    pub fn receive(&mut self, lane: usize, packet: &[u8], now: f64) -> Result<()> {
        ensure!(lane < 2, "Unknown lane");
        self.heard[lane] = now;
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
        let message = || tungstenite::Message::Binary(packet.to_vec().into());
        match std::mem::replace(&mut self.lanes[lane], Lane::Challenge) {
            Lane::Challenge => {
                let challenge: [u8; 32] = packet.try_into().context("Invalid challenge")?;
                let mut c = Cipher::guest(self.route.key, challenge);
                let nonce = random::<32>();
                let data = c.seal(&nonce)?.into_data().to_vec();
                self.out.push_back((lane, data));
                self.lanes[lane] = Lane::Echo(c, nonce, now);
            }
            Lane::Echo(mut c, nonce, since) => {
                ensure!(c.open(message())? == nonce, "Host authentication failed");
                self.handshake_ms = (now - since).max(0.) as u64;
                self.lanes[lane] = Lane::Version(c);
                self.seal(lane, &serde_json::to_vec(&Build::default())?, now)?;
            }
            Lane::Version(mut c) => {
                let other: Build =
                    serde_json::from_slice(&c.open(message())?).map_err(|_| Mismatch::Invalid)?;
                Build::default().check(&other, false)?;
                self.lanes[lane] = Lane::Open(c);
                let hello = Hello {
                    profile: None,
                    cookie: self.cookie,
                    admission: self.route.admission,
                    pair: self.pair,
                    bulk: lane == AUDIO,
                    name: self.name.clone(),
                    skip: !self.exact,
                };
                self.seal(lane, &serde_json::to_vec(&hello)?, now)?;
                self.peers[lane] = Some(other);
                if let [Some(a), Some(b)] = &self.peers {
                    ensure!(a == b, "The clock changed while joining. Try again.");
                }
            }
            Lane::Open(mut c) => {
                let bytes = c.open(message())?;
                self.lanes[lane] = Lane::Open(c);
                if bytes.is_empty() {
                    return Ok(());
                }
                if lane == AUDIO {
                    self.page(&bytes, now)?
                } else {
                    match serde_json::from_slice(&bytes) {
                        Ok(msg) => self.message(msg, now)?,
                        // A newer clock of the same protocol version may add
                        // message kinds. A listener can skip what it can't read.
                        Err(e) if e.to_string().starts_with("unknown variant") => {}
                        Err(e) => return Err(e.into()),
                    }
                }
            }
        }
        Ok(())
    }

    fn page(&mut self, b: &[u8], now: f64) -> Result<()> {
        if let Some(copy) = timing::Report::read(b) {
            let minor = self.peers[AUDIO].as_ref().map_or(0, |p| p.network.minor);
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
            Msg::Admission(ticket) => self.route.refresh(ticket),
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
                let mut w = rejoin::Warm::new(history, self.clips.clone(), t);
                // A long set would take seconds to fetch and replay on the
                // audio thread.
                if !self.exact {
                    w.skip(PREROLL)?;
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
            // Deck offers, ballots, pointers and supplier traffic are for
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
        let flight = self.playout.transit(self.handshake_ms);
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
        for lane in [CONTROL, AUDIO] {
            if matches!(self.lanes[lane], Lane::Open(_)) {
                if now - self.sent[lane] >= 450. {
                    self.seal(lane, &[], now)?;
                }
                ensure!(now - self.heard[lane] < 3000., "Room connection lost");
            }
        }
        if let Some(w) = &mut self.warm {
            w.target = w.target.max(self.buffer_at);
            // A quarter second of mixing per audio callback while joining.
            if !w.step(12_000)? || w.target < self.buffer_at {
                return Ok(());
            }
            let w = self.warm.take().unwrap();
            self.start(w, now)?;
        }
        if now - self.last_pulse < 500. {
            self.live.recover_confirmed_chunk();
        }
        let clock = self.live.clock.as_ref().unwrap();
        if clock.running {
            let ahead = clock.through.saturating_sub(self.live.mix.frame);
            let limit = if self.playout == Playout::Internet {
                self.playout.frames() + 4800
            } else {
                4800
            };
            ensure!(ahead < limit, InterruptionKind::OutputBehind);
            ensure!(now - self.last_pulse < 500., InterruptionKind::ClockPaused);
        }
        Ok(())
    }

    /// Interleaved stereo at the device rate, as the desktop renderer does.
    pub fn render(&mut self, out: &mut [f32]) {
        for frame in out.as_chunks_mut::<2>().0 {
            while self.frac >= 1. {
                if self.at == BLOCK {
                    self.next_block();
                }
                let s = self.block[self.at];
                self.rate.push([s.master, s.phones]);
                self.at += 1;
                self.frac -= 1.;
            }
            let [master, _] = self.rate.at(self.frac);
            self.frac += self.base * self.speed();
            *frame = master.map(|x| x.clamp(-1., 1.));
            self.device_frame += 1;
        }
    }

    fn speed(&self) -> f64 {
        self.live.clock.as_ref().map_or(1., RoomClock::ratio)
    }

    fn next_block(&mut self) {
        self.rate.follow(true);
        let start = self.live.mix.frame;
        self.live.render(&mut self.block);
        self.at = 0;
        let end = self.live.mix.frame;
        // The filter delay is constant; the block enters it at this frame.
        let device = self.device_frame;
        self.witness.note(start, end, &self.block, device);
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
                serde_json::json!({
                    "title": card.map(|c| c.title.as_str()),
                    "artist": card.map(|c| c.artist.as_str()),
                    "dj": name(d.owner),
                    "playing": d.ready() && d.sounding(),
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
            "network": self.peers[CONTROL].as_ref().map(|b| b.network.to_string()),
        })
    }
}

fn elapsed(ms: f64) -> Duration {
    Duration::from_micros((ms.max(0.) * 1000.) as u64)
}
