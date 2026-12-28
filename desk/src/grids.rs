//! Tracks without a grid, BPM or key, filled in one at a time. The host runs
//! the work (a thread on Windows, Workers in the browser). What is still to
//! be done is read from the library; this queue only says what comes next.
use crate::catalog::{Edits, Field};
use selecta_engine::{rhythm::Measured, *};
use serde_json::{Value, json};
use std::collections::{HashSet, VecDeque};

#[derive(Default)]
pub struct Queue {
    pending: VecDeque<Id>,
    /// Everything this run has taken on, so nothing comes twice.
    seen: HashSet<Id>,
    now: Option<Id>,
    done: usize,
    /// The host can defer the current track while waiting for resources.
    pub paused: bool,
    /// A separate, session-only choice. Keep it even when the queue is empty.
    pub user_paused: bool,
}
impl Queue {
    /// New arrivals go before the backlog.
    pub fn add(&mut self, ids: Vec<Id>) {
        for id in ids {
            if self.seen.insert(id) {
                self.pending.push_front(id);
            }
        }
    }
    /// The same track until it is done.
    pub fn up_next(&mut self) -> Option<Id> {
        if self.user_paused {
            return None;
        }
        self.now = self.now.take().or_else(|| self.pending.pop_front());
        if self.now.is_none() {
            self.done = 0;
        }
        self.now
    }
    /// False for a result that comes after `cancel`.
    pub fn done(&mut self, id: Id) -> bool {
        let current = self.now == Some(id);
        if current {
            self.now = None;
            self.done += 1;
        }
        current
    }
    pub fn cancel(&mut self) {
        self.pending.clear();
        self.now = None;
        self.done = 0;
    }
    pub fn status(&self) -> Option<Value> {
        let left = self.pending.len() + usize::from(self.now.is_some());
        (left > 0).then(|| {
            // An in-flight measurement can still finish and be kept.
            let paused = self.paused || (self.user_paused && self.now.is_none());
            json!({
              "done":self.done,"total":self.done+left,"paused":paused,"now":self.now
            })
        })
    }
    pub fn snapshot(&self, view: &mut Value) {
        view["library_paused"] = self.user_paused.into();
        if let Some(progress) = self.status() {
            view["grids"] = progress;
        }
    }
}

/// What a track still lacks and nobody has tried to find: its grid, its key.
/// The DJ's own values stay, and so does a key the DJ cleared.
pub fn wanted(e: &Entry, notes: Option<&Edits>) -> [bool; 2] {
    let own = |field| notes.is_some_and(|n| n.keeps(field));
    [
        e.wants_grid() && !own(Field::Grid),
        e.wants_key() && !own(Field::Key),
    ]
}
/// Keep what was measured. Without a sure result, only that it was tried.
/// True when the row changed.
pub fn fill(
    e: &mut Entry,
    notes: Option<&Edits>,
    grid: Option<&Measured>,
    key: Option<Option<&str>>,
) -> bool {
    let [no_grid, no_key] = wanted(e, notes);
    let found = grid
        .filter(|_| !notes.is_some_and(|n| n.keeps(Field::Grid)))
        .and_then(|a| a.grid_on(e));
    if let Some(marks) = found {
        e.marks = marks;
        (e.tagged, e.has_grid) = (true, true);
        e.meta.insert("SelectaGridSource".into(), "selecta".into());
        e.meta.remove(Entry::GRID_TRIED);
    } else if no_grid {
        e.meta.insert(Entry::GRID_TRIED.into(), "uncertain".into());
    }
    let key = key.filter(|_| no_key);
    if let Some(found) = key {
        e.key = found.unwrap_or_default().into();
        let how = if found.is_some() {
            "estimated"
        } else {
            "uncertain-v2"
        };
        e.meta.insert(Entry::KEY_TRIED.into(), how.into());
    }
    found.is_some() || no_grid || key.is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row() -> Entry {
        Entry {
            id: Id([1; 32]),
            path: Default::default(),
            artist: String::new(),
            title: String::new(),
            key: String::new(),
            marks: Marks::default(),
            tagged: false,
            has_grid: false,
            meta: Default::default(),
        }
    }
    fn sure(bpm: f64) -> Measured {
        rhythm::BpmRange::default()
            .measured(rhythm::Analysis {
                bpm,
                grid: 960,
                recommended: true,
                pulse: 1.,
                downbeat: 1.,
                cues: vec![],
                odd: false,
            })
            .unwrap()
    }

    #[test]
    fn a_tagged_track_gets_its_grid_and_an_unsure_one_is_tried_once() {
        let mut tagged = row();
        (tagged.tagged, tagged.marks.bpm) = (true, 174.);
        assert_eq!(wanted(&tagged, None), [true, true]);
        assert!(fill(&mut tagged, None, Some(&sure(174.)), Some(Some("4A"))));
        assert_eq!((tagged.marks.grid, &*tagged.key), (960., "4A"));
        assert_eq!(wanted(&tagged, None), [false, false]);

        let mut unsure = row();
        assert!(fill(&mut unsure, None, None, Some(None)));
        assert!(!unsure.has_tempo() && unsure.key.is_empty());
        assert_eq!(wanted(&unsure, None), [false, false]);
        assert!(!fill(&mut unsure, None, None, Some(Some("4A"))));
        // A deck that is sure later still gives it its grid.
        assert!(fill(&mut unsure, None, Some(&sure(128.)), None));
        assert_eq!(unsure.marks.bpm, 128.);
    }

    #[test]
    fn a_previous_inconclusive_key_gets_one_retry_unless_owned() {
        let mut entry = row();
        entry
            .meta
            .insert(Entry::KEY_TRIED.into(), "uncertain".into());
        let edits = Edits {
            manual: true,
            pinned: [Field::Key].into(),
            ..Default::default()
        };
        assert!(entry.wants_key());
        assert!(!wanted(&entry, Some(&edits))[1]);
        entry.key = "8B".into();
        assert!(!entry.wants_key());
        entry.key.clear();
        assert!(fill(&mut entry, None, None, Some(None)));
        assert!(!entry.wants_key());
    }

    #[test]
    fn only_fresh_grid_results_get_the_preferred_count() {
        let mut e = row();
        e.tagged = true;
        e.marks.bpm = 87.;
        let measured = sure(174.);
        assert!(fill(&mut e, None, Some(&measured), None));
        assert_eq!(e.marks.bpm, 174.);
        let saved = e.marks;
        assert!(!fill(&mut e, None, Some(&sure(140.)), None));
        assert_eq!(e.marks, saved);
        let mut imported = row();
        imported.has_grid = true;
        imported.marks.bpm = 87.;
        imported.marks.grid = 12960.;
        let before = imported.marks;
        assert!(!fill(&mut imported, None, Some(&measured), None));
        assert_eq!(imported.marks, before);
        let mut manual = row();
        manual.marks.bpm = 87.;
        let notes = Edits {
            manual: true,
            pinned: [Field::Grid].into(),
            ..Default::default()
        };
        assert!(!fill(&mut manual, Some(&notes), Some(&measured), None));
        assert_eq!(manual.marks.bpm, 87.);
    }

    #[test]
    fn the_dj_s_own_values_stay() {
        let mut e = row();
        let own = Edits {
            manual: true,
            ..Default::default()
        };
        assert!(!fill(
            &mut e,
            Some(&own),
            Some(&sure(174.)),
            Some(Some("4A"))
        ));
        // A new title is no tempo. A typed one is, and it stays.
        let mut v = json!({"title":"Named"});
        crate::edited(&mut e, Marks::default(), &v);
        assert!(!e.has_tempo() && e.wants_grid());
        v["tempoSet"] = true.into();
        crate::edited(&mut e, Marks::default(), &v);
        assert!(e.has_tempo());
        assert!(!fill(&mut e, None, Some(&sure(174.)), None));
        assert_eq!(e.marks, Marks::default());
    }

    #[test]
    fn a_pause_keeps_the_current_result_the_backlog_and_new_arrivals() {
        let [a, b, c] = [1, 2, 3].map(|n| Id([n; 32]));
        let mut q = Queue::default();
        q.add(vec![a, b]);
        assert_eq!(q.up_next(), Some(b));
        q.user_paused = true;
        assert_eq!(q.up_next(), None);
        assert_eq!(q.status().unwrap()["paused"], false);
        assert!(q.done(b));
        q.add(vec![c, b]);
        assert_eq!(q.up_next(), None);
        assert_eq!(
            q.status().unwrap(),
            json!({"done":1,"total":3,"paused":true,"now":null})
        );
        q.user_paused = false;
        assert_eq!(q.up_next(), Some(c));
        assert!(q.done(c));
        assert_eq!(q.up_next(), Some(a));
        // A host deferral survives a manual pause and resume too.
        q.paused = true;
        q.user_paused = true;
        assert_eq!(q.up_next(), None);
        q.user_paused = false;
        assert_eq!(q.status().unwrap()["paused"], true);
        assert_eq!(q.up_next(), Some(a));
        assert!(q.done(a));
        assert!(q.status().is_none());
    }

    #[test]
    fn a_new_track_comes_first_and_a_stopped_one_does_not_return() {
        let [a, b, c] = [1, 2, 3].map(|n| Id([n; 32]));
        let mut q = Queue::default();
        q.add(vec![a, b]);
        let first = q.up_next().unwrap();
        q.add(vec![a, b, c]);
        assert_eq!(q.up_next(), Some(first));
        assert!(q.done(first));
        assert_eq!(q.up_next(), Some(c));
        assert_eq!(q.status().unwrap()["total"], 3);
        q.cancel();
        assert!(!q.done(c) && q.status().is_none());
        q.add(vec![a, b, c]);
        assert_eq!(q.up_next(), None);
    }
}
