//! Remove explicit file locks for one reviewed selection. Playlist locks,
//! provider references and other versions of these files are out of scope.
use super::*;

impl Catalog {
    fn checked_tracks(&self, v: &Value, lib: &Library) -> Result<Vec<Id>> {
        let key = v["key"].as_str().context("Choose a playlist")?;
        let list = self
            .lists()
            .find(|l| l.key == key)
            .context("Playlist no longer available")?;
        ensure!(!self.is_private(key), "Remove the playlist lock first");
        let inserted = self
            .added_tracks()
            .filter(|(k, _)| *k == key)
            .map(|(_, id)| id.to_string());
        let ids = shared::confirmed_unlock(v, list.ids.iter().cloned().chain(inserted))?;
        let locked_lists = self
            .lists()
            .filter(|l| self.is_private(&l.key))
            .flat_map(|l| l.ids.iter().cloned())
            .chain(
                self.added_tracks()
                    .filter(|(key, _)| self.is_private(key))
                    .map(|(_, id)| id.to_string()),
            )
            .collect::<HashSet<_>>();
        let entries = lib.entries.read();
        for id in &ids {
            let name = id.to_string();
            let cause = self.private_from.get(&name);
            ensure!(
                entries.contains_key(id)
                    && (self.private_tracks.contains(&name) || cause.is_some())
                    && !locked_lists.contains(&name)
                    && !cause.is_some_and(|c| self.is_private(c) || locked_lists.contains(c)),
                "Track locks changed. Review the playlist again."
            );
        }
        Ok(ids)
    }

    fn unlock_files(&mut self, ids: &[Id]) {
        for id in ids {
            let exact = id.to_string();
            self.unlock_file(&exact);
            // This file may also be covered by an older version on the
            // same path. Leave that older mark in place for its other copies.
            self.unlocked_tracks.insert(exact);
        }
    }
}

impl Desk {
    pub(super) fn unlock_playlist_tracks(&self, v: &Value) -> Result<()> {
        let _writer = self.files.lock();
        let mut data = self.data.lock();
        let c = &mut data.catalog;
        let before = c.settle()?;
        let ids = match c.checked_tracks(v, &self.lib) {
            Ok(ids) => ids,
            Err(error) => {
                before.put_back(c);
                return Err(error);
            }
        };
        let locked = c.private_tracks.clone();
        let sources = c.lock_sources.clone();
        let unlocked = c.unlocked_tracks.clone();
        c.unlock_files(&ids);
        if let Err(error) = self.store_collection(&mut data) {
            let c = &mut data.catalog;
            c.private_tracks = locked;
            c.lock_sources = sources;
            c.unlocked_tracks = unlocked;
            before.put_back(c);
            self.settle_privacy(&mut data);
            return Err(error);
        }
        drop(data);
        self.sounds.settle(&ids);
        let _ = self.sounds.save(&self.root);
        Ok(())
    }
}
