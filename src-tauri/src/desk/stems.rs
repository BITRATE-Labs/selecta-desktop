//! Studio stems run outside the player. A long inference can only delay a
//! replacement estimate. Audio, deck changes and the instant split keep going.
use super::*;
use crossbeam_channel::{RecvTimeoutError, bounded};
use detail::{BYTES, CHUNK, Span};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::Weak,
    thread,
    time::Duration,
};

// A model invocation and a cache read have very different costs. Leave
// room for live audio and the OS, even if a different application starts.
const PREPARE_MIB: u64 = 2048;
const ABORT_MIB: u64 = 768;
// Bound resident memory for offline prep. This is separate from the
// standard 90-minute limit for playback.
const LONGEST: usize = RATE as usize * 60 * 20;

fn slot(root: &Path, id: Id, page: usize) -> PathBuf {
    root.join("Stems-v1")
        .join(id.to_string())
        .join(format!("{page:04}.bin"))
}
fn signature(id: Id, index: usize, bytes: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    // The v1 signature must stay byte-for-byte stable for existing prepared
    // pages, including those required by saved replays.
    h.update(b"Rise-HT-1");
    h.update(id.0);
    h.update((index as u64).to_le_bytes());
    h.update(bytes);
    h.finalize().into()
}
fn persist(root: &Path, clip: &Clip, index: usize, bytes: &[u8]) -> Result<()> {
    ensure!(bytes.len() == BYTES, "Incomplete stem segment");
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
    let stream = fs::File::open(&file)?;
    let mut block = Vec::with_capacity(BYTES + 32);
    stream.take((BYTES + 33) as u64).read_to_end(&mut block)?;
    ensure!(
        block.len() == 32 + BYTES && signature(clip.id, index, &block[32..]) == block[..32],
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
    let Some(limit) = limit else { return total };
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
            }
        }
    }
    complete
}

struct Worker {
    input: ChildStdin,
    output: ChildStdout,
    process: Arc<Mutex<Child>>,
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
    fn open(path: &Path) -> Result<Self> {
        let mut cmd = Command::new(path);
        cmd.arg("--local-stems")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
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
        })
    }
    fn run(&mut self, c: &Clip, i: usize) -> Result<Vec<u8>> {
        self.input.write_all(&c.detail_input(i)?)?;
        let mut bytes = vec![0; BYTES];
        self.output.read_exact(&mut bytes)?;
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
    ready: Vec<Span>,
    active: Option<usize>,
    error: Option<String>,
}
#[derive(Default)]
struct Track {
    clip: Weak<Clip>,
    progress: Progress,
    disk: Vec<usize>,
    last: Option<Span>,
    requested: Option<std::time::Instant>,
    priority: u64,
}
impl Track {
    fn matches(&self, d: Deck, c: &Arc<Clip>) -> bool {
        self.progress.id == d.id
            && self.progress.rev == d.rev
            && self.clip.upgrade().is_some_and(|v| Arc::ptr_eq(c, &v))
    }
    /// A new track starts preparing when `auto` (the Studio preference).
    fn update(&mut self, d: Deck, c: &Arc<Clip>, auto: bool) {
        if !self.matches(d, c) {
            *self = Self {
                clip: Arc::downgrade(c),
                progress: Progress {
                    id: d.id,
                    rev: d.rev,
                    enabled: true,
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
    checked: [Option<(Id, u64)>; DECKS],
    serial: u64,
    busy: bool,
    running: Option<Running>,
}
pub(super) struct Jobs {
    state: Mutex<State>,
    exe: PathBuf,
    available: bool,
}
impl Jobs {
    pub fn new(app: &Path) -> Self {
        let root = app.join("StemEngine");
        let exe = root.join("SelectaParts.exe");
        let available = exe.is_file()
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
        json!({"available":self.available,"decks":progress})
    }
}
struct Task {
    side: usize,
    clip: Arc<Clip>,
    page: usize,
    rev: u64,
    compute: bool,
}
fn focus(d: Deck) -> usize {
    (d.pos as usize).min(d.length.saturating_sub(1)) / CHUNK
}
fn choose_page(
    disk: &[usize],
    target: usize,
    at: usize,
    can_compute: bool,
) -> Option<(usize, bool)> {
    if disk.contains(&target) {
        Some((target, false))
    } else if can_compute {
        Some((target, true))
    } else {
        disk.iter()
            .min_by_key(|k| k.abs_diff(at))
            .map(|&page| (page, false))
    }
}
fn next(c: &Clip, at: usize) -> Option<usize> {
    // Current, upcoming, just passed, then the rest in playback order.
    let count = c.detail_len();
    [at, at + 1, at.saturating_sub(1)]
        .into_iter()
        .chain(at + 2..count)
        .chain(0..at)
        .find(|&i| i < count && !c.detail_ready(i))
}
fn files(root: &Path, id: Id, n: usize) -> Vec<usize> {
    let mut pages = vec![];
    if let Ok(list) = fs::read_dir(slot(root, id, 0).parent().unwrap()) {
        for row in list.flatten() {
            let p = row.path();
            if p.extension().is_some_and(|x| x == "bin")
                && let Some(k) = p
                    .file_stem()
                    .and_then(|v| v.to_str())
                    .and_then(|v| v.parse().ok())
                    .filter(|&k| k < n)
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
    fn stem_auto(&self, c: &Clip) -> bool {
        self.stems.available && c.frames() <= LONGEST && self.preferences.get().studio
    }
    pub(super) fn stem_request(&self, v: &Value) -> Result<()> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Stems),
            "Studio stems are off in this build"
        );
        let side: usize = field(v, "side")?;
        let action: &str = v["action"].as_str().context("Choose a stem action")?;
        let mode = self.mode.lock();
        let s = mode.session()?;
        ensure!(
            s.status.lock().role == Actor::Solo,
            "Detailed stems are available in offline practice"
        );
        let (_, _, board, clips) = s.live.lock().mix.forecast();
        let d = *board.decks.get(side).context("Choose a deck")?;
        ensure!(
            d.ready() && d.id == field::<Id>(v, "id")? && d.rev == field::<u64>(v, "rev")?,
            "This track changed"
        );
        let c = clips[side].as_ref().context("Load a local file first")?;
        ensure!(!c.remote() && c.id == d.id, "Choose a local track");
        let auto = self.stem_auto(c);
        let mut state = self.stems.state.lock();
        state.serial += 1;
        let priority = state.serial;
        let job = &mut state.tracks[side];
        job.update(d, c, auto);
        job.priority = priority;
        match action {
            "prepare" => {
                ensure!(
                    self.stems.available,
                    "Keep the StemEngine folder beside the app"
                );
                ensure!(
                    c.frames() <= LONGEST,
                    "Detailed preparation supports tracks up to 20 minutes. Instant stays available."
                );
                job.progress.enabled = true;
                job.progress.preparing = true;
                job.progress.error = None;
            }
            "quick" => job.progress.enabled = false,
            "studio" => job.progress.enabled = true,
            "pause" => job.progress.preparing = false,
            _ => bail!("Unknown stem option"),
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
            let Some(status) = session.status.try_lock() else {
                return;
            };
            let solo = status.role == Actor::Solo;
            drop(status);
            if solo {
                let Some(live) = session.live.try_lock() else {
                    return;
                };
                Some(live.mix.forecast().2)
            } else {
                None
            }
        } else {
            None
        };
        drop(mode);
        let mut state = self.stems.state.lock();
        let Some(run) = &state.running else { return };
        let deck = board.as_ref().map(|b| b.decks[run.side]);
        let keep = deck.is_some_and(|d| d.rev == run.rev && d.id == run.id)
            && state.tracks[run.side].progress.preparing;
        if !keep || !preload::headroom(ABORT_MIB) {
            state.running.as_mut().unwrap().cancel();
        }
    }
    fn stem_scan(&self) -> Option<Task> {
        let (live, board, clips) = {
            let mode = self.mode.try_lock()?;
            let session = mode.session().ok()?;
            if session.status.try_lock()?.role != Actor::Solo {
                return None;
            }
            let (_, _, b, c) = session.live.try_lock()?.mix.forecast();
            (Arc::downgrade(&session.live), b, c)
        };
        let mut candidate = None;
        let mut rank = (false, false, 0);
        for (i, c) in clips.iter().enumerate() {
            let d = board.decks[i];
            let Some(c) = c
                .as_ref()
                .filter(|c| d.ready() && d.id == c.id && !c.remote())
            else {
                let mut st = self.stems.state.lock();
                st.checked[i] = None;
                st.tracks[i] = Track::default();
                continue;
            };
            let read = {
                let mut st = self.stems.state.lock();
                if !st.tracks[i].matches(d, c) {
                    st.checked[i] = None
                }
                st.checked[i] != Some((d.id, d.rev))
            };
            // No file operation or large copy holds a UI, session or audio lock.
            let disk = read.then(|| files(&self.root, c.id, c.detail_len()));
            let ready = c.detail_ranges();
            let at = focus(d);
            let auto = self.stem_auto(c);
            let mut st = self.stems.state.lock();
            let busy = st.busy;
            if read {
                st.checked[i] = Some((d.id, d.rev))
            }
            let job = &mut st.tracks[i];
            job.update(d, c, auto);
            if let Some(pages) = disk {
                job.disk = pages;
            }
            job.disk.retain(|&i| !c.detail_ready(i));
            let p = &mut job.progress;
            p.ready = ready;
            p.waiting = p.preparing && !busy && !preload::headroom(PREPARE_MIB);
            let area = if p.enabled {
                p.ready.iter().copied().find(|s| s.has(at))
            } else {
                None
            };
            if d.detail == area {
                job.last = area;
                job.requested = None;
            } else if job.last != area
                || job
                    .requested
                    .is_none_or(|at| at.elapsed() > Duration::from_millis(800))
            {
                let mut change = Change::new(i, Op::DetailedParts, 0.).on(&d);
                change.detail = area;
                job.last = area;
                job.requested = Some(std::time::Instant::now());
                drop(st);
                if let Some(mode) = self.mode.try_lock()
                    && let Ok(session) = mode.session()
                    && live
                        .upgrade()
                        .is_some_and(|l| Arc::ptr_eq(&l, &session.live))
                {
                    let _ = session.request(change);
                }
                continue;
            }
            let Some(target) = next(c, at) else {
                if p.active.is_none() {
                    p.preparing = false;
                }
                continue;
            };
            let can_compute = !busy && p.preparing && !p.waiting;
            if let Some((page, compute)) = choose_page(&job.disk, target, at, can_compute) {
                if !compute && (!p.enabled || !preload::headroom(512)) {
                    continue;
                }
                let score = (page == at, !compute, job.priority);
                if candidate.is_none() || score > rank {
                    rank = score;
                    candidate = Some(Task {
                        side: i,
                        clip: c.clone(),
                        page,
                        rev: d.rev,
                        compute,
                    });
                }
            }
        }
        let t = candidate?;
        if !t.compute {
            // The background queue reads at most one saved page per tick.
            // A model working on a different section never blocks this read.
            let read = restore(&self.root, &t.clip, t.page);
            let mut state = self.stems.state.lock();
            let job = &mut state.tracks[t.side];
            if job.matches(board.decks[t.side], &t.clip) {
                job.disk.retain(|i| *i != t.page);
                if read.is_err() {
                    job.progress.error =
                        Some("A saved region is missing or damaged. Prepare it again.".to_string());
                }
            }
            return None;
        }
        let mut state = self.stems.state.lock();
        let job = &mut state.tracks[t.side];
        if !job.matches(board.decks[t.side], &t.clip) || !job.progress.preparing {
            return None;
        }
        job.progress.active = Some(t.page);
        state.busy = true;
        Some(t)
    }
    pub(super) fn stem_workers(self: &Arc<Self>) -> Result<()> {
        let weak = Arc::downgrade(self);
        let (tx, rx) = bounded(1);
        let exe = self.stems.exe.clone();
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

                            continue;
                        }
                        Err(RecvTimeoutError::Disconnected) => break,
                    };
                    let result = (|| -> Result<()> {
                        if worker.is_none() {
                            worker = Some(Worker::open(&exe)?)
                        }
                        let helper = worker.as_mut().unwrap();
                        {
                            let Some(desk) = target.upgrade() else {
                                bail!("Session ended")
                            };
                            let mut state = desk.stems.state.lock();
                            let p = &state.tracks[t.side].progress;
                            ensure!(
                                p.id == t.clip.id && p.rev == t.rev && p.preparing,
                                "Preparation stopped"
                            );
                            state.running = Some(Running {
                                side: t.side,
                                id: t.clip.id,
                                rev: t.rev,
                                child: Arc::downgrade(&helper.process),
                                cancelled: false,
                            });
                        }
                        let bytes = helper.run(&t.clip, t.page)?;
                        persist(&root, &t.clip, t.page, &bytes)
                    })();
                    let cancelled = target
                        .upgrade()
                        .and_then(|d| d.stems.state.lock().running.take())
                        .is_some_and(|task| task.cancelled);
                    if result.is_err() || cancelled {
                        worker = None
                    }
                    let Some(desk) = target.upgrade() else { break };
                    if result.is_ok() {
                        desk.trim_stems(false);
                    }
                    let mut state = desk.stems.state.lock();
                    state.busy = false;
                    let job = &mut state.tracks[t.side];
                    if job.progress.rev == t.rev
                        && job.clip.upgrade().is_some_and(|c| Arc::ptr_eq(&c, &t.clip))
                    {
                        job.progress.active = None;
                        if cancelled || !job.progress.preparing {
                            continue;
                        }
                        job.disk.retain(|i| *i != t.page);
                        if let Err(e) = result {
                            job.progress.error = Some(format!(
                                "Detailed stems paused ({e}). Instant is still available."
                            ));
                            job.progress.preparing = false;
                        } else {
                            job.progress.error = None
                        }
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
mod tests {
    use super::*;
    use selecta_engine::detail::{CHUNK, SAMPLES};
    fn job() -> Arc<Clip> {
        Arc::new(Clip::new(Id([123; 32]), vec![[0.25; 2]; CHUNK * 6]))
    }
    #[test]
    fn seek_changes_priority_and_corrupt_or_wrong_page_never_becomes_ready() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let c = job();
        let a = slot(dir.path(), c.id, 3);
        let b = slot(dir.path(), c.id, 2);
        assert_eq!(next(&c, 3), Some(3));
        persist(dir.path(), &c, 3, &[0, 2, 0, 2, 0, 0, 0, 0].repeat(SAMPLES))?;
        assert_eq!(next(&c, 3), Some(4));
        assert_eq!(next(&c, 1), Some(1));
        fs::copy(&a, &b)?;
        let second = job();
        assert!(restore(dir.path(), &second, 2).is_err());
        assert!(!second.detail_ready(2));
        restore(dir.path(), &second, 3)?;
        assert_eq!(second.detail_ranges(), vec![Span { from: 3, until: 4 }]);
        fs::write(&a, "truncated")?;
        assert!(restore(dir.path(), &job(), 3).is_err());
        Ok(())
    }
    #[test]
    fn cache_removes_least_recently_used_sections_but_keeps_loaded_tracks() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let at = |s: u64| UNIX_EPOCH + Duration::from_secs(1_000_000 + s);
        // (track, page, last used). Track "a" is on a deck and is the oldest.
        for (track, page, used) in [("a", 0, 1), ("b", 0, 2), ("c", 0, 3), ("b", 1, 4)] {
            let file = dir.path().join(track).join(format!("{page:04}.bin"));
            fs::create_dir_all(file.parent().unwrap())?;
            fs::write(&file, [0; 100])?;
            fs::File::options()
                .write(true)
                .open(&file)?
                .set_modified(at(used))?;
        }
        let keep = ["a".to_string()].into();
        assert_eq!(trim(dir.path(), None, &keep), 400);
        assert_eq!(trim(dir.path(), Some(250), &keep), 200);
        assert!(dir.path().join("a/0000.bin").exists());
        assert!(!dir.path().join("b/0000.bin").exists());
        assert!(!dir.path().join("c").exists());
        assert!(dir.path().join("b/0001.bin").exists());
        assert_eq!(trim(dir.path(), Some(0), &keep), 100);
        assert!(dir.path().join("a/0000.bin").exists());
        Ok(())
    }
    #[test]
    fn a_slow_estimate_never_blocks_an_already_saved_section() {
        // No new inference until the running one finishes. An exact cache
        // hit at a new position wins immediately, then the closest section.
        assert_eq!(choose_page(&[2, 7, 8], 7, 7, false), Some((7, false)));
        assert_eq!(choose_page(&[2, 7, 8], 5, 5, false), Some((7, false)));
        assert_eq!(choose_page(&[2, 7, 8], 5, 5, true), Some((5, true)));
        assert_eq!(choose_page(&[], 5, 5, false), None);
    }
    #[test]
    fn same_title_or_later_revision_does_not_inherit_a_queued_job() {
        let mut t = Track::default();
        let source = job();
        let mut d = Deck {
            id: source.id,
            rev: 1,
            ..Default::default()
        };
        t.update(d, &source, false);
        t.progress.preparing = true;
        d.rev += 1;
        assert!(!t.matches(d, &source));
        t.update(d, &source, false);
        assert!(!t.progress.preparing);
        // Studio is the default: a new track starts preparing by itself.
        d.rev += 1;
        t.update(d, &source, true);
        assert!(t.progress.preparing && t.progress.enabled);
        assert!(!t.matches(d, &job()));
    }
}
