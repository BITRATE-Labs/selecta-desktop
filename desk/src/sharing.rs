//! Directed crate messages used by desktop and browser DJs.
use selecta_engine::{Id, Marks};
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Rights {
    pub browse: bool,
    pub preview: bool,
    pub dj: bool,
    pub download: bool,
    pub contribute: bool,
}
#[derive(Serialize, Deserialize)]
pub struct Item {
    pub key: String,
    pub title: String,
    #[serde(flatten)]
    pub rights: Rights,
}
#[derive(Serialize, Deserialize)]
pub struct Track {
    pub id: Id,
    pub title: String,
    pub artist: String,
    pub key: String,
    pub marks: Marks,
    pub tagged: bool,
    #[serde(default)]
    pub has_grid: bool,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Message {
    /// Re-advertise current grants after a reconnect, even if the index has not changed.
    Refresh,
    Hello {
        device: String,
        challenge: String,
    },
    Proof {
        signature: String,
        device: String,
    },
    Index {
        revision: u64,
        offset: usize,
        lists: Vec<Item>,
        more: bool,
    },
    More {
        revision: u64,
        offset: usize,
    },
    Fetch {
        revision: u64,
        key: String,
        offset: usize,
    },
    Page {
        revision: u64,
        key: String,
        offset: usize,
        tracks: Vec<Track>,
        next: Option<usize>,
    },
    Listen {
        id: Id,
    },
    Sound {
        id: Id,
        data: String,
    },
    Download {
        id: Id,
        offset: u64,
    },
    Bytes {
        id: Id,
        offset: u64,
        data: String,
        ext: String,
        total: u64,
    },
    Add {
        key: String,
        ids: Vec<Id>,
    },
    Done,
    Denied,
}
