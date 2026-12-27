//! Pick at most one section per tick. Scan each deck before reserving the
//! worker so a saved section at the playhead can still win while it is busy.
use super::*;

struct Scan<'a> {
    desk: &'a Desk,
    live: Weak<LiveMutex>,
    solo: bool,
    strained: bool,
    candidate: Option<Task>,
    rank: (u8, bool, u64),
}

impl Track {
    fn refresh(
        &mut self,
        c: &Clip,
        at: usize,
        disk: Option<Vec<usize>>,
        ready: Vec<Span>,
        strained: bool,
        busy: bool,
    ) -> Option<Span> {
        if let Some(pages) = disk {
            self.disk = pages;
            self.checked = true;
        }
        self.disk.retain(|&i| !c.detail_ready(i));
        let p = &mut self.progress;
        if p.ready != ready {
            p.vocals = c.vocal_ranges();
        }
        p.ready = ready;
        p.paused = p.preparing && strained;
        p.waiting = p.preparing && !busy && !preload::headroom(PREPARE_MIB);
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

    fn next_page(
        &mut self,
        c: &Clip,
        at: usize,
        order: &[usize],
        target: Option<usize>,
        busy: bool,
    ) -> Option<(usize, bool)> {
        let p = &mut self.progress;
        let complete = matches!(p.ready.as_slice(), [span] if span.from == 0 && span.until as usize == c.detail_len());
        if complete && p.active.is_none() {
            p.preparing = false;
        }
        p.waiting_audio = p.preparing && !complete && target.is_none() && p.active.is_none();
        let can_compute = !busy && p.preparing && !p.paused && !p.waiting;
        // Cached playhead audio wins even when its model context has
        // not arrived. Otherwise use the nearest complete input window.
        let cached = order.iter().copied().find(|p| self.disk.contains(p));
        let wanted = if can_compute {
            target.or(cached)
        } else {
            cached
        };
        let (page, compute) = choose_page(&self.disk, wanted, at, can_compute)?;
        if !compute && (!p.enabled || !preload::headroom(512)) {
            return None;
        }
        Some((page, compute))
    }
}

fn page_priority(order: &[usize], page: usize, playing: bool) -> u8 {
    match order.iter().position(|&p| p == page) {
        Some(0) if playing => 5,
        Some(0) => 4,
        Some(1) if playing => 3,
        Some(_) => 2,
        None => 1,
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

    fn consider(&mut self, i: usize, d: Deck, c: Option<&Arc<Clip>>) {
        let Some(c) = c.filter(|c| d.ready() && d.id == c.id) else {
            let mut st = self.desk.stems.state.lock();
            st.tracks[i] = Track::default();
            return;
        };
        let (read, hints) = {
            let st = self.desk.stems.state.lock();
            let hints = st.hints[i]
                .filter(|(id, rev, _)| d.id == *id && d.rev == *rev)
                .map(|(_, _, positions)| positions)
                .unwrap_or_default();
            (!st.tracks[i].matches(d, c) || !st.tracks[i].checked, hints)
        };
        // No file operation or large copy holds a UI, session or audio lock.
        let disk = read.then(|| files(&self.desk.root, c));
        let ready = c.detail_ranges();
        let at = focus(d);
        let (auto, enabled) = self.desk.stem_defaults(c, self.solo);
        let order = stem_order(d, hints);
        let target = next(c, at, &order);
        let mut st = self.desk.stems.state.lock();
        let busy = st.busy;
        let job = &mut st.tracks[i];
        job.update(d, c, auto, enabled);
        let area = job.refresh(c, at, disk, ready, self.strained, busy);
        if !self.solo {
            self.notify_room(i, d, c, job.progress.enabled);
        } else if let Some(change) = job.detail_change(i, d, area) {
            drop(st);
            self.request(change);
            return;
        }
        let Some((page, compute)) = job.next_page(c, at, &order, target, busy) else {
            return;
        };
        let priority = page_priority(&order, page, d.playing);
        let score = (priority, !compute, job.priority);
        if self.candidate.is_none() || score > self.rank {
            self.rank = score;
            self.candidate = Some(Task {
                side: i,
                clip: c.clone(),
                page,
                rev: d.rev,
                compute,
            });
        }
    }
}

impl Desk {
    pub(super) fn stem_scan(&self) -> Option<Task> {
        let (live, board, clips, solo) = {
            let mode = self.mode.try_lock()?;
            let session = mode.session().ok()?;
            let solo = session.status.try_lock()?.role == Actor::Solo;
            let (b, c) = deck_sources(&session.live.try_lock()?.mix, solo);
            (Arc::downgrade(&session.live), b, c, solo)
        };
        let mut scan = Scan {
            desk: self,
            live,
            solo,
            strained: self.health.strained(),
            candidate: None,
            rank: (0, false, 0),
        };
        for (i, c) in clips.iter().enumerate() {
            scan.consider(i, board.decks[i], c.as_ref());
        }
        self.start_section(&board, scan.candidate?)
    }

    fn start_section(&self, board: &Board, t: Task) -> Option<Task> {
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
}
