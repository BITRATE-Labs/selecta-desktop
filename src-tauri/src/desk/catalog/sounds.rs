//! Which library files hold exactly the same sound. An ID names exact bytes,
//! so a new title or artwork makes another track. Its sound stays the same,
//! and that is how cues, playlists, plays and private marks find their way to
//! the new file. Names never move anything here, and neither does audio that
//! is only similar. Sounds stay in `Sounds.json` on this computer.
use super::*;
use crate::desk::preload::{headroom, local_drive, local_file, volume};
use folders::lookup_key;
use selecta_engine::audio_id;
use std::{
    sync::atomic::AtomicUsize,
    time::{Duration, Instant},
};

pub(super) const STOPPED: &str = "Import stopped. Your library is unchanged";
const FILE: &str = "Sounds.json";
/// The library as it was before the first automatic change, never replaced.
const BEFORE: &str = "collection.before-kept-cues.json";

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Book {
    /// Keyed by exact bytes, so nothing here goes out of date.
    known: HashMap<Id, String>,
    /// The disk each file was last read from.
    volumes: HashMap<Id, u64>,
    /// The order tracks joined in. Zero once the DJ or a comparison with
    /// every private track has settled whether a track is private.
    arrived: Option<HashMap<Id, u64>>,
}
#[derive(Default)]
pub(in crate::desk) struct Sounds {
    book: Mutex<Book>,
    unsaved: AtomicUsize,
    /// Imports, the window and the background reader all save.
    saving: Mutex<()>,
    /// Which edit a path shared by several rows holds, by file stamp.
    owners: Mutex<HashMap<PathBuf, (String, Id)>>,
}
impl Sounds {
    pub fn open(root: &Path, library: &Library) -> Self {
        let mut book: Book = fs::read(root.join(FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let first = book.arrived.is_none();
        if first {
            // What the DJ shares already stays shared.
            let entries = library.entries.read();
            book.arrived = Some(entries.keys().map(|id| (*id, 0)).collect());
        }
        let sounds = Self {
            book: Mutex::new(book),
            ..Default::default()
        };
        if first {
            let _ = sounds.save(root);
        }
        sounds
    }
    pub(super) fn save(&self, root: &Path) -> Result<()> {
        let _one = self.saving.lock();
        let (bytes, saved) = {
            let book = self.book.lock();
            (
                serde_json::to_vec(&*book)?,
                self.unsaved.load(Ordering::Relaxed),
            )
        };
        let tmp = root.join("Sounds.tmp");
        fs::write(&tmp, bytes)?;
        fs::rename(tmp, root.join(FILE))?;
        self.unsaved.fetch_sub(saved, Ordering::Relaxed);
        Ok(())
    }
    fn knows(&self, id: Id) -> bool {
        self.book.lock().known.contains_key(&id)
    }
    /// Read one file and remember its sound.
    fn read(&self, entry: &Entry, current: &dyn Fn() -> bool) -> Result<()> {
        let stamp = exchange::stamp(&entry.path)?;
        let sound = audio_id::sound(&entry.path, entry.id, current)?;
        self.owners
            .lock()
            .insert(entry.path.clone(), (stamp, entry.id));
        self.locate(entry);
        self.book.lock().known.insert(entry.id, sound);
        self.unsaved.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }
    /// Remember which disk a file was just read from.
    fn locate(&self, entry: &Entry) {
        if let Some(disk) = volume(&entry.path)
            && self.book.lock().volumes.insert(entry.id, disk) != Some(disk)
        {
            self.unsaved.fetch_add(1, Ordering::Relaxed);
        }
    }
    /// Number the tracks that joined since the last call.
    fn number(&self, library: &Library) {
        let mut book = self.book.lock();
        let arrived = book.arrived.get_or_insert_default();
        let next = arrived.values().max().map_or(1, |n| n + 1);
        for id in library.entries.read().keys() {
            arrived.entry(*id).or_insert_with(|| {
                self.unsaved.fetch_add(1, Ordering::Relaxed);
                next
            });
        }
    }
    /// Never lock these again because of another copy.
    pub(super) fn settle(&self, ids: &[Id]) {
        let mut book = self.book.lock();
        let arrived = book.arrived.get_or_insert_default();
        for id in ids {
            if arrived.insert(*id, 0) != Some(0) {
                self.unsaved.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
    /// A file that is really gone: its folder's disk is the one it was read
    /// from. A drive that isn't connected doesn't count, and neither does
    /// another one under the same letter.
    fn gone(&self, id: Id, path: &Path) -> bool {
        let disk = self.book.lock().volumes.get(&id).copied();
        disk.is_some()
            && local_drive(path)
            && path
                .symlink_metadata()
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
            && volume(path) == disk
    }
    fn holds(&self, path: &Path, id: Id) -> bool {
        let Ok(stamp) = exchange::stamp(path) else {
            return false;
        };
        let seen = self.owners.lock().get(path).cloned();
        if let Some((at, owner)) = seen
            && at == stamp
        {
            return owner == id;
        }
        let Ok(owner) = scan(path).map(|e| e.id) else {
            return false;
        };
        self.owners.lock().insert(path.into(), (stamp, owner));
        owner == id
    }
}
/// Whether the audio fits in memory beside whatever else is running.
fn room_for(path: &Path) -> bool {
    // The file, and a working copy for some formats.
    let size = path.metadata().map_or(0, |m| m.len());
    headroom(1200 + (size >> 19))
}

/// What the headers say about a file, to skip reading most others.
struct Outline {
    id: Id,
    path: PathBuf,
    seconds: Option<f64>,
    mp3: bool,
    private: bool,
}
impl Outline {
    fn new(e: &Entry, private: bool) -> Self {
        Self {
            id: e.id,
            path: e.path.clone(),
            seconds: e.meta.get("TotalTime").and_then(|s| s.parse().ok()),
            mp3: e
                .path
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("mp3")),
            private,
        }
    }
    /// Whether both lengths are exact and equal. Linked libraries round
    /// theirs to a second, and an MP3 may only have an estimate.
    fn same_length(&self, other: &Self) -> bool {
        self.seconds.zip(other.seconds).is_some_and(|(a, b)| {
            let rounded = a.fract() == 0. || b.fract() == 0.;
            let slack = match (rounded, self.mp3) {
                (true, _) => 1.01,
                (_, true) => 0.1,
                _ => 0.01,
            };
            (a - b).abs() <= slack
        })
    }
}
#[derive(Default)]
struct Outlines(HashMap<Option<i64>, Vec<Outline>>);
impl Outlines {
    fn second(o: &Outline) -> Option<i64> {
        o.seconds.map(|s| s.round() as i64)
    }
    fn add(&mut self, o: Outline) {
        self.0.entry(Self::second(&o)).or_default().push(o);
    }
    /// Files that may hold the same sound. An unknown length fits any other.
    fn like<'a>(&'a self, o: &'a Outline) -> impl Iterator<Item = &'a Outline> {
        let keys = match Self::second(o) {
            Some(n) => vec![None, Some(n - 1), Some(n), Some(n + 1)],
            None => self.0.keys().copied().collect(),
        };
        keys.into_iter()
            .filter_map(|n| self.0.get(&n))
            .flatten()
            .filter(|other| other.id != o.id && other.mp3 == o.mp3)
    }
}

/// Two library tracks with one sound, where the older file is gone or now
/// holds the new one.
struct Pair {
    old: Id,
    new: Id,
    stamp: Option<String>,
}
/// Files just read from disk, and how they came in.
#[derive(Default)]
pub(super) struct Arrival {
    pub files: Vec<Entry>,
    /// Those the library didn't have before.
    pub new: HashSet<Id>,
    /// Private only because Selecta found them by itself.
    pub unasked: bool,
}
pub(super) struct Plan {
    pairs: Vec<Pair>,
    /// New copies of private tracks.
    locks: Vec<Id>,
    /// Tracks compared with every private one, and new versions of shared ones.
    pub(super) settled: Vec<Id>,
    fresh: Vec<Id>,
    /// Private only because Selecta found them by itself.
    found: HashSet<Id>,
    /// Those of them that are new versions of files the DJ shares. The older
    /// one may still be on a deck, so there need not be a pair.
    lifted: Vec<Id>,
}

pub(super) fn kept_line(n: usize) -> String {
    format!(
        "Kept your cues and playlists for {n} changed file{}.",
        if n == 1 { "" } else { "s" }
    )
}

/// The track that took over from an older version of its file.
pub(super) fn current(replaced: &HashMap<Id, Id>, mut id: Id) -> Id {
    // Bounded, so a damaged file can't loop here.
    for _ in 0..replaced.len() {
        let Some(next) = replaced.get(&id) else {
            break;
        };
        id = *next;
    }
    id
}
impl Catalog {
    pub(in crate::desk) fn replaced(&self) -> &HashMap<Id, Id> {
        &self.replaced
    }
    pub(super) fn retired(&self, id: Id) -> bool {
        self.replaced.contains_key(&id) && {
            let key = id.to_string();
            !self.sources().any(|s| s.items.contains_key(&key))
        }
    }
    /// Tracks the DJ has done something with.
    fn worked(&self) -> HashSet<Id> {
        let listed = self.playlists.iter().flat_map(|l| &l.ids);
        let private = self.private_ids();
        listed
            .chain(&private)
            .filter_map(|id| Id::try_from(id.clone()).ok())
            .chain(self.local.keys().copied())
            .chain(self.added_tracks().map(|(_, id)| id))
            .chain(self.beatport.pinned.values().flatten().copied())
            .chain(self.beatport.files.keys().copied())
            .collect()
    }
    /// Move the DJ's work from the old version to the new one. The old row
    /// and its notes stay in the library file, out of sight. `later` means
    /// the old one has a later state of the same work. True if everything
    /// there was to move did.
    fn take_over(&mut self, entries: &mut HashMap<Id, Entry>, pair: &Pair, later: bool) -> bool {
        let (old, new) = (pair.old, pair.new);
        let (Some(from), Some(to)) = (entries.get(&old).cloned(), entries.get_mut(&new)) else {
            return false;
        };
        let theirs = self.local.get(&old).cloned().unwrap_or_default();
        let own = self.local.get(&new).cloned().unwrap_or_default();
        let mut moved = theirs != shared::Notes::default();
        let mut stayed = false;
        if moved {
            let notes = if later {
                theirs.apply(&from, to);
                theirs
            } else {
                let mut notes = own.clone();
                stayed = notes.inherit(&theirs, &from, to);
                notes
            };
            self.local.insert(new, notes);
        }
        if stayed {
            self.apart.insert(old);
        }
        let (mine, marks) = (to.marks, from.marks);
        let keeps = |field| !later && own.keeps(field);
        if (from.has_grid || marks.grid != 0.)
            && (later || !to.has_grid)
            && !keeps(shared::Field::Grid)
        {
            to.marks = marks;
            if keeps(shared::Field::Phrases) {
                to.marks.bar_offset = mine.bar_offset;
                to.marks.phrase_offset = mine.phrase_offset;
            }
            (to.tagged, to.has_grid) = (from.tagged, from.has_grid);
            if let Some(source) = from.meta.get("SelectaGridSource") {
                to.meta.insert("SelectaGridSource".into(), source.clone());
            }
        }
        let either = |field, mine: f64, old: f64| {
            if !keeps(field) && (later || mine == 0.) {
                old
            } else {
                mine
            }
        };
        to.marks.cue = either(shared::Field::Cue, mine.cue, marks.cue);
        to.marks.drop = either(shared::Field::Drop, mine.drop, marks.drop);
        if to.key.trim().is_empty() {
            to.key.clone_from(&from.key);
            if let Some(how) = from.meta.get("KeyAnalysis") {
                to.meta.insert("KeyAnalysis".into(), how.clone());
            }
        }
        if let Some(day) = from.meta.get("DateAdded") {
            to.meta.insert("DateAdded".into(), day.clone());
        }

        let (was, now) = (old.to_string(), new.to_string());
        for id in self.playlists.iter_mut().flat_map(|l| &mut l.ids) {
            if *id == was {
                id.clone_from(&now);
                moved = true;
            }
        }
        moved |= self.move_additions(old, new);
        let bp = &mut self.beatport;
        if !bp.pinned.values().any(|e| *e == Some(new)) {
            for edit in bp.pinned.values_mut().filter(|e| **e == Some(old)) {
                *edit = Some(new);
                moved = true;
            }
        }
        for pick in bp.automatic.values_mut() {
            for edit in [&mut pick.edit, &mut pick.anchor] {
                if *edit == old {
                    *edit = new;
                }
            }
        }
        if let Some(track) = bp.files.get(&old).cloned() {
            bp.files.entry(new).or_insert(track);
        }
        if let Some(stamp) = &pair.stamp
            && bp.stamps.contains_key(&old)
        {
            bp.stamps.insert(new, stamp.clone());
        }
        if !self.linked_only.contains(&was) {
            self.linked_only.remove(&now);
        }
        self.replaced.insert(old, new);
        moved && !stayed
    }
}
impl Data {
    /// Returns how many changed files kept some work.
    pub(super) fn follow_sounds(
        &mut self,
        entries: &mut HashMap<Id, Entry>,
        plan: &Plan,
        editions: &[Arc<rekordbox::Edition>],
    ) -> usize {
        let cat = &mut self.catalog;
        // An earlier version came back, such as a file restored from a
        // backup. It is current again, and what replaced it had later work,
        // unless cues stayed behind on the way there.
        let mut returned = HashMap::new();
        for id in &plan.fresh {
            let (mut latest, mut whole) = (*id, true);
            // Bounded, so a damaged file can't loop here.
            for _ in 0..cat.replaced.len() {
                let Some(next) = cat.replaced.get(&latest) else {
                    break;
                };
                whole &= !cat.apart.contains(&latest);
                latest = *next;
            }
            if cat.replaced.remove(id).is_some() {
                cat.apart.remove(id);
                returned.insert(*id, (latest, whole));
            }
        }
        // One private older version is enough, in any order.
        let before = cat.private_before(&plan.found);
        let private: HashSet<Id> = plan
            .pairs
            .iter()
            .filter(|p| before.contains(&p.old.to_string()))
            .map(|p| p.new)
            .collect();
        for id in &plan.lifted {
            cat.private_tracks.remove(&id.to_string());
        }
        let own = cat.own_marks();
        let mut kept = 0;
        for pair in &plan.pairs {
            let later = returned.get(&pair.new) == Some(&(pair.old, true));
            kept += usize::from(cat.take_over(entries, pair, later));
            // A private playlist now names only the new version. Should the
            // old file come back, it is private for as long as that one is.
            let (was, now) = (pair.old.to_string(), pair.new.to_string());
            if own.contains(&was) && !cat.private_tracks.contains(&was) {
                for from in cat.private_from.values_mut().filter(|f| **f == was) {
                    from.clone_from(&now);
                }
                cat.private_from.insert(was, now);
            }
            if plan.found.contains(&pair.new) && !private.contains(&pair.new) {
                cat.private_tracks.remove(&pair.new.to_string());
            }
            let mut links = vec![];
            for link in self.links.iter().filter(|l| l.ids.contains(&pair.old)) {
                let ids = link
                    .ids
                    .map(|id| if id == pair.old { pair.new } else { id });
                if !self.links.iter().any(|l| l.ids == ids) {
                    links.push(Link {
                        ids,
                        marks: link.marks,
                    });
                }
            }
            self.links.extend(links);
        }
        // What the marks and lists cover now, before adding any.
        cat.settle_privacy(entries, editions);
        // Another copy of a private track is private too.
        for id in private.iter().chain(&plan.locks) {
            if !cat.protected(*id) && !cat.unlocked(*id) {
                cat.private_tracks.insert(id.to_string());
            }
        }
        kept
    }
}

impl Desk {
    /// Other tracks with exactly this sound.
    pub(super) fn same_sound(&self, id: Id) -> Vec<Id> {
        let book = self.sounds.book.lock();
        let known = &book.known;
        let Some(sound) = known.get(&id) else {
            return vec![];
        };
        known
            .iter()
            .filter(|(other, s)| **other != id && *s == sound)
            .map(|(other, _)| *other)
            .collect()
    }
    /// The DJ just marked this track private. Library files that could hold
    /// the same sound, but can't be compared until one of the two is read,
    /// count as new again. The background reader takes those first, and
    /// `plan_sounds` locks the ones that match.
    pub(super) fn compare_again(&self, id: Id) {
        let mut marked = Outlines::default();
        let alike: Vec<Id> = {
            let entries = self.lib.entries.read();
            let Some(e) = entries.get(&id).filter(|e| audio_id::has_sound(&e.path)) else {
                return;
            };
            marked.add(Outline::new(e, true));
            entries
                .values()
                .filter(|e| audio_id::has_sound(&e.path))
                .filter(|e| marked.like(&Outline::new(e, false)).next().is_some())
                .map(|e| e.id)
                .collect()
        };
        let mut book = self.sounds.book.lock();
        let Book { known, arrived, .. } = &mut *book;
        let arrived = arrived.get_or_insert_default();
        let next = arrived.values().max().map_or(1, |n| n + 1);
        for other in alike {
            if !(known.contains_key(&id) && known.contains_key(&other)) {
                arrived.insert(other, next);
                self.sounds.unsaved.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
    /// Read the sound of files about to join the library, but only where an
    /// older track of the same length could need it now: one with work whose
    /// file changed, or, with `lock`, one that is private. The rest wait for
    /// a quiet moment. This can run while decks play, so it must stay rare.
    pub(super) fn listen_now(
        &self,
        files: &[Entry],
        lock: bool,
        current: &dyn Fn() -> bool,
        report: impl Fn(usize, usize) -> Result<()>,
    ) -> Result<()> {
        self.sounds.number(&self.lib);
        let mut older = Outlines::default();
        {
            let data = self.data.lock();
            let worked = data.catalog.worked();
            let private = data.catalog.private_ids();
            let book = self.sounds.book.lock();
            for e in self.lib.entries.read().values() {
                let private = lock && private.contains(&e.id.to_string());
                if worked.contains(&e.id)
                    && (private || book.known.contains_key(&e.id))
                    && audio_id::has_sound(&e.path)
                {
                    older.add(Outline::new(e, private));
                }
            }
        }
        let mut wanted: Vec<Entry> = vec![];
        let mut chosen = HashSet::new();
        for file in files {
            ensure!(current(), STOPPED);
            self.sounds.locate(file);
            let outline = Outline::new(file, false);
            if outline.seconds.is_none() || !audio_id::has_sound(&file.path) {
                continue;
            }
            let key = lookup_key(&file.path);
            let mut needed = false;
            for o in older.like(&outline).filter(|o| o.seconds.is_some()) {
                let here = lookup_key(&o.path) == key;
                let copied = o.private && o.same_length(&outline);
                if self.sounds.knows(o.id) {
                    needed |= here || copied || self.sounds.gone(o.id, &o.path);
                } else if copied && !here && local_file(&o.path) {
                    needed = true;
                    if chosen.insert(o.id) {
                        wanted.extend(self.lib.lookup(o.id));
                    }
                }
            }
            if needed && !self.sounds.knows(file.id) && chosen.insert(file.id) {
                wanted.push(file.clone());
            }
        }
        let mut read = false;
        for (i, file) in wanted.iter().enumerate() {
            ensure!(current(), STOPPED);
            report(i, wanted.len())?;
            if room_for(&file.path) {
                // A file that can't be read this way joins as a new track.
                read |= self.sounds.read(file, current).is_ok();
            }
        }
        if read {
            // These sounds can be read again. The import matters more.
            let _ = self.sounds.save(&self.root);
        }
        Ok(())
    }
    /// Compare the library with what is on disk now. Takes no lock during
    /// file access.
    pub(super) fn plan_sounds(&self, arrival: Arrival) -> Plan {
        let fresh: HashMap<Id, &Path> = arrival
            .files
            .iter()
            .map(|e| (e.id, e.path.as_path()))
            .collect();
        let taken: HashMap<String, Id> = fresh.iter().map(|(id, p)| (lookup_key(p), *id)).collect();
        let mut groups: Vec<Vec<(Id, PathBuf)>> = vec![];
        let (mut locks, mut settled, mut lifted) = (vec![], vec![], vec![]);
        let found = if arrival.unasked {
            arrival.new
        } else {
            HashSet::new()
        };
        {
            let (replaced, private) = {
                let data = self.data.lock();
                let cat = &data.catalog;
                (cat.replaced.clone(), cat.private_before(&found))
            };
            let private = |id: Id| private.contains(&id.to_string());
            let book = self.sounds.book.lock();
            let known = &book.known;
            // Files about to join have no number yet, and are the newest.
            let since = |id: Id| {
                let arrived = book.arrived.as_ref();
                arrived
                    .and_then(|a| a.get(&id).copied())
                    .unwrap_or(u64::MAX)
            };
            let mut same: HashMap<&str, Vec<Id>> = HashMap::new();
            for (id, sound) in known.iter() {
                if fresh.contains_key(id) || !replaced.contains_key(id) {
                    same.entry(sound).or_default().push(*id);
                }
            }
            let entries = self.lib.entries.read();
            for ids in same.into_values() {
                if ids.len() < 2 || !(fresh.is_empty() || ids.iter().any(|i| fresh.contains_key(i)))
                {
                    continue;
                }
                let mut rows: Vec<_> = ids
                    .into_iter()
                    .filter_map(|id| {
                        let path = match fresh.get(&id) {
                            Some(path) => path.to_path_buf(),
                            None => entries.get(&id)?.path.clone(),
                        };
                        Some((id, path))
                    })
                    .collect();
                // Nor is a new version of a file the DJ shares beside a private
                // copy. It must stay shared next time too.
                let shared: Vec<_> = rows
                    .iter()
                    .filter(|(id, _)| since(*id) == 0 && !private(*id))
                    .map(|(id, path)| (*id, lookup_key(path)))
                    .collect();
                let carries_on = |new: &(Id, PathBuf)| {
                    fresh.contains_key(&new.0) && {
                        let key = lookup_key(&new.1);
                        shared.iter().any(|(old, k)| *old != new.0 && *k == key)
                    }
                };
                settled.extend(rows.iter().filter(|r| carries_on(r)).map(|(id, _)| *id));
                lifted.extend(rows.iter().filter_map(|(new, path)| {
                    let key = lookup_key(path);
                    let mut before = rows
                        .iter()
                        .filter(|(old, p)| old != new && lookup_key(p) == key)
                        .map(|(old, _)| private(*old))
                        .peekable();
                    (found.contains(new) && before.peek().is_some() && before.all(|p| !p))
                        .then_some(*new)
                }));
                // Only a copy that came later is locked, never the track the
                // DJ already shares.
                locks.extend(
                    rows.iter()
                        .filter(|r| !carries_on(r))
                        .map(|(id, _)| *id)
                        .filter(|new| {
                            since(*new) != 0
                                && !private(*new)
                                && rows.iter().any(|(old, _)| {
                                    old != new && private(*old) && since(*old) <= since(*new)
                                })
                        }),
                );
                // A file just read is the best one to carry on with.
                rows.sort_by_key(|(id, path)| (!fresh.contains_key(id), path.clone()));
                groups.push(rows);
            }
            if fresh.is_empty() {
                let mut unread = Outlines::default();
                for e in entries.values() {
                    if private(e.id) && !known.contains_key(&e.id) && audio_id::has_sound(&e.path) {
                        unread.add(Outline::new(e, true));
                    }
                }
                let waiting = entries.values().filter(|e| since(e.id) != 0);
                let compared = waiting.filter(|e| {
                    !audio_id::has_sound(&e.path)
                        || known.contains_key(&e.id)
                            && unread.like(&Outline::new(e, false)).next().is_none()
                });
                settled.extend(compared.map(|e| e.id));
            }
        }
        // The deck still saves cues under the version it has loaded.
        let loaded: Vec<Id> = match self.mode.lock().session() {
            Ok(s) => s.planned().decks.iter().map(|d| d.id).collect(),
            Err(_) => vec![],
        };
        let mut pairs = vec![];
        for rows in groups {
            let keys: Vec<_> = rows.iter().map(|(_, p)| lookup_key(p)).collect();
            let there: Vec<bool> = rows
                .iter()
                .zip(&keys)
                .map(|((id, path), key)| {
                    if let Some(owner) = taken.get(key) {
                        return owner == id;
                    }
                    local_file(path)
                        && (keys.iter().filter(|k| *k == key).count() == 1
                            || self.sounds.holds(path, *id))
                })
                .collect();
            for (o, (old, path)) in rows.iter().enumerate() {
                if there[o] {
                    continue;
                }
                let Some(n) = (0..rows.len())
                    .filter(|n| there[*n])
                    .min_by_key(|n| (keys[*n] != keys[o], *n))
                else {
                    continue;
                };
                let (new, target) = &rows[n];
                let gone = !loaded.contains(old)
                    && (keys[n] == keys[o]
                        || taken.contains_key(&keys[o])
                        || self.sounds.gone(*old, path));
                if gone {
                    pairs.push(Pair {
                        old: *old,
                        new: *new,
                        stamp: exchange::stamp(target).ok(),
                    });
                }
            }
        }
        Plan {
            pairs,
            locks,
            settled,
            fresh: arrival.files.iter().map(|e| e.id).collect(),
            found,
            lifted,
        }
    }
    /// Whether the plan changes anything. Keeps a copy of the library file
    /// before the first change this feature ever makes.
    pub(super) fn ready_to_follow(&self, plan: &Plan) -> Result<bool> {
        {
            let data = self.data.lock();
            let replaced = &data.catalog.replaced;
            if plan.pairs.is_empty()
                && plan.locks.is_empty()
                && plan.lifted.is_empty()
                && !plan.fresh.iter().any(|id| replaced.contains_key(id))
            {
                return Ok(false);
            }
        }
        let _serialize = self.files.lock();
        let (book, copy) = (self.root.join("collection.json"), self.root.join(BEFORE));
        if book.is_file() && !copy.exists() {
            let tmp = self.root.join("collection.before.tmp");
            fs::copy(book, &tmp)?;
            fs::rename(tmp, copy)?;
        }
        Ok(true)
    }
    /// Carry work over to files already in the library.
    pub(super) fn follow_sounds(&self, arrival: Arrival) -> Result<usize> {
        let plan = self.plan_sounds(arrival);
        if !self.ready_to_follow(&plan)? {
            self.sounds.settle(&plan.settled);
            return Ok(0);
        }
        let kept = self.change(|data| {
            Ok(data.follow_sounds(
                &mut self.lib.entries.write(),
                &plan,
                &self.native.editions(),
            ))
        })?;
        self.sounds.settle(&plan.settled);
        self.sounds_followed();
        Ok(kept)
    }
    pub(super) fn sounds_followed(&self) {
        let replaced = self.data.lock().catalog.replaced.clone();
        self.plays.follow(&replaced);
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.clear_previews();
    }
}

/// How long matches wait for one save together, and how often to look for
/// files that were deleted.
const PERIOD: Duration = Duration::from_secs(30);

/// Reads sounds while nothing plays, one file at a time, on the music
/// folders' low-priority thread.
#[derive(Default)]
pub(super) struct Listener {
    queue: VecDeque<Id>,
    generation: Option<u64>,
    failed: HashSet<Id>,
    /// When a file just read first matched another track.
    matched: Option<Instant>,
    checked: Option<Instant>,
}
impl Listener {
    /// Files still to read, those with something to lose first.
    fn plan(&mut self, desk: &Desk) {
        let generation = desk.generation.load(Ordering::Acquire);
        if self.generation == Some(generation) {
            return;
        }
        self.generation = Some(generation);
        desk.sounds.number(&desk.lib);
        let data = desk.data.lock();
        let worked = data.catalog.worked();
        let book = desk.sounds.book.lock();
        let settled = |id| book.arrived.as_ref().is_some_and(|a| a.get(id) == Some(&0));
        let mut rows = vec![];
        for e in desk.lib.entries.read().values() {
            if !book.known.contains_key(&e.id)
                && audio_id::has_sound(&e.path)
                && !self.failed.contains(&e.id)
            {
                let linked = data.catalog.linked_only.contains(&e.id.to_string());
                rows.push((settled(&e.id), !worked.contains(&e.id), linked, e.id));
            }
        }
        rows.sort_by_key(|(settled, idle, linked, _)| (*settled, *idle, *linked));
        self.queue = rows.into_iter().map(|(.., id)| id).collect();
    }
    fn save(&self, desk: &Desk, least: usize) {
        if desk.sounds.unsaved.load(Ordering::Relaxed) >= least {
            let _ = desk.sounds.save(&desk.root);
        }
    }
    /// Read one file. True when there is more to do right away.
    pub(super) fn turn(&mut self, desk: &Desk) -> bool {
        if !desk.music_idle() {
            // A new copy of a private track must not wait: a room may open.
            if self.matched.is_some() {
                self.follow(desk);
            }
            self.save(desk, 1);
            return false;
        }
        self.plan(desk);
        while let Some(id) = self.queue.pop_front() {
            let Ok(entry) = desk.lib.lookup(id) else {
                continue;
            };
            if !local_file(&entry.path) || desk.sounds.knows(id) {
                continue;
            }
            if !room_for(&entry.path) {
                self.queue.push_back(id);
                return false;
            }
            let current = beatport::music::polled(|| desk.music_idle());
            if desk.sounds.read(&entry, &current).is_err() {
                if !current() {
                    self.queue.push_front(id);
                    return false;
                }
                // Changed or unreadable. Not again until the next start.
                self.failed.insert(id);
                return true;
            }
            self.save(desk, 32);
            if self.matched.is_none() && !desk.same_sound(id).is_empty() {
                self.matched = Some(Instant::now());
            }
            if self.matched.is_some_and(|t| t.elapsed() >= PERIOD) {
                self.follow(desk);
            }
            return true;
        }
        // Someone may delete the old copy long after converting it.
        if self.matched.is_some() || self.checked.is_none_or(|t| t.elapsed() >= PERIOD) {
            self.follow(desk);
            self.checked = Some(Instant::now());
        }
        self.save(desk, 1);
        false
    }
    /// One save for everything found so far.
    fn follow(&mut self, desk: &Desk) {
        self.matched = None;
        match desk.follow_sounds(Arrival::default()) {
            Ok(0) => (),
            Ok(n) => desk.warn(kept_line(n)),
            Err(e) => desk.warn(format!("Could not save your library. {e}")),
        }
    }
}

#[cfg(test)]
mod tests;
