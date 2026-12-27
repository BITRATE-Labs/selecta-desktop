//! One background exchange for all linked computers. Successful saves only
//! wake it when the journal advanced. Acknowledging a page never advances it.
use super::*;
use std::collections::BTreeSet;

const QUIET: Duration = Duration::from_secs(2);
const RETRY: Duration = Duration::from_secs(300);

// A row can stay pending for a whole set. Checking for the end of the
// set must not turn an offline computer's five minute retry into a poll.
#[derive(Default)]
struct Schedule {
    wake: bool,
    rows: bool,
    retry: Option<Instant>,
}

impl Schedule {
    fn ready(&mut self, receiver: &crossbeam_channel::Receiver<()>) -> bool {
        loop {
            match receiver.recv_timeout(self.wait(Instant::now())) {
                Err(RecvTimeoutError::Disconnected) => return false,
                Ok(()) => {
                    self.wake = true;
                }
                Err(RecvTimeoutError::Timeout) => return true,
            }
        }
    }

    fn wait(&self, now: Instant) -> Duration {
        if self.wake || self.rows {
            QUIET
        } else {
            self.retry
                .map_or(Duration::MAX, |at| at.saturating_duration_since(now))
        }
    }

    fn start_pass(&mut self, skipped: &mut HashSet<String>) -> bool {
        if !self.check(Instant::now()) {
            return false;
        }
        // A lookup can itself bring a peer online. Keep
        // skipped rows for the remainder of this pass.
        if !self.rows {
            skipped.clear();
        }
        true
    }

    fn check(&mut self, now: Instant) -> bool {
        if self.wake || self.retry.is_some_and(|at| now >= at) {
            self.retry = None;
            self.wake = false;
            true
        } else {
            false
        }
    }

    fn later(&mut self, now: Instant) {
        self.retry.get_or_insert(now + RETRY);
    }
}

#[derive(Default)]
struct Progress {
    heard: u64,
    last: Option<u64>,
    unsupported: bool,
}

#[derive(Default)]
pub(in crate::desk::computers) struct Links {
    active: AtomicBool,
    prepared: AtomicBool,
    wake: Mutex<Option<Sender<()>>>,
    generation: AtomicU64,
    saved: AtomicU64,
    progress: Mutex<HashMap<String, Progress>>,
    rows: Mutex<BTreeSet<String>>,
}

impl Links {
    pub(in crate::desk::computers) fn stop(&self) {
        self.active.store(false, Ordering::Release);
        self.prepared.store(false, Ordering::Release);
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.wake.lock().take();
        self.progress.lock().clear();
        self.rows.lock().clear();
    }

    pub(in crate::desk::computers) fn remove(&self, id: &str) {
        self.progress.lock().remove(id);
    }

    pub(in crate::desk::computers) fn time(&self, id: &str) -> Option<u64> {
        self.progress.lock().get(id)?.last
    }

    pub(in crate::desk::computers) fn wake(&self) {
        if let Some(wake) = &*self.wake.lock() {
            let _ = wake.try_send(());
        }
    }

    pub(in crate::desk::computers) fn saved(&self, position: u64) {
        if self.active.load(Ordering::Acquire)
            && self.saved.swap(position, Ordering::AcqRel) != position
        {
            self.wake();
        }
    }

    pub(super) fn pending(&self, rows: Vec<String>) {
        if !rows.is_empty() {
            self.rows.lock().extend(rows);
            self.wake();
        }
    }

    // Either computer can open the first exchange. Both paths hold files
    // and data, so an incoming page cannot overwrite an undated local cue.
    pub(super) fn prepare(&self, c: &mut Catalog) -> Result<()> {
        if !self.prepared.load(Ordering::Acquire) {
            items::legacy(c)?;
            c.settle()?;
            self.prepared.store(true, Ordering::Release);
        }
        Ok(())
    }

    fn needs(&self, id: &str, latest: u64) -> bool {
        self.progress
            .lock()
            .get(id)
            .is_none_or(|p| !p.unsupported && (p.last.is_none() || p.heard < latest))
    }

    fn done(&self, desk: &Desk, id: &str, mark: &Mark) {
        let data = desk.data.lock();
        let heard = data.catalog.writer.since(mark, &data.catalog.eras);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        if desk.paired(id) {
            self.progress.lock().insert(
                id.into(),
                Progress {
                    heard,
                    last: Some(now),
                    unsupported: false,
                },
            );
        }
    }
}

impl Desk {
    pub(in crate::desk) fn computer_saved(&self, position: u64) {
        self.computers.sync.saved(position);
    }

    pub(in crate::desk::computers) fn computer_links(self: &Arc<Self>) -> Result<()> {
        let links = &self.computers.sync;
        let mut slot = links.wake.lock();
        if let Some(wake) = &*slot {
            let _ = wake.try_send(());
            return Ok(());
        }
        let (wake, receiver) = crossbeam_channel::bounded(1);
        let weak = Arc::downgrade(self);
        let generation = links.generation.load(Ordering::Acquire);
        std::thread::Builder::new()
            .name("computer-links".into())
            .spawn(move || {
                selecta_room::scheduler::background();
                let mut next = Schedule {
                    wake: true,
                    ..Default::default()
                };
                let mut skipped = HashSet::new();
                let mut prepared = None;
                loop {
                    if !next.ready(&receiver) {
                        return;
                    }
                    let Some(desk) = weak.upgrade() else { return };
                    let sync = &desk.computers.sync;
                    if sync.generation.load(Ordering::Acquire) != generation {
                        return;
                    }
                    if next.start_pass(&mut skipped)
                        && desk.send_notes(generation, &mut prepared).is_err()
                    {
                        next.later(Instant::now());
                    }
                    next.rows = desk.next_linked_row(next.rows, &mut skipped);
                    if !skipped.is_empty() {
                        next.later(Instant::now());
                    }
                }
            })?;
        *slot = Some(wake);
        links.active.store(true, Ordering::Release);
        Ok(())
    }

    // Resolve one unread row without holding any library or link locks.
    pub(super) fn next_linked_row(
        self: &Arc<Self>,
        pending: bool,
        skipped: &mut HashSet<String>,
    ) -> bool {
        let rows = &self.computers.sync.rows;
        if self.in_a_set() {
            return pending || !rows.lock().is_empty() || lists::pending(self, skipped);
        }
        let row = rows.lock().pop_first();
        if let Some(key) = row {
            let _ = self.resolve_note_row(&key);
            true
        } else {
            lists::resolve(self, skipped).unwrap_or(false)
        }
    }

    fn send_notes(self: &Arc<Self>, generation: u64, prepared: &mut Option<u64>) -> Result<()> {
        let position = self.data.lock().catalog.writer.position();
        if *prepared != Some(position) {
            self.prepare_notes()?;
            *prepared = Some(position);
        }
        let sync = &self.computers.sync;
        let peers = self.computers.names.lock().clone();
        let mut result = Ok(());
        for (id, name) in peers {
            let latest = self.data.lock().catalog.writer.position();
            if !sync.needs(&id, latest) {
                continue;
            }
            let current =
                || self.paired(&id) && sync.generation.load(Ordering::Acquire) == generation;
            if current()
                && let Err(e) = self.exchange_notes(&id, &name, &current)
                && current()
            {
                result = Err(e);
            }
        }
        result
    }

    fn prepare_notes(&self) -> Result<()> {
        let _files = self.files.lock();
        let mut data = self.data.lock();
        let before = data.catalog.writer.position();
        self.computers.sync.prepare(&mut data.catalog)?;
        let changed = self.follow_notes(&mut data)?;
        data.catalog.settle()?;
        if changed || data.catalog.writer.position() != before {
            self.settle_privacy(&mut data);
            self.save_soon()
        }
        Ok(())
    }

    pub(in crate::desk::computers) fn answer_notes(
        &self,
        id: &str,
        page: Page,
        pace: &mut Pace,
    ) -> Result<Page> {
        #[cfg(test)]
        self.computers.notes_asked.fetch_add(1, Ordering::Relaxed);
        let name = self
            .computers
            .names
            .lock()
            .iter()
            .find(|(peer, _)| peer == id)
            .map(|(_, name)| name.clone())
            .context(REMOVED)?;
        let heard = page.heard.clone();
        let quiet = page.empty();
        page.take(self, id, &name)?;
        let reply = Page::next(self, id, &heard)?;
        if quiet && reply.empty() && reply.upto == heard {
            self.computers.sync.done(self, id, &heard);
        }
        pace.wait(self.in_a_set(), reply.bytes()? as u64);
        Ok(reply)
    }

    fn note_reply(&self, open: &mut Open, current: &dyn Fn() -> bool) -> Result<Reply> {
        let (reply, bytes) = match self.reply(open, current) {
            Err(e) if e.to_string() == "Update Selecta on that computer to use this" => {
                (Reply::Unknown, vec![])
            }
            other => other?,
        };
        ensure!(current() && bytes.is_empty(), REMOVED);
        Ok(reply)
    }

    fn exchange_notes(
        self: &Arc<Self>,
        id: &str,
        name: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<()> {
        let mut open = self.dial(&self.computer(id)?, current)?;
        let mut pace = Pace(Instant::now());
        let mut page = Page::first(self, id);
        loop {
            pace.wait(self.in_a_set(), page.bytes()? as u64);
            ensure!(current(), REMOVED);
            open.link.send(&Request::Notes(page), &[])?;
            let reply = self.note_reply(&mut open, current)?;
            let Reply::Notes(answer) = reply else {
                self.computers
                    .sync
                    .progress
                    .lock()
                    .entry(id.into())
                    .or_default()
                    .unsupported = true;
                break;
            };
            let heard = answer.heard.clone();
            let quiet = answer.empty();
            answer.take(self, id, name)?;
            page = Page::next(self, id, &heard)?;
            if quiet && page.empty() && page.upto == heard {
                self.computers.sync.done(self, id, &heard);
                break;
            }
        }
        self.keep_ready(id, open);
        Ok(())
    }
}

#[test]
fn a_deferred_row_does_not_redial_offline_computers() {
    let start = Instant::now();
    let mut next = Schedule::default();
    assert_eq!(next.wait(start), Duration::MAX);
    next.wake = true;
    assert_eq!(next.wait(start), QUIET);
    assert!(next.check(start));
    next.later(start);
    next.rows = true;
    for n in 1..150 {
        let tick = start + QUIET * n;
        assert_eq!(next.wait(tick), QUIET);
        assert!(!next.check(tick));
        next.later(tick);
    }
    next.rows = false;
    assert_eq!(next.wait(start + QUIET * 149), QUIET);
    assert!(next.check(start + RETRY));
    assert_eq!(next.wait(start + RETRY), Duration::MAX);
    next.later(start + RETRY);
    next.wake = true;
    assert!(next.check(start + RETRY + QUIET));
}
