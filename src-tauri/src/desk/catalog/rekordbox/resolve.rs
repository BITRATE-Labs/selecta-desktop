use super::*;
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
}
impl Desk {
    // A browser row remains unbound until explicitly used. Only the
    // current local file is eligible, never a service or a preview URL.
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
        self.mode.lock().session()?;
        let key = field::<String>(v, "key")?;
        let epoch = field::<u64>(v, "epoch")?;
        let edition = self.native.by_epoch(epoch)?;
        let item = edition
            .index
            .items
            .get(&key)
            .context("That library row is no longer available")?;
        ensure!(item.issue.is_empty(), "{}", item.issue);
        let path = Path::new(item.fields.get("Location").context("No local audio file")?);
        let stamp = exchange::stamp(path)?;
        let existing = self.data.lock().catalog.native_ids.get(&key).cloned();
        if let Some(b) = existing {
            ensure!(
                b.stamp == stamp,
                "This edit changed on disk. Refresh the library and select it again."
            );
            let row = self.lib.lookup(b.id)?;
            exchange::beatport::check(item, &row)?;
            ensure!(row.path == path, "That file moved. Refresh the library.");
            return Ok(json!(row));
        }
        // Hashing and tag extraction may involve a slow drive. Never hold
        // a live transport, source, collection or playlist lock during I/O.
        let mut row = match self.native.scanned(epoch, &key, path, &stamp) {
            Some(row) => row,
            None => scan(path)?,
        };
        ensure!(
            exchange::stamp(path)? == stamp,
            "The file changed while opening. Choose it again."
        );
        exchange::beatport::check(item, &row)?;
        snapshot::beatgrid::apply(&edition.file, &edition.index, &key, item, &mut row);
        let _select = self.native.resolving.lock();
        self.native.by_epoch(epoch)?;
        let mut bindings = {
            let data = self.data.lock();
            ensure!(
                data.catalog
                    .linked
                    .as_ref()
                    .is_some_and(|s| s.native && s.stamp == edition.stamp),
                "The library source changed. Select this track again."
            );
            data.catalog.native_ids.clone()
        };
        let id = row.id;
        bindings.insert(key, Binding { id, stamp });
        let linked = overlay(
            &edition.index,
            &bindings,
            edition.file.clone(),
            edition.stamp.clone(),
            edition.missing,
        );
        self.commit_index(edition, bindings, linked, vec![row], false, None)?;
        Ok(json!(self.lib.lookup(id)?))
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
            let existing = self.data.lock().catalog.native_ids.clone();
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
                let (entry, stamp) = if let Some(cached) = files.get(path) {
                    cached.clone()
                } else {
                    let stamp = exchange::stamp(path)?;
                    let mut entry = if let Some(binding) = existing.get(source) {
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
                    snapshot::beatgrid::apply(
                        &edition.file,
                        &edition.index,
                        source,
                        item,
                        &mut entry,
                    );
                    files.insert(path.to_owned(), (entry.clone(), stamp.clone()));
                    (entry, stamp)
                };
                exchange::beatport::check(item, &entry)?;
                ready.insert(
                    source.clone(),
                    Binding {
                        id: entry.id,
                        stamp,
                    },
                );
                added.insert(entry.id, entry);
            }
            self.mode.lock().session()?;
            let _select = self.native.resolving.lock();
            self.native.by_epoch(epoch)?;
            self.advance_import(total, total)?;
            let mut bindings = self.data.lock().catalog.native_ids.clone();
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
                false,
                Some(v),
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
            !before.playing && !before.holding && !before.jog.moving() && before.rev == rev,
            "The deck changed. Pause it and choose the track again."
        );
        let ticket = self.serial.fetch_add(1, Ordering::Relaxed);
        let mut pending = self.native.pending.lock();
        ensure!(
            v["emptyOnly"] != true
                || (before.id == Id::default()
                    && pending[side].is_none()
                    && (!self.audio.input_enabled(side)
                        || self.audio.local.lock().input[side] != 1)),
            "This deck is occupied"
        );
        pending[side] = Some(ticket);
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
            !d.playing && !d.holding && !d.jog.moving() && d.rev == before,
            "The deck changed. Choose the track again."
        );
        let approval = v["allowRoom"]
            .as_str()
            .zip(field::<Id>(v, "allowEdit").ok());
        let mut change = Change::new(side, Op::Select, 0.);
        change.id = row.id;
        change.empty_only = v["emptyOnly"] == true;
        change.marks = Some(row.marks);
        self.submit_control(s, change, approval)?;
        Ok(Value::Null)
    }
}
