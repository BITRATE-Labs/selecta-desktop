use super::*;
impl Desk {
    pub(in crate::desk) fn get_group_file(&self, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        self.services
            .download_group(v, &self.root.join("Selecta"), |row, temp| {
                self.mode.lock().session()?;
                let id = row.id;
                let path = row.path.clone();
                let _writer = self.files.lock();
                if self.lib.lookup(id).is_ok() {
                    return Ok(json!({"id":id,"added":false}));
                }
                // A crash after the atomic rename may have left an unindexed
                // file. Reuse only the exact edit and never overwrite a file.
                let created = if path.try_exists()? {
                    ensure!(
                        scan(&path)?.id == id,
                        "A different file occupies the local destination"
                    );
                    false
                } else {
                    temp.persist_noclobber(&path)
                        .context("Could not place the verified audio")?;
                    true
                };
                let mut data = self.data.lock();
                let added = data.catalog.private_tracks.insert(id.to_string());
                self.lib.entries.write().insert(id, row);
                if let Err(e) = self
                    .collection_bytes(&mut data)
                    .and_then(|bytes| self.store_collection(bytes))
                {
                    self.lib.entries.write().remove(&id);
                    if added {
                        data.catalog.private_tracks.remove(&id.to_string());
                    }
                    if created {
                        let _ = fs::remove_file(&path);
                    }
                    return Err(e);
                }
                self.generation.fetch_add(1, Ordering::Relaxed);
                Ok(json!({"id":id,"added":true}))
            })
    }
}
