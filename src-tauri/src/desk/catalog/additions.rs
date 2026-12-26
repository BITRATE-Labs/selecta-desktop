//! Locally placed tracks never change the source playlist or its import cache.
use super::*;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Layer {
    key: String,
    source: Option<PathBuf>,
    revision: String,
    rows: Vec<Addition>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Addition {
    id: Id,
    near: Option<Neighbor>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Neighbor {
    row: String,
    nth: usize,
    after: bool,
}

#[derive(Deserialize)]
struct Request {
    key: String,
    source: Option<PathBuf>,
    stamp: Option<String>,
    revision: Option<String>,
    rows: Vec<Addition>,
}

impl Catalog {
    pub(super) fn added_tracks(&self) -> impl Iterator<Item = (&str, Id)> {
        self.additions
            .iter()
            .flat_map(|layer| layer.rows.iter().map(|row| (layer.key.as_str(), row.id)))
    }

    /// Point added rows at the new version of a file.
    pub(super) fn move_additions(&mut self, old: Id, new: Id) -> bool {
        let mut moved = false;
        for row in self.additions.iter_mut().flat_map(|l| &mut l.rows) {
            if row.id == old {
                row.id = new;
                moved = true;
            }
        }
        moved
    }

    /// A saved XML collection can still list a Mac's leftover files. A native
    /// library drops them each time it opens.
    pub(in crate::desk) fn drop_leftovers(&mut self) {
        let Some(link) = self.linked.as_mut().filter(|l| !l.native) else {
            return;
        };
        let dropped = exchange::leftovers::drop_from(&mut link.items, &mut link.lists);
        if dropped.ids.is_empty() {
            return;
        }
        link.missing = link.items.values().filter(|i| !i.issue.is_empty()).count();
        let file = link.file.clone();
        self.keep_places(&file, &dropped);
    }

    /// An added row beside a dropped one stays where it was, now beside the
    /// nearest row that is left.
    pub(super) fn keep_places(&mut self, file: &Path, dropped: &exchange::leftovers::Dropped) {
        for list in &dropped.lists {
            let Some(layer) = self
                .additions
                .iter_mut()
                .find(|l| l.key == list.key && l.source.as_deref() == Some(file))
            else {
                continue;
            };
            let ids = &list.ids;
            let beside = |i: usize, after| Neighbor {
                row: ids[i].clone(),
                nth: ids[..i].iter().filter(|id| **id == ids[i]).count(),
                after,
            };
            let left = |i: &usize| !dropped.ids.contains(&ids[*i]);
            for row in &mut layer.rows {
                let Some(near) = row.near.as_ref().filter(|n| dropped.ids.contains(&n.row)) else {
                    continue;
                };
                let mut same = (0..ids.len()).filter(|i| ids[*i] == near.row);
                let Some(at) = same.nth(near.nth) else {
                    continue;
                };
                let gap = at + usize::from(near.after);
                row.near = (0..gap)
                    .rev()
                    .find(left)
                    .map(|i| beside(i, true))
                    .or_else(|| (gap..ids.len()).find(left).map(|i| beside(i, false)));
            }
        }
    }

    /// Only a deliberate independent copy needs to materialize all the rows.
    /// Resolve positions against the original keys before skipping unavailable
    /// tracks. A database row can share its exact file with another row.
    pub(super) fn copy_including_additions(&self, key: &str, originals: &[List]) -> Option<List> {
        let (source, ids_by_key) = self.source_list(key)?;
        let layer = self
            .additions
            .iter()
            .find(|l| l.key == key && l.source.as_ref() == Some(&source.file))?;
        let list = originals.iter().find(|l| l.key == key)?;
        let mut occurrences = HashMap::<&str, Vec<usize>>::new();
        for (i, raw) in list.ids.iter().enumerate() {
            occurrences.entry(raw).or_default().push(i);
        }
        let mut gaps = HashMap::<usize, Vec<Id>>::new();
        for row in &layer.rows {
            let gap = row
                .near
                .as_ref()
                .and_then(|n| {
                    let pos = occurrences.get(n.row.as_str())?.get(n.nth)?;
                    Some(pos + usize::from(n.after))
                })
                .unwrap_or(list.ids.len());
            gaps.entry(gap).or_default().push(row.id);
        }
        let mut ids = Vec::with_capacity(list.ids.len() + layer.rows.len());
        for i in 0..=list.ids.len() {
            if let Some(rows) = gaps.remove(&i) {
                ids.extend(rows.into_iter().map(|id| id.to_string()));
            }
            if let Some(raw) = list.ids.get(i) {
                if !source.native {
                    ids.push(raw.clone());
                } else if let Some(binding) = ids_by_key.get(raw) {
                    ids.push(binding.id.to_string());
                }
            }
        }
        Some(List {
            key: key.to_string(),
            ids,
            ..List::default()
        })
    }

    fn with_additions(&self, change: Request, practice: bool, lib: &Library) -> Result<Vec<Layer>> {
        let Request {
            key,
            source,
            stamp,
            revision,
            rows,
        } = change;
        let target = if let Some(file) = &source {
            self.sources().any(|link| {
                link.file == *file
                    && Some(&link.stamp) == stamp.as_ref()
                    && link.lists.iter().any(|list| list.key == key)
            })
        } else {
            (practice && key.starts_with("practice-"))
                || self.beatport.sets.values().any(|list| list.key == key)
        };
        ensure!(target, "The playlist changed. Reopen it and try again.");
        let mut next = self.additions.clone();
        let index = next.iter().position(|l| l.key == key && l.source == source);
        let old = index.map(|i| next.remove(i));
        ensure!(
            old.as_ref().map(|l| &l.revision) == revision.as_ref(),
            "The playlist changed. Drop the track again."
        );
        // An offline addition must never prevent removal of another row.
        let mut known = old
            .iter()
            .flat_map(|l| &l.rows)
            .map(|row| row.id)
            .collect::<std::collections::HashSet<_>>();
        ensure!(rows.len() <= 100_000, "Playlist is full");
        for row in &rows {
            if known.insert(row.id) {
                lib.lookup(row.id)?;
            }
            if let Some(near) = &row.near {
                ensure!(
                    !near.row.is_empty() && near.row.len() <= 1024,
                    "Invalid playlist position"
                );
            }
        }
        if !rows.is_empty() {
            next.push(Layer {
                key,
                source,
                revision: format!("{:016x}", rand::random::<u64>()),
                rows,
            });
        }
        Ok(next)
    }
}

impl Desk {
    pub(super) fn edit_additions(&self, v: &Value) -> Result<Value> {
        let request = serde_json::from_value(v.clone())?;
        {
            let _serialize = self.files.lock();
            let mut data = self.data.lock();
            let next =
                data.catalog
                    .with_additions(request, !self.practice_ids.is_empty(), &self.lib)?;
            let before = std::mem::replace(&mut data.catalog.additions, next);
            if let Err(err) = self.store_collection(&mut data) {
                data.catalog.additions = before;
                return Err(err);
            }
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.clear_previews();
        Ok(Value::Null)
    }
}
