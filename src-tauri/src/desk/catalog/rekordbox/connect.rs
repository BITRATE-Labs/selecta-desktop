use super::*;
use std::io::Write;
/// Ahead of an index whose reader tells a file on a network drive from
/// streaming.
const TELLS_STREAMING: &[u8] = b"v9";

fn stage_cache(root: &Path, key: &str, bytes: &[u8]) -> Result<tempfile::NamedTempFile> {
    let mut temp = tempfile::NamedTempFile::new_in(root)?;
    temp.write_all(key.as_bytes())?;
    temp.write_all(TELLS_STREAMING)?;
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
    let saved = bytes.strip_prefix(key.as_bytes())?;
    if let Some(saved) = saved.strip_prefix(TELLS_STREAMING) {
        return snapshot::index_from(saved, progress).ok();
    }
    let mut index = snapshot::index_from(saved, progress).ok()?;
    let unsure = |row: &String| {
        let fields = &index.items[row].fields;
        fields.get("Kind").is_some_and(|k| k == "Streaming") && !private_rows::has_service(fields)
    };
    let lists = index.lists.iter().filter(|l| l.ids.iter().any(unsure));
    index.unread.lists = lists.map(|l| l.key.clone()).collect();
    Some(index)
}

/// What every file of a linked library looks like now, asked side by side: one
/// after the other, thousands of files take most of a second.
fn stamps(index: &Index) -> HashMap<&str, String> {
    let rows: Vec<_> = index
        .items
        .iter()
        .filter_map(|(key, item)| {
            let path = Path::new(item.fields.get("Location")?);
            // A file that can't be played is often still there. A network
            // drive that is away would hold up every one of its rows.
            (item.issue.is_empty() || exchange::virtualdj::local_path(path))
                .then_some((key.as_str(), path))
        })
        .collect();
    std::thread::scope(|threads| {
        rows.chunks(rows.len().div_ceil(8).max(1))
            .map(|part| {
                threads.spawn(|| {
                    part.iter()
                        .filter_map(|(key, path)| Some((*key, exchange::stamp(path).ok()?)))
                        .collect::<Vec<_>>()
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .flat_map(|part| part.join().unwrap_or_default())
            .collect()
    })
}

// The index is rebuilt on every new binding. Reapply only the
// choices made for this exact file, always from its source beats.
fn align_cues(catalog: &Catalog, linked: &mut Linked) {
    for (id, local) in &catalog.local {
        if let Some(grid) = local.linked_grid
            && let Some(item) = linked.items.get_mut(&id.to_string())
            && let Some(timing) = &item.cue_grid
        {
            timing.apply(&mut item.cues, Some(grid));
        }
    }
}

fn remember_beatport_bindings(
    catalog: &mut Catalog,
    edition: &Edition,
    bindings: &HashMap<String, Binding>,
) {
    for (key, binding) in bindings {
        if let Some(item) = edition.index.items.get(key)
            && let Some(id) = item.fields.get("BeatportID")
            && item.fields.contains_key("BeatportState")
        {
            // Preserve the verified identity for future comparisons and
            // replay. Only an explicit file choice can pin a recording.
            let bp = &mut catalog.beatport;
            match bp.pinned.get(id) {
                Some(None) => continue,
                Some(Some(_)) => (),
                None => {
                    bp.automatic.entry(id.clone()).or_insert_with(|| {
                        exchange::beatport::matching::Pick::original(binding.id)
                    });
                }
            }
            bp.stamps.insert(binding.id, binding.stamp.clone());
        }
    }
}

/// The selected database and the exact cache it can use while offline.
struct NativeDatabase {
    file: PathBuf,
    old_stamp: Option<String>,
    key: String,
    only_cache: bool,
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
    fn choose_database(
        &self,
        method: &str,
        prior: Option<(PathBuf, String)>,
        paused: bool,
    ) -> Result<Option<NativeDatabase>> {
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
                return Ok(None);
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
        let key = if only_cache {
            old_stamp
                .clone()
                .context("Rekordbox is currently unavailable")?
        } else {
            stamp?
        };
        Ok(Some(NativeDatabase {
            file,
            old_stamp,
            key,
            only_cache,
        }))
    }

    pub(in crate::desk) fn read_native(&self, method: &str, _v: &Value) -> Result<Value> {
        if matches!(method, "pause" | "resume") {
            let changed = self.change(|data| {
                let before = data.catalog.source_paused;
                data.catalog.source_paused = method == "pause";
                Ok(before != data.catalog.source_paused)
            })?;
            if changed {
                self.preferences.touched("library.sourcePaused");
            }
            self.generation.fetch_add(1, Ordering::Relaxed);
            return Ok(Value::Null);
        }
        let _turn = (method == "connect").then(|| self.native.connecting.lock());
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
        let Some(NativeDatabase {
            file,
            old_stamp,
            mut key,
            only_cache,
        }) = self.choose_database(method, prior, paused)?
        else {
            return Ok(Value::Null);
        };
        if method == "connect"
            && earlier
                .as_ref()
                .is_some_and(|e| e.stamp == key && e.file == file)
        {
            return Ok(Value::Null);
        }
        let report = self.import_job(false, || {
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
                        self.warn("Opened the last saved library. Refresh later.".into());
                        (index, None)
                    }
                }
            };
            let dropped = exchange::leftovers::drop_from(&mut index.items, &mut index.lists);
            exchange::spotify::apply(&mut index.items, &self.spotify_names());
            let references = exchange::beatport::matching::References::from_items(&index.items);
            let choices=self.data.lock().catalog.beatport.clone();
            index.provider_grids=exchange::beatport::project(&mut index.items,&mut index.lists,&choices,&self.lib.list(),true);
            let missing = index.items.values().filter(|i| !i.issue.is_empty()).count();
            let report = json!({"items":index.items.len(),"lists":index.lists.len(),"missing":missing,"skipped":index.skipped_refs});
            progress(1, 1)?;
            let edition = Arc::new(Edition {
                epoch: self.native.next.fetch_add(1, Ordering::Relaxed) + 1,
                reader: Reader::Rekordbox, index, references, file, stamp: key, missing, dropped, packed: Default::default(),
                known: Default::default(),
            });
            edition.pack();
            self.install_index(edition, matches!(method, "database" | "native"))?;
            // A cancelled or rejected refresh must leave the last offline copy intact.
            if let Some(cache) = staged
                && cache.persist(self.root.join("Rekordbox.index")).is_err()
            {
                self.warn("Couldn’t save an offline copy. Check free space.".into());
            }
            Ok(report)
        })?;
        self.find_spotify_names();
        Ok(report)
    }
    /// Open the linked library while the window is still being made.
    pub(in crate::desk) fn connect_early(self: &Arc<Self>) -> Result<()> {
        let linked = self
            .data
            .lock()
            .catalog
            .linked
            .as_ref()
            .is_some_and(|l| l.native);
        if !linked || !self.discovery.personal {
            return Ok(());
        }
        let desk = self.clone();
        std::thread::Builder::new()
            .name("linked-library".into())
            .spawn(move || {
                // The window asks again and shows what is wrong.
                let _ = desk.read_native("connect", &Value::Null);
            })?;
        Ok(())
    }
    pub(super) fn install_index(&self, edition: Arc<Edition>, explicit: bool) -> Result<()> {
        let _select = self.native.resolving.lock();
        let mut bindings = {
            let data = self.data.lock();
            edition.bindings(&data.catalog)
        };
        let prior = bindings.clone();
        let stamps = stamps(&edition.index);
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
                || stamps.get(k.as_str()) != Some(&b.stamp)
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
            let Some(stamp) = stamps.get(k.as_str()).cloned() else {
                continue;
            };
            let enriched = edition.apply(k, item, &mut row)?;
            bindings.insert(
                k.clone(),
                Binding {
                    id,
                    stamp,
                    enriched,
                },
            );
            entries.push(row);
        }
        // The same reading of the same files is on the disk already.
        let same = {
            let data = self.data.lock();
            let link = data.catalog.linked.as_ref();
            edition.reader.kind().is_none()
                && link.is_some_and(|l| l.file == edition.file && l.stamp == edition.stamp)
                && prior.len() == bindings.len()
                && prior.iter().all(|(k, was)| {
                    bindings
                        .get(k)
                        .is_some_and(|b| b.id == was.id && b.stamp == was.stamp)
                })
        };
        let linked = overlay(
            &edition.index,
            &bindings,
            edition.file.clone(),
            edition.stamp.clone(),
            edition.missing,
        );
        self.commit_index(
            edition.clone(),
            bindings,
            linked,
            entries,
            Install::Source {
                explicit,
                same,
                stamps: &stamps,
            },
        )
        .map(drop)
    }

    fn replace_source_entries(
        &self,
        catalog: &mut Catalog,
        edition: &Edition,
        entries: Vec<Entry>,
        restored: Option<Id>,
    ) -> Vec<(Id, Option<Entry>)> {
        let mut undo = vec![];
        let mut library = self.lib.entries.write();
        for mut row in entries {
            let id = row.id;
            // A secondary source contributes cues and membership without
            // replacing the primary grid or the DJ's own edits.
            if let Some(kind) = edition.reader.kind()
                && catalog.earlier_than(kind, id)
                && let Some(old) = library.get(&id)
            {
                let path = row.path;
                row = old.clone();
                if restored == Some(id) {
                    row.path = path;
                }
            }
            if let (Some(old), Some(local)) = (library.get(&id), catalog.local.get(&id)) {
                local.apply(old, &mut row)
            }
            if let Some(old) = library.get(&id) {
                row.inherit_loudness(old);
            }
            let previous = library.insert(id, row);
            if previous.is_none() {
                catalog.linked_only.insert(id.to_string());
            }
            undo.push((id, previous));
        }
        undo
    }

    fn restore_source_entries(&self, catalog: &mut Catalog, undo: Vec<(Id, Option<Entry>)>) {
        // A source may bind the same track more than once. Undo each
        // replacement in reverse to recover the original local entry.
        let mut library = self.lib.entries.write();
        for (id, entry) in undo.into_iter().rev() {
            if let Some(entry) = entry {
                library.insert(id, entry);
            } else {
                library.remove(&id);
                catalog.linked_only.remove(&id.to_string());
            }
        }
    }

    pub(super) fn commit_index(
        &self,
        edition: Arc<Edition>,
        bindings: HashMap<String, Binding>,
        mut linked: Linked,
        entries: Vec<Entry>,
        install: Install<'_>,
    ) -> Result<usize> {
        let _writer = self.files.lock();
        let mut data = self.data.lock();
        let restored = if let Install::Recover { id, generation } = install {
            ensure!(
                generation == self.generation.load(Ordering::Acquire),
                "Playlist changed"
            );
            data.catalog.beatport.unavailable.remove(&id).then_some(id)
        } else {
            None
        };
        let mut copied = None;
        let undo = self.replace_source_entries(&mut data.catalog, &edition, entries, restored);
        if matches!(&edition.reader, Reader::Rekordbox) {
            align_cues(&data.catalog, &mut linked);
        }
        let previous_stamps = data.catalog.beatport.stamps.clone();
        let previous_additions = data.catalog.additions.clone();
        let previous_automatic = data.catalog.beatport.automatic.clone();
        remember_beatport_bindings(&mut data.catalog, &edition, &bindings);
        let previous = edition.install(
            &mut data.catalog,
            Some(Collection {
                link: linked,
                ids: bindings,
                volume: edition.reader.volume(),
            }),
        );
        if let Some(before) = &previous {
            data.catalog.remember_files(before, &edition);
        }
        if let Install::Source { stamps, .. } = install {
            data.catalog.forget_changed(stamps);
        }
        data.catalog.keep_known(&edition);
        let known = |c: &Catalog| edition.previous(c).map(|(link, _)| link.known.clone());
        let told = known(&data.catalog) == previous.as_ref().map(|p| p.link.known.clone());
        let reconnected = edition
            .reader
            .kind()
            .filter(|k| data.catalog.removed_sources.remove(k));
        data.catalog.keep_places(&edition.file, &edition.dropped);
        let paused = data.catalog.source_paused;
        if matches!(install, Install::Source { explicit: true, .. }) {
            data.catalog.source_paused = false
        }
        let mut count = 0;
        let result = (|| {
            if let Install::Copy(edit) = install {
                let key = data
                    .catalog
                    .list(edit, &self.lib, Some(&edition.index.lists))?;
                copied = Some((
                    key,
                    data.catalog.unlocked_tracks.clone(),
                    data.catalog.copies.clone(),
                ));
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
            if told && matches!(install, Install::Source { same: true, .. }) {
                let library = self.lib.entries.read();
                if undo.iter().all(|(id, was)| was.as_ref() == library.get(id)) {
                    return Ok(());
                }
            }
            self.store_with_samples(&mut data)
        })();
        if let Err(e) = result {
            data.catalog.beatport.unavailable.extend(restored);
            data.catalog.beatport.stamps = previous_stamps;
            data.catalog.additions = previous_additions;
            data.catalog.beatport.automatic = previous_automatic;
            edition.install(&mut data.catalog, previous);
            if let Some(kind) = reconnected {
                data.catalog.removed_sources.insert(kind);
            }
            data.catalog.source_paused = paused;
            if let Some((key, unlocked, copies)) = copied {
                let c = &mut data.catalog;
                c.playlists.remove(0);
                c.private_lists.remove(&key);
                c.list_notes = None;
                c.unlocked_tracks = unlocked;
                c.copies = copies;
                for (id, _) in &undo {
                    c.last_paths.remove(id);
                }
            }
            self.restore_source_entries(&mut data.catalog, undo);
            self.settle_privacy(&mut data);
            self.follow_samples(&mut data);
            return Err(e);
        }
        self.publish_index(&mut data, edition, install, &undo);
        Ok(count)
    }

    // Expose the new edition and its privacy rules together, after the save.
    fn publish_index(
        &self,
        data: &mut Data,
        edition: Arc<Edition>,
        install: Install<'_>,
        changed: &[(Id, Option<Entry>)],
    ) {
        let known =
            !matches!(install, Install::Copy(_)) && self.native.by_epoch(edition.epoch).is_ok();
        if let Some(kind) = edition.reader.kind() {
            self.native.others.lock().insert(kind, edition);
        } else {
            *self.native.state.lock() = Some(edition);
        }
        // Private playlists of a library that just opened cover its files.
        self.settle_privacy(data);
        self.generation.fetch_add(1, Ordering::Release);
        if known && !changed.iter().any(|(id, _)| data.catalog.protected(*id)) {
            self.opened.fetch_add(1, Ordering::Release);
        }
    }
}
