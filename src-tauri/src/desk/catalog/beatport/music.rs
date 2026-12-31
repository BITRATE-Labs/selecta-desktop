//! One local worker owns traversal, stamp cache and recording comparisons.
//! UI requests change its priorities. No transport action waits for this worker.
mod decisions;
mod queue;
#[cfg(test)]
mod tests;
mod worker;
use super::*;
use beatport::matching::{self, path_id};
use std::collections::{BTreeMap, HashSet};
use std::sync::Weak;
use std::time::{Duration, Instant};

#[derive(Default, Serialize, Clone)]
struct Progress {
    phase: &'static str,
    total: usize,
    done: usize,
    reused: usize,
    checked: usize,
    compared: usize,
    unreadable: usize,
    offline: Vec<PathBuf>,
    error: String,
    run: u64,
}

#[derive(Default)]
pub(super) struct Runtime {
    epoch: AtomicU64,
    focus: Mutex<queue::Focus>,
    progress: Mutex<Progress>,
    wake: Mutex<Option<thread::JoinHandle<()>>>,
    /// Tests take the worker's turns themselves instead of starting it.
    #[cfg(test)]
    stepped: Mutex<worker::Worker>,
}
impl Runtime {
    fn changed(&self) {
        {
            let mut progress = self.progress.lock();
            self.epoch.fetch_add(1, Ordering::AcqRel);
            progress.phase = "waiting";
        }
        if let Some(worker) = self.wake.lock().as_ref() {
            worker.thread().unpark();
        }
    }
    fn phase(&self, phase: &'static str) {
        self.progress.lock().phase = phase;
    }
}

fn local(path: &Path) -> bool {
    path.is_absolute()
        && !path.to_string_lossy().starts_with(r"\\")
        && !path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
}
fn directory(path: &Path) -> bool {
    local(path) && path.ancestors().all(available_folder)
}

fn match_counts(bp: &beatport::Choices) -> (usize, usize) {
    let mut matches = 0;
    let mut compared = 0;
    for (id, pick) in &bp.automatic {
        if bp.review.contains(id) || bp.unavailable.contains(&pick.edit) {
            continue;
        }
        matches += 1;
        compared += usize::from(pick.reason == "audio");
    }
    (matches, compared)
}

impl Desk {
    pub(crate) fn start_music_index(self: &Arc<Self>) -> Result<()> {
        let weak = Arc::downgrade(self);
        let mut guard = self.beatport.music.wake.lock();
        if guard.is_none() {
            *guard = Some(
                thread::Builder::new()
                    .name("local-music-index".into())
                    .spawn(move || worker::run(weak))?,
            );
        }
        Ok(())
    }

    pub(in crate::desk::catalog) fn scanning_music(&self) -> Option<&'static str> {
        match self.beatport.music.progress.lock().phase {
            "finding" | "indexing" => Some("folders"),
            "comparing" => Some("matches"),
            _ => None,
        }
    }

    pub(in crate::desk::catalog) fn music_idle(&self) -> bool {
        if self.grid_jobs.lock().user_paused
            || self.importing.lock().active
            || self.beatport.task.lock().active
            || self.beatport.preview.lock().is_some()
            || self.audio.armed()
            || self.native.pending.lock().iter().any(Option::is_some)
        {
            return false;
        }
        let mode = self.mode.lock();
        let Mode::Active(s) = &*mode else {
            return false;
        };
        if s.status.lock().role != Actor::Solo {
            return false;
        }
        let live = s.live.lock();
        // A preview may start beside an open recording. This reads whole files,
        // perhaps from the drive that holds the recording and the next track.
        live.recorder.is_none()
            && live.idle_for_preview()
            && live
                .audition
                .as_ref()
                .and_then(Audition::position)
                .is_none()
            && live
                .mix
                .board
                .decks
                .iter()
                .all(|d| !d.jog.moving() && (d.id == Id::default() || d.ready()))
    }

    fn music_status(&self) -> Value {
        let data = self.data.lock();
        let bp = &data.catalog.beatport;
        let (matches, compared) = match_counts(bp);
        json!({"roots":bp.roots, "private":bp.new_tracks_private(), "prefer":!bp.original_only, "progress":&*self.beatport.music.progress.lock(),
            "matches":matches,"compared":compared})
    }
    pub(super) fn music_request(&self, op: &str, v: &Value) -> Result<Value> {
        let runtime = &self.beatport.music;
        match op {
            "music_status" => return Ok(self.music_status()),
            "music_focus" => {
                runtime.focus.lock().update(v);
                return Ok(Value::Null);
            }
            "music_check" => {
                runtime.changed();
                return Ok(self.music_status());
            }
            _ => (),
        }
        let paths = if op == "music_add" {
            let Some(paths) = self.music_folders(v)? else {
                return Ok(self.music_status());
            };
            paths
        } else {
            Vec::new()
        };
        self.change_music(op, v, paths)?;
        Ok(self.music_status())
    }

    fn music_folders(&self, v: &Value) -> Result<Option<Vec<PathBuf>>> {
        let paths = if self.qa.is_empty() {
            rfd::FileDialog::new()
                .set_title("Choose music folders and their subfolders")
                .pick_folders()
        } else {
            Some(vec![self.root.join(match v["fixture"].as_str() {
                Some("second") => "LibraryTwo",
                Some("nested") => "LibraryOne/Tracks",
                _ => "LibraryOne",
            })])
        };
        if let Some(picked) = &paths {
            for p in picked {
                ensure!(
                    directory(p),
                    "Choose a local music folder on an available drive."
                );
            }
        }
        Ok(paths)
    }

    fn change_music(&self, op: &str, v: &Value, add: Vec<PathBuf>) -> Result<()> {
        let _writer = self.files.lock();
        let mut data = self.data.lock();
        let bp = &mut data.catalog.beatport;
        let prior = (bp.roots.clone(), bp.original_only, bp.private_imports);
        bp.edit_folders(op, v, add)?;
        if prior.0 != bp.roots || prior.1 != bp.original_only || prior.2 != bp.private_imports {
            if let Err(e) = self.store_collection(&mut data) {
                (
                    data.catalog.beatport.roots,
                    data.catalog.beatport.original_only,
                    data.catalog.beatport.private_imports,
                ) = prior;
                return Err(e);
            }
            if op == "music_prefer" {
                self.preferences.touched("music.prefer");
            }
            self.beatport.music.changed();
            self.generation.fetch_add(1, Ordering::Relaxed);
        }
        Ok(())
    }
}

impl crate::exchange::beatport::Choices {
    fn edit_folders(&mut self, op: &str, v: &Value, add: Vec<PathBuf>) -> Result<()> {
        match op {
            "music_add" => {
                let private = self.new_tracks_private();
                self.private_imports = Some(private);
                for p in add {
                    let key = path_id(&p);
                    if !self.roots.iter().any(|old| path_id(old) == key) {
                        self.roots.push(p);
                    }
                }
            }
            "music_remove" => {
                let index: usize = field(v, "index")?;
                let shown: PathBuf = field(v, "path")?;
                ensure!(
                    self.roots.get(index) == Some(&shown),
                    "The folder list changed. Select it again."
                );
                self.roots.remove(index);
            }
            "music_privacy" => self.private_imports = Some(field(v, "enabled")?),
            "music_prefer" => self.original_only = !field::<bool>(v, "enabled")?,
            _ => bail!("Unknown music action"),
        }
        Ok(())
    }
    fn new_tracks_private(&self) -> bool {
        self.private_imports.unwrap_or(!self.roots.is_empty())
    }
}

// The worker rechecks after each chunk of decoding. A transport request,
// new folder list or a newer source can invalidate work before publication.
struct Pass<'a> {
    desk: &'a Desk,
    epoch: u64,
}
impl<'a> Pass<'a> {
    fn runtime(&self) -> &'a Runtime {
        &self.desk.beatport.music
    }
    fn current(&self) -> bool {
        self.runtime().epoch.load(Ordering::Acquire) == self.epoch && self.desk.music_idle()
    }
    fn check(&self) -> Result<()> {
        ensure!(self.current(), "Music indexing paused");
        Ok(())
    }
    fn cancellable(&self) -> impl Fn() -> bool + '_ {
        polled(|| self.current())
    }
}
/// Ask `current` at most every 16 ms, and stay stopped once it says no.
pub(in crate::desk::catalog) fn polled(current: impl Fn() -> bool) -> impl Fn() -> bool {
    let at = std::cell::Cell::new(Instant::now());
    let paused = std::cell::Cell::new(false);
    move || {
        if at.get().elapsed() >= Duration::from_millis(16) {
            at.set(Instant::now());
            if !current() {
                paused.set(true);
            }
        }
        !paused.get()
    }
}
