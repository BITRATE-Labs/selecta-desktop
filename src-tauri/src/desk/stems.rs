//! Studio stems run outside the player. A long inference can only delay a
//! replacement estimate. Audio, deck changes and the instant split keep going.
use super::*;
use crossbeam_channel::{RecvTimeoutError, bounded};
use detail::cache_signature as signature;
use detail::{BYTES, CHUNK, Span};
use std::{
    io::{Read, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::Weak,
    thread,
    time::Duration,
};

mod activity;
mod scan;
mod schedule;

// A model invocation and a cache read have very different costs. Leave
// room for live audio and the OS, even if a different application starts.
const PREPARE_MIB: u64 = 2048;
const ABORT_MIB: u64 = 768;
// A helper keeps its memory between sections, so free memory excludes it.
const HELD_MIB: u64 = 1024;
// Bound resident memory for stem preparation. This is separate from the
// standard 90-minute limit for playback.
const LONGEST: usize = RATE as usize * 60 * 20;

fn slot(root: &Path, id: Id, page: usize) -> PathBuf {
    root.join("Stems-v1")
        .join(id.to_string())
        .join(format!("{page:04}.four"))
}
fn persist(root: &Path, clip: &Clip, index: usize, bytes: &[u8]) -> Result<()> {
    ensure!(bytes.len() == BYTES, "Incomplete stem segment");
    // Room IDs come from peers. Keep their generated regions on the clip
    // itself, outside the persistent cache used by local tracks and replays.
    if clip.remote() {
        return clip.detail_publish(index, bytes);
    }
    let file = slot(root, clip.id, index);
    fs::create_dir_all(file.parent().unwrap())?;
    let temp = file.with_extension("preparing");
    let mut stream = fs::File::create(&temp)?;
    stream.write_all(&signature(clip.id, index, bytes))?;
    stream.write_all(bytes)?;
    stream.flush()?;
    drop(stream);
    fs::rename(temp, file)?;
    clip.detail_publish(index, bytes)
}
fn restore(root: &Path, clip: &Clip, index: usize) -> Result<()> {
    if clip.detail_ready(index) {
        return Ok(());
    }
    let file = slot(root, clip.id, index);
    let legacy = !file.exists();
    let file = if legacy {
        file.with_extension("bin")
    } else {
        file
    };
    let stream = fs::File::open(&file)?;
    let mut block = Vec::with_capacity(BYTES + 32);
    stream.take((BYTES + 33) as u64).read_to_end(&mut block)?;
    ensure!(
        block.len() == 32 + if legacy { detail::LEGACY_BYTES } else { BYTES }
            && signature(clip.id, index, &block[32..]) == block[..32],
        "This saved stem segment has changed"
    );
    // The cache removes the sections used longest ago first.
    let _ = fs::OpenOptions::new()
        .write(true)
        .open(&file)
        .and_then(|f| f.set_modified(SystemTime::now()));
    clip.detail_publish(index, &block[32..])
}
/// Remove the sections used longest ago until the cache fits `limit` bytes.
/// Sections of `keep` tracks always stay. Returns the size left.
fn trim(cache: &Path, limit: Option<u64>, keep: &std::collections::HashSet<String>) -> u64 {
    let mut files = vec![];
    for track in fs::read_dir(cache).into_iter().flatten().flatten() {
        let kept = keep.contains(&*track.file_name().to_string_lossy());
        for f in fs::read_dir(track.path()).into_iter().flatten().flatten() {
            if let Ok(m) = f.metadata()
                && m.is_file()
            {
                let used = m.modified().unwrap_or(UNIX_EPOCH);
                files.push((used, m.len(), f.path(), kept));
            }
        }
    }
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    let Some(limit) = limit.filter(|&n| total > n) else {
        return total;
    };
    files.sort_by_key(|f| f.0);
    for (_, len, path, kept) in files {
        if total <= limit {
            break;
        }
        if !kept && fs::remove_file(&path).is_ok() {
            total -= len;
            // Succeeds once the track's last section is gone.
            let _ = fs::remove_dir(path.parent().unwrap());
        }
    }
    total
}
pub(super) fn restore_history(
    root: &Path,
    history: &History,
    clips: &HashMap<Id, Arc<Clip>>,
) -> bool {
    let mut complete = true;
    let mut tried = std::collections::HashSet::new();
    for event in &history.events {
        for d in &event.board.decks {
            if let (Some(region), Some(c)) = (d.detail, clips.get(&d.id)) {
                for i in region.regions() {
                    if tried.insert((d.id, i)) {
                        complete &= restore(root, c, i).is_ok();
                    }
                }
                complete &= region.available_for(c, d.parts, event.board.beat_fx.parts);
            }
        }
    }
    complete
}

struct Worker {
    input: ChildStdin,
    output: ChildStdout,
    process: Arc<Mutex<Child>>,
    automatic: bool,
    warm: bool,
    slow: bool,
}
struct Running {
    side: usize,
    id: Id,
    rev: u64,
    child: Weak<Mutex<Child>>,
    cancelled: bool,
}
impl Running {
    fn cancel(&mut self) {
        if !self.cancelled
            && let Some(child) = self.child.upgrade()
        {
            self.cancelled = true;
            let _ = child.lock().kill();
        }
    }
}
impl Worker {
    fn open(path: &Path, automatic: bool) -> Result<Self> {
        let mut cmd = Command::new(path);
        cmd.arg("--local-stems-v2")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if automatic {
            cmd.arg("--automatic");
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000 | 0x4000); // hidden, below normal
        }
        let mut child = cmd.spawn().context("Stem engine unavailable")?;
        Ok(Self {
            input: child.stdin.take().unwrap(),
            output: child.stdout.take().unwrap(),
            process: Arc::new(Mutex::new(child)),
            automatic,
            warm: false,
            slow: false,
        })
    }
    /// Only change the model's pool between sections. Once it needs more
    /// capacity, keep that pool until the existing idle timeout.
    fn acquire<'a>(
        slot: &'a mut Option<Self>,
        path: &Path,
        automatic: bool,
    ) -> Result<&'a mut Self> {
        if slot
            .as_ref()
            .is_some_and(|w| w.automatic && (w.slow || !automatic))
        {
            *slot = None;
            *slot = Some(Self::open(path, false)?);
        }
        if slot.is_none() {
            let limited = automatic && thread::available_parallelism().is_ok_and(|n| n.get() >= 9);
            *slot = Some(Self::open(path, limited)?);
        }
        Ok(slot.as_mut().unwrap())
    }
    fn run(&mut self, c: &Clip, i: usize) -> Result<Vec<u8>> {
        let start = std::time::Instant::now();
        self.input.write_all(&c.detail_input(i)?)?;
        let mut bytes = vec![0; BYTES];
        self.output.read_exact(&mut bytes)?;
        // Ignore initial model setup. Leave a second of headroom per six
        // seconds of music once the worker is warm.
        self.slow = self.warm && start.elapsed() > Duration::from_secs(5);
        self.warm = true;
        Ok(bytes)
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        let mut child = self.process.lock();
        let _ = child.kill();
        let _ = child.wait();
    }
}
#[derive(Clone, Default, Serialize)]
struct Progress {
    id: Id,
    rev: u64,
    enabled: bool,
    preparing: bool,
    waiting: bool,
    /// The sound needs the processor.
    paused: bool,
    waiting_audio: bool,
    ready: Vec<Span>,
    vocals: Vec<[usize; 2]>,
    active: Option<usize>,
    error: Option<String>,
}
#[derive(Default)]
struct Track {
    clip: Weak<Clip>,
    progress: Progress,
    disk: Vec<usize>,
    checked: bool,
    last: Option<Span>,
    requested: Option<std::time::Instant>,
    manual: bool,
}
impl Track {
    fn show_ready(&mut self, clip: &Clip) {
        let ready = clip.detail_ranges();
        if self.progress.ready != ready {
            self.progress.vocals = clip.vocal_ranges();
            self.progress.ready = ready;
        }
    }
    fn matches(&self, d: Deck, c: &Arc<Clip>) -> bool {
        self.progress.id == d.id
            && self.progress.rev == d.rev
            && self.clip.upgrade().is_some_and(|v| Arc::ptr_eq(c, &v))
    }
    /// A new track starts preparing when `auto` (the Studio preference).
    fn update(&mut self, d: Deck, c: &Arc<Clip>, auto: bool, enabled: bool) {
        if !self.matches(d, c) {
            *self = Self {
                clip: Arc::downgrade(c),
                progress: Progress {
                    id: d.id,
                    rev: d.rev,
                    enabled,
                    preparing: auto,
                    ..Default::default()
                },
                ..Default::default()
            };
        }
    }
}
#[derive(Default)]
struct State {
    tracks: [Track; DECKS],
    hints: [Option<schedule::Hints>; DECKS],
    turn: usize,
    /// Hold new estimates for this session. Cached audio stays available.
    paused: bool,
    busy: bool,
    /// A helper process holds its memory.
    open: bool,
    running: Option<Running>,
    activity: activity::Meter,
}
pub(super) struct Jobs {
    state: Mutex<State>,
    exe: PathBuf,
    available: bool,
}
impl Jobs {
    // The UI may identify a useful position before this worker sees the
    // new clip. Keep the selection identity alongside its suggestions.
    pub(super) fn set_hints(
        &self,
        side: usize,
        id: Id,
        rev: u64,
        positions: &[usize],
        pending: Option<usize>,
    ) {
        if let Some(slot) = self.state.lock().hints.get_mut(side) {
            *slot = Some(schedule::Hints {
                id,
                rev,
                positions: std::array::from_fn(|i| positions.get(i).copied()),
                pending,
            });
        }
    }

    pub fn new(app: &Path) -> Self {
        let root = app.join("StemEngine");
        let exe = root.join("SelectaParts.exe");
        let available = crate::flags::on(crate::flags::Flag::Stems)
            && exe.is_file()
            && root.join("htdemucs_fixed.onnx").is_file()
            && root.join("onnxruntime.dll").is_file();
        Self {
            exe,
            available,
            state: Mutex::default(),
        }
    }
    pub fn view(&self, board: &Board) -> Value {
        let state = self.state.lock();
        let progress = std::array::from_fn::<_, DECKS, _>(|i| {
            let p = &state.tracks[i].progress;
            let d = board.decks[i];
            (d.ready()
                && p.rev == d.rev
                && p.id == d.id
                && (p.preparing || p.error.is_some() || !p.ready.is_empty() || !p.enabled))
                .then_some(p)
        });
        let activity = state
            .running
            .as_ref()
            .filter(|run| !run.cancelled)
            .map(|_| state.activity.view());
        json!({"available":self.available,"decks":progress,"activity":activity,"paused":state.paused})
    }
}
struct Task {
    side: usize,
    clip: Arc<Clip>,
    page: usize,
    rev: u64,
    compute: bool,
    automatic: bool,
}
enum Section {
    Saved,
    Deferred,
}

impl Task {
    fn matches(&self, track: &Track) -> bool {
        track.progress.rev == self.rev && track.clip.ptr_eq(&Arc::downgrade(&self.clip))
    }

    fn prepare(
        &self,
        target: &Weak<Desk>,
        worker: &mut Option<Worker>,
        root: &Path,
    ) -> Result<Section> {
        let desk = target.upgrade().context("Session ended")?;
        // The queue may already have handed us a section when Pause arrives.
        if desk.stems.state.lock().paused {
            return Ok(Section::Deferred);
        }
        let helper = Worker::acquire(worker, &desk.stems.exe, self.automatic);
        let mut state = desk.stems.state.lock();
        // Starting the helper can take time. Accept the section under the
        // same lock as Pause, then let it finish without holding any locks.
        if state.paused {
            return Ok(Section::Deferred);
        }
        let helper = helper?;
        let track = &state.tracks[self.side];
        ensure!(
            self.matches(track) && track.progress.preparing,
            "Preparation stopped"
        );
        let child = Arc::downgrade(&helper.process);
        state.activity.begin(&child);
        state.running = Some(Running {
            side: self.side,
            id: self.clip.id,
            rev: self.rev,
            child,
            cancelled: false,
        });
        drop(state);
        drop(desk);
        let bytes = helper.run(&self.clip, self.page)?;
        persist(root, &self.clip, self.page, &bytes)?;
        Ok(Section::Saved)
    }

    fn finish(&self, state: &mut State, result: Result<Section>, cancelled: bool) {
        state.busy = false;
        let job = &mut state.tracks[self.side];
        if !self.matches(job) {
            return;
        }
        // Together, so the section never looks empty in between.
        job.progress.active = None;
        job.show_ready(&self.clip);
        if cancelled || !job.progress.preparing || matches!(result, Ok(Section::Deferred)) {
            return;
        }
        job.disk.retain(|i| *i != self.page);
        if let Err(e) = result {
            job.progress.error = Some(format!("Studio stems stopped ({e})"));
            job.progress.preparing = false;
        } else {
            job.progress.error = None;
        }
    }
}

fn focus(d: Deck) -> usize {
    (d.pos as usize).min(d.length.saturating_sub(1)) / CHUNK
}
fn deck_sources(mix: &Mixer, solo: bool) -> (Board, [Option<Arc<Clip>>; DECKS]) {
    if solo {
        let (_, _, board, clips) = mix.forecast();
        (board, clips)
    } else {
        // Room readiness describes what is playing, even with a queued load.
        (mix.board, mix.clips.clone())
    }
}
fn choose_page(
    disk: &[usize],
    target: Option<usize>,
    at: usize,
    can_compute: bool,
) -> Option<(usize, bool)> {
    if disk.contains(&at) {
        Some((at, false))
    } else if let Some(target) = target
        && disk.contains(&target)
    {
        Some((target, false))
    } else if let Some(target) = target
        && can_compute
    {
        Some((target, true))
    } else {
        disk.iter()
            .min_by_key(|k| k.abs_diff(at))
            .map(|&page| (page, false))
    }
}
fn stem_order(d: Deck, hints: predict::Hints) -> Vec<usize> {
    let at = focus(d);
    let count = d.length.div_ceil(CHUNK);
    let mut pages = Vec::with_capacity(40);
    let mut add = |i| {
        if i < count && !pages.contains(&i) {
            pages.push(i);
        }
    };
    add(at);
    add(if d.jog.reverse {
        at.saturating_sub(1)
    } else {
        at + 1
    });
    if d.looping() {
        add(d.loop_in as usize / CHUNK);
    }
    // A section's center matters more than the shoulders of another one.
    // Include the prior chunk so a backward nudge can keep Studio quality.
    let marks = predict::landmarks(d.marks, d.length, hints)
        .map(|frame| frame / CHUNK)
        .collect::<Vec<_>>();
    for &p in &marks {
        add(p);
    }
    add(at.saturating_sub(1));
    for p in marks {
        add(p + 1);
        add(p.saturating_sub(1));
    }
    pages
}
fn next(c: &Clip, at: usize, order: &[usize]) -> Option<usize> {
    let count = c.detail_len();
    order
        .iter()
        .copied()
        .chain(at..count)
        .chain(0..at)
        .find(|&i| i < count && !c.detail_ready(i) && c.detail_input_ready(i))
}
fn files(root: &Path, clip: &Clip) -> Vec<usize> {
    let mut pages = vec![];
    if clip.remote() {
        return pages;
    }
    if let Ok(list) = fs::read_dir(slot(root, clip.id, 0).parent().unwrap()) {
        for row in list.flatten() {
            let p = row.path();
            if p.extension().is_some_and(|x| x == "four")
                && let Some(k) = p
                    .file_stem()
                    .and_then(|v| v.to_str())
                    .and_then(|v| v.parse().ok())
                    .filter(|&k| k < clip.detail_len())
            {
                pages.push(k)
            }
        }
    }
    pages
}
impl Desk {
    /// Fit the stems cache to the preference, or empty it, keeping every
    /// track on a deck or being prepared. Never call from the audio thread.
    fn trim_stems(&self, clear: bool) -> u64 {
        let gb = self.preferences.get().stem_cache;
        let limit = if clear {
            Some(0)
        } else {
            (gb > 0).then(|| u64::from(gb) << 30)
        };
        let keep = {
            let st = self.stems.state.lock();
            st.tracks
                .iter()
                .filter(|t| t.clip.strong_count() > 0)
                .map(|t| t.progress.id)
                .chain(st.running.as_ref().map(|r| r.id))
                .map(|id| id.to_string())
                .collect()
        };
        trim(&self.root.join("Stems-v1"), limit, &keep)
    }
    /// The cache size in bytes, after an optional new limit or clear.
    pub(super) fn stem_cache(&self, v: &Value) -> Result<Value> {
        if let Some(gb) = v["limit"].as_u64() {
            self.preferences.stem_cache(u8::try_from(gb)?)?;
        }
        Ok(json!(self.trim_stems(v["clear"] == true)))
    }
    fn stem_defaults(&self, c: &Clip, solo: bool) -> (bool, bool) {
        let studio = self.preferences.get().studio;
        (
            studio && self.stems.available && c.frames() <= LONGEST,
            solo || studio,
        )
    }
    pub(super) fn stem_request(&self, v: &Value) -> Result<()> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Stems),
            "Studio stems are off in this build"
        );
        let action: &str = v["action"].as_str().context("Choose a stem action")?;
        if action == "pause_work" {
            ensure!(self.stems.available, "Studio stems are unavailable");
            self.stems.state.lock().paused = field(v, "paused")?;
            return Ok(());
        }
        let side: usize = field(v, "side")?;
        let mode = self.mode.lock();
        let s = mode.session()?;
        let solo = s.status.lock().role == Actor::Solo;
        let (board, clips) = deck_sources(&s.live.lock().mix, solo);
        let d = *board.decks.get(side).context("Choose a deck")?;
        ensure!(
            d.ready() && d.id == field::<Id>(v, "id")? && d.rev == field::<u64>(v, "rev")?,
            "This track changed"
        );
        let c = clips[side].as_ref().context("Waiting for track audio")?;
        ensure!(c.id == d.id, "This track changed");
        let (auto, enabled) = self.stem_defaults(c, solo);
        let mut state = self.stems.state.lock();
        let job = &mut state.tracks[side];
        job.update(d, c, auto, enabled);
        match action {
            "prepare" => {
                ensure!(self.stems.available, crate::missing_files(&self.app_dir));
                ensure!(c.frames() <= LONGEST, "Studio stems: 20 minutes at most");
                job.manual = true;
                job.progress.enabled = true;
                job.progress.preparing = true;
                job.progress.error = None;
            }
            "quick" => job.progress.enabled = false,
            "studio" => job.progress.enabled = true,
            "pause" => job.progress.preparing = false,
            _ => bail!("Unknown stem option"),
        }
        if !solo {
            s.studio_enabled(side, &d, c, job.progress.enabled);
        }
        Ok(())
    }
    fn check_worker(&self) {
        // The inference thread can be blocked on the pipe while the OS is
        // busy. Cancellation must work even then, without waiting for it.
        let Some(mode) = self.mode.try_lock() else {
            return;
        };
        let board = if let Ok(session) = mode.session() {
            let solo = match session.status.try_lock() {
                Some(status) => status.role == Actor::Solo,
                None => return,
            };
            let Some(live) = session.live.try_lock() else {
                return;
            };
            Some(deck_sources(&live.mix, solo).0)
        } else {
            None
        };
        drop(mode);
        let mut state = self.stems.state.lock();
        let State {
            running,
            tracks,
            activity,
            ..
        } = &mut *state;
        let Some(run) = running else { return };
        let deck = board.as_ref().map(|b| b.decks[run.side]);
        let keep = deck.is_some_and(|d| d.rev == run.rev && d.id == run.id)
            && tracks[run.side].progress.preparing;
        // One section keeps four threads busy for seconds, so stop it at once.
        if !keep || self.health.strained() || !preload::headroom(ABORT_MIB) {
            run.cancel();
        } else if !run.cancelled {
            activity.sample(&run.child);
        }
    }
    pub(super) fn stem_workers(self: &Arc<Self>) -> Result<()> {
        if !crate::flags::on(crate::flags::Flag::Stems) {
            return Ok(());
        }
        let weak = Arc::downgrade(self);
        let (tx, rx) = bounded(1);
        let root = self.root.clone();
        let target = weak.clone();
        thread::Builder::new()
            .name("stem-model".into())
            .spawn(move || {
                let mut worker: Option<Worker> = None;
                if let Some(desk) = target.upgrade() {
                    desk.trim_stems(false);
                }
                loop {
                    let t: Task = match rx.recv_timeout(Duration::from_secs(10)) {
                        Ok(t) => t,
                        Err(RecvTimeoutError::Timeout) => {
                            worker = None;
                            if let Some(desk) = target.upgrade() {
                                desk.stems.state.lock().open = false;
                            }
                            continue;
                        }
                        Err(RecvTimeoutError::Disconnected) => break,
                    };
                    let result = t.prepare(&target, &mut worker, &root);
                    let cancelled = target
                        .upgrade()
                        .and_then(|d| d.stems.state.lock().running.take())
                        .is_some_and(|task| task.cancelled);
                    if result.is_err() || cancelled {
                        worker = None
                    }
                    let Some(desk) = target.upgrade() else { break };
                    let saved = matches!(result, Ok(Section::Saved));
                    {
                        let mut state = desk.stems.state.lock();
                        state.open = worker.is_some();
                        t.finish(&mut state, result, cancelled);
                    }
                    if saved && !t.clip.remote() {
                        desk.trim_stems(false);
                    }
                }
            })?;
        thread::Builder::new()
            .name("stem-queue".into())
            .spawn(move || {
                while let Some(desk) = weak.upgrade() {
                    desk.check_worker();
                    if let Some(task) = desk.stem_scan()
                        && tx.try_send(task).is_err()
                    {
                        return;
                    }
                    drop(desk);
                    thread::sleep(Duration::from_millis(100));
                }
            })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
