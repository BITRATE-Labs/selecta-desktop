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
    /// The folders around it, outermost first. 0.7.12 neither sends nor reads it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folder: Vec<String>,
    #[serde(flatten)]
    pub rights: Rights,
}
/// Deeper folders are left out, so one list always fits a message.
pub const FOLDERS: usize = 16;
const PAGE_ITEMS: usize = 40;
/// A message holds 64 KiB. The rest is for its other fields.
const PAGE_BYTES: usize = 56 * 1024;
impl Item {
    /// Whether another DJ's playlist may be shown.
    pub fn valid(&self) -> bool {
        self.key.len() == 64
            && self.rights.browse
            && self.folder.len() <= FOLDERS
            && self
                .folder
                .iter()
                .chain([&self.title])
                .all(|s| s.chars().count() <= 120 && !s.chars().any(char::is_control))
    }
}
/// Splits off what follows the first page. Nothing if it all fits.
pub fn first_page(lists: &mut Vec<Item>) -> serde_json::Result<Vec<Item>> {
    let (mut fits, mut bytes) = (0, 0);
    for item in lists.iter().take(PAGE_ITEMS) {
        bytes += serde_json::to_vec(item)?.len() + 1;
        if fits > 0 && bytes > PAGE_BYTES {
            break;
        }
        fits += 1;
    }
    Ok(lists.split_off(fits))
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
