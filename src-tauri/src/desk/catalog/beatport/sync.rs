//! Keeps every playlist in the signed-in account as a saved list. One
//! background thread: it never touches a deck or the audio path, waits
//! between requests, backs off when Beatport asks it to and stops as soon as
//! the account changes. Only playlists whose update date or track count
//! changed are read again, and finished playlists are kept every few seconds,
//! so an interrupted sync continues where it stopped. All names come first.
//! The playlist the DJ opens is read ahead of the others.
use super::store::{self, Busy, Offline, Remote};
use super::*;
use beatport::SavedList;
use std::collections::{BTreeSet, VecDeque};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

// Before each request the DJ waits for: the names and an opened playlist.
const PACE: Duration = Duration::from_millis(250);
// Before each request for the other playlists.
const QUIET: Duration = Duration::from_millis(800);
const EVERY: Duration = Duration::from_secs(30 * 60);
const LATER: Duration = Duration::from_secs(15 * 60);
// Every save makes the window read the library again.
const COMMIT: Duration = Duration::from_secs(12);

/// The DJ waits for another playlist. This one is read again after it.
#[derive(Debug)]
struct Ahead;
impl std::fmt::Display for Ahead {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("Another playlist is read first.")
    }
}
impl std::error::Error for Ahead {}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

#[derive(Serialize)]
struct Problem {
    name: String,
    message: String,
}
#[derive(Default, Serialize)]
pub(super) struct Sync {
    running: bool,
    done: usize,
    total: usize,
    // Unix seconds, while waiting for Beatport after a 429.
    waiting: Option<u64>,
    problems: Vec<Problem>,
    // Malformed entries left out of their playlists in this pass.
    skipped: usize,
    requests: usize,
    // Why the last pass ended early.
    stopped: Option<String>,
    // The playlist the DJ opened last.
    #[serde(skip)]
    first: Option<String>,
    // Beatport asked for a longer pause.
    #[serde(skip)]
    resting: bool,
    #[serde(skip)]
    epoch: Option<u64>,
    #[serde(skip)]
    requested: bool,
    #[serde(skip)]
    next: Option<Instant>,
    #[serde(skip)]
    worker: Option<std::thread::Thread>,
}
impl Sync {
    /// Beatport asked for a pause and the reading waits for its end.
    pub(super) fn paused(&self) -> bool {
        self.waiting.is_some()
    }
    /// Counts only, for Diagnostics. No playlist names.
    pub(super) fn summary(&self) -> Value {
        json!({"running":self.running,"done":self.done,"total":self.total,
            "problems":self.problems.len(),"skipped":self.skipped,
            "requests":self.requests,"stopped":self.stopped})
    }
}

type SavedVersions = HashMap<String, (Option<String>, String)>;

/// Finish a requested playlist before reading another page in the background.
struct PlaylistBatch<'a> {
    left: VecDeque<&'a Remote>,
    ready: Vec<SavedList>,
    last: Option<Instant>,
}

impl<'a> PlaylistBatch<'a> {
    fn contains(&self, id: &str) -> bool {
        self.ready
            .iter()
            .any(|l| l.key.strip_prefix("bp-playlist-") == Some(id))
    }

    fn next(&mut self, desk: &Desk, epoch: u64) -> Result<Option<&'a Remote>> {
        let first = desk.beatport.sync.lock().first.clone();
        if !self.ready.is_empty()
            && (first.as_ref().is_some_and(|id| self.contains(id))
                || self.last.is_none_or(|t| t.elapsed() >= COMMIT))
        {
            desk.bp_commit(epoch, std::mem::take(&mut self.ready), None, false)?;
            self.last = Some(Instant::now());
        }
        let opened = first.and_then(|id| self.left.iter().position(|r| r.id == id));
        Ok(self.left.remove(opened.unwrap_or(0)))
    }

    fn fetch(&self, desk: &Desk, epoch: u64, r: &Remote) -> Result<(SavedList, usize)> {
        let first = || desk.beatport.sync.lock().first.clone();
        let yields = || {
            desk.beatport.lists_wanted.load(Ordering::Relaxed) > 0
                || first()
                    .is_some_and(|id| self.left.iter().any(|r| r.id == id) || self.contains(&id))
        };
        let _one = desk.beatport.lists.lock();
        desk.bp_list(
            &mut |p: &str| {
                let opened = first().as_ref() == Some(&r.id);
                desk.bp_paced(p, epoch, if opened { PACE } else { QUIET }, &yields)
            },
            "playlist",
            &r.id,
            r.name.clone(),
            r.version.clone(),
        )
    }
}

impl Desk {
    pub(crate) fn start_bp_sync(self: &Arc<Self>) -> Result<()> {
        let weak = Arc::downgrade(self);
        let handle = std::thread::Builder::new()
            .name("beatport-playlists".into())
            .spawn(move || {
                loop {
                    let Some(desk) = weak.upgrade() else {
                        return;
                    };
                    if desk.bp_sync_due() {
                        desk.bp_sync_pass();
                    }
                    drop(desk);
                    std::thread::park_timeout(Duration::from_secs(5));
                }
            })?;
        self.beatport.sync.lock().worker = Some(handle.thread().clone());
        Ok(())
    }
    /// After sign-in, or Refresh when `now` is set.
    pub(super) fn wake_bp_sync(&self, now: bool) {
        let mut s = self.beatport.sync.lock();
        s.requested |= now;
        if let Some(t) = &s.worker {
            t.unpark()
        }
    }
    /// Read this playlist before the others. A finished sync starts again for
    /// it, unless Beatport asked for a pause.
    pub(super) fn bp_read_first(&self, id: &str) {
        let mut s = self.beatport.sync.lock();
        s.first = Some(id.to_owned());
        s.requested |= !s.running && !s.resting;
        if let Some(t) = &s.worker {
            t.unpark()
        }
    }
    fn bp_sync_due(&self) -> bool {
        if !(self.bp_lab() || self.bp_available()) || self.mode.lock().session().is_err() {
            return false;
        }
        let account = self.bp_account();
        if account["signed"] != true || account["signing"] == true {
            return false;
        }
        let epoch = self.bp_epoch();
        let s = self.beatport.sync.lock();
        !s.running
            && (s.requested
                || s.epoch != Some(epoch)
                || s.next.is_some_and(|t| Instant::now() >= t))
    }
    pub(super) fn bp_sync_status(&self) -> Value {
        let synced = self.data.lock().catalog.beatport.synced;
        let mut v = json!(&*self.beatport.sync.lock());
        v["synced"] = json!(synced);
        v
    }
    fn bp_sync_pass(&self) {
        let epoch = self.bp_epoch();
        {
            let mut s = self.beatport.sync.lock();
            let (worker, first) = (s.worker.take(), s.first.take());
            *s = Sync {
                running: true,
                epoch: Some(epoch),
                worker,
                first,
                ..Default::default()
            };
        }
        let started = Instant::now();
        let outcome = self.bp_sync_lists(epoch);
        let mut s = self.beatport.sync.lock();
        s.resting = outcome.as_ref().is_err_and(|e| e.is::<Busy>());
        let offline = outcome.as_ref().is_err_and(|e| e.is::<Offline>());
        s.running = false;
        s.waiting = None;
        let soon = s.resting || offline;
        s.next = Some(Instant::now() + if soon { LATER } else { EVERY });
        if let Err(e) = &outcome
            && self.bp_epoch() == epoch
        {
            s.stopped = Some(if s.resting {
                "Beatport busy · resumes in 15 min".into()
            } else if offline {
                "Can’t reach Beatport · retries in 15 min".into()
            } else {
                e.to_string()
            });
        }
        crate::logs::line(&format!(
            "beatport playlists: {} of {} checked, {} problems, {} entries skipped, {} requests, {:.1} s{}",
            s.done,
            s.total,
            s.problems.len(),
            s.skipped,
            s.requests,
            started.elapsed().as_secs_f64(),
            if outcome.is_ok() {
                ""
            } else {
                ", stopped early"
            }
        ));
    }
    fn bp_nap(&self, epoch: u64, wait: Duration, yields: &dyn Fn() -> bool) -> Result<()> {
        let end = Instant::now() + wait;
        loop {
            ensure!(self.bp_epoch() == epoch, "The Beatport account changed.");
            if yields() {
                return Err(Ahead.into());
            }
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            std::thread::sleep(left.min(Duration::from_millis(100)));
        }
    }
    // A fixed pause before every request. A 429 waits for Retry-After, or
    // 5, 10, 20... seconds without one, and gives up after six tries. A lost
    // connection gets one more try. Only the first pause can yield.
    fn bp_paced(
        &self,
        path: &str,
        epoch: u64,
        pace: Duration,
        yields: &dyn Fn() -> bool,
    ) -> Result<Value> {
        let mut wait = pace;
        let mut lost = false;
        for attempt in 0..6 {
            self.bp_nap(epoch, wait, if attempt == 0 { yields } else { &|| false })?;
            self.beatport.sync.lock().requests += 1;
            let result = self.bp_get(path, epoch);
            if !lost && result.as_ref().is_err_and(|e| e.is::<Offline>()) {
                lost = true;
                wait = Duration::from_secs(3);
                continue;
            }
            let busy = match &result {
                Err(e) => e.downcast_ref::<Busy>().map(|b| b.0),
                Ok(_) => None,
            };
            let Some(after) = busy else {
                self.beatport.sync.lock().waiting = None;
                return result;
            };
            wait = after
                .map_or(Duration::from_secs(5 << attempt), Duration::from_secs)
                .clamp(Duration::from_secs(1), Duration::from_secs(600));
            self.beatport.sync.lock().waiting = Some(unix_now() + wait.as_secs());
        }
        Err(Busy(None).into())
    }
    fn bp_sync_lists(&self, epoch: u64) -> Result<()> {
        let (remote, bad) =
            store::read_playlists(&mut |p: &str| self.bp_paced(p, epoch, PACE, &|| false))?;
        let known: SavedVersions = {
            let data = self.data.lock();
            data.catalog
                .beatport
                .sets
                .iter()
                .filter(|(k, _)| k.starts_with("bp-playlist-"))
                .map(|(k, l)| (k.clone(), (l.version.clone(), l.name.clone())))
                .collect()
        };
        {
            let mut s = self.beatport.sync.lock();
            s.total = remote.len();
            s.skipped += bad;
        }
        // Every name at once. Rekordbox's copy stands in for a playlist until
        // its tracks are read.
        let names = {
            let data = self.data.lock();
            let sets = &data.catalog.beatport.sets;
            remote
                .iter()
                .filter(|r| {
                    !sets.contains_key(&format!("bp-playlist-{}", r.id))
                        && sets
                            .get(&format!("bp-rekordbox-{}", r.id))
                            .is_none_or(|l| l.name.to_lowercase() != r.name.to_lowercase())
                })
                .map(|r| SavedList::unread(&r.id, r.name.clone()))
                .collect()
        };
        self.bp_commit(epoch, names, None, false)?;

        let mut batch = PlaylistBatch {
            ready: vec![],
            left: remote.iter().collect(),
            last: None,
        };
        while let Some(r) = batch.next(self, epoch)? {
            match self.bp_refresh_one(epoch, r, &known, &mut batch) {
                Ok(()) => (),
                Err(e) if e.is::<Ahead>() => {
                    batch.left.push_front(r);
                    continue;
                }
                Err(e) if e.is::<Busy>() || e.is::<Offline>() || self.bp_epoch() != epoch => {
                    self.bp_commit(epoch, batch.ready, None, false)?;
                    return Err(e);
                }
                Err(e) => self.beatport.sync.lock().problems.push(Problem {
                    name: r.name.clone(),
                    message: e.to_string(),
                }),
            }
            self.beatport.sync.lock().done += 1;
        }
        // An empty answer keeps the saved copies rather than removing all.
        let keep = (!remote.is_empty()).then(|| {
            remote
                .iter()
                .map(|r| format!("bp-playlist-{}", r.id))
                .collect()
        });
        self.bp_commit(epoch, batch.ready, keep, true)
    }

    fn bp_refresh_one(
        &self,
        epoch: u64,
        r: &Remote,
        known: &SavedVersions,
        batch: &mut PlaylistBatch<'_>,
    ) -> Result<()> {
        let key = format!("bp-playlist-{}", r.id);
        if let Some((version, name)) = known.get(&key)
            && version.is_some()
            && *version == r.version
        {
            if *name != r.name {
                let renamed = self.data.lock().catalog.beatport.sets.get(&key).cloned();
                batch.ready.extend(renamed.map(|l| SavedList {
                    name: r.name.clone(),
                    ..l
                }));
            }
            return Ok(());
        }
        let (list, skipped) = batch.fetch(self, epoch, r)?;
        let mut s = self.beatport.sync.lock();
        s.skipped += skipped;
        if skipped > 0 {
            s.problems.push(Problem {
                name: r.name.clone(),
                message: format!(
                    "{skipped} unavailable {} left out",
                    if skipped == 1 { "entry" } else { "entries" }
                ),
            });
        }
        batch.ready.push(list);
        Ok(())
    }

    /// Keep finished playlists. When `done`, the sync is complete and its
    /// time is recorded; lists not in `keep` then go.
    fn bp_commit(
        &self,
        epoch: u64,
        lists: Vec<SavedList>,
        keep: Option<BTreeSet<String>>,
        done: bool,
    ) -> Result<()> {
        let _one = self.beatport.lists.lock();
        self.mode.lock().session()?;
        let _writer = self.files.lock();
        ensure!(epoch == self.bp_epoch(), "The Beatport account changed.");
        let mut data = self.data.lock();
        let choices = &mut data.catalog.beatport;
        let before = (choices.sets.clone(), choices.synced);
        for l in lists {
            choices.sets.insert(l.key.clone(), l);
        }
        let n = choices.sets.len();
        if let Some(keep) = keep.filter(|_| done) {
            choices
                .sets
                .retain(|k, _| !k.starts_with("bp-playlist-") || keep.contains(k));
        }
        let removed = choices.sets.len() != n;
        if done {
            choices.synced = Some(unix_now());
        }
        beatport::cache::reconcile(&mut choices.sets);
        let changed = choices.sets != before.0;
        if !changed && !done {
            return Ok(());
        }
        if let Err(e) = self.store_collection(&mut data) {
            (data.catalog.beatport.sets, data.catalog.beatport.synced) = before;
            return Err(e);
        }
        drop(data);
        if removed {
            // A cached copy of a playlist that is gone may come back.
            self.beatport.cache.lock().take();
        }
        if changed {
            self.generation.fetch_add(1, Ordering::Relaxed);
        }
        Ok(())
    }
}
