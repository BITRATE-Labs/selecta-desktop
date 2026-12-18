//! Keeps every playlist in the signed-in account as a saved list. One
//! background thread: it never touches a deck or the audio path, waits
//! between requests, backs off when Beatport asks it to and stops as soon as
//! the account changes. Only playlists whose update date or track count
//! changed are read again, and each finished playlist is kept at once, so an
//! interrupted sync continues where it stopped.
use super::store::{self, Busy};
use super::*;
use beatport::SavedList;
use std::collections::BTreeSet;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const PACE: Duration = Duration::from_millis(250);
const EVERY: Duration = Duration::from_secs(30 * 60);
const LATER: Duration = Duration::from_secs(15 * 60);
const COMMIT: Duration = Duration::from_secs(4);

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
    /// Counts only, for Diagnostics. No playlist names.
    pub(super) fn summary(&self) -> Value {
        json!({"running":self.running,"done":self.done,"total":self.total,
            "problems":self.problems.len(),"skipped":self.skipped,
            "requests":self.requests,"stopped":self.stopped})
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
            let worker = s.worker.take();
            *s = Sync {
                running: true,
                epoch: Some(epoch),
                worker,
                ..Default::default()
            };
        }
        let started = Instant::now();
        let outcome = self.bp_sync_lists(epoch);
        let mut s = self.beatport.sync.lock();
        let busy = outcome.as_ref().is_err_and(|e| e.is::<Busy>());
        s.running = false;
        s.waiting = None;
        s.next = Some(Instant::now() + if busy { LATER } else { EVERY });
        if let Err(e) = &outcome
            && self.bp_epoch() == epoch
        {
            s.stopped = Some(if busy {
                "Beatport is busy. Selecta continues in 15 minutes.".into()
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
    fn bp_nap(&self, epoch: u64, wait: Duration) -> Result<()> {
        let end = Instant::now() + wait;
        loop {
            ensure!(self.bp_epoch() == epoch, "The Beatport account changed.");
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            std::thread::sleep(left.min(Duration::from_millis(100)));
        }
    }
    // A fixed pause before every request. A 429 waits for Retry-After, or
    // 5, 10, 20... seconds without one, and gives up after six tries.
    fn bp_paced(&self, path: &str, epoch: u64) -> Result<Value> {
        let mut wait = PACE;
        for attempt in 0..6 {
            self.bp_nap(epoch, wait)?;
            self.beatport.sync.lock().requests += 1;
            let result = self.bp_get(path, epoch);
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
        let mut get = |p: &str| self.bp_paced(p, epoch);
        let (remote, bad) = store::read_playlists(&mut get)?;
        let known: HashMap<String, (Option<String>, String)> = {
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
        let mut batch: Vec<SavedList> = Vec::new();
        let mut last = Instant::now();
        for r in &remote {
            let key = format!("bp-playlist-{}", r.id);
            match known.get(&key) {
                Some((version, name)) if version.is_some() && *version == r.version => {
                    if *name != r.name {
                        let renamed = self.data.lock().catalog.beatport.sets.get(&key).cloned();
                        batch.extend(renamed.map(|l| SavedList {
                            name: r.name.clone(),
                            ..l
                        }));
                    }
                }
                _ => {
                    let read = {
                        let _one = self.beatport.lists.lock();
                        self.bp_list(
                            &mut get,
                            "playlist",
                            &r.id,
                            r.name.clone(),
                            r.version.clone(),
                        )
                    };
                    match read {
                        Ok((list, skipped)) => {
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
                            batch.push(list);
                        }
                        Err(e) if e.is::<Busy>() || self.bp_epoch() != epoch => {
                            self.bp_commit(epoch, batch, None, false)?;
                            return Err(e);
                        }
                        Err(e) => self.beatport.sync.lock().problems.push(Problem {
                            name: r.name.clone(),
                            message: e.to_string(),
                        }),
                    }
                }
            }
            self.beatport.sync.lock().done += 1;
            if !batch.is_empty() && last.elapsed() >= COMMIT {
                self.bp_commit(epoch, std::mem::take(&mut batch), None, false)?;
                last = Instant::now();
            }
        }
        // An empty answer keeps the saved copies rather than removing all.
        let keep = (!remote.is_empty()).then(|| {
            remote
                .iter()
                .map(|r| format!("bp-playlist-{}", r.id))
                .collect()
        });
        self.bp_commit(epoch, batch, keep, true)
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
        if let Err(e) = self
            .collection_bytes(&mut data)
            .and_then(|b| self.store_collection(b))
        {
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
