//! A few helper processes share one queue. Each takes the section somebody
//! will hear first, whichever deck it is on.
use super::*;
use std::time::Instant;

/// Helper processes at most. Each uses up to four threads.
pub(super) const POOL: usize = 4;
/// What a working helper holds, and what must be free before another starts.
const HELD_MIB: u64 = 1024;
const EXTRA_MIB: u64 = 1536;
/// Sound load in percent from which one helper has to do.
const LOAD_EASY: u16 = 55;
const IDLE: Duration = Duration::from_secs(10);
/// Loading the model takes seconds, so one helper waits for the next track.
const WARM: Duration = Duration::from_secs(300);

/// How many helpers fit in memory, given the `free` memory next to `open` ones.
pub(super) fn fits(free: Option<u64>, open: usize) -> usize {
    let Some(free) = free else { return POOL };
    let room = (free >> 20) + open as u64 * HELD_MIB;
    room.checked_sub(PREPARE_MIB)
        .map_or(0, |spare| 1 + (spare / EXTRA_MIB) as usize)
}
/// How many helpers leave the sound, the picture and a stream enough processor.
pub(super) fn share(logical: usize, load: u16, live: bool) -> usize {
    let most = (logical / 8).clamp(1, POOL);
    if load >= LOAD_EASY {
        1
    } else if live {
        most.min(2)
    } else {
        most
    }
}

pub(super) struct Worker {
    input: ChildStdin,
    output: ChildStdout,
    pub process: Arc<Mutex<Child>>,
}
#[derive(Clone, Copy, Default, PartialEq)]
pub(super) enum Helper {
    #[default]
    Closed,
    /// Its memory is not all taken yet.
    Loading,
    Warm,
}
impl Worker {
    pub fn open(path: &Path) -> Result<Self> {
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
    pub fn run(&mut self, c: &Clip, i: usize) -> Result<Vec<u8>> {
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

/// The section one helper is on.
pub(super) struct Running {
    pub task: Task,
    /// Empty until its process has started.
    pub child: Weak<Mutex<Child>>,
    pub cancelled: bool,
}
impl Running {
    pub fn cancel(&mut self) {
        if !self.cancelled {
            self.cancelled = true;
            if let Some(child) = self.child.upgrade() {
                let _ = child.lock().kill();
            }
        }
    }
}

impl State {
    /// The best section nobody works on yet, for helper `n`.
    pub fn claim(&mut self, n: usize) -> Option<Task> {
        if self.paused || n >= self.limit {
            return None;
        }
        while let Some(task) = self.queue.pop_front() {
            let track = &self.tracks[task.side];
            if task.matches(track)
                && track.progress.preparing
                && !task.clip.detail_ready(task.page)
                && !self.running.iter().flatten().any(|r| r.task.same(&task))
            {
                self.turn = (task.side + 1) % DECKS;
                self.running[n] = Some(Running {
                    task: task.clone(),
                    child: Weak::new(),
                    cancelled: false,
                });
                self.show_active();
                return Some(task);
            }
        }
        None
    }
    /// Close a section. Its helper claims the next one under the same lock, so
    /// no snapshot ever sees a gap between a finished section and a ready one.
    pub fn finish(&mut self, n: usize, result: Result<f64>) {
        let Some(Running {
            task, cancelled, ..
        }) = self.running[n].take()
        else {
            return;
        };
        // The first section of a helper includes loading the model.
        if let Ok(seconds) = result
            && std::mem::replace(&mut self.helpers[n], Helper::Warm) == Helper::Warm
        {
            self.pace = Some(self.pace.map_or(seconds, |p| p * 0.8 + seconds * 0.2));
        }
        for track in &mut self.tracks {
            let Some(clip) = track.clip.upgrade() else {
                continue;
            };
            if !same_audio(&clip, &task.clip) {
                continue;
            }
            match &result {
                Ok(_) => {
                    track.failures = 0;
                    track.progress.error = None;
                    // Another deck may hold its own copy of this track.
                    if !clip.detail_ready(task.page) && !track.disk.contains(&task.page) {
                        track.disk.push(task.page);
                    }
                    track.show_ready(&clip);
                }
                Err(_) if cancelled || !track.progress.preparing => {}
                Err(e) => {
                    // A helper that died is replaced and the section tried again.
                    track.failures += 1;
                    if track.failures > POOL {
                        track.failures = 0;
                        track.progress.error = Some(format!("Studio stems stopped ({e})"));
                        track.progress.preparing = false;
                    }
                }
            }
        }
        self.show_active();
    }
    fn show_active(&mut self) {
        for track in &mut self.tracks {
            track.progress.active.clear();
            if let Some(clip) = track.clip.upgrade() {
                let pages = self.running.iter().flatten().filter(|r| !r.cancelled);
                track.progress.active.extend(
                    pages
                        .filter(|r| same_audio(&r.task.clip, &clip))
                        .map(|r| r.task.page),
                );
                track.settle(&clip);
            }
        }
    }
    /// The numbers for Background work, while any section is in the works.
    pub fn activity(&self) -> Option<Value> {
        let active = |n: &usize| self.running[*n].as_ref().is_some_and(|r| !r.cancelled);
        let on: Vec<_> = (0..POOL).filter(active).collect();
        if on.is_empty() {
            return None;
        }
        let mut view = activity::view(on.iter().map(|&n| &self.meters[n]));
        let (mut done, mut left) = (0, 0);
        let mut seen: Vec<Arc<Clip>> = vec![];
        for track in self.tracks.iter().filter(|t| t.progress.preparing) {
            if let Some(clip) = track.clip.upgrade()
                && !seen.iter().any(|c| same_audio(c, &clip))
            {
                let ready = track.progress.ready.iter().map(|s| s.regions().len());
                let ready = ready.sum::<usize>();
                done += ready;
                left += clip.detail_len() - ready;
                seen.push(clip);
            }
        }
        view["workers"] = json!(on.len());
        view["done"] = json!(done);
        view["left"] = json!(left);
        view["seconds"] = json!(self.pace);
        Some(view)
    }
}

impl Desk {
    /// How many helpers fit in memory. A helper that is loading takes its share
    /// bit by bit, so that is no moment to count.
    pub(super) fn stem_memory(&self) -> usize {
        let free = preload::free_memory();
        let mut state = self.stems.state.lock();
        if !state.helpers.contains(&Helper::Loading) {
            let open = state.helpers.iter().filter(|h| **h == Helper::Warm).count();
            state.memory = fits(free, open);
        }
        state.memory
    }

    /// How many helpers may work now.
    pub(super) fn stem_limit(&self, memory: usize, playing: bool) -> usize {
        let logical = thread::available_parallelism().map_or(1, usize::from);
        let load = self.health.meter().map_or(0, |[now, _]| now);
        let streams = self.direct.try_lock().is_none_or(|s| s.is_some());
        memory.min(share(
            logical,
            load,
            playing || streams || self.preferences.performing(),
        ))
    }

    /// Stop what nobody needs any more, and everything while the sound struggles.
    pub(super) fn check_workers(&self) {
        // Every helper can be blocked on its pipe while the OS is busy.
        // Cancellation must work even then, without waiting for one.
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
            meters,
            ..
        } = &mut *state;
        let strained = self.health.strained();
        for (run, meter) in running.iter_mut().zip(meters) {
            let Some(run) = run else { continue };
            let wanted = board.as_ref().is_some_and(|b| {
                b.decks.iter().zip(tracks.iter()).any(|(d, t)| {
                    t.progress.preparing
                        && (t.progress.id, t.progress.rev) == (d.id, d.rev)
                        && t.clip
                            .upgrade()
                            .is_some_and(|c| same_audio(&c, &run.task.clip))
                })
            });
            if strained || !wanted {
                run.cancel();
            } else if !run.cancelled {
                meter.sample(&run.child);
            }
        }
        // One at a time: each gives back a gigabyte.
        if !preload::headroom(ABORT_MIB)
            && let Some(run) = running.iter_mut().rev().flatten().find(|r| !r.cancelled)
        {
            run.cancel();
        }
        state.show_active();
    }
}

/// Seconds for one section, saved and on its clip. The desk may close meanwhile.
fn prepare(
    target: &Weak<Desk>,
    n: usize,
    task: &Task,
    worker: &mut Option<Worker>,
) -> Result<f64> {
    let desk = target.upgrade().context("Session ended")?;
    let worker = match worker {
        Some(worker) => worker,
        None => worker.insert(Worker::open(&desk.stems.exe)?),
    };
    {
        let mut state = desk.stems.state.lock();
        let State {
            running, meters, ..
        } = &mut *state;
        let run = running[n].as_mut().filter(|r| !r.cancelled);
        let run = run.context("Preparation stopped")?;
        run.child = Arc::downgrade(&worker.process);
        meters[n].begin(&run.child);
    }
    let root = desk.root.clone();
    drop(desk);
    let start = Instant::now();
    let bytes = worker.run(&task.clip, task.page)?;
    let took = start.elapsed().as_secs_f64();
    persist(&root, &task.clip, task.page, &bytes)?;
    Ok(took)
}

pub(super) fn work(target: &Weak<Desk>, n: usize) {
    let mut worker: Option<Worker> = None;
    let mut task: Option<Task> = None;
    let mut idle = Instant::now();
    loop {
        let result = task.as_ref().map(|t| prepare(target, n, t, &mut worker));
        let Some(desk) = target.upgrade() else { break };
        let mut state = desk.stems.state.lock();
        let saved = matches!(result, Some(Ok(_)));
        let spent = if let Some(result) = result {
            let cancelled = state.running[n].as_ref().is_some_and(|r| r.cancelled);
            state.finish(n, result);
            idle = Instant::now();
            !saved || cancelled
        } else {
            let keep = if n == 0 && state.limit > 0 {
                WARM
            } else {
                IDLE
            };
            idle.elapsed() >= keep
        };
        let old = worker.take_if(|_| spent);
        let local = task.take().is_some_and(|t| !t.clip.remote());
        task = state.claim(n);
        if worker.is_none() {
            state.helpers[n] = if task.is_some() {
                Helper::Loading
            } else {
                Helper::Closed
            };
        }
        drop(state);
        drop(old);
        if saved && local {
            desk.trim_stems(false);
        }
        drop(desk);
        if task.is_none() {
            thread::park_timeout(Duration::from_secs(1));
        }
    }
}
impl Desk {
    pub(in crate::desk) fn stem_workers(self: &Arc<Self>) -> Result<()> {
        if !crate::flags::on(crate::flags::Flag::Stems) {
            return Ok(());
        }
        let helpers = (0..POOL)
            .map(|n| {
                let target = Arc::downgrade(self);
                thread::Builder::new()
                    .name(format!("stem-model-{n}"))
                    .spawn(move || work(&target, n))
            })
            .collect::<std::io::Result<Vec<_>>>()?;
        let weak = Arc::downgrade(self);
        thread::Builder::new()
            .name("stem-queue".into())
            .spawn(move || {
                if let Some(desk) = weak.upgrade() {
                    desk.trim_stems(false);
                }
                while let Some(desk) = weak.upgrade() {
                    desk.check_workers();
                    let restored = desk.stem_scan();
                    if !desk.stems.state.lock().queue.is_empty() {
                        for helper in &helpers {
                            helper.thread().unpark();
                        }
                    }
                    drop(desk);
                    // Saved sections follow each other as fast as the disk.
                    thread::sleep(Duration::from_millis(if restored { 10 } else { 100 }));
                }
            })?;
        Ok(())
    }
}
