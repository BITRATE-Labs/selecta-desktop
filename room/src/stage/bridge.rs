//! Planned handoff of the clock and live room state. Recording stays local.
use super::*;
pub(super) type Epoch = u64;
pub(super) type Ranges = Vec<[usize; 2]>;
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Lead {
    Offer { target: Actor },
    Accept { id: Epoch },
    Decline { id: Epoch },
    Cancel { id: Epoch },
    HostHere,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Step {
    Offered,
    Connecting,
    Switching,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Proposal {
    pub id: Epoch,
    pub from: Actor,
    pub target: Actor,
    pub step: Step,
}
#[derive(Default, Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Leadership {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hosted: bool,
    pub leader: Option<Actor>,
    pub proposal: Option<Proposal>,
    pub generation: u64,
    pub switched_at: Option<u64>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub(super) struct Seat {
    pub token: Cookie,
    pub person: Person,
    pub vote_after: u64,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
pub(super) struct Edit {
    pub key: Key,
    pub source: Actor,
    #[serde(default)]
    pub streaming: bool,
    pub card: Card,
    pub opened: u64,
    pub covered: Ranges,
}
#[derive(Serialize, Deserialize, Debug)]
pub(super) struct Seed {
    pub seats: Vec<Seat>,
    pub tracks: [Option<Key>; DECKS],
    pub samples: Vec<RoomPad>,
    pub edits: Vec<Edit>,
    pub ticket: Epoch,
    pub play: Playout,
}
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct State {
    #[serde(default)]
    pub visits: VecDeque<Visit>,
    #[serde(default)]
    pub chat: VecDeque<annotations::Said>,
    #[serde(default)]
    pub split_decks: Option<BTreeMap<Actor, Vec<usize>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deck_limits: Option<DeckLimits>,
    pub open_control: bool,
    #[serde(default)]
    pub loaded_by: [String; DECKS],
    #[serde(default)]
    pub cue_maps: [(Option<Actor>, Option<DeckCues>); DECKS],
    pub at: u64,
    pub seq: u64,
    pub board: Board,
    pub next_key: Key,
    pub next: u32,
    pub leader: Actor,
    pub generation: u64,
    pub next_poll: u64,
    pub order: u64,
    pub first_seq: u64,
    pub future: Vec<(u64, u64, Actor, Change)>,
    #[serde(default, skip_serializing_if = "HashSet::is_empty")]
    pub paired_bass: HashSet<u64>,
    pub tickets: Vec<(Actor, u64)>,
    pub used: Vec<(Key, Ranges)>,
}

// At no point are two clocks allowed to commit actions. The next one
// accepts sockets, then waits for the old clock's final ordered move.
#[derive(Debug, Serialize, Deserialize)]
pub(super) enum Bridge {
    Prepare(Seed),
    Listening(Epoch, String),
    Connect(Epoch, String, Cookie),
    Registered(Epoch, Actor),
    Ready(Epoch),
    Barrier(Epoch),
    Drained(Epoch),
    Cut {
        id: Epoch,
        at: u64,
        seq: u64,
        state: Option<Box<State>>,
    },
    Failed(Epoch),
    Abort(Epoch),
}

pub(super) fn ranges(flags: impl IntoIterator<Item = bool>) -> Ranges {
    let mut out: Ranges = vec![];
    for (i, set) in flags.into_iter().enumerate() {
        if !set {
            continue;
        }
        if let Some([_, end]) = out.last_mut()
            && *end == i
        {
            *end = i + 1
        } else {
            out.push([i, i + 1])
        }
    }
    out
}
pub(super) fn expand(ranges: &Ranges, n: usize) -> Result<Vec<bool>> {
    let mut flags = vec![false; n];
    let mut previous = 0;
    for &[start, end] in ranges {
        ensure!(
            previous <= start && start < end && end <= n,
            "Track range changed during handoff"
        );
        flags[start..end].fill(true);
        previous = end;
    }
    Ok(flags)
}
