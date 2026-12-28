//! Every track gets its key, BPM and grid by itself, however it was added,
//! also in a room and while music plays: one at a time, behind everything
//! else this computer does. It never moves a deck, writes a music file or
//! touches the live clip cache.
use super::*;
use selecta_desk::grids::{fill, wanted};
use selecta_engine::rhythm::Measured;
use std::{
    cell::Cell,
    time::{Duration, Instant},
};

pub(in crate::desk) use selecta_desk::grids::Queue;

/// Percent of a block's own time. Above it the sound needs the processor.
const LOAD: u16 = 55;
/// Each save makes the window read the whole library again.
const SAVE_EVERY: Duration = Duration::from_secs(10);
const PAUSE: Duration = Duration::from_millis(500);

impl Catalog {
    /// Up to 0.8.0 any saved edit made the tempo the DJ's own, also the
    /// default 120 of a track nobody had measured.
    pub(in crate::desk) fn settle_tempos(&mut self, entries: &mut HashMap<Id, Entry>) {
        for (id, notes) in &mut self.local {
            let Some(e) = entries.get_mut(id).filter(|e| e.wants_grid()) else {
                continue;
            };
            if !notes.pinned.contains(&shared::Field::Grid) {
                continue;
            }
            if e.marks.bpm == Marks::default().bpm {
                e.tagged = false;
                notes.pinned.remove(&shared::Field::Grid);
                notes.manual = !notes.pinned.is_empty();
            } else {
                e.meta.insert(Entry::GRID_TRIED.into(), "off".into());
            }
        }
    }
    /// Linked libraries keep their own grids and keys.
    fn linked_row(&self, id: Id) -> bool {
        let key = id.to_string();
        self.sources().any(|s| s.items.contains_key(&key))
    }
}
impl Desk {
    // A deck load or an edit can finish a queued job before its turn.
    // Check both sources of user overrides before doing any file work.
    pub(super) fn pending_measurements(&self, id: Id) -> Option<(Entry, [bool; 2])> {
        let data = self.data.lock();
        let entry = self.lib.lookup(id).ok()?;
        let wanted = wanted(&entry, data.catalog.local.get(&id));
        (wanted.contains(&true) && !data.catalog.linked_row(id)).then_some((entry, wanted))
    }

    /// Still to be analysed, read from the library itself.
    pub(super) fn unmeasured(&self) -> Vec<Id> {
        let data = self.data.lock();
        let catalog = &data.catalog;
        let entries = self.lib.entries.read();
        entries
            .values()
            .filter(|e| wanted(e, catalog.local.get(&e.id)).contains(&true))
            .map(|e| e.id)
            .filter(|id| !catalog.linked_row(*id))
            .collect()
    }
    pub(in crate::desk) fn analyze_tracks(self: &Arc<Self>) -> Result<()> {
        let weak = Arc::downgrade(self);
        thread::Builder::new()
            .name("track-analysis".into())
            .spawn(move || {
                let mut read = None;
                let mut unsaved: Option<Instant> = None;
                while let Some(desk) = weak.upgrade() {
                    let generation = desk.generation.load(Ordering::Acquire);
                    if read != Some(generation) && !desk.grid_jobs.lock().user_paused {
                        let ids = desk.unmeasured();
                        desk.grid_jobs.lock().add(ids);
                        read = Some(generation);
                    }
                    let next = desk.grid_jobs.lock().up_next();
                    if unsaved.is_some_and(|t| next.is_none() || t.elapsed() > SAVE_EVERY) {
                        unsaved = None;
                        desk.save_soon();
                    }
                    let changed = next.and_then(|id| desk.analyze(id, preload::headroom));
                    if next.is_some() {
                        desk.grid_jobs.lock().paused = changed.is_none();
                    }
                    if changed == Some(true) {
                        unsaved.get_or_insert_with(Instant::now);
                    }
                    drop(desk);
                    if changed.is_none() {
                        thread::sleep(PAUSE);
                    }
                }
            })?;
        Ok(())
    }
    pub fn cancel_grids(&self) {
        self.grid_jobs.lock().cancel();
    }
    /// True when the row changed. None while there is no room for the work:
    /// the same track comes again.
    pub(super) fn analyze(&self, id: Id, headroom: impl Fn(u64) -> bool) -> Option<bool> {
        // Browsing must not wake a network drive or fetch from a cloud folder.
        let job = self.pending_measurements(id);
        let Some((entry, [need_grid, need_key])) =
            job.filter(|(e, _)| preload::local_file(&e.path))
        else {
            self.grid_jobs.lock().done(id);
            return Some(false);
        };
        let seconds: f64 = entry
            .meta
            .get("TotalTime")
            .and_then(|v| v.parse().ok())
            .filter(|s| *s > 0.)
            .unwrap_or(Entry::MEASURED.1);
        let size = (seconds * HZ) as usize * size_of::<Stereo>();
        if self.grid_jobs.lock().user_paused
            || self.importing.lock().active
            || self.preload.busy()
            || !headroom(800 + (size >> 20) as u64)
        {
            return None;
        }
        // Take no lock in here. Behind everything else, this thread could
        // hold it for long.
        let short = Cell::new(false);
        let checked = Cell::new(Instant::now());
        let current = || {
            if checked.get().elapsed() > Duration::from_millis(20) {
                let room = || headroom(650);
                while room() && self.sound_load().is_some_and(|[now, _]| now > LOAD) {
                    thread::sleep(Duration::from_millis(100));
                }
                short.set(!room());
                checked.set(Instant::now());
            }
            !short.get()
        };
        let range = self.preferences.get().analysis_bpm;
        let measured = selecta_room::scheduler::behind(|| {
            // Many files do not say how long they are.
            let limit = (Entry::MEASURED.1 * HZ) as usize;
            let clip = decode_bounded_while(&entry, limit, &current)?;
            let grid = if need_grid {
                rhythm::detect(&clip.peaks, Clip::peak_stride(clip.frames()), clip.frames())
            } else {
                None
            };
            let key = need_key.then(|| tonality::estimate(&clip.data, &current));
            if current() && self.music_idle() {
                let idle = beatport::music::polled(|| self.music_idle());
                self.alike.offer(id, &clip, &idle);
            }
            anyhow::Ok((grid.and_then(|a| range.measured(a)), key))
        });
        if short.get() {
            return None;
        }
        let (grid, key) = measured.unwrap_or((None, Some(None)));
        let accepted = self.grid_jobs.lock().done(id);
        Some(accepted && self.keep_measured(id, grid.as_ref(), key))
    }
    /// Values the DJ or a linked library set meanwhile win.
    pub(super) fn keep_measured(
        &self,
        id: Id,
        grid: Option<&Measured>,
        key: Option<Option<&str>>,
    ) -> bool {
        let data = self.data.lock();
        let changed = !data.catalog.linked_row(id)
            && self
                .lib
                .entries
                .write()
                .get_mut(&id)
                .is_some_and(|e| fill(e, data.catalog.local.get(&id), grid, key));
        if changed {
            self.unsaved.store(true, Ordering::Release);
        }
        changed
    }
}
