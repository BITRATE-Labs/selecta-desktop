use super::queue::{Job, Queue};
use super::*;
use matching::Pick;

#[derive(Serialize, Deserialize)]
struct Known {
    stamp: String,
    edit: Id,
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Cache {
    files: BTreeMap<PathBuf, Known>,
    pub pairs: HashMap<String, Option<i32>>,
    // A linked source can list an alternative without importing it. Avoid
    // hashing and decoding that same alternative on each library update.
    #[serde(skip)]
    pub verified: HashMap<PathBuf, (String, Entry)>,
    #[serde(skip)]
    pub rebind: bool,
    /// What the last complete matching read, and when.
    #[serde(skip)]
    pub matched: Option<(u64, Instant)>,
}
impl Cache {
    fn open(desk: &Desk) -> Self {
        fs::read(desk.root.join("MusicIndex.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }
    fn save(&self, desk: &Desk) -> Result<()> {
        let tmp = desk.root.join("MusicIndex.tmp");
        fs::write(&tmp, serde_json::to_vec(self)?)?;
        fs::rename(tmp, desk.root.join("MusicIndex.json"))?;
        Ok(())
    }
}

const CHANGED: &str = "Library changed during scanning";
/// A library edit came in during the pass: go over it again, nothing is wrong.
pub(super) fn overtaken(e: &anyhow::Error) -> bool {
    e.downcast_ref() == Some(&CHANGED)
}

pub(super) fn run(weak: Weak<Desk>) {
    // Other tests keep every core busy, which would leave a low-priority
    // thread waiting for minutes.
    if cfg!(not(test)) {
        selecta_room::scheduler::background();
    }
    let mut worker = Worker::default();
    let mut listener = sounds::Listener::default();
    let mut comparer = alike::Comparer::default();
    let mut more = false;
    loop {
        // A short breath between files leaves the disk to everyone else.
        thread::park_timeout(if more {
            Duration::from_millis(20)
        } else {
            worker.retry
        });
        let Some(desk) = weak.upgrade() else { return };
        worker.turn(&desk);
        more = listener.turn(&desk) || comparer.turn(&desk);
    }
}

pub(super) struct Worker {
    pub cache: Option<Cache>,
    last: Option<(u64, u64)>,
    next: Instant,
    retry: Duration,
    settling: bool,
}
impl Default for Worker {
    fn default() -> Self {
        Self {
            cache: None,
            last: None,
            next: Instant::now(),
            retry: Duration::from_millis(850),
            settling: false,
        }
    }
}
impl Worker {
    /// Do what is due now. False when nothing was, or the pass stopped.
    pub(super) fn turn(&mut self, desk: &Desk) -> bool {
        let rt = &desk.beatport.music;
        let epoch = rt.epoch.load(Ordering::Acquire);
        let generation = desk.generation.load(Ordering::Acquire);
        let refresh =
            self.last.is_none_or(|(prior, _)| prior != epoch) || self.next <= Instant::now();
        if !refresh && self.last == Some((epoch, generation)) {
            return false;
        }
        let roots = desk.data.lock().catalog.beatport.roots.clone();
        let interval = if roots.is_empty() {
            Duration::from_secs(300)
        } else {
            Duration::from_secs(30)
        };
        if roots.is_empty()
            && self.last.is_some_and(|(e, _)| e == epoch)
            && self.last == Some((epoch, generation))
        {
            self.next = Instant::now() + interval;
            return false;
        }
        let pass = Pass { desk, epoch };
        if !pass.current() {
            if !roots.is_empty() {
                rt.phase("paused");
            }
            return false;
        }
        let cache = self.cache.get_or_insert_with(|| Cache::open(desk));
        let changed = self.last != Some((epoch, generation));
        let pair_count = cache.pairs.len();
        let mut soon = self.settling && !refresh;
        let result = (|| -> Result<()> {
            let mut rematch = changed || cache.rebind;
            if refresh && (!roots.is_empty() || !cache.files.is_empty()) {
                let run = rt.progress.lock().run + 1;
                *rt.progress.lock() = Progress {
                    run,
                    phase: "finding",
                    ..Default::default()
                };
                rematch |= pass.walk(&roots, cache, &mut soon)?;
            }
            if rematch {
                pass.check()?;
                pass.decide(cache, false)?;
                pass.rebind(cache)?;
                if cache.pairs.len() != pair_count {
                    cache.save(desk)?;
                }
            }
            Ok(())
        })();
        self.retry = Duration::from_millis(850);
        match result {
            Err(e) if !pass.current() || overtaken(&e) => {
                rt.phase("paused");
                return false;
            }
            Err(error) => {
                let mut p = rt.progress.lock();
                p.phase = "error";
                p.error = format!("{error:#}");
                self.retry = Duration::from_secs(5);
                return false;
            }
            Ok(()) => {
                let mut p = rt.progress.lock();
                if epoch != rt.epoch.load(Ordering::Acquire) {
                    return false;
                }
                p.phase = if soon { "settling" } else { "ready" };
                p.error.clear();
            }
        }
        // A concurrent load or linked library may have arrived during this
        // pass. Only acknowledge the inputs we actually saw.
        self.last = Some((epoch, generation));
        if refresh {
            // Rematching a new playlist must not cancel or postpone a
            // scheduled rescan of files that were still being written.
            self.settling = soon;
            self.next = Instant::now()
                + if soon {
                    Duration::from_secs(3)
                } else {
                    interval
                };
        }
        true
    }
}

#[derive(Clone)]
pub(super) struct Decisions {
    pub automatic: BTreeMap<String, Pick>,
    pub review: HashSet<String>,
}

impl Pass<'_> {
    pub(super) fn rebind(&self, cache: &mut Cache) -> Result<()> {
        if cache.rebind {
            self.check()?;
            if self.desk.data.lock().catalog.linked.is_some() {
                self.desk.import_source(&json!({"method":"rebind"}))?;
            }
            cache.rebind = false;
        }
        Ok(())
    }

    fn walk(&self, roots: &[PathBuf], cache: &mut Cache, soon: &mut bool) -> Result<bool> {
        let desk = self.desk;
        let rt = self.runtime();
        let mut visited = HashSet::new();
        let mut pending = vec![];
        let mut missing = desk.data.lock().catalog.beatport.unavailable.clone();
        let mut inspected = HashSet::new();
        let mut ready = HashSet::new();
        let mut duplicates = HashMap::new();
        for root in roots {
            self.check()?;
            if !directory(root) {
                rt.progress.lock().offline.push(root.clone());
                continue;
            }
            let tree = match music_folder(root, true, |_| self.check()) {
                Ok(tree) => tree,
                Err(e) if !self.current() => return Err(e),
                Err(_) => {
                    rt.progress.lock().offline.push(root.clone());
                    continue;
                }
            };
            rt.progress.lock().unreadable += tree.errors;
            for (n, path) in tree.songs.into_iter().enumerate() {
                if n.is_multiple_of(128) {
                    self.check()?;
                }
                if path
                    .file_name()
                    .is_none_or(|s| s.to_string_lossy().starts_with('.'))
                    || !visited.insert(path_id(&path))
                {
                    continue;
                }
                let Ok(stamp) = exchange::stamp(&path) else {
                    rt.progress.lock().unreadable += 1;
                    continue;
                };
                if let Some(hit) = cache.files.get(&path)
                    && hit.stamp == stamp
                    && let Some(entry) = desk.lib.entries.read().get(&hit.edit)
                {
                    if entry.path == path || path_id(&entry.path) == path_id(&path) {
                        ready.insert(hit.edit);
                    } else {
                        duplicates.entry(hit.edit).or_insert((path, stamp));
                    }
                    rt.progress.lock().reused += 1;
                    continue;
                }
                if fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age < Duration::from_millis(1500))
                {
                    *soon = true;
                    continue;
                }
                pending.push(Job::new(path, stamp));
            }
        }
        // A cached backup does not make the old library path playable.
        // If the primary disappeared or changed, verify one surviving copy
        // again before moving the exact edit. Keep the active path stable
        // when an external drive returns or a folder is no longer watched.
        for (id, (path, stamp)) in duplicates {
            self.check()?;
            if ready.contains(&id) {
                continue;
            }
            if let Ok(entry) = desk.lib.lookup(id)
                && !roots.iter().any(|root| entry.path.starts_with(root))
                && available_file(&entry.path)
                && let Ok(current) = exchange::stamp(&entry.path)
                && desk
                    .data
                    .lock()
                    .catalog
                    .beatport
                    .stamps
                    .get(&id)
                    .is_none_or(|s| s == &current)
            {
                ready.insert(id);
                continue;
            }
            rt.progress.lock().reused -= 1;
            pending.push(Job::new(path, stamp));
        }
        for (path, hit) in &cache.files {
            if roots.iter().any(|r| path.starts_with(r)) {
                inspected.insert(hit.edit);
            }
        }
        // Removing a root only turns off future checks. Never delete an
        // imported song or follow a stale file through a directory link.
        let size = cache.files.len();
        cache
            .files
            .retain(|path, _| roots.iter().any(|r| path.starts_with(r)));
        if cache.files.len() != size {
            cache.save(desk)?;
        }
        {
            let mut p = rt.progress.lock();
            p.total = visited.len();
            p.done = p.reused;
            p.phase = "indexing";
        }
        let mut queue = Queue::new(pending);
        let mut batch = Vec::new();
        let mut publish = Instant::now();
        let mut changed = false;
        while !queue.empty() {
            self.check()?;
            let focus = rt.focus.lock().clone();
            queue.focus(&focus);
            for _ in 0..16 {
                let Some(mut job) = queue.peek() else { break };
                if let Ok(tags) = inspect_tags(&job.path) {
                    job.tags(&tags);
                }
                queue.push(job);
            }
            let Some((job, priority)) = queue.next() else {
                continue;
            };
            let selected = job.rank(&focus) == 0;
            let read = self.index_file(&job);
            self.check()?;
            let mut p = rt.progress.lock();
            p.done += 1;
            p.checked += 1;
            match read {
                Ok(Some(entry)) => {
                    ready.insert(entry.id);
                    batch.push((entry, job.stamp));
                }
                Ok(None) => {
                    *soon = true;
                }
                Err(_) => {
                    p.unreadable += 1;
                }
            }
            drop(p);
            let elapsed = publish.elapsed();
            let early = selected || (priority && elapsed >= Duration::from_secs(2));
            if !batch.is_empty()
                && (queue.empty()
                    || elapsed >= Duration::from_secs(8)
                    || early
                    || batch.len() >= 512)
            {
                self.add_batch(cache, &mut batch)?;
                changed = true;
                if early && !queue.empty() {
                    self.decide(cache, true)?;
                    self.rebind(cache)?;
                    rt.phase("indexing");
                }
                publish = Instant::now();
            }
        }
        for id in inspected.difference(&ready) {
            if let Ok(entry) = desk.lib.lookup(*id)
                && roots.iter().any(|r| entry.path.starts_with(r))
            {
                missing.insert(*id);
            }
        }
        missing.retain(|id| !ready.contains(id));
        if missing != desk.data.lock().catalog.beatport.unavailable {
            self.commit(vec![], None, Some(missing), None)?;
            cache.rebind = true;
            changed = true;
        }
        Ok(changed)
    }

    fn index_file(&self, job: &Job) -> Result<Option<Entry>> {
        let path = &job.path;
        if !available_file(path) || !path.parent().is_some_and(directory) {
            return Ok(None);
        }
        let Ok(_guard) = purchases::stable_reader(path) else {
            return Ok(None);
        };
        if exchange::stamp(path)? != job.stamp {
            return Ok(None);
        }
        let current = self.cancellable();
        let mut entry = scan_while(path, &current)?;
        let frames = verified_frames_while(&entry, &current)?;
        if let Some(duration) = entry
            .meta
            .get("TotalTime")
            .and_then(|v| v.parse::<f64>().ok())
        {
            ensure!(
                duration <= 0. || (frames as f64 / HZ - duration).abs() <= 1.,
                "Incomplete recording"
            );
        } else {
            entry
                .meta
                .insert("TotalTime".into(), (frames as f64 / HZ).to_string());
        }
        if let Some(id) = beatport::file_id(&entry) {
            beatport::name_from_file(&mut entry, &id);
        }
        Ok((exchange::stamp(path)? == job.stamp).then_some(entry))
    }

    fn add_batch(&self, cache: &mut Cache, batch: &mut Vec<(Entry, String)>) -> Result<()> {
        let mut stamps = vec![];
        let mut rows = vec![];
        for (entry, stamp) in batch.drain(..) {
            if exchange::stamp(&entry.path).ok().as_ref() != Some(&stamp) {
                continue;
            }
            stamps.push((
                entry.path.clone(),
                Known {
                    edit: entry.id,
                    stamp,
                },
            ));
            rows.push(entry);
        }
        let moved = {
            let library = self.desk.lib.entries.read();
            rows.iter()
                .any(|row| library.get(&row.id).is_some_and(|old| old.path != row.path))
        };
        // Compare new public files with protected recordings before they
        // can be listed. Changing the folder policy invalidates this pass.
        let check_copies = !self.desk.data.lock().catalog.beatport.new_tracks_private();
        self.desk
            .listen_now(&rows, check_copies, &self.cancellable(), |_, _| Ok(()))
            .map_err(|_| anyhow!(CHANGED))?;
        let ids: Vec<_> = rows.iter().map(|row| row.id).collect();
        let new = {
            let library = self.desk.lib.entries.read();
            ids.iter()
                .filter(|id| !library.contains_key(id))
                .copied()
                .collect()
        };
        self.commit(rows, None, None, None)?;
        cache.rebind |= moved;
        cache.files.extend(stamps);
        cache.save(self.desk)?;
        let kept = self.desk.follow_sounds(sounds::Arrival {
            files: ids
                .iter()
                .filter_map(|id| self.desk.lib.lookup(*id).ok())
                .collect(),
            new,
            unasked: true,
        })?;
        if kept > 0 {
            cache.rebind = true;
        }
        Ok(())
    }

    fn merge_entries(
        &self,
        cat: &mut Catalog,
        rows: Vec<Entry>,
        discovered: bool,
        locked_copies: &HashMap<Id, LockSource>,
    ) -> Vec<(Id, Option<Entry>)> {
        let mut undo = Vec::new();
        {
            let mut library = self.desk.lib.entries.write();
            for row in rows {
                let id = row.id;
                if discovered {
                    cat.linked_only.remove(&id.to_string());
                }
                let previous = library.get(&id).cloned();
                if let Some(entry) = library.get_mut(&id) {
                    entry.path = row.path;
                    for (k, v) in row.meta {
                        entry.meta.entry(k).or_insert(v);
                    }
                } else {
                    if cat.beatport.new_tracks_private()
                        && (discovered
                            || cat
                                .beatport
                                .roots
                                .iter()
                                .any(|root| row.path.starts_with(root)))
                    {
                        cat.lock_file(id.to_string(), LockSource::MusicFolder);
                    } else if let Some(source) = locked_copies.get(&id) {
                        cat.lock_file(id.to_string(), *source);
                    }
                    library.insert(id, row);
                }
                cat.beatport.unavailable.remove(&id);
                undo.push((id, previous));
            }
        }
        undo
    }

    pub(super) fn commit(
        &self,
        mut rows: Vec<Entry>,
        choices: Option<Decisions>,
        missing: Option<HashSet<Id>>,
        generation: Option<u64>,
    ) -> Result<()> {
        self.check()?;
        let desk = self.desk;
        let discovered = choices.is_none();
        // Automatic matches can materialize a linked file before its first
        // load. Match the normal import privacy check without marking every
        // new file as a private download. Never read audio under a write lock.
        if !discovered {
            let fresh = {
                let library = desk.lib.entries.read();
                rows.iter()
                    .filter(|r| !library.contains_key(&r.id))
                    .cloned()
                    .collect::<Vec<_>>()
            };
            if !fresh.is_empty() {
                desk.listen_now(&fresh, true, &self.cancellable(), |_, _| Ok(()))
                    .map_err(|_| anyhow!(CHANGED))?;
            }
        }
        let mut stamps = HashMap::new();
        let mut copies = vec![];
        for row in &mut rows {
            if let Ok(prior) = desk.lib.lookup(row.id)
                && prior.path != row.path
                && available_file(&prior.path)
                && scan_while(&prior.path, &self.cancellable()).is_ok_and(|e| e.id == row.id)
            {
                let other = std::mem::replace(&mut row.path, prior.path.clone());
                copies.push((row.id, other, prior.path));
            }
            stamps.insert(row.id, exchange::stamp(&row.path)?);
        }
        self.check()?;
        let _source = desk.native.resolving.lock();
        let _writer = desk.files.lock();
        ensure!(
            self.runtime().epoch.load(Ordering::Acquire) == self.epoch
                && generation.is_none_or(|g| g == desk.generation.load(Ordering::Acquire)),
            CHANGED
        );
        let mut data = desk.data.lock();
        let cat = &mut data.catalog;
        let old = cat.beatport.clone();
        let locked = cat.private_tracks.clone();
        let sources = cat.lock_sources.clone();
        let linked = cat.linked_only.clone();
        for (id, other, kept) in copies {
            cat.also_at(id, &other, &kept);
        }
        if let Some(choices) = choices {
            cat.beatport.automatic = choices.automatic;
            cat.beatport.review = choices.review;
        }
        if let Some(missing) = missing {
            cat.beatport.unavailable = missing;
        }
        let locked_copies = desk.protected_sounds(cat, &rows);
        let undo = self.merge_entries(cat, rows, discovered, &locked_copies);
        cat.beatport.stamps.extend(stamps);
        if let Err(e) = desk.store_collection(&mut data) {
            data.catalog.beatport = old;
            data.catalog.private_tracks = locked;
            data.catalog.lock_sources = sources;
            data.catalog.linked_only = linked;
            let mut library = desk.lib.entries.write();
            for (id, prev) in undo.into_iter().rev() {
                if let Some(entry) = prev {
                    library.insert(id, entry);
                } else {
                    library.remove(&id);
                }
            }
            return Err(e);
        }
        desk.generation.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }
}
