//! What the owner's other computer may read from this library. Reading never
//! adds a track here: the default sharing rule would then show it to trusted
//! friends in rooms. Anything marked private is withheld, title included.
//! A linked row for an identical copy at a path Selecta never read still shows
//! its title: hashing every linked file is too slow for a list. `original`
//! hashes that one file and refuses it.
use super::*;
use crate::desk::sharing::catalogue::{label, local};
use playlist_package::{Analysis, analysis_for};
use std::collections::HashSet;

/// One row of the other computer's library. Never a path.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub(in crate::desk) struct Listed {
    /// Ask for the track with this. Not an audio identity.
    pub key: String,
    /// Known only once this library has read the file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Id>,
    pub title: String,
    pub artist: String,
    pub musical_key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bpm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seconds: Option<f64>,
    /// Why the track can't be loaded. Empty if it can.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub unavailable: String,
}
/// An exact file with the grid, cues and names this computer would use.
pub(in crate::desk) struct Original {
    pub entry: Entry,
    pub analysis: Analysis,
    pub stamp: String,
}

/// Files hashed for another computer, by path and stamp. In memory only.
#[derive(Default)]
pub(in crate::desk) struct Hashes(Mutex<HashMap<PathBuf, (String, Entry)>>);
impl Hashes {
    fn read(&self, path: &Path) -> Result<(Entry, String)> {
        let stamp = exchange::stamp(path)?;
        if let Some((_, entry)) = self.0.lock().get(path).filter(|(s, _)| *s == stamp) {
            return Ok((entry.clone(), stamp));
        }
        let entry = scan(path)?;
        ensure!(
            exchange::stamp(path)? == stamp,
            "The file changed while opening. Try again"
        );
        let mut known = self.0.lock();
        // ponytail: starts over when full. Only tracks someone loads get here.
        if known.len() >= 1024 {
            known.clear();
        }
        known.insert(path.to_owned(), (stamp.clone(), entry.clone()));
        Ok((entry, stamp))
    }
    pub(in crate::desk) fn forget(&self, path: &Path) {
        self.0.lock().remove(path);
    }
}

const MISSING: &str = "The file is missing on that computer";
const STREAMING: &str = "Streaming only. There is no file to copy";

fn number(text: &str) -> Option<f64> {
    text.parse().ok().filter(|n: &f64| n.is_finite() && *n > 0.)
}
fn issue(text: &str) -> String {
    let text = label(text, 200);
    if text.is_empty() {
        MISSING.into()
    } else {
        text
    }
}

impl Desk {
    /// Every track in Selecta's library and the linked Rekordbox index, and
    /// how many private ones were left out.
    pub(in crate::desk) fn offered(&self) -> (Vec<Listed>, usize) {
        let mut rows = Vec::new();
        let mut paths = Vec::new();
        let mut withheld = 0;
        {
            let edition = self.native.state.lock().clone();
            let data = self.data.lock();
            let c = &data.catalog;
            let excluded = c.excluded_edits();
            let inactive = c.inactive_edits();
            let entries = self.lib.entries.read();
            let cover = c.cover(&entries, &self.native.editions());
            // A linked row for a file listed or withheld above adds nothing.
            let mut seen = HashSet::new();
            for e in entries.values() {
                let id = e.id.to_string();
                if self.discovery.personal && selecta_room::version::bundled(&self.app_dir, &e.path)
                {
                    continue;
                }
                let path = folders::lookup_key(&e.path);
                let withhold = cover.hides(&id, &e.path, Some(e.id));
                let first = (withhold || !inactive.contains(&id)) && seen.insert(path);
                if withhold || excluded.contains(&id) {
                    // Count a file once, whatever versions of it are here.
                    let listed = || cover.path(&e.path).is_none_or(|from| !cover.marked(from));
                    withheld += usize::from(cover.marked(&id) || (withhold && first && listed()));
                    continue;
                }
                rows.push(Listed {
                    key: id,
                    id: Some(e.id),
                    title: label(&e.title, 160),
                    artist: label(&e.artist, 160),
                    musical_key: label(&e.key, 24),
                    bpm: (e.tagged || e.has_grid).then_some(e.marks.bpm),
                    seconds: e.meta.get("TotalTime").and_then(|s| number(s)),
                    unavailable: String::new(),
                });
                paths.push(e.path.clone());
            }
            for (id, labels) in &c.playlist_references {
                if excluded.contains(id)
                    || Id::try_from(id.clone()).is_ok_and(|id| entries.contains_key(&id))
                {
                    continue;
                }
                let text = |k: &str| labels.get(k).map_or("", String::as_str);
                rows.push(Listed {
                    key: id.clone(),
                    title: label(text("title"), 160),
                    artist: label(text("artist"), 160),
                    musical_key: label(text("key"), 24),
                    bpm: number(text("bpm")),
                    unavailable: if id.starts_with("ref:") {
                        STREAMING
                    } else {
                        MISSING
                    }
                    .into(),
                    ..Default::default()
                });
            }
            if let Some(edition) = edition {
                for (key, item) in &edition.index.items {
                    let text = |k: &str| item.fields.get(k).map_or("", String::as_str);
                    let path = Path::new(text("Location"));
                    if !path.as_os_str().is_empty() && seen.contains(&folders::lookup_key(path)) {
                        continue;
                    }
                    if cover.hides(key, path, None) {
                        // The file moved since it was marked. That was counted.
                        let counted = cover.rows.get(key).is_some_and(|c| cover.marked(c));
                        withheld += usize::from(!counted);
                        continue;
                    }
                    rows.push(Listed {
                        key: key.clone(),
                        id: None,
                        title: label(text("Name"), 160),
                        artist: label(text("Artist"), 160),
                        musical_key: label(text("Tonality"), 24),
                        bpm: number(text("AverageBpm")),
                        seconds: number(text("TotalTime")),
                        unavailable: if item.issue.is_empty() {
                            String::new()
                        } else {
                            issue(&item.issue)
                        },
                    });
                }
            }
        }
        // Library rows come first. Look at the disk outside every lock.
        for (row, path) in rows.iter_mut().zip(&paths) {
            if !local(self, path) {
                row.unavailable = MISSING.into();
            }
        }
        rows.sort_by_cached_key(|r| (r.title.to_lowercase(), r.artist.to_lowercase()));
        (rows, withheld)
    }

    /// Resolve a row of `offered` without a session, a binding or a save. It
    /// works while a recording is open for review.
    pub(in crate::desk) fn original(&self, key: &str) -> Result<Original> {
        if let Ok(id) = Id::try_from(key.to_owned()) {
            let row = self.lib.lookup(id).ok().context("That track is gone")?;
            ensure!(self.may_send(key, &row.path, id), "That track is private");
            ensure!(local(self, &row.path), MISSING);
            let (found, stamp) = self.native.hashes.read(&row.path)?;
            ensure!(found.id == id, "The file changed on that computer");
            let analysis = analysis_for(&self.data.lock().catalog, &row, &[]);
            return Ok(Original {
                entry: row,
                analysis,
                stamp,
            });
        }
        let edition = self
            .native
            .state
            .lock()
            .clone()
            .context("The linked library isn’t open on that computer")?;
        let item = edition
            .index
            .items
            .get(key)
            .context("That track is gone. Refresh the list")?;
        ensure!(item.issue.is_empty(), "{}", issue(&item.issue));
        let path = Path::new(item.fields.get("Location").context(MISSING)?);
        // Before reading it: a private file stays private after a tag edit.
        ensure!(self.may_send(key, path, None), "That track is private");
        ensure!(local(self, path), MISSING);
        let (mut entry, stamp) = self.native.hashes.read(path)?;
        edition.validate(key, item, path, &stamp)?;
        exchange::beatport::check(item, &entry)?;
        let enriched = edition.apply(key, item, &mut entry)?;
        ensure!(self.may_send(key, path, entry.id), "That track is private");
        let data = self.data.lock();
        let c = &data.catalog;
        // The same edit may be here under another path, with the DJ's edits.
        if let (Ok(old), Some(notes)) = (self.lib.lookup(entry.id), c.local.get(&entry.id)) {
            notes.apply(&old, &mut entry);
        }
        let cues = &enriched.as_deref().unwrap_or(item).cues;
        let analysis = analysis_for(c, &entry, cues);
        Ok(Original {
            entry,
            analysis,
            stamp,
        })
    }
    /// Ask again before every reply: the DJ may have marked it meanwhile.
    pub(in crate::desk) fn may_send(
        &self,
        key: &str,
        path: &Path,
        id: impl Into<Option<Id>>,
    ) -> bool {
        let editions = self.native.editions();
        let data = self.data.lock();
        let entries = self.lib.entries.read();
        let cover = data.catalog.cover(&entries, &editions);
        !cover.hides(key, path, id.into())
    }
    pub(in crate::desk) fn forget_hash(&self, path: &Path) {
        self.native.hashes.forget(path);
    }
}
