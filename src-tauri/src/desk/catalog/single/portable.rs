//! Package review is read-only. Extraction and verification happen before
//! taking the collection lock. A failed commit drops the temporary files.
use super::*;
use playlist_package::{Manifest, extract, review};
use track_import::admit;

impl Desk {
    pub(super) fn preview_package(&self, file: PathBuf) -> Result<Value> {
        let manifest = review(&file)?;
        let mut labels = Labels::new();
        let mut offline = 0;
        let mut files = BTreeSet::new();
        let mut analysis = 0;
        let mut references = 0;
        for row in &manifest.rows {
            if row.audio.is_some() {
                files.insert(&row.id);
            } else if row.id.starts_with("ref:") {
                references += 1;
            } else {
                let id = Id::try_from(row.id.clone())?;
                if !self.lib.lookup(id).is_ok_and(|entry| entry.path.is_file()) {
                    offline += 1;
                }
            }
            analysis += usize::from(row.analysis.is_some());
            labels.insert(
                row.id.clone(),
                HashMap::from([
                    ("title".into(), row.title.clone()),
                    ("artist".into(), row.artist.clone()),
                    ("key".into(), row.key.clone()),
                    (
                        "bpm".into(),
                        row.bpm.map(|v| v.to_string()).unwrap_or_default(),
                    ),
                ]),
            );
        }
        let info = json!({"offline":offline,"files":files.len(),"analysis":analysis});
        let list = List {
            key: String::new(),
            name: manifest.name.clone(),
            folder: vec![],
            ids: manifest.rows.iter().map(|row| row.id.clone()).collect(),
        };
        let local = list.ids.len() - offline - references;
        let mut result = self.stage_review(Review {
            ticket: format!("{:032x}", rand::random::<u128>()),
            lists: vec![list],
            labels,
            package: Some((file, manifest)),
        });
        result["package"] = info;
        result["lists"][0]["local"] = json!(local);
        Ok(result)
    }

    pub(super) fn import_package(
        self: &Arc<Self>,
        path: PathBuf,
        manifest: Manifest,
        mut list: List,
        labels: Labels,
    ) -> Result<Value> {
        let base = self.root.join("Playlist audio");
        fs::create_dir_all(&base)?;
        let staging = tempfile::Builder::new()
            .prefix("import-")
            .tempdir_in(base)?;
        let mut audio: HashMap<_, _> = extract(&path, &manifest, staging.path())?
            .into_iter()
            .map(|e| (e.id, e))
            .collect();
        let mut updates = Vec::new();
        let mut seen = BTreeSet::new();
        for (i, row) in manifest.rows.iter().enumerate() {
            if i % 32 == 0 {
                self.advance_import(i, manifest.rows.len())?;
            }
            if row.id.starts_with("ref:") || !seen.insert(&row.id) {
                continue;
            }
            let copy = audio.remove(&Id::try_from(row.id.clone())?);
            updates.extend(self.prepare_track(row, copy, None)?);
        }
        self.advance_import(manifest.rows.len(), manifest.rows.len())?;
        self.mode.lock().session()?;
        let serialize = self.files.lock();
        let mut data = self.data.lock();
        let c = &mut data.catalog;
        let name = list.name.trim().to_owned();
        list.name.clone_from(&name);
        let mut n = 1;
        let mut reused = false;
        while let Some(old) = c
            .playlists
            .iter()
            .find(|l| l.name.eq_ignore_ascii_case(&list.name))
        {
            if old.ids == list.ids
                && c.private_lists.contains(&old.key)
                && !c.selecta_links.contains_key(&old.key)
            {
                list.key.clone_from(&old.key);
                reused = true;
                break;
            }
            n += 1;
            list.name = format!("{name} ({n})");
        }
        if !reused {
            list.key = format!("mine-{:016x}", rand::random::<u64>());
        }
        let result = json!({"key":list.key,"name":list.name,"existing":reused});
        let mut entries = self.lib.entries.write();
        let keep = updates.iter().any(|u| u.path().starts_with(staging.path()));
        let admitted = admit(c, &mut entries, updates)?;
        let mut added_labels = Vec::new();
        for (id, label) in labels {
            if (id.starts_with("ref:")
                || !Id::try_from(id.clone()).is_ok_and(|k| entries.contains_key(&k)))
                && let std::collections::hash_map::Entry::Vacant(slot) =
                    c.playlist_references.entry(id.clone())
            {
                slot.insert(label);
                added_labels.push(id);
            }
        }
        drop(entries);
        if !reused {
            c.private_lists.insert(list.key.clone());
            c.playlists.insert(0, list);
        }
        if let Err(err) = self.store_collection(&mut data) {
            let c = &mut data.catalog;
            if !reused {
                let inserted = c.playlists.remove(0);
                c.private_lists.remove(&inserted.key);
            }
            for id in added_labels {
                c.playlist_references.remove(&id);
            }
            let mut entries = self.lib.entries.write();
            admitted.undo(c, &mut entries);
            // An edit made during the save can keep its new track.
            if entries.values().any(|e| e.path.starts_with(staging.path())) {
                let _ = staging.keep();
            }
            return Err(err);
        }
        if keep {
            let _ = staging.keep();
        }
        drop(data);
        drop(serialize);
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.clear_previews();
        self.prepare_grids(admitted.ids());
        Ok(result)
    }
}
