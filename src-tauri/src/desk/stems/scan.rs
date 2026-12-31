//! Plan the next sections ten times a second. Saved ones come from disk here
//! and never wait for a helper. The rest go to the shared queue.
use super::*;
use pool::POOL;
use schedule::{Plan, Rank};

/// Enough for every helper to finish at once between two plans.
const QUEUE: usize = POOL * 2;

struct Scan<'a> {
    desk: &'a Desk,
    live: Weak<LiveMutex>,
    solo: bool,
    strained: bool,
    low_memory: bool,
    saved: Option<(Rank, Task)>,
    queue: Vec<(Rank, Task)>,
    external: [bool; DECKS],
}

impl Track {
    fn refresh(
        &mut self,
        c: &Clip,
        at: usize,
        disk: Option<Vec<usize>>,
        strained: bool,
        low_memory: bool,
    ) -> Option<Span> {
        if let Some(pages) = disk {
            self.disk = pages;
            self.checked = true;
        }
        self.disk.retain(|&i| !c.detail_ready(i));
        self.show_ready(c);
        self.settle(c);
        let p = &mut self.progress;
        p.paused = p.preparing && strained;
        p.waiting = p.preparing && low_memory;
        if !self.wants_worker() {
            self.progress.waiting_audio = false;
        }
        let p = &self.progress;
        if p.enabled {
            p.ready.iter().copied().find(|s| s.has(at))
        } else {
            None
        }
    }

    fn detail_change(&mut self, i: usize, d: Deck, area: Option<Span>) -> Option<Change> {
        if d.detail == area {
            self.last = area;
            self.requested = None;
        } else if self.last != area
            || self
                .requested
                .is_none_or(|at| at.elapsed() > Duration::from_millis(800))
        {
            let mut change = Change::new(i, Op::DetailedParts, 0.).on(&d);
            change.detail = area;
            self.last = area;
            self.requested = Some(std::time::Instant::now());
            return Some(change);
        }
        None
    }

    fn wants_worker(&self) -> bool {
        let p = &self.progress;
        p.preparing && !p.paused && !p.waiting
    }
}

impl Scan<'_> {
    fn notify_room(&self, i: usize, d: Deck, c: &Arc<Clip>, enabled: bool) {
        // The room negotiates a common span. Only solo playback sends
        // DetailedParts directly to the mixer.
        if let Some(mode) = self.desk.mode.try_lock()
            && let Ok(session) = mode.session()
            && self.live.ptr_eq(&Arc::downgrade(&session.live))
        {
            session.studio_enabled(i, &d, c, enabled);
        }
    }

    fn request(&self, change: Change) {
        if let Some(mode) = self.desk.mode.try_lock()
            && let Ok(session) = mode.session()
            && self
                .live
                .upgrade()
                .is_some_and(|l| Arc::ptr_eq(&l, &session.live))
        {
            let _ = session.request(change);
        }
    }

    fn refresh_deck(&self, i: usize, d: Deck, c: &Arc<Clip>) -> Option<Option<schedule::Hints>> {
        let read = {
            let st = self.desk.stems.state.lock();
            !st.tracks[i].matches(d, c) || !st.tracks[i].checked
        };
        // No file operation or large copy holds a UI, session or audio lock.
        let disk = read.then(|| files(&self.desk.root, c));
        let at = focus(d);
        let (auto, enabled) = self.desk.stem_defaults(c, self.solo);
        let mut st = self.desk.stems.state.lock();
        let job = &mut st.tracks[i];
        job.update(d, c, auto, enabled);
        let area = job.refresh(c, at, disk, self.strained, self.low_memory);
        let change = if self.solo {
            job.detail_change(i, d, area)
        } else {
            self.notify_room(i, d, c, job.progress.enabled);
            None
        };
        // Avoid forecasting, prediction allocations and full-track scans
        // once everything is prepared.
        let work = job.wants_worker() || job.progress.enabled && !job.disk.is_empty();
        let hints = st.hints[i];
        drop(st);
        if let Some(change) = change {
            self.request(change);
        }
        work.then_some(hints)
    }

    fn consider(&mut self, board: &Board, i: usize, c: Option<&Arc<Clip>>) {
        let d = board.decks[i];
        let Some(c) = c.filter(|c| d.ready() && d.id == c.id) else {
            self.desk.stems.state.lock().tracks[i] = Track::default();
            return;
        };
        let Some(hints) = self.refresh_deck(i, d, c) else {
            return;
        };
        let external = self.external[i] && self.desk.audio.input_enabled(i);
        let plan = Plan::new(board, i, external, &self.desk.phrase_lines.lock()[i], hints);
        let task = |page| Task {
            side: i,
            clip: c.clone(),
            page,
            rev: d.rev,
        };
        let (turn, taken, saved, worker) = {
            let st = self.desk.stems.state.lock();
            let job = &st.tracks[i];
            let saved = job.disk.iter().copied().min_by_key(|&page| plan.due(page));
            let taken = [&job.disk[..], &job.progress.active].concat();
            let saved = saved.filter(|_| job.progress.enabled);
            (st.turn, taken, saved, job.wants_worker())
        };
        if let Some(page) = saved {
            let rank = plan.rank(page, 0, i, turn);
            if self.saved.as_ref().is_none_or(|(best, _)| rank < *best) {
                self.saved = Some((rank, task(page)));
            }
        }
        if !worker {
            return;
        }
        let pages = plan.targets(c, taken.clone(), QUEUE);
        self.desk.stems.state.lock().tracks[i]
            .progress
            .waiting_audio = pages.is_empty() && taken.is_empty();
        for (nth, page) in pages.into_iter().enumerate() {
            self.queue.push((plan.rank(page, nth, i, turn), task(page)));
        }
    }
}

impl Desk {
    /// Plan the queue and read at most one saved section. True if it did.
    pub(super) fn stem_scan(&self) -> bool {
        self.stem_plan()
            .is_some_and(|saved| self.stem_restore(saved))
    }

    fn stem_plan(&self) -> Option<Task> {
        let (live, board, clips, solo) = {
            let mode = self.mode.try_lock()?;
            let session = mode.session().ok()?;
            let solo = session.status.try_lock()?.role == Actor::Solo;
            let (b, c) = deck_sources(&session.live.try_lock()?.mix, solo);
            (Arc::downgrade(&session.live), b, c, solo)
        };
        let memory = self.stem_memory();
        let mut scan = Scan {
            desk: self,
            live,
            solo,
            strained: self.health.strained(),
            low_memory: memory == 0,
            saved: None,
            queue: vec![],
            external: self.external_channels(),
        };
        for (i, c) in clips.iter().enumerate() {
            scan.consider(&board, i, c.as_ref());
        }
        let Scan {
            strained,
            saved,
            mut queue,
            ..
        } = scan;
        queue.sort_by_key(|(rank, _)| *rank);
        let limit = if strained {
            0
        } else {
            self.stem_limit(memory, board.decks.iter().any(|d| d.playing))
        };
        let mut state = self.stems.state.lock();
        state.limit = limit;
        state.queue = queue.into_iter().map(|(_, t)| t).take(QUEUE).collect();
        saved.map(|(_, task)| task)
    }

    // A helper working on a different section never blocks this read.
    fn stem_restore(&self, t: Task) -> bool {
        if !preload::headroom(512) {
            return false;
        }
        let read = restore(&self.root, &t.clip, t.page);
        let mut state = self.stems.state.lock();
        state.turn = (t.side + 1) % DECKS;
        let job = &mut state.tracks[t.side];
        if t.matches(job) {
            job.disk.retain(|i| *i != t.page);
            job.show_ready(&t.clip);
            if read.is_err() {
                job.progress.error =
                    Some("A saved region is missing or damaged. Prepare it again.".to_string());
            }
        }
        true
    }
}
