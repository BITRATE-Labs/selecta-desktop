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
    /// A named listener may ask to play or react.
    Listener,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Manage {
    OpenControl {
        enabled: bool,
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
    /// Owner or moderator. Accepting makes the listener a DJ (member).
    Answer {
        target: Actor,
        accept: bool,
    },
}

/// Room settings everyone sees in the roster.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    /// The public name while listed.
    pub listing: Option<String>,
    /// The relay's answer to the latest listing: "Listed" or a reason.
    pub listed: String,
    #[serde(default)]
    pub open_control: bool,
    /// An absent field means an older clock does not support the command.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_approve: Option<bool>,
    pub requests: bool,
    pub reactions: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            listing: None,
            listed: String::new(),
            open_control: true,
            auto_approve: None,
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
            Self::UpdateApp => "This room needs a newer app",
            Self::UpdateRoom => "This room uses an older format",
            Self::Full => "Room is full",
        }
    }
}
