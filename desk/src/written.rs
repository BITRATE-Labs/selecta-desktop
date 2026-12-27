//! Changes to an item are ordered per writer. The local position advances
//! even for a change received from a linked computer with an older clock.
use crate::catalog::State;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::hash::{DefaultHasher, Hash, Hasher};

/// Time and writer of a change to one part of one item.
pub type Dot = (u64, String);
/// Position and start of the library that sent a page.
pub type Mark = (u64, String);
/// A writing session and the highest position before it began.
pub type Era = (String, u64);

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    Place,
    Name,
    Look,
    Note,
    Folder,
    Private,
    Order,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct When {
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub seen: BTreeMap<String, u64>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub last: BTreeMap<Part, Dot>,
    #[serde(skip_serializing_if = "is_zero")]
    pub here: u64,
    /// For a removed cue, its old start, end and pad on an imported track.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub was: Option<(u64, Option<u64>, Option<usize>)>,
}
fn is_zero(n: &u64) -> bool {
    *n == 0
}

impl When {
    pub fn has_seen(&self, (time, writer): &Dot) -> bool {
        self.seen.get(writer).copied().unwrap_or_default() >= *time
    }
    pub fn covers(&self, other: &Self) -> bool {
        other
            .seen
            .iter()
            .all(|(writer, t)| self.seen.get(writer).is_some_and(|n| n >= t))
    }
    pub fn include(&mut self, other: &Self) {
        for (writer, &t) in &other.seen {
            let value = self.seen.entry(writer.clone()).or_default();
            *value = (*value).max(t);
        }
    }
    pub fn newest(&self) -> u64 {
        self.seen.values().copied().max().unwrap_or_default()
    }
}

/// One independently editable item. A hidden imported cue and a removed
/// own cue carry the same absence, with the old location in `when.was`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Change {
    #[serde(flatten)]
    pub when: When,
    pub now: Option<State>,
}

fn append(state: &mut State, name: &str, note: &str) -> bool {
    let mut lines: BTreeSet<_> = state.note.lines().collect();
    lines.insert(&state.name);
    let mut extra = String::new();
    for line in name.lines().chain(note.lines()) {
        if line.is_empty() || !lines.insert(line) {
            continue;
        }
        let newline = !state.note.is_empty() || !extra.is_empty();
        if state.note.len() + extra.len() + usize::from(newline) + line.len() > 65536 {
            break;
        }
        if newline {
            extra.push('\n');
        }
        extra.push_str(line);
    }
    state.note.push_str(&extra);
    !extra.is_empty()
}

impl Change {
    fn merge_removal(&self, other: &Self) -> Self {
        let (a, b) = (&self.when, &other.when);
        let take = match (&self.now, &other.now) {
            (None, Some(_)) => !a.covers(b),
            (Some(_), None) => b.covers(a),
            _ => b.last > a.last,
        };
        let mut out = if take { other } else { self }.clone();
        out.when.include(if take { a } else { b });
        out
    }

    fn take_part(state: &mut State, right: &State, part: Part) {
        use Part::*;
        match part {
            Place => {
                state.at = right.at;
                state.end = right.end;
                state.pad = right.pad;
                state.memory = right.memory;
            }
            Name => state.name.clone_from(&right.name),
            Look => state.art = right.art,
            Note => {
                state.note.clone_from(&right.note);
                state.hover = right.hover;
            }
            _ => unreachable!(),
        }
    }

    /// The loser of a concurrent text edit stays in the note. Seeing the
    /// loser's edit before replacing it is an intentional overwrite.
    fn merge(&self, other: &Self) -> (Self, bool) {
        use Part::*;
        let (a, b) = (&self.when, &other.when);
        let (Some(left), Some(right)) = (&self.now, &other.now) else {
            return (self.merge_removal(other), false);
        };
        let mut out = self.clone();
        out.when.include(b);
        let state = out.now.as_mut().unwrap();
        let mut name = "";
        let mut note = "";
        for part in [Place, Name, Look, Note] {
            let (x, y) = (a.last.get(&part), b.last.get(&part));
            if y > x {
                out.when.last.insert(part, y.unwrap().clone());
                Self::take_part(state, right, part);
            }
            let (loser, dot, winner) = if x < y { (left, x, b) } else { (right, y, a) };
            if x != y && dot.is_some_and(|d| !winner.has_seen(d)) {
                match part {
                    Name => name = &loser.name,
                    Note => note = &loser.note,
                    _ => {}
                }
            }
        }
        let joined = append(state, name, note);
        (out, joined)
    }
}

/// Fresh at each start, also after a failed save or a restored list. Never
/// reuse the name of a computer as a writer after its history may have forked.
#[derive(Debug)]
pub struct Writer {
    start: String,
    latest: u64,
}

impl Writer {
    /// Stamp only a real arrival. In particular a copy of a change that
    /// went via a third desk must not move the local cursor again.
    pub fn receive(
        &mut self,
        source: &str,
        here: Option<&Change>,
        there: Change,
        eras: &mut Vec<Era>,
    ) -> Result<Option<Change>> {
        let (mut result, joined) = if let Some(old) = here {
            // A removal records which edits it saw but has no live values.
            // After a concurrent edit keeps the marker, a third computer
            // may still supply a newer value for one part.
            let (mut merged, joined) = old.merge(&there);
            merged.when.here = old.when.here;
            if &merged == old {
                return Ok(None);
            }
            (merged, joined)
        } else {
            (there, false)
        };
        if joined {
            self.change(&mut result.when, source, [Part::Note], 0, eras)?;
        } else {
            self.stamp(&mut result.when, 0, eras)?;
        }
        Ok(Some(result))
    }

    /// Resolve collisions after receiving the whole page. Only own markers
    /// take part. A timed note can share any location with a cue.
    pub fn tidy(
        &mut self,
        source: &str,
        own: &mut BTreeMap<String, Change>,
        eras: &mut Vec<Era>,
    ) -> Result<()> {
        use Part::*;
        let mut pads = BTreeMap::new();
        let mut lost = Vec::new();
        for (key, item) in own.iter() {
            let Some(pad) = item.now.as_ref().and_then(|s| s.pad) else {
                continue;
            };
            let place = (item.when.last.get(&Place), key);
            let winner = pads.entry(pad).or_insert(place);
            if *winner != place {
                let (keep, release) = ((*winner).max(place), (*winner).min(place));
                *winner = keep;
                lost.push(release.1.clone());
            }
        }
        for key in lost {
            let item = own.get_mut(&key).unwrap();
            let state = item.now.as_mut().unwrap();
            state.pad = None;
            state.memory = true;
            self.change(&mut item.when, source, [Place], 0, eras)?;
        }
        let mut places = BTreeMap::new();
        let mut twins = Vec::new();
        for (key, item) in own.iter() {
            if let Some(s) = item.now.as_ref().filter(|s| s.memory && s.pad.is_none()) {
                let first = places.entry((s.at, s.end)).or_insert(key);
                if *first != key {
                    twins.push(((*first).clone(), key.clone()));
                }
            }
        }
        for (first, duplicate) in twins {
            let item = own.get_mut(&duplicate).unwrap();
            let s = item.now.take().unwrap();
            item.when.was = s.at.map(|at| (at, s.end, s.pad));
            self.change(&mut item.when, source, [Place, Name, Look, Note], 0, eras)?;
            let keep = own.get_mut(&first).unwrap();
            if append(keep.now.as_mut().unwrap(), &s.name, &s.note) {
                self.change(&mut keep.when, source, [Note], 0, eras)?;
            }
        }
        Ok(())
    }
    pub fn new(latest: u64) -> Self {
        Self {
            start: format!("{:016x}", rand::random::<u64>()),
            latest,
        }
    }
    pub fn restart(&mut self) {
        *self = Self::new(self.latest);
    }
    pub fn position(&self) -> u64 {
        self.latest
    }
    /// A retagged copy on this same computer has its own edit history.
    pub fn name(&self, source: &str) -> String {
        let mut h = DefaultHasher::new();
        (&self.start, source).hash(&mut h);
        format!("{:08x}", h.finish() as u32)
    }
    /// Stamp a new arrival without claiming a local edit.
    pub fn stamp(&mut self, when: &mut When, now: u64, eras: &mut Vec<Era>) -> Result<()> {
        let next = self
            .latest
            .checked_add(1)
            .context("Library position overflow")?;
        if eras.last().is_none_or(|(start, _)| *start != self.start) {
            eras.push((self.start.clone(), self.latest));
            eras.drain(..eras.len().saturating_sub(20));
        }
        self.latest = next.max(now);
        when.here = self.latest;
        Ok(())
    }
    /// Use zero for an automatic repair. The result still follows every
    /// earlier change this item knows, even if the clock went backwards.
    pub fn change(
        &mut self,
        when: &mut When,
        source: &str,
        parts: impl IntoIterator<Item = Part>,
        now: u64,
        eras: &mut Vec<Era>,
    ) -> Result<Dot> {
        let time = when
            .newest()
            .checked_add(1)
            .context("Change time overflow")?
            .max(now);
        self.stamp(when, now, eras)?;
        let writer = self.name(source);
        when.seen.insert(writer.clone(), time);
        let dot = (time, writer);
        for part in parts {
            when.last.insert(part, dot.clone());
        }
        Ok(dot)
    }
    /// A page always names the last era that actually wrote to this library.
    pub fn mark(&self, eras: &[Era]) -> Mark {
        (
            self.latest,
            eras.last().map(|e| e.0.clone()).unwrap_or_default(),
        )
    }
    /// The other computer may remember pages saved after a restored backup.
    /// An unknown era or a position beyond its last write needs a full read.
    pub fn since(&self, (position, start): &Mark, eras: &[Era]) -> u64 {
        let Some(i) = eras.iter().position(|e| e.0 == *start) else {
            return 0;
        };
        let end = eras.get(i + 1).map_or(self.latest, |e| e.1);
        if *position > end || *position > self.latest {
            0
        } else {
            *position
        }
    }
}

#[cfg(test)]
mod rehearsal;
#[cfg(test)]
mod tests {
    use super::*;
    use Part::*;

    pub(super) fn marker() -> State {
        State {
            at: Some(4),
            end: None,
            memory: true,
            pad: None,
            name: String::new(),
            art: None,
            hidden: false,
            note: String::new(),
            hover: false,
        }
    }

    #[test]
    fn separate_edits_keep_both_parts_and_a_concurrent_edit_survives_removal() -> Result<()> {
        for x in [Some(Place), Some(Name), Some(Note), None] {
            for y in [Some(Place), Some(Name), Some(Note), None] {
                if x == y {
                    continue;
                }
                for skew in [5, 100, 10_000] {
                    let mut eras = Vec::new();
                    let mut w = Writer::new(0);
                    let mut base = Change {
                        now: Some(marker()),
                        ..Default::default()
                    };
                    w.change(
                        &mut base.when,
                        "base",
                        [Place, Name, Look, Note],
                        1,
                        &mut eras,
                    )?;
                    let mut edit = |part, clock, source| -> Result<Change> {
                        let mut item = base.clone();
                        let state = item.now.as_mut().unwrap();
                        match part {
                            Some(Place) => state.at = Some(9),
                            Some(Name) => state.name = "new".into(),
                            Some(Note) => state.note = "words".into(),
                            None => item.now = None,
                            _ => unreachable!(),
                        }
                        let parts = part.map_or_else(|| vec![Place, Name, Look, Note], |p| vec![p]);
                        w.change(&mut item.when, source, parts, clock, &mut eras)?;
                        Ok(item)
                    };
                    let (a, b) = (edit(x, 100, "a")?, edit(y, skew, "b")?);
                    for (left, right) in [(&a, &b), (&b, &a)] {
                        let changed = w
                            .receive("other", Some(left), right.clone(), &mut eras)?
                            .unwrap();
                        let state = changed.now.as_ref().unwrap();
                        assert_eq!(state.at == Some(9), [x, y].contains(&Some(Place)));
                        assert_eq!(state.name == "new", [x, y].contains(&Some(Name)));
                        assert_eq!(state.note == "words", [x, y].contains(&Some(Note)));
                        assert!(
                            w.receive("other", Some(&changed), right.clone(), &mut eras)?
                                .is_none()
                        );
                        let mut removed = changed.clone();
                        removed.now = None;
                        w.change(
                            &mut removed.when,
                            "a",
                            [Place, Name, Look, Note],
                            1,
                            &mut eras,
                        )?;
                        assert!(
                            w.receive("other", Some(&changed), removed, &mut eras)?
                                .unwrap()
                                .now
                                .is_none()
                        );
                    }
                }
            }
        }
        Ok(())
    }

    #[test]
    fn a_move_seen_through_a_removal_can_still_arrive_with_a_live_marker() -> Result<()> {
        let (mut w, mut eras) = (Writer::new(0), vec![]);
        let mut left = Change {
            now: Some(marker()),
            ..Default::default()
        };
        w.change(&mut left.when, "a", [Place], 1, &mut eras)?;
        let mut moved = left.clone();
        moved.now.as_mut().unwrap().at = Some(20);
        w.change(&mut moved.when, "b", [Place], 2, &mut eras)?;
        let mut removed = moved.clone();
        removed.now = None;
        w.change(
            &mut removed.when,
            "b",
            [Place, Name, Look, Note],
            3,
            &mut eras,
        )?;
        left.now.as_mut().unwrap().name = "Start".into();
        w.change(&mut left.when, "a", [Name], 4, &mut eras)?;
        let live = w.receive("c", Some(&left), removed, &mut eras)?.unwrap();
        assert!(live.when.covers(&moved.when));
        let result = w
            .receive("c", Some(&live), moved.clone(), &mut eras)?
            .unwrap();
        let s = result.now.as_ref().unwrap();
        assert_eq!((s.at, s.name.as_str()), (Some(20), "Start"));
        assert!(w.receive("c", Some(&result), moved, &mut eras)?.is_none());
        Ok(())
    }

    #[test]
    fn names_and_notes_join_only_missing_lines_and_repairs_follow_the_last_time() -> Result<()> {
        let (mut w, mut eras) = (Writer::new(0), vec![]);
        let mut make = |name: &str, text: &str, time| -> Result<Change> {
            let mut item = Change {
                now: Some(State {
                    name: name.into(),
                    note: text.into(),
                    ..marker()
                }),
                ..Default::default()
            };
            w.change(&mut item.when, name, [Name, Note], time, &mut eras)?;
            Ok(item)
        };
        let (left, right) = (
            make("A", "first\nshared", 6)?,
            make("B", "second\nshared", 7)?,
        );
        let merged = w.receive("C", Some(&left), right, &mut eras)?.unwrap();
        let now = merged.now.as_ref().unwrap();
        assert_eq!(
            (&now.name, now.note.as_str()),
            (&"B".to_string(), "second\nshared\nA\nfirst")
        );
        assert_eq!(merged.when.last[&Note].0, 8);
        let mut own = BTreeMap::from([("a".to_string(), left), ("b".into(), merged)]);
        for (i, item) in own.values_mut().enumerate() {
            item.now.as_mut().unwrap().pad = Some(1);
            w.change(&mut item.when, "C", [Place], 20 + i as u64, &mut eras)?;
        }
        w.tidy("C", &mut own, &mut eras)?;
        assert_eq!(own["a"].now.as_ref().unwrap().pad, None);
        assert_eq!(own["b"].now.as_ref().unwrap().pad, Some(1));
        own.get_mut("b").unwrap().now.as_mut().unwrap().pad = None;
        w.tidy("C", &mut own, &mut eras)?;
        assert_eq!(
            own["a"].now.as_ref().unwrap().note,
            "first\nshared\nB\nsecond"
        );
        assert_eq!(own["b"].when.was, Some((4, None, None)));
        assert!(own["b"].now.is_none());
        Ok(())
    }

    #[test]
    fn clocks_can_go_back_and_an_arrival_is_not_an_edit() -> Result<()> {
        let (mut writer, mut eras) = (Writer::new(0), vec![]);
        let mut item = When::default();
        let first = writer.change(&mut item, "a", [Name, Place], 123, &mut eras)?;
        let later = writer.change(&mut item, "a", [Name], 10, &mut eras)?;
        assert_eq!(later.0, 124);
        assert_eq!(item.here, 124);
        assert!(item.has_seen(&first));
        assert_eq!(item.last[&Place], first);
        assert_eq!(item.last[&Name], later);
        assert_eq!(eras.len(), 1);
        let mut other = When::default();
        other.seen.insert("peer".into(), 500);
        assert!(!item.covers(&other));
        item.include(&other);
        writer.stamp(&mut item, 20, &mut eras)?;
        assert!(item.covers(&other));
        assert_eq!(item.here, 125);
        assert_eq!(item.last[&Name], later);
        assert_eq!(writer.change(&mut item, "a", [Note], 0, &mut eras)?.0, 501);
        assert_ne!(writer.name("a"), writer.name("b"));
        Ok(())
    }

    #[test]
    fn restoring_an_older_library_does_not_skip_new_changes() -> Result<()> {
        let (mut writer, mut eras, mut item) = (Writer::new(0), vec![], When::default());
        writer.stamp(&mut item, 90, &mut eras)?;
        let good = writer.mark(&eras);
        let after = (91, good.1.clone());
        assert_eq!(writer.since(&after, &eras), 0);
        writer.restart();
        writer.stamp(&mut item, 200, &mut eras)?;
        assert_eq!(writer.since(&good, &eras), 90);
        assert_eq!(writer.since(&after, &eras), 0);
        for _ in 0..20 {
            writer.restart();
            writer.stamp(&mut item, 0, &mut eras)?;
        }
        assert_eq!(eras.len(), 20);
        assert_eq!(writer.since(&good, &eras), 0);
        assert_eq!(writer.since(&writer.mark(&eras), &eras), 220);
        Ok(())
    }
}
