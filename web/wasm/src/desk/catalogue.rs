//! Song sources, temporary permissions and the catalogue saved by the page.
use super::*;

impl Shelf {
    pub(super) fn index_versions(&mut self, entries: &HashMap<Id, Entry>) {
        for row in entries.values() {
            self.index_row(row);
        }
        for (&id, others) in &self.copies {
            for path in others {
                self.versions.entry(path.clone()).or_default().push(id);
            }
        }
    }

    pub(super) fn index_row(&mut self, row: &Entry) {
        let versions = self.versions.entry(row.path.clone()).or_default();
        if !versions.contains(&row.id) {
            versions.push(row.id);
        }
    }

    fn withdraw(&mut self, entries: &mut HashMap<Id, Entry>, id: Id) {
        if let Some(row) = entries.remove(&id)
            && let Some(versions) = self.versions.get_mut(&row.path)
        {
            versions.retain(|&known| known != id);
            if versions.is_empty() {
                self.versions.remove(&row.path);
            }
        }
    }

    fn admit_source(
        &mut self,
        entries: &mut HashMap<Id, Entry>,
        row: &Entry,
        source: Option<Temporary>,
    ) -> bool {
        let id = row.id;
        if let Some(source) = source {
            // A matching file on disk keeps its path and permissions.
            if entries.contains_key(&id) {
                if source == Temporary::Vault
                    && let Some(known) = self.temporary.get_mut(&id)
                {
                    *known = Temporary::Vault;
                }
                return false;
            }
            self.unlocked.remove(&id);
            self.temporary.insert(id, source);
        } else if self.temporary.remove(&id).is_some() {
            self.withdraw(entries, id);
        } else if let Some(old) = entries.get(&id).filter(|old| old.path != row.path) {
            self.copies.entry(id).or_default().insert(old.path.clone());
        }
        self.index_row(row);
        true
    }

    /// Keep temporary edits on the live desk, including cuts, cues and
    /// permissions. A later sign-in must not inherit them via IndexedDB.
    fn for_storage(&self) -> Self {
        let mut copy = Self {
            cloud: Default::default(),
            virtualdj: Default::default(),
            samples: std::array::from_fn(|i| {
                let saved = &self.samples[i].as_ref()?.saved;
                Some(sampler::Pad::pending(saved.clone()))
            }),
            entries: vec![],
            temporary: self.temporary.clone(),
            temporary_lists: self.temporary_lists.clone(),
            local: self.local.clone(),
            track_tags: self.track_tags.clone(),
            notes: self.notes.clone(),
            playlists: self.playlists.clone(),
            playlist_references: self.playlist_references.clone(),
            retired_pairs: self.retired_pairs.clone(),
            jumps: self.jumps,
            jumps2: self.jumps2,
            private: self.private.clone(),
            unlocked: self.unlocked.clone(),
            copies: self.copies.clone(),
            versions: HashMap::new(),
            previews_off: self.previews_off,
        };
        copy.forget(&self.temporary.keys().copied().collect());
        copy
    }

    /// Forget the work of one visit before another one can select the same
    /// file. Keep the temporary flag until a real local import, so a playing
    /// deck still stays private and cannot write edits to disk.
    fn forget(&mut self, ids: &HashSet<Id>) {
        for id in ids {
            self.local.remove(id);
            self.private.remove(id);
            self.unlocked.remove(id);
            self.copies.remove(id);
            self.notes.remove(&id.to_string());
            self.track_tags.assigned.remove(&id.to_string());
            self.playlist_references.remove(&id.to_string());
        }
        for pad in &mut self.samples {
            if pad
                .as_ref()
                .is_some_and(|p| ids.contains(&p.saved.cut.source))
            {
                *pad = None;
            }
        }
        self.retired_pairs
            .retain(|link| !link.ids.iter().any(|id| ids.contains(id)));
        let hidden: HashSet<String> = ids.iter().map(ToString::to_string).collect();
        for list in &mut self.playlists {
            if list.ids.iter().any(|id| hidden.contains(id)) {
                // Keep each surviving row's identity, including repeated edits.
                list.number_rows();
                (list.ids, list.rows) = std::mem::take(&mut list.ids)
                    .into_iter()
                    .zip(std::mem::take(&mut list.rows))
                    .filter(|(id, _)| !hidden.contains(id))
                    .unzip();
            }
        }
        self.playlists
            .retain(|list| !list.ids.is_empty() || !self.temporary_lists.contains(&list.key));
    }

    /// A mark names one exact file. It also covers every path that file was
    /// seen at, so a tag edit can't lift it, and so on for later versions.
    /// Every question about privacy comes here.
    pub(super) fn hidden(&self, lib: &Library) -> HashSet<Id> {
        let mut ids = self.private.clone();
        ids.extend(
            self.temporary
                .keys()
                .filter(|id| !self.unlocked.contains(*id)),
        );
        if ids.is_empty() {
            return ids;
        }
        let entries = lib.entries.read();
        let places = |id: &Id| {
            let now = entries.get(id).map(|e| e.path.as_path());
            let others = self.copies.get(id).into_iter().flatten();
            now.into_iter().chain(others.map(|p| p.as_path()))
        };
        // Follow only files linked by a path that has become private.
        let mut seen = HashSet::new();
        let mut pending: Vec<_> = ids.iter().copied().collect();
        while let Some(id) = pending.pop() {
            for path in places(&id).filter(|path| seen.insert(*path)) {
                for &other in self.versions.get(path).into_iter().flatten() {
                    if !self.unlocked.contains(&other) && ids.insert(other) {
                        pending.push(other);
                    }
                }
            }
        }
        drop(entries);
        ids
    }
    pub(super) fn protected(&self, lib: &Library, id: Id) -> bool {
        self.hidden(lib).contains(&id)
    }
    /// May the room preview this edit without asking?
    pub(super) fn automatic(&self, lib: &Library, id: Id) -> bool {
        !self.previews_off && !self.protected(lib, id)
    }
}

impl Desk {
    pub(super) fn files(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        let core = &self.core;
        Ok(match cmd {
            "library" => self.collection(v),
            "add_rows" => return self.add_rows(v),
            "desktop_closed" => return self.desktop_closed(v),
            "importing" => {
                self.importing = v["state"].clone();
                Value::Null
            }
            "grid_next" => json!(self.grids.lock().up_next()),
            "grid_done" => return self.grid_done(v),
            "row" => json!(core.lib.lookup(field(v, "id")?)?),
            "borrowed_row" => json!(
                core.lib
                    .borrowed_entry(field(v, "side")?, field(v, "id")?)
                    .context("Choose this track again.")?
            ),
            "borrowed_discard" => {
                core.lib.discard_borrowed(field(v, "id")?);
                Value::Null
            }
            "demos" => {
                self.demos(field(v, "rows")?);
                Value::Null
            }
            "wanted" => json!(self.sample_wanted()?),
            "refuse" => return self.refuse(v),
            _ => bail!(LATER),
        })
    }

    fn refuse(&self, v: &Value) -> Result<Value> {
        let id = field(v, "id")?;
        let why = field(v, "error")?;
        self.restore_samples(id, None);
        self.session(|s| s.refuse(id, why))?;
        Ok(Value::Null)
    }

    fn desktop_closed(&mut self, v: &Value) -> Result<Value> {
        // A loaded deck owns its clip. Withdraw the source without
        // ejecting it or making its edits eligible for storage.
        let mut ids: HashSet<Id> = field(v, "ids")?;
        let source = if v["vault"] == true {
            Temporary::Vault
        } else {
            Temporary::Desktop
        };
        ids.retain(|id| self.shelf.get_mut().temporary.get(id) == Some(&source));
        if ids.is_empty() {
            return Ok(Value::Null);
        }
        {
            let mut rows = self.core.lib.entries.write();
            for &id in &ids {
                self.displayed.changed(id);
                self.shelf.get_mut().withdraw(&mut rows, id);
                self.play_counts.remove(&id);
            }
        }
        self.recent.retain(|(id, _)| !ids.contains(id));
        self.shelf.get_mut().forget(&ids);
        if self
            .sample_source
            .as_ref()
            .is_some_and(|clip| ids.contains(&clip.id))
        {
            self.sample_command("sample_stop", &json!({"close":true}))?;
        }
        self.clear_previews();
        self.generation += 1;
        Ok(Value::Null)
    }

    /// Scanned files from the page join the library.
    pub(super) fn add_rows(&mut self, v: &Value) -> Result<Value> {
        let rows: Vec<Entry> = field(v, "rows")?;
        let source = if v["vault"] == true {
            Some(Temporary::Vault)
        } else if v["desktop"] == true {
            Some(Temporary::Desktop)
        } else {
            None
        };
        let count = rows.len();
        let mut new = 0;
        {
            let shelf = self.shelf.get_mut();
            let mut entries = self.core.lib.entries.write();
            let mut selected = Vec::new();
            for row in rows {
                let id = row.id;
                if source == Some(Temporary::Vault) && v["index"] == true {
                    shelf.cloud.include(id, !entries.contains_key(&id));
                }
                if !shelf.admit_source(&mut entries, &row, source) {
                    continue;
                }
                self.displayed.changed(id);
                if catalog::admit(&mut entries, row) {
                    new += 1;
                }
                if source.is_some() {
                    selected.push(id);
                }
            }
            let missing = |e: &Entry| grids::wanted(e, shelf.local.get(&e.id))[0];
            // Opening a personal file should not enqueue a scan of every
            // unrelated local folder. A normal local import still does.
            if source.is_some() {
                selected.retain(|id| entries.get(id).is_some_and(missing));
            } else {
                selected.extend(entries.values().filter(|e| missing(e)).map(|e| e.id));
            }
            selected.retain(|id| !shelf.cloud.waiting(id));
            self.grids.lock().add(selected);
        }
        if source.is_none() {
            self.changed();
        } else if new != 0 {
            self.generation += 1;
        }
        Ok(json!({"count": count, "new": new}))
    }

    /// What the page's Worker measured, for the track `grid_next` named.
    pub(super) fn grid_done(&mut self, v: &Value) -> Result<Value> {
        let id: Id = field(v, "id")?;
        let range = self.core.preferences.get().analysis_bpm;
        let measured = field::<Option<rhythm::Analysis>>(v, "analysis")
            .ok()
            .flatten()
            .and_then(|a| range.measured(a));
        // Without `analysis` the file could not be read this time.
        let changed = self.grids.lock().done(id)
            && v.get("analysis").is_some()
            && self.fill(id, measured.as_ref());
        if changed {
            self.row_changed(id);
        }
        Ok(Value::Null)
    }
    pub(super) fn fill(&self, id: Id, measured: Option<&rhythm::Measured>) -> bool {
        let shelf = self.shelf.lock();
        let mut entries = self.core.lib.entries.write();
        entries
            .get_mut(&id)
            .is_some_and(|e| grids::fill(e, shelf.local.get(&id), measured, None))
    }

    pub(super) fn collection(&mut self, request: &Value) -> Value {
        let core = &self.core;
        let shelf = self.shelf.lock();
        let mut hidden = shelf.hidden(&core.lib);
        {
            let entries = core.lib.entries.read();
            hidden.retain(|id| entries.contains_key(id));
        }
        let mut view = json!({
            "demos": core.demo_ids,
            "practice": [],
            "root": "",
            "qa": "",
            "generation": self.generation,
            "totals": self.play_counts,
            "catalog": {"local": shelf.local, "track_tags": shelf.track_tags, "playlists": shelf.playlists,
                "playlist_references": shelf.playlist_references, "jumps": shelf.jumps, "jumps2": shelf.jumps2,
                "private_tracks": hidden, "previews_off": shelf.previews_off},
            "discovery": {"installed": false, "files": [], "personal": false},
        });
        shelf.cloud.include_playlists(&mut view["catalog"]);
        if !shelf.notes.is_empty() {
            view["catalog"]["notes"] = json!(shelf.notes);
        }
        self.displayed
            .include(&core.lib, self.generation, request, &mut view);
        view
    }

    /// Saved state for the page to keep: 1 settings, 2 edited demo rows,
    /// 3 the catalogue.
    pub fn store(&mut self) -> Option<(i32, Vec<u8>)> {
        if let Some(s) = self.saved.0.lock().take() {
            self.speakers.set(
                self.listener_volume
                    .unwrap_or_else(|| self.core.preferences.get().speakers),
            );
            return Some((1, serde_json::to_vec(&s).ok()?));
        }
        if std::mem::take(&mut self.edited) {
            let rows: Vec<Entry> = self
                .core
                .demo_ids
                .iter()
                .filter_map(|id| self.core.lib.lookup(*id).ok())
                .collect();
            return Some((2, serde_json::to_vec(&rows).ok()?));
        }
        if self.dirty.take() {
            // ponytail: the whole catalogue as one JSON value on the audio
            // thread; a few thousand rows is tens of milliseconds. Save rows
            // apart from notes, or from a Worker, when libraries get large.
            let mut live = self.shelf.lock();
            let mut rows = self.core.lib.list();
            for row in &mut rows {
                live.virtualdj.restore(row, live.local.get(&row.id));
            }
            let mut local = (!live.temporary.is_empty()).then(|| live.for_storage());
            let shelf = local.as_mut().unwrap_or(&mut live);
            shelf.entries = rows
                .into_iter()
                .filter(|e| {
                    !self.core.demo_ids.contains(&e.id) && !shelf.temporary.contains_key(&e.id)
                })
                .collect();
            let bytes = serde_json::to_vec(&*shelf).ok();
            shelf.entries.clear();
            return Some((3, bytes?));
        }
        None
    }
}
