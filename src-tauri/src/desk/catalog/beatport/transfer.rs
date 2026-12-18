//! One download at a time. Cancelling invalidates a worker's ticket even if a
//! network response is already in flight. The player never waits on this queue.
mod receive;
use super::*;
use std::collections::{HashSet, VecDeque};

// A folder or saved Beatport playlist can be the only local source. Check
// these copies again after a pause, even without a connected DJ library.
#[derive(Default)]
struct LocalIndex {
    generation: Option<u64>,
    by_number: HashMap<String, Vec<(Id, PathBuf)>>,
}
impl LocalIndex {
    fn exists(&mut self, desk: &Desk, number: &str) -> Result<bool> {
        let epoch = desk.generation.load(Ordering::Acquire);
        if self.generation != Some(epoch) {
            let data = desk.data.lock();
            let choices = &data.catalog.beatport;
            let assigned: HashSet<_> = choices.pinned.values().flatten().copied().collect();
            self.by_number.clear();
            for row in desk.lib.entries.read().values() {
                if assigned.contains(&row.id) {
                    continue;
                }
                if let Some(id) = choices
                    .files
                    .get(&row.id)
                    .cloned()
                    .or_else(|| beatport::file_id(row))
                {
                    self.by_number
                        .entry(id)
                        .or_default()
                        .push((row.id, row.path.clone()));
                }
            }
            self.generation = Some(epoch);
        }
        let Some(options) = self.by_number.get(number) else {
            return Ok(false);
        };
        ensure!(
            options.len() == 1,
            "There are several copies. Choose the recording first."
        );
        let (id, path) = &options[0];
        ensure!(
            available_file(path) && scan(path).is_ok_and(|r| r.id == *id),
            "This local recording changed or is offline. Check the file before downloading."
        );
        Ok(true)
    }
}

struct Job {
    id: String,
    quality: String,
    epoch: u64,
    ticket: u64,
}
#[derive(Serialize)]
struct Issue {
    id: String,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    recording: Option<beatport::TrackInfo>,
}
#[derive(Default, Serialize)]
pub(super) struct Status {
    pub(super) active: bool,
    cancelling: bool,
    checking: bool,
    title: String,
    current: String,
    bytes: usize,
    total: usize,
    complete: usize,
    skipped: usize,
    errors: Vec<Issue>,
    #[serde(skip)]
    recording: Option<beatport::TrackInfo>,
    #[serde(skip)]
    pending: VecDeque<Job>,
    #[serde(skip)]
    keep_interrupted: bool,
    #[serde(skip)]
    received: HashSet<String>,
}
impl Desk {
    pub(crate) fn stop_beatport(&self) {
        let mut t = self.beatport.task.lock();
        self.beatport.stop.fetch_add(1, Ordering::Relaxed);
        t.keep_interrupted = false;
        t.pending.clear();
        t.cancelling = t.active;
    }
    // Keep the order and requested quality in memory, never a delivery URL.
    // The worker drops the partial file and retries it from scratch on Resume.
    fn pause_bp(&self) {
        let mut t = self.beatport.task.lock();
        if t.active && !t.cancelling {
            self.beatport.stop.fetch_add(1, Ordering::Relaxed);
            t.keep_interrupted = true;
            t.cancelling = true;
        }
    }
    fn resume_bp(self: &Arc<Self>) -> Result<()> {
        ensure!(
            !self.importing.lock().active,
            "Wait for local file matching to finish."
        );
        let epoch = self.bp_epoch();
        ensure!(
            self.bp_account()["signed"] == true,
            "Sign in before resuming."
        );
        let mut t = self.beatport.task.lock();
        ensure!(!t.active && !t.pending.is_empty(), "No paused downloads.");
        ensure!(
            t.pending.iter().all(|j| j.epoch == epoch),
            "The account changed. Choose the playlist again."
        );
        let ticket = self.beatport.stop.load(Ordering::Relaxed);
        for job in &mut t.pending {
            job.ticket = ticket;
        }
        self.launch_bp(&mut t)
    }
    fn launch_bp(self: &Arc<Self>, t: &mut Status) -> Result<()> {
        let desk = Arc::clone(self);
        std::thread::Builder::new()
            .name("Beatport downloads".into())
            .spawn(move || desk.bp_worker())?;
        t.keep_interrupted = false;
        t.active = true;
        Ok(())
    }
    fn current_bp_job(&self, job: &Job) -> bool {
        self.beatport.stop.load(Ordering::Relaxed) == job.ticket && self.bp_epoch() == job.epoch
    }
    fn bp_folder(&self) -> PathBuf {
        self.data
            .lock()
            .catalog
            .beatport
            .folder
            .clone()
            .unwrap_or_else(|| self.root.join("Music").join("Beatport"))
    }
    pub(super) fn transfer(self: &Arc<Self>, op: &str, v: &Value) -> Result<Value> {
        if op == "status" {
            let account = self.bp_account();
            let folder = self.bp_folder();
            let purchases = self.data.lock().catalog.beatport.purchases.clone();
            let import = *self.importing.lock();
            let progress = import.beatport.then_some(import);
            let status = self.beatport.task.lock();
            return Ok(
                json!({"account":account,"task":&*status,"folder":folder,"purchases":purchases,"scan":progress,
                "waiting":status.pending.iter().map(|j|&j.id).collect::<Vec<_>>()}),
            );
        }
        if op == "cancel_scan" {
            let mut job = self.importing.lock();
            if job.beatport {
                job.cancel = true;
            }
            return Ok(Value::Null);
        }
        if op == "cancel" {
            self.stop_beatport();
            return Ok(Value::Null);
        }
        if op == "pause" {
            self.pause_bp();
            return Ok(Value::Null);
        }
        if op == "resume" {
            self.resume_bp()?;
            return Ok(Value::Null);
        }
        if op == "download" {
            return self.enqueue(v);
        }
        if op == "save_playlist" || op == "forget_playlist" {
            return self.save_bp_list(op, v);
        }
        ensure!(
            !self.beatport.task.lock().active,
            "Wait for the queue to finish or cancel downloads first."
        );
        match op {
            "folder" => {
                let folder = if self.qa.is_empty() {
                    let Some(p) = rfd::FileDialog::new()
                        .set_title("Where should Beatport downloads go?")
                        .pick_folder()
                    else {
                        return Ok(Value::Null);
                    };
                    p
                } else {
                    self.root.join("Downloads")
                };
                ensure!(
                    folder.is_absolute()
                        && !folder.to_string_lossy().starts_with(r"\\")
                        && folder.is_dir(),
                    "Choose a local downloads folder"
                );
                let prior = self
                    .data
                    .lock()
                    .catalog
                    .beatport
                    .folder
                    .replace(folder.clone());
                if let Err(e) = self.persist_library() {
                    self.data.lock().catalog.beatport.folder = prior;
                    return Err(e);
                }
                Ok(json!(folder))
            }
            "scan" => self.bp_scan(&self.bp_folder()),
            "scan_folder" => {
                let path = if self.qa.is_empty() {
                    let Some(p) = rfd::FileDialog::new()
                        .set_title("Find Beatport purchases in this music folder and subfolders")
                        .pick_folder()
                    else {
                        return Ok(Value::Null);
                    };
                    p
                } else {
                    self.root.join("Downloads")
                };
                ensure!(
                    path.is_absolute()
                        && !path.to_string_lossy().starts_with(r"\\")
                        && path.is_dir(),
                    "Choose a local music folder"
                );
                self.bp_scan(&path)
            }
            _ => bail!("Unknown Beatport action"),
        }
    }
    fn save_bp_list(&self, op: &str, v: &Value) -> Result<Value> {
        let id = track_id(v)?;
        let kind = v["kind"].as_str().unwrap_or("playlist");
        ensure!(
            matches!(kind, "playlist" | "release" | "chart"),
            "Choose a playlist, release or chart"
        );
        let key = format!("bp-{kind}-{id}");
        let epoch = self.bp_epoch();
        let original = self.data.lock().catalog.beatport.sets.get(&key).cloned();
        let saved = if op == "save_playlist" {
            let name = field::<String>(v, "name")?;
            let records = self.bp_list(kind, id, name, epoch)?;
            // The provider has no revision on all page shapes. Recheck the
            // order before replacing a playlist, including duplicate tracks.
            let checked = self.bp_list(kind, id, records.name.clone(), epoch)?;
            ensure!(
                records == checked,
                "The track list changed during sync. Open it again."
            );
            Some(records)
        } else {
            None
        };
        let count = saved.as_ref().map_or(0, |s| s.items.len());
        self.mode.lock().session()?;
        let _writer = self.files.lock();
        ensure!(epoch == self.bp_epoch(), "The Beatport connection changed.");
        let mut data = self.data.lock();
        let sets = &mut data.catalog.beatport.sets;
        ensure!(
            sets.get(&key) == original.as_ref(),
            "The saved playlist changed. Refresh and try again."
        );
        let before = sets.clone();
        if let Some(list) = saved {
            sets.insert(key.clone(), list);
            // The account copy replaces the one read from Rekordbox's cache.
            sets.remove(&format!("{}{id}", beatport::cache::PREFIX));
        } else {
            sets.remove(&key);
        }
        if let Err(e) = self
            .collection_bytes(&mut data)
            .and_then(|b| self.store_collection(b))
        {
            data.catalog.beatport.sets = before;
            return Err(e);
        }
        // Read the cache again next time, so a forgotten playlist returns.
        self.beatport.cache.lock().take();
        self.generation.fetch_add(1, Ordering::Relaxed);
        Ok(json!({"count":count}))
    }
    // Rekordbox's own cache of the account's Beatport playlists. Local and
    // read-only, so it does not need sign-in. Runs when the Rekordbox
    // library is read again. A failure leaves every saved list as it was.
    pub(in crate::desk) fn sync_bp_cache(&self) {
        let dir = if self.qa.is_empty() && !self.root.join(".isolated").exists() {
            exchange::snapshot::beatport_cache()
        } else {
            Some(self.root.join("Imports/rekordbox-beatport"))
        };
        let Some(dir) = dir.filter(|d| d.join("upl").is_file()) else {
            return;
        };
        let Some(stamp) = beatport::cache::stamp(&dir) else {
            return;
        };
        if self.beatport.cache.lock().as_ref() == Some(&stamp) {
            return;
        }
        let outcome = beatport::cache::read(&dir).and_then(|lists| {
            let _writer = self.files.lock();
            let mut data = self.data.lock();
            let before = data.catalog.beatport.sets.clone();
            if !beatport::cache::apply(&mut data.catalog.beatport.sets, lists) {
                return Ok(());
            }
            if let Err(e) = self
                .collection_bytes(&mut data)
                .and_then(|b| self.store_collection(b))
            {
                data.catalog.beatport.sets = before;
                return Err(e);
            }
            self.generation.fetch_add(1, Ordering::Relaxed);
            Ok(())
        });
        if outcome.is_err() {
            self.warn(
                "Couldn’t read Rekordbox’s Beatport playlists. Your lists are unchanged.".into(),
            );
        }
        // Retry only after Rekordbox writes again, not on every refresh.
        *self.beatport.cache.lock() = Some(stamp);
    }
    fn bp_scan(&self, path: &Path) -> Result<Value> {
        if !path.is_dir() {
            return Ok(json!({"count":0,"errors":0,"skipped":0}));
        }
        let mut rows = vec![];
        let result = self.import_job(true, || {
            self.importing.lock().beatport = true;
            let tree = music_folder(path, true, |_| self.advance_import(0, 0))?;
            let total = tree.songs.len();
            let mut skipped = tree.skipped;
            let mut errors = tree.errors;
            for (i, path) in tree.songs.into_iter().enumerate() {
                self.advance_import(i, total)?;
                let file = scan_matching(&path, |e| beatport::file_id(e).is_some(), &|| {
                    !self.importing.lock().cancel
                });
                match file {
                    Ok(None) => skipped += 1,
                    Ok(Some(mut row)) => {
                        if let Some(id) = beatport::file_id(&row) {
                            beatport::name_from_file(&mut row, &id);
                            rows.push((row, Some(id)))
                        } else {
                            skipped += 1
                        }
                    }
                    Err(_) => errors += 1,
                }
            }
            self.advance_import(total, total)?;
            Ok(json!({"count":rows.len(),"errors":errors,"skipped":skipped}))
        })?;
        if !rows.is_empty() {
            self.commit_copies(rows, None)?
        }
        Ok(result)
    }
    fn enqueue(self: &Arc<Self>, v: &Value) -> Result<Value> {
        ensure!(
            !self.importing.lock().active,
            "Wait for the library to finish checking local files."
        );
        let ids = field::<Vec<String>>(v, "tracks")?;
        let quality = v["quality"].as_str().unwrap_or("lossless");
        ensure!(
            matches!(quality, "lossless" | "high" | "medium"),
            "Choose a Beatport download format"
        );
        ensure!(
            (1..=5000).contains(&ids.len()) && ids.iter().all(|v| number_id(v).is_some()),
            "Choose up to 5,000 Beatport tracks."
        );
        ensure!(
            self.bp_account()["signed"] == true,
            "Sign in to Beatport before downloading."
        );
        let epoch = self.bp_epoch();
        let mut t = self.beatport.task.lock();
        let start = !t.active && t.pending.is_empty();
        ensure!(!t.cancelling, "Let the previous download stop first.");
        if start {
            *t = Status::default();
        }
        let before = t.total;
        let ticket = self.beatport.stop.load(Ordering::Relaxed);
        let mut seen = HashSet::new();
        let accepted = ids
            .into_iter()
            .filter(|id| !t.received.contains(id) && seen.insert(id.clone()))
            .collect::<Vec<_>>();
        ensure!(
            accepted.len() + t.total <= 5000,
            "Let this queue finish before adding another set."
        );
        for id in accepted {
            t.received.insert(id.clone());
            t.pending.push_back(Job {
                id,
                quality: quality.to_string(),
                epoch,
                ticket,
            });
            t.total += 1;
        }
        let count = t.total - before;
        if start {
            self.launch_bp(&mut t)?;
        }
        Ok(json!({"added":count,"paused":!t.active}))
    }
    fn existing_bp(&self, job: &Job, index: &mut LocalIndex) -> Result<bool> {
        use super::super::rekordbox::LocalCopy;
        let (prior, xml) = {
            let data = self.data.lock();
            let catalog = &data.catalog;
            let xml = catalog.linked.as_ref().filter(|s| !s.native).and_then(|s| {
                s.items
                    .values()
                    .filter_map(LocalCopy::from_row)
                    .find_map(|(id, state)| (id == job.id).then_some(state))
            });
            let selected = catalog.beatport.pinned.get(&job.id).copied().or_else(|| {
                catalog
                    .beatport
                    .automatic
                    .get(&job.id)
                    .map(|pick| Some(pick.edit))
            });
            (selected, xml)
        };
        if prior == Some(None) {
            bail!("This track was unlinked. Choose a file or try automatic matching first.");
        }
        if let Some(edit) = prior.flatten() {
            let row = self.lib.lookup(edit)?;
            ensure!(
                row.path.is_file() && scan(&row.path).is_ok_and(|r| r.id == edit),
                "This copy changed or is offline. Choose a different file or unlink it first."
            );
            return Ok(true);
        }
        // The rendered list can be an edition behind or have changed
        // since the job was queued. A review case is never a download.
        match xml.or_else(|| self.native.beatport_copy(&job.id)) {
            Some(LocalCopy::Available) => Ok(true),
            Some(LocalCopy::Review) => bail!("Choose a local copy in Beatport before downloading."),
            Some(LocalCopy::Missing) | None => index.exists(self, &job.id),
        }
    }
    fn bp_worker(self: Arc<Self>) {
        let mut ready = Vec::new();
        let mut index = LocalIndex::default();
        loop {
            let job = {
                let mut t = self.beatport.task.lock();
                if !ready.is_empty() && (t.cancelling || t.pending.is_empty() || ready.len() >= 25)
                {
                    t.checking = true;
                    drop(t);
                    let keys: Vec<_> = ready
                        .iter()
                        .map(|(_, id): &(Entry, Option<String>)| id.clone().unwrap())
                        .collect();
                    let outcome = self.commit_copies(std::mem::take(&mut ready), None);
                    let mut t = self.beatport.task.lock();
                    if let Err(e) = outcome {
                        for id in keys {
                            t.errors.push(Issue {
                                id,
                                message: e.to_string(),
                                recording: None,
                            });
                        }
                    } else {
                        t.complete += keys.len();
                    }
                    continue;
                }
                if t.cancelling || t.pending.is_empty() {
                    t.active = false;
                    t.cancelling = false;
                    t.current.clear();
                    t.title.clear();
                    t.recording = None;
                    t.checking = false;
                    t.bytes = 0;
                    return;
                }
                let job = t.pending.pop_front().unwrap();
                t.current = job.id.clone();
                t.title.clear();
                t.recording = None;
                t.bytes = 0;
                t.checking = false;
                job
            };
            let result = (|| -> Result<Option<Entry>> {
                ensure!(self.current_bp_job(&job), "Download cancelled");
                let existing = self.existing_bp(&job, &mut index)?;
                if existing {
                    Ok(None)
                } else {
                    self.obtain(&job, &self.bp_folder()).map(Some)
                }
            })();
            match result {
                Ok(Some(row)) => ready.push((row, Some(job.id))),
                Ok(None) => self.beatport.task.lock().skipped += 1,
                Err(err) => {
                    let current = self.current_bp_job(&job);
                    let mut t = self.beatport.task.lock();
                    if !current || t.cancelling {
                        if t.keep_interrupted {
                            t.pending.push_front(job);
                        }
                        continue;
                    }
                    let message = err.to_string();
                    if message.starts_with("Sign in")
                        || message.contains("Beatport is busy")
                        || message.contains("this action for your account")
                    {
                        t.cancelling = true
                    }
                    let recording = t.recording.take();
                    t.errors.push(Issue {
                        id: job.id,
                        message,
                        recording,
                    });
                }
            }
        }
    }
}
