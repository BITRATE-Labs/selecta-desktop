use super::*;

// Each DJ has one access role. Any DJ can lead the room clock.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Access {
    #[default]
    Member,
    Moderator,
    Owner,
    /// Joined from the public list. Receives the mix, can't control it.
    /// Anyone listening may react. Asking to play requires a name.
    Listener,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Manage {
    CloseRoom {
        generation: u64,
    },
    DeckCues {
        side: usize,
        id: Id,
        rev: u64,
        points: DeckCues,
    },
    DeckAccess {
        target: Actor,
        enabled: bool,
    },
    OpenControl {
        enabled: bool,
    },
    SplitDecks {
        enabled: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        deck_limits: Option<DeckLimits>,
    },
    RequestDecks {
        preferred: Vec<usize>,
    },
    Grant {
        target: Actor,
    },
    Revoke {
        target: Actor,
    },
    Transfer {
        target: Actor,
    },
    Remove {
        target: Actor,
        expected: Access,
    },
    Propose {
        target: Actor,
    },
    Vote {
        poll: u64,
        yes: bool,
    },
    /// Owner only. `Some(name)` lists the room publicly, `None` unlists it.
    Listing {
        name: Option<String>,
    },
    /// Owner only. Opt into lookup by listener code without public discovery.
    ListenerCode {
        name: Option<String>,
    },
    /// A snapshot of the owner's colors. Each desk chooses whether to use it.
    Theme {
        theme: Option<RoomTheme>,
    },
    /// Invite joining DJs to share. Each DJ answers on their own desk.
    AskLibrary {
        enabled: bool,
    },
    /// The owner can stop the clock relaying cursor packets for this room.
    Cursors {
        enabled: bool,
    },
    Annotations {
        enabled: bool,
    },
    /// Always applies to the sender, including when the owner sends it.
    DjColor {
        color: Option<[u8; 3]>,
    },
    /// Temporary account contact for other DJs during this room.
    Contact {
        card: Option<String>,
    },
    /// Only the owner can turn on automatic acceptance of future requests.
    AutoApprove {
        enabled: bool,
    },
    /// Owner or moderator. Both default to on.
    Settings {
        requests: bool,
        reactions: bool,
    },
    /// A named listener asks to join the DJs.
    Request,
    /// The listener no longer asks.
    Withdraw,
    /// Owner, moderator or leader. Accepting makes the listener a DJ (member).
    /// Never also works on a listener who isn't asking.
    Answer {
        target: Actor,
        accept: bool,
        #[serde(default)]
        never: bool,
    },
    /// An app's answer to `Msg::AskAs`. No person sends it.
    Handle {
        id: Id,
    },
    /// Owner only: whom their rooms never let ask, from their own computer.
    Nevers {
        list: Nevers,
    },
    /// Owner only: this one may ask again.
    Forgive {
        id: Id,
    },
}

/// Somebody who may not ask to play in the rooms of one owner.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Never {
    pub id: Id,
    pub name: String,
    pub at_ms: u64,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Nevers {
    /// Random, made by the owner's computer for this list alone.
    pub scope: Id,
    pub people: Vec<Never>,
}

/// Nobody but this app. A handle is made from it for one owner's rooms.
static ASKER: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();
/// Keep the same key over restarts to be the same person to a room's owner.
pub fn ask_as(key: [u8; 32]) {
    let _ = ASKER.set(key);
}
/// Two owners cannot tell from it that they met the same app.
pub(super) fn handle(scope: Id) -> Id {
    use sha2::{Digest, Sha256};
    let hash = Sha256::new()
        .chain_update(b"selecta-room/asker/v1\0")
        .chain_update(ASKER.get_or_init(random))
        .chain_update(scope.0);
    Id(hash.finalize().into())
}

/// Only fixed-size sRGB colors cross the wire. A missing palette uses the
/// stock light or dark theme. Logos and settings stay on the owner's device.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RoomTheme {
    pub light: bool,
    /// Background, text, accent.
    pub colors: Option<[[u8; 3]; 3]>,
    pub decks: [[u8; 3]; 8],
    pub vocal: [u8; 3],
}

/// Room settings everyone sees in the roster.
/// Count of automatic assignments per DJ, independent of deck control rights.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeckLimits {
    pub default: usize,
    pub max: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    /// The public name while listed.
    pub listing: Option<String>,
    /// The relay's answer to the latest listing: "Listed" or a reason.
    pub listed: String,
    pub open_control: bool,
    /// Ordered physical channel destinations for each DJ. A live track can
    /// change hands without moving anyone's mixer or controller.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split_decks: Option<BTreeMap<Actor, Vec<usize>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deck_limits: Option<DeckLimits>,
    pub deck_grants: Vec<Actor>,
    pub auto_approve: bool,
    #[serde(default)]
    pub ask_library: bool,
    /// Older clocks omit this field and have no room-wide switch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursors: Option<bool>,
    /// A clock that doesn't advertise this only understands room reactions.
    #[serde(default)]
    pub deck_reactions: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub annotations: Option<bool>,
    #[serde(default)]
    pub chat_and_pins: bool,
    /// Only send the extended clear command to clocks that advertise it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub clear_pinned_drawings: bool,
    #[serde(default)]
    pub dj_colors: bool,
    #[serde(default)]
    pub friend_cards: bool,
    #[serde(default)]
    pub theme: Option<RoomTheme>,
    pub requests: bool,
    pub reactions: bool,
}
impl Settings {
    pub fn cursors_allowed(&self) -> bool {
        self.cursors.unwrap_or(true)
    }
    pub fn controls_all(&self, who: Actor) -> bool {
        self.open_control || self.deck_grants.contains(&who)
    }
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            listing: None,
            listed: String::new(),
            open_control: true,
            split_decks: None,
            deck_limits: None,
            deck_grants: Vec::new(),
            auto_approve: false,
            ask_library: false,
            cursors: Some(true),
            deck_reactions: true,
            annotations: Some(true),
            chat_and_pins: true,
            clear_pinned_drawings: true,
            dj_colors: true,
            friend_cards: true,
            theme: None,
            requests: true,
            reactions: true,
        }
    }
}

/// A fixed set, so no free text can travel as a reaction.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reaction {
    Fire,
    Hands,
    Heart,
    Wow,
    Laugh,
    Wave,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Reacted {
    /// Increases by one per reaction seen on this computer.
    pub id: u64,
    pub role: Actor,
    pub kind: Reaction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deck: Option<DeckTarget>,
}
impl Reacted {
    pub(super) fn push(
        queue: &mut VecDeque<Self>,
        role: Actor,
        kind: Reaction,
        deck: Option<DeckTarget>,
    ) {
        let id = queue.back().map_or(1, |r| r.id + 1);
        queue.push_back(Self {
            id,
            role,
            kind,
            deck,
        });
        if queue.len() > 32 {
            queue.pop_front();
        }
    }
}

// The room only sends each voter their own answer and the aggregate
// count. The clock keeps the electorate and individual votes.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Ballot {
    pub id: u64,
    pub target: Actor,
    pub needed: usize,
    pub yes: usize,
    pub seconds: u64,
    pub eligible: bool,
    pub choice: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Exit {
    Removed,
    Expired,
    Incompatible,
    UpdateApp,
    UpdateRoom,
    Full,
}
impl Exit {
    pub(super) fn text(self) -> &'static str {
        match self {
            Self::Removed => "You were removed from the room",
            Self::Expired => "This room is closed or the code has changed",
            Self::Incompatible => "The room version changed",
            Self::UpdateApp => "This room needs a newer Selecta",
            Self::UpdateRoom => "This room runs an older Selecta",
            Self::Full => "Room is full",
        }
    }
}
