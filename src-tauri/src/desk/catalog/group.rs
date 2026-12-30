use super::*;
impl Desk {
    pub(in crate::desk) fn get_group_file(&self, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        self.services
            .download_group(v, &self.root.join("Selecta"), |row, temp| {
                self.place(row, temp, None, true)
            })
    }
    /// Move one verified download into the library. A track whose file went
    /// missing gets its file back and keeps everything else.
    pub(super) fn place(
        &self,
        row: Entry,
        temp: tempfile::NamedTempFile,
        notes: Option<shared::Edits>,
        private: bool,
    ) -> Result<Value> {
        self.mode.lock().session()?;
        let id = row.id;
        let path = row.path.clone();
        let _writer = self.files.lock();
        let prior = self.lib.lookup(id).ok();
        let Some(row) = local_entry(row, prior.as_ref()) else {
            return Ok(json!({"id":id,"added":false}));
        };
        let created = place_audio(temp, &path, id)?;
        let fresh = prior.is_none();
        if let Err(error) = self.record_download(row, prior, notes, private) {
            // A mark set during the write keeps the new row and its file.
            let kept = fresh && self.lib.lookup(id).is_ok_and(|now| now.path == path);
            if created && !kept {
                let _ = fs::remove_file(&path);
            }
            return Err(error);
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.clear_previews();
        Ok(json!({"id":id,"added":true}))
    }
    /// A restored path keeps all of the DJ's edits. For a new recording the
    /// same undo as a playlist import preserves changes made during the save.
    fn record_download(
        &self,
        row: Entry,
        prior: Option<Entry>,
        notes: Option<shared::Edits>,
        private: bool,
    ) -> Result<()> {
        let mut data = self.data.lock();
        let id = row.id;
        let fresh = prior.is_none();
        let notes = notes.filter(|_| fresh && !data.catalog.local.contains_key(&id));
        let update = track_import::Update::download(row, prior, notes);
        let admitted = track_import::admit(
            &mut data.catalog,
            &mut self.lib.entries.write(),
            vec![update],
        )?;
        let marked =
            private && fresh && data.catalog.lock_file(id.to_string(), LockSource::Download);
        if let Err(error) = self.store_collection(&mut data) {
            {
                let mut entries = self.lib.entries.write();
                admitted.undo(&mut data.catalog, &mut entries);
                if marked && !entries.contains_key(&id) {
                    data.catalog.unlock_file(&id.to_string());
                }
            }
            self.settle_privacy(&mut data);
            return Err(error);
        }
        Ok(())
    }
}

// A download can repair a missing file, but never replace an available
// one or overwrite local edits when the file returns.
fn local_entry(incoming: Entry, prior: Option<&Entry>) -> Option<Entry> {
    let Some(old) = prior else {
        return Some(incoming);
    };
    (!old.path.is_file()).then(|| Entry {
        path: incoming.path,
        ..old.clone()
    })
}

// A crash after the atomic rename may have left an unindexed file.
// Only a file we placed ourselves may be removed on a failed save.
fn place_audio(temp: tempfile::NamedTempFile, path: &Path, id: Id) -> Result<bool> {
    if path.try_exists()? {
        ensure!(
            scan(path)?.id == id,
            "A different file occupies the local destination"
        );
        return Ok(false);
    }
    temp.persist_noclobber(path)
        .context("Could not place the verified audio")?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::{NamedTempFile, TempDir};

    fn download() -> Result<(TempDir, Arc<Desk>, Entry, NamedTempFile)> {
        let root = tempfile::tempdir()?;
        let desk = Desk::open(
            root.path().join("Data"),
            root.path().into(),
            "auto-download".into(),
            true,
        )?;
        let temp = tempfile::Builder::new()
            .suffix(".wav")
            .tempfile_in(root.path())?;
        crate::services::fake::song(temp.path(), 1, 77);
        let mut row = scan(temp.path())?;
        row.path = root.path().join("Tone.wav");
        fs::create_dir(desk.root.join("collection.tmp"))?;
        Ok((root, desk, row, temp))
    }

    #[test]
    fn a_failed_download_removes_only_its_own_copy() -> Result<()> {
        let (_root, desk, row, temp) = download()?;
        let id = row.id;
        desk.data.lock().catalog.beatport.unavailable.insert(id);
        let attempt = |temp| desk.place(row.clone(), temp, Some(shared::Edits::default()), true);
        assert!(attempt(temp).is_err());
        assert!(!row.path.exists());
        assert!(desk.lib.lookup(id).is_err());
        {
            let data = desk.data.lock();
            assert!(data.catalog.beatport.unavailable.contains(&id));
            assert!(!data.catalog.local.contains_key(&id));
            assert!(!data.catalog.protected(id));
        }
        // Neither a matching file left by an earlier run nor a different
        // recording at the same destination belongs to this attempt.
        for seed in [77, 78] {
            crate::services::fake::song(&row.path, 1, seed);
            let before = fs::read(&row.path)?;
            let result = attempt(NamedTempFile::new_in(desk.root.as_path())?);
            assert!(result.is_err());
            assert_eq!(fs::read(&row.path)?, before);
        }
        Ok(())
    }

    #[test]
    fn restoring_a_missing_file_keeps_edits_made_during_a_failed_save() -> Result<()> {
        let (_root, desk, row, temp) = download()?;
        let id = row.id;
        let expected = row.path.with_file_name("Earlier.wav");
        desk.lib.entries.write().insert(
            id,
            Entry {
                path: expected.clone(),
                ..row.clone()
            },
        );
        let path = row.path.clone();
        edit_during_save(&desk, row, temp)?;
        let kept = desk.lib.lookup(id)?;
        assert_eq!(kept.path, expected);
        assert!(!path.exists());
        assert!(kept.has_grid);
        assert_eq!(kept.marks.grid, 13750.);
        assert!(desk.data.lock().catalog.local[&id].manual);
        Ok(())
    }

    #[test]
    fn a_new_track_edited_during_a_failed_save_keeps_its_copy_and_private_mark() -> Result<()> {
        let (_root, desk, row, temp) = download()?;
        let id = row.id;
        let path = row.path.clone();
        edit_during_save(&desk, row, temp)?;
        assert!(path.is_file());
        assert_eq!(desk.lib.lookup(id)?.marks.grid, 13750.);
        {
            let data = desk.data.lock();
            assert!(data.catalog.protected(id));
            assert!(data.catalog.local[&id].manual);
        }
        fs::remove_dir(desk.root.join("collection.tmp"))?;
        desk.flush_library()?;
        let saved: Data = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
        assert!(saved.catalog.protected(id));
        assert!(saved.catalog.local[&id].manual);
        Ok(())
    }

    fn edit_during_save(desk: &Arc<Desk>, row: Entry, temp: NamedTempFile) -> Result<()> {
        let id = row.id;
        let disk = desk.disk.lock();
        let worker = desk.clone();
        let path = row.path.clone();
        let save =
            thread::spawn(move || worker.place(row, temp, Some(shared::Edits::default()), true));
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !desk.lib.lookup(id).is_ok_and(|entry| entry.path == path) {
            ensure!(std::time::Instant::now() < until, "Download did not start");
            thread::yield_now();
        }
        // The controller can still edit the row while the disk is busy.
        {
            let mut data = desk.data.lock();
            data.catalog.local.entry(id).or_default().manual = true;
            let mut entries = desk.lib.entries.write();
            let entry = entries.get_mut(&id).unwrap();
            entry.marks.grid = 13750.;
            entry.has_grid = true;
            desk.save_soon();
        }
        drop(disk);
        assert!(save.join().unwrap().is_err());
        Ok(())
    }
}
