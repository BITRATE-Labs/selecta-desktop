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

pub(super) fn run(weak: Weak<Desk>) {
    crate::desk::preload::lower_worker_priority();
    let mut cache = None;
    let mut last = None;
    let mut next = Instant::now();
    let mut retry = Duration::from_millis(850);
    let mut settling = false;
    loop {
        thread::park_timeout(retry);
        let Some(desk) = weak.upgrade() else { return };
        let rt = &desk.beatport.music;
        let epoch = rt.epoch.load(Ordering::Acquire);
        let generation = desk.generation.load(Ordering::Acquire);
        let refresh = last.is_none_or(|(prior, _)| prior != epoch) || next <= Instant::now();
        if !refresh && last == Some((epoch, generation)) {
            continue;
        }
        let roots = desk.data.lock().catalog.beatport.roots.clone();
        let interval = if roots.is_empty() {
            Duration::from_secs(300)
        } else {
            Duration::from_secs(30)
        };
        if roots.is_empty()
            && last.is_some_and(|(e, _)| e == epoch)
            && last == Some((epoch, generation))
        {
            next = Instant::now() + interval;
            continue;
        }
        let pass = Pass { desk: &desk, epoch };
        if !pass.current() {
            if !roots.is_empty() {
                rt.phase("paused");
            }
            continue;
        }
        let cache = cache.get_or_insert_with(|| Cache::open(&desk));
        let changed = last != Some((epoch, generation));
        let pair_count = cache.pairs.len();
        let mut soon = settling && !refresh;
        let result = (|| -> Result<()> {
            let mut rematch = changed || cache.rebind;
            if refresh {
                let run = rt.progress.lock().run + 1;
                *rt.progress.lock() = Progress {
                    run,
                    phase: "finding",
                    ..Default::default()
                };
                if !roots.is_empty() || !cache.files.is_empty() {
                    rematch |= pass.walk(&roots, cache, &mut soon)?;
                }
            }
            if rematch {
                pass.check()?;
                pass.decide(cache, false)?;
                pass.rebind(cache)?;
                if cache.pairs.len() != pair_count {
                    cache.save(&desk)?;
                }
            }
            Ok(())
        })();
        retry = Duration::from_millis(850);
        match result {
            Err(_) if !pass.current() => {
                rt.phase("paused");
                continue;
            }
            Err(error) => {
                let mut p = rt.progress.lock();
                p.phase = "error";
                p.error = format!("{error:#}");
                retry = Duration::from_secs(5);
                continue;
            }
            Ok(()) => {
                let mut p = rt.progress.lock();
                if epoch != rt.epoch.load(Ordering::Acquire) {
                    continue;
                }
                p.phase = if soon { "settling" } else { "ready" };
                p.error.clear();
            }
        }
        // A concurrent load or linked library may have arrived during this
        // pass. Only acknowledge the inputs we actually saw.
        last = Some((epoch, generation));
        if refresh {
            // Rematching a new playlist must not cancel or postpone a
            // scheduled rescan of files that were still being written.
            settling = soon;
            next = Instant::now()
                + if soon {
                    Duration::from_secs(3)
                } else {
                    interval
                };
        }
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
        self.commit(rows, None, None, None)?;
        cache.rebind |= moved;
        cache.files.extend(stamps);
        cache.save(self.desk)?;
        Ok(())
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
        let mut stamps = HashMap::new();
        for row in &mut rows {
            if let Ok(prior) = desk.lib.lookup(row.id)
                && prior.path != row.path
                && available_file(&prior.path)
                && scan_while(&prior.path, &self.cancellable()).is_ok_and(|e| e.id == row.id)
            {
                row.path = prior.path;
            }
            stamps.insert(row.id, exchange::stamp(&row.path)?);
        }
        self.check()?;
        let _source = desk.native.resolving.lock();
        let _writer = desk.files.lock();
        ensure!(
            self.runtime().epoch.load(Ordering::Acquire) == self.epoch
                && generation.is_none_or(|g| g == desk.generation.load(Ordering::Acquire)),
            "Library changed during scanning"
        );
        let mut data = desk.data.lock();
        let cat = &mut data.catalog;
        let old = cat.beatport.clone();
        let locked = cat.private_tracks.clone();
        let linked = cat.linked_only.clone();
        if let Some(choices) = choices {
            cat.beatport.automatic = choices.automatic;
            cat.beatport.review = choices.review;
        }
        if let Some(missing) = missing {
            cat.beatport.unavailable = missing;
        }
        let mut undo = Vec::new();
        {
            let mut library = desk.lib.entries.write();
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
                    cat.private_tracks.insert(id.to_string());
                    library.insert(id, row);
                }
                cat.beatport.unavailable.remove(&id);
                undo.push((id, previous));
            }
        }
        cat.beatport.stamps.extend(stamps);
        if let Err(e) = desk
            .collection_bytes(&mut data)
            .and_then(|b| desk.store_collection(b))
        {
            data.catalog.beatport = old;
            data.catalog.private_tracks = locked;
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
