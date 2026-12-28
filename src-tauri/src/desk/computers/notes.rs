//! Notes and marker changes share a page position with lists.
use super::*;
use selecta_desk::{
    catalog::{Cue, Notes, State, Symbol, store_marker},
    written::{Change, Dot, Mark, Part, When},
};
use std::collections::BTreeMap;
mod items;
mod links;
mod pages;
mod pieces;
pub(super) use pieces::{Exchange, cursor};
#[cfg(test)]
mod large_tests;
#[cfg(test)]
mod tests;
use items::Track;
pub(super) use links::Links;
pub(super) type Waiting = (usize, usize, Vec<String>);

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Page {
    heard: Mark,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    full: Option<Mark>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    piece: Option<pieces::Piece>,
    upto: Mark,
    tracks: Vec<Item>,
    lists: Vec<lists::SentList>,
}

#[derive(Serialize, Deserialize)]
struct Item {
    track: String,
    sound: String,
    rows: Vec<String>,
    items: BTreeMap<String, Change>,
}

pub(super) fn valid_key(s: &str) -> bool {
    !s.is_empty() && s.chars().take(201).count() <= 200 && !s.chars().any(char::is_control)
}

pub(super) fn valid_text(s: &str) -> bool {
    s.len() <= 65536 && !s.chars().any(|c| c.is_control() && c != '\n')
}

fn valid_time(t: u64) -> bool {
    (1..i64::MAX as u64).contains(&t)
}

pub(super) fn valid_dot((time, writer): &Dot) -> bool {
    valid_time(*time) && valid_key(writer)
}

pub(super) fn valid_when(when: &When) -> bool {
    !when.seen.is_empty()
        && when
            .seen
            .iter()
            .all(|(writer, &time)| valid_key(writer) && valid_time(time))
        && when
            .last
            .values()
            .all(|dot| valid_dot(dot) && when.has_seen(dot))
        && when
            .was
            .is_none_or(|(at, end, pad)| valid_place(at, end, pad))
}

fn valid_place(at: u64, end: Option<u64>, pad: Option<usize>) -> bool {
    at < i64::MAX as u64
        && end.is_none_or(|e| e > at && e < i64::MAX as u64)
        && pad.is_none_or(|i| i < 16)
}

/// A retagged copy wins over a stale row, even if the old entry is readable.
pub(super) fn local(desk: &Desk, data: &Data, track: &str, sound: &str) -> Option<Id> {
    if let Some(id) = whole(track) {
        let here = catalog::sounds::current(data.catalog.replaced(), id);
        if desk.lib.entries.read().contains_key(&here) {
            return Some(here);
        }
    }
    desk.sound_file(&data.catalog, sound)
}

pub(super) fn newest(catalog: &Catalog) -> u64 {
    catalog
        .notes
        .values()
        .flat_map(|n| n.when.values())
        .map(|when| when.here)
        .max()
        .unwrap_or_default()
}

impl Catalog {
    /// Reuse the same per-part comparison for two local copies. The writer
    /// names include the file ID, so both independently written texts survive.
    pub(in crate::desk) fn merge_notes(&mut self, from: Id, to: Id) -> Result<bool> {
        let old = from.to_string();
        if !self.notes.contains_key(&old) {
            return Ok(false);
        }
        let before = Track::read(self, &old);
        let changes = before
            .notes
            .when
            .keys()
            .filter_map(|key| Some((key.clone(), before.change(key)?)))
            .collect();
        let mut here = Track::read(self, &to.to_string());
        if !here.take(self, changes)? {
            return Ok(false);
        }
        here.commit(self);
        Ok(true)
    }
}

impl Desk {
    fn note_matches(&self, c: &Catalog, found: &mut Vec<(String, String)>) -> Vec<(Id, String)> {
        let mut moves = vec![];
        for (key, notes) in &c.notes {
            let Some(id) = whole(key) else { continue };
            if c.replaced().contains_key(&id) {
                continue;
            }
            if self.lib.entries.read().contains_key(&id) {
                if notes.sound.is_empty()
                    && let Some(sound) = self.sound(id)
                {
                    found.push((key.clone(), sound));
                }
            } else if !notes.sound.is_empty() {
                moves.push((id, notes.sound.clone()));
            }
        }
        moves
    }
    /// Called with files and data held, after the entries lock is released.
    pub(in crate::desk) fn follow_notes(&self, data: &mut Data) -> Result<bool> {
        let c = &mut data.catalog;
        let mut found = vec![];
        let moves = self.note_matches(c, &mut found);
        let mut changed = false;
        for (key, sound) in found {
            let notes = c.notes.get_mut(&key).unwrap();
            notes.sound = sound;
            for when in notes.when.values_mut() {
                c.writer.stamp(when, 0, &mut c.eras)?;
            }
            changed = true;
        }
        for (id, sound) in moves {
            if let Some(here) = self.sound_file(c, &sound) {
                c.merge_notes(id, here)?;
                c.notes.remove(&id.to_string());
                c.local.remove(&id);
                if let Some(notes) = c.notes.get_mut(&here.to_string()) {
                    notes.sound = sound;
                }
                changed = true;
            }
        }
        changed |= lists::follow(self, data)?;
        if changed {
            self.follow_samples(data);
        }
        Ok(changed)
    }

    pub(in crate::desk::computers) fn waiting_notes(&self) -> Waiting {
        let generation = self.generation.load(Ordering::Relaxed);
        if let Some((known, waiting)) = &*self.computers.waiting.lock()
            && *known == generation
        {
            return waiting.clone();
        }
        let data = self.data.lock();
        let (rows, long) = lists::counts(self, &data);
        let entries = self.lib.entries.read();
        let tracks = data
            .catalog
            .notes
            .iter()
            .filter(|(key, n)| {
                !n.when.is_empty()
                    && whole(key).is_some_and(|id| {
                        !entries.contains_key(&id) && !data.catalog.replaced().contains_key(&id)
                    })
            })
            .count();
        let waiting = (tracks, rows, long);
        *self.computers.waiting.lock() = Some((generation, waiting.clone()));
        waiting
    }
}
