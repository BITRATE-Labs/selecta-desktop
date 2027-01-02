//! Track notes, cue walks, playlists and analysis for the selected edit.
use super::*;

impl Desk {
    pub(super) fn markers(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        let core = &self.core;
        Ok(match cmd {
            "edit" => return self.regrid(v),
            "cues" if v["action"] == "phrases" => return self.regrid(v),
            "cues" => self.cues(v)?,
            "playlist" if v["action"] == "own" => {
                let rows: Vec<(String, HashMap<String, String>)> = field(v, "rows")?;
                let own =
                    |(id, label): &(String, _)| selecta_room::playlists::own(id, label, &core.lib);
                json!(rows.iter().map(own).collect::<Vec<_>>())
            }
            "playlist" => return self.playlist(v),
            "track_tags" => return self.track_tags(v),
            "analysis" if v["action"] == "pause_work" => {
                self.grids.lock().user_paused = field(v, "paused")?;
                Value::Null
            }
            "analysis" => self.analysis(v)?,
            "record_phrases" => return self.record_phrases(v),
            "cancel_grids" => {
                self.grids.lock().cancel();
                Value::Null
            }
            _ => bail!(LATER),
        })
    }

    fn track_tags(&mut self, v: &Value) -> Result<Value> {
        let change: catalog::tags::Change = serde_json::from_value(v.clone())?;
        let shelf = self.shelf.get_mut();
        for track in &change.tracks {
            let id = Id::try_from(track.key.clone()).context("Choose a local track")?;
            ensure!(
                !shelf.temporary.contains_key(&id),
                "Import a local copy before tagging this track"
            );
        }
        shelf.track_tags = shelf.track_tags.apply(change)?;
        let revision = shelf.track_tags.revision;
        self.changed();
        Ok(json!(revision))
    }

    fn record_phrases(&mut self, v: &Value) -> Result<Value> {
        let side = field::<usize>(v, "side")?;
        if let Some(lines) = catalog::PhraseLines::read(&self.core.prepared(side)?, v)? {
            self.phrase_lines[side] = lines;
        }
        Ok(Value::Null)
    }

    fn regrid(&mut self, v: &Value) -> Result<Value> {
        let core = &self.core;
        let edit = core.regrid(v)?;
        let id = edit.id;
        {
            let mut shelf = self.shelf.lock();
            let mut entries = core.lib.entries.write();
            let e = entries.get_mut(&id).context("Missing file")?;
            edit.apply(e, shelf.local.entry(id).or_default(), v);
        }
        self.timing_changed(id);
        Ok(Value::from(true))
    }

    fn playlist(&mut self, v: &Value) -> Result<Value> {
        let core = &self.core;
        use selecta_room::playlists::Edit;
        let edit: Edit = serde_json::from_value(v.clone())?;
        if self.shelf.get_mut().cloud.accepts(v, &edit) {
            let result = self.shelf.get_mut().cloud.edit(v, edit, &core.lib)?;
            self.generation += 1;
            return Ok(result);
        }
        let mut labels = match &edit {
            Edit::Create { labels, .. } | Edit::Insert { labels, .. } => labels.clone(),
            _ => Default::default(),
        };
        let shelf = self.shelf.get_mut();
        let key = edit.apply(
            &mut shelf.playlists,
            &[],
            &core.lib,
            format!("mine-{:016x}", rand::random::<u64>()),
        )?;
        // A rejected edit must never replace another playlist's track details.
        if !labels.is_empty()
            && let Some(list) = shelf.playlists.iter().find(|l| l.key == key)
        {
            for id in &list.ids {
                if let Some(details) = labels.remove(id) {
                    shelf.playlist_references.insert(id.clone(), details);
                }
            }
        }
        if matches!(v["action"].as_str(), Some("create" | "duplicate"))
            && !shelf.temporary.is_empty()
            && shelf.playlists.iter().any(|list| {
                list.key == key
                    && !list.ids.is_empty()
                    && list.ids.iter().all(|id| {
                        Id::try_from(id.clone()).is_ok_and(|id| shelf.temporary.contains_key(&id))
                    })
            })
        {
            shelf.temporary_lists.insert(key.clone());
        }
        self.changed();

        Ok(if v["action"] == "create" {
            json!({"created":key})
        } else {
            Value::Null
        })
    }

    fn track_note(&mut self, v: &Value) -> Result<Value> {
        let mut shelf = self.shelf.lock();
        let (id, text) = catalog::track_note(&shelf.notes, v)?;
        let notes = shelf.notes.entry(id.clone()).or_default();
        notes.track = text;
        if notes.is_empty() {
            shelf.notes.remove(&id);
        }
        drop(shelf);

        if let Ok(id) = Id::try_from(id) {
            self.row_changed(id);
        } else {
            self.changed();
        }
        Ok(Value::Null)
    }

    fn walk(&self, v: &Value, i: usize, d: &Deck) -> Result<Change> {
        catalog::check_walk(v, d)?;
        self.marker_change(i, d, field(v, "forward")?, v["hot_only"] == true)
    }

    pub(super) fn marker_change(
        &self,
        i: usize,
        d: &Deck,
        forward: bool,
        hot_only: bool,
    ) -> Result<Change> {
        let prefs = self.core.preferences.get();
        let shelf = self.shelf.lock();
        catalog::adjacent(
            &shelf.local,
            shelf.virtualdj.cues(d.id).iter(),
            i,
            d,
            forward,
            hot_only,
            catalog::Walk {
                stops: prefs.stops,
                cue: self.core.lib.loadable(d.id).ok().map(|e| e.marks.cue),
                phrase_call: prefs.phrase_call,
                notes: shelf.notes.get(&d.id.to_string()),
                phrases: Some(&self.phrase_lines[i]),
            },
        )
    }

    fn cues(&mut self, v: &Value) -> Result<Value> {
        if v["action"] == "note" {
            return self.track_note(v);
        }
        if v["library"] == true {
            return self.library_cues(v);
        }
        let i = field::<usize>(v, "side")?;
        let d = self.core.prepared(i)?;
        if v["action"] == "adjacent" {
            let next = self.walk(v, i, &d)?;
            self.core.control(self, next)?;
            return Ok(Value::Null);
        }
        Self::check_edit(v, &d)?;
        match v["action"].as_str() {
            Some("memory") => {
                let Shelf {
                    local, virtualdj, ..
                } = self.shelf.get_mut();
                catalog::memory_cue(local, virtualdj.cues(d.id), &d)?;
                self.timing_changed(d.id);
            }
            Some("put") => return self.apply_cues(v, &d),
            Some("go") => return self.go_to_cue(v, i, &d),
            _ => bail!("Unknown cue action"),
        }
        Ok(Value::Null)
    }

    fn go_to_cue(&mut self, v: &Value, i: usize, d: &Deck) -> Result<Value> {
        let key = v["key"].as_str().context("Cue not found")?;
        let jump = {
            let shelf = self.shelf.lock();
            catalog::cue_jump(&shelf.local, shelf.virtualdj.cues(d.id).iter(), i, d, key)?
        };
        self.core.control(self, jump)?;
        Ok(Value::Null)
    }

    fn library_cues(&mut self, v: &Value) -> Result<Value> {
        ensure!(v["action"] == "put", "Load this track to use deck controls");
        let (d, _) = self.core.library_editor(v)?;
        Self::check_edit(v, &d)?;
        self.apply_cues(v, &d)
    }

    fn check_edit(v: &Value, d: &Deck) -> Result<()> {
        let changed = if v["action"] == "memory" {
            "Track changed. Press again."
        } else {
            "The track changed. Reopen its cues"
        };
        ensure!(
            d.id == field::<Id>(v, "id")? && d.rev == field::<u64>(v, "rev")?,
            changed
        );
        Ok(())
    }

    fn apply_cues(&mut self, v: &Value, d: &Deck) -> Result<Value> {
        let shelf = self.shelf.get_mut();
        let Shelf {
            local,
            notes,
            virtualdj,
            ..
        } = shelf;
        let reply = catalog::Batch::prepare(local, notes, virtualdj.cues(d.id), d, v)?
            .apply(local, notes, d.id);
        shelf.follow();
        self.timing_changed(d.id);
        Ok(reply)
    }
    /// The desktop's `analysis` for a loaded edit. The page's Worker measured
    /// the clip when it decoded it, so nothing heavy runs here.
    fn analysis(&mut self, v: &Value) -> Result<Value> {
        let id: Id = field(v, "id")?;
        if v["library"] == true {
            let inputs = {
                let shelf = self.shelf.lock();
                catalog::PhraseInputs::new(shelf.local.get(&id), shelf.virtualdj.cues(id).iter())
            };
            return self.core.library_analysis(v, inputs);
        }
        let rev: u64 = field(v, "rev")?;
        let side: usize = field(v, "side")?;
        ensure!(side < DECKS, "Choose a deck");
        let Some((clip, marks)) = self.session(|session| {
            if !catalog::supplies_phrases(&session.status.lock(), side, id) {
                return None;
            }
            let live = session.live.lock();
            let deck = live.mix.board.decks[side];
            if deck.id != id || deck.rev != rev || !deck.ready() {
                return None;
            }
            let clip = live.mix.clips[side].as_ref()?;
            (clip.id == id && !clip.data.is_empty()).then(|| (clip.clone(), deck.marks))
        })?
        else {
            return Ok(Value::Null);
        };
        if let Some(request) = v.get("phrase_preview") {
            let inputs = {
                let shelf = self.shelf.lock();
                catalog::PhraseInputs::new(shelf.local.get(&id), shelf.virtualdj.cues(id).iter())
            };
            return catalog::preview_phrases(&clip, request, inputs);
        }
        let draft = self.core.lib.measure(&clip);
        if self.fill(id, draft.as_ref()) {
            self.timing_changed(id);
        }
        let (known, inputs) = {
            let shelf = self.shelf.lock();
            let local = shelf.local.get(&id);
            (
                catalog::on_grid(marks, &self.core.lib.lookup(id)?, local, false),
                catalog::PhraseInputs::new(local, shelf.virtualdj.cues(id).iter()),
            )
        };
        Ok(catalog::analysis(&clip, marks, known, draft, inputs))
    }
}
