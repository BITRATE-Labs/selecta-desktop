//! Add a verified recording with its analysis. Playlist packages and the
//! owner's other computers share these rules. Files are decoded before any
//! library lock, then every change lands in one save or none does.
use super::*;
use playlist_package::{Analysis, Row, apply_analysis, apply_verified};

pub(super) struct Update {
    entry: Entry,
    notes: Option<shared::Notes>,
    prior: Option<Entry>,
    /// Put `notes` in place of the ones here. Only for notes without cues.
    fill: bool,
}
/// What `admit` changed besides the entries, to undo a failed save.
pub(super) struct Admitted {
    prior: Vec<(Id, Option<Entry>, Marks)>,
    notes: Vec<(Id, Option<shared::Notes>, shared::Notes)>,
    offline: Vec<Id>,
}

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
        if let Some(notes) = update.notes
            && (update.fill || !c.local.contains_key(&id))
        {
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
    pub(super) fn ids(self) -> Vec<Id> {
        self.prior.into_iter().map(|(id, ..)| id).collect()
    }
}
/// A tempo from a tag alone says nothing about the first downbeat.
fn has_grid(e: &Entry) -> bool {
    e.has_grid || e.marks.grid != 0.
}
/// Whether the DJ or a linked library decided about cues here. An empty
/// record counts: cues may have been deleted. An edit of only the grid or
/// names doesn't.
fn has_cues(c: &Catalog, e: &Entry) -> bool {
    use shared::Field::{Cue, Drop};
    if e.marks.cue != 0. || e.marks.drop != 0. || c.imported(e.id).next().is_some() {
        return true;
    }
    c.local.get(&e.id).is_some_and(|n| {
        let other = !n.manual || n.pinned.is_empty() || n.keeps(Cue) || n.keeps(Drop);
        other
            || !n.cues.is_empty()
            || !n.hidden.is_empty()
            || n.phrases.is_some()
            || n.primary_drop.is_some()
    })
}
impl Update {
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
        if has_grid(old) || (old.tagged && !mine.has_grid) {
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
        let usable = current.as_ref().is_some_and(|e| e.path.is_file());
        let mut entry = match (usable, copy) {
            (true, copy) => {
                let existing = current.clone().unwrap();
                if let Some(copy) = copy
                    && copy.path != existing.path
                {
                    fs::remove_file(copy.path)?;
                }
                if row.analysis.is_none()
                    || (frames.is_none() && self.data.lock().catalog.local.contains_key(&id))
                {
                    return Ok(None);
                }
                let mut existing = existing;
                match frames {
                    Some(frames) => apply_verified(&mut existing, row, frames)?,
                    None => apply_analysis(&mut existing, row)?,
                }
                existing
            }
            (false, Some(copy)) => copy,
            (false, None) => return Ok(None),
        };
        if let Some(old) = &current {
            // A repaired path must not replace local names or manual edits.
            entry.title.clone_from(&old.title);
            entry.artist.clone_from(&old.artist);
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
    /// One recording from the owner's other computer. A new file stays out of
    /// rooms until the owner shares it. Grids, cues and names already here win.
    pub(in crate::desk) fn import_track(
        self: &Arc<Self>,
        row: &Row,
        mut copy: Entry,
    ) -> Result<Id> {
        let (id, path) = (copy.id, copy.path.clone());
        let frames = verified_frames_while(&copy, &|| true)?;
        let mut row = row.clone();
        if let Some(analysis) = &mut row.analysis {
            analysis.fit(frames);
        }
        apply_verified(&mut copy, &row, frames)?;
        let Some(mut update) = self.prepare_track(&row, Some(copy), Some(frames))? else {
            return Ok(id);
        };
        let serialize = self.files.lock();
        let mut data = self.data.lock();
        let c = &mut data.catalog;
        update.keep_existing(c);
        let key = id.to_string();
        let copied =
            update.path() == path && update.prior.as_ref().is_none_or(|old| old.path != path);
        let marked = copied && c.private_tracks.insert(key.clone());
        // Its own file here makes it independent of an unlinked library.
        let shown = copied && c.linked_only.remove(&key);
        let admitted = admit(c, &mut self.lib.entries.write(), vec![update]);
        let result = admitted.and_then(|admitted| {
            let saved = self.store_collection(&mut data);
            if saved.is_err() {
                admitted.undo(&mut data.catalog, &mut self.lib.entries.write());
            }
            saved
        });
        if let Err(err) = result {
            // A copy that stays for a newer mark must stay out of rooms too.
            let stays = self.lib.lookup(id).is_ok_and(|e| e.path == path);
            if marked && !stays {
                data.catalog.private_tracks.remove(&key);
            }
            if shown && !stays {
                data.catalog.linked_only.insert(key);
            }
            return Err(err);
        }
        drop(data);
        drop(serialize);
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.clear_previews();
        self.prepare_grids(vec![id]);
        Ok(id)
    }
    /// A track this library can already play with a grid and cues, so the
    /// other computer has nothing to add.
    pub(in crate::desk) fn complete_track(&self, id: Id) -> bool {
        self.lib.lookup(id).is_ok_and(|e| {
            available_file(&e.path) && has_grid(&e) && has_cues(&self.data.lock().catalog, &e)
        })
    }
    /// Whether `theirs` has a grid or cues that `own` lacks here.
    pub(in crate::desk) fn completes(&self, own: &Entry, theirs: &Analysis) -> bool {
        let n = &theirs.notes;
        let cued = !n.cues.is_empty()
            || n.phrases.is_some()
            || theirs.marks.cue != 0.
            || theirs.marks.drop != 0.;
        (theirs.has_grid && !has_grid(own)) || (cued && !has_cues(&self.data.lock().catalog, own))
    }
}
