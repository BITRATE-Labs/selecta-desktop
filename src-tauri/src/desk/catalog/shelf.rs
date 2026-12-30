//! Record playlist changes while the save holds the files lock.
use super::*;
use selecta_desk::lists::{Changes, TREE};
use selecta_room::playlists::row_key;

#[derive(Default)]
pub(in crate::desk) struct Before {
    changed: Vec<(String, Option<Shelf>)>,
    repaired: HashMap<String, Vec<String>>,
    eras: Vec<Era>,
    position: u64,
    layers: Option<Vec<additions::Layer>>,
}

impl Before {
    pub(in crate::desk) fn put_back(mut self, catalog: &mut Catalog) {
        if let Some(layers) = self.layers {
            catalog.additions = layers;
        }
        for list in &mut catalog.playlists {
            if let Some(rows) = self.repaired.remove(&list.key) {
                list.rows = rows;
            }
        }
        for (key, old) in self.changed {
            if let Some(saved) = old {
                catalog.shelf.insert(key, saved);
            } else {
                catalog.shelf.remove(&key);
            }
        }
        // A controller can still change a cue while the file is being
        // written. Preserve the history of any changes after this save.
        if catalog.writer.position() == self.position {
            catalog.eras = self.eras;
        }
    }
}

/// An older editor may have replaced every track ID without preserving
/// row keys. Match copies in their previous order, including retagged files.
fn recover(list: &mut List, prior: Option<&Shelf>, replaced: &HashMap<Id, Id>) {
    if let Some(prior) = prior {
        let mut tracks: HashMap<_, _> = list
            .ids
            .iter()
            .map(|id| (row_key(id, 0), id.clone()))
            .collect();
        for id in replaced.keys() {
            tracks.insert(
                row_key(&id.to_string(), 0),
                sounds::current(replaced, *id).to_string(),
            );
        }
        list.match_rows(prior.keys().filter_map(|key| {
            let first = prior.local_ids.get(key).map_or(key, String::as_str);
            Some((tracks.get(first)?.clone(), key.to_owned()))
        }));
    } else {
        list.number_rows();
    }
}

/// A duplicate or Undo supplies only the notes for rows it added. Stamp
/// them together, even if the row order was already current on disk.
fn record_notes(
    changes: &mut Changes<'_>,
    shelf: &mut Shelf,
    key: &str,
    mut notes: HashMap<String, String>,
    now: u64,
) -> Result<()> {
    let at = changes
        .writer
        .change(&mut shelf.when, key, [], now, changes.eras)?;
    for row in &mut shelf.rows {
        if let Some(note) = notes.remove(&row.key) {
            row.note = note;
            row.dot.clone_from(&at);
        }
    }
    Ok(())
}

fn duplicate_notes(saved: &Shelf, source: Option<&List>) -> HashMap<String, String> {
    let mut notes = HashMap::new();
    let map: HashMap<_, _> = saved
        .rows
        .iter()
        .filter(|r| !r.note.is_empty())
        .map(|r| (&r.key, &r.note))
        .collect();

    // A linked playlist may contain unavailable files. Only the occurrences
    // that become local tracks have a corresponding row in the duplicate.
    if let Some(source) = source {
        let (ids, keys): (Vec<_>, Vec<_>) = source
            .ids
            .iter()
            .zip(&source.rows)
            .filter(|(id, _)| Id::try_from((*id).clone()).is_ok())
            .unzip();
        let mut copy = List {
            ids: ids.into_iter().cloned().collect(),
            ..Default::default()
        };
        copy.number_rows();
        for (old, new) in keys.into_iter().zip(copy.rows) {
            if let Some(text) = map.get(old) {
                notes.insert(new, (*text).clone());
            }
        }
    } else {
        notes.extend(map.into_iter().map(|(k, t)| (k.clone(), t.clone())));
    }
    notes
}

impl Catalog {
    pub(in crate::desk) fn settle(&mut self) -> Result<Before> {
        self.notes.retain(|_, notes| !notes.is_empty());
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        self.settle_at(now)
    }

    fn settle_at(&mut self, now: u64) -> Result<Before> {
        let mut before = Before {
            eras: self.eras.clone(),
            ..Default::default()
        };
        let now = if self.shelf.is_empty() { 1 } else { now };
        let result = self.record_lists(now, &mut before);
        before.position = self.writer.position();
        if let Err(error) = result {
            before.put_back(self);
            self.writer.restart();
            return Err(error);
        }
        Ok(before)
    }

    fn record_lists(&mut self, now: u64, before: &mut Before) -> Result<()> {
        let mut pending = self.list_notes.take();
        let mut changes = Changes {
            writer: &mut self.writer,
            eras: &mut self.eras,
        };
        let mut tree = List {
            key: TREE.into(),
            ..Default::default()
        };
        for list in &mut self.playlists {
            if list.key == "mine-queue" {
                continue;
            }
            tree.rows.push(list.key.clone());
            let old = self.shelf.get(&list.key);
            if list.ids.len() != list.rows.len() || list.rows.iter().any(String::is_empty) {
                before
                    .repaired
                    .insert(list.key.clone(), std::mem::take(&mut list.rows));
                recover(list, old, &self.replaced);
            }
            let private = self.private_lists.contains(&list.key);
            let mut next = changes.local(list, old, private, now)?;

            if let Some((_, notes)) = pending.take_if(|(key, _)| *key == list.key) {
                let shelf = next.get_or_insert_with(|| old.cloned().unwrap_or_default());
                record_notes(&mut changes, shelf, &list.key, notes, now)?;
            }
            if let Some(next) = next {
                let saved = self.shelf.insert(list.key.clone(), next);
                before.changed.push((list.key.clone(), saved));
            }
        }

        self.remove_missing(&tree, now, before)?;
        self.record_order(tree, now, before)?;
        self.settle_layers(now, &mut before.changed, &mut before.layers)
    }

    fn remove_missing(&mut self, tree: &List, now: u64, before: &mut Before) -> Result<()> {
        let mut changes = Changes {
            writer: &mut self.writer,
            eras: &mut self.eras,
        };
        let present: HashSet<_> = tree.rows.iter().collect();
        for (key, saved) in &mut self.shelf {
            if key != TREE
                && !key.contains(':')
                && !saved.gone
                && !saved.folder
                && !present.contains(key)
            {
                let gone = changes.remove(key, saved, now)?;
                before
                    .changed
                    .push((key.clone(), Some(std::mem::replace(saved, gone))));
            }
        }
        Ok(())
    }

    fn record_order(&mut self, mut tree: List, now: u64, before: &mut Before) -> Result<()> {
        let mut changes = Changes {
            writer: &mut self.writer,
            eras: &mut self.eras,
        };
        let old = self.shelf.get(TREE);
        // A remote order may arrive before a later page or contain a
        // playlist too long to travel. Keep its place without showing it.
        if let Some(order) = old
            && order.keys().any(|k| !self.shelf.contains_key(k))
        {
            let prior: Vec<_> = order
                .keys()
                .filter(|k| self.shelf.get(*k).is_none_or(|s| !s.gone && !s.folder))
                .collect();
            let visible: Vec<_> = tree.rows.iter().map(String::as_str).collect();
            tree.rows = selecta_desk::lists::arrange(&visible, &prior)
                .into_iter()
                .map(str::to_owned)
                .collect();
        }
        if (old.is_some() || !tree.rows.is_empty())
            && let Some(next) = changes.local(&tree, old, false, now)?
        {
            before
                .changed
                .push((TREE.into(), self.shelf.insert(TREE.into(), next)));
        }
        Ok(())
    }
}

impl Desk {
    /// Keep the browser's edit and the saved shelf together. A controller
    /// may edit a cue while the file is being written, so only undo this list.
    pub(in crate::desk) fn change_playlists<T>(
        &self,
        edit: impl FnOnce(&mut Catalog) -> Result<T>,
    ) -> Result<T> {
        let _files = self.files.lock();
        let mut data = self.data.lock();
        let c = &mut data.catalog;
        let before = c.settle()?;
        let lists = c.playlists.clone();
        let links = c.selecta_links.clone();
        let labels = c.playlist_references.clone();
        let locked = c.private_lists.clone();
        let unlocked = c.unlocked_tracks.clone();
        let result = edit(c).and_then(|k| {
            self.store_collection(&mut data)?;
            Ok(k)
        });
        if result.is_err() {
            let c = &mut data.catalog;
            c.playlists = lists;
            c.selecta_links = links;
            c.playlist_references = labels;
            c.private_lists = locked;
            c.unlocked_tracks = unlocked;
            c.list_notes = None;
            before.put_back(c);
            self.settle_privacy(&mut data);
        }
        result
    }
}

impl Catalog {
    pub(super) fn row_note(&mut self, v: &Value, native: &rekordbox::Source) -> Result<()> {
        let key: String = field(v, "list")?;
        let row: String = field(v, "row")?;
        let was = v["was"].as_str().context("Missing previous note")?;
        let text: String = field(v, "text")?;
        let linked = self.linked_key(&key);
        if linked.is_some() {
            self.check_source_row(&key, &row, native)?;
        }
        let k = linked.as_ref().unwrap_or(&key);
        let shelf = self
            .shelf
            .get(k)
            .filter(|s| !s.folder && !s.gone && k != TREE);
        let pos = shelf.and_then(|s| s.rows.iter().position(|r| r.key == row));
        ensure!(
            pos.is_some() || linked.is_some(),
            "Playlist row changed. Try again."
        );
        let current = pos.zip(shelf).map_or("", |(i, s)| s.rows[i].note.as_str());
        let note = shared::changed_text(was, text, current)?;
        if current == note {
            return Ok(());
        }
        let shelf = self.shelf.entry(k.clone()).or_default();
        let dot = self
            .writer
            .change(&mut shelf.when, k, [], now_ms(), &mut self.eras)?;
        if let Some(i) = pos {
            shelf.rows[i].dot = dot;
            shelf.rows[i].note = note;
        } else {
            shelf.rows.push(selecta_desk::lists::Row {
                key: row,
                dot,
                note,
                near: None,
            });
        }
        Ok(())
    }

    // Replace one occurrence under the same lock as a drag. A different
    // recording needs its own sync key. Carry the note at that position.
    pub(super) fn substitute_row(&mut self, v: &Value, lib: &Library) -> Result<String> {
        let key: String = field(v, "key")?;
        let row: String = field(v, "row")?;
        let index: usize = field(v, "index")?;
        let id: String = field(v, "id")?;
        let replacement: Id = field(v, "replacement")?;
        ensure!(
            lib.entries.read().contains_key(&replacement) && !self.protected(replacement),
            "Choose an available local track"
        );
        ensure!(!self.is_private(&key), "The playlist is private");
        let list = self
            .playlists
            .iter_mut()
            .find(|l| l.key == key)
            .context("Select a playlist")?;
        ensure!(
            !row.is_empty()
                && list.rows.get(index) == Some(&row)
                && list.ids.get(index) == Some(&id),
            "The playlist changed. Choose the row again"
        );
        let next = replacement.to_string();
        ensure!(
            next != id && (v["allow_duplicates"] == true || !list.ids.contains(&next)),
            "That track is already in the playlist"
        );
        let note = self
            .shelf
            .get(&key)
            .and_then(|s| s.rows.iter().find(|r| r.key == row))
            .map(|r| r.note.clone())
            .filter(|s| !s.is_empty());
        list.ids[index] = next;
        list.rows[index].clear();
        list.number_rows();
        if let Some(note) = note {
            self.list_notes = Some((
                key.clone(),
                HashMap::from([(list.rows[index].clone(), note)]),
            ));
        }
        Ok(key)
    }

    pub(super) fn edit_folder(&mut self, v: &Value) -> Result<String> {
        let create = v["action"] == "folder_new";
        let key = if create {
            format!("mine-{:016x}", rand::random::<u64>())
        } else {
            let key: String = field(v, "key")?;
            ensure!(
                self.shelf.get(&key).is_some_and(|s| s.folder && !s.gone),
                "Select a folder"
            );
            key
        };
        if v["action"] == "folder_delete" {
            let gone = Changes {
                writer: &mut self.writer,
                eras: &mut self.eras,
            }
            .remove(&key, &self.shelf[&key], now_ms())?;
            self.shelf.insert(key.clone(), gone);
        } else {
            let name = v["name"].as_str().unwrap_or_default().trim();
            ensure!(
                !name.is_empty()
                    && name.chars().count() <= 120
                    && !name.chars().any(char::is_control),
                "Enter a folder name of 1 to 120 characters"
            );
            ensure!(
                !self.shelf.iter().any(|(k, s)| *k != key
                    && s.folder
                    && !s.gone
                    && s.name.to_lowercase() == name.to_lowercase()),
                "Enter a unique folder name"
            );
            let folder = self.shelf.entry(key.clone()).or_default();
            if folder.name != name {
                self.writer.change(
                    &mut folder.when,
                    &key,
                    [Part::Name],
                    now_ms(),
                    &mut self.eras,
                )?;
                folder.folder = true;
                folder.name = name.into();
            }
        }
        Ok(key)
    }

    pub(super) fn move_to_folder(&mut self, v: &Value) -> Result<String> {
        let key: String = field(v, "key")?;
        let group: String = field(v, "group")?;
        ensure!(
            group.is_empty() || self.shelf.get(&group).is_some_and(|s| s.folder && !s.gone),
            "Select a folder"
        );
        let list = self
            .playlists
            .iter_mut()
            .find(|l| l.key == key && key != "mine-queue")
            .context("Select a playlist")?;
        list.group = group;
        Ok(key)
    }

    pub(super) fn copy_notes(
        &self,
        v: &Value,
        edit: &selecta_room::playlists::Edit,
        source: Option<&List>,
    ) -> Result<Option<HashMap<String, String>>> {
        use selecta_room::playlists::Edit;

        let notes = match edit {
            Edit::Restore {
                key, keys, rows, ..
            } if v.get("notes").is_some() => {
                let saved: HashMap<String, String> = field(v, "notes")?;
                let prior = self.shelf.get(key).context("Select a playlist")?;
                let mut notes = HashMap::new();
                let kept: HashSet<_> = prior.keys().collect();
                for i in rows {
                    if let Some(k) = keys.get(*i)
                        && !kept.contains(k.as_str())
                        && let Some(note) = saved.get(k)
                    {
                        notes.insert(k.clone(), shared::changed_text(note, note.clone(), note)?);
                    }
                }
                notes
            }
            Edit::Duplicate { key, .. } => {
                let linked = self.linked_key(key);
                let Some(saved) = self.shelf.get(linked.as_ref().unwrap_or(key)) else {
                    return Ok(None);
                };
                duplicate_notes(saved, source)
            }
            _ => return Ok(None),
        };
        Ok((!notes.is_empty()).then_some(notes))
    }

    pub(super) fn merge_lists(&mut self, v: &Value) -> Result<String> {
        use selecta_desk::lists::{arrange, join_lines};
        let key: String = field(v, "key")?;
        let from: String = field(v, "from")?;
        ensure!(
            key != from && key != "mine-queue" && from != "mine-queue",
            "Select two different playlists"
        );
        let other = self
            .playlists
            .iter()
            .find(|l| l.key == from)
            .context("Select a playlist")?;
        let list = self
            .playlists
            .iter()
            .find(|l| l.key == key)
            .context("Select a playlist")?;
        let (a, b) = (&self.shelf[&key], &self.shelf[&from]);
        let keep: HashMap<_, _> = a
            .rows
            .iter()
            .map(|r| (r.key.as_str(), r.note.as_str()))
            .collect();
        // A retagged row keeps its original key. Match keys first, then
        // pair remaining occurrences of the same local recording in order.
        let matched: HashSet<_> = b.keys().collect();
        let mut available = HashMap::<_, Vec<_>>::new();
        for (k, id) in list.rows.iter().zip(&list.ids).rev() {
            if !matched.contains(k.as_str()) {
                available.entry(id).or_default().push(k.as_str());
            }
        }
        let mut notes = HashMap::new();
        let mut files = HashMap::new();
        let mut incoming = Vec::new();
        for (row, id) in b.rows.iter().zip(&other.ids) {
            let mut k = row.key.as_str();
            if !keep.contains_key(k)
                && let Some(prior) = available.get_mut(id).and_then(Vec::pop)
            {
                k = prior;
            }
            let text = keep.get(k).copied().unwrap_or_default();
            let merged = join_lines(text, &row.note);
            if merged != text {
                notes.insert(k.to_owned(), merged);
            }
            files.insert(k, id);
            incoming.push(k);
        }
        files.extend(list.rows.iter().map(String::as_str).zip(&list.ids));
        let current = a.keys().collect::<Vec<_>>();
        let order = if b.when.last.get(&Part::Order) > a.when.last.get(&Part::Order) {
            arrange(&incoming, &current)
        } else {
            arrange(&current, &incoming)
        };
        ensure!(order.len() <= 100_000, "Playlist is full");
        let (rows, ids) = order
            .into_iter()
            .map(|k| (k.to_string(), files[k].clone()))
            .unzip();
        let list = self.playlists.iter_mut().find(|l| l.key == key).unwrap();
        list.rows = rows;
        list.ids = ids;
        self.list_notes = Some((key.clone(), notes));
        self.playlists.retain(|l| l.key != from);
        self.selecta_links.remove(&from);
        if self.private_lists.remove(&from) {
            self.private_lists.insert(key.clone());
        }
        Ok(key)
    }
}

#[cfg(test)]
mod tests;

/// In-memory saves, independent clocks and a link that may stop after any
/// record. The catalog, row edits, writer, merge and rollback are the app's.
#[cfg(test)]
mod simulation;
