//! Private rooms. Controls and clock fences share a reliable ordered lane.
//! Seekable, verified audio pages travel on a different socket with credits.
mod ahead;
mod annotations;
mod arriving;
pub use annotations::{Annotation, ChatLine, DeckTarget, Pinged, RoomMessage};
pub(crate) use arriving::Seat;
pub use arriving::{Arriving, page};
mod bridge;
use bridge::{Bridge, Epoch};
pub use bridge::{Lead, Leadership, Proposal, Step};
mod client;
mod clock;
pub mod computers;
mod edge;
mod guest;
pub mod listen;
mod media;
mod pointers;
mod sharing;
pub(super) use sharing::LibraryMail;
pub use sharing::LibraryReplacement;
mod rejoin;
pub use pointers::{Pointer, Visible};
mod roles;
pub use edge::{HOST, PublicRoom, lookup_listener, public_rooms};
pub use roles::{
    Access, Ballot, DeckLimits, Exit, Manage, Never, Nevers, Reacted, Reaction, RoomTheme,
    Settings, ask_as,
};
mod socket;
mod studio;
mod timing;
mod wait;
use super::*;
use crate::link::{private, random};
use crate::version::{Build, Mismatch, Network, ROOM};
pub(crate) use client::continuous;
pub use client::{Action, PolledRoom};
pub use clock::{Relay, keeping_time_for_others};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    net::SocketAddrV4,
};
pub use studio::StudioReport;
pub(crate) use wait::{Early, Wait, Waiting, off_deck};

type Key = u64;
type Cookie = [u8; 16];
pub use selecta_engine::take::Playout;
pub const BUFFER: u64 = Playout::Standard.frames();
const MAX_LABEL: usize = 120;
/// Sample names use the same label and length on the desk and room clock.
pub fn sample_name(name: &str) -> String {
    label(name, MAX_LABEL).trim().to_owned()
}

fn label(s: &str, n: usize) -> String {
    let name: String = s
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\') && !hidden(*c))
        .collect();
    let name: String = name.trim().chars().take(n).collect();
    // Joiners belong inside a name. Alone they are no name.
    if name
        .chars()
        .all(|c| c.is_whitespace() || JOINERS.contains(&c))
    {
        return String::new();
    }
    name.trim_end().into()
}
const JOINERS: [char; 3] = ['\u{200c}', '\u{200d}', '\u{fe0f}'];
/// Characters that draw nothing, or turn the text around them.
fn hidden(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
        | '\u{180b}'..='\u{180e}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
        | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{2800}' | '\u{3164}'
        | '\u{feff}' | '\u{ffa0}' | '\u{e0000}'..='\u{e0fff}')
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
    /// The participant's own choice for their pointer and annotations.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<[u8; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contact: Option<String>,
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
    /// For this load, the supplier shared performance data without a title.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub masked: bool,
    pub key: String,
    pub frames: usize,
    pub cue: usize,
    pub drop: usize,
    /// The same for every file with exactly these samples. Unknown until the
    /// supplier's library has read the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sound: Option<String>,
}
impl Card {
    fn from_entry(e: Entry) -> Self {
        Self {
            id: e.id,
            title: label(&e.title, MAX_LABEL),
            artist: label(&e.artist, MAX_LABEL),
            masked: false,
            key: label(&e.key, 12),
            frames: e
                .meta
                .get("TotalTime")
                .and_then(|v| v.parse::<f64>().ok())
                .map_or(0, |v| (v * HZ).round() as usize)
                .min(MAX_FRAMES),
            cue: e.marks.cue as usize,
            drop: e.marks.drop as usize,
            sound: None,
        }
    }
    fn mask(&mut self) {
        self.masked = true;
        self.title = "Private track".into();
        self.artist.clear();
        self.sound = None;
    }
    fn clean(&mut self) {
        if self.masked {
            self.mask();
        }
        self.title = label(&self.title, MAX_LABEL);
        self.artist = label(&self.artist, MAX_LABEL);
        self.key = label(&self.key, 12);
        self.frames = self.frames.min(MAX_FRAMES);
        self.cue = self.cue.min(MAX_FRAMES);
        self.drop = self.drop.min(MAX_FRAMES);
        self.sound.take_if(|s| s.len() > 200);
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct PendingPosition {
    pub who: Actor,
    pub at: f64,
    pub automatic: bool,
    pub ready: bool,
}
/// Half-open source pages the clock requires before it can land a seek.
pub fn landing_pages(frames: usize, at: usize) -> std::ops::Range<usize> {
    media::around(frames, at, media::LOOKBACK, media::LEAD)
}
/// Optional room-only audio ranges. Never enter the transport or stem queue.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BufferRegions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hover: Option<usize>,
    /// The opening phrase and its drop in source frames.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_drop: Option<[usize; 2]>,
}
impl BufferRegions {
    fn empty(&self) -> bool {
        self.hover.is_none() && self.first_drop.is_none()
    }
}
// Only performance positions cross the wire. Library notes, IDs and paths stay local.
use selecta_engine::phrases::PhraseMarker;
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phrases: Option<Vec<PhraseMarker>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_drop: Option<u64>,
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
    /// Display name at selection time.
    pub loaded_by: String,
    pub focus: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_seek: Option<PendingPosition>,
    pub waiting: bool,
    pub incomplete: bool,
    pub failed: bool,
    pub waiting_on: Vec<Actor>,
    /// Who has no Studio stems at the playhead, once someone else has.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub studio_waiting: Vec<Actor>,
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

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VisitKind {
    Created,
    Joined,
    Left,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Visit {
    pub kind: VisitKind,
    pub at_ms: u64,
    pub name: String,
    pub listener: bool,
}

#[derive(Default, Clone, Debug, Serialize, Deserialize)]
pub struct View {
    pub network: Network,
    pub samples: Vec<RoomPad>,
    pub people: Vec<Person>,
    #[serde(
        default,
        skip_deserializing,
        skip_serializing_if = "VecDeque::is_empty"
    )]
    pub visits: VecDeque<Visit>,
    #[serde(default, skip_deserializing, skip_serializing_if = "Vec::is_empty")]
    pub pointers: Vec<Visible>,
    pub ballot: Option<Ballot>,
    #[serde(default)]
    pub settings: Settings,
    /// Named listeners waiting for an answer to a request to play.
    #[serde(default)]
    pub requests: Vec<Actor>,
    /// Only on the owner's desk.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nevers: Option<Nevers>,
    /// The most recent reactions, oldest first.
    #[serde(default)]
    pub reactions: VecDeque<Reacted>,
    /// Short-lived messages on this desk only. Never restore them on join.
    #[serde(
        default,
        skip_deserializing,
        skip_serializing_if = "VecDeque::is_empty"
    )]
    pub annotations: VecDeque<RoomMessage>,
    #[serde(
        default,
        skip_deserializing,
        skip_serializing_if = "VecDeque::is_empty"
    )]
    pub pings: VecDeque<Pinged>,
    /// How many came, so that each gets a number of its own.
    #[serde(skip)]
    pub pinged: u64,
    /// Recent lines received on this desk. No history for new arrivals.
    #[serde(
        default,
        skip_deserializing,
        skip_serializing_if = "VecDeque::is_empty"
    )]
    pub chat: VecDeque<ChatLine>,
    pub ended: Option<Exit>,
    pub timing: Leadership,
    pub decks: [Option<Loading>; DECKS],
    pub transfers: Vec<Transfer>,
    pub clock: String,
    pub phase: String,
    pub received: u64,
    pub sent: u64,
    pub gaps: u64,
    #[serde(default)]
    pub waiting_for_timing: bool,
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
    /// Every track the room has announced, also before its sound is here.
    #[serde(skip)]
    pub clips: HashMap<Id, Arc<Clip>>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    #[default]
    Load,
    Next,
    Hover,
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Delivery {
    Once,
    Retry,
    HideTitle,
}
pub(super) enum Local {
    Library(Actor, String),
    LibraryRequest(Actor, usize, Id, u64, Option<LibraryReplacement>, bool),
    LibraryApproval(Actor, usize, Id),
    Pointer(Pointer),
    React(Reaction, Option<DeckTarget>),
    Annotate(Annotation),
    // Local rehearsal only. Never serialized onto either socket.
    DelayReceiver(std::time::Duration),
    Change(Box<Change>, Delivery),
    Transport(DeckPress),
    BufferHints(usize, Id, u64, [Option<usize>; 8], BufferRegions),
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
    /// An outline to draw until the sound is here (`Clip::picture`).
    peaks: Vec<[u8; 4]>,
    /// `Clip::fingerprint` of the supplier's decode, once it is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    audio: Option<Id>,
    /// The supplier's measurement of a track that came without a grid.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    grid: Option<Marks>,
    /// For a deck that matches loudness (`Library::match_gain`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    match_gain: Option<f32>,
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
    // The last value is whether the requester matches loudness.
    LibraryRequest(Actor, usize, Id, u64, bool),
    LibraryReplace(Actor, usize, Id, LibraryReplacement, bool),
    LibraryApproval {
        ticket: u64,
        requester: Actor,
        side: usize,
        card: Box<Card>,
        marks: Box<Marks>,
        has_grid: bool,
        #[serde(default)]
        no_tempo: bool,
    },
    Studio(StudioReport),
    BufferHints {
        side: usize,
        id: Id,
        rev: u64,
        positions: [Option<usize>; 8],
        #[serde(default, skip_serializing_if = "BufferRegions::empty")]
        regions: BufferRegions,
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
    ReactOn(Reaction, DeckTarget),
    ReactedOn(Actor, Reaction, DeckTarget),
    Annotate(Annotation),
    Annotated(Actor, Annotation),
    /// A chat message with the room's number for it.
    Said(Actor, u64, String),
    Marks(VecDeque<RoomMessage>),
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
    Transport {
        ticket: u64,
        press: DeckPress,
    },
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
    /// back means "I have this whole track".
    Decoded(Key, Id),
    /// This DJ has a file that may hold the track and is comparing it, or it
    /// turned out not to.
    Checking(Key, bool),
    Failed(Key, String),
    Commit(Box<Move>),
    /// The audience mic: from its DJ to the clock in the frames of their mix,
    /// and to everyone in room frames, before the report that confirms them.
    Voice(Spoken),
    // A late joiner warms the same DSP from the active edits' event history.
    First(u64),
    History(Vec<Move>),
    Spoken(Vec<Spoken>),
    CatchUp(u64),
    /// Like CatchUp, with the older pages needed only for the exact replay.
    Settle(u64, media::Backfill),
    Live(u64),
    /// A live page asks for the moves before this one. A few come as `History`,
    /// and an empty one once the clock has no more.
    Older(u64),
    /// A live page fetches the audience mic for its replay, in room frames.
    /// The clock answers with a few pieces as `Spoken`, or none at the end.
    PastVoice {
        from: u64,
        until: u64,
    },
    Leave,
    Visits(VecDeque<Visit>),
    /// To someone who asks to play: who are they to this room's owner?
    AskAs(Id),
    /// To the owner alone.
    Nevers(Nevers),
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
        self.stage_action(Local::React(kind, None))
    }
    pub fn react_on(&self, kind: Reaction, deck: DeckTarget) -> Result<()> {
        ensure!(
            self.status
                .lock()
                .group
                .as_ref()
                .is_some_and(|g| g.settings.deck_reactions && g.settings.reactions),
            "Deck reactions are off in this room"
        );
        self.stage_action(Local::React(kind, Some(deck)))
    }
    pub fn annotate(&self, message: Annotation) -> Result<()> {
        ensure!(
            !self.listening()
                && self
                    .status
                    .lock()
                    .group
                    .as_ref()
                    .is_some_and(|g| g.settings.annotations == Some(true)
                        && (!message.extended() || g.settings.chat_and_pins)),
            "DJ messages are off in this room"
        );
        ensure!(message.valid(), "Choose a spot and enter a short message");
        self.stage_action(Local::Annotate(message))
    }
    pub fn lead(&self, action: Lead) -> Result<()> {
        self.stage_action(Local::Lead(action))
    }
    pub fn manage(&self, action: Manage) -> Result<()> {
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
                    masked: c.masked,
                    key: c.key.clone(),
                    frames: c.frames,
                    cue: c.cue,
                    drop: c.drop,
                });
            }
        }
    }
}
