//! How much moves at once. Each transfer has a gate that reports its progress,
//! paces it during a set and gives it a turn on the line.
use super::*;
use std::cell::Cell;

/// The website stores a longer file in parts of half this size.
const PART_ABOVE: u64 = 64 * 1024 * 1024;
/// Files on their way at the same time.
pub(super) const WORKERS: usize = 4;
/// What their uploads may hold together. A slow line has two minutes for it.
const LINE: u64 = 64 * 1024 * 1024;

/// Whose uploads travel now and who waits, by the number of the transfer.
#[derive(Default)]
pub(super) struct Line {
    waiting: Vec<u64>,
    sending: Vec<(u64, u64)>,
    /// One at a time for the rest of this run, since together they took longer
    /// than the service allows.
    pub(super) narrow: bool,
}
impl Line {
    /// First come, first served, so a large file gets its turn too.
    pub(super) fn enter(&mut self, number: u64, bytes: u64, alone: bool) -> bool {
        if !self.waiting.contains(&number) {
            self.waiting.push(number);
        }
        let held: u64 = self.sending.iter().map(|(_, bytes)| bytes).sum();
        let room = self.sending.is_empty()
            || !(alone || self.narrow || self.sending.len() >= WORKERS || held + bytes > LINE);
        let enters = room && self.waiting[0] == number;
        if enters {
            self.waiting.remove(0);
            self.sending.push((number, bytes));
        }
        enters
    }
    pub(super) fn leave(&mut self, number: u64) {
        self.waiting.retain(|n| *n != number);
        self.sending.retain(|(n, _)| *n != number);
    }
}

/// One transfer's way to report progress and to learn that it has to end.
pub(super) struct Gate<'a> {
    desk: &'a Desk,
    pub(super) number: u64,
    done: Cell<u64>,
    background: Cell<bool>,
    asked: Cell<Instant>,
    due: Cell<Instant>,
    rate: u64,
    size: u64,
    up: bool,
    /// The track to hold back once it is private.
    guard: Option<Id>,
    /// What this try found stored, and whether it added to that.
    stored: Cell<Option<u64>>,
    pub(super) moved: Cell<bool>,
    /// Its request took too long beside others. By itself it may do.
    pub(super) crowded: Cell<bool>,
    /// When this try and its first and last bytes went.
    begun: Instant,
    bytes: Cell<Option<(Instant, Instant)>>,
}
/// Ends a transfer's turn, however it ends.
struct Turn<'a>(&'a Gate<'a>);
impl Drop for Turn<'_> {
    fn drop(&mut self) {
        let number = self.0.number;
        let mut q = self.0.desk.vault.lock();
        q.line.leave(number);
        q.preparing.take_if(|n| *n == number);
    }
}
impl<'a> Gate<'a> {
    pub(super) fn new(desk: &'a Desk, number: u64, bytes: u64) -> Option<Self> {
        let background = !desk.quiet();
        let (size, up, guard) = {
            let mut q = desk.vault.lock();
            let t = q.advance(number)?;
            t.done = bytes;
            let guard = match t.what {
                What::Keep { id, alone: false } => Some(id),
                _ => None,
            };
            let (size, up) = (t.size, t.up);
            q.background = background;
            (size, up, guard)
        };
        // A large file goes in parts, each a request of its own.
        let request = if size > PART_ABOVE {
            PART_ABOVE / 2
        } else {
            size
        };
        let now = Instant::now();
        // Leave headroom for the storage service's upload timeout on long files.
        Some(Self {
            desk,
            number,
            done: Cell::new(bytes),
            background: Cell::new(background),
            asked: Cell::new(now),
            due: Cell::new(now),
            size,
            up,
            rate: (512 * 1024).max(request.div_ceil(80)),
            guard,
            stored: Cell::new(None),
            moved: Cell::new(false),
            crowded: Cell::new(false),
            begun: now,
            bytes: Cell::new(None),
        })
    }
    fn wait(&self, mut ready: impl FnMut(&mut Vault) -> bool) -> Result<Turn<'_>> {
        let turn = Turn(self);
        loop {
            ensure!(self.step(0), "Transfer stopped");
            if ready(&mut self.desk.vault.lock()) {
                return Ok(turn);
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
    /// Hash or seal one file at a time. Decks and the window need the rest of
    /// this computer.
    pub(super) fn alone<T>(&self, work: impl FnOnce() -> Result<T>) -> Result<T> {
        let _turn = self.wait(|q| *q.preparing.get_or_insert(self.number) == self.number)?;
        work()
    }
    /// Sizes and times only.
    pub(super) fn log(&self) {
        let (first, last) = self.bytes.get().unwrap_or((self.begun, self.begun));
        crate::logs::line(&format!(
            "vault: {} {} bytes, prepare {} ms, send {} ms, commit {} ms",
            if self.up { "up" } else { "down" },
            self.size,
            (first - self.begun).as_millis(),
            (last - first).as_millis(),
            last.elapsed().as_millis(),
        ));
    }
}
impl Transit for Gate<'_> {
    fn prepare(&self, work: &mut dyn FnMut() -> Result<()>) -> Result<()> {
        self.alone(work)
    }
    fn send(&self, bytes: u64, post: &mut dyn FnMut() -> Result<String>) -> Result<String> {
        let mut shared = false;
        let _turn = self.wait(|q| {
            shared = !q.line.narrow;
            q.line.enter(self.number, bytes, self.background.get())
        })?;
        let sent = post();
        if (sent.as_ref()).is_err_and(|e| e.to_string() == crate::https::TOO_SLOW) {
            self.crowded.set(shared);
            self.desk.vault.lock().line.narrow = true;
        }
        sent
    }
    fn allowed(&self) -> bool {
        self.guard
            .is_none_or(|id| !self.desk.data.lock().catalog.protected(id))
    }
    fn stored(&self, bytes: u64) {
        if self
            .stored
            .replace(Some(bytes))
            .is_some_and(|old| bytes > old)
        {
            self.moved.set(true);
        }
        self.done.set(bytes);
        if let Some(t) = self.desk.vault.lock().working(self.number) {
            t.done = bytes;
        }
    }
    fn step(&self, bytes: usize) -> bool {
        let now = Instant::now();
        if now.duration_since(self.asked.get()) >= Duration::from_millis(200) {
            self.asked.set(now);
            self.background.set(!self.desk.quiet());
        }
        self.done.set(self.done.get().saturating_add(bytes as u64));
        if bytes > 0 {
            let first = self.bytes.get().map_or(now, |(first, _)| first);
            self.bytes.set(Some((first, now)));
        }
        {
            let mut q = self.desk.vault.lock();
            let Some(t) = q.advance(self.number) else {
                return false;
            };
            t.done = self.done.get().min(t.size);
            q.background = self.background.get();
        }
        if !self.background.get() {
            self.due.set(now);
            return true;
        }
        if bytes == 0 {
            return true;
        }
        // Charge network time against the delay. Never hold a lock while
        // pacing, and keep Stop responsive even on a large network buffer.
        let interval = Duration::from_secs_f64(bytes as f64 / self.rate as f64);
        let due = (self.due.get() + interval).max(now);
        self.due.set(due);
        while let Some(left) = due.checked_duration_since(Instant::now()) {
            thread::sleep(left.min(Duration::from_millis(40)));
            if self.desk.vault.lock().advance(self.number).is_none() {
                return false;
            }
        }
        true
    }
}
