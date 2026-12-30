//! Library commands, including their locks, privacy decisions and notifications.
use super::*;

impl Desk {
    pub(in crate::desk) fn library_request(&self, cmd: &str, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        match cmd {
            "xml" => return self.import_source(v),
            "cancel_xml" | "cancel_import" => self.importing.lock().cancel = true,
            "privacy" | "previews" => self.library_privacy(cmd, v)?,
            "playlist" => return self.playlist_command(v),
            "track_tags" => return self.change_track_tags(v),
            "alike" => {
                let found = self.alike(field(v, "id")?);
                return Ok(json!({"compared": found.is_some(), "tracks": found}));
            }
            "cues" => return self.cue_action(v),
            "pads" => self.jump_pads(v)?,
            "bank" | "pad" => self.pad_action(cmd, v)?,
            _ => bail!("Unknown library command"),
        }
        Ok(Value::Null)
    }

    fn pad_action(&self, cmd: &str, v: &Value) -> Result<()> {
        if cmd == "bank" {
            return self.bank(
                field(v, "side")?,
                field(v, "bank")?,
                field(v, "page").unwrap_or(0),
            );
        }
        self.core.pad_gesture(self, v)
    }

    fn change_track_tags(&self, v: &Value) -> Result<Value> {
        let change = serde_json::from_value(v.clone())?;
        let _write = self.files.lock();
        let mut data = self.data.lock();
        let next = data.catalog.track_tags.apply(change)?;
        let old = std::mem::replace(&mut data.catalog.track_tags, next);
        if let Err(error) = self.store_collection(&mut data) {
            data.catalog.track_tags = old;
            return Err(error);
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
        Ok(json!(data.catalog.track_tags.revision))
    }

    fn jump_pads(&self, v: &Value) -> Result<()> {
        let changed = {
            let mut data = self.data.lock();
            let before = data.catalog.jumps();
            let next = shared::jumps(v, before)?;
            [data.catalog.jumps, data.catalog.jumps2] = next;
            before != next
        };
        self.persist_library()?;
        if changed {
            self.preferences.touched("decks.jumpPads");
        }
        Ok(())
    }

    fn persist_library(&self) -> Result<()> {
        self.save()?;
        self.generation.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    fn library_privacy(&self, cmd: &str, v: &Value) -> Result<()> {
        if cmd == "privacy" && (v.get("action").is_some() || v.get("ids").is_some()) {
            self.unlock_playlist_tracks(v)?;
        } else if cmd == "privacy" && v["key"].is_string() {
            self.change_playlists(|c| c.privacy(v, &self.lib, &self.native.editions()))?;
        } else {
            self.track_privacy(cmd, v)?;
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.clear_previews();
        Ok(())
    }

    fn track_privacy(&self, cmd: &str, v: &Value) -> Result<()> {
        // Locking a track locks every copy of its sound, those not read
        // yet as soon as they are. Unlocking speaks for one file only.
        let track = (cmd == "privacy")
            .then(|| field::<Id>(v, "id").ok())
            .flatten();
        let copies = track
            .filter(|_| v["private"] == true)
            .map_or_else(Vec::new, |id| self.same_sound(id));
        if let Some(id) = track.filter(|_| v["private"] == false) {
            self.sounds.settle(&[id]);
            // The background reader tries again if this fails.
            let _ = self.sounds.save(&self.root);
        }
        let changed = self.change(|data| {
            let before = data.catalog.previews_off;
            if cmd == "privacy" {
                data.catalog
                    .privacy(v, &self.lib, &self.native.editions())?;
                for id in &copies {
                    data.catalog.lock_file(id.to_string(), LockSource::Copy);
                }
            } else {
                data.catalog.previews_off = !field::<bool>(v, "enabled")?;
            }
            Ok(before != data.catalog.previews_off)
        })?;
        if changed {
            self.preferences.touched("previews");
        }
        if let Some(id) = track.filter(|_| v["private"] == true) {
            self.compare_again(id);
            // The background reader tries again if this fails.
            let _ = self.sounds.save(&self.root);
        }
        Ok(())
    }

    fn playlist_command(&self, v: &Value) -> Result<Value> {
        if matches!(
            v["action"].as_str(),
            Some("folder_new" | "folder_name" | "folder_delete")
        ) {
            let _files = self.files.lock();
            let mut data = self.data.lock();
            data.catalog.settle()?;
            let key = data.catalog.edit_folder(v)?;
            self.save_soon();
            return Ok(json!({"created":key}));
        }
        if v["action"] == "additions" {
            return self.edit_additions(v);
        }
        if v["action"] == "own" {
            return self.own_rows(v);
        }
        if v["action"] == "duplicate" && v["epoch"].as_u64().is_some_and(|epoch| epoch > 0) {
            return self.copy_playlist(v);
        }
        let key = self.change_playlists(|c| c.list(v, &self.lib, None))?;
        // A new external label can add a song to the library or change its
        // presentation in another playlist. Undo can also restore notes
        // that aren't in the window anymore. Reload those from the shelf.
        let local = match v["action"].as_str() {
            Some("create" | "insert") => v["labels"].as_object().is_none_or(|m| m.is_empty()),
            Some("restore") => v["notes"].as_object().is_none_or(|m| m.is_empty()),
            Some(
                "place" | "move" | "include" | "exclude" | "remove_at" | "remove_rows" | "replace"
                | "rename",
            ) => true,
            _ => false,
        };
        if local {
            let mut last = self.last_placement.lock();
            let generation = self.generation.fetch_add(1, Ordering::Release) + 1;
            *last = Some(Placement {
                generation,
                key: key.clone(),
                created: v["action"] == "create",
            });
        } else {
            self.generation.fetch_add(1, Ordering::Relaxed);
        }
        self.clear_previews();
        if v["action"] == "create" {
            return Ok(json!({"created": key}));
        }
        Ok(Value::Null)
    }

    fn own_rows(&self, v: &Value) -> Result<Value> {
        let mut rows: Vec<(String, HashMap<String, String>)> = field(v, "rows")?;
        self.name_copies(&mut rows);
        let data = self.data.lock();
        let own = |(id, label): &(String, _)| {
            let own = selecta_room::playlists::own(id, label, &self.lib)?;
            let own = sounds::current(data.catalog.replaced(), own);
            // On a drive that isn't connected, or deleted.
            let offline = &data.catalog.beatport.unavailable;
            (!offline.contains(&own)).then_some(own)
        };
        Ok(json!(rows.iter().map(own).collect::<Vec<_>>()))
    }

    fn cue_action(&self, v: &Value) -> Result<Value> {
        if v["action"] == "note" {
            return self.cue_note(v);
        }
        if v["library"] == true {
            ensure!(
                matches!(v["action"].as_str(), Some("put" | "phrases" | "originals")),
                "Load this track to use deck controls"
            );
            let (d, _) = self.library_editor(v)?;
            return self.edit_cues(0, &d, v);
        }
        let i = field::<usize>(v, "side")?;
        if v["action"] == "memory" {
            self.remember_beat(i, field(v, "id")?, field(v, "rev")?)?;
            return Ok(Value::Null);
        }
        let d = self.prepared(i)?;
        if v["action"] == "adjacent" {
            shared::check_walk(v, &d)?;
            self.walk(i, &d, field(v, "forward")?, v["hot_only"] == true)?;
            return Ok(Value::Null);
        }
        self.edit_cues(i, &d, v)
    }

    fn cue_note(&self, v: &Value) -> Result<Value> {
        if v.get("list").is_some() {
            let _files = self.files.lock();
            let mut data = self.data.lock();
            data.catalog.settle()?;
            data.catalog.row_note(v, &self.native)?;
        } else {
            self.data.lock().catalog.track_note(v)?;
        }
        self.save_soon();
        Ok(Value::Null)
    }

    fn edit_cues(&self, i: usize, d: &Deck, v: &Value) -> Result<Value> {
        ensure!(
            d.id == field::<Id>(v, "id")? && d.rev == field::<u64>(v, "rev")?,
            "The track changed. Reopen its cues"
        );
        match v["action"].as_str() {
            Some("originals") => return Ok(self.data.lock().catalog.originals(d)),
            Some("phrases") => self.edit(v)?,
            Some("put") => {
                let mut data = self.data.lock();
                let reply = data.catalog.put(d, v)?;
                self.follow_samples(&mut data);
                drop(data);
                self.save_soon();
                return Ok(reply);
            }
            Some("go") => {
                let key = v["key"].as_str().context("Cue not found")?;
                let data = self.data.lock();
                let cat = &data.catalog;
                let imported = cat.deck_imports(d, &self.phrase_lines.lock()[i]);
                let jump = shared::cue_jump(&cat.local, imported.iter(), i, d, key)?;
                drop(data);
                self.control(jump)?;
            }
            _ => bail!("Unknown cue action"),
        }
        Ok(Value::Null)
    }
}
