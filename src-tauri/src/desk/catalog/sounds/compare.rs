//! Select recordings to compare and plan privacy and file replacements.
use super::*;

impl Desk {
    fn previous_recordings(&self, lock: bool) -> Outlines {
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
        older
    }

    fn select_recordings(
        &self,
        files: &[Entry],
        older: &Outlines,
        current: &dyn Fn() -> bool,
    ) -> Result<Vec<Entry>> {
        let mut wanted: Vec<Entry> = vec![];
        let mut chosen = HashSet::new();
        for file in files {
            ensure!(current(), STOPPED);
            self.sounds.locate(file);
            let outline = Outline::new(file, false);
            if outline.seconds.is_none() || !audio_id::has_sound(&file.path) {
                continue;
            }
            let needed = self.needs_sound(&outline, older, &mut chosen, &mut wanted);
            if needed && !self.sounds.knows(file.id) && chosen.insert(file.id) {
                wanted.push(file.clone());
            }
        }
        Ok(wanted)
    }

    fn needs_sound(
        &self,
        outline: &Outline,
        older: &Outlines,
        chosen: &mut HashSet<Id>,
        wanted: &mut Vec<Entry>,
    ) -> bool {
        let key = lookup_key(&outline.path);
        let mut needed = false;
        for o in older.like(outline).filter(|o| o.seconds.is_some()) {
            let here = lookup_key(&o.path) == key;
            let copied = o.private && o.same_length(outline);
            if self.sounds.knows(o.id) {
                needed |= here || copied || self.sounds.gone(o.id, &o.path);
            } else if copied && !here && local_file(&o.path) {
                needed = true;
                if chosen.insert(o.id) {
                    wanted.extend(self.lib.lookup(o.id));
                }
            }
        }
        needed
    }

    /// Read the sound of files about to join the library, but only where an
    /// older track of the same length could need it now: one with work whose
    /// file changed, or, with `lock`, one that is private. The rest wait for
    /// a quiet moment. This can run while decks play, so it must stay rare.
    pub(in crate::desk::catalog) fn listen_now(
        &self,
        files: &[Entry],
        lock: bool,
        current: &dyn Fn() -> bool,
        report: impl Fn(usize, usize) -> Result<()>,
    ) -> Result<()> {
        self.sounds.number(&self.lib);
        let older = self.previous_recordings(lock);
        let wanted = self.select_recordings(files, &older, current)?;
        let mut read = false;
        for (i, file) in wanted.iter().enumerate() {
            ensure!(current(), STOPPED);
            report(i, wanted.len())?;
            if self.sounds.room_for(&file.path) {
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
}

type Recordings = Vec<(Id, PathBuf)>;

/// All inputs here are in memory. Check files only after the library and
/// sound index locks that own these references are released.
struct Comparison<'a> {
    book: &'a Book,
    fresh: &'a HashMap<Id, &'a Path>,
    private: &'a HashSet<String>,
}
impl Comparison<'_> {
    fn private(&self, id: Id) -> bool {
        self.private.contains(&id.to_string())
    }
    // Files about to join have no number yet, and are the newest.
    fn since(&self, id: Id) -> u64 {
        let arrived = self.book.arrived.as_ref();
        arrived
            .and_then(|a| a.get(&id).copied())
            .unwrap_or(u64::MAX)
    }
    fn groups(
        &self,
        entries: &HashMap<Id, Entry>,
        replaced: &HashMap<Id, Id>,
        plan: &mut Plan,
    ) -> Vec<Recordings> {
        let mut groups = vec![];
        let mut same: HashMap<&str, Vec<Id>> = HashMap::new();
        for (id, sound) in &self.book.known {
            if self.fresh.contains_key(id) || !replaced.contains_key(id) {
                same.entry(sound).or_default().push(*id);
            }
        }
        for ids in same.into_values() {
            if ids.len() < 2
                || !(self.fresh.is_empty() || ids.iter().any(|i| self.fresh.contains_key(i)))
            {
                continue;
            }
            let mut rows: Vec<_> = ids
                .into_iter()
                .filter_map(|id| {
                    let path = match self.fresh.get(&id) {
                        Some(path) => path.to_path_buf(),
                        None => entries.get(&id)?.path.clone(),
                    };
                    Some((id, path))
                })
                .collect();
            self.classify(&rows, plan);
            // A file just read is the best one to carry on with.
            rows.sort_by_key(|(id, path)| (!self.fresh.contains_key(id), path.clone()));
            groups.push(rows);
        }
        if self.fresh.is_empty() {
            self.settle_unread(entries, plan);
        }
        groups
    }

    fn classify(&self, rows: &Recordings, plan: &mut Plan) {
        // Nor is a new version of a file the DJ shares beside a private
        // copy. It must stay shared next time too.
        let shared: Vec<_> = rows
            .iter()
            .filter(|(id, _)| self.since(*id) == 0 && !self.private(*id))
            .map(|(id, path)| (*id, lookup_key(path)))
            .collect();
        let carries_on = |new: &(Id, PathBuf)| {
            self.fresh.contains_key(&new.0) && {
                let key = lookup_key(&new.1);
                shared.iter().any(|(old, k)| *old != new.0 && *k == key)
            }
        };
        plan.settled
            .extend(rows.iter().filter(|r| carries_on(r)).map(|(id, _)| *id));
        plan.lifted.extend(rows.iter().filter_map(|(new, path)| {
            let key = lookup_key(path);
            let mut before = rows
                .iter()
                .filter(|(old, p)| old != new && lookup_key(p) == key)
                .map(|(old, _)| self.private(*old))
                .peekable();
            (plan.found.contains(new) && before.peek().is_some() && before.all(|p| !p))
                .then_some(*new)
        }));
        // Only a copy that came later is locked, never the track the
        // DJ already shares.
        plan.locks.extend(
            rows.iter()
                .filter(|r| !carries_on(r))
                .map(|(id, _)| *id)
                .filter(|new| {
                    self.since(*new) != 0
                        && !self.private(*new)
                        && rows.iter().any(|(old, _)| {
                            old != new && self.private(*old) && self.since(*old) <= self.since(*new)
                        })
                }),
        );
    }

    fn settle_unread(&self, entries: &HashMap<Id, Entry>, plan: &mut Plan) {
        let mut unread = Outlines::default();
        for e in entries.values() {
            if self.private(e.id)
                && !self.book.known.contains_key(&e.id)
                && audio_id::has_sound(&e.path)
            {
                unread.add(Outline::new(e, true));
            }
        }
        let waiting = entries.values().filter(|e| self.since(e.id) != 0);
        let compared = waiting.filter(|e| {
            !audio_id::has_sound(&e.path)
                || self.book.known.contains_key(&e.id)
                    && unread.like(&Outline::new(e, false)).next().is_none()
        });
        plan.settled.extend(compared.map(|e| e.id));
    }
}

impl Desk {
    fn replacements(
        &self,
        rows: &Recordings,
        taken: &HashMap<String, Id>,
        loaded: &[Id],
        pairs: &mut Vec<Pair>,
    ) {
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
    /// Compare the library with what is on disk now. Takes no lock during
    /// file access.
    pub(in crate::desk::catalog) fn plan_sounds(&self, arrival: Arrival) -> Plan {
        let fresh: HashMap<Id, &Path> = arrival
            .files
            .iter()
            .map(|e| (e.id, e.path.as_path()))
            .collect();
        let taken: HashMap<String, Id> = fresh.iter().map(|(id, p)| (lookup_key(p), *id)).collect();
        let found = if arrival.unasked {
            arrival.new
        } else {
            HashSet::new()
        };
        let mut plan = Plan {
            found,
            fresh: arrival.files.iter().map(|e| e.id).collect(),
            ..Default::default()
        };
        let groups = {
            let (replaced, private) = {
                let data = self.data.lock();
                let cat = &data.catalog;
                plan.playlist_copies = cat.playlist_copies(&self.sounds);
                (cat.replaced.clone(), cat.private_before(&plan.found))
            };
            let book = self.sounds.book.lock();
            let comparison = Comparison {
                book: &book,
                fresh: &fresh,
                private: &private,
            };
            let entries = self.lib.entries.read();
            comparison.groups(&entries, &replaced, &mut plan)
        };
        // The deck still saves cues under the version it has loaded.
        let loaded: Vec<Id> = match self.mode.lock().session() {
            Ok(s) => s.planned().decks.iter().map(|d| d.id).collect(),
            Err(_) => vec![],
        };
        for rows in groups {
            self.replacements(&rows, &taken, &loaded, &mut plan.pairs);
        }
        plan
    }
}
