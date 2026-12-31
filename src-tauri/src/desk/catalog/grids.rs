//! Every track gets its key, BPM and grid by itself, however it was added,
//! also in a room and while music plays: one at a time, behind everything
//! else this computer does. It never moves a deck, writes a music file or
//! touches the live clip cache.
use super::*;
use selecta_desk::grids::{fill, refill, retry_candidate, wanted};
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
/// The window shows no loudness, so its saves need not make it read anything.
const SAVE_QUIETLY_EVERY: Duration = Duration::from_secs(300);
const PAUSE: Duration = Duration::from_millis(500);
const UNAVAILABLE: &str = "Reanalysis needs a local audio file in your library.";

struct Measurements {
    grid: Option<Measured>,
    // The outer option says whether the key was requested.
    key: Option<Option<&'static str>>,
    loudness: Option<f32>,
}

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
    fn can_reanalyze(&self, id: Id) -> bool {
        !self.linked_row(id) && !self.retired(id) && !self.beatport.unavailable.contains(&id)
    }
}
impl Desk {
    fn reanalysis_job(&self, id: Id) -> Result<(Entry, [bool; 2])> {
        let data = self.data.lock();
        ensure!(
            !self.demo_ids.contains(&id)
                && !self.practice_ids.contains(&id)
                && data.catalog.can_reanalyze(id),
            UNAVAILABLE
        );
        let entry = self.lib.lookup(id)?;
        let job = retry_candidate(entry, data.catalog.local.get(&id));
        ensure!(
            job.1.contains(&true),
            "Kept the current grid and key. To adjust the beatgrid, open Grid & cues."
        );
        Ok(job)
    }

    pub(in crate::desk) fn reanalyze(&self, id: Id) -> Result<Value> {
        self.mode.lock().session()?;
        let (entry, _) = self.reanalysis_job(id)?;
        ensure!(preload::local_file(&entry.path), UNAVAILABLE);
        let mut jobs = self.grid_jobs.lock();
        let queued = jobs.request(id);
        Ok(json!(if jobs.user_paused {
            "Reanalysis queued. Resume track analysis in Background work."
        } else if queued {
            "Reanalysis queued."
        } else {
            "Reanalysis already queued."
        }))
    }

    // A deck load or an edit can finish a queued job before its turn.
    // Check both sources of user overrides before doing any file work.
    pub(super) fn pending_measurements(&self, id: Id) -> Option<(Entry, [bool; 2])> {
        let data = self.data.lock();
        let entry = self.lib.lookup(id).ok()?;
        let mut wanted = wanted(&entry, data.catalog.local.get(&id));
        if data.catalog.linked_row(id) {
            wanted = [false; 2];
        }
        (wanted.contains(&true) || entry.wants_loudness()).then_some((entry, wanted))
    }

    /// Still to be analysed, read from the library itself.
    pub(super) fn unmeasured(&self) -> Vec<Id> {
        let data = self.data.lock();
        let catalog = &data.catalog;
        let entries = self.lib.entries.read();
        entries
            .values()
            .filter(|e| {
                e.wants_loudness()
                    || wanted(e, catalog.local.get(&e.id)).contains(&true)
                        && !catalog.linked_row(e.id)
            })
            .map(|e| e.id)
            .collect()
    }
    fn next_analysis(&self, read: &mut Option<u64>) -> (Option<Id>, bool) {
        let generation = self.generation.load(Ordering::Acquire);
        if *read != Some(generation) && !self.grid_jobs.lock().user_paused {
            let ids = self.unmeasured();
            self.grid_jobs.lock().add(ids);
            *read = Some(generation);
        }
        let mut jobs = self.grid_jobs.lock();
        let next = jobs.up_next();
        (next, next.is_some_and(|id| jobs.requested(id)))
    }
    pub(in crate::desk) fn analyze_tracks(self: &Arc<Self>) -> Result<()> {
        let weak = Arc::downgrade(self);
        thread::Builder::new()
            .name("track-analysis".into())
            .spawn(move || {
                let mut read = None;
                let mut unsaved: Option<Instant> = None;
                let mut found = vec![];
                let mut kept = Instant::now();
                while let Some(desk) = weak.upgrade() {
                    let (next, explicit) = desk.next_analysis(&mut read);
                    if unsaved.is_some_and(|t| next.is_none() || t.elapsed() > SAVE_EVERY) {
                        unsaved = None;
                        desk.announce(&mut found);
                    }
                    let every = if next.is_none() {
                        SAVE_EVERY
                    } else {
                        SAVE_QUIETLY_EVERY
                    };
                    if kept.elapsed() > every && desk.unsaved.load(Ordering::Acquire) {
                        kept = Instant::now();
                        let _ = desk.saver.try_send(());
                    }
                    let changed = next.and_then(|id| desk.analyze(id, preload::headroom));
                    if next.is_some() {
                        desk.grid_jobs.lock().paused = changed.is_none();
                    }
                    if changed == Some(true) {
                        found.extend(next);
                        if explicit {
                            // The DJ is waiting for this result, even with a long backlog.
                            unsaved = None;
                            changes::asked(|| desk.announce(&mut found));
                        } else {
                            unsaved.get_or_insert_with(Instant::now);
                        }
                    }
                    drop(desk);
                    if changed.is_none() {
                        thread::sleep(PAUSE);
                    }
                }
            })?;
        Ok(())
    }
    pub(super) fn announce(&self, found: &mut Vec<Id>) {
        let found = std::mem::take(found);
        self.save_named(&self.data.lock(), Named::Tracks(found));
    }
    pub fn cancel_grids(&self) {
        self.grid_jobs.lock().cancel();
    }
    /// True when the row changed. None while there is no room for the work:
    /// the same track comes again.
    pub(super) fn analyze(&self, id: Id, headroom: impl Fn(u64) -> bool) -> Option<bool> {
        // Browsing must not wake a network drive or fetch from a cloud folder.
        let requested = self.grid_jobs.lock().requested(id);
        let job = if requested {
            self.reanalysis_job(id)
        } else {
            self.pending_measurements(id).context(UNAVAILABLE)
        };
        let (entry, fields) = match job {
            Ok(job) if preload::local_file(&job.0.path) => job,
            other => {
                let mut jobs = self.grid_jobs.lock();
                // A click may have promoted an automatic job during lookup.
                if !requested && jobs.requested(id) {
                    return None;
                }
                if jobs.done(id) && requested {
                    jobs.reanalysis = Some(
                        other
                            .err()
                            .map_or_else(|| UNAVAILABLE.into(), |e| e.to_string()),
                    );
                }
                return Some(false);
            }
        };
        let measured = self.measure_track(&entry, fields, headroom)?;
        match &measured {
            Ok(m) => self.keep_loudness(id, m.loudness),
            Err(_) if !requested => self.keep_loudness(id, None),
            Err(_) => {}
        }
        Some(self.finish_analysis(&entry, fields, requested, measured))
    }

    /// None means the worker yielded and must retry the same file.
    fn measure_track(
        &self,
        entry: &Entry,
        [need_grid, need_key]: [bool; 2],
        headroom: impl Fn(u64) -> bool,
    ) -> Option<Result<Measurements>> {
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
            let clip = decode_bounded_while(entry, limit, &current)?;
            let grid = if need_grid {
                rhythm::detect(&clip.peaks, Clip::peak_stride(clip.frames()), clip.frames())
            } else {
                None
            };
            let key = need_key.then(|| tonality::estimate(&clip.data, &current));
            if current() && self.music_idle() {
                let idle = beatport::music::polled(|| self.music_idle());
                self.alike.offer(entry.id, &clip, &idle);
            }
            anyhow::Ok(Measurements {
                grid: grid.and_then(|a| range.measured(a)),
                key,
                loudness: clip.find_loudness(entry.loudness()),
            })
        });
        (!short.get()).then_some(measured)
    }

    fn finish_analysis(
        &self,
        entry: &Entry,
        fields: [bool; 2],
        requested: bool,
        measured: Result<Measurements>,
    ) -> bool {
        let id = entry.id;
        let mut jobs = self.grid_jobs.lock();
        let explicit = jobs.requested(id);
        if explicit && !requested && measured.is_ok() && fields.contains(&false) {
            // A request joined an automatic pass after work began. A key-only
            // pass cannot satisfy a new grid request, or vice versa. Keep the
            // same job at the front only if it needs the other measurement.
            drop(jobs);
            if let Ok((_, wanted)) = self.reanalysis_job(id)
                && wanted
                    .into_iter()
                    .zip(fields)
                    .any(|(want, tried)| want && !tried)
            {
                return false;
            }
            jobs = self.grid_jobs.lock();
        }
        if !jobs.done(id) {
            return false;
        }
        drop(jobs);
        if !explicit {
            let Measurements { grid, key, .. } = measured.unwrap_or(Measurements {
                grid: None,
                key: Some(None),
                loudness: None,
            });
            return self.keep_measured(id, grid.as_ref(), key);
        }
        let (changed, notice) = match measured {
            Err(_) => (
                false,
                "Could not read the audio. Check the local file and try again.",
            ),
            Ok(Measurements { grid, key, .. }) => {
                let data = self.data.lock();
                let mut entries = self.lib.entries.write();
                match entries.get_mut(&id) {
                    Some(e) if data.catalog.can_reanalyze(id) && e.path == entry.path => {
                        refill(e, data.catalog.local.get(&id), fields, grid.as_ref(), key)
                    }
                    _ => (false, UNAVAILABLE),
                }
            }
        };
        self.grid_jobs.lock().reanalysis = Some(notice.into());
        changed
    }
    pub(super) fn keep_loudness(&self, id: Id, found: Option<f32>) {
        let mut entries = self.lib.entries.write();
        if entries.get_mut(&id).is_some_and(|e| e.keep_loudness(found)) {
            self.unsaved.store(true, Ordering::Release);
        }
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
