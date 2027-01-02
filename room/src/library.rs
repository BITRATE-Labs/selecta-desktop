mod ahead;
pub use ahead::MAX_AHEAD;
mod borrowed;
use crate::stage::{self, Card};
use anyhow::{Context, Result, ensure};
use parking_lot::{Mutex, RwLock};
use selecta_engine::*;
use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::Path,
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, Ordering},
    },
};

/// Keep operating system diagnostics local. Never include a path in a room message.
pub(crate) fn file_problem(error: &anyhow::Error) -> Option<&'static str> {
    match error.downcast_ref::<std::io::Error>()?.kind() {
        std::io::ErrorKind::NotFound => Some("File missing. It may have moved or been renamed."),
        std::io::ErrorKind::PermissionDenied => {
            Some("Selecta can’t read this file. Check file permissions.")
        }
        _ => None,
    }
}

// The deck or room slot owns a single interest in this exact load. Replacing
// the selection drops the handle, even when the new choice has the same ID.
#[derive(Default)]
pub(super) struct Interest(Arc<AtomicBool>);
#[derive(Clone)]
pub(super) struct LoadJob {
    pub id: Id,
    interest: Weak<AtomicBool>,
    #[cfg(not(target_arch = "wasm32"))]
    asked: std::time::Instant,
}
impl Interest {
    pub fn job(&self, id: Id) -> LoadJob {
        LoadJob {
            id,
            interest: Arc::downgrade(&self.0),
            #[cfg(not(target_arch = "wasm32"))]
            asked: std::time::Instant::now(),
        }
    }
}
impl LoadJob {
    // A hover can turn into an explicit selection while it is queued.
    // Only one of the foreground/background workers may start that copy.
    pub fn claim(&self) -> bool {
        self.interest
            .upgrade()
            .is_some_and(|busy| !busy.swap(true, Ordering::AcqRel))
    }
    pub fn current(&self) -> bool {
        self.interest.strong_count() != 0
    }
    pub fn prepare(&self, library: &Library) -> Result<Arc<Clip>> {
        #[cfg(not(target_arch = "wasm32"))]
        let begun = std::time::Instant::now();
        let clip = library.load_while(self.id, &|| self.current())?;
        // How long loads take in real use. Nothing about the track but its length.
        #[cfg(not(target_arch = "wasm32"))]
        crate::log(format!(
            "load: {} s of sound after {} ms, {} ms of them queued",
            clip.frames() / RATE as usize,
            self.asked.elapsed().as_millis(),
            (begun - self.asked).as_millis()
        ));
        Ok(clip)
    }
}

type Draft = Arc<std::sync::OnceLock<Option<rhythm::Measured>>>;
type NameSound = dyn Fn(Id) -> Option<String> + Send + Sync;
type FindFile = dyn Fn(&Card) -> Option<Entry> + Send + Sync;
struct OwnFiles {
    sound: Box<NameSound>,
    find: Box<FindFile>,
}
#[derive(Default, Clone)]
pub struct Library {
    drafts: Arc<Mutex<HashMap<Id, Draft>>>,
    analysis_bpm: Arc<RwLock<rhythm::BpmRange>>,
    pub entries: Arc<RwLock<HashMap<Id, Entry>>>,
    cache: Arc<Mutex<ahead::Cache>>,
    decoding: Arc<Mutex<HashMap<Id, Weak<Mutex<()>>>>>,
    own_copies: Arc<std::sync::OnceLock<OwnFiles>>,
    /// Tracks a deck may play while they still arrive. Never in the cache,
    /// which tools read as whole tracks. Only an approved room load can
    /// offer the arriving pages to other DJs.
    arriving: Arc<Mutex<HashMap<Id, Arc<stage::Arriving>>>>,
    borrowed: Arc<Mutex<borrowed::Offers>>,
}
impl Library {
    pub fn demos(&self, root: &Path) -> Result<Vec<Id>> {
        self.register_pack(root, "crate.json", "wav")
    }

    pub fn studies(&self, root: &Path) -> Result<Vec<Id>> {
        if !root.join("studies.json").try_exists()? {
            return Ok(Vec::new());
        }
        self.register_pack(root, "studies.json", "ogg")
    }

    fn register_pack(&self, root: &Path, index: &str, format: &str) -> Result<Vec<Id>> {
        let list: Vec<Entry> = serde_json::from_slice(&fs::read(root.join(index))?)?;
        for e in &list {
            ensure!(
                e.path.components().count() == 1
                    && e.path
                        .file_name()
                        .and_then(|v| v.to_str())
                        .is_some_and(|v| v.starts_with("Selecta Lab - ") && !v.contains(':'))
                    && e.path.extension().is_some_and(|x| x == format),
                "Invalid demo path"
            );
        }
        let mut ids = vec![];
        for mut e in list {
            e.path = root.join(e.path);
            ids.push(e.id);
            self.entries
                .write()
                .entry(e.id)
                .and_modify(|x| x.path = e.path.clone())
                .or_insert(e);
        }
        Ok(ids)
    }
    pub fn list(&self) -> Vec<Entry> {
        let mut v: Vec<_> = self.entries.read().values().cloned().collect();
        v.sort_by_cached_key(|e| e.label().to_lowercase());
        v
    }
    pub fn lookup(&self, id: Id) -> Result<Entry> {
        self.entries
            .read()
            .get(&id)
            .cloned()
            .context("Exact edit missing locally. Import the matching file")
    }

    pub fn arriving(&self, id: Id) -> Option<Arc<stage::Arriving>> {
        self.arriving.lock().get(&id).cloned()
    }
    /// Nothing if another link brings the same track already.
    pub fn expect(&self, track: stage::Arriving) -> Option<Arc<stage::Arriving>> {
        use std::collections::hash_map::Entry::Vacant;
        let mut arriving = self.arriving.lock();
        let Vacant(slot) = arriving.entry(track.clip.id) else {
            return None;
        };
        Some(slot.insert(Arc::new(track)).clone())
    }
    /// The track is whole now, or nobody waits for it any more.
    pub fn arrived(&self, id: Id, own: Option<Arc<Clip>>) {
        if let Some(own) = own {
            self.remember(own);
        }
        if let Some(track) = self.arriving.lock().remove(&id) {
            track.finished();
        }
    }
    /// A deck lacks audio that is on its way. Files wait for it.
    pub fn starving(&self) -> bool {
        self.arriving
            .lock()
            .values()
            .any(|a| a.coming.load(Ordering::Relaxed) && !a.urgent().is_empty())
    }

    /// What the app knows of its files: the name of a track's sound, and the
    /// file that may hold a room track, unless the room may not learn of it.
    /// Set once. Without it the room learns of none.
    pub fn use_own_copies(
        &self,
        sound: impl Fn(Id) -> Option<String> + Send + Sync + 'static,
        find: impl Fn(&Card) -> Option<Entry> + Send + Sync + 'static,
    ) {
        let _ = self.own_copies.set(OwnFiles {
            sound: Box::new(sound),
            find: Box::new(find),
        });
    }
    pub(super) fn sound(&self, id: Id) -> Option<String> {
        (self.own_copies.get()?.sound)(id)
    }
    /// This computer's decode of the file that may hold a track another DJ
    /// supplies. It never enters the cache, where it would push out this DJ's
    /// own loads.
    pub(super) fn own_copy(
        &self,
        card: &Card,
        current: &dyn Fn() -> bool,
        found: impl FnOnce(),
    ) -> Result<Arc<Clip>> {
        let find = || {
            let own = self.own_copies.get();
            own.and_then(|own| (own.find)(card))
                .context("No file for the room")
        };
        let entry = find()?;
        found();
        let clip = match self.cached(entry.id) {
            Some(clip) => clip,
            None => decode_while(&entry, current)?,
        };
        // It may have become private meanwhile.
        ensure!(find()?.id == entry.id, "Keep this track to yourself");
        Ok(clip)
    }

    /// Called only by a decode or analysis worker. Hold the map briefly,
    /// then let other edits, playback and selection changes run freely.
    pub fn measure(&self, c: &Clip) -> Option<rhythm::Measured> {
        let (frames, stride) = (c.frames(), Clip::peak_stride(c.frames()));
        // A room sends only an overview.
        if frames == 0 || c.peaks.len() != frames.div_ceil(stride) {
            return None;
        }
        let slot = {
            let mut drafts = self.drafts.lock();
            if drafts.len() >= 256 && !drafts.contains_key(&c.id) {
                drafts.clear();
            }
            drafts.entry(c.id).or_default().clone()
        };
        slot.get_or_init(|| {
            let range = *self.analysis_bpm.read();
            rhythm::detect(&c.peaks, stride, frames).and_then(|a| range.measured(a))
        })
        .clone()
    }
    /// Applies only to future measurements on this device.
    pub fn set_analysis_bpm(&self, range: rhythm::BpmRange) {
        *self.analysis_bpm.write() = range;
    }
    /// A measurement made where the clip was decoded (a browser Worker),
    /// as `measure` would have made it.
    pub fn measured(&self, id: Id, analysis: Option<rhythm::Analysis>) {
        let slot: Draft = Default::default();
        let _ = slot.set(analysis.and_then(|a| self.analysis_bpm.read().measured(a)));
        self.drafts.lock().insert(id, slot);
    }
    /// The grid measured while this track was decoded, if it had none.
    pub fn first_grid(&self, id: Id) -> Option<Marks> {
        let slot = self.drafts.lock().get(&id)?.clone();
        let result = slot.get()?.as_ref()?;
        result.grid_on(self.entries.read().get(&id)?)
    }
    /// What a deck that matches loudness gets with this track, if it is known.
    pub fn match_gain(&self, clip: &Clip) -> Option<f32> {
        clip.loudness()
            .or_else(|| self.entries.read().get(&clip.id)?.loudness())
            .map(loudness::gain)
    }
    pub fn load(&self, id: Id) -> Result<Arc<Clip>> {
        self.load_while(id, &|| true)
    }
    fn load_while(&self, id: Id, current: &dyn Fn() -> bool) -> Result<Arc<Clip>> {
        ensure!(current(), "Selection changed");
        self.prepare(&self.loadable(id)?, None, current)
    }
    pub fn import(&self, path: &Path) -> Result<(usize, Vec<String>)> {
        let mut count = 0;
        let mut errors = vec![];
        for dir in fs::read_dir(path)? {
            let p = dir?.path();
            if !p.is_file() || !music_file(&p) {
                continue;
            }
            match scan(&p) {
                Ok(e) => {
                    count += 1;
                    self.entries
                        .write()
                        .entry(e.id)
                        .and_modify(|x| x.path = p.clone())
                        .or_insert(e);
                }
                Err(e) => errors.push(format!(
                    "{}: {e}",
                    p.file_name().unwrap_or_default().to_string_lossy()
                )),
            }
        }
        Ok((count, errors))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_promoted_to_a_deck_is_prepared_once() {
        let id = Id([55; 32]);
        let hover = Interest::default();
        let queued = hover.job(id);
        let requested = queued.clone();
        assert!(requested.claim());
        assert!(!queued.claim());
        assert!(requested.current());
        drop(hover);
        assert!(!requested.current() && !queued.current());
        let error = requested.prepare(&Library::default()).unwrap_err();
        assert_eq!(error.to_string(), "Selection changed");

        let reselected = Interest::default();
        let new_job = reselected.job(id);
        assert!(new_job.claim());
        assert!(!new_job.clone().claim());
        assert!(!queued.current());
    }
}
