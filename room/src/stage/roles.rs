use super::*;

// Each DJ has one access role. Any DJ can lead the room clock.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Access {
    #[default]
    Member,
    Moderator,
    Owner,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Manage {
    Grant { target: Actor },
    Revoke { target: Actor },
    Transfer { target: Actor },
    Remove { target: Actor, expected: Access },
    Propose { target: Actor },
    Vote { poll: u64, yes: bool },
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
}
impl Exit {
    pub(super) fn text(self) -> &'static str {
        match self {
            Self::Removed => "You were removed from the room",
            Self::Expired => "This room is closed or the code has changed",
            Self::Incompatible => "The room version changed",
            Self::UpdateApp => "This room needs a newer app",
            Self::UpdateRoom => "This room uses an older format",
        }
    }
}
