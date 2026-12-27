//! Collection imports share progress and cancellation. Automatic connections also serialize.
use super::*;

impl Desk {
    pub(super) fn import_source(&self, v: &Value) -> Result<Value> {
        // The local music index can rebind while the UI opens its sources.
        // Serialize before reading the current edition so a queued connect
        // can reuse the result. Manual imports still have the busy guard.
        let _automatic = matches!(
            v["method"].as_str(),
            Some("connect" | "rebind" | "reopen" | "check" | "detected" | "refresh")
        )
        .then(|| self.native.automatic.lock());
        self.mode.lock().session()?;
        if v.get("provider").is_some() {
            return self.other_library(v);
        }
        let method = field::<String>(v, "method")?;
        if !matches!(method.as_str(), "pause" | "resume" | "rebind")
            && !(method == "connect" && self.data.lock().catalog.source_paused)
        {
            self.sync_bp_cache();
        }

        if self.native_source(&method) {
            return self.read_native(&method, v);
        }
        let Some(file) = self.xml_source(&method, v)? else {
            return Ok(Value::Null);
        };
        self.import_job(false, || self.import_xml(&method, &file))
    }

    fn native_source(&self, method: &str) -> bool {
        matches!(
            method,
            "native" | "connect" | "pause" | "resume" | "database" | "restore"
        ) || (matches!(method, "refresh" | "rebind")
            && self
                .data
                .lock()
                .catalog
                .linked
                .as_ref()
                .is_some_and(|l| l.native))
    }

    fn xml_source(&self, method: &str, v: &Value) -> Result<Option<PathBuf>> {
        let file = match method {
            "detected" => self
                .discovery
                .files
                .get(field::<usize>(v, "index")?)
                .context("Export not found")?
                .clone(),
            "refresh" | "rebind" => self
                .data
                .lock()
                .catalog
                .linked
                .as_ref()
                .context("Choose an export first")?
                .file
                .clone(),
            "choose" if self.qa.is_empty() => {
                let Some(file) = rfd::FileDialog::new()
                    .set_title("Link a Rekordbox XML collection")
                    .add_filter("XML collection", &["xml"])
                    .pick_file()
                else {
                    return Ok(None);
                };
                file
            }
            "choose" => self.root.join("Imports/rekordbox.xml"),
            _ => bail!("Select an XML export"),
        };
        Ok(Some(file))
    }

    fn import_xml(&self, method: &str, file: &Path) -> Result<Value> {
        let mut import = exchange::prepare(file, |i, n| self.advance_import(i, n))?;
        let dropped =
            exchange::leftovers::drop_from(&mut import.source.items, &mut import.source.lists);
        let choices = self.data.lock().catalog.beatport.clone();
        let mut known = self.lib.list();
        known.extend(import.audio.iter().cloned());
        exchange::beatport::project(
            &mut import.source.items,
            &mut import.source.lists,
            &choices,
            &known,
            false,
        );
        import.source.missing = import
            .source
            .items
            .values()
            .filter(|i| !i.issue.is_empty())
            .count();
        let report = json!({
            "items":import.source.items.len(),
            "lists":import.source.lists.len(),
            "missing":import.source.missing,
            "skipped":import.source.skipped_refs
        });
        let _guard = self.native.resolving.lock();
        self.save_xml(method, file, import, &dropped)?;
        self.native.clear();
        self.generation.fetch_add(1, Ordering::Relaxed);
        Ok(report)
    }

    fn save_xml(
        &self,
        method: &str,
        file: &Path,
        import: Prepared,
        dropped: &exchange::leftovers::Dropped,
    ) -> Result<()> {
        let _writer = self.files.lock();
        let mut data = self.data.lock();
        let previous = data.catalog.linked.take();
        let paused = data.catalog.source_paused;
        let additions = data.catalog.additions.clone();
        data.catalog.merge(&self.lib, import);
        data.catalog.keep_places(file, dropped);
        // Keep the previous exact identities across an XML detour.
        // A native reconnect rechecks path and stamp before reusing them.
        if method != "refresh" && method != "rebind" {
            data.catalog.source_paused = false;
        }
        let saved = self.store_with_samples(&mut data);
        if saved.is_err() {
            data.catalog.linked = previous;
            data.catalog.source_paused = paused;
            data.catalog.additions = additions;
            self.follow_samples(&mut data);
        }
        saved
    }

    pub(super) fn import_job(
        &self,
        folder: bool,
        work: impl FnOnce() -> Result<Value>,
    ) -> Result<Value> {
        {
            let mut job = self.importing.lock();
            ensure!(!job.active, "A collection is already importing");
            *job = Importing {
                active: true,
                folder,
                ..Default::default()
            };
        }
        let result = work();
        *self.importing.lock() = Importing::default();
        result
    }

    pub(super) fn advance_import(&self, completed: usize, total: usize) -> Result<()> {
        let mut state = self.importing.lock();
        ensure!(!state.cancel, "Import stopped");
        state.completed = completed;
        state.total = total;
        Ok(())
    }
}
