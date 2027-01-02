//! Which tracks are private. A mark names one exact file, and a tag edit
//! makes another. So a mark also covers every path that file was seen at and
//! the same row of a linked library, until the DJ unlocks the new version.
//! `Catalog::protected` answers for a track, `Cover` for a file or row that
//! isn't in the library yet. Nothing else may read the marks.
use super::*;
use folders::lookup_key;
use rekordbox::Edition;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum LockSource {
    Track,
    Copy,
    Unverified,
    EarlierVersion,
    PrivateImport,
    MusicFolder,
    Beatport,
    Transfer,
    Download,
    Profile,
    #[serde(other)]
    Unknown,
}

/// Paths and linked rows no friend may see, each with what covers it: a
/// private track or playlist or, for a path, the row of a private playlist.
pub(super) struct Cover {
    marked: HashSet<String>,
    unlocked: HashSet<String>,
    /// Unmarked, but still private because of an earlier version or a row.
    covered: HashSet<String>,
    /// Tracks in private linked playlists, each with its row there.
    held: HashMap<String, String>,
    /// Those rows.
    holding: HashSet<String>,
    paths: HashMap<String, String>,
    names: HashSet<String>,
    pub rows: BTreeMap<String, String>,
}
/// Cheaper than `lookup_key`, to skip most of a large library.
fn name(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default();
    name.to_string_lossy().to_lowercase()
}
impl Cover {
    /// Marked by the DJ or in a private playlist, not only covered. Also
    /// true for the row that such a track holds.
    pub fn marked(&self, id: &str) -> bool {
        self.marked.contains(id) || self.holding.contains(id)
    }
    pub fn path(&self, path: &Path) -> Option<&String> {
        if !self.names.contains(&name(path)) {
            return None;
        }
        self.paths.get(&lookup_key(path))
    }
    pub fn hides(&self, key: &str, path: &Path, id: Option<Id>) -> bool {
        if let Some(id) = id.map(|id| id.to_string()) {
            if self.marked.contains(&id) || self.covered.contains(&id) {
                return true;
            }
            if self.unlocked.contains(&id) {
                return false;
            }
        }
        self.rows.contains_key(key) || self.path(path).is_some()
    }
}

impl Catalog {
    pub(super) fn lock_file(&mut self, id: String, source: LockSource) -> bool {
        if !self.private_tracks.insert(id.clone()) {
            return false;
        }
        self.lock_sources.insert(id, source);
        true
    }

    pub(super) fn unlock_file(&mut self, id: &str) {
        self.private_tracks.remove(id);
        self.lock_sources.remove(id);
    }

    /// Privacy follows exact files even if the playlist or source protecting
    /// them does not. Do not carry the other profile's list keys or peer IDs.
    pub(super) fn take_track_privacy(&mut self, active: &Self) {
        self.private_tracks.clone_from(&active.private_tracks);
        self.lock_sources.clone_from(&active.lock_sources);
        self.unlocked_tracks.clone_from(&active.unlocked_tracks);
        let held = self.marked();
        let protected = active.private_ids();
        for id in protected.difference(&held) {
            if Id::try_from(id.clone()).is_ok() {
                self.lock_file(id.clone(), LockSource::Profile);
            }
        }
        self.versions_covered = true;
    }

    /// Marks that a refresh of a linked library can't lift.
    pub(in crate::desk) fn own_marks(&self) -> HashSet<String> {
        let mut ids: HashSet<_> = self.private_tracks.iter().cloned().collect();
        for list in &self.playlists {
            if self.private_lists.contains(&list.key) {
                ids.extend(list.ids.iter().cloned());
            }
        }
        for (k, id) in self.added_tracks() {
            if self.private_lists.contains(k) {
                ids.insert(id.to_string());
            }
        }
        ids
    }
    /// Marked tracks and those in private playlists.
    fn marked(&self) -> HashSet<String> {
        let mut ids = self.own_marks();
        for list in self.sources().flat_map(|s| &s.lists) {
            if self.private_lists.contains(&list.key) {
                ids.extend(list.ids.iter().cloned());
            }
        }
        ids
    }
    fn private_members(&self) -> HashSet<String> {
        let mut members: HashSet<_> = self
            .lists()
            .filter(|l| self.private_lists.contains(&l.key))
            .flat_map(|l| l.ids.iter().cloned())
            .collect();
        members.extend(
            self.added_tracks()
                .filter(|(k, _)| self.private_lists.contains(*k))
                .map(|(_, id)| id.to_string()),
        );
        members
    }
    /// A playlist lock follows the membership, including identical audio
    /// under different tags. A direct lock on a file is independent.
    pub(super) fn playlist_copies(&self, sounds: &sounds::Sounds) -> BTreeMap<String, String> {
        if self.private_lists.is_empty() {
            return BTreeMap::new();
        }
        sounds.covered_copies(&self.private_members())
    }
    pub(super) fn cover_copies(&mut self, copies: &BTreeMap<String, String>) -> bool {
        let before = self.private_from.len();
        for (id, source) in copies {
            if !self.private_tracks.contains(id) && !self.unlocked_tracks.contains(id) {
                self.private_from
                    .entry(id.clone())
                    .or_insert_with(|| source.clone());
            }
        }
        self.private_from.len() > before
    }
    /// Every edit for which `protected` is true.
    pub(super) fn private_ids(&self) -> HashSet<String> {
        let mut ids = self.marked();
        ids.extend(self.private_from.keys().cloned());
        ids
    }
    /// `private_ids` without the marks of files Selecta just found by itself,
    /// which also cover the older versions at their paths.
    pub(super) fn private_before(&self, found: &HashSet<Id>) -> HashSet<String> {
        let found: HashSet<_> = found.iter().map(Id::to_string).collect();
        let mut ids = self.marked();
        ids.retain(|id| !found.contains(id));
        let covered = self.private_from.iter();
        ids.extend(
            covered
                .filter(|(_, from)| !found.contains(*from))
                .map(|(id, _)| id.clone()),
        );
        ids
    }
    /// Mark what an earlier version or a linked row covers, for the time of a
    /// save. Someone who goes back to 0.7.12 then still has it private.
    pub(in crate::desk) fn mark_for_older(&mut self) {
        let covered = self
            .private_from
            .keys()
            .filter(|id| !self.private_tracks.contains(*id) && Id::try_from((*id).clone()).is_ok());
        self.marks_for_older = covered.cloned().collect();
        self.private_tracks
            .extend(self.marks_for_older.iter().cloned());
    }
    /// Back to the DJ's own marks.
    pub(in crate::desk) fn unmark_for_older(&mut self) {
        for id in std::mem::take(&mut self.marks_for_older) {
            self.private_tracks.remove(&id);
        }
    }
    /// The first time a library from 0.7.12 opens here. There, unlocking the
    /// version the DJ sees left the mark on an older one of the same file, and
    /// that would now lock it again. 0.7.12 marked all it found in a music
    /// folder, so a track there without a mark was unlocked by the DJ.
    /// Elsewhere it can't tell, so those stay private and are named.
    pub(in crate::desk) fn adopt_older(&mut self, entries: &HashMap<Id, Entry>) -> String {
        if std::mem::replace(&mut self.versions_covered, true) {
            return String::new();
        }
        let marked = self.marked();
        let roots = self.beatport.roots.iter().map(|r| lookup_key(r));
        let roots: Vec<_> = roots.map(PathBuf::from).collect();
        let mut again = BTreeMap::new();
        for e in entries.values() {
            let id = e.id.to_string();
            if marked.contains(&id) || !self.private_from.contains_key(&id) {
                continue;
            }
            let path = lookup_key(&e.path);
            if roots.iter().any(|r| Path::new(&path).starts_with(r)) {
                self.unlocked_tracks.insert(id);
            } else {
                again.insert(path, e.title.trim().to_owned());
            }
        }
        self.settle_privacy(entries, &[]);
        let some: Vec<_> = again.values().take(5).cloned().collect();
        let more = match again.len() - some.len() {
            0 => String::new(),
            n => format!(" and {n} more"),
        };
        match again.len() {
            0 => String::new(),
            1 => format!("{} is private again. Unlock it to share it.", some[0]),
            n => format!("{n} tracks are private again: {}{more}", some.join(", ")),
        }
    }
    /// Whether the DJ unlocked this version although an earlier one is
    /// private. Another copy of the same sound must not lock it again.
    pub(super) fn unlocked(&self, id: Id) -> bool {
        self.unlocked_tracks.contains(&id.to_string())
    }
    /// Whether a track is private: in rooms, on Stage, in exports, for
    /// agents and for paired computers.
    pub(in crate::desk) fn protected(&self, id: Id) -> bool {
        if self.private_lists.is_empty()
            && self.private_tracks.is_empty()
            && self.private_from.is_empty()
        {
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
            || self.private_from.contains_key(&id)
            || self
                .lists()
                .any(|l| self.private_lists.contains(&l.key) && l.ids.contains(&id))
    }
    /// The library keeps one path for each track. Remember the other one, as
    /// an edit of that copy is still the same recording.
    pub(super) fn also_at(&mut self, id: Id, other: &Path, kept: &Path) {
        let key = lookup_key(other);
        if !key.is_empty() && key != lookup_key(kept) {
            self.copies.entry(id).or_default().insert(key);
        }
    }
    /// Every path this track was seen at.
    fn places(&self, entries: &HashMap<Id, Entry>, id: &str) -> Vec<String> {
        let Ok(id) = Id::try_from(id.to_owned()) else {
            return vec![];
        };
        let now = entries.get(&id).map(|e| lookup_key(&e.path));
        now.into_iter()
            .chain(self.copies.get(&id).into_iter().flatten().cloned())
            .filter(|key| !key.is_empty())
            .collect()
    }
    pub(super) fn bindings(
        &self,
    ) -> impl Iterator<Item = (&Linked, &HashMap<String, rekordbox::Binding>)> + Clone {
        self.linked
            .iter()
            .map(|link| (link, &self.native_ids))
            .chain(self.collections.values().map(|c| (&c.link, &c.ids)))
    }
    pub(super) fn cover(&self, entries: &HashMap<Id, Entry>, editions: &[Arc<Edition>]) -> Cover {
        let own = self.own_marks();
        let marked = self.marked();
        let unlocked: HashSet<_> = self
            .unlocked_tracks
            .iter()
            .filter(|id| !marked.contains(*id))
            .cloned()
            .collect();
        // Unlocking speaks for the file itself, whatever was there before.
        let open: HashSet<_> = unlocked
            .iter()
            .flat_map(|id| self.places(entries, id))
            .collect();
        // What private linked playlists hold now, where a library is open.
        let lists: HashMap<&str, HashSet<&str>> = editions
            .iter()
            .flat_map(|e| &e.index.lists)
            .filter(|l| self.private_lists.contains(&l.key))
            .map(|l| (l.key.as_str(), l.ids.iter().map(String::as_str).collect()))
            .collect();
        // Only a library that shows the row, and could read this playlist, can
        // tell that the row left it. A deleted playlist holds nothing.
        let has = |list: &str, row: &str| {
            lists.get(list).is_some_and(|rows| rows.contains(row))
                || !editions
                    .iter()
                    .any(|e| e.index.items.contains_key(row) && !e.index.unread.covers(list))
        };

        // A row stays covered after its file changes and it loses its track,
        // until it leaves the playlist.
        let mut rows: BTreeMap<_, _> = self
            .private_from
            .iter()
            .filter(|(row, _)| Id::try_from((*row).clone()).is_err())
            .filter(|(row, from)| {
                marked.contains(*from) || (self.private_lists.contains(*from) && has(from, row))
            })
            .map(|(row, from)| (row.clone(), from.clone()))
            .collect();
        let mut held = HashMap::new();
        for (link, ids) in self.bindings() {
            let private: Vec<(&str, HashSet<&str>)> = link
                .lists
                .iter()
                .filter(|l| self.private_lists.contains(&l.key))
                .map(|l| (l.key.as_str(), l.ids.iter().map(String::as_str).collect()))
                .collect();
            for (row, bound) in ids {
                let id = bound.id.to_string();
                let list = private
                    .iter()
                    .find(|(list, ids)| ids.contains(id.as_str()) && has(list, row));
                if list.is_some() {
                    held.insert(id.clone(), row.clone());
                }
                let from = if own.contains(&id) {
                    Some(id.clone())
                } else if let Some((list, _)) = list {
                    Some((*list).to_owned())
                } else if marked.contains(&id) {
                    Some(id.clone())
                } else if unlocked.contains(&id) {
                    rows.remove(row);
                    None
                } else {
                    let from = self.private_from.get(&id);
                    from.filter(|c| marked.contains(*c)).cloned()
                };
                if let Some(from) = from {
                    rows.insert(row.clone(), from);
                }
            }
        }
        // Rows of private linked playlists, including those never opened.
        for (list, ids) in &lists {
            for row in ids {
                rows.entry((*row).to_owned())
                    .or_insert_with(|| (*list).to_owned());
            }
        }

        for (list, ids) in self.sources().flat_map(|link| &link.known) {
            for row in ids.iter().filter(|_| self.private_lists.contains(list)) {
                rows.entry(row.clone()).or_insert_with(|| list.clone());
            }
        }

        let mut cover = Cover {
            marked,
            unlocked,
            covered: HashSet::new(),
            holding: held.values().cloned().collect(),
            held,
            paths: HashMap::new(),
            names: HashSet::new(),
            rows,
        };
        let add = |cover: &mut Cover, key: String, from: &String| {
            if !key.is_empty() && !open.contains(&key) {
                cover.names.insert(name(Path::new(&key)));
                cover.paths.entry(key).or_insert_with(|| from.clone());
            }
        };
        for id in cover
            .marked
            .iter()
            .chain(self.private_from.keys())
            .cloned()
            .collect::<HashSet<_>>()
        {
            let from = if own.contains(&id) {
                id.clone()
            } else if cover.marked.contains(&id) {
                cover.held.get(&id).unwrap_or(&id).clone()
            } else if let Some(from) = self.earlier(&cover, &id) {
                let from = from.clone();
                cover.covered.insert(id.clone());
                from
            } else {
                continue;
            };
            for key in self.places(entries, &id) {
                add(&mut cover, key, &from);
            }
        }
        for (row, bound) in self.bindings().flat_map(|(_, ids)| ids) {
            if let Some(from) = self.row_cause(&cover, row).cloned() {
                for key in self.places(entries, &bound.id.to_string()) {
                    add(&mut cover, key, &from);
                }
            }
        }
        for row in cover.rows.keys().cloned().collect::<Vec<_>>() {
            let from = self.row_cause(&cover, &row).cloned().unwrap_or_default();
            for item in editions.iter().filter_map(|e| e.index.items.get(&row)) {
                if let Some(path) = item.fields.get("Location") {
                    add(&mut cover, lookup_key(Path::new(path)), &from);
                }
            }
        }
        cover
    }
    /// What covers a file in this row. A row in a private playlist speaks for
    /// itself, so its files are open again once it leaves the playlist.
    fn row_cause<'a>(&self, cover: &'a Cover, row: &str) -> Option<&'a String> {
        let (row, from) = cover.rows.get_key_value(row)?;
        Some(if self.private_lists.contains(from) {
            row
        } else {
            from
        })
    }
    /// What already covered an unmarked track, if it still does.
    fn earlier(&self, cover: &Cover, id: &str) -> Option<&String> {
        self.private_from.get(id).filter(|from| {
            !cover.unlocked.contains(id)
                && (cover.marked.contains(*from)
                    || cover.rows.contains_key(*from)
                    || self.private_lists.contains(*from))
        })
    }
    /// Work out `private_from` again. Every save that can add a track or
    /// change a list does this before it lets go of the library, so a new
    /// version of a private file is never open.
    pub(in crate::desk) fn settle_privacy(
        &mut self,
        entries: &HashMap<Id, Entry>,
        editions: &[Arc<Edition>],
    ) {
        for e in entries.values() {
            match self.last_paths.get(&e.id) {
                Some(path) if *path == e.path => continue,
                Some(path) => {
                    let old = path.clone();
                    self.also_at(e.id, &old, &e.path);
                }
                None => (),
            }
            self.last_paths.insert(e.id, e.path.clone());
        }
        // A new mark, by any route, beats an older unlock of the same file.
        let marked = self.marked();
        if let Some(before) = self.last_marked.replace(marked.clone())
            && !self.unlocked_tracks.is_empty()
        {
            let new: Vec<_> = marked.difference(&before).cloned().collect();
            self.relock(entries, &new);
        }
        if self.private_lists.is_empty() && self.private_tracks.is_empty() {
            self.private_from.clear();
            self.unread_lists.clear();
            return;
        }
        let cover = self.cover(entries, editions);
        let mut from = cover.rows.clone();
        let bound: HashMap<_, _> = self
            .bindings()
            .flat_map(|(_, ids)| ids)
            .filter_map(|(row, b)| Some((b.id, self.row_cause(&cover, row)?)))
            .collect();
        for e in entries.values() {
            let id = e.id.to_string();
            let cause = if cover.marked.contains(&id) {
                // A refresh may drop this track from the playlist although
                // its row is still there. The row keeps it covered.
                cover.held.get(&id)
            } else if cover.unlocked.contains(&id) {
                None
            } else {
                self.earlier(&cover, &id)
                    .or_else(|| bound.get(&e.id).copied())
                    .or_else(|| cover.path(&e.path))
            };
            if let Some(cause) = cause {
                from.insert(id, cause.clone());
            }
        }
        for (row, file) in &self.row_files {
            let Some(cause) = self.row_cause(&cover, row) else {
                continue;
            };
            for id in file.ids.iter().filter(|id| !cover.unlocked.contains(*id)) {
                from.entry(id.clone()).or_insert_with(|| cause.clone());
            }
        }
        self.unread_lists = self.find_unread(editions);
        self.private_from = from;
    }
    /// Forget unlocks of these tracks and of other versions of their files.
    fn relock(&mut self, entries: &HashMap<Id, Entry>, ids: &[String]) {
        let paths: HashSet<_> = ids.iter().flat_map(|id| self.places(entries, id)).collect();
        let mut unlocked = std::mem::take(&mut self.unlocked_tracks);
        unlocked.retain(|old| {
            !ids.contains(old) && !self.places(entries, old).iter().any(|p| paths.contains(p))
        });
        self.unlocked_tracks = unlocked;
    }
    pub(super) fn privacy(
        &mut self,
        v: &Value,
        lib: &Library,
        editions: &[Arc<Edition>],
    ) -> Result<()> {
        let private: bool = field(v, "private")?;
        if let Some(key) = v["key"].as_str() {
            ensure!(
                self.lists().any(|l| l.key == key),
                "Select an existing playlist"
            );
            if private {
                self.private_lists.insert(key.into());
            } else {
                self.private_lists.remove(key);
            }
        } else {
            let id: Id = field(v, "id")?;
            let path = lookup_key(&lib.lookup(id)?.path);
            let id = id.to_string();
            let entries = lib.entries.read();
            if private {
                self.relock(&entries, std::slice::from_ref(&id));
                self.lock_file(id, LockSource::Track);
            } else {
                // Another version of this file may hold the mark. It stays if
                // that version was also seen at a path this doesn't open.
                let marks = std::mem::take(&mut self.private_tracks);
                let direct = marks.contains(&id);
                let stays = |old: &String| {
                    let places = self.places(&entries, old);
                    *old != id && (places.is_empty() || places.iter().any(|p| *p != path))
                };
                self.private_tracks = marks.into_iter().filter(stays).collect();
                self.lock_sources
                    .retain(|key, _| self.private_tracks.contains(key));
                self.settle_privacy(&entries, editions);
                // Removing an independent track lock cannot also lift the
                // playlist lock. An explicit unlock of an inherited version
                // remains specific to that file, as in earlier libraries.
                if let Some(source) = self.private_from.get(&id)
                    && !self.marked().contains(&id)
                    && !(direct
                        && (self.private_lists.contains(source)
                            || self.private_members().contains(source)))
                {
                    self.unlocked_tracks.insert(id);
                }
            }
        }
        self.settle_privacy(&lib.entries.read(), editions);
        Ok(())
    }
}
impl Desk {
    pub(in crate::desk) fn settle_privacy(&self, data: &mut Data) {
        let editions = self.native.editions();
        data.catalog
            .settle_privacy(&self.lib.entries.read(), &editions);
        let copies = data.catalog.playlist_copies(&self.sounds);
        data.catalog.cover_copies(&copies);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Library saves run this while the controller may wait for the library.
    #[test]
    #[ignore = "Release timing of a large library"]
    fn a_large_library_settles_quickly() {
        let lib = Library::default();
        let mut c = Catalog::default();
        for n in 0..20_000u32 {
            let mut id = Id::default();
            id.0[..4].copy_from_slice(&n.to_le_bytes());
            let path = format!(r"D:\Music\Label {}\Artist - Track {n}.flac", n % 400);
            let entry: Entry = serde_json::from_value(json!({"id":id,"path":path,"title":"T",
                "artist":"A","key":"","marks":Marks::default(),"tagged":true}))
            .unwrap();
            lib.entries.write().insert(id, entry);
            if n % 10 == 0 {
                c.private_tracks.insert(id.to_string());
            }
        }
        let start = std::time::Instant::now();
        c.settle_privacy(&lib.entries.read(), &[]);
        let took = start.elapsed();
        eprintln!("{took:?}");
        assert!(took < std::time::Duration::from_millis(100));
    }
}
