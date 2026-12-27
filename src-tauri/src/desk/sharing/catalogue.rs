use super::*;
use selecta_desk::sharing::Track;
use std::collections::HashSet;

/// Changes the other DJs must hear of. A row that was read keeps working under
/// the id they know, so nobody reads 18,000 rows again for each load.
pub(super) fn revision(desk: &Desk) -> u64 {
    let _data = desk.data.lock();
    desk.generation.load(Ordering::Acquire) - desk.opened.load(Ordering::Acquire)
}

pub(in crate::desk) fn label(value: &str, limit: usize) -> String {
    let value = value.trim();
    if value.contains('\\') || value.starts_with('/') || value.contains(":/") {
        return String::new();
    }
    value
        .chars()
        .filter(|c| !c.is_control())
        .take(limit)
        .collect()
}

/// One list another DJ may be offered.
pub(in crate::desk) struct Offered {
    pub key: String,
    pub title: String,
    pub folder: Vec<String>,
}
/// In the order of the DJ's own tree. Folders with nothing to share are left out.
pub(in crate::desk) fn lists(catalog: &catalog::Catalog) -> Vec<Offered> {
    let named = |name: &str, other: &str| {
        let name = label(name, 120);
        if name.is_empty() { other.into() } else { name }
    };
    let mut result = vec![Offered {
        key: "all".into(),
        title: "All tracks".into(),
        folder: vec![],
    }];
    for (source, list) in catalog.public_tree() {
        let around = list.folder.iter().filter(|_| source.is_some());
        result.push(Offered {
            key: list.key.clone(),
            title: named(&list.name, "Playlist"),
            folder: source
                .map(String::from)
                .into_iter()
                .chain(around.map(|f| named(f, "Folder")))
                .take(selecta_desk::sharing::FOLDERS)
                .collect(),
        });
    }
    result
}

pub(in crate::desk) fn local(desk: &Desk, path: &std::path::Path) -> bool {
    path.is_absolute()
        && music_file(path)
        && !(desk.discovery.personal && selecta_room::version::bundled(&desk.app_dir, path))
        && preload::local_file(path)
        && available_file(path)
}

pub(super) fn entry(desk: &Desk, id: Id) -> Option<Entry> {
    let row = desk.lib.lookup(id).ok()?;
    row.marks.validate(MAX_FRAMES).ok()?;
    (local(desk, &row.path) && desk.data.lock().catalog.visible_edit(id)).then_some(row)
}

#[cfg(test)]
pub(super) fn includes(desk: &Desk, key: &str, id: Id) -> bool {
    permitted(desk, id, |scope| scope == key)
}

/// Check the local file once even when many lists grant the same right.
pub(super) fn permitted(desk: &Desk, id: Id, allow: impl Fn(&str) -> bool) -> bool {
    if entry(desk, id).is_none() {
        return false;
    }
    if allow("all") {
        return true;
    }
    let data = desk.data.lock();
    let cat = &data.catalog;
    let token = id.to_string();
    cat.public_lists().any(|list| {
        allow(&list.key)
            && (list.ids.contains(&token)
                || (cat.has_addition(&list.key, id)
                    && cat.shared_rows(&list.key, &desk.native).contains(&token)))
    })
}

pub(super) fn song(desk: &Desk, id: Id) -> Option<Track> {
    let row = entry(desk, id)?;
    Some(Track {
        id,
        title: label(&row.title, 160),
        artist: label(&row.artist, 160),
        key: label(&row.key, 24),
        marks: row.marks,
        tagged: row.tagged,
        has_grid: row.has_grid,
        seconds: row.meta.get("TotalTime").and_then(|s| s.parse().ok()),
    })
}

pub(super) fn contribute(desk: &Arc<Desk>, key: &str, ids: Vec<Id>) -> Result<()> {
    desk.mode.lock().session()?;
    ensure!(
        key.starts_with("mine-") && !ids.is_empty() && ids.len() <= 100_000,
        "Choose an editable playlist and tracks"
    );
    let mut incoming = Vec::new();
    let mut unique = HashSet::new();
    for id in ids {
        if unique.insert(id) {
            let row = entry(desk, id).context("Track unavailable")?;
            incoming.push((id, row.path));
        }
    }
    {
        let _writer = desk.files.lock();
        let mut data = desk.data.lock();
        let cat = &mut data.catalog;
        ensure!(
            cat.public_lists().any(|l| l.key == key),
            "Playlist unavailable"
        );
        let index = cat
            .playlists
            .iter()
            .position(|l| l.key == key)
            .context("Playlist unavailable")?;
        let previous = cat.playlists[index].ids.len();
        let mut seen: HashSet<_> = cat.playlists[index].ids.iter().cloned().collect();
        let mut added = Vec::new();
        {
            let entries = desk.lib.entries.read();
            for (id, path) in incoming {
                ensure!(
                    cat.visible_edit(id) && entries.get(&id).is_some_and(|e| e.path == path),
                    "Track unavailable"
                );
                if seen.insert(id.to_string()) {
                    added.push(id);
                }
            }
        }
        if added.is_empty() {
            return Ok(());
        }
        ensure!(previous + added.len() <= 100_000, "Playlist is full");
        let prior_rows = cat.playlists[index].rows.clone();
        selecta_room::playlists::Edit::Insert {
            key: key.into(),
            ids: added.iter().map(Id::to_string).collect(),
            anchor: None,
            allow_duplicates: false,
            labels: Default::default(),
        }
        .apply(&mut cat.playlists, &[], &desk.lib, String::new())?;
        if let Err(err) = desk.store_collection(&mut data) {
            data.catalog.playlists[index].ids.truncate(previous);
            data.catalog.playlists[index].rows = prior_rows;
            return Err(err);
        }
        desk.generation.fetch_add(1, Ordering::Release);
    }
    desk.clear_previews();
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sharing_follows_live_privacy_and_only_appends_available_local_edits() -> Result<()> {
        let root = tempfile::tempdir()?;
        let desk = Desk::new(
            root.path().join("Data"),
            root.path().into(),
            "auto-sharing".into(),
        )?;
        let [a, b, c, d] = [1, 2, 3, 4].map(|n| Id([n; 32]));
        for id in [a, b, c, d] {
            let path = root.path().join(format!("secret-{id}.wav"));
            if id != d {
                fs::write(&path, b"local")?;
            }
            desk.lib.entries.write().insert(
                id,
                Entry {
                    id,
                    path,
                    title: "é".repeat(200),
                    artist: "A".into(),
                    key: "8A".into(),
                    marks: Marks::default(),
                    tagged: true,
                    has_grid: true,
                    meta: [("BeatportID".into(), "secret".into())].into(),
                },
            );
        }
        desk.data.lock().catalog = serde_json::from_value(json!({
            "playlists":[
                {"key":"mine-test","name":"Mix","folder":[],"ids":[a]},
                {"key":"mine-secret","name":"Secret","folder":[],"ids":[c]}],
            "linked":{"file":"source.xml","stamp":"1","items":{},"missing":0,"skipped_refs":0,
                "lists":[{"key":"xml-test","name":"Import","folder":[],"ids":[b,a,b,c,d]}]},
            "private_lists":["mine-secret"],
            "additions":[{"key":"xml-test","source":"source.xml","revision":"1",
                "rows":[{"id":a,"near":{"row":b,"nth":1,"after":true}}]}]
        }))?;
        assert_eq!(lists(&desk.data.lock().catalog).len(), 3);
        let missing = d;
        let tracks = |list: &str| -> Vec<Id> {
            let rows = desk.shared_tracks(list).into_iter();
            let ids = rows.map(|row| Id::try_from(row).unwrap());
            ids.filter(|id| song(&desk, *id).is_some()).collect()
        };
        assert!(song(&desk, missing).is_none());
        assert_eq!(tracks("xml-test"), [b, a, b, a]);
        assert_eq!(tracks("all").len(), 2);
        assert!(!includes(&desk, "mine-test", b));
        assert!(!includes(&desk, "all", c));
        assert!(song(&desk, c).is_none());
        let row = json!(song(&desk, b).unwrap());
        assert_eq!(row.as_object().unwrap().len(), 7);
        assert_eq!(row["has_grid"], true);
        assert_eq!(row["title"].as_str().unwrap().chars().count(), 160);
        assert!(!row.to_string().contains("secret"));
        for key in ["all", "xml-test", "mine-secret", "mine-queue"] {
            assert!(contribute(&desk, key, vec![b]).is_err());
        }
        assert!(contribute(&desk, "mine-test", vec![b, c]).is_err());
        assert_eq!(tracks("mine-test"), [a]);
        let before = revision(&desk);
        fs::create_dir(desk.root.join("collection.tmp"))?;
        assert!(contribute(&desk, "mine-test", vec![b]).is_err());
        assert_eq!(tracks("mine-test"), [a]);
        assert!(desk.data.lock().catalog.playlists[0].rows.is_empty());
        fs::remove_dir(desk.root.join("collection.tmp"))?;
        contribute(&desk, "mine-test", vec![a, b, b])?;
        assert!(revision(&desk) > before);
        let saved: Value = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
        assert_eq!(saved["catalog"]["playlists"][0]["ids"], json!([a, b]));
        let keys = saved["catalog"]["playlists"][0]["rows"].as_array().unwrap();
        assert_eq!(keys.len(), 2);
        assert_eq!(
            keys[0],
            saved["catalog"]["shelf"]["mine-test"]["rows"][0]["key"]
        );
        desk.library_request("privacy", &json!({"id":b,"private":true}))?;
        assert!(!includes(&desk, "mine-test", b));
        assert_eq!(tracks("xml-test"), [a, a]);
        desk.lib.entries.write().get_mut(&a).unwrap().marks.bpm = f64::NAN;
        assert!(song(&desk, a).is_none());
        Ok(())
    }
}
