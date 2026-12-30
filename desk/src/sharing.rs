//! Directed crate messages used by desktop and browser DJs.
use selecta_engine::{Id, Marks, track::MAX_FRAMES};
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Rights {
    pub browse: bool,
    pub preview: bool,
    pub dj: bool,
    pub download: bool,
    pub contribute: bool,
    #[serde(default)]
    pub organize: bool,
}
#[derive(Serialize, Deserialize)]
pub struct Item {
    pub key: String,
    pub title: String,
    /// The folders around it, outermost first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folder: Vec<String>,
    #[serde(flatten)]
    pub rights: Rights,
}
/// Deeper folders are left out, so one list always fits a message.
pub const FOLDERS: usize = 16;
const PAGE_ITEMS: usize = 40;
/// A message holds 64 KiB. The rest is for its other fields.
pub const PAGE_BYTES: usize = 56 * 1024;
/// Controls wait behind a page on a slow line, so it stays small.
pub const PAGE_TRACKS: usize = 100;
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
    pub has_grid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seconds: Option<f64>,
    /// An occurrence within a personal playlist, including repeat plays.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub room_row: Option<String>,
    /// Another DJ supplies this file. Empty while they're away.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supplier: Option<String>,
}
/// Whether another DJ's page of tracks may be shown. A missing file leaves
/// its row out, so a page can hold less than it covers.
pub fn valid_page(offset: usize, tracks: &[Track], next: Option<usize>) -> bool {
    let clean = |s: &str, n| s.chars().count() <= n && !s.chars().any(char::is_control);
    let end = offset.saturating_add(PAGE_TRACKS);
    offset < 200_000
        && tracks.len() <= PAGE_TRACKS
        && next.is_none_or(|n| n > offset && n <= end)
        && tracks.iter().all(|t| {
            clean(&t.title, 160)
                && clean(&t.artist, 160)
                && clean(&t.key, 32)
                && t.room_row
                    .as_ref()
                    .is_none_or(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                && t.supplier.as_ref().is_none_or(|s| clean(s, 64))
                && t.marks.validate(MAX_FRAMES).is_ok()
        })
}
/// Public recording credits only. Do not serialize full library metadata here.
#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct Recording {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub artist: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub mix: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub isrc: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub spotify: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub tidal: String,
    pub ms: u32,
}

impl Recording {
    // Allow for JSON escaping and multibyte names. A long credit is omitted
    // in full rather than clipping the version that distinguishes two edits.
    pub fn fits(&self) -> bool {
        serde_json::to_vec(self).is_ok_and(|bytes| bytes.len() <= 272)
    }
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
pub struct RoomCopy {
    /// Zero for a recording with no established Beatport binding.
    pub number: u64,
    pub id: Id,
    /// Zero when no reliable duration is available.
    pub seconds: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recording: Option<Recording>,
}

/// A page is small enough to fit between control changes on a slow link.
pub const COPY_PAGE: usize = 128;
pub const COPY_LIMIT: usize = 200_000;

#[derive(Default)]
pub struct CopyRequest {
    expected: Option<(u64, usize)>,
}

impl CopyRequest {
    pub fn start(&mut self, revision: u64) -> Message {
        self.expected = Some((revision, 0));
        Message::FindCopies {
            revision,
            recordings: true,
            offset: 0,
        }
    }

    /// Only accept the requested page of this DJ's current sharing grant.
    pub fn accept(&mut self, page: &CopyPage) -> bool {
        if self.expected != Some((page.revision, page.offset)) || !page.valid() {
            return false;
        }
        self.expected = page.next.map(|n| (page.revision, n));
        true
    }
}

#[derive(Serialize, Deserialize)]
pub struct CopyPage {
    pub revision: u64,
    pub offset: usize,
    pub rows: Vec<RoomCopy>,
    pub next: Option<usize>,
}
impl CopyPage {
    fn valid(&self) -> bool {
        self.offset < COPY_LIMIT
            && self.rows.len() <= COPY_PAGE
            && self
                .next
                .is_none_or(|n| n < COPY_LIMIT && n == self.offset + COPY_PAGE)
            && self.rows.iter().all(|row| {
                row.number <= 9_999_999_999
                    && (row.number != 0 || row.recording.is_some())
                    && row.recording.as_ref().is_none_or(Recording::fits)
            })
    }

    pub fn following(&self) -> Option<Message> {
        self.next.map(|offset| Message::FindCopies {
            revision: self.revision,
            recordings: true,
            offset,
        })
    }
}

/// A contributor can offer a label for an exact file. Device identity and
/// playback rights are established separately by the room.
#[derive(Serialize, Deserialize)]
pub struct Contribution {
    pub id: Id,
    pub title: String,
    pub artist: String,
    pub key: String,
    pub bpm: Option<f64>,
    pub seconds: Option<f64>,
}

#[derive(Serialize, Deserialize)]
pub struct PlaylistRow {
    pub id: Id,
    pub row: String,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum PlaylistChange {
    Append {
        ids: Vec<Id>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        tracks: Vec<Contribution>,
    },
    Move {
        row: PlaylistRow,
        anchor: PlaylistRow,
        after: bool,
    },
    Remove {
        rows: Vec<PlaylistRow>,
    },
    Undo {
        removal: u32,
    },
}

#[derive(Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum PlaylistResult {
    Saved,
    Duplicate,
    Stale,
    Denied,
    Failed,
}

impl Message {
    pub fn add_request(v: &serde_json::Value) -> anyhow::Result<Self> {
        let ids: Vec<Id> = crate::field(v, "ids")?;
        anyhow::ensure!((1..=128).contains(&ids.len()), "Choose up to 128 tracks");
        Ok(Self::Add {
            key: crate::field(v, "key")?,
            ids,
        })
    }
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
    /// The requester never transmits the contents of their own playlist.
    FindCopies {
        revision: u64,
        offset: usize,
        /// Older desks understand only positive store numbers.
        #[serde(default)]
        recordings: bool,
    },
    Copies(CopyPage),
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
    /// The owner read the file behind this row and knows it by `file` now.
    /// Ask again with that. Nothing if the track is refused.
    Playlist {
        key: String,
        request: u32,
        revision: u64,
        change: PlaylistChange,
    },
    CheckFiles {
        check: u64,
        ids: Vec<Id>,
    },
    AvailableFiles {
        check: u64,
        ids: Vec<Id>,
    },
    Withdraw,
    Edited {
        request: u32,
        result: PlaylistResult,
    },
    Opened {
        id: Id,
        file: Option<Id>,
    },
    Done,
    Denied,
}

#[cfg(test)]
mod copy_tests {
    use super::*;

    #[test]
    fn recording_pages_fit_and_old_requests_still_ask_for_store_numbers_only() {
        let mut row = RoomCopy {
            number: 9_999_999_999,
            id: Id([0xfe; 32]),
            seconds: 86_400,
            recording: Some(Recording {
                ms: 86_399_999,
                title: "x".repeat(243),
                ..Default::default()
            }),
        };
        assert!(row.recording.as_ref().unwrap().fits());
        let page = CopyPage {
            revision: u64::MAX,
            offset: 199_808,
            rows: vec![row.clone(); COPY_PAGE],
            next: Some(199_936),
        };
        assert!(page.valid());
        assert!(serde_json::to_vec(&Message::Copies(page)).unwrap().len() < PAGE_BYTES);
        row.recording.as_mut().unwrap().artist = "x".repeat(80);
        assert!(
            !CopyPage {
                revision: 1,
                offset: 0,
                rows: vec![row],
                next: None
            }
            .valid()
        );
        let mut old = serde_json::to_value(CopyRequest::default().start(6)).unwrap();
        let obj = old.as_object_mut().unwrap();
        if obj.contains_key("recordings") {
            obj.remove("recordings");
        } else {
            obj.values_mut()
                .find_map(|v| v.as_object_mut())
                .unwrap()
                .remove("recordings");
        }
        assert!(matches!(
            serde_json::from_value(old).unwrap(),
            Message::FindCopies {
                recordings: false,
                ..
            }
        ));
    }

    #[test]
    fn unsolicited_stale_or_repeated_copy_pages_cannot_fill_a_playlist() {
        let mut request = CopyRequest::default();
        let mut page = CopyPage {
            revision: 3,
            offset: 0,
            rows: vec![
                RoomCopy {
                    number: 9_999_999_999,
                    id: Id([3; 32]),
                    seconds: 163,
                    recording: None,
                };
                COPY_PAGE
            ],
            next: Some(COPY_PAGE),
        };
        assert!(!request.accept(&page));
        request.start(4);
        assert!(!request.accept(&page));
        page.revision = 4;
        page.rows[0].number = 0;
        assert!(!request.accept(&page));
        page.rows[0].number = 123;
        assert!(request.accept(&page));
        assert!(!request.accept(&page));
        let bytes = serde_json::to_vec(&Message::Copies(page)).unwrap();
        assert!(bytes.len() < PAGE_BYTES);
        let Message::Copies(mut page) = serde_json::from_slice(&bytes).unwrap() else {
            panic!()
        };
        assert!(matches!(
            page.following(),
            Some(Message::FindCopies {
                revision: 4,
                recordings: true,
                offset: COPY_PAGE
            })
        ));
        page.offset = COPY_PAGE;
        page.next = None;
        assert!(request.accept(&page));
        assert!(!request.accept(&page));
    }
}
