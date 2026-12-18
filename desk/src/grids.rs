//! Missing tempos, filled between sets one edit at a time. The host runs
//! the work (a thread on Windows, Workers in the browser); this queue says
//! what is next and whether a result still counts.
use selecta_engine::*;
use serde_json::{Value, json};
use std::collections::{HashSet, VecDeque};

#[derive(Default)]
pub struct Queue {
    pub pending: VecDeque<Id>,
    pub seen: HashSet<Id>,
    pub active: bool,
    pub paused: bool,
    pub epoch: u64,
    pub found: usize,
}
impl Queue {
    /// True when a worker should start.
    pub fn enqueue(&mut self, ids: Vec<Id>) -> bool {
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
    pub fn status(&self) -> Option<Value> {
        (!self.pending.is_empty()).then(|| {
            json!({
              "done":self.seen.len()-self.pending.len(),"total":self.seen.len(),
              "paused":self.paused,"found":self.found
            })
        })
    }
    // A selected edit gets its grid from the deck decode. A background
    // result in flight must neither commit it nor pop the following edit.
    pub fn claim(&mut self, id: Id) {
        if self.seen.contains(&id)
            && let Some(i) = self.pending.iter().position(|x| *x == id)
        {
            self.pending.remove(i);
        }
    }
    pub fn current(&self, id: Id, epoch: u64) -> bool {
        self.epoch == epoch && self.pending.front() == Some(&id)
    }
    pub fn cancel(&mut self) {
        *self = Self {
            epoch: self.epoch.wrapping_add(1),
            active: self.active,
            ..Default::default()
        };
    }
}
/// A row with no tempo yet, of a length worth measuring.
pub fn missing(entry: &Entry) -> bool {
    !entry.tagged
        && entry.marks == Marks::default()
        && entry
            .meta
            .get("TotalTime")
            .and_then(|v| v.parse::<f64>().ok())
            .is_none_or(|n| n == 0. || (24.0..=1600.0).contains(&n))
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
