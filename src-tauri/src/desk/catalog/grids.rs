//! Local folder imports return as soon as the rows are searchable. This
//! single worker fills missing keys and tempos between sets (the queue is shared
//! with the browser, in selecta-desk). It never prepares room
//! pages, moves a deck, writes a source file or evicts the live clip cache.
use super::*;
use std::{
    cell::Cell,
    sync::Weak,
    time::{Duration, Instant},
};

pub(in crate::desk) use selecta_desk::grids::Queue;
use selecta_desk::grids::missing;

pub(super) fn needs_key(e: &Entry) -> bool {
    e.key.trim().is_empty()
        && !e.meta.contains_key("KeyAnalysis")
        && e.meta
            .get("TotalTime")
            .and_then(|v| v.parse::<f64>().ok())
            .is_none_or(|n| n == 0. || (24.0..=1600.0).contains(&n))
}
pub(super) fn apply_key(
    e: &mut Entry,
    estimate: Option<&str>,
    local: Option<&shared::Notes>,
) -> bool {
    if !needs_key(e) || local.is_some_and(|n| n.keeps(shared::Field::Key)) {
        return false;
    }
    if let Some(k) = estimate {
        e.key = k.to_owned();
    }
    e.meta.insert(
        "KeyAnalysis".into(),
        if estimate.is_some() {
            "estimated"
        } else {
            "uncertain"
        }
        .into(),
    );
    true
}
impl Desk {
    pub(in crate::desk) fn resume_keys(self: &Arc<Self>) {
        let ids = self
            .lib
            .entries
            .read()
            .values()
            .filter(|e| e.meta.contains_key("DateAdded") && needs_key(e))
            .map(|e| e.id)
            .collect();
        self.prepare_grids(ids);
    }

    pub fn cancel_grids(&self) {
        self.grid_jobs.lock().cancel();
    }
    pub(super) fn prepare_grids(self: &Arc<Self>, ids: Vec<Id>) {
        if !self.grid_jobs.lock().enqueue(ids) {
            return;
        }
        let weak = Arc::downgrade(self);
        if thread::Builder::new()
            .name("folder-grid".into())
            .spawn(move || worker(weak))
            .is_err()
        {
            *self.grid_jobs.lock() = Queue::default();
            self.warn(
                "Folder added. Missing tempos and keys will be checked when you load a track."
                    .into(),
            );
        }
    }
    fn idle_for_grid(&self, epoch: u64) -> bool {
        if self.grid_jobs.lock().epoch != epoch
            || self.importing.lock().active
            || self.preload.busy()
            || !preload::headroom(800)
        {
            return false;
        }
        let mode = self.mode.lock();
        let Mode::Active(s) = &*mode else {
            return false;
        };
        if s.status.lock().role != Actor::Solo {
            return false;
        }
        let live = s.live.lock();
        let b = &live.mix.board;
        live.recorder.is_none()
            && b.sampler.mask == 0
            && b.decks
                .iter()
                .all(|d| !d.playing && !d.jog.moving() && (d.id == Id::default() || d.ready()))
    }
    fn analyze_idle(&self, id: Id, epoch: u64) -> Option<bool> {
        let Some(entry) = self
            .lib
            .lookup(id)
            .ok()
            .filter(|e| missing(e) || needs_key(e))
        else {
            return Some(false);
        };
        let interrupted = Cell::new(false);
        let checked = Cell::new(Instant::now());
        let current = || {
            if checked.get().elapsed() >= Duration::from_millis(16) {
                checked.set(Instant::now());
                if !self.idle_for_grid(epoch) {
                    interrupted.set(true);
                }
            }
            !interrupted.get()
        };
        let Ok(clip) = decode_while(&entry, &current) else {
            return (!interrupted.get()).then_some(false);
        };
        if !self.idle_for_grid(epoch) {
            return None;
        }
        let key = needs_key(&entry).then(|| tonality::estimate(&clip.data, &current));
        if interrupted.get() {
            return None;
        }
        let measured = if missing(&entry) {
            self.lib.measure(&clip).filter(|a| a.recommended)
        } else {
            None
        };
        if !self.idle_for_grid(epoch) {
            return None;
        }
        // A manual edit, linked source, selected track or replacement while
        // analyzing wins. Never address a file by title, path or list row.
        let mode = self.mode.lock();
        let Mode::Active(s) = &*mode else { return None };
        if s.status.lock().role != Actor::Solo {
            return None;
        }
        if s.planned().decks.iter().any(|d| d.id == id) {
            return Some(false);
        }
        let data = self.data.lock();
        let local = data.catalog.local.get(&id);
        if data
            .catalog
            .sources()
            .any(|l| l.items.contains_key(&id.to_string()))
        {
            return Some(false);
        }
        let mut entries = self.lib.entries.write();
        let Some(e) = entries.get_mut(&id) else {
            return Some(false);
        };
        if entry.path != e.path || !self.grid_jobs.lock().current(id, epoch) {
            return Some(false);
        }
        let changed = key.is_some_and(|value| apply_key(e, value, local));
        if let Some(grid) = measured
            && missing(e)
            && !local.is_some_and(|n| n.manual)
        {
            e.marks = grid.grid_for(e.marks);
            e.tagged = true;
            e.has_grid = true;
            e.meta.insert("SelectaGridSource".into(), "selecta".into());
            return Some(true);
        }
        Some(changed)
    }
}

fn worker(weak: Weak<Desk>) {
    let mut saved = Instant::now();
    let mut dirty = false;
    while let Some(desk) = weak.upgrade() {
        let next = {
            let mut q = desk.grid_jobs.lock();
            match q.pending.front().copied() {
                Some(id) => Some((id, q.epoch)),
                None => {
                    *q = Queue {
                        epoch: q.epoch,
                        ..Default::default()
                    };
                    None
                }
            }
        };
        if dirty && (next.is_none() || saved.elapsed() > Duration::from_secs(6)) {
            if let Err(e) = desk.persist_library() {
                desk.warn(format!("Could not save track analysis. {e}"));
                desk.cancel_grids();
            }
            dirty = false;
            saved = Instant::now();
        }
        let Some((id, epoch)) = next else {
            break;
        };
        let update = if desk.idle_for_grid(epoch) {
            desk.analyze_idle(id, epoch)
        } else {
            None
        };
        {
            let mut q = desk.grid_jobs.lock();
            if q.current(id, epoch) {
                q.paused = update.is_none();
                if let Some(found) = update {
                    q.pending.pop_front();
                    q.found += usize::from(found);
                }
            }
        }
        dirty |= update == Some(true);
        drop(desk);
        if update.is_none() {
            thread::sleep(Duration::from_millis(500));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tempo_tag_does_not_prevent_key_analysis_and_edits_win() {
        let mut e = Entry {
            id: Id::default(),
            path: Default::default(),
            artist: String::new(),
            title: String::new(),
            key: String::new(),
            marks: Marks::default(),
            tagged: true,
            has_grid: true,
            meta: Default::default(),
        };
        assert!(!missing(&e) && needs_key(&e));
        let notes = shared::Notes {
            manual: true,
            ..Default::default()
        };
        assert!(!apply_key(&mut e, Some("4A"), Some(&notes)));
        assert!(apply_key(&mut e, Some("4A"), None));
        assert!(!apply_key(&mut e, Some("7B"), None));
        assert_eq!(e.key, "4A");
        e.meta.clear();
        assert!(!apply_key(&mut e, Some("7B"), None));
        e.key.clear();
        assert!(apply_key(&mut e, None, None));
        assert!(!needs_key(&e) && e.key.is_empty());
    }
}
