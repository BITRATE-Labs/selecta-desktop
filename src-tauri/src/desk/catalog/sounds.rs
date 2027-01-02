//! Which library files hold exactly the same sound. An ID names exact bytes,
//! so a new title or artwork makes another track. Its sound stays the same,
//! and that is how cues, playlists, plays and private marks find their way to
//! the new file. Names never move anything here, and neither does audio that
//! is only similar. Sounds stay in `Sounds.json` on this computer.
use super::*;
use crate::desk::preload::{headroom, local_drive, local_file, volume};
use folders::lookup_key;
use selecta_engine::audio_id;
use selecta_room::stage::Card;
use std::{
    sync::atomic::AtomicUsize,
    time::{Duration, Instant},
};

mod compare;
mod inherit;
pub(super) const STOPPED: &str = "Import stopped";
const FILE: &str = "Sounds.json";
/// The library as it was before the first automatic change, never replaced.
const BEFORE: &str = "collection.before-kept-cues.json";

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Book {
    /// Keyed by exact bytes, so nothing here goes out of date.
    known: HashMap<Id, String>,
    /// Derived locally for matching a page without searching the whole
    /// library for every waiting row.
    #[serde(skip)]
    by_sound: HashMap<String, Vec<Id>>,
    /// The disk each file was last read from.
    volumes: HashMap<Id, u64>,
    /// The order tracks joined in. Zero once the DJ or a comparison with
    /// every private track has settled whether a track is private.
    arrived: Option<HashMap<Id, u64>>,
}
#[derive(Default)]
pub(in crate::desk) struct Sounds {
    book: Mutex<Book>,
    #[cfg(test)]
    test_free_mib: Mutex<Option<u64>>,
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
        for (id, sound) in &book.known {
            book.by_sound.entry(sound.clone()).or_default().push(*id);
        }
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
    /// The arrival order determines which copies inherit private marks.
    /// A snapshot for another setup must not mark our own changes as saved.
    pub(in crate::desk) fn profile_bytes(&self) -> Result<Vec<u8>> {
        Ok(serde_json::to_vec(&*self.book.lock())?)
    }

    pub(in crate::desk) fn check_profile(bytes: &[u8]) -> Result<()> {
        serde_json::from_slice::<Book>(bytes).context("Cannot read the profile’s sound index")?;
        Ok(())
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
    /// Snapshot the exact copies together. The comparer can then read the
    /// library without locking the sound index for every library row.
    pub(super) fn include_copies(&self, ids: &mut HashSet<Id>) {
        let book = self.book.lock();
        let names: HashSet<_> = ids.iter().filter_map(|id| book.known.get(id)).collect();
        ids.extend(
            names
                .into_iter()
                .filter_map(|name| book.by_sound.get(name))
                .flatten()
                .copied(),
        );
    }
    /// One witness per copy is enough. Only identical audio may carry
    /// a lock. Display groups and the similar-recording index never do.
    pub(super) fn covered_copies(&self, members: &HashSet<String>) -> BTreeMap<String, String> {
        let book = self.book.lock();
        let mut covered = BTreeMap::new();
        let mut seen = HashSet::new();
        for member in members {
            let Ok(id) = Id::try_from(member.clone()) else {
                continue;
            };
            let Some(name) = book.known.get(&id) else {
                continue;
            };
            if !seen.insert(name) {
                continue;
            }
            let Some(group) = book.by_sound.get(name).filter(|ids| ids.len() > 1) else {
                continue;
            };
            for file in group {
                let key = file.to_string();
                if !members.contains(&key) {
                    covered.insert(key, member.clone());
                }
            }
        }
        covered
    }
    fn knows(&self, id: Id) -> bool {
        self.book.lock().known.contains_key(&id)
    }
    /// List file IDs only. Sound fingerprints stay in the local index.
    pub(super) fn exact_pairs(&self, visible: &HashMap<Id, &Entry>) -> Vec<[Id; 2]> {
        let mut pairs = Vec::new();
        for ids in self
            .book
            .lock()
            .by_sound
            .values()
            .filter(|ids| ids.len() > 1)
        {
            let mut files = ids.iter().copied().filter(|id| visible.contains_key(id));
            if let Some(first) = files.next() {
                pairs.extend(files.map(|other| [first, other]));
            }
        }
        pairs
    }
    /// Read one file and remember its sound.
    fn read(&self, entry: &Entry, current: &dyn Fn() -> bool) -> Result<()> {
        let stamp = exchange::stamp(&entry.path)?;
        let sound = audio_id::sound(&entry.path, entry.id, current)?;
        self.owners
            .lock()
            .insert(entry.path.clone(), (stamp, entry.id));
        self.locate(entry);
        let mut book = self.book.lock();
        if book.known.insert(entry.id, sound.clone()).is_none() {
            book.by_sound.entry(sound).or_default().push(entry.id);
        }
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

    /// Reserve space for the decoder, the file and a working copy.
    pub(super) fn room_for(&self, path: &Path) -> bool {
        let size = path.metadata().map_or(0, |m| m.len());
        let required = 1200 + (size >> 19);
        #[cfg(test)]
        if let Some(free) = *self.test_free_mib.lock() {
            return free >= required;
        }
        headroom(required)
    }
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
#[derive(Default)]
pub(super) struct Plan {
    playlist_copies: BTreeMap<String, String>,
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

/// The track that took over from an older version of its file.
pub(in crate::desk) fn current(replaced: &HashMap<Id, Id>, mut id: Id) -> Id {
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
            .chain(
                self.notes
                    .keys()
                    .filter_map(|id| Id::try_from(id.clone()).ok()),
            )
            .chain(self.added_tracks().map(|(_, id)| id))
            .chain(self.beatport.pinned.values().flatten().copied())
            .chain(self.beatport.files.keys().copied())
            .collect()
    }
}

impl Desk {
    pub(in crate::desk) fn resolve_note_row(&self, key: &str) -> Result<()> {
        if self.data.lock().catalog.native_ids.contains_key(key) {
            return Ok(());
        }
        if let Some(edition) = self
            .native
            .editions()
            .into_iter()
            .find(|e| e.index.items.contains_key(key))
        {
            self.resolve_native(&json!({"epoch":edition.epoch, "key":key}))?;
        }
        Ok(())
    }
    /// A linked computer can name a sound but never supplies a path.
    /// Choose a stable, current library entry, never a title match.
    pub(in crate::desk) fn sound_file(&self, catalog: &Catalog, sound: &str) -> Option<Id> {
        if sound.is_empty() {
            return None;
        }
        let book = self.sounds.book.lock();
        let entries = self.lib.entries.read();
        book.by_sound
            .get(sound)?
            .iter()
            .filter(|id| !catalog.replaced.contains_key(*id) && entries.contains_key(*id))
            .copied()
            .min_by_key(|id| id.0)
    }
    /// Asked by the room's own thread, which must not wait for the library.
    pub(in crate::desk) fn sound(&self, id: Id) -> Option<String> {
        let book = self.sounds.book.try_lock_for(Duration::from_millis(5))?;
        book.known.get(&id).cloned()
    }
    /// A file that may hold a friend's track: the same bytes, the same sound
    /// or, where one of the two has not been read yet, the same title and
    /// length. The room compares every sample before it plays.
    pub(in crate::desk) fn own_file(&self, card: &Card) -> Option<Entry> {
        let mut ids = vec![card.id];
        {
            let book = self.sounds.book.lock();
            let known = &book.known;
            let sound = card.sound.as_ref().or(known.get(&card.id));
            if let Some(sound) = sound {
                ids.extend(known.iter().filter(|(_, s)| *s == sound).map(|(id, _)| *id));
            }
            let seconds = card.frames as f64 / HZ;
            let entries = self.lib.entries.read();
            let alike = entries.values().filter(|e| {
                let length = || e.meta.get("TotalTime")?.parse::<f64>().ok();
                e.title == card.title
                    && length().is_some_and(|s| (s - seconds).abs() <= 1.01)
                    && (sound.is_none() || !known.contains_key(&e.id))
            });
            ids.extend(alike.map(|e| e.id));
        }
        // An older version's file now holds something else.
        ids.retain(|id| !self.data.lock().catalog.replaced.contains_key(id));
        let mut files = ids.into_iter().filter_map(|id| self.lib.lookup(id).ok());
        files.find(|e| self.may_own_copy(e))
    }
    /// Other tracks with exactly this sound.
    pub(super) fn same_sound(&self, id: Id) -> Vec<Id> {
        let book = self.sounds.book.lock();
        book.known
            .get(&id)
            .and_then(|name| book.by_sound.get(name))
            .into_iter()
            .flatten()
            .copied()
            .filter(|other| *other != id)
            .collect()
    }
    /// Whether a file has exactly the sound of a private track, although its
    /// bytes differ. Reads both if they are equally long. Fails if one can't
    /// be read now, as with its drive away or little memory left.
    pub(super) fn private_sound(&self, file: &Entry) -> Result<bool> {
        self.listen_now(std::slice::from_ref(file), true, &|| true, |_, _| Ok(()))?;
        let data = self.data.lock();
        let matches = self.protected_sounds(&data.catalog, std::slice::from_ref(file));
        ensure!(
            matches.get(&file.id) != Some(&LockSource::Unverified),
            "That track may be private"
        );
        Ok(matches.contains_key(&file.id))
    }

    /// Compare one batch after listen_now. Never grant access based on a
    /// provider match if a same-length private file couldn't be compared.
    pub(super) fn protected_sounds(&self, c: &Catalog, files: &[Entry]) -> HashMap<Id, LockSource> {
        let mut locks = HashMap::new();
        if files.is_empty()
            || (c.private_tracks.is_empty()
                && c.private_lists.is_empty()
                && c.private_from.is_empty())
        {
            return locks;
        }
        let protected = c.private_ids();
        let mut possible = Outlines::default();
        let book = self.sounds.book.lock();
        let library = self.lib.entries.read();
        for e in library.values() {
            if protected.contains(&e.id.to_string()) && audio_id::has_sound(&e.path) {
                possible.add(Outline::new(e, true));
            }
        }
        for file in files {
            if c.unlocked(file.id) || !audio_id::has_sound(&file.path) {
                continue;
            }
            let sound = book.known.get(&file.id);
            if sound
                .and_then(|s| book.by_sound.get(s))
                .is_some_and(|copies| {
                    copies
                        .iter()
                        .any(|id| *id != file.id && protected.contains(&id.to_string()))
                })
            {
                locks.insert(file.id, LockSource::Copy);
                continue;
            }
            let outline = Outline::new(file, false);
            if possible.like(&outline).any(|o| {
                (sound.is_none() || !book.known.contains_key(&o.id)) && o.same_length(&outline)
            }) {
                locks.insert(file.id, LockSource::Unverified);
            }
        }
        locks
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
            let _files = self.files.lock();
            let mut data = self.data.lock();
            let hidden = data.catalog.cover_copies(&plan.playlist_copies);
            if self.follow_notes(&mut data)? || hidden {
                self.settle_privacy(&mut data);
                self.save_soon();
            }
            drop(data);
            drop(_files);
            if hidden {
                self.generation.fetch_add(1, Ordering::Relaxed);
                self.clear_previews();
            }
            return Ok(0);
        }
        let kept = self.change(|data| {
            let kept = data.follow_sounds(
                &mut self.lib.entries.write(),
                &plan,
                &self.native.editions(),
            )?;
            self.follow_notes(data)?;
            Ok(kept)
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

    /// Each worker tracks its own queue. Record the generation before taking
    /// snapshots so a change during planning is seen on the next turn.
    pub(super) fn begin_sound_plan(&self, planned: &mut Option<u64>) -> bool {
        let current = self.generation.load(Ordering::Acquire);
        if *planned == Some(current) {
            return false;
        }
        *planned = Some(current);
        true
    }
}

/// How long matches wait for one save together, and how often to look for
/// files that were deleted.
const PERIOD: Duration = Duration::from_secs(30);

/// Reads sounds while nothing plays, one file at a time, on the music
/// folders' low-priority thread.
#[derive(Default)]
pub(super) struct Listener {
    private: rekordbox::PrivateRows,
    waiting: rekordbox::Waiting,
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
        if !desk.begin_sound_plan(&mut self.generation) {
            return;
        }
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

    fn read_entry(&mut self, desk: &Desk, id: Id, entry: &Entry) -> bool {
        if !desk.sounds.room_for(&entry.path) {
            self.queue.push_back(id);
            return false;
        }
        let current = beatport::music::polled(|| desk.music_idle());
        if desk.sounds.read(entry, &current).is_err() {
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
        true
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
        if self.private.turn(desk) || self.waiting.turn(desk) {
            return true;
        }
        self.plan(desk);
        while let Some(id) = self.queue.pop_front() {
            let Ok(entry) = desk.lib.lookup(id) else {
                continue;
            };
            if !local_file(&entry.path) || desk.sounds.knows(id) {
                continue;
            }
            return self.read_entry(desk, id, &entry);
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
            Ok(_) => (),
            Err(e) => desk.warn(format!("Could not save your library. {e}")),
        }
    }
}

#[cfg(test)]
pub(super) mod tests;
