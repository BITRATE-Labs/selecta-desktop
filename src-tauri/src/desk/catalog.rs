//! Local-only catalogue, native playlists, pad banks and play history.
mod additions;
pub(super) mod beatport;
mod external;
mod folders;
pub(super) mod grids;
mod group;
pub(super) mod offer;
pub(super) mod playlist_package;
mod privacy;
pub(crate) mod rekordbox;
pub(super) mod single;
pub(super) mod sounds;
#[cfg(test)]
mod tests;
mod track_import;
use super::*;
use crate::exchange::{self, Cue, Linked, List, Prepared};
use crossbeam_channel::{Sender, bounded};
use selecta_desk::catalog::{self as shared, Local, cue_basis};
#[cfg(test)]
use selecta_desk::catalog::{CueBasis, CueStyle, Ink, Notes, Symbol, nearest_memory_beat};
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
    pub(super) playlists: Vec<List>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    additions: Vec<additions::Layer>,
    selecta_links: HashMap<String, external::ListSource>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    playlist_references: HashMap<String, HashMap<String, String>>,
    private_lists: BTreeSet<String>,
    private_tracks: BTreeSet<String>,
    /// Later versions of private files, and linked rows, each with the
    /// private track or playlist that covers it. See `privacy`.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    private_from: BTreeMap<String, String>,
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
            playlists: vec![],
            additions: vec![],
            selecta_links: HashMap::new(),
            playlist_references: HashMap::new(),
            private_lists: BTreeSet::new(),
            private_tracks: BTreeSet::new(),
            private_from: BTreeMap::new(),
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
impl Catalog {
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
    fn imported(&self, id: Id) -> impl Iterator<Item = &Cue> {
        let key = id.to_string();
        self.sources()
            .filter_map(move |s| s.items.get(&key))
            .flat_map(|i| &i.cues)
    }
    pub(super) fn point(&self, id: Id, slot: usize) -> Option<&Cue> {
        shared::point(&self.local, self.imported(id), id, slot)
    }
    #[cfg(test)]
    fn local_cue(&mut self, id: Id, at: u64, slot: Option<usize>, name: String) -> Result<()> {
        shared::add_cue(&mut self.local, id, at, slot, name)
    }
    #[cfg(test)]
    fn style_cue(&mut self, id: Id, key: &str, style: Option<CueStyle>) -> Result<()> {
        let external = self.imported(id).any(|c| c.key == key);
        shared::style_cue(&mut self.local, external, id, key, style)
    }
    #[cfg(test)]
    fn change_cue(&mut self, id: Id, key: &str, action: &str, name: &str) -> Result<()> {
        let external = self.imported(id).any(|c| c.key == key);
        shared::change_cue(&mut self.local, external, id, key, action, name)
    }
    /// Imported cues for one edit, apart from the notes they sit under.
    pub(super) fn imported_cues(&self, id: Id) -> Vec<Cue> {
        self.imported(id).cloned().collect()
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
    pub(super) fn shared_rows(&self, key: &str, native: &rekordbox::Source) -> Vec<String> {
        let Some(list) = self.public_lists().find(|l| l.key == key) else {
            return vec![];
        };
        if self.added_tracks().any(|(k, _)| k == key)
            && let Some((source, _)) = self.source_list(key)
        {
            // Native overlay IDs have already been resolved. Addition anchors
            // refer to the original database rows, including unresolved ones.
            let edition = source.native.then(|| native.originals(source)).flatten();
            if source.native && edition.is_none() {
                return list.ids.clone();
            }
            let rows = edition.as_ref().map_or(&source.lists, |e| &e.index.lists);
            if let Some(merged) = self.copy_including_additions(key, rows) {
                return merged.ids;
            }
        }
        list.ids.clone()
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
        let edit: Edit = serde_json::from_value(v.clone())?;
        let merged = match &edit {
            Edit::Duplicate { key, .. } => self.source_list(key).and_then(|(s, _)| {
                self.copy_including_additions(key, originals.unwrap_or(&s.lists))
                    .or_else(|| s.lists.iter().find(|l| l.key == *key).cloned())
            }),
            _ => None,
        };
        let key = edit.apply(
            &mut self.playlists,
            merged.as_slice(),
            lib,
            format!("mine-{:016x}", rand::random::<u64>()),
        )?;
        self.selecta_links
            .retain(|key, _| self.playlists.iter().any(|l| l.key == *key));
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
    pub(super) fn panel(&self, v: &mut Value) {
        v["pads"] = json!(*self.pads.lock());
        let pending = *self.native.pending.lock();
        if pending.iter().any(Option::is_some) {
            v["checking"] = json!(pending.map(|p| p.is_some()))
        }
        let copying = std::array::from_fn::<_, DECKS, _>(|side| self.awaits_copy(side));
        if copying.contains(&true) {
            v["copying"] = json!(copying);
        }
        v["importing"] = json!(*self.importing.lock());
        if let Some(progress) = self.grid_jobs.lock().status() {
            v["grids"] = progress;
        }
        v["generation"] = json!(self.generation.load(Ordering::Relaxed));
        let mut tally = self.plays.record.lock();
        v["recent"] = json!(tally.recent);
        if let Some(e) = tally.error.take() {
            self.warn(e)
        }
    }
    // A placement changes only one ID list. A skipped generation or a private
    // playlist needs the full collection to recompute membership and locks.
    pub(super) fn playlist_delta(&self, since: u64) -> Option<Value> {
        let (generation, key) = self.last_placement.lock().clone()?;
        if since.checked_add(1)? != generation
            || self.generation.load(Ordering::Acquire) != generation
        {
            return None;
        }
        let data = self.data.lock();
        let catalog = &data.catalog;
        if catalog.private_lists.contains(&key)
            || self.generation.load(Ordering::Acquire) != generation
        {
            return None;
        }
        let list = catalog.playlists.iter().find(|list| list.key == key)?;
        Some(json!({"generation":generation,"placement":{"key":key,"ids":list.ids}}))
    }
    pub(super) fn collection(&self) -> Value {
        let (mut view, mut songs) = {
            let data = self.data.lock();
            let catalog = &data.catalog;
            let mut songs = self.lib.list();
            let inactive = catalog.inactive_edits();
            if !inactive.is_empty() {
                songs.retain(|row| !inactive.contains(&row.id.to_string()));
            }
            let view = json!({"links":data.links,"catalog":catalog,"generation":self.generation.load(Ordering::Relaxed)});
            (view, songs)
        };
        // Only the privacy rule needs these.
        if let Some(catalog) = view["catalog"].as_object_mut() {
            catalog.remove("copies");
        }
        if self.discovery.personal {
            // An older install may already have saved a practice take.
            // Keep those edits available to its replay, outside the browser.
            songs.retain(|e| !selecta_room::version::bundled(&self.app_dir, &e.path));
        }
        view["songs"] = json!(songs);
        view["native"] = self.native.summary();
        view["collections"] = self.native.other_summary();
        view["demos"] = json!(self.demo_ids);
        view["practice"] = json!(self.practice_ids);
        view["root"] = json!(self.root);
        view["qa"] = json!(self.qa);
        view["totals"] = json!(self.plays.totals());
        view["discovery"] = json!(self.discovery);
        view["changed"] =
            json!(self.data.lock().catalog.linked.as_ref().is_some_and(
                |s| !s.native && exchange::stamp(&s.file).map_or(true, |t| t != s.stamp)
            ));
        view
    }
    pub(super) fn analyze_loaded(&self, v: &Value) -> Result<Value> {
        let id: Id = field(v, "id")?;
        let rev: u64 = field(v, "rev")?;
        let side: usize = field(v, "side")?;
        ensure!(side < DECKS, "Choose a deck");
        let (clip, marks, shared_room) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let shared_room = s.status.lock().role != Actor::Solo;
            let live = s.live.lock();
            let d = live.mix.board.decks[side];
            if d.id != id || d.rev != rev || !d.ready() {
                return Ok(Value::Null);
            }
            (live.mix.clips[side].clone(), d.marks, shared_room)
        };
        // Never fetch audio or hold the live lock while measuring a track.
        let Some(clip) = clip
            .filter(|c| c.id == id && !c.data.is_empty())
            .or_else(|| self.lib.cached(id).filter(|c| !c.data.is_empty()))
        else {
            return Ok(Value::Null);
        };
        if let Some(request) = v.get("phrase_preview") {
            {
                let mode = self.mode.lock();
                let session = mode.session()?;
                if !shared::supplies_phrases(&session.status.lock(), side, id) {
                    return Ok(Value::Null);
                }
            }
            let inputs = self.data.lock().catalog.phrase_inputs(id);
            return shared::preview_phrases(&clip, request, inputs);
        }
        if shared_room {
            // Read only the loaded audio. Never adopt a new grid or write
            // library metadata for a room deck.
            let basis = if marks.bar_offset != 0 || marks.phrase_offset != 0 {
                shared::CueBasis::Phrases
            } else {
                shared::CueBasis::Grid
            };
            let supplied_here = {
                let mode = self.mode.lock();
                let status = mode.session()?.status.lock();
                shared::supplies_phrases(&status, side, id)
            };
            if !supplied_here {
                return Ok(Value::Null);
            }
            let draft = self.lib.measure(&clip);
            let inputs = self.data.lock().catalog.phrase_inputs(id);
            return Ok(shared::analysis(&clip, marks, basis, draft, inputs));
        }
        let draft = self.lib.measure(&clip);
        let key = self
            .lib
            .lookup(id)
            .ok()
            .filter(grids::needs_key)
            .map(|_| tonality::estimate(&clip.data, &|| true));
        // The estimate belongs to the file. Two decks may use different
        // downbeats or phrase offsets on that very same edit.
        let (changed, basis, inputs) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let d = s.planned().decks[side];
            if d.id != id || d.rev != rev || s.status.lock().role != Actor::Solo {
                return Ok(Value::Null);
            }
            let data = self.data.lock();
            let local = data.catalog.local.get(&id);
            let linked = data
                .catalog
                .sources()
                .find_map(|l| l.items.get(&id.to_string()));
            let mut entries = self.lib.entries.write();
            let Some(e) = entries.get_mut(&id) else {
                return Ok(Value::Null);
            };
            let key_changed =
                linked.is_none() && key.is_some_and(|value| grids::apply_key(e, value, local));
            (
                shared::adopt(draft.as_deref(), d.marks, marks, e, local, linked.is_some())
                    || key_changed,
                cue_basis(
                    marks,
                    e,
                    local,
                    linked.is_some_and(|l| !l.tempos.is_empty()),
                ),
                data.catalog.phrase_inputs(id),
            )
        };
        if changed {
            self.persist_library()?;
        }
        Ok(shared::analysis(&clip, marks, basis, draft, inputs))
    }
    fn persist_library(&self) -> Result<()> {
        self.save()?;
        self.generation.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }
    fn import_source(&self, v: &Value) -> Result<Value> {
        // The local music index can rebind while the UI opens its sources.
        // Serialize before reading the current edition so a queued connect
        // can reuse the result. Manual imports still have the busy guard.
        let _automatic = matches!(
            v["method"].as_str(),
            Some("connect" | "rebind" | "reopen" | "check" | "detected" | "refresh")
        )
        .then(|| self.native.automatic.lock());
        self.mode.lock().session()?;
        if v.get("provider").is_some() {
            return self.other_library(v);
        }
        let method = field::<String>(v, "method")?;
        if !matches!(method.as_str(), "pause" | "resume" | "rebind")
            && !(method == "connect" && self.data.lock().catalog.source_paused)
        {
            self.sync_bp_cache();
        }
        if matches!(
            method.as_str(),
            "native" | "connect" | "pause" | "resume" | "database" | "restore"
        ) || (matches!(method.as_str(), "refresh" | "rebind")
            && self
                .data
                .lock()
                .catalog
                .linked
                .as_ref()
                .is_some_and(|l| l.native))
        {
            return self.read_native(&method, v);
        }
        let file = match method.as_str() {
            "detected" => self
                .discovery
                .files
                .get(field::<usize>(v, "index")?)
                .context("Export not found")?
                .clone(),
            "refresh" | "rebind" => self
                .data
                .lock()
                .catalog
                .linked
                .as_ref()
                .context("Choose an export first")?
                .file
                .clone(),
            "choose" if self.qa.is_empty() => {
                let Some(file) = rfd::FileDialog::new()
                    .set_title("Link a Rekordbox XML collection")
                    .add_filter("XML collection", &["xml"])
                    .pick_file()
                else {
                    return Ok(Value::Null);
                };
                file
            }
            "choose" => self.root.join("Imports/rekordbox.xml"),
            _ => bail!("Select an XML export"),
        };
        self.import_job(false,||{
            let mut import=exchange::prepare(&file,|i,n|self.advance_import(i,n))?;
            let dropped=exchange::leftovers::drop_from(&mut import.source.items,&mut import.source.lists);
            let choices=self.data.lock().catalog.beatport.clone();
            let mut known=self.lib.list();
            known.extend(import.audio.iter().cloned());
            exchange::beatport::project(&mut import.source.items,&mut import.source.lists,&choices,&known,false);
            import.source.missing=import.source.items.values().filter(|i|!i.issue.is_empty()).count();
            let report = json!({"items":import.source.items.len(),"lists":import.source.lists.len(),"missing":import.source.missing,"skipped":import.source.skipped_refs});
            let _guard=self.native.resolving.lock();
            let saved=self.change(|data| {
                data.catalog.merge(&self.lib, import);
                data.catalog.keep_places(&file, &dropped);
                // Keep the previous exact identities across an XML detour.
                // A native reconnect rechecks path and stamp before reusing them.
                if method!="refresh" && method!="rebind" { data.catalog.source_paused=false; }
                Ok(())
            });
            self.native.clear();
            saved?;
            self.generation.fetch_add(1, Ordering::Relaxed);
            Ok(report)
        })
    }
    fn import_job(&self, folder: bool, work: impl FnOnce() -> Result<Value>) -> Result<Value> {
        {
            let mut job = self.importing.lock();
            ensure!(!job.active, "A collection is already importing");
            *job = Importing {
                active: true,
                folder,
                ..Default::default()
            };
        }
        let result = work();
        *self.importing.lock() = Importing::default();
        result
    }
    fn advance_import(&self, completed: usize, total: usize) -> Result<()> {
        let mut state = self.importing.lock();
        ensure!(!state.cancel, "Import stopped. Your library is unchanged");
        state.completed = completed;
        state.total = total;
        Ok(())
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
            shared::hot_pad(&mut data.catalog.local, &imported, i, d, pad, shift)?
        };
        if jump.is_none() {
            self.save_soon();
        }
        Ok(jump)
    }
    pub(super) fn adjacent_cue(&self, i: usize, forward: bool, hot_only: bool) -> Result<()> {
        let d = self.prepared(i)?;
        let data = self.data.lock();
        let cat = &data.catalog;
        let m = shared::adjacent(&cat.local, cat.imported(d.id), i, &d, forward, hot_only)?;
        drop(data);
        self.control(m)
    }
    pub(super) fn remember_beat(&self, i: usize, id: Id, rev: u64) -> Result<()> {
        // Capture the audio position before taking the library lock. A repeated
        // press on this beat preserves the cue, including its name and color.
        let d = self.prepared(i)?;
        ensure!(d.id == id && d.rev == rev, "Track changed. Press again.");
        if shared::memory_cue(&mut self.data.lock().catalog.local, &d)? {
            self.save_soon();
        }
        Ok(())
    }
    fn cue_action(&self, v: &Value) -> Result<()> {
        let i = field::<usize>(v, "side")?;
        if v["action"] == "memory" {
            return self.remember_beat(i, field(v, "id")?, field(v, "rev")?);
        }
        let d = self.prepared(i)?;
        ensure!(
            d.id == field::<Id>(v, "id")? && d.rev == field::<u64>(v, "rev")?,
            "The track changed. Reopen its cues"
        );
        if v["action"] == "phrases" {
            return self.edit(v);
        }
        let mut data = self.data.lock();
        let cat = &mut data.catalog;
        let imported = cat.imported_cues(d.id);
        let jump = shared::cue_edit(&mut cat.local, &imported, i, &d, v)?;
        drop(data);
        match jump {
            Some(m) => self.control(m),
            None => self.persist_library(),
        }
    }
    pub(super) fn library_request(&self, cmd: &str, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        match cmd {
            "xml" => return self.import_source(v),
            "cancel_xml" | "cancel_import" => self.importing.lock().cancel = true,
            "privacy" | "previews" => {
                // Locking a track locks every copy of its sound, those not read
                // yet as soon as they are. Unlocking speaks for one file only.
                let track = (cmd == "privacy")
                    .then(|| field::<Id>(v, "id").ok())
                    .flatten();
                let copies = track
                    .filter(|_| v["private"] == true)
                    .map_or_else(Vec::new, |id| self.same_sound(id));
                if let Some(id) = track.filter(|_| v["private"] == false) {
                    self.sounds.settle(&[id]);
                    // The background reader tries again if this fails.
                    let _ = self.sounds.save(&self.root);
                }
                self.change(|data| {
                    if cmd == "privacy" {
                        data.catalog
                            .privacy(v, &self.lib, &self.native.editions())?;
                        let copies = copies.iter().map(Id::to_string);
                        data.catalog.private_tracks.extend(copies);
                    } else {
                        data.catalog.previews_off = !field::<bool>(v, "enabled")?;
                    }
                    Ok(())
                })?;
                if let Some(id) = track.filter(|_| v["private"] == true) {
                    self.compare_again(id);
                    // The background reader tries again if this fails.
                    let _ = self.sounds.save(&self.root);
                }
                self.generation.fetch_add(1, Ordering::Relaxed);
                self.clear_previews();
            }
            "playlist" => {
                if v["action"] == "additions" {
                    return self.edit_additions(v);
                }
                if v["action"] == "duplicate" && v["epoch"].as_u64().is_some_and(|epoch| epoch > 0)
                {
                    return self.copy_playlist(v);
                }
                let key = self.change(|data| data.catalog.list(v, &self.lib, None))?;
                if v["action"] == "place" {
                    let mut last = self.last_placement.lock();
                    let generation = self.generation.fetch_add(1, Ordering::Release) + 1;
                    *last = Some((generation, key.clone()));
                } else {
                    self.generation.fetch_add(1, Ordering::Relaxed);
                }
                self.clear_previews();
                if v["action"] == "create" {
                    return Ok(json!({"created": key}));
                }
            }
            "cues" => self.cue_action(v)?,
            "pads" => {
                {
                    let mut data = self.data.lock();
                    [data.catalog.jumps, data.catalog.jumps2] =
                        shared::jumps(v, data.catalog.jumps())?;
                }
                self.persist_library()?;
            }
            "bank" => self.bank(
                field(v, "side")?,
                field(v, "bank")?,
                field(v, "page").unwrap_or(0),
            )?,
            "pad" => self.pad(
                field(v, "side")?,
                field(v, "slot")?,
                Some((
                    field(v, "id")?,
                    field(v, "rev")?,
                    field(v, "bank")?,
                    field(v, "page").unwrap_or(0),
                )),
                field(v, "down").unwrap_or(true),
                field(v, "shift").unwrap_or(false),
            )?,
            _ => bail!("Unknown library command"),
        }
        Ok(Value::Null)
    }
}
