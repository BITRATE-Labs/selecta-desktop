//! An empty or removed list still occupies a position in the exchange.
use super::*;
pub(super) fn newest(catalog: &Catalog) -> u64 {
    catalog
        .shelf
        .values()
        .map(|list| list.when.here)
        .max()
        .unwrap_or_default()
}

use selecta_desk::{
    lists::{Changes, Neighbor, Row as SavedRow, Shelf, TREE, arrange},
    written::{Dot, Part as Field, When},
};
use selecta_room::playlists::List;

const LEGACY_ROWS: usize = 5000;
pub(super) const SINGLE: usize = 2 * PAGE_BYTES - 4096;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SentList {
    pub key: String,
    pub when: When,
    pub gone: bool,
    pub folder: bool,
    pub name: String,
    pub group: String,
    pub private: bool,
    pub rows: Vec<SentRow>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SentRow {
    pub key: String,
    pub dot: Dot,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub track: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub sound: String,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub label: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub near: Option<Neighbor>,
}

fn hex_key(key: &str) -> bool {
    key.len() == 16
        && key
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
fn native(key: &str) -> bool {
    key.strip_prefix("mine-").is_some_and(hex_key)
}
fn reference(id: &str) -> bool {
    let Some(n) = id
        .strip_prefix("ref:beatport:")
        .or_else(|| id.strip_prefix("ref:soundcloud:"))
    else {
        return false;
    };
    (1..=19).contains(&n.len()) && !n.starts_with('0') && n.bytes().all(|b| b.is_ascii_digit())
}
fn source_id(s: &str) -> bool {
    notes::valid_key(s) && !s.contains(['\\', '/'])
}
fn linked(key: &str) -> bool {
    source_id(key)
        && key.split_once(':').is_some_and(|(provider, k)| {
            !k.is_empty()
                && matches!(
                    provider,
                    "rekordbox"
                        | "serato"
                        | "virtualdj"
                        | "traktor"
                        | "engine"
                        | "usb"
                        | "mixxx"
                        | "djay"
                        | "itunes"
                        | "musicbee"
                        | "mediamonkey"
                )
        })
}
fn valid_label(key: &str, value: &str) -> bool {
    matches!(key, "title" | "artist" | "bpm" | "key" | "seconds")
        && sharing::catalogue::label(value, 160) == value
}

impl SentRow {
    fn bare(&self) -> bool {
        self.track.is_empty()
            && self.sound.is_empty()
            && self.label.is_empty()
            && self.near.is_none()
    }

    fn in_tree(&self) -> bool {
        native(&self.key) && self.bare() && self.note.is_empty() && self.dot == Dot::default()
    }

    fn in_playlist(&self, when: &When, overlay: bool) -> bool {
        if !notes::valid_dot(&self.dot)
            || !when.has_seen(&self.dot)
            || !notes::valid_text(&self.note)
        {
            return false;
        }
        // A note on a source row travels by occurrence alone.
        if overlay && self.key.contains('#') {
            return self.bare()
                && source_id(&self.key)
                && self
                    .key
                    .rsplit_once('#')
                    .is_some_and(|(k, n)| !k.is_empty() && n.parse::<usize>().is_ok());
        }
        self.file(overlay)
    }

    fn file(&self, overlay: bool) -> bool {
        hex_key(&self.key)
            && self
                .near
                .as_ref()
                .is_none_or(|n| overlay && source_id(&n.row))
            && (whole(&self.track).is_some()
                || (!overlay && (reference(&self.track) || self.track.is_empty())))
            && (self.sound.is_empty() || source_id(&self.sound))
            && self.label.iter().all(|(k, v)| valid_label(k, v))
    }
}

impl SentList {
    fn history(&self, tree: bool) -> bool {
        let w = &self.when;
        w.was.is_none()
            && w.here > 0
            && (notes::valid_when(w) || (tree && w.seen.is_empty() && w.last.is_empty()))
            && w.last.keys().all(|p| {
                matches!(p, Field::Order)
                    || (!tree && matches!(p, Field::Name | Field::Folder | Field::Private))
            })
    }

    fn description(&self, named: bool) -> bool {
        if self.gone || !named {
            let empty = self.name.is_empty() && self.group.is_empty() && !self.private;
            return empty
                && if self.gone {
                    named && self.rows.is_empty()
                } else {
                    !self.folder
                };
        }
        if self.name.trim().is_empty()
            || self.name.chars().count() > 120
            || self.name.chars().any(char::is_control)
        {
            return false;
        }
        self.contents()
    }

    fn contents(&self) -> bool {
        if self.folder {
            return self.group.is_empty() && self.rows.is_empty() && !self.private;
        }
        self.group.is_empty() || (native(&self.group) && self.group != self.key)
    }

    fn valid(&self) -> bool {
        let tree = self.key == TREE;
        let overlay = linked(&self.key);
        let named = native(&self.key);
        if !(tree || named || overlay)
            || self.rows.len() > MAX_ROWS
            || !self.history(tree)
            || !self.description(named)
        {
            return false;
        }
        let mut seen = HashSet::new();
        self.rows.iter().all(|r| {
            seen.insert(&r.key)
                && if tree {
                    r.in_tree()
                } else {
                    r.in_playlist(&self.when, overlay)
                }
        })
    }
}

pub(super) fn validate(items: &[SentList]) -> Result<()> {
    let mut keys = HashSet::new();
    ensure!(
        items.iter().all(|l| keys.insert(&l.key) && l.valid()),
        "Invalid playlist changes"
    );
    Ok(())
}

fn describe(desk: &Desk, c: &Catalog, id: &str) -> (String, HashMap<String, String>) {
    let track = whole(id);
    let mut sound = track.and_then(|id| desk.sound(id)).unwrap_or_default();
    let mut fields = HashMap::new();
    let mut add = |key: &str, s: &str| {
        let clean = sharing::catalogue::label(s, 160);
        if !clean.is_empty() {
            fields.insert(key.to_owned(), clean);
        }
    };
    if let Some(entry) = track.and_then(|id| desk.lib.lookup(id).ok()) {
        add("title", &entry.title);
        add("artist", &entry.artist);
        add("key", &entry.key);
        if entry.tagged {
            add("bpm", &entry.marks.bpm.to_string());
        }
        if let Some(seconds) = entry.meta.get("TotalTime") {
            add("seconds", seconds);
        }
    } else if let Some(label) = c.playlist_references.get(id) {
        for k in ["title", "artist", "key", "bpm", "seconds"] {
            if let Some(v) = label.get(k) {
                add(k, v)
            }
        }
        if let Some(s) = label.get("sound") {
            sound.clone_from(s)
        }
    }
    (sound, fields)
}

/// The snapshot has no local paths, origins or transient file bindings.
pub(super) fn sent(desk: &Desk, c: &Catalog, key: &str, full: bool) -> Option<SentList> {
    let s = c.shelf.get(key)?;
    let max = if full { MAX_ROWS } else { LEGACY_ROWS };
    if s.rows.len() > max || s.rows.iter().map(|row| row.note.len()).sum::<usize>() > MAX_LIST {
        return None;
    }
    let list = c.playlists.iter().find(|l| l.key == key);
    let rows = s
        .rows
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let mut out = SentRow {
                key: r.key.clone(),
                dot: r.dot.clone(),
                note: r.note.clone(),
                near: r.near.clone(),
                ..Default::default()
            };
            if let Some(id) = list
                .and_then(|l| l.ids.get(i))
                .or_else(|| s.added.get(&r.key))
            {
                (out.sound, out.label) = describe(desk, c, id);
                if whole(id).is_some() || reference(id) {
                    out.track = id.clone()
                }
            }
            out
        })
        .collect();
    let item = SentList {
        key: key.into(),
        when: s.when.clone(),
        gone: s.gone,
        folder: s.folder,
        name: s.name.clone(),
        group: s.group.clone(),
        private: s.private,
        rows,
    };
    Some(item)
}

/// Keep oversized annotations and labels from allocating an unbounded frame.
/// The writer also gives us the exact bytes to send if this revision spans pages.
struct Encoded(Vec<u8>);
impl std::io::Write for Encoded {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > MAX_LIST - self.0.len() {
            return Err(std::io::Error::other("Playlist too large"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl SentList {
    pub(super) fn encode(&self, full: bool) -> Option<Vec<u8>> {
        if !self.valid() {
            return None;
        }
        let mut encoded = Encoded(Vec::new());
        serde_json::to_writer(&mut encoded, self).ok()?;
        (full || encoded.0.len() <= SINGLE).then_some(encoded.0)
    }
}

#[cfg(test)]
fn page(desk: &Desk, data: &Data, after: u64) -> Vec<SentList> {
    let c = &data.catalog;
    let mut pending: Vec<_> = c
        .shelf
        .iter()
        .filter(|(_, s)| s.when.here > after)
        .filter_map(|(key, _)| sent(desk, c, key, false))
        .filter(|item| item.encode(false).is_some())
        .collect();
    pending.sort_by_key(|s| s.when.here);
    pending
}

pub(super) fn counts(desk: &Desk, data: &Data) -> (usize, Vec<String>) {
    let c = &data.catalog;
    let entries = desk.lib.entries.read();
    let waiting = c
        .playlists
        .iter()
        .filter(|l| l.key != "mine-queue")
        .flat_map(|l| &l.ids)
        .chain(c.shelf.values().flat_map(|s| s.added.values()))
        .filter(|id| {
            id.starts_with("pc:")
                || id.starts_with("waiting:")
                || whole(id).is_some_and(|x| !entries.contains_key(&x))
        })
        .count();
    drop(entries);
    let long = c
        .shelf
        .iter()
        .filter(|(k, s)| {
            // Five 160-character labels, keys and dots fit in 8 KiB per row.
            // Only measure the wire form when a full list might not fit.
            let limit = 8192 * (1 + s.rows.len())
                + 1024 * s.when.seen.len()
                + s.rows.iter().map(|r| 2 * r.note.len()).sum::<usize>();
            s.rows.len() > MAX_ROWS
                || (limit > MAX_LIST
                    && sent(desk, c, k, true)
                        .and_then(|item| item.encode(true))
                        .is_none())
        })
        .map(|(k, s)| {
            if !s.name.is_empty() {
                return s.name.clone();
            }
            let raw = k.split_once(':').map_or(k.as_str(), |(_, r)| r);
            c.sources()
                .flat_map(|source| &source.lists)
                .find(|l| l.key == raw)
                .map_or_else(|| k.clone(), |l| l.name.clone())
        })
        .collect();
    (waiting, long)
}

pub(super) fn omit_local(desk: &Desk, listing: &mut Listing) {
    let own: HashSet<_> = desk
        .data
        .lock()
        .catalog
        .playlists
        .iter()
        .map(|l| sharing::wire_key(&l.key))
        .collect();
    listing.lists.retain(|l| !own.contains(&l.key));
}

/// Prefer an existing local file. Unresolved native rows do not share the
/// computer-specific source key that is being resolved on their sender.
fn file_for(desk: &Desk, data: &Data, old: Option<&String>, sent: &SentRow) -> String {
    if let Some(id) = old {
        if reference(id) || id.starts_with("pc:") {
            return id.clone();
        }
        if let Some(here) = notes::local(desk, data, id, "") {
            return here.to_string();
        }
    }
    if let Some(here) = notes::local(desk, data, &sent.track, &sent.sound) {
        return here.to_string();
    }
    if sent.track.is_empty() {
        return old
            .cloned()
            .unwrap_or_else(|| format!("waiting:{}", sent.key));
    }
    sent.track.clone()
}

fn join(c: &mut Catalog, key: &str, peer: &str, incoming: Shelf) -> Result<(Shelf, bool)> {
    let local = c.shelf.get(key);
    let changed = local.is_none_or(|old| !old.same_content(&incoming));
    let next = if let Some(old) = local {
        Changes {
            writer: &mut c.writer,
            eras: &mut c.eras,
        }
        .join(key, old, &incoming)?
    } else {
        let mut first = incoming;
        first.from = peer.to_owned();
        c.writer.stamp(&mut first.when, 0, &mut c.eras)?;
        first
    };
    Ok((next, changed))
}

// File identities are local, separate from the replicated order and notes.
fn receive_rows(
    desk: &Desk,
    data: &mut Data,
    files: &mut HashMap<String, String>,
    overlay: bool,
    rows: Vec<SentRow>,
) -> bool {
    let mut metadata = false;
    for mut row in rows {
        if overlay && row.key.contains('#') {
            continue;
        }
        let previous = files.get(&row.key);
        let id = file_for(desk, data, previous, &row);
        metadata |= previous.is_none_or(|x| *x != id);
        if (id == row.track || id.starts_with("waiting:"))
            && whole(&id).is_none_or(|id| !desk.lib.entries.read().contains_key(&id))
        {
            if whole(&id).is_some() {
                row.label.insert("from".into(), "pc:*".into());
                if !row.sound.is_empty() {
                    row.label.insert("sound".into(), row.sound);
                }
            }
            data.catalog
                .playlist_references
                .entry(id.clone())
                .or_insert(row.label);
        }
        files.insert(row.key, id);
    }
    metadata
}

fn install(
    c: &mut Catalog,
    key: String,
    mut next: Shelf,
    mut files: HashMap<String, String>,
    old: Option<usize>,
) -> Result<()> {
    let mut list = List {
        key: key.clone(),
        name: next.name.clone(),
        group: next.group.clone(),
        ..Default::default()
    };
    for row in &next.rows {
        list.ids
            .push(files.remove(&row.key).context("Missing playlist track")?);
        list.rows.push(row.key.clone());
    }
    next.bind(&list);
    if next.private {
        c.private_lists.insert(key.clone());
    } else {
        c.private_lists.remove(&key);
    }
    if let Some(i) = old {
        c.playlists[i] = list;
    } else {
        c.playlists.push(list);
    }
    c.shelf.insert(key, next);
    Ok(())
}

fn receive(desk: &Desk, data: &mut Data, peer: &str, item: SentList) -> Result<bool> {
    let key = item.key;
    let overlay = linked(&key);
    let incoming = Shelf {
        when: item.when,
        gone: item.gone,
        folder: item.folder,
        private: item.private,
        name: item.name,
        group: item.group,
        rows: item
            .rows
            .iter()
            .map(|r| SavedRow {
                key: r.key.clone(),
                dot: r.dot.clone(),
                note: r.note.clone(),
                near: r.near.clone(),
            })
            .collect(),
        ..Default::default()
    };
    let c = &mut data.catalog;
    let (mut next, mut changed) = join(c, &key, peer, incoming)?;
    if next.gone || next.folder || key == TREE {
        if changed {
            if next.gone {
                c.playlists.retain(|l| l.key != key);
                c.private_lists.remove(&key);
                c.forget_playlist_source(&key);
            }
            next.from.clear();
            c.shelf.insert(key, next);
        }
        return Ok(changed);
    }
    let old = c.playlists.iter().position(|l| l.key == key);
    let mut files: HashMap<_, _> = old
        .into_iter()
        .flat_map(|i| {
            let l = &c.playlists[i];
            l.rows.iter().cloned().zip(l.ids.iter().cloned())
        })
        .collect();
    if let Some(s) = c.shelf.get(&key) {
        files.extend(s.added.clone());
    }
    let metadata = receive_rows(desk, data, &mut files, overlay, item.rows);
    if !changed && !metadata {
        return Ok(false);
    }
    let c = &mut data.catalog;
    if !changed {
        c.writer.stamp(&mut next.when, 0, &mut c.eras)?;
        changed = true;
    }
    if overlay {
        next.added = next
            .rows
            .iter()
            .filter_map(|r| Some((r.key.clone(), files.remove(&r.key)?)))
            .collect();
        c.shelf.insert(key.clone(), next);
        c.apply_layer(&key);
    } else {
        install(c, key, next, files, old)?;
    }
    Ok(changed)
}

fn tidy(c: &mut Catalog) -> Result<()> {
    let mut sorted: Vec<_> = c
        .playlists
        .iter()
        .filter(|l| l.key != "mine-queue")
        .collect();
    sorted.sort_by_key(|l| &l.key);
    let mut by_contents = HashMap::new();
    let mut duplicates = Vec::new();
    let mut visible = Vec::new();
    for l in sorted {
        let first = by_contents.entry((&l.name, &l.ids)).or_insert(&l.key);
        if **first == l.key {
            visible.push(l.key.clone())
        } else {
            duplicates.push(((*first).clone(), l.key.clone()))
        }
    }
    for (keep, remove) in duplicates {
        let other = c
            .shelf
            .remove(&remove)
            .context("Missing duplicate playlist")?;
        let saved = c.shelf.get_mut(&keep).context("Missing playlist")?;
        let mut changes = Changes {
            writer: &mut c.writer,
            eras: &mut c.eras,
        };
        changes.combine(&keep, saved, &other)?;
        if saved.private {
            c.private_lists.insert(keep);
        }
        c.private_lists.remove(&remove);
        c.shelf
            .insert(remove.clone(), changes.remove(&remove, &other, 0)?);
        c.forget_playlist_source(&remove);
    }
    let pending: HashSet<_> = c
        .shelf
        .get(TREE)
        .into_iter()
        .flat_map(Shelf::keys)
        .filter(|k| !c.shelf.contains_key(*k))
        .map(str::to_owned)
        .collect();
    let tree = c.shelf.entry(TREE.into()).or_default();
    let keys: Vec<_> = visible.iter().map(String::as_str).collect();
    let live: HashSet<_> = keys.iter().copied().collect();
    let order = arrange(&tree.keys().collect::<Vec<_>>(), &keys);
    let order: Vec<_> = order
        .into_iter()
        .filter(|k| live.contains(k) || pending.contains(*k))
        .map(str::to_owned)
        .collect();
    if !tree.keys().eq(order.iter()) {
        tree.rows = order
            .iter()
            .map(|k| SavedRow {
                key: k.clone(),
                ..Default::default()
            })
            .collect();
        c.writer.stamp(&mut tree.when, 0, &mut c.eras)?;
    }
    let queue = c
        .playlists
        .iter()
        .position(|l| l.key == "mine-queue")
        .map(|i| (i, c.playlists.remove(i)));
    c.playlists.retain(|l| live.contains(l.key.as_str()));
    let ranks: HashMap<_, _> = order.iter().enumerate().map(|(i, k)| (k, i)).collect();
    c.playlists.sort_by_key(|l| ranks[&l.key]);
    if let Some((i, queue)) = queue {
        c.playlists.insert(i.min(c.playlists.len()), queue);
    }
    Ok(())
}

/// The exchange holds files and data. Check the complete page before
/// changing anything. The page cursor is saved with these changes by notes.
pub(super) fn take(desk: &Desk, data: &mut Data, peer: &str, items: Vec<SentList>) -> Result<bool> {
    validate(&items)?;
    for item in &items {
        ensure!(
            data.catalog
                .shelf
                .get(&item.key)
                .is_none_or(|s| s.folder == item.folder),
            "Playlist type changed"
        );
    }
    let mut changed = false;
    for item in items {
        changed |= receive(desk, data, peer, item)?;
    }
    if changed {
        tidy(&mut data.catalog)?;
    }
    Ok(changed)
}

// Resolving the same ID clears its waiting label. A different local file
// also needs a new exchange position, preserving the existing row key.
fn resolve_files<'a>(
    ids: impl Iterator<Item = &'a mut String>,
    ready: &HashMap<String, String>,
) -> (bool, bool) {
    let (mut matched, mut moved) = (false, false);
    for id in ids {
        if let Some(here) = ready.get(id) {
            moved |= *id != *here;
            id.clone_from(here);
            matched = true;
        }
    }
    (matched, moved)
}

pub(in crate::desk) fn follow(desk: &Desk, data: &mut Data) -> Result<bool> {
    let mut ready = HashMap::new();
    for (id, label) in &data.catalog.playlist_references {
        if whole(id).is_none() {
            continue;
        }
        let sound = label.get("sound").map_or("", String::as_str);
        if let Some(here) = notes::local(desk, data, id, sound) {
            ready.insert(id.clone(), here.to_string());
        }
    }
    if ready.is_empty() {
        return Ok(false);
    }
    let c = &mut data.catalog;
    let mut changed = false;
    for list in &mut c.playlists {
        let (matched, moved) = resolve_files(list.ids.iter_mut(), &ready);
        changed |= matched;
        if moved && let Some(s) = c.shelf.get_mut(&list.key) {
            s.bind(list);
            c.writer.stamp(&mut s.when, 0, &mut c.eras)?;
        }
    }
    for s in c.shelf.values_mut() {
        let (matched, moved) = resolve_files(s.added.values_mut(), &ready);
        changed |= matched;
        if moved {
            c.writer.stamp(&mut s.when, 0, &mut c.eras)?;
        }
    }
    let active: Vec<_> = c
        .shelf
        .iter()
        .filter(|(_, s)| !s.added.is_empty())
        .map(|(k, _)| k.clone())
        .collect();
    for k in active {
        c.apply_layer(&k);
    }
    c.playlist_references
        .retain(|id, _| !ready.contains_key(id));
    Ok(changed)
}

fn next_row(desk: &Desk, skipped: &HashSet<String>) -> Option<String> {
    desk.data
        .lock()
        .catalog
        .playlists
        .iter()
        .filter(|l| l.key != "mine-queue")
        .flat_map(|l| &l.ids)
        .find(|s| s.starts_with("pc:") && !skipped.contains(*s))
        .cloned()
}

pub(super) fn pending(desk: &Desk, skipped: &HashSet<String>) -> bool {
    next_row(desk, skipped).is_some()
}

/// Ask for one file at a time. A missing or unreadable file must neither
/// starve the rest of the playlist nor keep asking a computer that is idle.
pub(super) fn resolve(desk: &Arc<Desk>, skipped: &mut HashSet<String>) -> Result<bool> {
    let Some(id) = next_row(desk, skipped) else {
        return Ok(false);
    };
    let Some(track) = id[3..]
        .split_once(':')
        .and_then(|(computer, key)| desk.linked_id(computer, key).ok())
    else {
        skipped.insert(id);
        return Ok(true);
    };
    let exact = track.to_string();
    let _files = desk.files.lock();
    let mut data = desk.data.lock();
    let c = &mut data.catalog;
    let changed = c.replace_playlist_file(&id, &exact)?;
    if changed {
        if let Some(mut label) = c.playlist_references.remove(&id) {
            label.insert("from".into(), "pc:*".into());
            c.playlist_references.insert(exact, label);
        }
        desk.settle_privacy(&mut data);
        desk.save_soon();
    }
    Ok(true)
}

#[cfg(test)]
mod tests;
