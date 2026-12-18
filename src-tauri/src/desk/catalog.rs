//! Local-only catalogue, native playlists, pad banks and play history.
mod additions;
pub(super) mod beatport;
mod external;
mod folders;
pub(super) mod grids;
mod group;
pub(crate) mod rekordbox;
#[cfg(test)]
mod tests;
use super::*;
use crate::exchange::{self, Cue, Linked, List, Prepared};
use crossbeam_channel::{Sender, bounded};
use std::{
    collections::BTreeSet,
    io::{BufRead, BufReader, Write},
    path::Path,
    thread,
};

#[derive(Clone, Copy, Ord, PartialOrd, Eq, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Field {
    Title,
    Artist,
    Key,
    Grid,
    Phrases,
    Cue,
    Drop,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Ink {
    Red,
    Orange,
    Gold,
    Mint,
    Sky,
    Violet,
    Pink,
    Light,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Symbol {
    Mark,
    Drop,
    Drums,
    Vocal,
    Loop,
    Leave,
    Star,
    Rise,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
struct CueStyle {
    ink: Ink,
    icon: Symbol,
}
#[derive(Default, Serialize, Deserialize)]
pub(super) struct Notes {
    // Older profiles only recorded that an edit was made. In this case
    // keep their complete row until we can distinguish the original fields.
    pub manual: bool,
    #[serde(default)]
    pinned: BTreeSet<Field>,
    cues: Vec<Cue>,
    hidden: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    styles: HashMap<String, CueStyle>,
}
impl Notes {
    pub(super) fn remember(&mut self, before: &Entry, after: &Entry) {
        if self.manual && self.pinned.is_empty() {
            return;
        }
        for (key, changed) in [
            (Field::Title, before.title != after.title),
            (Field::Artist, before.artist != after.artist),
            (Field::Key, before.key != after.key),
            // The downbeat and tempo form one straight grid.
            (
                Field::Grid,
                !before.tagged
                    || before.marks.bpm != after.marks.bpm
                    || before.marks.grid != after.marks.grid,
            ),
            (
                Field::Phrases,
                before.marks.bar_offset != after.marks.bar_offset
                    || before.marks.phrase_offset != after.marks.phrase_offset,
            ),
            (Field::Cue, before.marks.cue != after.marks.cue),
            (Field::Drop, before.marks.drop != after.marks.drop),
        ] {
            if changed {
                self.pinned.insert(key);
            }
        }
        self.manual = !self.pinned.is_empty();
    }
    fn keeps(&self, field: Field) -> bool {
        self.manual && (self.pinned.is_empty() || self.pinned.contains(&field))
    }
    fn apply(&self, old: &Entry, refreshed: &mut Entry) {
        let keep = |field| self.keeps(field);
        if keep(Field::Title) {
            refreshed.title.clone_from(&old.title);
        }
        if keep(Field::Artist) {
            refreshed.artist.clone_from(&old.artist);
        }
        if keep(Field::Key) {
            refreshed.key.clone_from(&old.key);
        }
        if keep(Field::Grid) {
            refreshed.tagged = old.tagged;
            refreshed.has_grid = old.has_grid;
            refreshed.marks.bpm = old.marks.bpm;
            refreshed.marks.grid = old.marks.grid;
        }
        if keep(Field::Phrases) {
            refreshed.marks.bar_offset = old.marks.bar_offset;
            refreshed.marks.phrase_offset = old.marks.phrase_offset;
        }
        if keep(Field::Cue) {
            refreshed.marks.cue = old.marks.cue;
        }
        if keep(Field::Drop) {
            refreshed.marks.drop = old.marks.drop;
        }
    }
}
/// The same track can be on two decks with different saved or recalled
/// grids. Only borrow grid provenance from the row if it still matches.
#[derive(Clone, Copy, PartialEq, Debug)]
enum CueBasis {
    Detected,
    Grid,
    Phrases,
}
fn cue_basis(marks: Marks, entry: &Entry, notes: Option<&Notes>, linked_grid: bool) -> CueBasis {
    let same = entry.marks.bpm == marks.bpm && entry.marks.grid == marks.grid;
    if marks.bar_offset != 0
        || marks.phrase_offset != 0
        || (same
            && entry.marks.bar_offset == marks.bar_offset
            && entry.marks.phrase_offset == marks.phrase_offset
            && notes.is_some_and(|n| n.keeps(Field::Phrases)))
    {
        CueBasis::Phrases
    } else if marks.grid != 0.
        || (same && (entry.has_grid || linked_grid || notes.is_some_and(|n| n.keeps(Field::Grid))))
    {
        CueBasis::Grid
    } else {
        CueBasis::Detected
    }
}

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
    pub local: HashMap<Id, Notes>,
    playlists: Vec<List>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    additions: Vec<additions::Layer>,
    selecta_links: HashMap<String, external::ListSource>,
    private_lists: BTreeSet<String>,
    private_tracks: BTreeSet<String>,
    pub(super) previews_off: bool,
    jumps: [i16; 8],
    jumps2: [i16; 8],
}
pub const DEFAULT_JUMPS: [i16; 8] = [-1, 1, -4, 4, -16, 16, -64, 64];
impl Default for Catalog {
    fn default() -> Self {
        Self {
            linked: None,
            collections: Default::default(),
            native_ids: HashMap::new(),
            beatport: Default::default(),
            linked_only: BTreeSet::new(),
            source_paused: false,
            local: HashMap::new(),
            playlists: vec![],
            additions: vec![],
            selecta_links: HashMap::new(),
            private_lists: BTreeSet::new(),
            private_tracks: BTreeSet::new(),
            previews_off: false,
            jumps: DEFAULT_JUMPS,
            jumps2: [-2, 2, -8, 8, -32, 32, -128, 128],
        }
    }
}
impl Catalog {
    pub(super) fn jumps(&self) -> [[i16; 8]; 2] {
        [self.jumps, self.jumps2]
    }
    fn sources(&self) -> impl Iterator<Item = &Linked> {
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
        let notes = self.local.get(&id);
        if let Some(c) = notes.and_then(|n| n.cues.iter().find(|c| c.slot == Some(slot))) {
            return Some(c);
        }
        self.imported(id)
            .find(|c| c.slot == Some(slot) && !notes.is_some_and(|n| n.hidden.contains(&c.key)))
    }
    fn local_cue(&mut self, id: Id, at: u64, slot: Option<usize>, name: String) -> Result<()> {
        ensure!(slot.is_none_or(|p| p < 16), "Unknown pad");
        let notes = self.local.entry(id).or_default();
        ensure!(
            !notes.cues.iter().any(|c| if let Some(i) = slot {
                c.slot == Some(i)
            } else {
                c.slot.is_none() && c.at == at
            }),
            "Cue already exists"
        );
        notes.cues.push(Cue {
            key: format!("mine-{:016x}", rand::random::<u64>()),
            name: name.trim().chars().take(128).collect(),
            at,
            end: None,
            slot,
            kind: "cue".into(),
        });
        notes.cues.sort_by_key(|c| c.at);
        Ok(())
    }
    fn style_cue(&mut self, id: Id, key: &str, style: Option<CueStyle>) -> Result<()> {
        let external = self.imported(id).any(|c| c.key == key);
        let notes = self.local.entry(id).or_default();
        ensure!(
            external || notes.cues.iter().any(|c| c.key == key),
            "Cue not found"
        );
        if let Some(art) = style {
            notes.styles.insert(key.into(), art);
        } else {
            notes.styles.remove(key);
        }
        Ok(())
    }
    fn change_cue(&mut self, id: Id, key: &str, action: &str, name: &str) -> Result<()> {
        let external = self.imported(id).any(|c| c.key == key);
        let notes = self.local.entry(id).or_default();
        match action {
            "hide" if external => {
                notes.hidden.insert(key.to_string());
            }
            "restore" if external => {
                notes.hidden.remove(key);
            }
            "remove" if !external => {
                ensure!(notes.cues.iter().any(|p| p.key == key), "Cue not found");
                notes.cues.retain(|c| c.key != key);
                notes.styles.remove(key);
            }
            "rename" if !external => {
                notes
                    .cues
                    .iter_mut()
                    .find(|c| c.key == key)
                    .context("Cue not found")?
                    .name = name.trim().chars().take(128).collect();
            }
            _ => bail!("Imported cues can only be hidden or restored"),
        }
        Ok(())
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
    pub(super) fn protected(&self, id: Id) -> bool {
        if self.private_lists.is_empty() && self.private_tracks.is_empty() {
            return false;
        }
        if self
            .added_tracks()
            .any(|(key, track)| track == id && self.private_lists.contains(key))
        {
            return true;
        }
        let id = id.to_string();
        self.private_tracks.contains(&id)
            || self
                .lists()
                .any(|l| self.private_lists.contains(&l.key) && l.ids.contains(&id))
    }
    pub(super) fn automatic(&self, id: Id) -> bool {
        !self.previews_off && !self.protected(id)
    }
    fn privacy(&mut self, v: &Value, lib: &Library) -> Result<()> {
        let private: bool = field(v, "private")?;
        let (set, value) = if let Some(key) = v["key"].as_str() {
            ensure!(
                self.lists().any(|l| l.key == key),
                "Select an existing playlist"
            );
            (&mut self.private_lists, key.to_string())
        } else {
            let id = field(v, "id")?;
            lib.lookup(id)?;
            (&mut self.private_tracks, id.to_string())
        };
        if private {
            set.insert(value);
        } else {
            set.remove(&value);
        }
        Ok(())
    }
    fn list(&mut self, v: &Value, lib: &Library, originals: Option<&[List]>) -> Result<()> {
        use selecta_room::playlists::Edit;
        let edit: Edit = serde_json::from_value(v.clone())?;
        let merged = match &edit {
            Edit::Duplicate { key, .. } => self.source_list(key).and_then(|(s, _)| {
                self.copy_including_additions(key, originals.unwrap_or(&s.lists))
                    .or_else(|| s.lists.iter().find(|l| l.key == *key).cloned())
            }),
            _ => None,
        };
        edit.apply(
            &mut self.playlists,
            merged.as_slice(),
            lib,
            format!("mine-{:016x}", rand::random::<u64>()),
        )?;
        self.selecta_links
            .retain(|key, _| self.playlists.iter().any(|l| l.key == *key));
        Ok(())
    }
}

#[derive(Clone, Copy, Default, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Bank {
    #[default]
    Jump,
    Hot,
    Loop,
    Fx,
    Fx2,
    Keyboard,
    Key,
    Sampler,
}
impl Bank {
    const MODES: [Self; 8] = [
        Self::Hot,
        Self::Fx,
        Self::Jump,
        Self::Sampler,
        Self::Keyboard,
        Self::Fx2,
        Self::Loop,
        Self::Key,
    ];
    pub(super) fn from_mode(n: u8) -> Result<Self> {
        Self::MODES
            .get(n as usize)
            .copied()
            .context("Unknown pad mode")
    }
    pub(super) fn code(self) -> u8 {
        Self::MODES.iter().position(|v| *v == self).unwrap_or(2) as u8
    }
}
#[derive(Clone, Copy)]
pub(super) struct Repeat {
    pub change: Change,
    pub next: std::time::Instant,
    pub until: std::time::Instant,
}
#[derive(Default, Serialize)]
pub(super) struct Pads {
    pub dual: [bool; 2],
    pub layer_key: [bool; 2],
    #[serde(skip)]
    pub links: [(Id, u64); DECKS],
    #[serde(skip)]
    pub repeats: [Option<Repeat>; DECKS],
    pub banks: [Bank; DECKS],
    pub pages: [u8; DECKS],
    pub flash: [u32; DECKS],
    pub quant: [bool; DECKS],
    pub layer: [bool; DECKS],
    pub shift: [bool; DECKS],
    pub bend_only: [bool; DECKS],
    #[serde(skip)]
    pub time: [Option<bool>; DECKS],
    #[serde(skip)]
    pub classic: bool,
    #[serde(skip)]
    pub beat_blocked: bool,
    #[serde(skip)]
    pub owners: [u8; DECKS],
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
                    let total = *n;
                    ledger.recent.retain(|(token, _)| *token != id);
                    ledger.recent.push_front((id, total));
                    ledger.recent.truncate(8);
                }
            })?;
        Ok(Self { tx, record })
    }
}

fn nearest_memory_beat(d: &Deck) -> u64 {
    // Keep the cue on a real beat even where the closest grid line lies
    // just before the start or beyond the end of this edit.
    let last = d.length.saturating_sub(1) as f64;
    let mut at = d.marks.snap(d.pos.clamp(0., last));
    if at.round() < 0. {
        at += beat(d.marks.bpm);
    } else if at.round() > last {
        at -= beat(d.marks.bpm);
    }
    at.round().clamp(0., last) as u64
}

fn select_point(i: usize, d: &Deck, point: &Cue) -> Result<Change> {
    ensure!(
        point.at < d.length as u64
            && point
                .end
                .is_none_or(|f| f > point.at && f <= d.length as u64),
        "Cue is outside this exact edit"
    );
    let mut change = Change::new(
        i,
        if point.end.is_some() {
            Op::CueLoop
        } else {
            Op::Seek
        },
        point.at as f64,
    )
    .on(d);
    change.loop_end = point.end;
    Ok(change)
}

impl Desk {
    pub(super) fn panel(&self, v: &mut Value) {
        v["pads"] = json!(*self.pads.lock());
        let pending = *self.native.pending.lock();
        if pending.iter().any(Option::is_some) {
            v["checking"] = json!(pending.map(|p| p.is_some()))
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
    pub(super) fn collection(&self) -> Value {
        let (mut view, mut songs) = {
            let data = self.data.lock();
            let catalog = &data.catalog;
            let mut songs = self.lib.list();
            if !catalog.linked_only.is_empty() {
                let mut inactive = catalog.linked_only.clone();
                for source in catalog.sources() {
                    for key in source.items.keys() {
                        inactive.remove(key);
                    }
                }
                for (_, id) in catalog.added_tracks() {
                    inactive.remove(&id.to_string());
                }
                for list in &catalog.playlists {
                    for key in &list.ids {
                        inactive.remove(key);
                    }
                }
                if !inactive.is_empty() {
                    songs.retain(|row| !inactive.contains(&row.id.to_string()));
                }
            }
            let view = json!({"links":data.links,"catalog":catalog,"generation":self.generation.load(Ordering::Relaxed)});
            (view, songs)
        };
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
        view["totals"] = json!(self.plays.record.lock().totals);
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
        let (clip, marks) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            if s.status.lock().role != Actor::Solo {
                return Ok(Value::Null);
            }
            let live = s.live.lock();
            let d = live.mix.board.decks[side];
            if d.id != id || d.rev != rev || !d.ready() {
                return Ok(Value::Null);
            }
            (live.mix.clips[side].clone(), d.marks)
        };
        // Never fetch audio or hold the live lock while measuring a track.
        let Some(clip) = clip.filter(|c| c.id == id && !c.data.is_empty()) else {
            return Ok(Value::Null);
        };
        let draft = self.lib.measure(&clip);
        // The estimate belongs to the file. Two decks may use different
        // downbeats or phrase offsets on that very same edit.
        let mut changed = false;
        let basis = {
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
            // Persist only the grid accepted at load time. An edited
            // row, even on the other deck, always wins.
            if let Some(a) = &draft
                && a.recommended
                && d.marks == marks
                && marks == a.grid_for(Marks::default())
                && !local.is_some_and(|n| n.manual)
                && linked.is_none()
                && !e.tagged
                && e.marks == Marks::default()
            {
                e.marks = marks;
                e.tagged = true;
                e.has_grid = true;
                changed = true;
            }
            cue_basis(
                marks,
                e,
                local,
                linked.is_some_and(|l| !l.tempos.is_empty()),
            )
        };
        if changed {
            self.persist_library()?;
        }
        let cues = if basis != CueBasis::Detected {
            rhythm::cues_for_grid(
                &clip.peaks,
                Clip::peak_stride(clip.data.len()),
                clip.data.len(),
                marks,
                basis == CueBasis::Phrases,
            )
            .unwrap_or_default()
        } else {
            draft.as_ref().map_or_else(Vec::new, |a| a.cues.clone())
        };
        Ok(json!({"analysis":draft,"suggestions":cues, "onGrid":basis!=CueBasis::Detected}))
    }
    fn persist_library(&self) -> Result<()> {
        self.save()?;
        self.generation.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }
    fn import_source(&self, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        if v.get("provider").is_some() {
            return self.other_library(v);
        }
        let method = field::<String>(v, "method")?;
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
            let choices=self.data.lock().catalog.beatport.clone();
            let mut known=self.lib.list();
            known.extend(import.audio.iter().cloned());
            exchange::beatport::project(&mut import.source.items,&mut import.source.lists,&choices,&known,false);
            import.source.missing=import.source.items.values().filter(|i|!i.issue.is_empty()).count();
            let report = json!({"items":import.source.items.len(),"lists":import.source.lists.len(),"missing":import.source.missing,"skipped":import.source.skipped_refs});
            let _guard=self.native.resolving.lock();
            {
                let mut data=self.data.lock();
                data.catalog.merge(&self.lib, import);
                // Keep the previous exact identities across an XML detour.
                // A native reconnect rechecks path and stamp before reusing them.
                if method!="refresh" && method!="rebind" { data.catalog.source_paused=false; }
            }
            self.native.clear();
            self.persist_library()?;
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
    pub(super) fn prepared(&self, i: usize) -> Result<Deck> {
        ensure!(i < DECKS, "Select a deck");
        let mode = self.mode.lock();
        let s = mode.session()?;
        let status = s.status.lock().clone();
        let d = s.live.lock().mix.board.decks[i];
        ensure!(
            d.ready() && status.online,
            "Wait for the selected edit to be ready"
        );
        ensure!(
            d.owner.is_none() || d.owner == Some(status.role),
            "Your friend owns this deck"
        );
        let next = s.planned().decks[i];
        ensure!(
            d.id == next.id && d.rev == next.rev,
            "The selected track changed. Press again"
        );
        Ok(d)
    }
    pub(super) fn bank(&self, i: usize, bank: Bank, page: u8) -> Result<()> {
        ensure!(i < DECKS && page < 2, "Unknown pad page");
        self.mode.lock().session()?;
        let mut p = self.pads.lock();
        p.banks[i] = bank;
        p.pages[i] = page;
        self.preferences.bank(i, bank, page);
        Ok(())
    }
    pub(super) fn pad(
        &self,
        i: usize,
        slot: usize,
        expected: Option<(Id, u64, Bank, u8)>,
        down: bool,
        shift: bool,
    ) -> Result<()> {
        ensure!(slot < 8 && i < DECKS, "Unknown pad");
        let (bank, page) = {
            let p = self.pads.lock();
            (p.banks[i], p.pages[i])
        };
        let (bank, page) = if !down && let Some((_, _, bank, page)) = expected {
            (bank, page)
        } else {
            (bank, page)
        };
        if !down && !matches!(bank, Bank::Fx | Bank::Fx2 | Bank::Keyboard) {
            return Ok(());
        }
        let d = if bank == Bank::Sampler {
            self.mode.lock().session()?.planned().decks[i]
        } else {
            self.prepared(i)?
        };
        ensure!(
            expected.is_none_or(|t| t == (d.id, d.rev, bank, page)) && page < 2,
            "Deck or pad mode changed. Press again"
        );
        let pad = slot + page as usize * 8;
        let signed = if down { 1. } else { -1. };
        let action = match bank {
            Bank::Jump => {
                let data = self.data.lock();
                let beats = if page == 0 {
                    data.catalog.jumps[slot]
                } else {
                    data.catalog.jumps2[slot]
                };
                Some(
                    Change::new(i, Op::BeatJump, (if shift { -beats } else { beats }) as f64)
                        .on(&d),
                )
            }
            Bank::Loop => {
                let beats = (1u32 << slot) as f64 * if page == 0 { 1. } else { 1. / 16. };
                let length = beats * beat(d.marks.bpm);
                let active = d.looping() && ((d.loop_out - d.loop_in) - length).abs() < 0.5;
                Some(Change::new(i, Op::Loop, if active || shift { 0. } else { beats / 4. }).on(&d))
            }
            Bank::Hot => {
                let mut data = self.data.lock();
                if let Some(p) = data.catalog.point(d.id, pad) {
                    Some(select_point(i, &d, p)?)
                } else {
                    ensure!(!shift, "No cue saved here");
                    ensure!(
                        d.pos.round() < d.length as f64,
                        "Choose a point inside the track"
                    );
                    data.catalog.local_cue(
                        d.id,
                        d.pos.round() as u64,
                        Some(pad),
                        format!("Hot cue {}", pad + 1),
                    )?;
                    None
                }
            }
            Bank::Fx | Bank::Fx2 => {
                let index = pad + 1 + if bank == Bank::Fx2 { 16 } else { 0 };
                Some(Change::new(i, Op::PadFx, index as f64 * signed).on(&d))
            }
            Bank::Keyboard => Some(Change::new(i, Op::Keyboard, (pad + 1) as f64 * signed).on(&d)),
            Bank::Key => Some(
                Change::new(i, Op::Transpose, if shift { 0. } else { KEYS[pad] as f64 }).on(&d),
            ),
            Bank::Sampler => Some(
                Change::new(
                    i,
                    Op::Sample,
                    (pad + 1) as f64 * if shift { -1. } else { 1. },
                )
                .on(&d),
            ),
        };
        if let Some(m) = action {
            self.control(m)?
        } else {
            self.persist_library()?
        }
        if down {
            let mut pads = self.pads.lock();
            let counter = pads.flash[i] / 16;
            pads.flash[i] = ((counter + 1) % 1000000) * 16 + slot as u32 + 1;
        }
        Ok(())
    }
    pub(super) fn adjacent_cue(&self, i: usize, forward: bool, hot_only: bool) -> Result<()> {
        let d = self.prepared(i)?;
        let data = self.data.lock();
        let cat = &data.catalog;
        let notes = cat.local.get(&d.id);
        let valid = |at: f64| {
            at >= 0.
                && at < d.length as f64
                && if forward {
                    at > d.pos + 1.
                } else {
                    at < d.pos - 1.
                }
        };
        let cue = cat
            .imported(d.id)
            .filter(|c| {
                !notes.is_some_and(|n| {
                    n.hidden.contains(&c.key)
                        || (c.slot.is_some() && n.cues.iter().any(|other| other.slot == c.slot))
                })
            })
            .chain(notes.into_iter().flat_map(|n| n.cues.iter()))
            .filter(|c| hot_only == c.slot.is_some() && valid(c.at as f64))
            .min_by_key(|c| c.at.abs_diff(d.pos.round() as u64));
        let legacy = [
            Some(d.marks.cue),
            (d.marks.drop > 0.).then_some(d.marks.drop),
        ]
        .into_iter()
        .flatten()
        .filter(|at| !hot_only && valid(*at))
        .min_by(|a, b| (a - d.pos).abs().total_cmp(&(b - d.pos).abs()));
        let m = match (cue, legacy) {
            (Some(point), Some(at)) if (point.at as f64 - d.pos).abs() > (at - d.pos).abs() => {
                Change::new(i, Op::Seek, at).on(&d)
            }
            (Some(point), _) => select_point(i, &d, point)?,
            (None, Some(at)) => Change::new(i, Op::Seek, at).on(&d),
            (None, None) if hot_only => bail!("No further hot cue in that direction"),
            _ => bail!("No further memory cue in that direction"),
        };
        drop(data);
        self.control(m)
    }
    pub(super) fn remember_beat(&self, i: usize, id: Id, rev: u64) -> Result<()> {
        // Capture the audio position before taking the library lock. A repeated
        // press on this beat preserves the cue, including its name and color.
        let d = self.prepared(i)?;
        ensure!(d.id == id && d.rev == rev, "Track changed. Press again.");
        let at = nearest_memory_beat(&d);
        {
            let mut data = self.data.lock();
            if data
                .catalog
                .local
                .get(&id)
                .is_some_and(|notes| notes.cues.iter().any(|c| c.slot.is_none() && c.at == at))
            {
                return Ok(());
            }
            data.catalog.local_cue(id, at, None, String::new())?;
        }
        self.persist_library()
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
        let key = v["key"].as_str().unwrap_or_default();
        let name = v["name"].as_str().unwrap_or_default();
        let action = v["action"].as_str().unwrap_or_default();
        let mut data = self.data.lock();
        let cat = &mut data.catalog;
        match action {
            "go" => {
                let p = cat
                    .local
                    .get(&d.id)
                    .and_then(|n| n.cues.iter().find(|c| c.key == key))
                    .or_else(|| cat.imported(d.id).find(|c| c.key == key))
                    .context("Cue not found")?;
                let m = select_point(i, &d, p)?;
                drop(data);
                return self.control(m);
            }
            "store" => {
                let at = if v.get("at").is_some() {
                    field::<u64>(v, "at")?
                } else {
                    d.pos.round() as u64
                };
                ensure!(at < d.length as u64, "Choose a point inside the track");
                let slot = if v["slot"].is_null() {
                    None
                } else {
                    Some(field(v, "slot")?)
                };
                cat.local_cue(d.id, at, slot, name.to_owned())?
            }
            "style" => cat.style_cue(d.id, key, field(v, "style")?)?,
            _ => cat.change_cue(d.id, key, action, name)?,
        }
        drop(data);
        self.persist_library()
    }
    pub(super) fn library_request(&self, cmd: &str, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        match cmd {
            "xml" => return self.import_source(v),
            "cancel_xml" | "cancel_import" => self.importing.lock().cancel = true,
            "privacy" | "previews" => {
                {
                    let mut data = self.data.lock();
                    if cmd == "privacy" {
                        data.catalog.privacy(v, &self.lib)?
                    } else {
                        data.catalog.previews_off = !field::<bool>(v, "enabled")?;
                    }
                }
                self.persist_library()?;
                self.clear_previews();
            }
            "playlist" => {
                if v["action"] == "additions" {
                    return self.edit_additions(v);
                }
                if v["action"] == "duplicate"
                    && v["key"].as_str().is_some_and(|k| {
                        ["rk-list-", "serato-list-", "vdj-list-"]
                            .iter()
                            .any(|p| k.starts_with(p))
                    })
                {
                    return self.copy_playlist(v);
                }
                self.data.lock().catalog.list(v, &self.lib, None)?;
                self.persist_library()?;
                self.clear_previews();
            }
            "cues" => self.cue_action(v)?,
            "pads" => {
                let jumps = field::<[i16; 8]>(v, "jumps")?;
                ensure!(
                    jumps.iter().all(|x| (-512..=512).contains(x) && *x != 0),
                    "Use non-zero jumps from -512 to 512 beats"
                );
                let other: Option<[i16; 8]> =
                    v.get("jumps2").map(|_| field(v, "jumps2")).transpose()?;
                ensure!(
                    other.is_none_or(|j| j.iter().all(|x| (-512..=512).contains(x) && *x != 0)),
                    "Check the second page of jumps"
                );
                match v["page"].as_u64().unwrap_or(0) {
                    0 => {
                        let mut data = self.data.lock();
                        data.catalog.jumps = jumps;
                        if let Some(j) = other {
                            data.catalog.jumps2 = j
                        }
                    }
                    1 => self.data.lock().catalog.jumps2 = jumps,
                    _ => bail!("Unknown jump page"),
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
