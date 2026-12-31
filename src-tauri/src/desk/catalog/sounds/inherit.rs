//! Apply an exact file replacement without losing newer edits or privacy.
use super::*;

fn copy_analysis(from: &Entry, to: &mut Entry, own: &shared::Edits, later: bool) {
    let (mine, marks) = (to.marks, from.marks);
    let keeps = |field| !later && own.keeps(field);
    if (from.has_grid || marks.grid != 0.) && (later || !to.has_grid) && !keeps(shared::Field::Grid)
    {
        to.marks = marks;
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
    to.inherit_loudness(from);
    if let Some(day) = from.meta.get("DateAdded") {
        to.meta.insert("DateAdded".into(), day.clone());
    }
}
impl Catalog {
    fn move_cues(
        &mut self,
        pair: &Pair,
        from: &Entry,
        to: &mut Entry,
        later: bool,
    ) -> Result<(bool, bool)> {
        let (old, new) = (pair.old, pair.new);
        let mut theirs = self.local.get(&old).cloned().unwrap_or_default();
        if let Some(notes) = self.notes.get(&old.to_string()) {
            theirs.cues.retain(|cue| !notes.when.contains_key(&cue.key));
            theirs.styles.retain(|key, _| !notes.when.contains_key(key));
            theirs.hidden.retain(|key| !notes.when.contains_key(key));
        }
        let own = self.local.get(&new).cloned().unwrap_or_default();
        let mut moved = theirs != shared::Edits::default();
        let mut stayed = false;
        if moved {
            let notes = if later && !self.notes.contains_key(&new.to_string()) {
                theirs.apply(from, to);
                theirs
            } else {
                let mut notes = own.clone();
                stayed = notes.inherit(&theirs, from, to);
                notes
            };
            self.local.insert(new, notes);
        }
        moved |= self.merge_notes(old, new)?;
        if stayed {
            self.apart.insert(old);
        }
        copy_analysis(from, to, &own, later);
        Ok((moved, stayed))
    }

    fn move_pins(&mut self, pair: &Pair) -> bool {
        let (old, new) = (pair.old, pair.new);
        let mut moved = false;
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
        moved
    }

    /// Move the DJ's work from the old version to the new one. The old row
    /// and its notes stay in the library file, out of sight. `later` means
    /// the old one has a later state of the same work. True if everything
    /// there was to move did.
    fn take_over(
        &mut self,
        entries: &mut HashMap<Id, Entry>,
        pair: &Pair,
        later: bool,
    ) -> Result<bool> {
        let (old, new) = (pair.old, pair.new);
        let (Some(from), Some(to)) = (entries.get(&old).cloned(), entries.get_mut(&new)) else {
            return Ok(false);
        };
        let (mut moved, stayed) = self.move_cues(pair, &from, to, later)?;
        let (was, now) = (old.to_string(), new.to_string());
        for id in self.playlists.iter_mut().flat_map(|l| &mut l.ids) {
            if *id == was {
                id.clone_from(&now);
                moved = true;
            }
        }
        moved |= self.move_additions(old, new);
        moved |= self.move_pins(pair);
        if !self.linked_only.contains(&was) {
            self.linked_only.remove(&now);
        }
        self.replaced.insert(old, new);
        Ok(moved && !stayed)
    }

    fn returned_files(&mut self, plan: &Plan) -> HashMap<Id, (Id, bool)> {
        // An earlier version came back, such as a file restored from a
        // backup. It is current again, and what replaced it had later work,
        // unless cues stayed behind on the way there.
        let mut returned = HashMap::new();
        for id in &plan.fresh {
            let (mut latest, mut whole) = (*id, true);
            // Bounded, so a damaged file can't loop here.
            for _ in 0..self.replaced.len() {
                let Some(next) = self.replaced.get(&latest) else {
                    break;
                };
                whole &= !self.apart.contains(&latest);
                latest = *next;
            }
            if self.replaced.remove(id).is_some() {
                self.apart.remove(id);
                returned.insert(*id, (latest, whole));
            }
        }
        returned
    }

    fn carry_privacy(
        &mut self,
        pair: &Pair,
        own: &HashSet<String>,
        private: &HashSet<Id>,
        plan: &Plan,
    ) {
        // A private playlist now names only the new version. Should the
        // old file come back, it is private for as long as that one is.
        let (was, now) = (pair.old.to_string(), pair.new.to_string());
        if own.contains(&was) && !self.private_tracks.contains(&was) {
            for from in self.private_from.values_mut().filter(|f| **f == was) {
                from.clone_from(&now);
            }
            self.private_from.insert(was, now);
        }
        if plan.found.contains(&pair.new) && !private.contains(&pair.new) {
            self.unlock_file(&pair.new.to_string());
        }
    }
}

impl Data {
    /// Returns how many changed files kept some work.
    pub(in crate::desk::catalog) fn follow_sounds(
        &mut self,
        entries: &mut HashMap<Id, Entry>,
        plan: &Plan,
        editions: &[Arc<rekordbox::Edition>],
    ) -> Result<usize> {
        let cat = &mut self.catalog;
        let returned = cat.returned_files(plan);
        // One private older version is enough, in any order.
        let before = cat.private_before(&plan.found);
        let private: HashSet<Id> = plan
            .pairs
            .iter()
            .filter(|p| before.contains(&p.old.to_string()))
            .map(|p| p.new)
            .collect();
        for id in &plan.lifted {
            cat.unlock_file(&id.to_string());
        }
        let own = cat.own_marks();
        let mut kept = 0;
        for pair in &plan.pairs {
            let later = returned.get(&pair.new) == Some(&(pair.old, true));
            kept += usize::from(cat.take_over(entries, pair, later)?);
            cat.carry_privacy(pair, &own, &private, plan);
        }
        // What the marks and lists cover now, before adding any.
        cat.settle_privacy(entries, editions);
        cat.cover_copies(&plan.playlist_copies);
        // Another copy of a private track is private too.
        for id in private.iter().chain(&plan.locks) {
            if !cat.protected(*id) && !cat.unlocked(*id) {
                let source = if private.contains(id) {
                    LockSource::EarlierVersion
                } else {
                    LockSource::Copy
                };
                cat.lock_file(id.to_string(), source);
            }
        }
        Ok(kept)
    }
}
