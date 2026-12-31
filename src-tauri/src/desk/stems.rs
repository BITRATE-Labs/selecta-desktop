//! Studio stems run outside the player. A long inference can only delay a
//! replacement estimate. Audio, deck changes and the instant split keep going.
use super::*;
use detail::cache_signature as signature;
use detail::{BYTES, CHUNK, Span};
use pool::{POOL, Running};
use std::{
    collections::VecDeque,
    io::{Read, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::Weak,
    thread,
    time::Duration,
};

mod activity;
mod pool;
mod scan;
mod schedule;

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
    /// Sections in the works.
    active: Vec<usize>,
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
    /// In a row. A helper can die by itself.
    failures: usize,
}
impl Track {
    fn show_ready(&mut self, clip: &Clip) {
        let ready = clip.detail_ranges();
        if self.progress.ready != ready {
            self.progress.vocals = clip.vocal_ranges();
            self.progress.ready = ready;
        }
    }
    /// Done once every section is ready and none is in the works.
    fn settle(&mut self, c: &Clip) {
        let p = &mut self.progress;
        if p.active.is_empty()
            && matches!(p.ready.as_slice(), [span] if span.from == 0 && span.until as usize == c.detail_len())
        {
            p.preparing = false;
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
    /// Best first, planned again ten times a second.
    queue: VecDeque<Task>,
    /// Helpers that may work now.
    limit: usize,
    running: [Option<Running>; POOL],
    helpers: [pool::Helper; POOL],
    /// How many fit in memory.
    memory: usize,
    meters: [activity::Meter; POOL],
    /// Seconds for one section on one helper, lately.
    pace: Option<f64>,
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
        json!({"available":self.available,"decks":progress,"activity":state.activity(),"paused":state.paused})
    }
}
#[derive(Clone)]
struct Task {
    side: usize,
    clip: Arc<Clip>,
    page: usize,
    rev: u64,
}
impl Task {
    fn matches(&self, track: &Track) -> bool {
        track.progress.rev == self.rev && track.clip.ptr_eq(&Arc::downgrade(&self.clip))
    }
    fn same(&self, other: &Self) -> bool {
        self.page == other.page && same_audio(&self.clip, &other.clip)
    }
}
/// A room's IDs come from peers, so only local tracks match by theirs.
fn same_audio(a: &Arc<Clip>, b: &Arc<Clip>) -> bool {
    Arc::ptr_eq(a, b) || a.id == b.id && !a.remote() && !b.remote()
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
fn next(c: &Clip, at: usize, order: &[usize], taken: &[usize]) -> Option<usize> {
    let count = c.detail_len();
    order
        .iter()
        .copied()
        .chain(at..count)
        .chain(0..at)
        .find(|&i| {
            i < count && !taken.contains(&i) && !c.detail_ready(i) && c.detail_input_ready(i)
        })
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
                .chain(st.running.iter().flatten().map(|r| r.task.clip.id))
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
}

#[cfg(test)]
mod tests;
