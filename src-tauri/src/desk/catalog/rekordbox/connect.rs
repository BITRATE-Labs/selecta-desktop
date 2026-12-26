use super::*;
use std::io::Write;
fn stage_cache(root: &Path, key: &str, bytes: &[u8]) -> Result<tempfile::NamedTempFile> {
    let mut temp = tempfile::NamedTempFile::new_in(root)?;
    temp.write_all(key.as_bytes())?;
    temp.write_all(bytes)?;
    temp.flush()?;
    Ok(temp)
}
fn cached(
    root: &Path,
    key: &str,
    progress: impl FnMut(usize, usize) -> Result<()>,
) -> Option<Index> {
    let bytes = fs::read(root.join("Rekordbox.index")).ok()?;
    snapshot::index_from(bytes.strip_prefix(key.as_bytes())?, progress).ok()
}
impl Desk {
    fn default_database(&self) -> Option<PathBuf> {
        if self.qa.is_empty() && !self.root.join(".isolated").exists() {
            snapshot::standard()
        } else {
            let file = self.root.join("Imports/master.db");
            file.is_file().then_some(file)
        }
    }
    pub(in crate::desk) fn read_native(&self, method: &str, _v: &Value) -> Result<Value> {
        if matches!(method, "pause" | "resume") {
            self.change(|data| {
                data.catalog.source_paused = method == "pause";
                Ok(())
            })?;
            self.generation.fetch_add(1, Ordering::Relaxed);
            return Ok(Value::Null);
        }
        let (paused, prior) = {
            let data = self.data.lock();
            let cat = &data.catalog;
            if method == "connect" && cat.linked.as_ref().is_some_and(|l| !l.native) {
                return Ok(Value::Null);
            }
            (
                cat.source_paused,
                cat.linked
                    .as_ref()
                    .filter(|l| l.native)
                    .map(|l| (l.file.clone(), l.stamp.clone())),
            )
        };
        let earlier = self.native.state.lock().clone();
        if method == "connect" && paused && earlier.is_some() {
            return Ok(Value::Null);
        }
        let (file, old_stamp) = if method == "database" {
            let selected = if self.qa.is_empty() {
                rfd::FileDialog::new()
                    .set_title("Choose a local Rekordbox library")
                    .add_filter("Rekordbox library", &["db"])
                    .pick_file()
            } else {
                Some(self.root.join("Imports/custom.db"))
            };
            let Some(selected) = selected else {
                return Ok(Value::Null);
            };
            (selected, None)
        } else if let Some((file, stamp)) = prior.filter(|_| method != "native") {
            (file, Some(stamp))
        } else {
            (
                self.default_database().context(
                    "No local Rekordbox database found. Choose a library or an XML export.",
                )?,
                None,
            )
        };
        ensure!(
            file.is_absolute() && !file.to_string_lossy().starts_with(r"\\"),
            "Choose a local database file"
        );
        let stamp = snapshot::fingerprint(&file);
        let offline = stamp.is_err();
        let only_cache = method == "rebind" || (method == "connect" && (paused || offline));
        let mut key = if only_cache {
            old_stamp
                .clone()
                .context("Rekordbox is currently unavailable")?
        } else {
            stamp?
        };
        if method == "connect"
            && earlier
                .as_ref()
                .is_some_and(|e| e.stamp == key && e.file == file)
        {
            return Ok(Value::Null);
        }
        self.import_job(false, || {
            let progress = |i, n| self.advance_import(i, n);
            let hit = if matches!(method,"connect"|"rebind") && old_stamp.as_deref() == Some(&key) {
                cached(&self.root, &key, progress)
            } else {
                None
            };
            let (mut index, staged) = if let Some(index) = hit {
                (index, None)
            } else {
                ensure!(!only_cache, "The saved library is unavailable. Reconnect the drive to refresh.");
                match snapshot::read(&self.app_dir, &self.root, &file, &key, !self.qa.is_empty(), progress) {
                    Ok((index, raw)) => (index, Some(stage_cache(&self.root, &key, &raw)?)),
                    Err(err) => {
                        // The source may be saving or mid-update on startup.
                        // A prior snapshot is only valid for its own source.
                        progress(0, 0)?;
                        let Some(previous) = old_stamp.filter(|_| method == "connect" && earlier.is_none()) else {
                            return Err(err);
                        };
                        let Some(index) = cached(&self.root, &previous, progress) else {
                            return Err(err);
                        };
                        key = previous;
                        self.warn("Opened the last saved library. Refresh when the source is ready.".into());
                        (index, None)
                    }
                }
            };
            let dropped = exchange::leftovers::drop_from(&mut index.items, &mut index.lists);
            let references = exchange::beatport::matching::References::from_items(&index.items);
            let choices=self.data.lock().catalog.beatport.clone();
            index.provider_grids=exchange::beatport::project(&mut index.items,&mut index.lists,&choices,&self.lib.list(),true);
            let missing = index.items.values().filter(|i| !i.issue.is_empty()).count();
            let report = json!({"items":index.items.len(),"lists":index.lists.len(),"missing":missing,"skipped":index.skipped_refs});
            // Transfer the index over the WebView bridge once per edition.
            // A multi-megabyte uncompressed response can delay cursor reads.
            let buffer=compressed(&index)?;
            progress(1, 1)?;
            let edition = Arc::new(Edition {
                epoch: self.native.next.fetch_add(1, Ordering::Relaxed) + 1,
                reader: Reader::Rekordbox, index, references, file, stamp: key, missing, dropped, buffer,
                known: Default::default(),
            });
            self.install_index(edition, matches!(method, "database" | "native"))?;
            // A cancelled or rejected refresh must leave the last offline copy intact.
            if let Some(cache) = staged
                && cache.persist(self.root.join("Rekordbox.index")).is_err()
            {
                self.warn("Library opened. Could not save an offline copy. Check free space and refresh.".into());
            }
            Ok(report)
        })
    }
    pub(super) fn install_index(&self, edition: Arc<Edition>, explicit: bool) -> Result<()> {
        let _select = self.native.resolving.lock();
        let mut bindings = edition.bindings(&self.data.lock().catalog);
        let mut entries = vec![];
        bindings.retain(|k, b| {
            let Some(item) = edition.index.items.get(k) else {
                return false;
            };
            let Ok(mut row) = self.lib.lookup(b.id) else {
                return false;
            };
            if !item.issue.is_empty()
                || exchange::beatport::check(item, &row).is_err()
                || item.fields.get("Location").map(Path::new) != Some(row.path.as_path())
                || edition.validate(k, item, &row.path, &b.stamp).is_err()
                || exchange::stamp(&row.path).ok().as_deref() != Some(&b.stamp)
            {
                return false;
            }
            let Ok(enriched) = edition.apply(k, item, &mut row) else {
                return false;
            };
            b.enriched = enriched;
            entries.push(row);
            true
        });
        // Rows that point to an already imported file should share its
        // identity, including when it first arrived from a download folder.
        for (k, item) in &edition.index.items {
            if bindings.contains_key(k) || !item.issue.is_empty() {
                continue;
            }
            let Some(id) = exchange::beatport::expected(item)? else {
                continue;
            };
            let Ok(mut row) = self.lib.lookup(id) else {
                continue;
            };
            if item.fields.get("Location").map(Path::new) != Some(row.path.as_path()) {
                continue;
            }
            let Ok(stamp) = exchange::stamp(&row.path) else {
                continue;
            };
            snapshot::beatgrid::apply(&edition.file, &edition.index, k, item, &mut row);
            bindings.insert(
                k.clone(),
                Binding {
                    id,
                    stamp,
                    enriched: None,
                },
            );
            entries.push(row);
        }
        let linked = overlay(
            &edition.index,
            &bindings,
            edition.file.clone(),
            edition.stamp.clone(),
            edition.missing,
        );
        self.commit_index(edition, bindings, linked, entries, explicit, None)
            .map(drop)
    }
    pub(super) fn commit_index(
        &self,
        edition: Arc<Edition>,
        bindings: HashMap<String, Binding>,
        linked: Linked,
        entries: Vec<Entry>,
        explicit: bool,
        copy: Option<&Value>,
    ) -> Result<usize> {
        let _writer = self.files.lock();
        let mut data = self.data.lock();
        let mut copied = false;
        let mut undo = vec![];
        {
            let mut library = self.lib.entries.write();
            for mut row in entries {
                let id = row.id;
                // A secondary source contributes cues and membership without
                // replacing the primary grid or the DJ's own edits.
                if let Some(kind) = edition.reader.kind()
                    && data.catalog.earlier_than(kind, id)
                    && let Some(old) = library.get(&id)
                {
                    row = old.clone();
                }
                if let (Some(old), Some(local)) = (library.get(&id), data.catalog.local.get(&id)) {
                    local.apply(old, &mut row)
                }
                let previous = library.insert(id, row);
                if previous.is_none() {
                    data.catalog.linked_only.insert(id.to_string());
                }
                undo.push((id, previous));
            }
        }
        let previous_stamps = data.catalog.beatport.stamps.clone();
        let previous_additions = data.catalog.additions.clone();
        let previous_automatic = data.catalog.beatport.automatic.clone();
        for (k, b) in &bindings {
            if let Some(item) = edition.index.items.get(k)
                && let Some(id) = item.fields.get("BeatportID")
                && item.fields.contains_key("BeatportState")
            {
                // Preserve the verified identity for future comparisons and
                // replay. Only an explicit file choice can pin a recording.
                let bp = &mut data.catalog.beatport;
                match bp.pinned.get(id) {
                    Some(None) => continue,
                    Some(Some(_)) => (),
                    None => {
                        bp.automatic
                            .entry(id.clone())
                            .or_insert_with(|| exchange::beatport::matching::Pick::original(b.id));
                    }
                }
                bp.stamps.insert(b.id, b.stamp.clone());
            }
        }
        let previous = edition.install(
            &mut data.catalog,
            Some(Collection {
                link: linked,
                ids: bindings,
                volume: edition.reader.volume(),
            }),
        );
        let reconnected = edition
            .reader
            .kind()
            .filter(|k| data.catalog.removed_sources.remove(k));
        data.catalog.keep_places(&edition.file, &edition.dropped);
        let paused = data.catalog.source_paused;
        if explicit {
            data.catalog.source_paused = false
        }
        let mut count = 0;
        let result = (|| {
            if let Some(edit) = copy {
                data.catalog
                    .list(edit, &self.lib, Some(&edition.index.lists))?;
                copied = true;
                count = data
                    .catalog
                    .playlists
                    .first()
                    .context("Playlist was not copied")?
                    .ids
                    .len();
                ensure!(
                    count > 0,
                    "There are no available local tracks in this playlist."
                );
            }
            self.store_collection(&mut data)
        })();
        if let Err(e) = result {
            data.catalog.beatport.stamps = previous_stamps;
            data.catalog.additions = previous_additions;
            data.catalog.beatport.automatic = previous_automatic;
            edition.install(&mut data.catalog, previous);
            if let Some(kind) = reconnected {
                data.catalog.removed_sources.insert(kind);
            }
            data.catalog.source_paused = paused;
            if copied {
                data.catalog.playlists.remove(0);
            }
            let mut library = self.lib.entries.write();
            for (id, entry) in undo.into_iter().rev() {
                if let Some(entry) = entry {
                    library.insert(id, entry);
                } else {
                    library.remove(&id);
                    data.catalog.linked_only.remove(&id.to_string());
                }
            }
            return Err(e);
        }
        if let Some(kind) = edition.reader.kind() {
            self.native.others.lock().insert(kind, edition);
        } else {
            *self.native.state.lock() = Some(edition);
        }
        // Private playlists of a library that just opened cover its files.
        self.settle_privacy(&mut data);
        self.generation.fetch_add(1, Ordering::Relaxed);
        Ok(count)
    }
}
