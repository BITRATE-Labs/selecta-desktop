//! Opt-in local intake for completed purchases. The Beatport panel requests
//! bounded work only while it is open. No background service or provider login.
use super::super::rekordbox::LocalCopy;
use super::*;
use std::collections::{BTreeMap, HashSet};
use std::time::{Duration, Instant};

const BATCH: usize = 24;

#[derive(PartialEq, Eq)]
enum Check {
    Waiting,
    Done,
    Unreadable,
}
struct FileState {
    stamp: String,
    seen: Instant,
    check: Check,
}
#[derive(Default)]
struct Inbox {
    folder: PathBuf,
    stamp: Option<std::time::SystemTime>,
    generation: u64,
    files: BTreeMap<PathBuf, FileState>,
    after: Option<PathBuf>,
    inspected: Option<Instant>,
}

#[derive(Default)]
pub(super) struct Purchases {
    active: AtomicU64,
    inbox: Mutex<Inbox>,
}

impl Purchases {
    pub(super) fn current(&self, id: u64) -> bool {
        id != 0 && self.active.load(Ordering::Acquire) == id
    }
    pub(super) fn close(&self, id: u64) {
        let _ = self
            .active
            .compare_exchange(id, 0, Ordering::AcqRel, Ordering::Relaxed);
    }
}

impl Inbox {
    // Start after the previous batch. Locked browser files can stay open for
    // minutes. They must never hold a completed purchase behind them.
    fn batch(&self, settle: Duration) -> Vec<PathBuf> {
        use std::ops::Bound::{Excluded, Unbounded};
        let start = self.after.as_ref().map_or(Unbounded, Excluded);
        self.files
            .range::<PathBuf, _>((start, Unbounded))
            .chain(
                self.files
                    .iter()
                    .take_while(|(p, _)| Some(*p) <= self.after.as_ref()),
            )
            .filter(|(_, s)| s.check == Check::Waiting && s.seen.elapsed() >= settle)
            .take(BATCH)
            .map(|(p, _)| p.clone())
            .collect()
    }

    // Ignore browser partials and links. Only inspect filenames in the chosen
    // directory, never a download cache or its subdirectories.
    fn refresh(&mut self, path: &Path, generation: u64, current: &dyn Fn() -> bool) -> Result<()> {
        ensure!(
            available_folder(path),
            "Choose an available local purchases folder."
        );
        if self.folder != path {
            *self = Self {
                folder: path.to_owned(),
                ..Self::default()
            };
        }
        let version = path
            .metadata()
            .and_then(|d| d.modified())
            .context("The purchases folder is unavailable.")?;
        // A browser can rename its partial file in the same filesystem clock
        // tick as the last scan. Only reuse a listing taken after that tick.
        let reusable = version
            .elapsed()
            .is_ok_and(|age| age >= Duration::from_secs(2));
        if self.stamp.as_ref() == Some(&version)
            && self.generation == generation
            // Updating a file in place need not change the directory time.
            // Recheck failed and incomplete files now, stable ones occasionally.
            && self.inspected.is_some_and(|t| t.elapsed() < Duration::from_secs(30))
            && self.files.iter().all(|(p, f)| f.check == Check::Done ||
                (available_file(p) && exchange::stamp(p).ok().as_ref() == Some(&f.stamp)))
        {
            return Ok(());
        }
        let tree = music_folder(path, false, |_| {
            ensure!(current(), "Folder check paused");
            Ok(())
        })
        .context("Could not check the purchases folder.")?;
        // If transport starts partway through this scan, enumerate again
        // after it stops instead of caching an incomplete directory.
        self.stamp = None;
        let mut latest = BTreeMap::new();
        for (i, file) in tree.songs.into_iter().enumerate() {
            if i.is_multiple_of(128) {
                ensure!(current(), "Folder check paused");
            }
            if file
                .file_name()
                .is_none_or(|s| s.to_string_lossy().starts_with('.'))
            {
                continue;
            }
            let Ok(stamp) = exchange::stamp(&file) else {
                continue;
            };
            let state = match self.files.remove(&file) {
                Some(s) if s.stamp == stamp && self.generation == generation => s,
                _ => FileState {
                    stamp,
                    seen: Instant::now(),
                    check: Check::Waiting,
                },
            };
            latest.insert(file, state);
        }
        self.inspected = Some(Instant::now());
        self.files = latest;
        self.generation = generation;
        self.stamp = (reusable && tree.errors == 0).then_some(version);
        Ok(())
    }
}

// A browser must finish writing before we inspect a track. Keep this handle
// until the last identity check, including a new scan on the worker.
pub(super) fn stable_reader(path: &Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ
    }
    options.open(path)
}

impl Desk {
    pub(super) fn set_purchases(&self, enabled: bool) -> Result<Value> {
        let folder = if enabled {
            let path = if self.qa.is_empty() {
                let Some(p) = rfd::FileDialog::new()
                    .set_title("Where do you save Beatport purchases?")
                    .pick_folder()
                else {
                    return Ok(Value::Null);
                };
                p
            } else {
                self.root.join("Purchases")
            };
            ensure!(
                path.is_absolute()
                    && !path.to_string_lossy().starts_with(r"\\")
                    && available_folder(&path),
                "Choose a local folder for purchased tracks."
            );
            Some(path)
        } else {
            None
        };
        let _writer = self.files.lock();
        let mut data = self.data.lock();
        if folder == data.catalog.beatport.purchases {
            return Ok(json!(folder));
        }
        // The save releases `data`, so the panel can already open a ticket for
        // the new folder. End only the ticket from before this change.
        let ticket = self.beatport.purchases.active.load(Ordering::Acquire);
        let previous = std::mem::replace(&mut data.catalog.beatport.purchases, folder.clone());
        if let Err(e) = self.store_collection(&mut data) {
            data.catalog.beatport.purchases = previous;
            return Err(e);
        }
        self.preferences.touched("beatport.purchases");
        self.beatport.purchases.close(ticket);
        Ok(json!(folder))
    }

    pub(super) fn open_purchases(&self) -> Result<Value> {
        let id = self.serial.fetch_add(1, Ordering::Relaxed);
        let data = self.data.lock();
        ensure!(
            data.catalog.beatport.purchases.is_some(),
            "Choose a purchases folder first."
        );
        self.beatport.purchases.active.store(id, Ordering::Release);
        Ok(json!(id))
    }

    fn can_check_purchases(&self, ticket: u64) -> bool {
        if !self.beatport.purchases.current(ticket)
            || self.grid_jobs.lock().user_paused
            || self.importing.lock().active
            || self.beatport.task.lock().active
            || self.beatport.preview.lock().is_some()
            || self.audio.armed()
        {
            return false;
        }
        let mode = self.mode.lock();
        let Ok(session) = mode.session() else {
            return false;
        };
        if session.status.lock().role != Actor::Solo {
            return false;
        }
        let live = session.live.lock();
        live.recorder.is_none()
            && live.idle_for_preview()
            && live
                .audition
                .as_ref()
                .and_then(Audition::position)
                .is_none()
    }

    pub(super) fn check_purchases(&self, ticket: u64, settle: Duration) -> Result<Value> {
        let paused = json!({"paused":true,"added":0});
        let Some(mut inbox) = self.beatport.purchases.inbox.try_lock() else {
            return Ok(paused);
        };
        if !self.can_check_purchases(ticket) {
            return Ok(paused);
        }
        let folder = self
            .data
            .lock()
            .catalog
            .beatport
            .purchases
            .clone()
            .context("Choose a purchases folder first.")?;
        let generation = self.generation.load(Ordering::Acquire);
        if let Err(e) = inbox.refresh(&folder, generation, &|| self.can_check_purchases(ticket)) {
            if !self.can_check_purchases(ticket) {
                return Ok(paused);
            }
            return Err(e);
        }
        let mut ready = Vec::new();
        let began = Instant::now();
        let mut unique = HashSet::new();
        let mut held = Vec::new();
        let mut complete = Vec::new();
        for path in &inbox.batch(settle) {
            if !self.can_check_purchases(ticket) {
                return Ok(paused);
            }
            if began.elapsed() > Duration::from_millis(750) {
                break;
            }
            inbox.after = Some(path.clone());
            let Some(state) = inbox.files.get_mut(path) else {
                continue;
            };
            if !available_file(path) {
                continue;
            }
            let Ok(guard) = stable_reader(path) else {
                continue;
            };
            if exchange::stamp(path).ok().as_ref() != Some(&state.stamp) {
                continue;
            }
            let checkpoints = std::cell::Cell::new(0u32);
            let interrupted = std::cell::Cell::new(false);
            let current = || {
                checkpoints.set(checkpoints.get().wrapping_add(1));
                if !self.beatport.purchases.current(ticket)
                    || (checkpoints.get().is_multiple_of(64) && !self.can_check_purchases(ticket))
                {
                    interrupted.set(true);
                }
                !interrupted.get()
            };
            let result = scan_matching(
                path,
                |e| beatport::file_id(e).is_some_and(|id| self.purchase_wanted(e, &id)),
                &current,
            );
            if interrupted.get() {
                return Ok(paused);
            }
            let mut recording = match result {
                Ok(Some(e)) => e,
                other => {
                    state.check = if other.is_err() {
                        Check::Unreadable
                    } else {
                        Check::Done
                    };
                    continue;
                }
            };
            let Some(number) = beatport::file_id(&recording) else {
                state.check = Check::Done;
                continue;
            };
            if unique.contains(&recording.id) {
                state.check = Check::Done;
                continue;
            }
            // Reject a truncated or invalid file before adding a library entry.
            // Limits and channel checks are shared with a deck load.
            let valid = verified_frames_while(&recording, &current).is_ok_and(|frames| {
                let declared = recording
                    .meta
                    .get("TotalTime")
                    .and_then(|s| s.parse::<f64>().ok())
                    .unwrap_or_default();
                frames > 0 && (declared <= 0. || (declared - frames as f64 / HZ).abs() <= 1.)
            });
            if interrupted.get() || !self.can_check_purchases(ticket) {
                return Ok(paused);
            }
            if !valid {
                state.check = Check::Unreadable;
                continue;
            }
            unique.insert(recording.id);
            if exchange::stamp(path).ok().as_ref() != Some(&state.stamp) {
                continue;
            }
            beatport::name_from_file(&mut recording, &number);
            complete.push(path.clone());
            ready.push((recording, Some(number)));
            held.push(guard);
        }
        let added = ready.len();
        if added > 0 {
            if !self.can_check_purchases(ticket)
                || self.generation.load(Ordering::Acquire) != generation
            {
                return Ok(paused);
            }
            self.write_copies(ready, None, Some(ticket))?;
            for path in complete {
                if let Some(s) = inbox.files.get_mut(&path) {
                    s.check = Check::Done
                }
            }
            inbox.generation = self.generation.load(Ordering::Acquire);
        }
        let pending = inbox.files.values().any(|f| f.check == Check::Waiting);
        let unreadable = inbox
            .files
            .values()
            .filter(|f| f.check == Check::Unreadable)
            .count();
        Ok(json!({"added":added,"pending":pending,"unreadable":unreadable}))
    }

    fn purchase_wanted(&self, entry: &Entry, number: &str) -> bool {
        // Never let a browser download displace an existing choice. A number
        // alone could be a date. Require a known missing ID or a provider tag.
        let known = self.native.beatport_copy(number);
        if known.is_some_and(|kind| !matches!(kind, LocalCopy::Missing)) {
            return false;
        }
        let data = self.data.lock();
        let cat = &data.catalog;
        let bp = &cat.beatport;
        if bp.pinned.contains_key(number)
            || bp.automatic.contains_key(number)
            || bp.files.contains_key(&entry.id)
            || bp.files.values().any(|id| id == number)
            || bp.pinned.values().any(|edit| *edit == Some(entry.id))
        {
            return false;
        }
        let xml = cat.linked.as_ref().filter(|s| !s.native).and_then(|s| {
            s.items
                .values()
                .filter_map(LocalCopy::from_row)
                .find_map(|(id, state)| (id == number).then_some(state))
        });
        if xml.is_some_and(|kind| !matches!(kind, LocalCopy::Missing)) {
            return false;
        }
        entry.meta.contains_key("BeatportTag")
            || known.is_some()
            || xml.is_some()
            || bp
                .sets
                .values()
                .any(|list| list.items.iter().any(|t| t.id == number))
    }
}
