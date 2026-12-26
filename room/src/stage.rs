//! Private rooms. Controls and clock fences share a reliable ordered lane.
//! Seekable, verified audio pages travel on a different socket with credits.
mod bridge;
use bridge::{Bridge, Epoch};
pub use bridge::{Lead, Leadership, Proposal, Step};
mod client;
mod clock;
#[cfg(not(target_arch = "wasm32"))]
pub mod computers;
mod edge;
mod guest;
pub mod listen;
mod media;
mod pointers;
mod sharing;
pub(super) use sharing::LibraryMail;
mod rejoin;
pub use pointers::{Pointer, Visible};
mod roles;
pub use edge::{HOST, PublicRoom, lookup_listener, public_rooms};
pub use roles::{Access, Ballot, Exit, Manage, Reacted, Reaction, Settings};
mod socket;
mod studio;
mod timing;
use super::*;
use crate::link::{private, random};
use crate::version::{Build, Mismatch, Network, ROOM};
pub use client::{Action, PolledRoom};
pub use clock::{Relay, keeping_time_for_others};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    net::SocketAddrV4,
};
pub use studio::StudioReport;

type Key = u64;
type Cookie = [u8; 16];
pub use selecta_engine::take::Playout;
pub const BUFFER: u64 = Playout::Standard.frames();
const MAX_LABEL: usize = 120;
fn label(s: &str, n: usize) -> String {
    s.trim()
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\'))
        .take(n)
        .collect()
}
// A public link chosen by a DJ conveys no privileges or proof of identity.
// Send a small reference only, never avatar bytes or an arbitrary URL.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    pub slug: String,
    pub id: String,
}
impl Profile {
    pub fn valid(&self) -> bool {
        (3..=64).contains(&self.slug.len())
            && self.slug.split('-').all(|s| {
                !s.is_empty()
                    && s.bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            })
            && (1..=128).contains(&self.id.len())
            && self
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    }
}
#[derive(Default, Clone, Debug, Serialize, Deserialize)]
pub struct Person {
    pub build: Build,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<Profile>,
    pub role: Actor,
    pub access: Access,
    pub name: String,
    pub live: bool,
    pub connected: bool,
    pub rtt_ms: u32,
}
#[derive(Default, Clone, Debug, Serialize, Deserialize)]
pub struct Card {
    pub id: Id,
    pub title: String,
    pub artist: String,
    pub key: String,
    pub frames: usize,
    pub cue: usize,
    pub drop: usize,
}
impl Card {
    fn from_entry(e: Entry) -> Self {
        Self {
            id: e.id,
            title: label(&e.title, MAX_LABEL),
            artist: label(&e.artist, MAX_LABEL),
            key: label(&e.key, 12),
            frames: e
                .meta
                .get("TotalTime")
                .and_then(|v| v.parse::<f64>().ok())
                .map_or(0, |v| (v * HZ).round() as usize)
                .min(MAX_FRAMES),
            cue: e.marks.cue as usize,
            drop: e.marks.drop as usize,
        }
    }
    fn clean(&mut self) {
        self.title = label(&self.title, MAX_LABEL);
        self.artist = label(&self.artist, MAX_LABEL);
        self.key = label(&self.key, 12);
        self.frames = self.frames.min(MAX_FRAMES);
        self.cue = self.cue.min(MAX_FRAMES);
        self.drop = self.drop.min(MAX_FRAMES);
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct PendingPosition {
    pub who: Actor,
    pub at: f64,
    pub automatic: bool,
    pub ready: bool,
}
// Only performance positions cross the wire. Library notes, IDs and paths stay local.
use selecta_engine::phrases::{Kind as PhraseKind, Origin, PhraseMarker};
use selecta_engine::rhythm::Kind as CueKind;
const PHRASE_MINOR: u16 = 14;
const FOUR_PART_MINOR: u16 = 15;
const OWN_COPY_MINOR: u16 = 16;
fn has_split_bass(board: &Board) -> bool {
    board.beat_fx.parts > 7 || board.decks.iter().any(|d| d.parts > 7)
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GridOrigin {
    Rekordbox,
    Provider,
    Rebased,
    Selecta,
    Manual,
    Linked,
}
#[derive(Default, Clone, Debug, Serialize, Deserialize)]
pub struct DeckCues {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid_origin: Option<GridOrigin>,
    pub saved: Vec<(usize, Option<u8>, Option<usize>)>,
    pub auto: Vec<(usize, CueKind, Option<usize>)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phrases: Option<Vec<PhraseMarker>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_drop: Option<u64>,
}
impl DeckCues {
    // Only call on the outgoing copy for an older peer or incoming leader.
    fn downgrade(&mut self) {
        let Some(mut rows) = self.phrases.take() else {
            return;
        };
        self.primary_drop = None;
        if rows.len() > 128 {
            rows.sort_by_key(|p| match (p.origin, p.kind) {
                (Origin::Manual, _) => 0,
                (_, PhraseKind::Drop) => 1,
                (Origin::Estimated, _) => 3,
                _ => 2,
            });
            rows.truncate(128);
            rows.sort_by_key(|p| p.at);
        }
        self.auto = rows
            .into_iter()
            .map(|p| {
                let kind = match p.kind {
                    PhraseKind::Intro => CueKind::Intro,
                    PhraseKind::Drop => CueKind::Drop,
                    PhraseKind::Break => CueKind::Break,
                    _ => CueKind::Change,
                };
                (p.at as usize, kind, p.bass_at.map(|at| at as usize))
            })
            .collect();
    }
}
#[derive(Default, Clone, Debug, Serialize, Deserialize)]
pub struct Loading {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cue_rev: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cue_source: Option<Actor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deck_cues: Option<DeckCues>,
    #[serde(flatten)]
    pub card: Card,
    /// Display name at selection time. Older clocks leave it unknown.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub loaded_by: String,
    pub focus: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_seek: Option<PendingPosition>,
    pub waiting: bool,
    pub incomplete: bool,
    pub failed: bool,
    pub waiting_on: Vec<Actor>,
    pub prepared: usize,
    pub pages: usize,
    pub source: Actor,
    pub available: [usize; 2],
    /// Half-open source frame ranges held by the clock and all active DJs.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available_ranges: Vec<[usize; 2]>,
}
#[derive(Default, Clone, Debug, Serialize, Deserialize)]
pub struct Transfer {
    pub title: String,
    pub source: Actor,
    pub to: Actor,
    pub from_frame: usize,
    pub speculative: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RoomPad {
    pub index: usize,
    pub key: Key,
    pub cut: SampleCut,
    pub name: String,
    pub ready: bool,
    pub failed: bool,
}

/// The local reason a running clock stopped. Keep the last incident through
/// rejoin even after the reconnect banner has been replaced. Never include a
/// network address, invite, track, person, or text from the remote computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InterruptionKind {
    Link,
    ClockPaused,
    OutputBehind,
    ControlOrder,
}
impl std::fmt::Display for InterruptionKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Link => "Connection lost",
            Self::ClockPaused => "Room clock paused",
            Self::OutputBehind => "Output clock fell behind",
            Self::ControlOrder => "Room control arrived outside the clock window",
        })
    }
}
impl std::error::Error for InterruptionKind {}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Interruption {
    pub kind: InterruptionKind,
    pub frame: u64,
    pub recorded_frames: Option<u64>,
    pub confirmed_through: u64,
    pub since_pulse_ms: u64,
    pub held_frames: u64,
    pub writer_failed: bool,
}

#[derive(Default, Clone, Debug, Serialize, Deserialize)]
pub struct View {
    pub network: Network,
    pub samples: Vec<RoomPad>,
    pub people: Vec<Person>,
    #[serde(default, skip_deserializing, skip_serializing_if = "Vec::is_empty")]
    pub pointers: Vec<Visible>,
    pub ballot: Option<Ballot>,
    #[serde(default)]
    pub settings: Settings,
    /// Named listeners waiting for an answer to a request to play.
    #[serde(default)]
    pub requests: Vec<Actor>,
    /// The most recent reactions, oldest first.
    #[serde(default)]
    pub reactions: VecDeque<Reacted>,
    pub ended: Option<Exit>,
    pub timing: Leadership,
    pub decks: [Option<Loading>; DECKS],
    pub transfers: Vec<Transfer>,
    pub clock: String,
    pub phase: String,
    pub received: u64,
    pub sent: u64,
    pub gaps: u64,
    pub during_play: u64,
    /// Largest interval a redundant report confirmed beyond the last primary one.
    #[serde(default)]
    pub timing_bridge_frames: u64,
    pub waits: Vec<selecta_engine::take::ClockWait>,
    pub held: u64,
    #[serde(default)]
    pub recovered: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interruption: Option<Interruption>,
    pub misses: u64,
    /// Time the room's clock has been out of reach, in all. No move of this
    /// desk could show on the board meanwhile, so a controller's own wait for
    /// the board does not count it.
    #[serde(default, skip_deserializing)]
    pub stalled_ms: u64,
    /// How far this computer's mix was behind the room at worst in the last
    /// second or so. Above a moment, it mixes slower than the room plays.
    #[serde(default, skip_deserializing)]
    pub behind_ms: u64,
    pub buffer_ms: f64,
    pub correction: f64,
    pub prefetch: bool,
    #[serde(skip)]
    pub previews: HashMap<Id, Arc<Vec<[u8; 4]>>>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    #[default]
    Load,
    Next,
    Hover,
}
pub(super) enum Local {
    Library(Actor, String),
    LibraryRequest(Actor, usize, Id, u64),
    LibraryApproval(Actor, usize, Id),
    Pointer(Pointer),
    React(Reaction),
    // Local rehearsal only. Never serialized onto either socket.
    DelayReceiver(std::time::Duration),
    Change(Box<Change>, bool),
    BufferHints(usize, Id, u64, [Option<usize>; 8]),
    Prime(Option<Id>, Reason),
    Assign(usize, Option<Key>, Option<(SampleCut, Arc<Clip>, String)>),
    Manage(Manage),
    Lead(Lead),
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Spec {
    key: Key,
    id: Id,
    frames: usize,
    peaks: Vec<[u8; 4]>,
    /// `Clip::fingerprint` of the supplier's decode, once it is known. Older
    /// peers ignore it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    audio: Option<Id>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Move {
    event: Event,
    slots: [Option<Key>; DECKS],
}
#[derive(Debug, Serialize, Deserialize)]
enum Msg {
    // The first actor is the destination upstream and the authenticated sender downstream.
    Library(Actor, String),
    LibraryRequest(Actor, usize, Id, u64),
    LibraryApproval {
        ticket: u64,
        requester: Actor,
        side: usize,
        card: Box<Card>,
        marks: Box<Marks>,
        has_grid: bool,
    },
    Studio(StudioReport),
    BufferHints {
        side: usize,
        id: Id,
        rev: u64,
        positions: [Option<usize>; 8],
    },
    Pointer(Pointer),
    Pointers(Vec<(Actor, Pointer)>),
    Welcome(Actor, Vec<Key>, Playout),
    Roster {
        people: Vec<Person>,
        voting: bool,
        timing: Leadership,
        first_seq: u64,
        settings: Settings,
        requests: Vec<Actor>,
    },
    React(Reaction),
    Reacted(Actor, Reaction),
    Manage(Manage),
    Lead(Lead),
    Bridge(Box<Bridge>),
    Ballot(Ballot),
    Admission(Cookie),
    Ended(Exit),
    Update(String),
    Progress {
        decks: Box<[Option<Loading>; DECKS]>,
        samples: Vec<RoomPad>,
        transfers: Vec<Transfer>,
    },
    Ping(u64),
    Pong(u64),
    Pulse(u64),
    Notice(String),
    Action {
        ticket: u64,
        m: Box<Change>,
        card: Option<Box<Card>>,
    },
    Assign {
        ticket: u64,
        index: usize,
        previous: Option<Key>,
        sample: Option<(SampleCut, String)>,
    },
    Received(u64),
    Prime {
        ticket: u64,
        card: Option<Card>,
        reason: Reason,
    },
    Produce {
        ticket: u64,
        key: Key,
        id: Id,
    },
    Publish(Spec),
    Reject(Vec<(usize, Id, u64)>),
    Prepare(Spec),
    Forget(Key),
    Pull(Key, usize),
    Have(Key, usize, Id),
    /// The supplier's `Spec::audio`, sent on to everyone else. The same hash
    /// back means "I have this whole track". Only between 2.16 peers.
    Decoded(Key, Id),
    Failed(Key, String),
    Commit(Box<Move>),
    // A late joiner warms the same DSP from the active edits' event history.
    First(u64),
    History(Vec<Move>),
    CatchUp(u64),
    Live(u64),
    Leave,
}
#[derive(Clone, Copy)]
struct Route {
    coded: bool,
    /// A listener from the public list knows the relay room, not the code.
    room: Option<[u8; 32]>,
    network: Network,
    addr: SocketAddrV4,
    key: [u8; 32],
    admission: Cookie,
}
impl Route {
    fn parse(invite: &str) -> Result<Self> {
        let invite = invite.trim();
        if !invite.contains('/') {
            return edge::route(invite);
        }
        if let Some(public) = invite.strip_prefix("listen/") {
            let (room, key) = public.split_once('/').context("Choose the room again")?;
            let mut route = edge::route(&edge::code([0; 16]))?;
            let mut id = [0; 32];
            hex::decode_to_slice(room, &mut id).context("Choose the room again")?;
            hex::decode_to_slice(key, &mut route.key).context("Choose the room again")?;
            route.room = Some(id);
            return Ok(route);
        }
        // The bootstrap string travels only over a child process pipe.
        let coded = invite.starts_with("local/");
        let (addr, secret) = invite
            .strip_prefix("local/")
            .unwrap_or(invite)
            .strip_prefix("selecta2/")
            .context("Paste the full room invitation")?
            .split_once('/')
            .context("Incomplete room invitation")?;
        let addr: SocketAddrV4 = addr.parse()?;
        ensure!(
            private(*addr.ip()) && addr.port() != 0 && (!coded || addr.ip().is_loopback()),
            "Choose a private IPv4 address"
        );
        let (secret, ticket) = secret
            .split_once('/')
            .context("Ask for a fresh room invitation")?;
        let (ticket, network) = Network::invitation(ticket)?;
        let mut key = [0; 32];
        let mut admission = [0; 16];
        hex::decode_to_slice(secret, &mut key).context("Paste the full room invitation")?;
        hex::decode_to_slice(ticket, &mut admission).context("Paste the full room invitation")?;
        Ok(Self {
            coded,
            room: None,
            network,
            addr,
            key,
            admission,
        })
    }
    fn relay_room(self) -> String {
        self.room
            .map_or_else(|| edge::lookup(self.admission), hex::encode)
    }
    fn refresh(&mut self, admission: Cookie) {
        if self.room.is_some() {
            // A listener from the public list, accepted as a DJ: the room
            // now gives them its code, the way back after it changes.
            if let Ok(coded) = edge::route(&edge::code(admission)) {
                *self = coded;
            }
            return;
        }
        self.admission = admission;
        if self.remote() {
            self.key = edge::secret(admission);
        }
    }
    fn remote(self) -> bool {
        self.coded && self.addr.port() == 0
    }
    fn display(self) -> String {
        if self.coded {
            String::new()
        } else {
            self.addr.to_string()
        }
    }
    fn invite(self) -> String {
        if self.room.is_some() {
            // Listeners have no code to share. Others use the public list.
            return String::new();
        }
        if self.coded {
            return edge::code(self.admission);
        }
        self.direct()
    }
    fn direct(self) -> String {
        format!(
            "selecta2/{}/{}/{}/{}",
            self.addr,
            hex::encode(self.key),
            hex::encode(self.admission),
            self.network.stamp()
        )
    }
}
/// A listener's way back in as the same person: its route and cookie.
fn promoted(ticket: &str) -> Result<(Route, Option<Cookie>)> {
    let parts: Vec<&str> = ticket.split('/').collect();
    let [room, key, admission, cookie, addr] = parts[..] else {
        bail!("Join the room again")
    };
    let mut c = [0; 16];
    hex::decode_to_slice(cookie, &mut c)?;
    let mut code = [0; 16];
    hex::decode_to_slice(admission, &mut code)?;
    // A listener who joined with the code comes back as a DJ with it, so it
    // can follow the room when the code changes.
    if addr.is_empty() && code != [0; 16] {
        return Ok((edge::route(&edge::code(code))?, Some(c)));
    }
    let mut route = if addr.is_empty() {
        let mut r = edge::route(&edge::code([0; 16]))?;
        let mut id = [0; 32];
        hex::decode_to_slice(room, &mut id)?;
        r.room = Some(id);
        r
    } else {
        Route {
            coded: false,
            room: None,
            network: ROOM,
            addr: addr.parse()?,
            key: [0; 32],
            admission: [0; 16],
        }
    };
    hex::decode_to_slice(key, &mut route.key)?;
    route.admission = code;
    Ok((route, Some(c)))
}
/// Public directory lookup only. Neither the DJ code nor the listener key
/// belongs in a spectator link.
pub fn public_id(invite: &str) -> Option<String> {
    edge::route(invite).ok().map(|route| route.relay_room())
}

/// Rehearsal only: the listener invitation for a loopback room.
#[doc(hidden)]
pub fn local_listener(invite: &str) -> Result<String> {
    let r = Route::parse(invite)?;
    ensure!(!r.coded, "Use a loopback room");
    Ok(Route {
        key: edge::listen_key(r.admission),
        admission: [0; 16],
        ..r
    }
    .direct())
}
impl Session {
    pub fn room(lib: Library, invite: &str, name: &str, faults: Faults) -> Result<Self> {
        Self::room_with_profile(lib, invite, name, None, faults)
    }
    pub fn room_with_profile(
        lib: Library,
        invite: &str,
        name: &str,
        profile: Option<Profile>,
        faults: Faults,
    ) -> Result<Self> {
        ensure!(
            profile.as_ref().is_none_or(Profile::valid),
            "Choose a public profile again"
        );
        client::open(lib, Route::parse(invite)?, label(name, 28), profile, faults)
    }
    /// A DJ in a room without threads, for a web page that owns the sockets
    /// and calls `room` often (see `PolledRoom`). `invite` is a room code, a
    /// loopback invite, or a listener's `promotion` ticket: the same person,
    /// accepted as a DJ, keeps their place.
    pub fn polled_room(lib: Library, invite: &str, name: &str) -> Result<Self> {
        let (route, cookie) = match invite.strip_prefix("promoted/") {
            Some(ticket) => promoted(ticket)?,
            None => (Route::parse(invite)?, None),
        };
        Ok(client::polled::open(lib, route, label(name, 28), cookie))
    }
    /// The polled room's sockets, loads and steps; None for other sessions.
    pub fn net(&self) -> Option<parking_lot::MutexGuard<'_, PolledRoom>> {
        self.room.as_ref().map(|r| r.lock())
    }
    /// Only an explicitly chosen, pre-cut buffer can cross this boundary.
    pub fn assign_sample(
        &self,
        index: usize,
        previous: Option<u64>,
        sample: Option<(SampleCut, Arc<Clip>, String)>,
    ) -> Result<()> {
        ensure!(index < 16, "Choose a sampler pad");
        if let Some((cut, clip, _)) = &sample {
            ensure!(
                cut.valid() && clip.id == cut.id() && clip.data.len() == cut.frames() as usize,
                "Choose the exact sample first"
            );
        }
        self.stage_action(Local::Assign(index, previous, sample))
    }
    pub fn prefetch(&self, id: Option<Id>, reason: Reason) -> Result<()> {
        ensure!(reason != Reason::Load, "Choose hover or next track");
        if self.listening() {
            return Ok(());
        }
        self.stage_action(Local::Prime(id, reason))
    }
    pub fn pointer(&self, point: Pointer) {
        if point.valid()
            && let Some(chan) = &self.group
            && chan.len() < 2
        {
            let _ = chan.try_send(Local::Pointer(point));
        }
    }
    /// Best effort. The clock drops reactions above its rate limits.
    pub fn react(&self, kind: Reaction) -> Result<()> {
        self.stage_action(Local::React(kind))
    }
    pub fn lead(&self, action: Lead) -> Result<()> {
        self.stage_action(Local::Lead(action))
    }
    pub fn manage(&self, action: Manage) -> Result<()> {
        if matches!(action, Manage::CloseRoom { .. }) {
            ensure!(
                self.status
                    .lock()
                    .group
                    .as_ref()
                    .is_some_and(|g| g.settings.close_room),
                "This room clock does not support closing the room"
            );
        }
        if matches!(
            action,
            Manage::AutoApprove { .. } | Manage::ListenerCode { .. }
        ) {
            ensure!(
                self.status
                    .lock()
                    .group
                    .as_ref()
                    .is_some_and(|g| g.settings.auto_approve.is_some()),
                "This room clock does not support that setting"
            );
        }
        self.stage_action(Local::Manage(action))
    }
    pub fn offer_to(&self, side: usize, id: Id, rev: u64, target: Option<Actor>) -> Result<()> {
        ensure!(side < DECKS, "Unknown deck");
        let mut m = self.change(side, Op::Offer, 1.);
        ensure!(m.id == id && m.rev == rev, "Track changed. Check the deck.");
        m.recipient = target;
        self.request(m)
    }
    /// Listeners send no track previews.
    pub fn listening(&self) -> bool {
        let s = self.status.lock();
        let role = s.role;
        s.group.as_ref().is_some_and(|g| {
            g.people
                .iter()
                .any(|p| p.role == role && p.access == Access::Listener)
        })
    }
    fn stage_action(&self, m: Local) -> Result<()> {
        ensure!(self.status.lock().online, "Room is catching up");
        self.group
            .as_ref()
            .context("Join a room first")?
            .try_send(m)
            .map_err(|_| anyhow!("Room input queue full"))
    }
}

impl View {
    // Only selected edits enter replay. A hover, address or invitation should
    // never appear in a saved take, even while the mixer is recording.
    pub fn remember(&self, rec: &mut selecta_engine::take::Recorder, at: u64) {
        use selecta_engine::take::{Credit, TrackLabel};
        if !rec.replay {
            return;
        }
        if rec
            .notes
            .leaders
            .last()
            .is_none_or(|e| e.1 != self.timing.leader)
        {
            let change = if rec.notes.leaders.is_empty() || self.timing.leader.is_none() {
                at
            } else {
                self.timing.switched_at.unwrap_or(at)
            };
            rec.notes
                .leaders
                .push((change.saturating_sub(rec.origin), self.timing.leader));
        }
        for p in &self.people {
            if !rec.notes.people.iter().any(|e| e.role == p.role) {
                rec.notes.people.push(Credit {
                    role: p.role,
                    name: p.name.clone(),
                })
            }
        }
        for d in self.decks.iter().flatten() {
            let c = &d.card;
            if d.pages > 0 && !rec.notes.tracks.iter().any(|e| e.id == c.id) {
                rec.notes.tracks.push(TrackLabel {
                    id: c.id,
                    title: c.title.clone(),
                    artist: c.artist.clone(),
                    key: c.key.clone(),
                    frames: c.frames,
                    cue: c.cue,
                    drop: c.drop,
                });
            }
            if let Some(peaks) = self.previews.get(&c.id) {
                rec.previews
                    .entry(c.id)
                    .or_insert_with(|| peaks.as_ref().clone());
            }
        }
    }
}
