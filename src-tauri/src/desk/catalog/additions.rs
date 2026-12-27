//! Locally placed tracks never change the source playlist or its import cache.
use super::*;
use selecta_desk::lists::{Neighbor, Row};

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Layer {
    key: String,
    source: Option<PathBuf>,
    revision: String,
    rows: Vec<Addition>,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Addition {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    key: String,
    id: Id,
    near: Option<Neighbor>,
}

#[derive(Deserialize)]
struct Request {
    key: String,
    source: Option<PathBuf>,
    stamp: Option<String>,
    revision: Option<String>,
    rows: Vec<Addition>,
}

fn number(rows: &mut [Addition]) {
    let mut list = List {
        ids: rows.iter().map(|r| r.id.to_string()).collect(),
        rows: rows.iter().map(|r| r.key.clone()).collect(),
        ..Default::default()
    };
    list.number_rows();
    for (item, k) in rows.iter_mut().zip(list.rows) {
        item.key = k;
    }
}

/// Number repeated source rows before deciding which files can be opened.
fn source_positions<'a>(
    list: &List,
    layer: Option<&'a Layer>,
) -> (Vec<String>, HashMap<usize, Vec<&'a Addition>>) {
    let mut occurrences = HashMap::<&str, Vec<usize>>::new();
    let mut keys = Vec::with_capacity(list.ids.len());
    for (i, raw) in list.ids.iter().enumerate() {
        let places = occurrences.entry(raw).or_default();
        keys.push(format!("{raw}#{}", places.len()));
        places.push(i);
    }
    let mut gaps = HashMap::<usize, Vec<&Addition>>::new();
    for row in layer.into_iter().flat_map(|l| &l.rows) {
        let gap = row
            .near
            .as_ref()
            .and_then(|n| {
                let pos = occurrences.get(n.row.as_str())?.get(n.nth)?;
                Some(pos + usize::from(n.after))
            })
            .unwrap_or(list.ids.len());
        gaps.entry(gap).or_default().push(row);
    }
    (keys, gaps)
}

impl Catalog {
    /// The source path is only for local edition checks. Across computers a
    /// linked list is identified by its program and that program's list key.
    pub(in crate::desk) fn linked_key(&self, key: &str) -> Option<String> {
        let (link, _) = self.source_list(key)?;
        let provider = self
            .collections
            .iter()
            .find(|(_, s)| std::ptr::eq(&s.link, link))
            .map_or_else(
                || "rekordbox".into(),
                |(k, _)| format!("{k:?}").to_lowercase(),
            );
        Some(format!("{provider}:{key}"))
    }

    pub(super) fn check_source_row(
        &self,
        key: &str,
        row: &str,
        native: &rekordbox::Source,
    ) -> Result<()> {
        let (source, _) = self
            .source_list(key)
            .context("Playlist changed. Try again.")?;
        if self.additions.iter().any(|l| {
            l.key == key
                && l.source.as_ref() == Some(&source.file)
                && l.rows.iter().any(|r| !r.key.is_empty() && r.key == row)
        }) {
            return Ok(());
        }
        let (raw, n) = row.rsplit_once('#').context("Select a row")?;
        let nth = n.parse::<usize>()?;
        let edition = native.originals(source);
        let lists = edition.as_ref().map_or(&source.lists, |e| &e.index.lists);
        ensure!(
            lists.iter().find(|l| l.key == key).is_some_and(|list| list
                .ids
                .iter()
                .filter(|s| *s == raw)
                .nth(nth)
                .is_some()),
            "Playlist row changed. Try again."
        );
        Ok(())
    }

    /// Bind a received layer to this computer's own edition. No source file,
    /// binding or import cache is changed, even if the edition is offline.
    pub(in crate::desk) fn apply_layer(&mut self, key: &str) {
        let Some((_, raw)) = key.split_once(':') else {
            return;
        };
        if self.linked_key(raw).as_deref() != Some(key) {
            return;
        }
        let source = self.source_list(raw).map(|(s, _)| s.file.clone());
        let saved = &self.shelf[key];
        let rows: Vec<_> = saved
            .rows
            .iter()
            .filter_map(|r| {
                Some(Addition {
                    id: Id::try_from(saved.added.get(&r.key)?.clone()).ok()?,
                    key: r.key.clone(),
                    near: r.near.clone(),
                })
            })
            .collect();
        let position = self
            .additions
            .iter()
            .position(|l| l.source == source && l.key == raw);
        if let Some(i) = position {
            if self.additions[i].rows == rows {
                return;
            }
            self.additions.remove(i);
        }
        if !rows.is_empty() {
            self.additions.push(Layer {
                key: raw.into(),
                source,
                revision: format!("{:016x}", rand::random::<u64>()),
                rows,
            });
        }
    }

    pub(super) fn settle_layers(
        &mut self,
        now: u64,
        changed: &mut Vec<(String, Option<Shelf>)>,
        before: &mut Option<Vec<Layer>>,
    ) -> Result<()> {
        let mut present = HashSet::new();
        for i in 0..self.additions.len() {
            let layer = &self.additions[i];
            let Some(source) = &layer.source else {
                continue;
            };
            let Some(key) = self.linked_key(&layer.key) else {
                continue;
            };
            if self
                .source_list(&layer.key)
                .is_none_or(|(s, _)| s.file != *source)
            {
                continue;
            }
            present.insert(key.clone());
            if layer.rows.iter().any(|r| r.key.is_empty()) {
                before.get_or_insert_with(|| self.additions.clone());
                number(&mut self.additions[i].rows);
            }
            if let Some(next) = self.settle_layer(i, &key, now)? {
                changed.push((key.clone(), self.shelf.insert(key, next)));
            }
        }
        let waiting: Vec<_> = self
            .shelf
            .iter()
            .filter(|(key, s)| !s.added.is_empty() && !present.contains(*key))
            .map(|(k, _)| k.clone())
            .collect();
        for key in waiting {
            before.get_or_insert_with(|| self.additions.clone());
            self.apply_layer(&key);
        }
        Ok(())
    }

    /// A new recording at the same anchor keeps the original note and
    /// order. Stamp edits that change the rows, their places or their order.
    fn settle_layer(&mut self, i: usize, key: &str, now: u64) -> Result<Option<Shelf>> {
        let layer = &self.additions[i];
        let mut next = self.shelf.get(key).cloned().unwrap_or_default();
        let mut old: HashMap<_, _> = std::mem::take(&mut next.rows)
            .into_iter()
            .enumerate()
            .map(|(i, r)| (r.key.clone(), (i, r)))
            .collect();
        let moved = !layer
            .rows
            .iter()
            .filter_map(|r| old.get(&r.key).map(|(i, _)| *i))
            .is_sorted();
        let mut edits = Vec::new();
        for r in &layer.rows {
            let mut row = old.remove(&r.key).map_or_else(
                || Row {
                    key: r.key.clone(),
                    ..Default::default()
                },
                |(_, r)| r,
            );
            if row.dot.0 == 0 || row.near != r.near {
                row.near.clone_from(&r.near);
                edits.push(next.rows.len());
            }
            next.rows.push(row);
        }
        let removed = old.keys().any(|k| !k.contains('#'));
        let mut kept: Vec<_> = old
            .into_values()
            .filter(|(_, r)| r.key.contains('#'))
            .collect();
        kept.sort_by_key(|(i, _)| *i);
        next.rows.extend(kept.into_iter().map(|(_, r)| r));
        let added = layer
            .rows
            .iter()
            .map(|r| (r.key.clone(), r.id.to_string()))
            .collect();
        if moved || removed || !edits.is_empty() {
            let dot = self.writer.change(
                &mut next.when,
                key,
                moved.then_some(Part::Order),
                now,
                &mut self.eras,
            )?;
            for i in edits {
                next.rows[i].dot.clone_from(&dot)
            }
        } else if next.added == added {
            return Ok(None);
        }
        next.added = added;
        Ok(Some(next))
    }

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
    /// tracks, unless `unresolved` keeps their keys. A database row can share
    /// its exact file with another row.
    pub(super) fn copy_including_additions(
        &self,
        key: &str,
        originals: &[List],
        unresolved: bool,
    ) -> Option<List> {
        let (source, ids_by_key) = self.source_list(key)?;
        let layer = self
            .additions
            .iter()
            .find(|l| l.key == key && l.source.as_ref() == Some(&source.file));
        if layer.is_none() && (unresolved || !self.shelf.contains_key(&self.linked_key(key)?)) {
            return None;
        }
        let list = originals.iter().find(|l| l.key == key)?;
        let (keys, mut gaps) = source_positions(list, layer);
        let resolve = |raw: &String| {
            if !source.native {
                return Some(raw.clone());
            }
            ids_by_key
                .get(raw)
                .map(|binding| binding.id.to_string())
                .or_else(|| unresolved.then(|| raw.clone()))
        };
        let mut ids = Vec::with_capacity(list.ids.len() + layer.map_or(0, |l| l.rows.len()));
        let mut rows = Vec::with_capacity(ids.capacity());
        // The final gap holds additions placed after the last source row.
        for (i, original) in list
            .ids
            .iter()
            .zip(keys)
            .map(Some)
            .chain([None])
            .enumerate()
        {
            if let Some(added) = gaps.remove(&i) {
                for row in added {
                    ids.push(row.id.to_string());
                    rows.push(row.key.clone());
                }
            }
            if let Some((raw, key)) = original
                && let Some(id) = resolve(raw)
            {
                ids.push(id);
                rows.push(key);
            }
        }
        Some(List {
            key: key.to_string(),
            ids,
            rows,
            ..List::default()
        })
    }

    fn with_additions(&self, change: Request, practice: bool, lib: &Library) -> Result<Vec<Layer>> {
        let Request {
            key,
            source,
            stamp,
            revision,
            mut rows,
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
        let known_keys: HashMap<_, _> = old
            .iter()
            .flat_map(|l| &l.rows)
            .map(|r| (&r.key, r.id))
            .collect();
        for row in &rows {
            ensure!(
                row.key.is_empty() || known_keys.get(&row.key) == Some(&row.id),
                "Playlist row changed. Try again."
            );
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
        if !rows.is_empty() || source.is_some() {
            number(&mut rows);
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
