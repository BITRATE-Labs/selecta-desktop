mod ahead;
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

// The deck or room slot owns a single interest in this exact load. Replacing
// the selection drops the handle, even when the new choice has the same ID.
#[derive(Default)]
pub(super) struct Interest(Arc<AtomicBool>);
#[derive(Clone)]
pub(super) struct LoadJob {
    pub id: Id,
    interest: Weak<AtomicBool>,
}
impl Interest {
    pub fn job(&self, id: Id) -> LoadJob {
        LoadJob {
            id,
            interest: Arc::downgrade(&self.0),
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
        library.load_while(self.id, &|| self.current())
    }
}

type Draft = Arc<std::sync::OnceLock<Option<Arc<rhythm::Analysis>>>>;
type OwnRule = Box<dyn Fn(&Entry) -> bool + Send + Sync>;
#[derive(Default, Clone)]
pub struct Library {
    drafts: Arc<Mutex<HashMap<Id, Draft>>>,
    pub entries: Arc<RwLock<HashMap<Id, Entry>>>,
    cache: Arc<Mutex<ahead::Cache>>,
    decoding: Arc<Mutex<HashMap<Id, Weak<Mutex<()>>>>>,
    own_copies: Arc<std::sync::OnceLock<OwnRule>>,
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

    /// Which tracks a room may learn this computer already has. Without a
    /// rule it learns of none. Set once, by the app that knows the private ones.
    pub fn use_own_copies(&self, allow: impl Fn(&Entry) -> bool + Send + Sync + 'static) {
        let _ = self.own_copies.set(Box::new(allow));
    }
    /// This computer's decode of a track another DJ supplies. It never enters
    /// the cache, where it would push out this DJ's own loads.
    pub(super) fn own_copy(&self, id: Id, current: &dyn Fn() -> bool) -> Result<Arc<Clip>> {
        let entry = self.lookup(id)?;
        let allowed = || self.own_copies.get().is_some_and(|allow| allow(&entry));
        ensure!(allowed(), "Keep this track to yourself");
        let clip = match self.cached(id) {
            Some(clip) => clip,
            None => decode_while(&entry, current)?,
        };
        // It may have become private meanwhile.
        ensure!(allowed(), "Keep this track to yourself");
        Ok(clip)
    }

    /// Called only by a decode or analysis worker. Hold the map briefly,
    /// then let other edits, playback and selection changes run freely.
    pub fn measure(&self, c: &Clip) -> Option<Arc<rhythm::Analysis>> {
        if c.data.is_empty() {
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
            rhythm::detect(&c.peaks, Clip::peak_stride(c.data.len()), c.data.len()).map(Arc::new)
        })
        .clone()
    }
    /// A measurement made where the clip was decoded (a browser Worker),
    /// as `measure` would have made it.
    pub fn measured(&self, id: Id, analysis: Option<rhythm::Analysis>) {
        let slot: Draft = Default::default();
        let _ = slot.set(analysis.map(Arc::new));
        self.drafts.lock().insert(id, slot);
    }
    pub(super) fn draft_for(&self, d: Deck) -> Option<Marks> {
        let slot = self.drafts.lock().get(&d.id)?.clone();
        let result = slot.get()?.as_ref()?;
        let entries = self.entries.read();
        let e = entries.get(&d.id)?;
        (result.recommended && !e.tagged && e.marks == Marks::default() && e.marks == d.marks)
            .then(|| result.grid_for(d.marks))
    }
    pub fn load(&self, id: Id) -> Result<Arc<Clip>> {
        self.load_while(id, &|| true)
    }
    fn load_while(&self, id: Id, current: &dyn Fn() -> bool) -> Result<Arc<Clip>> {
        ensure!(current(), "Selection changed");
        self.prepare(&self.lookup(id)?, None, current)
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
