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
    /// Explicit requests come first, including one already in progress.
    requested: VecDeque<Id>,
    /// The automatic scan takes each track only once per run.
    seen: HashSet<Id>,
    now: Option<Id>,
    done: usize,
    /// The host can defer the current track while waiting for resources.
    pub paused: bool,
    /// A separate, session-only choice. Keep it even when the queue is empty.
    pub user_paused: bool,
    /// A one-shot notice for the window that requested a new measurement.
    pub reanalysis: Option<String>,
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
    /// Promote a pending job or join a running one. A previous attempt,
    /// including a cancelled one, never blocks an explicit request.
    pub fn request(&mut self, id: Id) -> bool {
        if self.requested.contains(&id) {
            return false;
        }
        if self.now == Some(id) {
            self.requested.push_front(id);
        } else {
            if !self.seen.insert(id) {
                self.pending.retain(|&pending| pending != id);
            }
            self.requested.push_back(id);
        }
        true
    }
    pub fn requested(&self, id: Id) -> bool {
        self.requested.front() == Some(&id)
    }
    /// The same track until it is done.
    pub fn up_next(&mut self) -> Option<Id> {
        if self.user_paused {
            return None;
        }
        self.now = self
            .now
            .or_else(|| self.requested.front().copied())
            .or_else(|| self.pending.pop_front());
        if self.now.is_none() {
            self.done = 0;
        }
        self.now
    }
    /// False for a result that comes after `cancel`.
    pub fn done(&mut self, id: Id) -> bool {
        let current = self.now == Some(id);
        if current {
            if self.requested(id) {
                self.requested.pop_front();
            }
            self.now = None;
            self.done += 1;
        }
        current
    }
    pub fn cancel(&mut self) {
        self.pending.clear();
        self.requested.clear();
        self.now = None;
        self.done = 0;
    }
    pub fn status(&self) -> Option<Value> {
        let left = self.pending.len()
            + self.requested.len()
            + usize::from(self.now.is_some_and(|id| !self.requested(id)));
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
            if !self.requested.is_empty() {
                view["grids"]["requested"] = json!(self.requested);
            }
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

/// Only an explicit request can revisit a prior estimate. Prepare a copy so
/// a cancellation, uncertain result or decode failure leaves good data intact.
pub fn retry_candidate(mut e: Entry, notes: Option<&Edits>) -> (Entry, [bool; 2]) {
    let source = e.meta.get("SelectaGridSource").map(String::as_str);
    let keep_grid = !matches!(source, None | Some("selecta"))
        || notes
            .is_some_and(|n| n.selecta_grid || n.linked_grid.is_some() || n.source_grid.is_some());
    if !keep_grid && source == Some("selecta") && e.gridded() {
        e.has_grid = false;
        e.marks.grid = 0.;
        // This tempo came from the previous measurement, not a file tag.
        e.tagged = false;
    }
    if e.meta
        .get(Entry::GRID_TRIED)
        .is_some_and(|s| s == Entry::GRID_UNCERTAIN || s == "uncertain-v2")
    {
        e.meta.remove(Entry::GRID_TRIED);
    }
    match e.meta.get(Entry::KEY_TRIED).map(String::as_str) {
        Some("estimated") => {
            e.key.clear();
            e.meta.remove(Entry::KEY_TRIED);
        }
        Some("uncertain-v2") => {
            e.meta.remove(Entry::KEY_TRIED);
        }
        _ => {}
    }
    let [grid, key] = wanted(&e, notes);
    (e, [grid && !keep_grid, key])
}

/// Check ownership again at completion, including edits made during decode.
/// Keep an earlier estimate if this pass could not improve on it.
pub fn refill(
    e: &mut Entry,
    notes: Option<&Edits>,
    attempted: [bool; 2],
    grid: Option<&Measured>,
    key: Option<Option<&str>>,
) -> (bool, &'static str) {
    let (candidate, [grid_ok, key_ok]) = retry_candidate(e.clone(), notes);
    let try_grid = attempted[0] && grid_ok;
    let found = grid
        .filter(|_| try_grid)
        .and_then(|g| g.grid_on(&candidate));
    let key = key.filter(|_| attempted[1] && key_ok);
    let notice = if found.is_some() {
        "Beatgrid measured. Reload the track to use it on a deck."
    } else if try_grid && e.gridded() {
        "Beatgrid uncertain. Kept the previous grid."
    } else if try_grid {
        "Beatgrid uncertain. Set the first beat in Grid & cues."
    } else if let Some(key) = key {
        if key.is_some() {
            "Key measured. Kept the existing grid settings."
        } else {
            "Key uncertain. Kept the existing settings."
        }
    } else {
        return (false, "Kept your edits. No analysis needed.");
    };
    let missing = try_grid && !e.gridded();
    let key = key.filter(|k| k.is_some() || e.key.is_empty());
    let changed = store(e, found, missing, key);
    (changed, notice)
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
    store(e, found, no_grid, key.filter(|_| no_key))
}

fn store(e: &mut Entry, found: Option<Marks>, no_grid: bool, key: Option<Option<&str>>) -> bool {
    // Running the detector again can give exactly the same answer. Avoid a
    // save and a full library refresh for that case.
    let mut changed = false;
    if let Some(marks) = found {
        changed = marks != e.marks
            || !e.has_grid
            || !e.tagged
            || e.meta.contains_key(Entry::GRID_TRIED)
            || e.meta
                .get("SelectaGridSource")
                .is_none_or(|s| s != "selecta");
        e.marks = marks;
        (e.tagged, e.has_grid) = (true, true);
        e.meta.insert("SelectaGridSource".into(), "selecta".into());
        e.meta.remove(Entry::GRID_TRIED);
    } else if no_grid {
        changed = e
            .meta
            .insert(Entry::GRID_TRIED.into(), Entry::GRID_UNCERTAIN.into())
            .as_deref()
            != Some(Entry::GRID_UNCERTAIN);
    }
    if let Some(found) = key {
        changed |= e.key != found.unwrap_or_default();
        e.key = found.unwrap_or_default().into();
        let how = if found.is_some() {
            "estimated"
        } else {
            "uncertain-v2"
        };
        changed |= e
            .meta
            .insert(Entry::KEY_TRIED.into(), how.into())
            .as_deref()
            != Some(how);
    }
    changed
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
                three_two: None,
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
    fn only_unresolved_two_for_three_candidates_get_a_single_retry() {
        let mut tagged = row();
        tagged
            .meta
            .insert(Entry::GRID_TRIED.into(), "uncertain-v2".into());
        tagged.marks.bpm = 116.;
        assert!(!wanted(&tagged, None)[0]);
        tagged.tagged = true;
        assert!(wanted(&tagged, None)[0]);
        let manual = Edits {
            manual: true,
            pinned: [Field::Grid].into(),
            ..Default::default()
        };
        assert!(!wanted(&tagged, Some(&manual))[0]);
        tagged.marks.bpm = 174.;
        assert!(!wanted(&tagged, None)[0]);
        tagged.marks.bpm = 116.;
        assert!(fill(&mut tagged, None, None, None));
        assert!(!wanted(&tagged, None)[0]);
        assert!(!fill(&mut tagged, None, None, None));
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
    fn reanalysis_promotes_and_joins_but_never_duplicates_a_measurement() {
        let [a, b, c] = [1, 2, 3].map(|n| Id([n; 32]));
        let mut q = Queue::default();
        q.add(vec![a, b]);
        assert_eq!(q.up_next(), Some(b));
        assert!(q.request(a));
        assert!(q.request(b));
        assert!(!q.request(a) && !q.request(b));
        q.add(vec![c, b, a]);
        assert_eq!(q.status().unwrap()["total"], 3);
        assert_eq!(q.up_next(), Some(b));
        assert!(q.requested(b) && q.done(b));
        q.user_paused = true;
        assert!(q.up_next().is_none());
        let mut view = json!({});
        q.snapshot(&mut view);
        assert_eq!(view["grids"]["requested"], json!([a]));
        q.user_paused = false;
        assert_eq!(q.up_next(), Some(a));
        assert!(q.done(a));
        assert!(q.request(a));
        assert_eq!(q.up_next(), Some(a));
        q.cancel();
        assert!(!q.done(a));
        q.add(vec![a, b, c]);
        assert!(q.up_next().is_none());
        assert!(q.request(a));
        assert_eq!(q.up_next(), Some(a));
        assert!(q.done(a));
        assert!(q.status().is_none());
    }

    #[test]
    fn reanalysis_keeps_good_estimates_on_uncertainty_and_can_improve_them_later() {
        let mut song = row();
        song.marks.cue = 512.;
        song.marks.drop = 12000.;
        song.tagged = true;
        song.marks.bpm = 174.;
        assert!(fill(&mut song, None, None, Some(None)));
        assert_eq!(song.meta[Entry::GRID_TRIED], Entry::GRID_UNCERTAIN);
        assert_eq!(wanted(&song, None), [false, false]);
        let retry = |e: &Entry| retry_candidate(e.clone(), None).1;
        assert_eq!(retry(&song), [true, true]);
        // A tempo tag alone never supplies a downbeat.
        let (changed, message) = refill(&mut song, None, [true; 2], None, Some(None));
        assert!(!changed);
        assert!(message.contains("Grid & cues"));
        assert!(!song.gridded() && song.tagged);
        assert_eq!(song.marks.bpm, 174.);
        assert!(
            refill(
                &mut song,
                None,
                [true; 2],
                Some(&sure(174.)),
                Some(Some("4A"))
            )
            .0
        );
        assert_eq!(retry(&song), [true, true]);
        let saved = json!(song);
        assert!(!refill(&mut song, None, [true; 2], None, Some(None)).0);
        assert_eq!(json!(song), saved);
        assert!(
            refill(
                &mut song,
                None,
                [true; 2],
                Some(&sure(136.)),
                Some(Some("8B"))
            )
            .0
        );
        assert_eq!((song.marks.bpm, song.key.as_str()), (136., "8B"));
        assert_eq!((song.marks.cue, song.marks.drop), (512., 12000.));
        assert_eq!(wanted(&song, None), [false, false]);
    }

    #[test]
    fn reanalysis_rechecks_origin_and_edits_even_at_a_zero_downbeat() {
        let mut song = row();
        song.has_grid = true;
        song.tagged = true;
        song.marks.bpm = 128.;
        song.key = "6A".into();
        for source in [None, Some("rekordbox"), Some("manual"), Some("rebased")] {
            if let Some(name) = source {
                song.meta.insert("SelectaGridSource".into(), name.into());
            }
            let before = json!(song);
            assert_eq!(retry_candidate(song.clone(), None).1, [false; 2]);
            assert!(
                !refill(
                    &mut song,
                    None,
                    [true; 2],
                    Some(&sure(174.)),
                    Some(Some("1A"))
                )
                .0
            );
            assert_eq!(json!(song), before);
        }
        song.meta
            .insert("SelectaGridSource".into(), "selecta".into());
        song.meta
            .insert(Entry::KEY_TRIED.into(), "estimated".into());
        let (_, fields) = retry_candidate(song.clone(), None);
        assert_eq!(fields, [true; 2]);
        let edits = Edits {
            manual: true,
            pinned: [Field::Grid, Field::Key].into(),
            ..Default::default()
        };
        let before = json!(song);
        assert!(
            !refill(
                &mut song,
                Some(&edits),
                fields,
                Some(&sure(174.)),
                Some(Some("8B"))
            )
            .0
        );
        assert_eq!(json!(song), before);
        song.meta.insert(Entry::GRID_TRIED.into(), "off".into());
        assert_eq!(retry_candidate(song.clone(), None).1, [false, true]);
        song.meta.insert("TotalTime".into(), "3600".into());
        assert_eq!(retry_candidate(song, None).1, [false; 2]);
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
