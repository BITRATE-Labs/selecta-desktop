//! The native browser index is replaceable. Only files the DJ uses acquire
//! audio identities in the local collection. Nothing here can start playback.
mod connect;
mod resolve;
#[cfg(test)]
mod tests;
use super::*;
use crate::exchange::snapshot::{self, Index};
use std::sync::Arc;

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Binding {
    pub id: Id,
    stamp: String,
}
pub(crate) struct Edition {
    pub epoch: u64,
    pub file: PathBuf,
    pub stamp: String,
    pub index: Index,
    pub references: exchange::beatport::matching::References,
    pub missing: usize,
    pub buffer: Arc<Vec<u8>>,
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
    pub(super) state: Mutex<Option<Arc<Edition>>>,
    next: AtomicU64,
    pub resolving: Mutex<()>,
    pub pending: Mutex<[Option<u64>; DECKS]>,
    scans: Mutex<VecDeque<resolve::Scan>>,
}
impl Source {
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
        self.state.lock().as_ref().map_or(Value::Null, |e| {
            json!({
                "epoch":e.epoch,"records":e.index.items.len(),"folders":e.index.folders,
                "lists":e.index.lists.len(),"missing":e.missing,"smart":e.index.smart
            })
        })
    }
    pub(crate) fn clear(&self) {
        self.state.lock().take();
    }
    pub(super) fn by_epoch(&self, epoch: u64) -> Result<Arc<Edition>> {
        self.state
            .lock()
            .clone()
            .filter(|e| e.epoch == epoch)
            .context("The collection changed. Choose the track again.")
    }
}
impl Desk {
    pub(crate) fn native_index(&self, epoch: u64) -> Result<Arc<Vec<u8>>> {
        Ok(self.native.by_epoch(epoch)?.buffer.clone())
    }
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
        .filter_map(|(k, b)| index.items.get(k).map(|item| (k, b, item)))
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
        });
    }
    linked
}
