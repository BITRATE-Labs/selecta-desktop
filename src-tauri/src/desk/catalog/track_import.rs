//! Add a verified recording with its analysis. Playlist packages and the
//! owner's other computers share these rules. Files are decoded before any
//! library lock, then every change lands in one save or none does.
use super::*;
use playlist_package::{Analysis, Row, apply_analysis, apply_verified};

pub(super) struct Update {
    entry: Entry,
    notes: Option<shared::Edits>,
    prior: Option<Entry>,
    /// Put `notes` in place of the ones here. Only for notes without cues.
    fill: bool,
}
/// What `admit` changed besides the entries, to undo a failed save.
pub(super) struct Admitted {
    prior: Vec<(Id, Option<Entry>, Marks)>,
    notes: Vec<(Id, Option<shared::Edits>, shared::Edits)>,
    offline: Vec<Id>,
}

/// A track in the library before its file.
pub(in crate::desk) struct Expected(Admitted);

/// Check every update against the current library, then add them all.
pub(super) fn admit(
    c: &mut Catalog,
    entries: &mut HashMap<Id, Entry>,
    updates: Vec<Update>,
) -> Result<Admitted> {
    for update in &updates {
        ensure!(
            entries.get(&update.entry.id).map(|e| (&e.path, e.marks))
                == update.prior.as_ref().map(|e| (&e.path, e.marks)),
            "Library changed. Review the import again."
        );
    }
    let mut admitted = Admitted {
        prior: vec![],
        notes: vec![],
        offline: vec![],
    };
    for update in updates {
        let id = update.entry.id;
        let synced = c
            .notes
            .get(&id.to_string())
            .filter(|n| n.when.keys().any(|k| k != "track"));
        if let Some(mut notes) = update.notes
            && (update.fill
                || !c.local.contains_key(&id)
                || (synced.is_some() && update.prior.is_none()))
        {
            if let Some(written) = synced {
                let mine = c.local.get(&id).cloned().unwrap_or_default();
                notes.cues.retain(|cue| {
                    !written.when.contains_key(&cue.key)
                        && !mine.cues.iter().any(|kept| {
                            kept.key == cue.key || (cue.slot.is_some() && kept.slot == cue.slot)
                        })
                });
                notes.cues.extend(mine.cues);
                notes.cues.sort_by_key(|c| c.at);
                notes.hidden.retain(|k| !written.when.contains_key(k));
                notes.hidden.extend(mine.hidden);
                notes.styles.retain(|k, _| !written.when.contains_key(k));
                notes.styles.extend(mine.styles);
            }
            let old = c.local.insert(id, notes.clone());
            admitted.notes.push((id, old, notes));
        }
        if c.beatport.unavailable.remove(&id) {
            admitted.offline.push(id);
        }
        admitted.prior.push((id, update.prior, update.entry.marks));
        entries.insert(id, update.entry);
    }
    Ok(admitted)
}
impl Admitted {
    /// The library is unlocked during the disk write, so the controller may
    /// have set a cue or mark meanwhile. Those edits stay.
    pub(super) fn undo(self, c: &mut Catalog, entries: &mut HashMap<Id, Entry>) {
        for (id, prior, inserted) in self.notes {
            if c.local.get(&id) == Some(&inserted) {
                match prior {
                    Some(old) => c.local.insert(id, old),
                    None => c.local.remove(&id),
                };
            }
        }
        c.beatport.unavailable.extend(self.offline);
        for (id, prior, marks) in self.prior {
            let edited = entries.get(&id).filter(|now| now.marks != marks).cloned();
            match (prior, edited) {
                (Some(mut old), edited) => {
                    if let Some(now) = edited {
                        old.marks = now.marks;
                        (old.tagged, old.has_grid) = (now.tagged, now.has_grid);
                    }
                    entries.insert(id, old);
                }
                (None, None) => {
                    entries.remove(&id);
                }
                (None, Some(_)) => {}
            }
        }
    }
}
/// Whether the DJ or a linked library decided about cues here. An empty
/// record counts: cues may have been deleted. An edit of only the grid or
/// names doesn't.
fn has_cues(c: &Catalog, e: &Entry) -> bool {
    use shared::Field::{Cue, Drop};
    let when = c.notes.get(&e.id.to_string()).map(|n| &n.when);
    let written = |key: &str| when.is_some_and(|w| w.contains_key(key));
    if e.marks.cue != 0. || e.marks.drop != 0. || c.imported(e.id).any(|cue| !written(&cue.key)) {
        return true;
    }
    c.local.get(&e.id).is_some_and(|n| {
        let blank = (!n.manual || n.pinned.is_empty())
            && !when.is_some_and(|w| w.keys().any(|k| k != "track"));
        let other = blank || n.pinned.contains(&Cue) || n.pinned.contains(&Drop);
        other
            || n.cues.iter().any(|cue| !written(&cue.key))
            || n.hidden.iter().any(|key| !written(key))
            || n.phrases.is_some()
            || n.primary_drop.is_some()
    })
}
impl Update {
    pub(super) fn download(
        entry: Entry,
        prior: Option<Entry>,
        notes: Option<shared::Edits>,
    ) -> Self {
        Self {
            entry,
            prior,
            notes,
            fill: false,
        }
    }
    pub(super) fn path(&self) -> &Path {
        &self.entry.path
    }
    /// A copy from another computer only fills gaps, even where the grid or
    /// cues here came from a linked library and not from the DJ's own edits.
    fn keep_existing(&mut self, c: &Catalog) {
        let Some(old) = &self.prior else {
            return;
        };
        let (mine, kept) = (&mut self.entry, old.marks);
        if old.gridded() || (old.tagged && !mine.has_grid) {
            (mine.tagged, mine.has_grid) = (old.tagged, old.has_grid);
            mine.marks = Marks {
                cue: mine.marks.cue,
                drop: mine.marks.drop,
                ..kept
            };
        }
        if has_cues(c, old) {
            self.notes = None;
            (mine.marks.cue, mine.marks.drop) = (kept.cue, kept.drop);
        } else if let (Some(own), Some(notes)) = (c.local.get(&old.id), &mut self.notes) {
            // Keep what this DJ pinned, and add the cues to it.
            (notes.manual, notes.pinned) = (own.manual, own.pinned.clone());
            self.fill = true;
        }
        if !old.key.trim().is_empty() {
            mine.key.clone_from(&old.key);
        }
    }
}

impl Desk {
    /// Persist the source lock before even a partial file can be played.
    /// A failed or interrupted copy must still be private when it resumes.
    pub(in crate::desk) fn protect_copy(&self, id: Id) -> Result<()> {
        let _files = self.files.lock();
        let mut data = self.data.lock();
        let key = id.to_string();
        if data.catalog.lock_file(key.clone(), LockSource::Transfer) {
            if let Err(error) = self.store_collection(&mut data) {
                data.catalog.unlock_file(&key);
                self.settle_privacy(&mut data);
                return Err(error);
            }
            self.generation.fetch_add(1, Ordering::Relaxed);
            drop(data);
            drop(_files);
            self.clear_previews();
        }
        Ok(())
    }
    fn refresh_existing(
        &self,
        row: &Row,
        mut existing: Entry,
        copy: Option<Entry>,
        frames: Option<usize>,
    ) -> Result<Option<Entry>> {
        if let Some(copy) = copy {
            if copy.path != existing.path {
                fs::remove_file(copy.path)?;
            } else {
                // `expect_track` had no file to read tags from.
                existing.meta.extend(copy.meta);
            }
        }
        if row.analysis.is_none()
            || (frames.is_none() && self.data.lock().catalog.local.contains_key(&existing.id))
        {
            return Ok(None);
        }
        match frames {
            Some(frames) => apply_verified(&mut existing, row, frames)?,
            None => apply_analysis(&mut existing, row)?,
        }
        Ok(Some(existing))
    }

    /// `copy` is a verified file with the row's analysis applied. Returns
    /// `None` when the library already has all it can take from this row.
    /// `frames` is the decoded length if the caller fitted the analysis to it.
    /// Then `keep_existing` decides what is new here.
    pub(super) fn prepare_track(
        &self,
        row: &Row,
        copy: Option<Entry>,
        frames: Option<usize>,
    ) -> Result<Option<Update>> {
        let id = Id::try_from(row.id.clone())?;
        let current = self.lib.lookup(id).ok();
        let updated = match &current {
            Some(existing) if existing.path.is_file() => {
                self.refresh_existing(row, existing.clone(), copy, frames)?
            }
            _ => copy,
        };
        let Some(mut entry) = updated else {
            return Ok(None);
        };
        if let Some(old) = &current {
            // A repaired path must not replace local names or manual edits.
            entry.title.clone_from(&old.title);
            entry.artist.clone_from(&old.artist);
            entry.inherit_loudness(old);
            if let Some(notes) = self.data.lock().catalog.local.get(&id) {
                notes.apply(old, &mut entry);
            }
        }
        Ok(Some(Update {
            entry,
            notes: row.analysis.as_ref().map(|a| a.notes.clone()),
            prior: current,
            fill: false,
        }))
    }
    fn fit_track(&self, row: &Row, mut copy: Entry, frames: usize) -> Result<Option<Update>> {
        let mut row = row.clone();
        if let Some(analysis) = &mut row.analysis {
            analysis.fit(frames);
        }
        apply_verified(&mut copy, &row, frames)?;
        self.prepare_track(&row, Some(copy), Some(frames))
    }
    /// Show a track whose file is still on its way, under the rules of
    /// `import_track`. Returns what `withdraw_track` needs.
    pub(in crate::desk) fn expect_track(
        &self,
        row: &Row,
        copy: Entry,
        frames: usize,
    ) -> Result<Expected> {
        let id = copy.id;
        let mut update = self
            .fit_track(row, copy, frames)?
            .context("The track is here already")?;
        let mut data = self.data.lock();
        let c = &mut data.catalog;
        update.keep_existing(c);
        c.linked_only.remove(&id.to_string());
        let admitted = admit(c, &mut self.lib.entries.write(), vec![update])?;
        drop(data);
        self.generation.fetch_add(1, Ordering::Relaxed);
        Ok(Expected(admitted))
    }
    /// The file never came.
    pub(in crate::desk) fn withdraw_track(&self, Expected(admitted): Expected) {
        let mut data = self.data.lock();
        let c = &mut data.catalog;
        let mut entries = self.lib.entries.write();
        for (id, prior, _) in &admitted.prior {
            if prior.is_none() {
                entries.remove(id);
            }
        }
        admitted.undo(c, &mut entries);
        drop((entries, data));
        self.save_soon();
    }
    /// One recording from the owner's other computer. Grids, cues and
    /// names already here win. A public copy never clears a private mark.
    /// `frames` is its length if the caller decoded it.
    pub(in crate::desk) fn import_track(
        self: &Arc<Self>,
        row: &Row,
        copy: Entry,
        frames: Option<usize>,
    ) -> Result<Id> {
        let (id, path) = (copy.id, copy.path.clone());
        let frames = match frames {
            Some(frames) => frames,
            None => playable_frames(&copy)?,
        };
        let Some(mut update) = self.fit_track(row, copy, frames)? else {
            return Ok(id);
        };
        let serialize = self.files.lock();
        let mut data = self.data.lock();
        let c = &mut data.catalog;
        update.keep_existing(c);
        let key = id.to_string();
        // Its own file here makes it independent of an unlinked library.
        let shown = update.path() == path
            && update.prior.as_ref().is_none_or(|old| old.path != path)
            && c.linked_only.remove(&key);
        let admitted = admit(c, &mut self.lib.entries.write(), vec![update]);
        let result = admitted.and_then(|admitted| {
            let saved = self.store_collection(&mut data);
            if saved.is_err() {
                admitted.undo(&mut data.catalog, &mut self.lib.entries.write());
            }
            saved
        });
        if let Err(err) = result {
            // The copy itself stays where a mark was set meanwhile.
            let stays = self.lib.lookup(id).is_ok_and(|e| e.path == path);
            if shown && !stays {
                data.catalog.linked_only.insert(key);
            }
            return Err(err);
        }
        drop(data);
        drop(serialize);
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.clear_previews();
        Ok(id)
    }
    /// A track this library can already play with a grid and cues, so the
    /// other computer has nothing to add.
    pub(in crate::desk) fn complete_track(&self, id: Id) -> bool {
        self.lib.lookup(id).is_ok_and(|e| {
            available_file(&e.path) && e.gridded() && has_cues(&self.data.lock().catalog, &e)
        })
    }
    /// Whether `theirs` has a grid or cues that `own` lacks here.
    pub(in crate::desk) fn completes(&self, own: &Entry, theirs: &Analysis) -> bool {
        let n = &theirs.notes;
        let cued = !n.cues.is_empty()
            || n.phrases.is_some()
            || theirs.marks.cue != 0.
            || theirs.marks.drop != 0.;
        (theirs.has_grid && !own.gridded()) || (cued && !has_cues(&self.data.lock().catalog, own))
    }
}
