//! Expected changes and checks for three independently edited copies.
use super::*;
use selecta_desk::written::{Dot, When};

struct Change {
    list: String,
    row: String,
    dot: Dot,
    added: Option<When>,
}

#[derive(Default)]
pub(super) struct History {
    pub(super) typed: HashSet<String>,
    rows: Vec<Change>,
    removed: Vec<(String, String, When, Dot)>,
    deleted: HashMap<String, When>,
    edits: Vec<(String, When)>,
    order: HashMap<(String, Dot), Vec<String>>,
    pub(super) twins: HashMap<String, String>,
}

fn words(c: &Catalog) -> HashSet<&str> {
    c.shelf
        .values()
        .flat_map(|s| &s.rows)
        .flat_map(|r| r.note.lines())
        .collect()
}

impl History {
    // Only an explicit replacement, deletion, or losing every remaining
    // copy in a simulated crash or restore can excuse a missing line.
    pub(super) fn lost_copy(&mut self, pcs: &[Computer]) {
        let left: HashSet<_> = pcs.iter().flat_map(|p| words(&p.db)).collect();
        self.typed.retain(|word| left.contains(word.as_str()));
    }

    pub(super) fn edited(&mut self, before: &Image, c: &Catalog) {
        for (k, item) in &c.shelf {
            if k == TREE {
                continue;
            }
            let empty = Shelf::default();
            let old = before.shelf.get(k).unwrap_or(&empty);
            if item.when.seen == old.when.seen {
                continue;
            }
            if item.gone {
                self.deleted
                    .entry(k.clone())
                    .or_default()
                    .include(&old.when);
            } else {
                self.edits.push((k.clone(), item.when.clone()));
            }
            if let Some(at) = item.when.last.get(&Part::Order)
                && Some(at) != old.when.last.get(&Part::Order)
            {
                self.order.insert(
                    (k.clone(), at.clone()),
                    item.keys().map(str::to_owned).collect(),
                );
            }

            self.edited_rows(k, old, item, c);
        }
    }

    fn edited_rows(&mut self, k: &str, old: &Shelf, item: &Shelf, c: &Catalog) {
        for row in &old.rows {
            let next = item.rows.iter().find(|r| r.key == row.key);
            if !item.gone && next.is_none() {
                let dot = (item.when.newest(), c.writer.name(k));
                self.removed
                    .push((k.to_owned(), row.key.clone(), old.when.clone(), dot));
            }
            for line in row.note.lines() {
                if !next.is_some_and(|r| r.note.lines().any(|s| s == line)) {
                    self.typed.remove(line);
                }
            }
        }
        for row in &item.rows {
            let prior = old.rows.iter().find(|r| r.key == row.key);
            if prior.is_none_or(|r| r.dot != row.dot) {
                self.rows.push(Change {
                    list: k.to_owned(),
                    row: row.key.clone(),
                    dot: row.dot.clone(),
                    added: prior.is_none().then(|| old.when.clone()),
                });
            }
        }
    }

    pub(super) fn check(&self, pcs: &[Computer], copied: bool, seed: u64) {
        let end = &pcs[0].db.shelf;
        for pc in pcs {
            self.check_replica(&pc.db, end, seed);
        }
        self.check_deleted(end, seed);
        self.check_rows(end, copied, seed);
        for (key, s) in end.iter().filter(|(_, s)| !s.gone) {
            self.check_order(key, s, seed);
            if !self.deleted.contains_key(key) && !self.twins.contains_key(key) {
                self.check_removals(key, s, seed);
            }
        }
    }

    fn check_replica(&self, c: &Catalog, end: &BTreeMap<String, Shelf>, seed: u64) {
        assert_eq!(c.shelf.len(), end.len(), "seed {seed}");
        for (k, s) in end {
            assert!(c.shelf[k].same_content(s), "seed {seed} {k}");
            if s.folder {
                assert!(s.group.is_empty());
            }
        }
        let seen = words(c);
        assert!(
            self.typed.iter().all(|s| seen.contains(s.as_str())),
            "lost text, seed {seed}"
        );
        let tree: Vec<_> = c.shelf[TREE].keys().collect();
        assert!(
            tree.iter()
                .copied()
                .eq(c.playlists.iter().map(|l| l.key.as_str())),
            "tree, seed {seed}"
        );
        assert_eq!(tree.len(), tree.iter().collect::<HashSet<_>>().len());
        assert_eq!(
            tree.len(),
            c.shelf
                .iter()
                .filter(|(k, s)| *k != TREE && !s.folder && !s.gone)
                .count()
        );
        for l in &c.playlists {
            let s = &c.shelf[&l.key];
            assert!(!s.gone && !s.folder && s.keys().eq(l.rows.iter()));
            assert_eq!(l.rows.len(), l.ids.len());
            assert_eq!(l.rows.len(), l.rows.iter().collect::<HashSet<_>>().len());
            assert_eq!(s.private, c.private_lists.contains(&l.key));
        }
    }

    fn check_deleted(&self, end: &BTreeMap<String, Shelf>, seed: u64) {
        for (k, edited) in &self.edits {
            if let Some(s) = end.get(k)
                && s.gone
                && !self.twins.contains_key(k)
                && s.when.covers(edited)
            {
                assert!(
                    self.deleted.get(k).is_some_and(|d| d.covers(edited)),
                    "lost list, seed {seed}"
                );
            }
        }
    }

    fn check_rows(&self, end: &BTreeMap<String, Shelf>, copied: bool, seed: u64) {
        for a in &self.rows {
            let Some(s) = end.get(&a.list) else { continue };
            if s.gone
                || (copied && a.dot.0 == 1)
                || !s.when.has_seen(&a.dot)
                || s.keys().any(|k| k == a.row)
                || self
                    .deleted
                    .get(&a.list)
                    .is_some_and(|g| g.has_seen(&a.dot))
                || self
                    .twins
                    .get(&a.list)
                    .and_then(|k| end.get(k))
                    .is_some_and(|s| s.keys().any(|r| r == a.row))
            {
                continue;
            }
            let removed = self.removed.iter().any(|(k, r, before, _)| {
                if *k != a.list || *r != a.row {
                    return false;
                }
                // Adding the same recording independently creates one row.
                before.has_seen(&a.dot)
                    || a.added.as_ref().is_some_and(|mine| {
                        self.rows.iter().any(|b| {
                            b.list == a.list
                                && b.row == a.row
                                && before.has_seen(&b.dot)
                                && !mine.has_seen(&b.dot)
                                && b.added
                                    .as_ref()
                                    .is_some_and(|theirs| !theirs.has_seen(&a.dot))
                        })
                    })
            });
            assert!(
                removed,
                "lost row, seed {seed} {} {} {:?} at {:?}, known removals {:?}, merged {:?}",
                a.list,
                a.row,
                a.dot,
                s.when.seen,
                self.removed
                    .iter()
                    .filter(|(k, r, _, _)| *k == a.list && *r == a.row)
                    .collect::<Vec<_>>(),
                self.twins
            );
        }
    }

    fn check_order(&self, key: &str, s: &Shelf, seed: u64) {
        if let Some(dot) = s.when.last.get(&Part::Order)
            && let Some(order) = self.order.get(&(key.to_owned(), dot.clone()))
        {
            let left: Vec<_> = s
                .keys()
                .filter(|k| {
                    order.iter().any(|r| r == k)
                        && !self.removed.iter().any(|(l, r, _, _)| l == key && r == k)
                })
                .collect();
            assert!(
                order
                    .iter()
                    .filter(|k| left.contains(&k.as_str()))
                    .eq(left.iter()),
                "order, seed {seed}"
            );
        }
    }

    fn check_removals(&self, key: &str, s: &Shelf, seed: u64) {
        for (k, r, old, at) in &self.removed {
            if k == key
                && s.when.has_seen(at)
                && let Some(row) = s.rows.iter().find(|x| x.key == *r)
            {
                assert!(
                    !old.has_seen(&row.dot)
                        || self.rows.iter().any(|x| x.list == key
                            && x.row == *r
                            && !old.has_seen(&x.dot)
                            && s.when.has_seen(&x.dot)),
                    "removed row returned, seed {seed}"
                );
            }
        }
    }
}
