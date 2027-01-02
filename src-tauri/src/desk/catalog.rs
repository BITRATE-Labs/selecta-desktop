//! Local-only catalogue, native playlists, pad banks and play history.
mod additions;
pub(super) mod alike;
mod analysis;
mod assistant;
pub(super) mod beatport;
mod commands;
mod external;
mod folders;
pub(super) mod grids;
mod group;
pub(super) mod offer;
mod originals;
pub(super) mod playlist_package;
mod privacy;
use privacy::LockSource;
pub(crate) mod rekordbox;
#[cfg(windows)]
mod reveal;
#[cfg(windows)]
pub(super) use reveal::show_in_explorer;
mod shelf;
pub(super) mod single;
pub(super) mod sounds;
mod sources;
#[cfg(test)]
pub(super) mod tests;
mod track_import;
mod unlock;
mod unread;
pub(super) mod vault;
use super::*;
use crate::exchange::{self, Cue, Linked, List, Prepared};
use crossbeam_channel::{Sender, bounded};
use selecta_desk::catalog::{self as shared, Local, on_grid};
#[cfg(test)]
use selecta_desk::catalog::{CueStyle, Edits, Ink, LineWeight, Symbol, nearest_memory_beat};
use selecta_desk::{
    lists::Shelf,
    written::{Era, Mark, Part, Writer},
};
use selecta_room::playlists::Labels;
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    io::{BufRead, BufReader, Write},
    path::Path,
    thread,
};

#[derive(Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Catalog {
    pub linked: Option<Linked>,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    collections: std::collections::BTreeMap<rekordbox::Kind, rekordbox::Collection>,
    pub native_ids: HashMap<String, rekordbox::Binding>,
    pub beatport: exchange::beatport::Choices,
    // Keep the exact edit available for replay if a linked row disappears.
    // A subsequent explicit folder import makes it independent of the source.
    linked_only: BTreeSet<String>,
    pub source_paused: bool,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    removed_sources: BTreeSet<rekordbox::Kind>,
    pub local: Local,
    pub track_tags: shared::tags::TagLibrary,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub(super) notes: HashMap<String, shared::Notes>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub(super) heard: HashMap<String, Mark>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) eras: Vec<Era>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub(super) shelf: BTreeMap<String, Shelf>,
    #[serde(skip)]
    pub(super) writer: Writer,
    pub(super) playlists: Vec<List>,
    /// A duplicate or Undo carries its notes through the same save as the
    /// rows. Only the row keys created by that command can receive them.
    #[serde(skip)]
    list_notes: Option<(String, HashMap<String, String>)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    additions: Vec<additions::Layer>,
    selecta_links: HashMap<String, external::ListSource>,
    /// Member whose cached file IDs and Vault badges are stored below.
    #[serde(skip_serializing_if = "Option::is_none")]
    selecta_owner: Option<String>,
    /// The website's file for an exact local edit, from the vault or a playlist.
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    selecta_files: HashMap<String, String>,
    /// Exact edits in this member's own vault, as of the last look.
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    selecta_vault: BTreeSet<String>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub(super) playlist_references: Labels,
    pub(super) private_lists: BTreeSet<String>,
    private_tracks: BTreeSet<String>,
    /// Explanations for local file locks. Never used to grant access.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    lock_sources: BTreeMap<String, LockSource>,
    /// Later versions of private files, and linked rows, each with the
    /// private track or playlist that covers it. See `privacy`.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    private_from: BTreeMap<String, String>,
    /// Files of linked rows without a track here.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    row_files: BTreeMap<String, rekordbox::RowFile>,
    /// Private linked rows that could be any file. Absent in a library that
    /// an app saved which didn't look for them.
    #[serde(skip_serializing_if = "Option::is_none")]
    unread_rows: Option<BTreeSet<String>>,
    /// Versions the DJ unlocked although an earlier one is still private.
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    unlocked_tracks: BTreeSet<String>,
    /// Only in the saved file: those of `private_tracks` that are private
    /// because of `private_from`. Selecta 0.7.12 reads nothing but the marks.
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    marks_for_older: BTreeSet<String>,
    /// False in a library that Selecta 0.7.12 or older saved last.
    #[serde(default)]
    versions_covered: bool,
    /// Other paths where a track's exact file was seen, as `lookup_key`s.
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    copies: HashMap<Id, BTreeSet<String>>,
    /// Paths and marks as `settle_privacy` last saw them.
    #[serde(skip)]
    last_paths: HashMap<Id, PathBuf>,
    #[serde(skip)]
    last_marked: Option<HashSet<String>>,
    /// Older versions of files that changed on disk, each with the track that
    /// has its cues and playlists now. Their rows stay, out of sight.
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    replaced: HashMap<Id, Id>,
    /// Those whose own cues didn't move, because the newer file had some.
    #[serde(skip_serializing_if = "HashSet::is_empty")]
    apart: HashSet<Id>,
    pub(super) previews_off: bool,
    jumps: [i16; 8],
    jumps2: [i16; 8],
}
impl Default for Catalog {
    fn default() -> Self {
        Self {
            linked: None,
            collections: Default::default(),
            native_ids: HashMap::new(),
            beatport: Default::default(),
            linked_only: BTreeSet::new(),
            source_paused: false,
            removed_sources: Default::default(),
            local: HashMap::new(),
            track_tags: Default::default(),
            notes: HashMap::new(),
            heard: HashMap::new(),
            eras: Vec::new(),
            shelf: BTreeMap::new(),
            writer: Writer::new(0),
            playlists: vec![],
            list_notes: None,
            additions: vec![],
            selecta_links: HashMap::new(),
            selecta_owner: None,
            selecta_files: HashMap::new(),
            selecta_vault: BTreeSet::new(),
            playlist_references: HashMap::new(),
            private_lists: BTreeSet::new(),
            private_tracks: BTreeSet::new(),
            lock_sources: BTreeMap::new(),
            private_from: BTreeMap::new(),
            row_files: BTreeMap::new(),
            unread_rows: None,
            unlocked_tracks: BTreeSet::new(),
            marks_for_older: BTreeSet::new(),
            versions_covered: false,
            copies: HashMap::new(),
            last_paths: HashMap::new(),
            last_marked: None,
            replaced: HashMap::new(),
            apart: HashSet::new(),
            previews_off: false,
            jumps: selecta_desk::JUMPS[0],
            jumps2: selecta_desk::JUMPS[1],
        }
    }
}
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

const MARKER_PARTS: [Part; 4] = [Part::Place, Part::Name, Part::Look, Part::Note];
impl Catalog {
    /// Only the local setup is duplicated. Account links and sync cursors
    /// belong to the profile where the DJ signed in.
    pub(super) fn duplicate_setup(&self, playlists: bool) -> Self {
        let settings = Self {
            previews_off: self.previews_off,
            jumps: self.jumps,
            jumps2: self.jumps2,
            source_paused: self.source_paused,
            removed_sources: self.removed_sources.clone(),
            beatport: exchange::beatport::Choices {
                original_only: self.beatport.original_only,
                folder: self.beatport.folder.clone(),
                purchases: self.beatport.purchases.clone(),
                roots: self.beatport.roots.clone(),
                private_imports: self.beatport.private_imports,
                pinned: self.beatport.pinned.clone(),
                automatic: self.beatport.automatic.clone(),
                review: self.beatport.review.clone(),
                ..Default::default()
            },
            ..Self::default()
        };
        if !playlists {
            return settings;
        }
        let mut copy = Self {
            linked: self.linked.clone(),
            collections: self.collections.clone(),
            native_ids: self.native_ids.clone(),
            linked_only: self.linked_only.clone(),
            eras: self.eras.clone(),
            shelf: self.shelf.clone(),
            playlists: self.playlists.clone(),
            additions: self.additions.clone(),
            playlist_references: self.playlist_references.clone(),
            private_lists: self.private_lists.clone(),
            private_from: self.private_from.clone(),
            row_files: self.row_files.clone(),
            unread_rows: self.unread_rows.clone(),
            ..settings
        };
        copy.beatport.sets = self
            .beatport
            .sets
            .iter()
            .filter(|(key, _)| key.starts_with(exchange::beatport::cache::PREFIX))
            .map(|(key, list)| (key.clone(), list.clone()))
            .collect();
        copy
    }

    /// The active desk owns the track pool. Leave this profile's playlists,
    /// linked libraries, sampler, account state and preferences in place.
    pub(super) fn take_tracks(&mut self, active: &Self) {
        self.local.clone_from(&active.local);
        self.notes.clone_from(&active.notes);
        self.copies.clone_from(&active.copies);
        self.replaced.clone_from(&active.replaced);
        self.apart.clone_from(&active.apart);
        self.beatport.files.clone_from(&active.beatport.files);
        self.beatport.stamps.clone_from(&active.beatport.stamps);
        self.beatport
            .unavailable
            .clone_from(&active.beatport.unavailable);
        // A previous version of a removed linked track stays hidden. A
        // playable edit need not be linked in this profile to be visible.
        let inactive = active.inactive_edits();
        self.linked_only
            .retain(|id| active.linked_only.contains(id));
        self.linked_only.extend(
            active
                .linked_only
                .iter()
                .filter(|id| inactive.contains(*id))
                .cloned(),
        );
        self.take_track_privacy(active);
    }

    fn stamp_press(&mut self, d: &Deck, slot: Option<usize>) -> Result<()> {
        let at = shared::nearest_memory_beat(d);
        let cue = self.local[&d.id]
            .cues
            .iter()
            .find(|c| c.slot == slot && (slot.is_some() || c.at == at))
            .context("Missing saved cue")?;
        let source = d.id.to_string();
        let when = self
            .notes
            .entry(source.clone())
            .or_default()
            .when
            .entry(cue.key.clone())
            .or_default();
        self.writer
            .change(when, &source, MARKER_PARTS, now_ms(), &mut self.eras)?;
        Ok(())
    }
    fn track_note(&mut self, v: &Value) -> Result<()> {
        let (id, text) = shared::track_note(&self.notes, v)?;
        let notes = self.notes.entry(id.clone()).or_default();
        if notes.track != text {
            self.writer.change(
                notes.when.entry("track".into()).or_default(),
                &id,
                [Part::Note],
                now_ms(),
                &mut self.eras,
            )?;
            notes.track = text;
        } else if notes.is_empty() {
            self.notes.remove(&id);
        }
        Ok(())
    }
    fn put(&mut self, d: &Deck, v: &Value) -> Result<Value> {
        let id = d.id.to_string();
        let mut batch =
            shared::Batch::prepare(&self.local, &self.notes, &self.imported_cues(d.id), d, v)?;
        let now = now_ms();
        for p in &batch.puts {
            if p.was == p.now {
                continue;
            }
            let when = batch.notes.when.entry(p.key.clone()).or_default();
            let changed = |part: &Part| match (&p.was, &p.now) {
                (Some(a), Some(b)) if a.hidden == b.hidden => match part {
                    Part::Place => (a.at, a.end, a.pad, a.memory) != (b.at, b.end, b.pad, b.memory),
                    Part::Name => a.name != b.name,
                    Part::Look => a.art != b.art,
                    Part::Note => (a.hover, &a.note) != (b.hover, &b.note),
                    _ => false,
                },
                _ => true,
            };
            self.writer.change(
                when,
                &id,
                MARKER_PARTS.into_iter().filter(changed),
                now,
                &mut self.eras,
            )?;
            when.was = if p.now.is_none() {
                p.was.as_ref().and_then(|s| Some((s.at?, s.end, s.pad)))
            } else {
                None
            };
        }
        Ok(batch.apply(&mut self.local, &mut self.notes, d.id))
    }
    pub(super) fn jumps(&self) -> [[i16; 8]; 2] {
        [self.jumps, self.jumps2]
    }
    pub(super) fn sources(&self) -> impl Iterator<Item = &Linked> {
        self.linked
            .iter()
            .chain(self.collections.values().map(|c| &c.link))
    }
    fn earlier_than(&self, kind: rekordbox::Kind, id: Id) -> bool {
        let key = id.to_string();
        self.linked
            .iter()
            .chain(self.collections.range(..kind).map(|(_, c)| &c.link))
            .any(|link| link.items.contains_key(&key))
    }
    fn source_list(&self, key: &str) -> Option<(&Linked, &HashMap<String, rekordbox::Binding>)> {
        self.linked
            .iter()
            .map(|s| (s, &self.native_ids))
            .chain(self.collections.values().map(|c| (&c.link, &c.ids)))
            .find(|(s, _)| s.lists.iter().any(|l| l.key == key))
    }
    pub(super) fn imported(&self, id: Id) -> impl Iterator<Item = &Cue> {
        let key = id.to_string();
        self.sources()
            .filter_map(move |s| s.items.get(&key))
            .flat_map(|i| &i.cues)
    }
    pub(super) fn point(&self, id: Id, slot: usize) -> Option<&Cue> {
        shared::point(&self.local, self.imported(id), id, slot)
    }
    pub(super) fn visible_cues(&self, id: Id) -> impl Iterator<Item = &Cue> {
        shared::visible(self.local.get(&id), self.imported(id))
    }
    #[cfg(test)]
    fn local_cue(&mut self, id: Id, at: u64, slot: Option<usize>, name: String) -> Result<()> {
        shared::add_cue(&mut self.local, id, at, slot, name)
    }
    /// Imported cues for one edit, apart from the notes they sit under.
    pub(super) fn imported_cues(&self, id: Id) -> Vec<Cue> {
        self.imported(id).cloned().collect()
    }
    fn deck_imports(&self, d: &Deck, lines: &shared::PhraseLines) -> Vec<Cue> {
        let mut cues = self.imported_cues(d.id);
        if self
            .local
            .get(&d.id)
            .is_some_and(|e| e.pinned.contains(&shared::Field::Grid))
        {
            lines.align_memories(d, &mut cues);
        }
        cues
    }
    pub(super) fn phrase_inputs(&self, id: Id) -> shared::PhraseInputs {
        shared::PhraseInputs::new(self.local.get(&id), self.imported(id))
    }
    fn merge(&mut self, library: &Library, mut import: Prepared) {
        // An XML playlist can consist entirely of provider references. Files
        // supplied by watched folders aren't in the XML audio list, but the
        // actual deck must receive the same marks as the linked cue browser.
        let mut included: std::collections::HashSet<_> =
            import.audio.iter().map(|song| song.id).collect();
        let mut entries = library.entries.write();
        for (key, item) in &import.source.items {
            if let Ok(Some(id)) = exchange::beatport::expected(item)
                && key == &id.to_string()
                && included.insert(id)
                && let Some(song) = entries.get(&id)
            {
                import.audio.push(song.clone());
            }
        }
        for mut song in import.audio {
            let id = song.id;
            self.beatport.unavailable.remove(&id);
            if let Some(item) = import.source.items.get(&id.to_string()) {
                item.apply(&mut song);
            }
            if let (Some(old), Some(notes)) = (entries.get(&id), self.local.get(&id)) {
                notes.apply(old, &mut song);
            }
            if entries.insert(id, song).is_none() {
                self.linked_only.insert(id.to_string());
            }
        }
        self.linked = Some(import.source);
    }
    fn lists(&self) -> impl Iterator<Item = &List> {
        self.playlists
            .iter()
            .chain(self.sources().flat_map(|l| &l.lists))
    }
    /// Every playlist, own ones first, and whether a linked library owns it.
    pub(super) fn with_linked(&self) -> Vec<(&List, bool)> {
        let own = self.playlists.iter().map(|l| (l, false));
        own.chain(self.sources().flat_map(|s| &s.lists).map(|l| (l, true)))
            .collect()
    }
    pub(super) fn is_private(&self, key: &str) -> bool {
        self.private_lists.contains(key)
    }
    pub(super) fn forget_playlist_source(&mut self, key: &str) {
        self.selecta_links.remove(key);
    }
    /// Title and artist of a streaming row.
    pub(super) fn reference_label(&self, id: &str) -> (Option<String>, Option<String>) {
        let label = self.playlist_references.get(id);
        let get = |key: &str| label.and_then(|l| l.get(key).cloned());
        (get("title"), get("artist"))
    }
    pub(super) fn public_lists(&self) -> impl Iterator<Item = &List> {
        self.lists()
            .filter(|l| !self.private_lists.contains(&l.key))
    }
    /// The same lists as the library tree shows them, each with the name of
    /// the linked library it is in.
    pub(super) fn public_tree(&self) -> impl Iterator<Item = (Option<&'static str>, &List)> {
        let own = self.playlists.iter().map(|l| (None, l));
        let linked = self.linked.iter().map(|l| ("Rekordbox", l));
        let others = self.collections.iter().map(|(k, c)| (k.name(), &c.link));
        own.chain(
            linked
                .chain(others)
                .flat_map(|(name, link)| link.lists.iter().map(move |l| (Some(name), l))),
        )
        .filter(|(_, l)| !self.private_lists.contains(&l.key))
    }
    pub(super) fn has_addition(&self, key: &str, id: Id) -> bool {
        self.added_tracks()
            .any(|(k, track)| k == key && track == id)
    }
    /// A row of a linked library that nobody has loaded has its key there.
    pub(super) fn shared_rows(&self, key: &str, native: &rekordbox::Source) -> Vec<String> {
        let Some(list) = self.public_lists().find(|l| l.key == key) else {
            return vec![];
        };
        let Some((source, bound)) = self.source_list(key) else {
            return list.ids.clone();
        };
        // Native overlay IDs have already been resolved. Addition anchors
        // refer to the original database rows, including unresolved ones.
        let edition = source.native.then(|| native.originals(source)).flatten();
        if source.native && edition.is_none() {
            return list.ids.clone();
        }
        let rows = edition.as_ref().map_or(&source.lists, |e| &e.index.lists);
        if let Some(merged) = self.copy_including_additions(key, rows, true) {
            return merged.ids;
        }
        let ids = rows
            .iter()
            .find(|l| l.key == key)
            .map_or(&list.ids, |l| &l.ids);
        ids.iter()
            .map(|raw| {
                bound
                    .get(raw)
                    .map_or_else(|| raw.clone(), |b| b.id.to_string())
            })
            .collect()
    }
    pub(super) fn visible_edit(&self, id: Id) -> bool {
        if self.beatport.unavailable.contains(&id) || self.protected(id) || self.retired(id) {
            return false;
        }
        let key = id.to_string();
        !self.linked_only.contains(&key)
            || self.sources().any(|s| s.items.contains_key(&key))
            || self.added_tracks().any(|(_, track)| track == id)
            || self.playlists.iter().any(|l| l.ids.contains(&key))
    }
    // Build a single exclusion set for bulk browsing so each private
    // playlist is scanned once, even when browsing the whole collection.
    pub(super) fn excluded_edits(&self) -> std::collections::HashSet<String> {
        let mut excluded = self.inactive_edits();
        excluded.extend(self.private_ids());
        excluded.extend(self.beatport.unavailable.iter().map(Id::to_string));
        excluded
    }
    fn inactive_edits(&self) -> std::collections::HashSet<String> {
        let mut inactive: std::collections::HashSet<_> = self.linked_only.iter().cloned().collect();
        if !inactive.is_empty() {
            for source in self.sources() {
                for key in source.items.keys() {
                    inactive.remove(key);
                }
            }
            for (_, id) in self.added_tracks() {
                inactive.remove(&id.to_string());
            }
            for list in &self.playlists {
                for key in &list.ids {
                    inactive.remove(key);
                }
            }
        }
        let old = self.replaced.keys().filter(|id| self.retired(**id));
        inactive.extend(old.map(Id::to_string));
        inactive
    }
    pub(super) fn automatic(&self, id: Id) -> bool {
        !self.previews_off && !self.protected(id)
    }
    fn list(&mut self, v: &Value, lib: &Library, originals: Option<&[List]>) -> Result<String> {
        use selecta_room::playlists::Edit;
        match v["action"].as_str() {
            Some("folder_move") => return self.move_to_folder(v),
            Some("substitute") => return self.substitute_row(v, lib),
            Some("merge") => return self.merge_lists(v),
            _ => {}
        }
        let edit: Edit = serde_json::from_value(v.clone())?;
        let merged = match &edit {
            Edit::Duplicate { key, .. } => self.source_list(key).and_then(|(s, _)| {
                self.copy_including_additions(key, originals.unwrap_or(&s.lists), false)
                    .or_else(|| s.lists.iter().find(|l| l.key == *key).cloned())
            }),
            _ => None,
        };
        let copy = self.copy_notes(v, &edit, merged.as_ref())?;
        let labels = match &edit {
            Edit::Create { labels, .. } | Edit::Insert { labels, .. } => labels.clone(),
            _ => Labels::new(),
        };
        let key = edit.apply(
            &mut self.playlists,
            merged.as_slice(),
            lib,
            format!("mine-{:016x}", rand::random::<u64>()),
        )?;
        if let Some(notes) = copy {
            self.list_notes = Some((key.clone(), notes));
        }
        if v["action"] == "delete" {
            self.private_lists.remove(&key);
        }
        if v["action"] == "duplicate" && v["key"].as_str().is_some_and(|k| self.is_private(k)) {
            self.private_lists.insert(key.clone());
        }
        if v["action"] == "create" && v["private"] == true {
            self.private_lists.insert(key.clone());
        }
        self.playlist_references.extend(labels);
        // Keep the link when a playlist is deleted here. Sync can then
        // distinguish a local deletion from a new playlist on the website.
        Ok(key)
    }
}

#[derive(Clone, Copy, Default, Serialize)]
pub(super) struct Importing {
    active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    provider: Option<rekordbox::Kind>,
    #[serde(skip)]
    beatport: bool,
    folder: bool,
    completed: usize,
    total: usize,
    cancel: bool,
}
impl Importing {
    pub(super) fn in_progress(&self) -> bool {
        self.active
    }
}
#[derive(Default)]
struct Tally {
    totals: HashMap<Id, u64>,
    /// Plays of the older versions of a file, by its current track.
    earlier: HashMap<Id, u64>,
    // Always include recent changes. Readbacks from two windows cannot consume each other's updates.
    recent: VecDeque<(Id, u64)>,
    error: Option<String>,
}
pub(super) struct Plays {
    pub tx: Sender<Id>,
    record: Arc<Mutex<Tally>>,
}
impl Plays {
    pub fn open(root: &Path) -> Result<Self> {
        let path = root.join("plays.log");
        let mut tally = Tally::default();
        if path.is_file() {
            for line in BufReader::new(fs::File::open(&path)?).lines() {
                if let Ok(id) = Id::try_from(line?) {
                    *tally.totals.entry(id).or_default() += 1;
                }
            }
        }
        let record = Arc::new(Mutex::new(tally));
        let writer = record.clone();
        let (tx, rx) = bounded::<Id>(256);
        thread::Builder::new()
            .name("local-play-history".into())
            .spawn(move || {
                for id in rx {
                    let write = fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(&path)
                        .and_then(|mut f| f.write_all(format!("{id}\n").as_bytes()));
                    let mut ledger = writer.lock();
                    if let Err(e) = write {
                        ledger.error = Some(format!("Could not save play count. {e}"));
                    }
                    let n = ledger.totals.entry(id).or_default();
                    *n += 1;
                    let mut total = *n;
                    total += ledger.earlier.get(&id).copied().unwrap_or_default();
                    ledger.recent.retain(|(token, _)| *token != id);
                    ledger.recent.push_front((id, total));
                    ledger.recent.truncate(8);
                }
            })?;
        Ok(Self { tx, record })
    }
    /// Count plays of a replaced file with the track that has its place now.
    pub fn follow(&self, replaced: &HashMap<Id, Id>) {
        let mut ledger = self.record.lock();
        let mut earlier = HashMap::new();
        for old in replaced.keys() {
            *earlier.entry(sounds::current(replaced, *old)).or_default() +=
                ledger.totals.get(old).copied().unwrap_or_default();
        }
        ledger.earlier = earlier;
    }
    fn totals(&self) -> HashMap<Id, u64> {
        let ledger = self.record.lock();
        let mut totals = ledger.totals.clone();
        for (id, n) in ledger.earlier.iter().filter(|(_, n)| **n > 0) {
            *totals.entry(*id).or_default() += n;
        }
        totals
    }
}

impl Desk {
    pub(super) fn panel(&self, v: &mut Value, navigation: bool) {
        v["pads"] = json!(*self.pads.lock());
        let pending = *self.native.pending.lock();
        if pending.iter().any(Option::is_some) {
            v["checking"] = json!(pending.map(|p| p.is_some()))
        }
        let copying = std::array::from_fn::<_, DECKS, _>(|side| self.awaits_copy(side));
        if copying.contains(&true) {
            v["copying"] = json!(copying);
        }
        let computers = self.linked_computers();
        if !computers.is_empty() {
            v["computers"] = json!(computers);
        }
        v["importing"] = json!(*self.importing.lock());
        {
            let mut jobs = self.grid_jobs.lock();
            jobs.snapshot(v);
            if navigation && let Some(message) = jobs.reanalysis.take() {
                v["reanalysis"] = message.into();
            }
        }
        if let Some(work) = self.scanning_music() {
            v["library_scanning"] = work.into();
        }
        v["generation"] = json!(self.generation.load(Ordering::Relaxed));
        v["asked"] = json!(self.generation.asked());
        let mut tally = self.plays.record.lock();
        v["recent"] = json!(tally.recent);
        if let Some(e) = tally.error.take() {
            self.warn(e)
        }
    }
    /// What changed since a step the window has, or None if it must read the
    /// whole library: after an unnamed step, or for a private playlist, whose
    /// rows decide which tracks are locked.
    pub(super) fn small_answer(&self, since: u64) -> Option<Value> {
        let data = self.data.lock();
        let (generation, steps) = self.generation.since(since)?;
        let catalog = &data.catalog;
        let mut ids = BTreeSet::new();
        let mut keys: Vec<(String, bool)> = vec![];
        for step in steps {
            match step {
                Named::Tracks(files) => ids.extend(files.iter().map(Id::to_string)),
                Named::Own(id) => _ = ids.insert(id),
                Named::List { key, created } => match keys.iter_mut().find(|k| k.0 == key) {
                    Some(earlier) => earlier.1 |= created,
                    None => keys.push((key, created)),
                },
            }
        }
        let mut lists = vec![];
        for (key, created) in keys {
            if catalog.private_lists.contains(&key) {
                return None;
            }
            let list = catalog.playlists.iter().find(|list| list.key == key)?;
            lists.push(json!({
                "key":key,"name":list.name,"ids":list.ids,"rows":list.rows,"created":created
            }));
        }
        let entries = self.lib.entries.read();
        let tracks: Vec<_> = ids
            .into_iter()
            .map(|key| {
                let id = Id::try_from(key.clone()).ok();
                json!({
                    "id": key,
                    "file": id.and_then(|id| entries.get(&id)),
                    "mine": id.and_then(|id| catalog.local.get(&id)),
                    "notes": catalog.notes.get(&key),
                })
            })
            .collect();
        Some(json!({"generation":generation,"tracks":tracks,"lists":lists}))
    }
    /// What the signed-in account sees of a collection that is otherwise the
    /// one the window already has.
    pub(super) fn known_collection(&self, known: u64) -> Option<Value> {
        let account = {
            let data = self.data.lock();
            if self.generation.load(Ordering::Acquire) != known {
                return None;
            }
            self.account_part(&data.catalog)
        };
        Some(json!({"generation": known, "account": account}))
    }
    fn account_part(&self, catalog: &Catalog) -> serde_json::Map<String, Value> {
        let mut account = json!({
            "selecta_links": catalog.selecta_links,
            "selecta_owner": catalog.selecta_owner,
            "selecta_files": catalog.selecta_files,
            "selecta_vault": catalog.selecta_vault,
        });
        let account = account.as_object_mut().expect("account fields");
        self.account_view(account);
        std::mem::take(account)
    }
    /// The catalog without what is internal to the desk: file copies, the
    /// exchange cursors and what another account left here.
    fn shown_catalog(&self, catalog: &mut Catalog) -> Result<String> {
        #[derive(Serialize)]
        struct Shown<'a> {
            #[serde(flatten)]
            catalog: &'a Catalog,
            #[serde(flatten)]
            account: serde_json::Map<String, Value>,
        }
        use std::mem::take;
        let mut account = self.account_part(catalog);
        let mine = account.remove("selecta_links").context("No list links")?;
        let mine = serde_json::from_value(mine)?;
        account.retain(|_, part| *part != json!([]) && *part != json!({}));
        // Empty parts are left out of the text. The caller holds the catalog.
        let copies = take(&mut catalog.copies);
        let heard = take(&mut catalog.heard);
        let eras = take(&mut catalog.eras);
        let links = std::mem::replace(&mut catalog.selecta_links, mine);
        let owner = take(&mut catalog.selecta_owner);
        let files = take(&mut catalog.selecta_files);
        let vault = take(&mut catalog.selecta_vault);
        let text = serde_json::to_string(&Shown { catalog, account });
        catalog.copies = copies;
        catalog.heard = heard;
        catalog.eras = eras;
        catalog.selecta_links = links;
        catalog.selecta_owner = owner;
        catalog.selecta_files = files;
        catalog.selecta_vault = vault;
        Ok(text?)
    }
    pub(super) fn collection(&self) -> Value {
        let text = self
            .collection_text()
            .expect("a library that can be written");
        serde_json::from_str(&text).expect("a library in one piece")
    }
    /// The whole library, written straight to the text the window reads. Tens
    /// of megabytes: building values first takes three times as long.
    pub(super) fn collection_text(&self) -> Result<String> {
        let (catalog, generation, mut songs) = {
            // An older editor may have written the last copy. The first
            // view needs row keys too, before there has been another save.
            let files = self.files.try_lock();
            let mut data = self.data.lock();
            if files.is_some()
                && data
                    .catalog
                    .playlists
                    .iter()
                    .any(|l| l.key != "mine-queue" && l.rows.len() != l.ids.len())
                && data.catalog.settle().is_ok()
            {
                self.save_soon();
            }
            drop(files);
            let mut songs = self.lib.list();
            let inactive = data.catalog.inactive_edits();
            if !inactive.is_empty() {
                songs.retain(|row| !inactive.contains(&row.id.to_string()));
            }
            let generation = self.generation.load(Ordering::Relaxed);
            (self.shown_catalog(&mut data.catalog)?, generation, songs)
        };
        if self.discovery.personal {
            // An older install may already have saved a practice take.
            // Keep those edits available to its replay, outside the browser.
            songs.retain(|e| !selecta_room::version::bundled(&self.app_dir, &e.path));
        }
        let mut view = json!({
            "generation": generation,
            "native": self.native.summary(),
            "collections": self.native.other_summary(),
            "demos": self.demo_ids,
            "practice": self.practice_ids,
            "root": self.root,
            "qa": self.qa,
            "totals": self.plays.totals(),
            "discovery": self.discovery,
            "changed": self.data.lock().catalog.linked.as_ref().is_some_and(
                |s| !s.native && exchange::stamp(&s.file).map_or(true, |t| t != s.stamp)
            ),
        });
        let matches = self.recording_matches(&songs);
        if !matches.is_empty() {
            view["recording_matches"] = json!(matches);
        }
        let view = view.to_string();
        Ok(format!(
            r#"{{"catalog":{catalog},"songs":{},{}"#,
            serde_json::to_string(&songs)?,
            &view[1..]
        ))
    }
    /// A hot cue pad: jump to its cue, or save one at the playhead.
    pub(super) fn hot_pad(
        &self,
        i: usize,
        d: &Deck,
        pad: usize,
        shift: bool,
    ) -> Result<Option<Change>> {
        let jump = {
            let mut data = self.data.lock();
            let imported = data.catalog.imported_cues(d.id);
            let jump = shared::hot_pad(&mut data.catalog.local, &imported, i, d, pad, shift)?;
            if jump.is_none() {
                data.catalog.stamp_press(d, Some(pad))?;
            }
            if jump.is_none() {
                self.save_named(&data, Named::Own(d.id.to_string()));
            }
            jump
        };
        Ok(jump)
    }
    pub(super) fn adjacent_cue(&self, i: usize, forward: bool, hot_only: bool) -> Result<()> {
        let d = self.prepared(i)?;
        self.walk(i, &d, forward, hot_only)
    }
    fn walk(&self, i: usize, d: &Deck, forward: bool, hot_only: bool) -> Result<()> {
        self.control(self.marker_change(i, d, forward, hot_only)?)
    }
    pub(super) fn marker_change(
        &self,
        i: usize,
        d: &Deck,
        forward: bool,
        hot_only: bool,
    ) -> Result<Change> {
        let prefs = self.preferences.get();
        let data = self.data.lock();
        let cat = &data.catalog;
        let lines = self.phrase_lines.lock();
        let imported = cat.deck_imports(d, &lines[i]);
        shared::adjacent(
            &cat.local,
            imported.iter(),
            i,
            d,
            forward,
            hot_only,
            shared::Walk {
                stops: prefs.stops,
                phrase_call: prefs.phrase_call,
                notes: cat.notes.get(&d.id.to_string()),
                phrases: Some(&lines[i]),
            },
        )
    }
    pub(super) fn remember_beat(&self, i: usize, id: Id, rev: u64) -> Result<()> {
        // Capture the audio position before taking the library lock. A repeated
        // press on this beat preserves the cue, including its name and color.
        let d = self.prepared(i)?;
        ensure!(d.id == id && d.rev == rev, "Track changed. Press again.");
        let mut data = self.data.lock();
        let imported = data.catalog.deck_imports(&d, &self.phrase_lines.lock()[i]);
        if shared::memory_cue(&mut data.catalog.local, &imported, &d)? {
            data.catalog.stamp_press(&d, None)?;
            self.save_named(&data, Named::Own(id.to_string()));
        }
        Ok(())
    }
}
