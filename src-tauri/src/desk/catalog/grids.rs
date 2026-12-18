//! Local folder imports return as soon as the rows are searchable. This
//! single worker fills missing tempos between sets. It never prepares room
//! pages, moves a deck, writes a source file or evicts the live clip cache.
use super::*;
use std::{
    cell::Cell,
    collections::HashSet,
    sync::Weak,
    time::{Duration, Instant},
};

#[derive(Default)]
pub(in crate::desk) struct Queue {
    pending: VecDeque<Id>,
    seen: HashSet<Id>,
    active: bool,
    paused: bool,
    epoch: u64,
    found: usize,
}
impl Queue {
    fn enqueue(&mut self, ids: Vec<Id>) -> bool {
        for id in ids {
            if self.seen.insert(id) {
                self.pending.push_back(id);
            }
        }
        if self.active || self.pending.is_empty() {
            return false;
        }
        self.active = true;
        true
    }
    pub(super) fn status(&self) -> Option<Value> {
        (!self.pending.is_empty()).then(|| {
            json!({
              "done":self.seen.len()-self.pending.len(),"total":self.seen.len(),
              "paused":self.paused,"found":self.found
            })
        })
    }
    // A selected edit gets its grid from the deck decode. A background
    // result in flight must neither commit it nor pop the following edit.
    pub(in crate::desk) fn claim(&mut self, id: Id) {
        if self.seen.contains(&id)
            && let Some(i) = self.pending.iter().position(|x| *x == id)
        {
            self.pending.remove(i);
        }
    }
    fn current(&self, id: Id, epoch: u64) -> bool {
        self.epoch == epoch && self.pending.front() == Some(&id)
    }
    fn cancel(&mut self) {
        *self = Self {
            epoch: self.epoch.wrapping_add(1),
            active: self.active,
            ..Default::default()
        };
    }
}
fn missing(entry: &Entry) -> bool {
    !entry.tagged
        && entry.marks == Marks::default()
        && entry
            .meta
            .get("TotalTime")
            .and_then(|v| v.parse::<f64>().ok())
            .is_none_or(|n| n == 0. || (24.0..=1600.0).contains(&n))
}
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
                .linked
                .as_ref()
                .is_some_and(|l| l.items.contains_key(&id.to_string()))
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selecting_a_queued_track_does_not_discard_its_neighbor() {
        let mut q = Queue::default();
        let ids = [Id([1; 32]), Id([2; 32]), Id([3; 32])];
        assert!(q.enqueue(ids.to_vec()));
        let epoch = q.epoch;
        assert!(q.current(ids[0], epoch));
        q.claim(ids[2]);
        q.claim(ids[0]);
        assert!(!q.current(ids[0], epoch));
        assert!(q.current(ids[1], epoch));
        assert_eq!(q.pending.len(), 1);
        q.cancel();
        assert!(!q.current(ids[1], epoch));
    }

    #[test]
    fn one_worker_across_overlapping_imports_and_cancellation() {
        let mut q = Queue::default();
        let x = Id([7; 32]);
        let y = Id([8; 32]);
        assert!(q.enqueue(vec![x, x]));
        assert!(!q.enqueue(vec![x, y]));
        assert_eq!(q.pending.len(), 2);
        let epoch = q.epoch;
        q.cancel();
        assert_ne!(q.epoch, epoch);
        assert!(q.status().is_none());
        assert!(!q.enqueue(vec![y]));
        assert_eq!(q.pending, vec![y]);
    }
}
