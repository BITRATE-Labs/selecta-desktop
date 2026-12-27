//! A snapshot beside each playlist. Row keys outlive changes to a file's
//! identity and distinguish two occurrences of the same track.
use crate::written::{Dot, Era, Part, When, Writer};
use anyhow::{Context, Result};
use selecta_room::playlists::{List, row_key};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};

pub const TREE: &str = "tree";

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Shelf {
    pub when: When,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub group: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub private: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub gone: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub folder: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rows: Vec<Row>,
    /// Local label for a playlist from another computer.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub from: String,
    /// Local only. Copies and rows received after a retag have different
    /// keys from the first occurrence of the current file here.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub local_ids: BTreeMap<String, String>,
    /// Only the tracks added to linked playlists. A matching source may
    /// appear here after a list has arrived from another computer.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub added: BTreeMap<String, String>,
    /// Only a cache. Avoid hashing every track again on an unrelated save.
    #[serde(skip)]
    pub bound: Option<u64>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub struct Row {
    pub key: String,
    pub dot: Dot,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub near: Option<Neighbor>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct Neighbor {
    pub row: String,
    pub nth: usize,
    pub after: bool,
}

impl Shelf {
    pub fn keys(&self) -> impl Iterator<Item = &str> {
        self.rows.iter().map(|row| row.key.as_str())
    }

    fn files(list: &List) -> u64 {
        let mut hash = DefaultHasher::new();
        list.ids.hash(&mut hash);
        hash.finish()
    }

    /// Call after choosing this computer's file for each incoming row.
    pub fn bind(&mut self, list: &List) {
        self.bound = Some(Self::files(list));
        self.local_ids.clear();
        for (key, id) in list.rows.iter().zip(&list.ids) {
            let first = row_key(id, 0);
            if *key != first {
                self.local_ids.insert(key.clone(), first);
            }
        }
    }

    pub fn same_content(&self, other: &Self) -> bool {
        self.when.seen == other.when.seen
            && self.when.last == other.when.last
            && self.name == other.name
            && self.group == other.group
            && self.private == other.private
            && self.gone == other.gone
            && self.folder == other.folder
            && self.rows == other.rows
    }

    fn deleted(&self) -> Self {
        Self {
            gone: true,
            folder: self.folder,
            when: When {
                seen: self.when.seen.clone(),
                ..Default::default()
            },
            ..Default::default()
        }
    }
}

/// Keep each run together, after its left neighbour. A leading run has
/// only a right neighbour, or goes last when the two lists are disjoint.
pub fn arrange<'a>(base: &[&'a str], other: &[&'a str]) -> Vec<&'a str> {
    let here: HashSet<_> = base.iter().copied().collect();
    let mut after = HashMap::<_, Vec<_>>::new();
    let (mut first, mut last) = (None, None);
    for &key in other {
        if here.contains(key) {
            first.get_or_insert(key);
            last = Some(key);
        } else {
            after.entry(last).or_default().push(key);
        }
    }
    let mut order = Vec::with_capacity(base.len() + other.len());
    for &key in base {
        if Some(key) == first {
            order.extend(after.remove(&None).unwrap_or_default());
        }
        order.push(key);
        order.extend(after.remove(&Some(key)).unwrap_or_default());
    }
    order.extend(after.remove(&None).unwrap_or_default());
    order
}

/// Preserve the newer text verbatim, then add only missing lines.
pub fn join_lines(newer: &str, other: &str) -> String {
    let mut lines: HashSet<_> = newer.lines().collect();
    let mut note = newer.to_owned();
    for line in other.lines().filter(|s| !s.is_empty() && lines.insert(*s)) {
        let separate = !note.is_empty() && !note.ends_with('\n');
        if note.len() + usize::from(separate) + line.len() > 64 * 1024 {
            break;
        }
        if separate {
            note.push('\n');
        }
        note.push_str(line);
    }
    note
}

pub struct Changes<'a> {
    pub writer: &'a mut Writer,
    pub eras: &'a mut Vec<Era>,
}

impl Changes<'_> {
    pub fn remove(&mut self, key: &str, old: &Shelf, now: u64) -> Result<Shelf> {
        let mut gone = old.deleted();
        self.writer
            .change(&mut gone.when, key, [], now, self.eras)?;
        Ok(gone)
    }

    /// The host has checked for identical tracks in the same order. Keep
    /// the smaller playlist key, combining notes by position even if the
    /// two playlists originally used different files for those tracks.
    pub fn combine(&mut self, key: &str, kept: &mut Shelf, other: &Shelf) -> Result<()> {
        anyhow::ensure!(kept.rows.len() == other.rows.len(), "Playlist changed");
        let lock = other.private && !kept.private;
        // Stamp even a copy with no notes. Deleting the original elsewhere
        // before learning about this copy must not delete both.
        let at = self.writer.change(
            &mut kept.when,
            key,
            lock.then_some(Part::Private),
            0,
            self.eras,
        )?;
        kept.private |= lock;
        for (row, extra) in kept.rows.iter_mut().zip(&other.rows) {
            let text = join_lines(&row.note, &extra.note);
            if text != row.note {
                row.note = text;
                row.dot.clone_from(&at);
            }
        }
        Ok(())
    }

    /// Compare only surviving occurrences to detect a reorder. Additions
    /// and removals do not override an explicit sort on another computer.
    pub fn local(
        &mut self,
        list: &List,
        old: Option<&Shelf>,
        private: bool,
        now: u64,
    ) -> Result<Option<Shelf>> {
        let fresh = old.is_none_or(|s| s.gone);
        let empty = Shelf::default();
        let old = old.unwrap_or(&empty);
        let tree = list.key == TREE;
        let parts = [
            (fresh || list.name != old.name).then_some(Part::Name),
            (fresh || list.group != old.group).then_some(Part::Folder),
            (fresh || private != old.private).then_some(Part::Private),
        ];
        if !fresh && parts.iter().all(Option::is_none) && old.keys().eq(list.rows.iter()) {
            if tree || old.bound == Some(Shelf::files(list)) {
                return Ok(None);
            }
            // A local copy replaced a reference in place. Keep its note
            // addressable by a legacy edit without stamping a new change.
            let mut next = old.clone();
            next.bind(list);
            return Ok(Some(next));
        }
        let known: HashMap<_, _> = old
            .rows
            .iter()
            .enumerate()
            .map(|(i, r)| (&r.key, (i, r)))
            .collect();
        let positions = list
            .rows
            .iter()
            .filter_map(|key| known.get(key).map(|(i, _)| *i));
        let moved = !positions.is_sorted();
        let mut next = Shelf {
            when: old.when.clone(),
            name: list.name.clone(),
            group: list.group.clone(),
            private,
            from: old.from.clone(),
            ..Default::default()
        };
        let dot = if tree && !moved {
            self.writer.stamp(&mut next.when, now, self.eras)?;
            Dot::default()
        } else {
            let parts = parts
                .into_iter()
                .flatten()
                .filter(|_| !tree)
                .chain(moved.then_some(Part::Order));
            self.writer
                .change(&mut next.when, &list.key, parts, now, self.eras)?
        };
        next.rows = list
            .rows
            .iter()
            .map(|key| {
                if tree {
                    Row {
                        key: key.clone(),
                        ..Default::default()
                    }
                } else if let Some((_, row)) = known.get(key) {
                    (*row).clone()
                } else {
                    Row {
                        key: key.clone(),
                        dot: dot.clone(),
                        ..Default::default()
                    }
                }
            })
            .collect();
        if !tree {
            next.bind(list);
        }
        Ok(Some(next))
    }

    /// Merge a complete incoming snapshot. Its local position and origin
    /// label have no meaning on this computer.
    pub fn join(&mut self, key: &str, local: &Shelf, remote: &Shelf) -> Result<Shelf> {
        if local.same_content(remote) {
            return Ok(local.clone());
        }
        if local.gone || remote.gone {
            return self.join_deletion(local, remote);
        }
        let mut result = Self::join_fields(local, remote);
        let mut rows = Self::unseen_rows(key, local, remote);
        let changed = Self::join_notes(local, remote, &mut rows);
        let mut x: Vec<_> = local.keys().filter(|k| rows.contains_key(k)).collect();
        let mut y: Vec<_> = remote.keys().filter(|k| rows.contains_key(k)).collect();
        if (local.when.last.get(&Part::Order), &x) < (remote.when.last.get(&Part::Order), &y) {
            std::mem::swap(&mut x, &mut y);
        }
        result.rows = arrange(&x, &y)
            .into_iter()
            .map(|k| rows.remove(k).context("Duplicate playlist row"))
            .collect::<Result<_>>()?;
        if changed.is_empty() {
            self.writer.stamp(&mut result.when, 0, self.eras)?;
        } else {
            let at = self
                .writer
                .change(&mut result.when, key, [], 0, self.eras)?;
            for row in &mut result.rows {
                if changed.contains(&row.key) {
                    row.dot.clone_from(&at);
                }
            }
        }
        Ok(result)
    }

    fn join_deletion(&mut self, local: &Shelf, remote: &Shelf) -> Result<Shelf> {
        let (gone, live) = if local.gone {
            (local, remote)
        } else {
            (remote, local)
        };
        let mut result = if live.gone || gone.when.covers(&live.when) {
            let mut deleted = gone.deleted();
            deleted.when.include(&live.when);
            deleted
        } else {
            // Keep exactly the surviving history. Including the deletion
            // would remove rows only a third computer still knows about.
            if local.gone {
                self.writer.restart();
            }
            live.clone()
        };
        if local.gone {
            result.from.clear();
            result.local_ids.clear();
            result.added.clear();
            result.bound = None;
        }
        self.writer.stamp(&mut result.when, 0, self.eras)?;
        Ok(result)
    }

    fn join_fields(local: &Shelf, remote: &Shelf) -> Shelf {
        let mut result = local.clone();
        result.folder = local.folder || remote.folder;
        result.when.include(&remote.when);
        for (&part, dot) in &remote.when.last {
            if local.when.last.get(&part) >= Some(dot) {
                continue;
            }
            result.when.last.insert(part, dot.clone());
            match part {
                Part::Name => result.name.clone_from(&remote.name),
                Part::Folder => result.group.clone_from(&remote.group),
                Part::Private => result.private = remote.private,
                _ => {}
            }
        }
        result
    }

    /// Keep an occurrence absent from one computer only if it has not
    /// seen that occurrence. The tree always includes both sets of keys.
    fn unseen_rows<'a>(key: &str, local: &'a Shelf, remote: &'a Shelf) -> HashMap<&'a str, Row> {
        let mut rows = HashMap::new();
        for (a, b) in [(local, remote), (remote, local)] {
            for row in &a.rows {
                if key == TREE || !b.when.has_seen(&row.dot) {
                    rows.insert(row.key.as_str(), row.clone());
                }
            }
        }
        rows
    }

    /// Rows present on both sides survive. Return only the notes that
    /// need a new time because they combined independent edits.
    fn join_notes<'a>(
        local: &'a Shelf,
        remote: &Shelf,
        rows: &mut HashMap<&'a str, Row>,
    ) -> HashSet<String> {
        let mut changed = HashSet::new();
        let theirs: HashMap<_, _> = remote.rows.iter().map(|r| (&r.key, r)).collect();
        for left in &local.rows {
            let Some(&right) = theirs.get(&left.key) else {
                continue;
            };
            let (new, old, side) = if left.dot >= right.dot {
                (left, right, local)
            } else {
                (right, left, remote)
            };
            let mut row = new.clone();
            if new.dot != old.dot && !side.when.has_seen(&old.dot) {
                row.note = join_lines(&new.note, &old.note);
                if row.note != new.note {
                    changed.insert(row.key.clone());
                }
            }
            rows.insert(left.key.as_str(), row);
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn independent_changes_keep_notes_copies_and_locks() -> Result<()> {
        let mut eras = vec![];
        let mut writer = Writer::new(0);
        let mut changes = Changes {
            writer: &mut writer,
            eras: &mut eras,
        };
        let original = example("pqr", 1, "start");
        let mut a = original.clone();
        a.rows.remove(0);
        let mut b = original.clone();
        b.rows.remove(2);
        let both = changes.join("list", &a, &b)?;
        assert_eq!(both.keys().collect::<String>(), "q");

        let mut a = original.clone();
        let mut b = original.clone();
        a.rows[1].note = "One\nCommon".into();
        b.rows[1].note = "Two\nCommon".into();
        a.rows[1].dot =
            changes
                .writer
                .change(&mut a.when, "list", [Part::Private], 20, changes.eras)?;
        a.private = true;
        changes.writer.restart();
        b.rows[1].dot =
            changes
                .writer
                .change(&mut b.when, "list", [Part::Folder], 19, changes.eras)?;
        b.group = "folder".into();
        let merged = changes.join("list", &a, &b)?;
        assert!(merged.private);
        assert_eq!(merged.group, "folder");
        assert_eq!(merged.rows[1].note, "One\nCommon\nTwo");
        assert_eq!(merged.rows[1].dot.0, 21);
        assert_eq!(changes.join("list", &merged, &merged)?, merged);
        a.rows.remove(1);
        assert_eq!(changes.join("list", &a, &b)?.rows[1].note, "Two\nCommon");
        let mut after = merged.clone();
        after.rows[1].note = "Only".into();
        after.rows[1].dot = changes
            .writer
            .change(&mut after.when, "list", [], 1, changes.eras)?;
        assert_eq!(changes.join("list", &merged, &after)?.rows[1].note, "Only");
        let mut copy = original;
        copy.rows[1].note = "Three".into();
        changes.combine("copy", &mut copy, &merged)?;
        assert!(copy.private);
        assert_eq!(copy.rows[1].note, "Three\nOne\nCommon\nTwo");
        Ok(())
    }

    fn example(keys: &str, stamp: u64, writer: &str) -> Shelf {
        let dot = (stamp, writer.to_owned());
        let mut item = Shelf {
            name: "Mix".into(),
            ..Default::default()
        };
        item.when.seen.insert(writer.to_owned(), stamp);
        item.when.last.insert(Part::Order, dot.clone());
        item.rows = keys
            .chars()
            .map(|k| Row {
                key: k.to_string(),
                dot: dot.clone(),
                ..Default::default()
            })
            .collect();
        item
    }
    #[test]
    fn later_order_keeps_every_unseen_run_beside_its_neighbour() -> anyhow::Result<()> {
        let mut writer = Writer::new(0);
        let mut eras = vec![];
        for (a, b, wanted) in [
            ("pqr123", "pqr789", "pqr789123"),
            ("rqp", "p7qr", "rqp7"),
            ("qp", "xpyq", "qxpy"),
            ("pq", "xqpy", "pyxq"),
            ("abc", "xyz", "abcxyz"),
        ] {
            let x = example(a, 8, "A");
            let y = example(b, 3, "B");
            for (local, other) in [(&x, &y), (&y, &x)] {
                let list = Changes {
                    writer: &mut writer,
                    eras: &mut eras,
                }
                .join("list", local, other)?;
                assert_eq!(list.keys().collect::<String>(), wanted);
            }
        }
        Ok(())
    }
    #[test]
    fn a_returning_list_does_not_claim_the_deleted_sides_unseen_history() -> anyhow::Result<()> {
        let mut writer = Writer::new(0);
        let mut eras = vec![];
        let previous = writer.name("list");
        let mut gone = Shelf {
            gone: true,
            ..Default::default()
        };
        gone.when.seen.insert(previous.clone(), 9);
        let mut alive = example("pq", 4, "B");
        alive.when.seen.insert(previous.clone(), 2);
        let mut changes = Changes {
            writer: &mut writer,
            eras: &mut eras,
        };
        let back = changes.join("list", &gone, &alive)?;
        assert_ne!(changes.writer.name("list"), previous);
        assert_eq!(back.when.seen, alive.when.seen);
        assert_eq!(back.rows, alive.rows);
        let older = example("pqx", 8, &previous);
        let joined = changes.join("list", &back, &older)?;
        assert_eq!(joined.keys().collect::<String>(), "pqx");
        gone.when.include(&joined.when);
        let removed = changes.join("list", &joined, &gone)?;
        assert!(removed.gone && removed.rows.is_empty() && removed.name.is_empty());
        Ok(())
    }
}
