//! Native playlists shared by desktop gestures and the local library tool.
use crate::Library;
use anyhow::{Context, Result, bail, ensure};
use selecta_engine::Id;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs::{self, File, OpenOptions, TryLockError},
    io::Write,
    path::Path,
};

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct List {
    pub key: String,
    pub name: String,
    pub folder: Vec<String>,
    pub ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rows: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub group: String,
}

/// Playlist references can travel as labels, never as files or playback URLs.
pub fn provider_reference(key: &str) -> bool {
    let Some((provider, id)) = key.strip_prefix("ref:").and_then(|s| s.split_once(':')) else {
        return false;
    };
    let limit = match provider {
        "beatport" => 10,
        "soundcloud" | "tidal" => 19,
        "spotify" => return id.len() == 22 && id.bytes().all(|c| c.is_ascii_alphanumeric()),
        _ => return false,
    };
    !id.is_empty()
        && id.len() <= limit
        && !id.starts_with('0')
        && id.bytes().all(|c| c.is_ascii_digit())
}

/// The same recording added on two computers gets the same first key.
/// A second copy takes the first free occurrence, even after a reorder.
pub fn row_key(track: &str, occurrence: u64) -> String {
    let digest = Sha256::new()
        .chain_update(track)
        .chain_update(occurrence.to_be_bytes())
        .finalize();
    hex::encode(&digest[..8])
}

impl List {
    /// Keep established keys, including those of files that have changed.
    pub fn number_rows(&mut self) {
        self.rows.resize(self.ids.len(), String::new());
        let mut used = HashSet::with_capacity(self.rows.len());
        for key in &mut self.rows {
            if !key.is_empty() && !used.insert(key.clone()) {
                key.clear();
            }
        }
        let mut next = HashMap::new();
        for (id, key) in self.ids.iter().zip(&mut self.rows) {
            if key.is_empty() {
                let n = next.entry(id).or_default();
                loop {
                    *key = row_key(id, *n);
                    *n += 1;
                    if used.insert(key.clone()) {
                        break;
                    }
                }
            }
        }
    }

    fn align_rows(&mut self) {
        if self.rows.len() != self.ids.len() {
            self.number_rows();
        }
    }

    /// A full replacement has no row keys. Give each repeat the next
    /// surviving key for its track, in that track's previous order.
    pub fn match_rows(&mut self, old: impl IntoIterator<Item = (String, String)>) {
        let mut available: HashMap<_, VecDeque<_>> = HashMap::new();
        for (id, row) in old {
            available.entry(id).or_default().push_back(row);
        }
        self.rows = self
            .ids
            .iter()
            .map(|id| {
                available
                    .get_mut(id)
                    .and_then(VecDeque::pop_front)
                    .unwrap_or_default()
            })
            .collect();
        self.number_rows();
    }

    pub fn insert(&mut self, at: usize, ids: Vec<String>) {
        self.align_rows();
        self.rows
            .splice(at..at, std::iter::repeat_n(String::new(), ids.len()));
        self.ids.splice(at..at, ids);
        self.number_rows();
    }

    fn take(&mut self, index: usize) -> (String, String) {
        self.align_rows();
        (self.ids.remove(index), self.rows.remove(index))
    }

    fn retain(&mut self, keep: &[bool]) {
        self.align_rows();
        for values in [&mut self.ids, &mut self.rows] {
            let mut flags = keep.iter();
            values.retain(|_| *flags.next().unwrap());
        }
    }
}

/// A visible row may be filtered or sorted, and the same edit can occur
/// several times. Check the underlying occurrence again after import.
#[derive(Debug, Deserialize, Serialize)]
pub struct Anchor {
    index: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    row: Option<String>,
    /// Any row, also one without a file here.
    id: String,
    after: bool,
}

/// Title, artist and so on of the rows without a file here, by row.
pub type Labels = HashMap<String, HashMap<String, String>>;

/// The track of this library that a row from elsewhere names. Nothing else
/// decides whether a DJ has a track of another DJ or computer. The desk leaves
/// out what is on a drive that isn't connected.
/// ponytail: the same file only. A looser match also has to swap the rows
/// that wait in playlists when a file comes in, as `Desk::arrived` does.
pub fn own(id: &str, _label: &HashMap<String, String>, lib: &Library) -> Option<Id> {
    // A row of another computer ends in its key there.
    let id = Id::try_from(id.rsplit(':').next()?.to_owned()).ok()?;
    lib.entries.read().contains_key(&id).then_some(id)
}

// Only one writer may own this portable collection. History readers do not
// need the lock. Windows releases it automatically if a writer exits early.
pub fn writer(root: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("collection.lock"))?;
    file.try_lock().with_context(|| {
        if in_tray(root) {
            "This library is in use. Selecta is in the tray. Right-click its icon and choose Quit Selecta before changing playlists from the command line"
        } else {
            "This library is in use. Close Selecta before changing playlists from the command line"
        }
    })?;
    Ok(file)
}

/// Held by the desktop while it waits in the tray with this profile.
pub const TRAY_LOCK: &str = "tray.lock";
pub fn in_tray(root: &Path) -> bool {
    File::open(root.join(TRAY_LOCK))
        .is_ok_and(|f| matches!(f.try_lock(), Err(TryLockError::WouldBlock)))
}
#[test]
fn a_refused_edit_says_when_selecta_is_in_the_tray() {
    let dir = tempfile::tempdir().unwrap();
    let held = writer(dir.path()).unwrap();
    let why = || writer(dir.path()).unwrap_err().to_string();
    assert!(why().contains("in use. Close Selecta"));
    let tray = File::create(dir.path().join(TRAY_LOCK)).unwrap();
    assert!(!in_tray(dir.path()), "a left-over file is not a tray");
    tray.try_lock().unwrap();
    assert!(why().contains("in use. Selecta is in the tray"));
    drop(held);
    assert!(writer(dir.path()).is_ok());
}

const BOOK: &str = "collection.json";
/// The contents before the latest save.
const GOOD: &str = "collection.good.json";

fn write_synced(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = File::create(path)?;
    file.write_all(bytes)?;
    Ok(file.sync_all()?)
}

fn intact(bytes: &[u8]) -> bool {
    std::str::from_utf8(bytes)
        .is_ok_and(|s| serde_json::from_str::<serde::de::IgnoredAny>(s).is_ok())
}

/// Replace the collection. The caller holds the `writer` lock. A power cut at
/// any step leaves a complete collection.json.
pub fn save(root: &Path, bytes: &[u8], verify: bool) -> Result<()> {
    let (book, tmp) = (root.join(BOOK), root.join("collection.tmp"));
    let next = root.join("collection.good.tmp");
    let result = (|| {
        write_synced(&tmp, bytes)?;
        if verify {
            ensure!(
                fs::read(&tmp)? == bytes,
                "Couldn't verify saved phrase edits"
            );
        }
        let _ = fs::remove_file(&next);
        // A link costs nothing. Portable drives without links need a copy.
        let kept = fs::read(&book).is_ok_and(|old| {
            intact(&old)
                && (fs::hard_link(&book, &next).is_ok() || write_synced(&next, &old).is_ok())
        });
        fs::rename(&tmp, book)?;
        // Failing to refresh the older copy must not lose the DJ's new edit.
        if kept {
            let _ = fs::rename(&next, root.join(GOOD));
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
        let _ = fs::remove_file(next);
    }
    result
}

enum Found<T> {
    Missing,
    Damaged,
    Ready(T),
}

fn look<T: DeserializeOwned>(path: &Path) -> Result<Found<T>> {
    let bytes = match fs::read(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Found::Missing),
        found => found.with_context(|| format!("Could not read {}", path.display()))?,
    };
    match serde_json::from_slice(&bytes) {
        Ok(data) => Ok(Found::Ready(data)),
        Err(_) if !intact(&bytes) => Ok(Found::Damaged),
        // Complete JSON in an unknown shape is not damage. Leave it alone.
        Err(e) => Err(e).with_context(|| {
            format!(
                "This version of Selecta cannot read {}. It may come from a newer version. No files were changed. Install the latest Selecta and try again",
                path.display()
            )
        }),
    }
}

/// Read the collection, or the last good copy with a message for the DJ.
/// `None` is a new profile. Repairing needs the `writer` lock.
pub fn open<T: DeserializeOwned>(root: &Path, repair: bool) -> Result<(Option<T>, String)> {
    let (book, good) = (root.join(BOOK), root.join(GOOD));
    let damaged = match look(&book)? {
        Found::Ready(data) => return Ok((Some(data), String::new())),
        Found::Damaged => true,
        Found::Missing => false,
    };
    let data = match look(&good)? {
        Found::Ready(data) => data,
        Found::Missing if !damaged => return Ok((None, String::new())),
        _ => bail!(
            "Your library file is damaged and there is no good copy to open. No files were changed. They are in {}",
            root.display()
        ),
    };
    let mut message = format!(
        "Your library file was {}. Selecta opened the last good copy. Your most recent changes to playlists, cues or grids may be missing.",
        if damaged { "damaged" } else { "missing" }
    );
    if repair {
        // Have the replacement on disk before moving the damaged file.
        let tmp = root.join("collection.tmp");
        write_synced(&tmp, &fs::read(good)?).with_context(|| {
            format!(
                "Your library file is damaged or missing. The last good copy is safe, but Selecta could not restore it. Check that the disk has free space, then try again. Your files are in {}",
                root.display()
            )
        })?;
        if damaged {
            let name = (1..)
                .map(|n| format!("collection.damaged-{n}.json"))
                .find(|name| !root.join(name).exists())
                .unwrap();
            fs::rename(&book, root.join(&name))
                .context("Could not set the damaged library aside")?;
            message += &format!(" The damaged file was kept as {name}.");
        }
        fs::rename(tmp, book).context("Could not restore the last good copy")?;
    }
    Ok((Some(data), message))
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Edit {
    Create {
        name: String,
        #[serde(default)]
        id: Option<Id>,
        #[serde(default)]
        ids: Vec<String>,
        #[serde(default)]
        labels: Labels,
    },
    Duplicate {
        key: String,
        name: String,
    },
    Reorder {
        key: String,
        anchor: String,
        after: bool,
    },
    Rename {
        key: String,
        name: String,
    },
    Delete {
        key: String,
    },
    Include {
        key: String,
        id: Id,
    },
    Insert {
        key: String,
        ids: Vec<String>,
        anchor: Option<Anchor>,
        #[serde(default)]
        allow_duplicates: bool,
        #[serde(default)]
        labels: Labels,
    },
    Place {
        key: String,
        id: String,
        from: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        row: Option<String>,
        anchor: Option<Anchor>,
        #[serde(default)]
        allow_duplicates: bool,
    },
    Exclude {
        key: String,
        id: Id,
    },
    RemoveAt {
        key: String,
        id: String,
        index: usize,
    },
    RemoveRows {
        key: String,
        rows: Vec<(usize, String)>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        keys: Vec<String>,
    },
    /// Put removed rows back. `before` is the list as it was with them.
    Restore {
        key: String,
        before: Vec<String>,
        rows: HashSet<usize>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        keys: Vec<String>,
    },
    Move {
        key: String,
        from: usize,
        to: usize,
    },
    Replace {
        key: String,
        ids: Vec<Id>,
    },
}

mod edit;

#[cfg(test)]
mod tests {
    use super::*;
    use selecta_engine::Entry;
    use serde_json::{Value, json};

    #[test]
    fn new_playlists_lead_without_changing_existing_order_after_reload() {
        let lib = Library::default();
        let mut lists = vec![];
        let mut edit = |action: Value, key: &str| {
            serde_json::from_value::<Edit>(action)
                .unwrap()
                .apply(&mut lists, &[], &lib, key.into())
                .unwrap();
        };
        edit(json!({"action":"create","name":"A"}), "a");
        edit(json!({"action":"create","name":"B"}), "b");
        edit(
            json!({"action":"reorder","key":"a","anchor":"b","after":false}),
            "",
        );
        edit(json!({"action":"create","name":"C"}), "c");
        edit(json!({"action":"duplicate","key":"a","name":"D"}), "d");
        let saved = serde_json::to_vec(&lists).unwrap();
        let restored: Vec<List> = serde_json::from_slice(&saved).unwrap();
        assert_eq!(
            restored.iter().map(|l| l.key.as_str()).collect::<Vec<_>>(),
            ["d", "c", "a", "b"]
        );
    }

    #[test]
    fn reorder_moves_only_the_requested_playlist_and_checks_both_keys() {
        let lib = Library::default();
        let mut lists: Vec<_> = ["mine-a", "mine-b", "mine-c"]
            .map(|key| List {
                key: key.into(),
                ids: vec![key.into(), key.into()],
                ..List::default()
            })
            .into();
        let original = lists.clone();
        let move_to = |lists: &mut Vec<List>, key: &str, anchor: &str, after| {
            Edit::Reorder {
                key: key.into(),
                anchor: anchor.into(),
                after,
            }
            .apply(lists, &[], &lib, String::new())
        };
        move_to(&mut lists, "mine-a", "mine-c", true).unwrap();
        assert_eq!(lists[2], original[0]);
        move_to(&mut lists, "mine-a", "mine-b", false).unwrap();
        move_to(&mut lists, "mine-b", "mine-b", true).unwrap();
        assert!(move_to(&mut lists, "mine-a", "missing", true).is_err());
        assert!(move_to(&mut lists, "missing", "mine-c", false).is_err());
        assert_eq!(lists, original);
    }

    #[test]
    fn restored_rows_return_to_their_places() {
        let restore = |now: &str, before: &str, rows: &[usize]| {
            // One letter per row. No id is in the library, as for a lost file.
            let ids = |s: &str| s.chars().map(String::from).collect::<Vec<_>>();
            let mut lists = vec![List {
                key: "mine-a".into(),
                ids: ids(now),
                ..List::default()
            }];
            let edit = json!({"action":"restore","key":"mine-a","before":ids(before),"rows":rows});
            serde_json::from_value::<Edit>(edit)
                .unwrap()
                .apply(&mut lists, &[], &Library::default(), String::new())
                .unwrap();
            lists[0].ids.concat()
        };
        // Every choice of rows from a list with copies.
        let before = "abacabba";
        for mask in 0..1 << before.len() {
            let (rows, kept): (Vec<_>, Vec<_>) =
                (0..before.len()).partition(|n| mask >> n & 1 == 1);
            let now: String = kept.iter().map(|n| &before[*n..=*n]).collect();
            assert_eq!(restore(&now, before, &rows), before);
        }
        for (now, before, rows, after) in [
            // Tracks were added, also in the gap and as a copy.
            ("xacy", "abc", &[1][..], "xabcy"),
            ("axc", "abc", &[1], "abxc"),
            ("acb", "abc", &[1], "abcb"),
            // The queue took its next track, or the neighbours left.
            ("cd", "abcd", &[1], "bcd"),
            ("ad", "abcd", &[1], "abd"),
            ("ae", "abcde", &[1, 3], "abde"),
            // The rest was reordered, emptied or replaced.
            ("dca", "abcd", &[1], "dcab"),
            ("", "abc", &[0, 2], "ac"),
            ("xy", "abc", &[0, 1], "xyab"),
        ] {
            assert_eq!(restore(now, before, rows), after, "{now}");
        }
    }

    fn library(ids: &[Id]) -> Library {
        let lib = Library::default();
        for &id in ids {
            lib.entries.write().insert(
                id,
                Entry {
                    id,
                    path: Default::default(),
                    artist: String::new(),
                    title: id.to_string(),
                    key: String::new(),
                    marks: Default::default(),
                    tagged: false,
                    has_grid: false,
                    meta: Default::default(),
                },
            );
        }
        lib
    }
    #[test]
    fn row_keys_follow_occurrences_through_edits_and_restore() -> Result<()> {
        let [a, b, c] = [1, 2, 3].map(|n| Id([n; 32]));
        let lib = library(&[a, b, c]);
        let mut lists = Vec::new();
        let edit = |lists: &mut Vec<List>, v: Value| -> Result<Vec<String>> {
            let key = format!("mine-{}", lists.len());
            serde_json::from_value::<Edit>(v)?.apply(lists, &[], &lib, key)?;
            let list = &lists[0];
            assert_eq!(list.ids.len(), list.rows.len());
            assert_eq!(
                list.rows.iter().collect::<HashSet<_>>().len(),
                list.ids.len()
            );
            assert!(
                list.rows
                    .iter()
                    .all(|k| k.len() == 16 && k.bytes().all(|c| c.is_ascii_hexdigit()))
            );
            Ok(list.rows.clone())
        };
        let first = edit(
            &mut lists,
            json!({"action":"create","name":"Test","ids":[a,b,a,a]}),
        )?;
        let key = "mine-0";
        let mut stale = first.clone();
        stale.swap(0, 2);
        for value in [
            json!({"action":"place","key":key,"id":a,"from":0,"row":stale[0]}),
            json!({"action":"place","key":key,"id":a,"from":3,"anchor":{"index":0,"id":a,"row":stale[0],"after":true}}),
            json!({"action":"remove_rows","key":key,"rows":[[0,a]],"keys":stale}),
        ] {
            let before = lists.clone();
            assert!(edit(&mut lists, value).is_err());
            assert_eq!(lists, before);
        }
        let moved = edit(
            &mut lists,
            json!({"action":"move","key":key,"from":4,"to":2}),
        )?;
        assert_eq!(moved, [0, 3, 1, 2].map(|i| first[i].clone()));
        let placed = edit(
            &mut lists,
            json!({"action":"place","key":key,"id":a,"from":0,"anchor":null}),
        )?;
        assert_eq!(placed, [3, 1, 2, 0].map(|i| first[i].clone()));
        let kept = edit(
            &mut lists,
            json!({"action":"remove_rows","key":key,"rows":[[0,a],[2,a]]}),
        )?;
        assert_eq!(kept, [first[1].clone(), first[0].clone()]);
        let back = edit(
            &mut lists,
            json!({"action":"restore","key":key,"before":[a,b,a,a],"rows":[0,2],"keys":placed}),
        )?;
        assert_eq!(back, placed);
        let removed = edit(
            &mut lists,
            json!({"action":"remove_at","key":key,"index":2,"id":a}),
        )?;
        assert_eq!(removed, [3, 1, 0].map(|i| first[i].clone()));
        let inserted = edit(
            &mut lists,
            json!({"action":"insert","key":key,"ids":[a],"allow_duplicates":true}),
        )?;
        assert_eq!(inserted, [3, 1, 0, 2].map(|i| first[i].clone()));
        let included = edit(&mut lists, json!({"action":"include","key":key,"id":c}))?;
        assert_eq!(&included[..4], inserted);
        let excluded = edit(&mut lists, json!({"action":"exclude","key":key,"id":b}))?;
        assert_eq!(excluded, [0, 2, 3, 4].map(|i| included[i].clone()));
        let replaced = edit(
            &mut lists,
            json!({"action":"replace","key":key,"ids":[c,a,b,a]}),
        )?;
        assert_eq!(
            replaced,
            [
                included[4].clone(),
                first[3].clone(),
                first[1].clone(),
                first[0].clone()
            ]
        );
        assert_eq!(
            edit(
                &mut lists,
                json!({"action":"duplicate","key":key,"name":"Copy"})
            )?,
            replaced
        );
        let before = lists.clone();
        assert!(
            edit(
                &mut lists,
                json!({"action":"remove_rows","key":key,"rows":[[0,c],[1,b]]})
            )
            .is_err()
        );
        assert_eq!(lists, before);
        Ok(())
    }

    #[test]
    fn a_track_from_elsewhere_waits_in_a_playlist_under_its_label() {
        let (a, away) = (Id([1; 32]), Id([9; 32]).to_string());
        let lib = library(&[a]);
        let far = format!("pc:0a:{a}");
        let own = |id: &str| own(id, &HashMap::new(), &lib);
        assert_eq!([own(&a.to_string()), own(&far)], [Some(a); 2]);
        for id in [&away, "pc:0a:rb:1", "ref:soundcloud:12", ""] {
            assert_eq!(own(id), None);
        }
        let mut lists = vec![];
        let mut run = |v: Value| {
            serde_json::from_value::<Edit>(v)
                .unwrap()
                .apply(&mut lists, &[], &lib, "mine-0".into())
                .map(|_| lists[0].ids.clone())
        };
        let labels = json!({&away: {"title": "Away"}});
        let create = |labels: &Value| json!({"action":"create","name":"Set","ids":[&away,a,&away],"labels":labels});
        assert!(run(create(&json!({}))).is_err());
        let here = a.to_string();
        let [here, waits] = [here.as_str(), away.as_str()];
        assert_eq!(run(create(&labels)).unwrap(), [waits, here, waits]);
        let beside = |index: usize| json!({"index":index,"id":&away,"after":true});
        let rows = run(
            json!({"action":"insert","key":"mine-0","ids":["ref:beatport:5"],
            "labels":{"ref:beatport:5":{}},"anchor":beside(2)}),
        );
        assert_eq!(rows.unwrap()[3], "ref:beatport:5");
        // It moves like any row, but only a label can add it.
        let place = |from: Option<usize>| {
            json!({"action":"place","key":"mine-0","id":&away,
            "from":from,"anchor":{"index":1,"id":a,"after":true},"allow_duplicates":true})
        };
        assert!(run(place(None)).is_err());
        let rows = run(place(Some(0))).unwrap();
        assert_eq!(rows, [here, waits, waits, "ref:beatport:5"]);
        // A copy keeps every row.
        let copy = json!({"action":"duplicate","key":"mine-0","name":"Copy"});
        let copy = serde_json::from_value::<Edit>(copy).unwrap();
        copy.apply(&mut lists, &[], &lib, "mine-1".into()).unwrap();
        assert_eq!(lists[0].ids, lists[1].ids);
    }

    #[test]
    fn native_edits_are_ordered_and_never_change_linked_lists() {
        let a = Id([1; 32]);
        let b = Id([2; 32]);
        let lib = library(&[a, b]);
        let imported = List {
            key: "xml-1".into(),
            name: "Linked".into(),
            ids: vec![a.to_string(), "unavailable-1".into(), b.to_string()],
            folder: vec![],
            ..Default::default()
        };
        let mut native = vec![];
        let run = |v: Value, lists: &mut Vec<List>| {
            serde_json::from_value::<Edit>(v).unwrap().apply(
                lists,
                std::slice::from_ref(&imported),
                &lib,
                format!("mine-{}", lists.len()),
            )
        };
        let mut queue = vec![List {
            key: "mine-existing".into(),
            name: "Play queue".into(),
            ..Default::default()
        }];
        let enqueue = |ids: Vec<Id>| json!({"action":"insert","key":"mine-queue","ids":ids});
        assert!(run(enqueue(vec![a, Id([9; 32])]), &mut queue).is_err());
        assert_eq!(queue.len(), 1);
        assert!(run(enqueue(vec![a, a]), &mut queue).is_err());
        assert_eq!(queue.len(), 1);
        run(enqueue(vec![b, a]), &mut queue).unwrap();
        assert_eq!(queue[1].ids, [b.to_string(), a.to_string()]);
        assert_eq!(queue[1].name, "Play queue (2)");
        assert!(queue[0].ids.is_empty());
        assert!(run(enqueue(vec![a]), &mut queue).is_err());
        assert!(
            run(
                json!({"action":"remove_at","key":"mine-queue","id":a,"index":0}),
                &mut queue
            )
            .is_err()
        );
        run(
            json!({"action":"remove_at","key":"mine-queue","id":b,"index":0}),
            &mut queue,
        )
        .unwrap();
        assert_eq!(queue[1].ids, [a.to_string()]);
        run(
            json!({"action":"duplicate","key":"xml-1","name":"Try"}),
            &mut native,
        )
        .unwrap();
        assert_eq!(native[0].ids, [a.to_string(), b.to_string()]);
        let mut insertions = native.clone();
        assert!(
            run(
                json!({"action":"insert","key":"mine-0","ids":[a,b]}),
                &mut insertions
            )
            .is_err()
        );
        assert!(
            run(
                json!({"action":"place","key":"mine-0","id":a}),
                &mut insertions
            )
            .is_err()
        );
        assert_eq!(insertions[0].ids, native[0].ids);
        let drop = |ids: Vec<Id>, anchor: Id| json!({"action":"insert","key":"mine-0","ids":ids,"allow_duplicates":true,"anchor":{"index":1,"id":anchor,"after":false}});
        assert!(run(drop(vec![b, Id([9; 32])], b), &mut insertions).is_err());
        assert!(run(drop(vec![b, a], a), &mut insertions).is_err());
        assert_eq!(insertions[0].ids, native[0].ids);
        run(drop(vec![b, a, a], b), &mut insertions).unwrap();
        assert_eq!(insertions[0].ids, [a, b, a, a, b].map(|id| id.to_string()));
        run(
            json!({"action":"move","key":"mine-0","from":1,"to":2}),
            &mut native,
        )
        .unwrap();
        assert_eq!(native[0].ids, [b.to_string(), a.to_string()]);
        let place = |id: Id, from: Option<usize>, anchor: Value| json!({"action":"place","key":"mine-0","id":id,"from":from,"allow_duplicates":from.is_none(),"anchor":anchor});
        run(place(a, None, Value::Null), &mut native).unwrap();
        run(
            place(b, None, json!({"index":1,"id":a,"after":true})),
            &mut native,
        )
        .unwrap();
        let sequence = |ids: &[Id]| ids.iter().map(ToString::to_string).collect::<Vec<_>>();
        assert_eq!(native[0].ids, sequence(&[b, a, b, a]));
        run(
            place(a, Some(3), json!({"index":0,"id":b,"after":false})),
            &mut native,
        )
        .unwrap();
        assert_eq!(native[0].ids, sequence(&[a, b, a, b]));
        run(place(a, Some(0), Value::Null), &mut native).unwrap();
        assert_eq!(native[0].ids, sequence(&[b, a, b, a]));
        let before = native.clone();
        for bad in [
            place(a, Some(1), json!({"index":99,"id":b,"after":true})),
            place(b, Some(0), json!({"index":1,"id":b,"after":false})),
            place(a, Some(0), Value::Null),
            place(Id([9; 32]), None, Value::Null),
            json!({"action":"remove_at","key":"mine-0","index":1,"id":b}),
            json!({"action":"remove_rows","key":"mine-0","rows":[[0,b],[1,b]]}),
            json!({"action":"remove_rows","key":"mine-0","rows":[[0,b],[0,b]]}),
            json!({"action":"place","key":"xml-1","id":a}),
            json!({"action":"move","key":"mine-0","from":0,"to":1}),
            json!({"action":"replace","key":"mine-0","ids":[a,Id([5;32])]}),
            json!({"action":"delete","key":"xml-1"}),
            json!({"action":"create","name":" TRY "}),
        ] {
            assert!(run(bad, &mut native).is_err());
            assert_eq!(native, before);
        }
        run(
            json!({"action":"remove_at","key":"mine-0","index":2,"id":b}),
            &mut native,
        )
        .unwrap();
        assert_eq!(native[0].ids, sequence(&[b, a, a]));
        run(
            json!({"action":"remove_rows","key":"mine-0","rows":[[2,a],[0,b]]}),
            &mut native,
        )
        .unwrap();
        assert_eq!(native[0].ids, sequence(&[a]));
        assert_eq!(imported.ids.len(), 3);
    }
}
