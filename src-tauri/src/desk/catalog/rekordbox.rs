//! The native browser index is replaceable. Only files the DJ uses acquire
//! audio identities in the local collection. Nothing here can start playback.
mod connect;
mod other;
use other::Reader;
pub(in crate::desk) use other::{Collection, Kind};
use std::collections::BTreeMap;
mod private_rows;
pub(super) use private_rows::{PrivateRows, RowFile};
mod resolve;
mod spotify;
mod waiting;
pub(super) use waiting::Waiting;
#[cfg(test)]
mod tests;
use super::*;
use crate::exchange::snapshot::{self, Index};
use std::sync::Arc;

#[derive(Clone, Copy)]
enum Install<'a> {
    /// `same`: nothing in it differs from the last save.
    Source {
        explicit: bool,
        same: bool,
        stamps: &'a HashMap<&'a str, String>,
    },
    Copy(&'a Value),
    Track {
        for_room: bool,
    },
    Recover {
        id: Id,
        generation: u64,
    },
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Binding {
    pub id: Id,
    stamp: String,
    #[serde(skip)]
    enriched: Option<Arc<exchange::Exported>>,
}
pub(crate) struct Edition {
    reader: Reader,
    pub epoch: u64,
    pub file: PathBuf,
    pub stamp: String,
    pub index: Index,
    pub references: exchange::beatport::matching::References,
    pub missing: usize,
    dropped: exchange::leftovers::Dropped,
    packed: Mutex<Option<Arc<Vec<u8>>>>,
    // Query only if a download actually starts. Avoid scanning the whole
    // collection once for every missing track in a large playlist.
    known: std::sync::OnceLock<std::collections::HashMap<String, LocalCopy>>,
}
#[derive(Clone, Copy)]
pub(super) enum LocalCopy {
    Available,
    Review,
    Missing,
}
impl LocalCopy {
    pub(super) fn from_row(row: &exchange::Exported) -> Option<(&str, Self)> {
        let state = match row.fields.get("BeatportState")?.as_str() {
            "matched" | "linked" => Self::Available,
            "review" | "offline" | "separate" => Self::Review,
            "missing" => Self::Missing,
            _ => return None,
        };
        Some((row.fields.get("BeatportID")?, state))
    }
}
#[derive(Default)]
pub(crate) struct Source {
    pub(super) automatic: Mutex<()>,
    pub(super) state: Mutex<Option<Arc<Edition>>>,
    others: Mutex<BTreeMap<Kind, Arc<Edition>>>,
    next: AtomicU64,
    pub resolving: Mutex<()>,
    pub pending: Mutex<[Option<u64>; DECKS]>,
    scans: Mutex<VecDeque<resolve::Scan>>,
    pub(super) hashes: offer::Hashes,
    /// One connection at a time: the launch and the window both ask for it.
    connecting: Mutex<()>,
    /// Looking up the names of Spotify tracks.
    naming: std::sync::atomic::AtomicBool,
}
impl Source {
    pub(super) fn originals(&self, link: &Linked) -> Option<Arc<Edition>> {
        let current = self.state.lock().clone();
        current
            .iter()
            .chain(self.others.lock().values())
            .find(|e| e.file == link.file && e.stamp == link.stamp)
            .cloned()
    }
    /// Every linked library that is open.
    pub(super) fn editions(&self) -> Vec<Arc<Edition>> {
        let mut open: Vec<_> = self.state.lock().iter().cloned().collect();
        open.extend(self.others.lock().values().cloned());
        open
    }
    pub(super) fn beatport_copy(&self, id: &str) -> Option<LocalCopy> {
        let current = self.state.lock().clone()?;
        let map = current.known.get_or_init(|| {
            current
                .index
                .items
                .values()
                .filter_map(LocalCopy::from_row)
                .map(|(id, state)| (id.to_owned(), state))
                .collect()
        });
        map.get(id).copied()
    }
    pub(crate) fn summary(&self) -> Value {
        self.state
            .lock()
            .as_ref()
            .map_or(Value::Null, |e| e.summary())
    }
    pub(crate) fn clear(&self) {
        self.state.lock().take();
    }
    pub(super) fn by_epoch(&self, epoch: u64) -> Result<Arc<Edition>> {
        self.state
            .lock()
            .clone()
            .filter(|e| e.epoch == epoch)
            .or_else(|| {
                self.others
                    .lock()
                    .values()
                    .find(|e| e.epoch == epoch)
                    .cloned()
            })
            .context("The collection changed. Choose the track again.")
    }
}
impl Desk {
    pub(crate) fn native_index(&self, epoch: u64) -> Result<Arc<Vec<u8>>> {
        self.native.by_epoch(epoch)?.packed()
    }
}

impl Edition {
    /// Transfer the index over the WebView bridge once per edition. A
    /// multi-megabyte uncompressed response can delay cursor reads.
    fn packed(&self) -> Result<Arc<Vec<u8>>> {
        let mut packed = self.packed.lock();
        if packed.is_none() {
            *packed = Some(compressed(&self.index)?);
        }
        Ok(packed.clone().expect("packed above"))
    }
    /// The window asks for it next. Have it ready.
    fn pack(self: &Arc<Self>) {
        let edition = self.clone();
        std::thread::spawn(move || edition.packed().map(drop));
    }
    fn summary(&self) -> Value {
        json!({"epoch":self.epoch,"records":self.index.items.len(),"folders":self.index.folders,
            "lists":self.index.lists.len(),"missing":self.missing,"smart":self.index.smart,"skipped":self.index.skipped_refs})
    }
}
fn compressed(index: &Index) -> Result<Arc<Vec<u8>>> {
    let mut writer = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    #[derive(Serialize)]
    struct Listing<'a> {
        #[serde(flatten)]
        index: &'a Index,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        covers: Vec<&'a str>,
    }
    let covers = index.artwork.keys().map(String::as_str).collect();
    serde_json::to_writer(&mut writer, &Listing { index, covers })?;
    Ok(Arc::new(writer.finish()?))
}
fn overlay(
    index: &Index,
    bindings: &HashMap<String, Binding>,
    file: PathBuf,
    stamp: String,
    missing: usize,
) -> Linked {
    let mut linked = Linked {
        file,
        stamp,
        native: true,
        missing,
        skipped_refs: index.skipped_refs,
        ..Default::default()
    };
    // File identity may be shared by several source rows. Prefer the local
    // row with a provider link, then source key. Keep all distinct cues.
    let mut ordered: Vec<_> = bindings
        .iter()
        .filter_map(|(k, b)| {
            b.enriched
                .as_deref()
                .or_else(|| index.items.get(k))
                .map(|item| (k, b, item))
        })
        .collect();
    ordered.sort_by_key(|(k, _, item)| (!item.fields.contains_key("BeatportID"), *k));
    for (_, b, item) in ordered {
        linked
            .items
            .entry(b.id.to_string())
            .and_modify(|existing| {
                for c in &item.cues {
                    if !existing.cues.iter().any(|old| old.key == c.key) {
                        existing.cues.push(c.clone());
                    }
                }
            })
            .or_insert_with(|| item.clone());
    }
    for list in &index.lists {
        let ids = list
            .ids
            .iter()
            .filter_map(|id| bindings.get(id).map(|b| b.id.to_string()))
            .collect();
        linked.lists.push(List {
            key: list.key.clone(),
            name: list.name.clone(),
            folder: list.folder.clone(),
            ids,
            ..Default::default()
        });
    }
    linked
}
