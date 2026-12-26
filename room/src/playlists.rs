//! Native playlists shared by desktop gestures and the local library tool.
use crate::Library;
use anyhow::{Context, Result, bail, ensure};
use selecta_engine::Id;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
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
}

/// A visible row may be filtered or sorted, and the same edit can occur
/// several times. Check the underlying occurrence again after import.
#[derive(Debug, Deserialize, Serialize)]
pub struct Anchor {
    index: usize,
    id: Id,
    after: bool,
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
        ids: Vec<Id>,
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
        ids: Vec<Id>,
        anchor: Option<Anchor>,
        #[serde(default)]
        allow_duplicates: bool,
    },
    Place {
        key: String,
        id: Id,
        from: Option<usize>,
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

fn validate_name(raw: &str, current: Option<&str>, lists: &[List]) -> Result<String> {
    let name = raw.trim();
    ensure!(
        !name.is_empty() && name.chars().count() <= 120 && !name.chars().any(char::is_control),
        "Enter a playlist name of 1 to 120 characters"
    );
    ensure!(
        !lists.iter().any(
            |l| Some(l.key.as_str()) != current && l.name.to_lowercase() == name.to_lowercase()
        ),
        "Enter a unique playlist name"
    );
    Ok(name.to_owned())
}

fn validated(ids: impl IntoIterator<Item = Id>, lib: &Library) -> Result<Vec<String>> {
    let entries = lib.entries.read();
    ids.into_iter()
        .map(|id| {
            ensure!(
                entries.contains_key(&id),
                "Exact edit {id} is missing from this library"
            );
            Ok(id.to_string())
        })
        .collect()
}

fn locate(lists: &[List], key: &str) -> Result<usize> {
    lists
        .iter()
        .position(|l| l.key == key)
        .context("Select a native playlist. Copy a linked playlist first")
}

fn insertion(ids: &[String], anchor: Option<Anchor>) -> Result<usize> {
    if let Some(row) = anchor {
        ensure!(
            ids.get(row.index) == Some(&row.id.to_string()),
            "The playlist changed. Drop the track again"
        );
        return Ok(row.index + usize::from(row.after));
    }
    Ok(ids.len())
}

impl Edit {
    /// Validate before changing a list. A failed edit is a no-op.
    pub fn apply(
        self,
        native: &mut Vec<List>,
        linked: &[List],
        lib: &Library,
        new_key: String,
    ) -> Result<String> {
        let prepend = |native: &mut Vec<List>, name: String, ids: Vec<String>| -> Result<String> {
            ensure!(
                !native.iter().any(|p| p.key == new_key),
                "List key changed. Preview again"
            );
            let name = validate_name(&name, None, native)?;
            native.insert(
                0,
                List {
                    key: new_key.clone(),
                    name,
                    folder: vec![],
                    ids,
                },
            );
            Ok(new_key)
        };
        match self {
            Self::Create { name, id, ids } => {
                ensure!(id.is_none() || ids.is_empty(), "Supply id or ids");
                prepend(native, name, validated(id.into_iter().chain(ids), lib)?)
            }
            Self::Duplicate { key, name } => {
                let list = linked
                    .iter()
                    .chain(native.iter())
                    .find(|p| p.key == key)
                    .context("Source list missing")?;
                let ids = list.ids.iter().filter_map(|s| Id::try_from(s.clone()).ok());
                let ids = validated(ids, lib)?;
                prepend(native, name, ids)
            }
            Self::Reorder { key, anchor, after } => {
                let from = locate(native, &key)?;
                let to = locate(native, &anchor)?;
                if from != to {
                    let row = native.remove(from);
                    native.insert(to + usize::from(after) - usize::from(from < to), row);
                }
                Ok(key)
            }
            Self::Rename { key, name } => {
                let i = locate(native, &key)?;
                native[i].name = validate_name(&name, Some(&key), native)?;
                Ok(key)
            }
            Self::Delete { key } => {
                let i = locate(native, &key)?;
                native.remove(i);
                Ok(key)
            }
            Self::Include { key, id } => {
                let i = locate(native, &key)?;
                lib.lookup(id)?;
                let token = id.to_string();
                if !native[i].ids.contains(&token) {
                    native[i].ids.push(token);
                }
                Ok(key)
            }
            Self::Insert {
                key,
                ids,
                anchor,
                allow_duplicates,
            } => {
                let existing = native.iter().position(|l| l.key == key);
                let rows = if let Some(i) = existing {
                    native[i].ids.as_slice()
                } else {
                    ensure!(
                        key == "mine-queue" && !ids.is_empty(),
                        "Select a native playlist. Copy a linked playlist first"
                    );
                    &[]
                };
                let at = insertion(rows, anchor)?;
                let incoming = validated(ids, lib)?;
                if !allow_duplicates {
                    let mut seen: std::collections::HashSet<_> = rows.iter().collect();
                    ensure!(
                        incoming.iter().all(|id| seen.insert(id)),
                        "Duplicate track. Check the playlist and try again."
                    );
                }
                if let Some(i) = existing {
                    native[i].ids.splice(at..at, incoming);
                } else {
                    let mut name = "Play queue".to_owned();
                    let mut n = 2;
                    while native.iter().any(|l| l.name.eq_ignore_ascii_case(&name)) {
                        name = format!("Play queue ({n})");
                        n += 1;
                    }
                    native.push(List {
                        key: key.clone(),
                        name,
                        ids: incoming,
                        ..Default::default()
                    });
                }
                Ok(key)
            }
            Self::Place {
                key,
                id,
                from,
                anchor,
                allow_duplicates,
            } => {
                let i = locate(native, &key)?;
                lib.lookup(id)?;
                let ids = &mut native[i].ids;
                let token = id.to_string();
                let mut at = insertion(ids, anchor)?;
                if let Some(old) = from {
                    ensure!(
                        ids.get(old) == Some(&token),
                        "The track moved. Drop it again"
                    );
                    ids.remove(old);
                    at -= usize::from(old < at);
                } else {
                    ensure!(
                        allow_duplicates || !ids.contains(&token),
                        "Track already in the playlist. Try again to add a copy."
                    );
                }
                ids.insert(at, token);
                Ok(key)
            }
            Self::Exclude { key, id } => {
                let i = locate(native, &key)?;
                let token = id.to_string();
                native[i].ids.retain(|s| s != &token);
                Ok(key)
            }
            Self::RemoveAt { key, id, index } => {
                let i = locate(native, &key)?;
                let ids = &mut native[i].ids;
                ensure!(
                    ids.get(index) == Some(&id),
                    "The playlist changed. Select the track again"
                );
                ids.remove(index);
                Ok(key)
            }
            Self::RemoveRows { key, rows } => {
                let i = locate(native, &key)?;
                let ids = &mut native[i].ids;
                let mut remove = vec![false; ids.len()];
                for (index, id) in rows {
                    ensure!(
                        ids.get(index) == Some(&id) && !remove[index],
                        "The playlist changed. Select the tracks again"
                    );
                    remove[index] = true;
                }
                let mut flags = remove.into_iter();
                ids.retain(|_| !flags.next().unwrap());
                Ok(key)
            }
            Self::Move { key, from, to } => {
                let i = locate(native, &key)?;
                let ids = &mut native[i].ids;
                ensure!(
                    (1..=ids.len()).contains(&from) && (1..=ids.len()).contains(&to),
                    "Use positions from 1 to the track count"
                );
                let id = ids.remove(from - 1);
                ids.insert(to - 1, id);
                Ok(key)
            }
            Self::Replace { key, ids } => {
                let i = locate(native, &key)?;
                native[i].ids = validated(ids, lib)?;
                Ok(key)
            }
        }
    }
}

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
    fn native_edits_are_ordered_and_never_change_linked_lists() {
        let lib = Library::default();
        let a = Id([1; 32]);
        let b = Id([2; 32]);
        for id in [a, b] {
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
        let imported = List {
            key: "xml-1".into(),
            name: "Linked".into(),
            ids: vec![a.to_string(), "unavailable-1".into(), b.to_string()],
            folder: vec![],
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
