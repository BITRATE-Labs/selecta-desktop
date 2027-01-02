use super::*;

impl Install<'_> {
    fn current(self, desk: &Desk) -> bool {
        match self {
            Install::Recover { generation, .. } => {
                generation == desk.generation.load(Ordering::Acquire) && desk.music_idle()
            }
            _ => true,
        }
    }
}

pub(super) struct Scan {
    key: String,
    epoch: u64,
    stamp: String,
    row: Entry,
}
impl Source {
    fn scanned(&self, epoch: u64, key: &str, path: &Path, stamp: &str) -> Option<Entry> {
        self.scans
            .lock()
            .iter()
            .find(|s| s.epoch == epoch && s.key == key && s.row.path == path && s.stamp == stamp)
            .map(|s| s.row.clone())
    }
    /// A row that was read before, without looking at its file again.
    pub(in crate::desk) fn known(&self, epoch: u64, key: &str) -> Option<Id> {
        let mut list = self.scans.lock();
        let i = list.iter().position(|s| s.epoch == epoch && s.key == key)?;
        // The last few stay known.
        let scan = list.remove(i)?;
        let id = scan.row.id;
        list.push_front(scan);
        Some(id)
    }
}
impl Desk {
    // A browser row remains unbound until explicitly used. Only the
    // current local file is eligible, never a service or a preview URL.
    // A cover needs a validated local path, never an import or an audio hash.
    pub(in crate::desk) fn linked_cover_path(&self, key: &str, epoch: u64) -> Result<PathBuf> {
        let edition = self.native.by_epoch(epoch)?;
        let item = edition
            .index
            .items
            .get(key)
            .filter(|item| item.issue.is_empty())
            .context("No local track")?;
        let path = Path::new(item.fields.get("Location").context("No file")?);
        ensure!(preload::local_file(path), "Not on a local disk");
        let stamp = exchange::stamp(path)?;
        edition.validate(key, item, path, &stamp)?;
        Ok(path.to_path_buf())
    }

    pub(in crate::desk) fn jacket(
        &self,
        key: &str,
        epoch: u64,
        size: crate::art::Size,
    ) -> Result<Option<Vec<u8>>> {
        let edition = self.native.by_epoch(epoch)?;
        ensure!(
            matches!(edition.reader, Reader::Rekordbox),
            "No linked cover"
        );
        self.linked_cover_path(key, epoch)?;
        let Some(id) = edition.index.artwork.get(key) else {
            return Ok(None);
        };
        let result = crate::art::linked_art(&edition.file, id, size);
        self.native.by_epoch(epoch)?;
        Ok(result)
    }

    pub(in crate::desk) fn preload_native(
        &self,
        epoch: u64,
        key: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<Entry> {
        let edition = self.native.by_epoch(epoch)?;
        let item = edition
            .index
            .items
            .get(key)
            .context("Obsolete library row")?;
        ensure!(item.issue.is_empty(), "No local track");
        let path = Path::new(item.fields.get("Location").context("No file")?);
        ensure!(preload::local_file(path), "Not on a local disk");
        let stamp = exchange::stamp(path)?;
        edition.validate(key, item, path, &stamp)?;
        if let Some(row) = self.native.scanned(epoch, key, path, &stamp) {
            return Ok(row);
        }
        let row = scan_while(path, current)?;
        exchange::beatport::check(item, &row)?;
        ensure!(
            current() && exchange::stamp(path)? == stamp,
            "Selection changed"
        );
        self.native.by_epoch(epoch)?;
        let mut list = self.native.scans.lock();
        list.push_front(Scan {
            key: key.into(),
            epoch,
            stamp,
            row: row.clone(),
        });
        list.truncate(4);
        Ok(row)
    }
}
pub(crate) struct Reservation {
    pub(super) side: usize,
    before: u64,
    ticket: u64,
}
impl Desk {
    pub(in crate::desk) fn resolve_native(&self, v: &Value) -> Result<Value> {
        let key = field::<String>(v, "key")?;
        Ok(json!(self.read_linked(field(v, "epoch")?, &key, false)?))
    }
    fn bound_file(
        &self,
        b: &Binding,
        item: &exchange::Exported,
        path: &Path,
        stamp: &str,
    ) -> Result<Entry> {
        ensure!(
            b.stamp == stamp,
            "This edit changed on disk. Refresh the library and select it again."
        );
        let row = self.lib.lookup(b.id)?;
        exchange::beatport::check(item, &row)?;
        ensure!(row.path == path, "That file moved. Refresh the library.");
        Ok(row)
    }

    // This is the first point at which an unbound row can become visible.
    // Any privacy change must have been saved by the caller.
    fn bind_file(
        &self,
        edition: Arc<Edition>,
        key: &str,
        binding: Binding,
        row: Entry,
        install: Install<'_>,
    ) -> Result<()> {
        let _select = self.native.resolving.lock();
        self.native.by_epoch(edition.epoch)?;
        let mut bindings = {
            let data = self.data.lock();
            let (link, ids) = edition
                .previous(&data.catalog)
                .context("The library changed")?;
            ensure!(
                link.native && link.stamp == edition.stamp,
                "The library source changed. Select this track again."
            );
            ids.clone()
        };
        bindings.insert(key.to_owned(), binding);
        let linked = overlay(
            &edition.index,
            &bindings,
            edition.file.clone(),
            edition.stamp.clone(),
            edition.missing,
        );
        self.commit_index(edition, bindings, linked, vec![row], install)?;
        Ok(())
    }

    // Hashing and tag extraction may involve a slow drive. Never hold
    // a live transport, source, collection or playlist lock during I/O.
    fn scan_linked(
        &self,
        edition: &Edition,
        key: &str,
        item: &exchange::Exported,
        path: &Path,
        stamp: String,
        install: Install<'_>,
    ) -> Result<(Entry, Binding)> {
        // A preload stamp can survive a replacement of the same length.
        // Automatic recovery always checks the bytes that are here now.
        let mut row = if let Install::Recover { id, .. } = install {
            let row = scan_while(path, &beatport::music::polled(|| install.current(self)))?;
            ensure!(
                row.id == id && install.current(self),
                "Different playlist edit"
            );
            row
        } else {
            match self.native.scanned(edition.epoch, key, path, &stamp) {
                Some(row) => row,
                None => scan(path)?,
            }
        };
        ensure!(
            exchange::stamp(path)? == stamp,
            "The file changed while opening. Choose it again."
        );
        exchange::beatport::check(item, &row)?;
        let enriched = edition.apply(key, item, &mut row)?;
        ensure!(
            exchange::stamp(path)? == stamp,
            "Track changed while reading its markers"
        );
        let binding = Binding {
            id: row.id,
            stamp,
            enriched,
        };
        Ok((row, binding))
    }

    fn prepare_linked(&self, row: &Entry, install: Install<'_>) -> Result<Option<sounds::Arrival>> {
        // Serato writes each cue into the file. Its older version may have the
        // DJ's own cues, which must be here for this load.
        let new = self.lib.lookup(row.id).is_err()
            || self.data.lock().catalog.replaced().contains_key(&row.id);
        if new {
            let current = beatport::music::polled(|| install.current(self));
            self.listen_now(std::slice::from_ref(row), false, &current, |_, _| Ok(()))?;
        }
        if matches!(install, Install::Track { for_room: true }) && self.private_sound(row)? {
            self.change(|data| {
                data.catalog.lock_file(row.id.to_string(), LockSource::Copy);
                Ok(())
            })?;
        }
        Ok(new.then(|| sounds::Arrival {
            files: vec![row.clone()],
            new: HashSet::from([row.id]),
            unasked: false,
        }))
    }

    /// Read a linked row's file and add it to the library. For another DJ, a
    /// copy of a private track is private before it joins.
    pub(in crate::desk::catalog) fn read_linked(
        &self,
        epoch: u64,
        key: &str,
        for_room: bool,
    ) -> Result<Entry> {
        self.open_linked(epoch, key, Install::Track { for_room })
    }

    pub(super) fn recover_linked(
        &self,
        epoch: u64,
        key: &str,
        id: Id,
        generation: u64,
    ) -> Result<Entry> {
        self.open_linked(epoch, key, Install::Recover { id, generation })
    }

    fn linked_location<'a>(
        &self,
        edition: &'a Edition,
        key: &str,
        install: Install<'_>,
    ) -> Result<(&'a exchange::Exported, &'a Path, String)> {
        let item = edition
            .index
            .items
            .get(key)
            .context("That library row is no longer available")?;
        ensure!(item.issue.is_empty(), "{}", item.issue);
        let path = Path::new(item.fields.get("Location").context("No local audio file")?);
        if matches!(install, Install::Recover { .. }) {
            ensure!(
                install.current(self) && preload::local_file(path),
                "Not on a local disk"
            );
        }
        let stamp = exchange::stamp(path)?;
        edition.validate(key, item, path, &stamp)?;
        Ok((item, path, stamp))
    }

    fn open_linked(&self, epoch: u64, key: &str, install: Install<'_>) -> Result<Entry> {
        self.mode.lock().session()?;
        let edition = self.native.by_epoch(epoch)?;
        let (item, path, stamp) = self.linked_location(&edition, key, install)?;
        let existing = edition
            .previous(&self.data.lock().catalog)
            .and_then(|(_, ids)| ids.get(key).cloned());
        if let Some(b) = existing {
            ensure!(
                !matches!(install, Install::Recover { .. }),
                "Already linked"
            );
            return self.bound_file(&b, item, path, &stamp);
        }
        let (row, binding) = self.scan_linked(&edition, key, item, path, stamp, install)?;
        let id = row.id;
        let arrival = self.prepare_linked(&row, install)?;
        if matches!(install, Install::Recover { .. }) {
            ensure!(
                install.current(self) && exchange::stamp(path)? == binding.stamp,
                "Playlist changed"
            );
        }
        self.bind_file(edition, key, binding, row, install)?;
        if let Some(arrival) = arrival {
            let kept = self.follow_sounds(arrival);
            match kept {
                Ok(_) => (),
                // The track is here. The background reader tries again.
                Err(e) => self.warn(format!("Could not save your library. {e}")),
            }
        }
        self.lib.lookup(id)
    }
}

impl Desk {
    /// Copying is the only playlist operation that prepares a whole source
    /// list. Verify each distinct file once, keep repeats in the resulting
    /// order and publish the new identities and list in a single save.
    pub(in crate::desk::catalog) fn copy_playlist(&self, v: &Value) -> Result<Value> {
        let key = field::<String>(v, "key")?;
        let epoch = field::<u64>(v, "epoch")?;
        let edition = self.native.by_epoch(epoch)?;
        let list = edition
            .index
            .lists
            .iter()
            .find(|s| s.key == key)
            .context("Select the playlist again.")?;
        self.import_job(false, || {
            let mut ready = HashMap::new();
            let mut added = HashMap::new();
            let mut files: HashMap<PathBuf, (Entry, String)> = HashMap::new();
            let existing = edition.bindings(&self.data.lock().catalog);
            let mut skipped = 0;
            let total = list.ids.len();
            for (i, source) in list.ids.iter().enumerate() {
                self.advance_import(i, total)?;
                let item = edition
                    .index
                    .items
                    .get(source)
                    .context("Playlist item is missing")?;
                if !item.issue.is_empty() {
                    skipped += 1;
                    continue;
                }
                if ready.contains_key(source) {
                    continue;
                }
                let path = Path::new(item.fields.get("Location").context("No local file")?);
                let (mut entry, stamp) = if let Some(cached) = files.get(path) {
                    cached.clone()
                } else {
                    let stamp = exchange::stamp(path)?;
                    edition.validate(source, item, path, &stamp)?;
                    let entry = if let Some(binding) = existing.get(source) {
                        let row = self.lib.lookup(binding.id)?;
                        ensure!(
                            row.path == path && binding.stamp == stamp,
                            "An edit changed. Refresh your library first."
                        );
                        row
                    } else {
                        scan(path)?
                    };
                    ensure!(
                        exchange::stamp(path)? == stamp,
                        "A track changed while copying. Refresh your library first."
                    );
                    files.insert(path.to_owned(), (entry.clone(), stamp.clone()));
                    (entry, stamp)
                };
                exchange::beatport::check(item, &entry)?;
                edition.validate(source, item, path, &stamp)?;
                let enriched = edition.apply(source, item, &mut entry)?;
                ensure!(
                    exchange::stamp(path)? == stamp,
                    "Track changed while copying the playlist."
                );
                ready.insert(
                    source.clone(),
                    Binding {
                        id: entry.id,
                        enriched,
                        stamp,
                    },
                );
                added.insert(entry.id, entry);
            }
            self.mode.lock().session()?;
            let _select = self.native.resolving.lock();
            self.native.by_epoch(epoch)?;
            self.advance_import(total, total)?;
            let mut bindings = edition.bindings(&self.data.lock().catalog);
            bindings.extend(ready);
            let linked = overlay(
                &edition.index,
                &bindings,
                edition.file.clone(),
                edition.stamp.clone(),
                edition.missing,
            );
            let copied = self.commit_index(
                edition.clone(),
                bindings,
                linked,
                added.into_values().collect(),
                Install::Copy(v),
            )?;
            self.clear_previews();
            Ok(json!({"copied":copied,"skipped":skipped}))
        })
    }
    /// Reserve before queuing any file work. A later click or session change
    /// cancels the old selection, including a slow hash on a removable drive.
    pub(crate) fn reserve_native(&self, v: &Value) -> Result<Reservation> {
        let side = field::<usize>(v, "side")?;
        ensure!(side < DECKS, "Unknown deck");
        self.native.by_epoch(field(v, "epoch")?)?;
        let mode = self.mode.lock();
        let s = mode.session()?;
        let (side, rev) = if v["emptyOnly"] == true && v["allowRoom"].is_null() {
            self.first_free_deck(s)?
        } else {
            (side, field::<u64>(v, "before")?)
        };
        let before = s.planned().decks[side];
        ensure!(
            (!before.playing || v["replace"] == true || (v["smart"] == true && before.fader == 0.))
                && !before.holding
                && !before.jog.moving()
                && before.rev == rev,
            "The deck changed. Pause it and choose the track again."
        );
        let ticket = self.serial.fetch_add(1, Ordering::Relaxed);
        let mut pending = self.native.pending.lock();
        ensure!(
            (v["emptyOnly"] != true && v["smart"] != true && v["replace"] != true)
                || ((v["emptyOnly"] != true || before.id == Id::default())
                    && pending[side].is_none()
                    && (!self.audio.input_enabled(side)
                        || self.audio.local.lock().input[side] != 1)),
            "This deck is occupied"
        );
        pending[side] = Some(ticket);
        self.drop_copy(side);
        Ok(Reservation {
            side,
            before: rev,
            ticket,
        })
    }
    pub(crate) fn pick_native(&self, v: &Value, reservation: Reservation) -> Result<Value> {
        let Reservation {
            side,
            before,
            ticket,
        } = reservation;
        let prepared = self.resolve_native(v);
        let mode = self.mode.lock();
        let mut pending = self.native.pending.lock();
        if pending.get(side) != Some(&Some(ticket)) {
            return Ok(Value::Null);
        }
        pending[side] = None;
        drop(pending);
        let row: Entry = serde_json::from_value(prepared?)?;
        let s = mode.session()?;
        self.native.by_epoch(field(v, "epoch")?)?;
        let d = s.planned().decks[side];
        ensure!(
            (!d.playing || v["replace"] == true || (v["smart"] == true && d.fader == 0.))
                && !d.holding
                && !d.jog.moving()
                && d.rev == before,
            "The deck changed. Choose the track again."
        );
        let approval = ShareOnce::requested(v)?;
        let mut change = Change::new(side, Op::Select, 0.);
        change.id = row.id;
        change.empty_only = v["emptyOnly"] == true;
        change.smart_before = (v["smart"] == true).then_some(before);
        change.replace_before = (v["replace"] == true).then_some(before);
        change.off_master_only = v["offMasterOnly"] == true;
        change.mute_on_load = v["muteOnLoad"] == true;
        change.start_at_zero = v["startAtZero"] == true;
        change.marks = Some(row.marks);
        self.smart_load(v, || self.submit_control(s, change, approval))?;
        Ok(json!(row.id))
    }
}
