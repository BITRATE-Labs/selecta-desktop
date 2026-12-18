//! Local folder imports return as soon as the rows are searchable. This
//! single worker fills missing tempos between sets (the queue is shared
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
impl Desk {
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
            self.warn("Folder added. Missing tempos will be checked when you load a track.".into());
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
        let Some(entry) = self.lib.lookup(id).ok().filter(missing) else {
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
        let Some(measured) = self.lib.measure(&clip).filter(|a| a.recommended) else {
            return Some(false);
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
        if data.catalog.local.get(&id).is_some_and(|n| n.manual)
            || data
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
        if !missing(e) || entry.path != e.path || !self.grid_jobs.lock().current(id, epoch) {
            return Some(false);
        }
        e.marks = measured.grid_for(e.marks);
        e.tagged = true;
        e.has_grid = true;
        Some(true)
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
                desk.warn(format!("Could not save analyzed tempos. {e}"));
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
