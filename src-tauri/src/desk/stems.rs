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

// A model invocation and a cache read have very different costs. Leave
// room for live audio and the OS, even if a different application starts.
const PREPARE_MIB: u64 = 2048;
const ABORT_MIB: u64 = 768;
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
        cmd.arg("--local-stems-v2")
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
    priority: u64,
}
impl Track {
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
    hints: [Option<(Id, u64, predict::Hints)>; DECKS],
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
    // The UI may identify a useful position before this worker sees the
    // new clip. Keep the selection identity alongside its suggestions.
    pub(super) fn set_hints(&self, side: usize, id: Id, rev: u64, positions: &[usize]) {
        if let Some(slot) = self.state.lock().hints.get_mut(side) {
            *slot = Some((id, rev, std::array::from_fn(|i| positions.get(i).copied())));
        }
    }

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
        let side: usize = field(v, "side")?;
        let action: &str = v["action"].as_str().context("Choose a stem action")?;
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
        state.serial += 1;
        let priority = state.serial;
        let job = &mut state.tracks[side];
        job.update(d, c, auto, enabled);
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
        let Some(run) = &state.running else { return };
        let deck = board.as_ref().map(|b| b.decks[run.side]);
        let keep = deck.is_some_and(|d| d.rev == run.rev && d.id == run.id)
            && state.tracks[run.side].progress.preparing;
        if !keep || !preload::headroom(ABORT_MIB) {
            state.running.as_mut().unwrap().cancel();
        }
    }
    fn stem_scan(&self) -> Option<Task> {
        let (live, board, clips, solo) = {
            let mode = self.mode.try_lock()?;
            let session = mode.session().ok()?;
            let solo = session.status.try_lock()?.role == Actor::Solo;
            let (b, c) = deck_sources(&session.live.try_lock()?.mix, solo);
            (Arc::downgrade(&session.live), b, c, solo)
        };
        let mut candidate = None;
        let mut rank = (0, false, 0);
        for (i, c) in clips.iter().enumerate() {
            let d = board.decks[i];
            let Some(c) = c.as_ref().filter(|c| d.ready() && d.id == c.id) else {
                let mut st = self.stems.state.lock();
                st.tracks[i] = Track::default();
                continue;
            };
            let (read, hints) = {
                let st = self.stems.state.lock();
                let hints = st.hints[i]
                    .filter(|(id, rev, _)| d.id == *id && d.rev == *rev)
                    .map(|(_, _, positions)| positions)
                    .unwrap_or_default();
                (!st.tracks[i].matches(d, c) || !st.tracks[i].checked, hints)
            };
            // No file operation or large copy holds a UI, session or audio lock.
            let disk = read.then(|| files(&self.root, c));
            let ready = c.detail_ranges();
            let at = focus(d);
            let (auto, enabled) = self.stem_defaults(c, solo);
            let order = stem_order(d, hints);
            let target = next(c, at, &order);
            let mut st = self.stems.state.lock();
            let busy = st.busy;
            let job = &mut st.tracks[i];
            job.update(d, c, auto, enabled);
            if let Some(pages) = disk {
                job.disk = pages;
                job.checked = true;
            }
            job.disk.retain(|&i| !c.detail_ready(i));
            let p = &mut job.progress;
            if p.ready != ready {
                p.vocals = c.vocal_ranges();
            }
            p.ready = ready;
            p.waiting = p.preparing && !busy && !preload::headroom(PREPARE_MIB);
            let area = if p.enabled {
                p.ready.iter().copied().find(|s| s.has(at))
            } else {
                None
            };
            if !solo {
                // The room negotiates a common span. Only solo playback sends
                // DetailedParts directly to the mixer.
                if let Some(mode) = self.mode.try_lock()
                    && let Ok(session) = mode.session()
                    && live.ptr_eq(&Arc::downgrade(&session.live))
                {
                    session.studio_enabled(i, &d, c, p.enabled);
                }
            } else if d.detail == area {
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
            let complete = matches!(p.ready.as_slice(), [span] if span.from == 0 && span.until as usize == c.detail_len());
            if complete && p.active.is_none() {
                p.preparing = false;
            }
            p.waiting_audio = p.preparing && !complete && target.is_none() && p.active.is_none();
            let can_compute = !busy && p.preparing && !p.waiting;
            // Cached playhead audio wins even when its model context has
            // not arrived. Otherwise use the nearest complete input window.
            let cached = order.iter().copied().find(|p| job.disk.contains(p));
            let wanted = if can_compute {
                target.or(cached)
            } else {
                cached
            };
            if let Some((page, compute)) = choose_page(&job.disk, wanted, at, can_compute) {
                if !compute && (!p.enabled || !preload::headroom(512)) {
                    continue;
                }
                let priority = match order.iter().position(|&p| p == page) {
                    Some(0) if d.playing => 5,
                    Some(0) => 4,
                    Some(1) if d.playing => 3,
                    Some(_) => 2,
                    None => 1,
                };
                let score = (priority, !compute, job.priority);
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
        if !crate::flags::on(crate::flags::Flag::Stems) {
            return Ok(());
        }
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
                    if result.is_ok() && !t.clip.remote() {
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
    #[ignore = "requires SELECTA_STEM_WORKER pointing at a packaged SelectaParts.exe"]
    fn packaged_stems_match_across_independent_local_and_paged_workers() -> Result<()> {
        let exe = PathBuf::from(std::env::var_os("SELECTA_STEM_WORKER").context("Missing worker")?);
        ensure!(preload::headroom(PREPARE_MIB), "Insufficient free memory");
        let audio = (0..CHUNK + PAGE + 23)
            .map(|i| {
                let t = i as f32 * std::f32::consts::TAU / RATE as f32;
                let kick = if i % 24000 < 3600 {
                    (80. * t).sin() * 0.5
                } else {
                    0.
                };
                [kick + 0.2 * (440. * t).sin(), kick + 0.2 * (660. * t).sin()]
            })
            .collect();
        let local = Clip::new(Id([13; 32]), audio);
        let remote = Clip::paged(local.id, local.frames(), vec![])?;
        for i in (0..local.frames().div_ceil(PAGE)).rev() {
            remote.publish(i, local.page(i).unwrap().into())?;
        }
        let a = Worker::open(&exe)?.run(&local, 0)?;
        let b = Worker::open(&exe)?.run(&remote, 0)?;
        assert!(a.iter().any(|&v| v != 0));
        assert!(a == b, "Workers produced different estimates");
        local.detail_publish(0, &a)?;
        remote.detail_publish(0, &b)?;
        assert_eq!(local.detail_fingerprint(0), remote.detail_fingerprint(0));
        eprintln!(
            "Matched {} bytes, SHA256 {}",
            a.len(),
            local.detail_fingerprint(0).unwrap()
        );
        Ok(())
    }
    #[test]
    fn queued_unload_keeps_room_readiness_on_the_playing_clip() -> Result<()> {
        let mut mix = Mixer::default();
        let c = job();
        mix.board.decks[0].id = c.id;
        mix.board.decks[0].length = c.frames();
        mix.clips[0] = Some(c.clone());
        mix.queue(Prepared {
            event: Event {
                at: 1000,
                seq: 1,
                who: Actor::Solo,
                change: Change::new(0, Op::Unload, 0.),
                board: Board::default(),
            },
            clips: Default::default(),
        })?;
        let (board, clips) = deck_sources(&mix, false);
        assert_eq!(board.decks[0].id, c.id);
        assert!(Arc::ptr_eq(clips[0].as_ref().unwrap(), &c));
        assert!(deck_sources(&mix, true).1[0].is_none());
        Ok(())
    }
    #[test]
    fn prediction_protects_live_stems_then_visits_requested_sections_before_filling() {
        let d = Deck {
            pos: 2. * CHUNK as f64,
            length: CHUNK * 12,
            playing: true,
            ..Deck::default()
        };
        let mut hints = [None; 8];
        hints[0] = Some(CHUNK * 9);
        let order = stem_order(d, hints);
        assert_eq!(&order[..3], &[2, 3, 9]);
        assert!(order.contains(&8) && order.contains(&10));
        assert!(!order.iter().any(|&p| p >= 12));
    }
    #[test]
    fn room_preparation_waits_for_context_and_skips_gaps_without_playback_misses() -> Result<()> {
        let clip = Clip::paged(Id([8; 32]), CHUNK * 3, vec![])?;
        assert_eq!(next(&clip, 0, &[0, 1]), None);
        let start = (CHUNK - detail::CONTEXT) / PAGE;
        let end = (2 * CHUNK + detail::CONTEXT).div_ceil(PAGE);
        for i in start..end - 1 {
            clip.publish(i, vec![[0.; 2]; PAGE].into())?;
        }
        assert_eq!(next(&clip, 0, &[0, 1]), None);
        clip.publish(end - 1, vec![[0.; 2]; PAGE].into())?;
        assert_eq!(next(&clip, 0, &[0, 1]), Some(1));
        assert_eq!(clip.misses(), 0);
        Ok(())
    }
    #[test]
    fn peer_supplied_ids_neither_read_nor_replace_local_stems() -> Result<()> {
        let root = tempfile::tempdir()?;
        let local = job();
        let remote = Clip::paged(local.id, local.frames(), vec![])?;
        let original = vec![1; BYTES];
        persist(root.path(), &local, 0, &original)?;
        assert!(files(root.path(), &remote).is_empty());
        persist(root.path(), &remote, 0, &vec![2; BYTES])?;
        assert!(remote.detail_ready(0));
        assert_eq!(&fs::read(slot(root.path(), local.id, 0))?[32..], &original);
        Ok(())
    }
    #[test]
    fn room_consent_survives_scans_but_resets_on_replacement() {
        let c = job();
        let mut d = Deck {
            id: c.id,
            rev: 1,
            ..Default::default()
        };
        let mut job = Track::default();
        job.update(d, &c, false, false);
        assert!(!job.progress.enabled);
        job.progress.enabled = true;
        job.update(d, &c, false, false);
        assert!(job.progress.enabled);
        d.rev += 1;
        job.update(d, &c, false, false);
        assert!(!job.progress.enabled);
    }
    #[test]
    fn old_pages_are_replay_only_and_cannot_stand_in_for_bass() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let clip = job();
        let path = slot(dir.path(), clip.id, 0).with_extension("bin");
        fs::create_dir_all(path.parent().unwrap())?;
        let data = vec![0; detail::LEGACY_BYTES];
        let mut bytes = signature(clip.id, 0, &data).to_vec();
        bytes.extend_from_slice(&data);
        fs::write(path, bytes)?;
        assert!(files(dir.path(), &clip).is_empty());
        restore(dir.path(), &clip, 0)?;
        let span = Span { from: 0, until: 1 };
        assert!(span.available_for(&clip, 4, 7));
        assert!(!span.available_for(&clip, 8, 7));
        assert!(!span.available_for(&clip, 7, 16));
        Ok(())
    }
    #[test]
    fn seek_changes_priority_and_corrupt_or_wrong_page_never_becomes_ready() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let c = job();
        let a = slot(dir.path(), c.id, 3);
        let b = slot(dir.path(), c.id, 2);
        assert_eq!(next(&c, 3, &[3, 4]), Some(3));
        persist(
            dir.path(),
            &c,
            3,
            &[0, 2, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0].repeat(SAMPLES),
        )?;
        assert_eq!(next(&c, 3, &[3, 4]), Some(4));
        assert_eq!(next(&c, 1, &[1, 2]), Some(1));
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
        assert_eq!(choose_page(&[2, 7, 8], Some(7), 7, false), Some((7, false)));
        assert_eq!(choose_page(&[2, 7, 8], Some(5), 5, false), Some((7, false)));
        assert_eq!(choose_page(&[2, 7, 8], Some(5), 5, true), Some((5, true)));
        assert_eq!(choose_page(&[], Some(5), 5, false), None);
        assert_eq!(choose_page(&[7], Some(8), 7, true), Some((7, false)));
        assert_eq!(choose_page(&[7], None, 7, true), Some((7, false)));
        assert_eq!(choose_page(&[], None, 7, true), None);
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
        t.update(d, &source, false, true);
        t.progress.preparing = true;
        d.rev += 1;
        assert!(!t.matches(d, &source));
        t.update(d, &source, false, true);
        assert!(!t.progress.preparing);
        // Studio is the default: a new track starts preparing by itself.
        d.rev += 1;
        t.update(d, &source, true, true);
        assert!(t.progress.preparing && t.progress.enabled);
        assert!(!t.matches(d, &job()));
    }
}
