//! Pick at most one section per tick. Scan each deck before reserving the
//! worker so a saved section at the playhead can still win while it is busy.
use super::*;
use schedule::{Plan, Rank};

struct Scan<'a> {
    desk: &'a Desk,
    live: Weak<LiveMutex>,
    solo: bool,
    strained: bool,
    candidate: Option<(Rank, Task)>,
    external: [bool; DECKS],
    running_short: usize,
}

impl Progress {
    fn still_waiting(&self, clip: &Clip, at: usize) -> bool {
        if !self.waiting_audio
            || !self.preparing
            || self.active.is_some()
            || self.paused
            || self.waiting
        {
            return false;
        }
        // The full planner sleeps while another deck has the helper. Check
        // the playhead, or the two edges of its already prepared span.
        let Some(span) = self.ready.iter().find(|span| span.has(at)) else {
            return !clip.detail_input_ready(at);
        };
        !clip.detail_input_ready(span.until as usize)
            && (span.from == 0 || !clip.detail_input_ready(usize::from(span.from - 1)))
    }
}

/// What must be free before the next section starts.
fn start_mib(open: bool) -> u64 {
    PREPARE_MIB - if open { HELD_MIB } else { 0 }
}

impl Track {
    fn refresh(
        &mut self,
        c: &Clip,
        at: usize,
        disk: Option<Vec<usize>>,
        strained: bool,
        busy: bool,
        open: bool,
    ) -> Option<Span> {
        if let Some(pages) = disk {
            self.disk = pages;
            self.checked = true;
        }
        self.disk.retain(|&i| !c.detail_ready(i));
        self.show_ready(c);
        let p = &mut self.progress;
        if p.active.is_none()
            && matches!(p.ready.as_slice(), [span] if span.from == 0 && span.until as usize == c.detail_len())
        {
            p.preparing = false;
        }
        p.paused = p.preparing && strained;
        p.waiting = p.preparing && !busy && !preload::headroom(start_mib(open));
        p.waiting_audio = p.still_waiting(c, at);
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

    fn wants_worker(&self, busy: bool) -> bool {
        let p = &self.progress;
        !busy && p.preparing && !p.paused && !p.waiting
    }

    fn next_page(
        &mut self,
        at: usize,
        plan: &Plan,
        target: Option<usize>,
        can_compute: bool,
    ) -> Option<(usize, bool)> {
        let p = &mut self.progress;
        if can_compute {
            p.waiting_audio = target.is_none() && p.active.is_none();
        }
        // Cached playhead audio wins even when its model context has
        // not arrived. Otherwise use the nearest complete input window.
        let cached = self.disk.iter().copied().min_by_key(|&page| plan.due(page));
        let wanted = target
            .filter(|_| can_compute)
            .into_iter()
            .chain(cached)
            .min_by_key(|&page| (plan.due(page), Some(page) != cached));
        let (page, compute) = choose_page(&self.disk, wanted, at, can_compute)?;
        if !compute && (!p.enabled || !preload::headroom(512)) {
            return None;
        }
        Some((page, compute))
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

    fn refresh_deck(
        &self,
        i: usize,
        d: Deck,
        c: &Arc<Clip>,
    ) -> Option<(Option<schedule::Hints>, bool)> {
        let read = {
            let st = self.desk.stems.state.lock();
            !st.tracks[i].matches(d, c) || !st.tracks[i].checked
        };
        // No file operation or large copy holds a UI, session or audio lock.
        let disk = read.then(|| files(&self.desk.root, c));
        let at = focus(d);
        let (auto, enabled) = self.desk.stem_defaults(c, self.solo);
        let mut st = self.desk.stems.state.lock();
        let busy = st.busy || st.paused;
        let open = st.open;
        let job = &mut st.tracks[i];
        job.update(d, c, auto, enabled);
        let area = job.refresh(c, at, disk, self.strained, busy, open);
        if !self.solo {
            self.notify_room(i, d, c, job.progress.enabled);
        } else if let Some(change) = job.detail_change(i, d, area) {
            drop(st);
            self.request(change);
            return None;
        }
        let worker = job.wants_worker(busy);
        // Avoid forecasting, prediction allocations and full-track scans
        // while the worker is busy or once everything is prepared.
        if !worker && (!job.progress.enabled || job.disk.is_empty()) {
            return None;
        }
        Some((st.hints[i], worker))
    }

    fn consider(&mut self, board: &Board, i: usize, c: Option<&Arc<Clip>>) {
        let d = board.decks[i];
        let Some(c) = c.filter(|c| d.ready() && d.id == c.id) else {
            self.desk.stems.state.lock().tracks[i] = Track::default();
            return;
        };
        let Some((hints, worker)) = self.refresh_deck(i, d, c) else {
            return;
        };
        let external = self.external[i] && self.desk.audio.input_enabled(i);
        let plan = Plan::new(board, i, external, &self.desk.phrase_lines.lock()[i], hints);
        let target = if worker { plan.target(c) } else { None };
        let mut st = self.desk.stems.state.lock();
        let turn = st.turn;
        let busy = st.busy || st.paused;
        let job = &mut st.tracks[i];
        let can_compute = worker && job.wants_worker(busy);
        let Some((page, compute)) = job.next_page(focus(d), &plan, target, can_compute) else {
            return;
        };
        if compute && plan.running_short(page) {
            self.running_short += 1;
        }
        let score = plan.rank(page, compute, i, turn);
        if self
            .candidate
            .as_ref()
            .is_none_or(|(best, _)| score < *best)
        {
            self.candidate = Some((
                score,
                Task {
                    side: i,
                    clip: c.clone(),
                    page,
                    rev: d.rev,
                    compute,
                    automatic: self.solo
                        && !job.manual
                        && !d.part_eq
                        && d.parts == selecta_engine::parts::ALL,
                },
            ));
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
            external: self.external_channels(),
            running_short: 0,
        };
        for (i, c) in clips.iter().enumerate() {
            scan.consider(&board, i, c.as_ref());
        }
        let (_, mut task) = scan.candidate?;
        task.automatic &=
            scan.running_short < 2 && board.beat_fx.parts == selecta_engine::parts::ALL;
        self.start_section(&board, task)
    }

    fn start_section(&self, board: &Board, t: Task) -> Option<Task> {
        if !t.compute {
            // The background queue reads at most one saved page per tick.
            // A model working on a different section never blocks this read.
            let read = restore(&self.root, &t.clip, t.page);
            let mut state = self.stems.state.lock();
            state.turn = (t.side + 1) % DECKS;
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
        if state.paused {
            return None;
        }
        let job = &mut state.tracks[t.side];
        if !job.matches(board.decks[t.side], &t.clip) || !job.progress.preparing {
            return None;
        }
        job.progress.active = Some(t.page);
        state.turn = (t.side + 1) % DECKS;
        state.busy = true;
        Some(t)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_prepared_tail_still_notices_audio_arriving_before_it() -> Result<()> {
        let clip = Clip::paged(Id([24; 32]), CHUNK + 1, vec![])?;
        let p = Progress {
            preparing: true,
            waiting_audio: true,
            ready: vec![Span { from: 1, until: 2 }],
            ..Default::default()
        };
        assert!(p.still_waiting(&clip, 1));
        let source = Clip::new(clip.id, vec![[0.; 2]; clip.frames()]);
        for i in 0..clip.frames().div_ceil(PAGE) {
            clip.publish(i, source.page(i).unwrap().into())?;
        }
        assert!(!p.still_waiting(&clip, 1));
        Ok(())
    }

    #[test]
    fn arriving_audio_clears_the_wait_while_another_deck_has_the_helper() -> Result<()> {
        let clip = Clip::paged(Id([16; 32]), PAGE + 1, vec![])?;
        let mut job = Track::default();
        job.progress.preparing = true;
        job.progress.waiting_audio = true;
        clip.publish(0, vec![[0.; 2]; PAGE].into())?;
        job.refresh(&clip, 0, None, false, true, false);
        assert!(job.progress.waiting_audio);
        clip.publish(1, vec![[0.; 2]; 1].into())?;
        job.refresh(&clip, 0, None, false, true, false);
        assert!(!job.progress.waiting_audio);
        assert!(job.progress.preparing && job.progress.active.is_none());
        assert!(!job.wants_worker(true));
        Ok(())
    }
}
