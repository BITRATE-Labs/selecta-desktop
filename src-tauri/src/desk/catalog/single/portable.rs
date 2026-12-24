//! Package review is read-only. Extraction and verification happen before
//! taking the collection lock. A failed commit drops the temporary files.
use super::*;
use playlist_package::{Manifest, apply_analysis, extract, review};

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
        let mut updates = HashMap::new();
        let mut seen = BTreeSet::new();
        for (i, row) in manifest.rows.iter().enumerate() {
            if i % 32 == 0 {
                self.advance_import(i, manifest.rows.len())?;
            }
            if row.id.starts_with("ref:") || !seen.insert(&row.id) {
                continue;
            }
            let id = Id::try_from(row.id.clone())?;
            let current = self.lib.lookup(id).ok();
            let usable = current.as_ref().is_some_and(|e| e.path.is_file());
            let bundled = audio.remove(&id);
            let mut entry = match (usable, bundled) {
                (true, copy) => {
                    if let Some(copy) = copy {
                        fs::remove_file(copy.path)?;
                    }
                    if row.analysis.is_none() || self.data.lock().catalog.local.contains_key(&id) {
                        continue;
                    }
                    let mut existing = current.clone().unwrap();
                    apply_analysis(&mut existing, row)?;
                    existing
                }
                (false, Some(copy)) => copy,
                (false, None) => continue,
            };
            if let Some(old) = &current {
                // A repaired path must not replace local names or manual edits.
                entry.title.clone_from(&old.title);
                entry.artist.clone_from(&old.artist);
                if let Some(notes) = self.data.lock().catalog.local.get(&id) {
                    notes.apply(old, &mut entry);
                }
            }
            updates.insert(
                id,
                (
                    entry,
                    row.analysis.as_ref().map(|a| a.notes.clone()),
                    current,
                ),
            );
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
        for (id, (_, _, prior)) in &updates {
            ensure!(
                entries.get(id).map(|e| (&e.path, e.marks))
                    == prior.as_ref().map(|e| (&e.path, e.marks)),
                "Library changed. Review the package again."
            );
        }
        let mut added_notes = Vec::new();
        let mut offline = Vec::new();
        let mut keep = false;
        for (id, (entry, notes, _)) in &updates {
            keep |= entry.path.starts_with(staging.path());
            entries.insert(*id, entry.clone());
            if let Some(notes) = notes
                && let std::collections::hash_map::Entry::Vacant(slot) = c.local.entry(*id)
            {
                slot.insert(notes.clone());
                added_notes.push(*id);
            }
            if c.beatport.unavailable.remove(id) {
                offline.push(*id);
            }
        }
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
        if let Err(err) = self
            .collection_bytes(&mut data)
            .and_then(|bytes| self.store_collection(bytes))
        {
            let c = &mut data.catalog;
            if !reused {
                let inserted = c.playlists.remove(0);
                c.private_lists.remove(&inserted.key);
            }
            for id in added_labels {
                c.playlist_references.remove(&id);
            }
            for id in added_notes {
                c.local.remove(&id);
            }
            c.beatport.unavailable.extend(offline);
            let mut entries = self.lib.entries.write();
            for (id, (_, _, prior)) in updates {
                if let Some(old) = prior {
                    entries.insert(id, old);
                } else {
                    entries.remove(&id);
                }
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
        self.prepare_grids(updates.into_keys().collect());
        Ok(result)
    }
}
