//! What the owner's other computer may read from this library. Reading never
//! adds a track here: the default sharing rule would then show it to trusted
//! friends in rooms. Anything marked private is withheld, title included.
//! A linked row for an identical copy at a path Selecta never read still shows
//! its title: hashing every linked file is too slow for a list. `original`
//! hashes that one file and refuses it.
use super::*;
use crate::desk::sharing::{
    catalogue::{label, lists, local},
    wire_key,
};
use playlist_package::{Analysis, analysis_for};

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
/// One playlist, as a friend in a room would see it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(in crate::desk) struct SharedList {
    pub key: String,
    pub title: String,
    pub folder: Vec<String>,
    /// Places in `Offered::rows`.
    pub tracks: Vec<u32>,
}
/// Every track in Selecta's library and the open linked libraries, and the
/// playlists they are in.
#[derive(Default)]
pub(in crate::desk) struct Offered {
    pub rows: Vec<Listed>,
    pub lists: Vec<SharedList>,
    /// How many private tracks were left out.
    pub withheld: usize,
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

impl Catalog {
    // The replacement also has to reach computers that already received the
    // row. Its position changes, but its row key and note stay the same.
    pub(in crate::desk) fn replace_playlist_file(
        &mut self,
        old: &str,
        exact: &str,
    ) -> Result<bool> {
        let mut changed = false;
        for l in &mut self.playlists {
            let mut moved = false;
            for track in &mut l.ids {
                if track == old && old != exact {
                    *track = exact.to_owned();
                    moved = true;
                }
            }
            if moved && let Some(s) = self.shelf.get_mut(&l.key) {
                s.bind(l);
                self.writer.stamp(&mut s.when, 0, &mut self.eras)?;
            }
            changed |= moved;
        }
        Ok(changed)
    }
}

/// File aliases and exclusions are resolved in source order. Only the rows
/// and the final playlist indices leave this computer.
#[derive(Default)]
struct OfferedRows {
    rows: Vec<Listed>,
    withheld: usize,
    // A linked row for a file already offered or withheld adds nothing.
    seen: HashMap<String, String>,
    // Each duplicate points to the row key visible in the list.
    same: HashMap<String, String>,
}

impl OfferedRows {
    fn local<'a>(
        &mut self,
        desk: &Desk,
        entries: &'a HashMap<Id, Entry>,
        cover: &privacy::Cover,
        excluded: &HashSet<String>,
        inactive: &HashSet<String>,
    ) -> Vec<&'a Path> {
        let mut paths = Vec::new();
        for e in entries.values() {
            let id = e.id.to_string();
            if desk.discovery.personal && selecta_room::version::bundled(&desk.app_dir, &e.path) {
                continue;
            }
            let path = folders::lookup_key(&e.path);
            let withhold = cover.hides(&id, &e.path, Some(e.id));
            let first = (withhold || !inactive.contains(&id))
                && self.seen.insert(path, id.clone()).is_none();
            if withhold || excluded.contains(&id) {
                // Count a file once, whatever versions of it are here.
                let listed = || cover.path(&e.path).is_none_or(|from| !cover.marked(from));
                self.withheld += usize::from(cover.marked(&id) || (withhold && first && listed()));
                continue;
            }
            self.rows.push(Listed {
                key: id,
                id: Some(e.id),
                title: label(&e.title, 160),
                artist: label(&e.artist, 160),
                musical_key: label(&e.key, 24),
                bpm: e.has_tempo().then_some(e.marks.bpm),
                seconds: e.meta.get("TotalTime").and_then(|s| number(s)),
                unavailable: String::new(),
            });
            paths.push(e.path.as_path());
        }
        paths
    }

    fn references(
        &mut self,
        references: &Labels,
        entries: &HashMap<Id, Entry>,
        excluded: &HashSet<String>,
    ) {
        for (id, labels) in references {
            let text = |k: &str| labels.get(k).map_or("", String::as_str);
            let provider = id.starts_with("ref:");
            // A track that waits for another DJ or computer isn’t here to offer.
            if excluded.contains(id)
                || id.starts_with("waiting:")
                || id.starts_with("pc:")
                || (!provider && !text("from").is_empty())
                || Id::try_from(id.clone()).is_ok_and(|id| entries.contains_key(&id))
            {
                continue;
            }
            self.rows.push(Listed {
                key: id.clone(),
                title: label(text("title"), 160),
                artist: label(text("artist"), 160),
                musical_key: label(text("key"), 24),
                bpm: number(text("bpm")),
                unavailable: if provider { STREAMING } else { MISSING }.into(),
                ..Default::default()
            });
        }
    }

    fn linked(&mut self, edition: &rekordbox::Edition, cover: &privacy::Cover) {
        for (key, item) in &edition.index.items {
            let text = |k: &str| item.fields.get(k).map_or("", String::as_str);
            let path = Path::new(text("Location"));
            if !path.as_os_str().is_empty()
                && let Some(shown) = self.seen.get(&folders::lookup_key(path))
            {
                self.same.insert(key.clone(), shown.clone());
                continue;
            }
            if cover.hides(key, path, None) {
                // The file moved since it was marked. That was counted.
                let counted = cover.rows.get(key).is_some_and(|c| cover.marked(c));
                self.withheld += usize::from(!counted);
                continue;
            }
            self.rows.push(Listed {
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
        // Another library may know the same file.
        for (key, item) in &edition.index.items {
            if let Some(path) = item.fields.get("Location") {
                let path = folders::lookup_key(Path::new(path));
                self.seen.entry(path).or_insert_with(|| key.clone());
            }
        }
    }
}

impl Desk {
    pub(in crate::desk) fn offered(&self) -> Offered {
        let editions = self.native.editions();
        // A hot cue pad waits for this lock, so only copy here.
        let (entries, references, excluded, inactive, cover, shelf) = {
            let data = self.data.lock();
            let c = &data.catalog;
            let entries = self.lib.entries.read().clone();
            let cover = c.cover(&entries, &editions);
            let shelf: Vec<_> = lists(c)
                .into_iter()
                .filter(|l| l.key != "all")
                .map(|list| (c.shared_rows(&list.key, &self.native), list))
                .collect();
            let references = c.playlist_references.clone();
            let excluded = c.excluded_edits();
            (
                entries,
                references,
                excluded,
                c.inactive_edits(),
                cover,
                shelf,
            )
        };
        let mut offered = OfferedRows::default();
        let paths = offered.local(self, &entries, &cover, &excluded, &inactive);
        offered.references(&references, &entries, &excluded);
        for edition in &editions {
            offered.linked(edition, &cover);
        }
        let OfferedRows {
            mut rows,
            withheld,
            same,
            ..
        } = offered;
        // Library rows come first. Look at the disk outside every lock.
        for (row, path) in rows.iter_mut().zip(paths) {
            if !local(self, path) {
                row.unavailable = MISSING.into();
            }
        }
        rows.sort_by_cached_key(|r| (r.title.to_lowercase(), r.artist.to_lowercase()));
        let places: HashMap<_, _> = rows
            .iter()
            .zip(0..)
            .map(|(r, n)| (r.key.as_str(), n))
            .collect();
        let place = |key: &String| places.get(same.get(key).unwrap_or(key).as_str()).copied();
        let lists = shelf
            .into_iter()
            .map(|(ids, list)| SharedList {
                key: wire_key(&list.key),
                title: list.title,
                folder: list.folder,
                tracks: ids.iter().filter_map(place).collect(),
            })
            // Such as a copied one whose tracks still wait here.
            .filter(|list| !list.tracks.is_empty())
            .collect();
        Offered {
            lists,
            rows,
            withheld,
        }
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
        let editions = self.native.editions();
        let (edition, item) = editions
            .iter()
            .find_map(|e| Some((e, e.index.items.get(key)?)))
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
        ensure!(
            self.may_send(key, path, entry.id) && !self.private_sound(&entry)?,
            "That track is private"
        );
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
    /// Only the owner's linked computers may request an exact file named
    /// by one of these playlists. The general browse and room rules stay in
    /// force for every other request, including raw library row keys.
    pub(in crate::desk) fn playlist_file(&self, key: &str) -> Option<Id> {
        let asked = Id::try_from(key.to_owned()).ok()?;
        let data = self.data.lock();
        let c = &data.catalog;
        let id = sounds::current(c.replaced(), asked);
        let current = id.to_string();
        c.playlists
            .iter()
            .any(|l| l.key != "mine-queue" && l.ids.iter().any(|s| s == key || *s == current))
            .then_some(id)
    }

    pub(in crate::desk) fn may_send_playlist(&self, key: &str, path: &Path, id: Id) -> bool {
        self.playlist_file(key) == Some(id) && self.lib.lookup(id).is_ok_and(|row| row.path == path)
    }
    pub(in crate::desk) fn playlist_original(&self, key: &str) -> Result<Original> {
        let id = self
            .playlist_file(key)
            .context("Select a track in a playlist")?;
        let entry = self.lib.lookup(id)?;
        ensure!(local(self, &entry.path), MISSING);
        let (found, stamp) = self.native.hashes.read(&entry.path)?;
        ensure!(
            found.id == id && self.may_send_playlist(key, &entry.path, id),
            "The playlist or file changed"
        );
        let analysis = analysis_for(&self.data.lock().catalog, &entry, &[]);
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
    /// The track behind a row that playlists keep of another computer or DJ,
    /// `from` where it is. They hold the track itself now, with its label until
    /// its file is here.
    pub(in crate::desk) fn row_is(&self, old: &str, track: Id, from: &str) -> Result<()> {
        let _files = self.files.lock();
        let mut data = self.data.lock();
        let c = &mut data.catalog;
        let label = c.playlist_references.get(old).cloned();
        let Some(label) = label.filter(|l| l.get("from").is_some_and(|f| f == from)) else {
            return Ok(());
        };
        let exact = track.to_string();
        c.replace_playlist_file(old, &exact)?;
        c.playlist_references.remove(old);
        if self.lib.lookup(track).is_err() {
            c.playlist_references.insert(exact, label);
        }
        self.store_collection(&mut data)?;
        drop(data);
        drop(_files);
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.clear_previews();
        Ok(())
    }
    pub(in crate::desk) fn forget_hash(&self, path: &Path) {
        self.native.hashes.forget(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn owner_playlist_allows_only_its_exact_private_file_and_rechecks_membership() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let d = Desk::open(
            dir.path().join("Data"),
            dir.path().into(),
            "auto-playlist-private".into(),
            true,
        )?;
        let path = dir.path().join("Test.wav");
        super::super::tests::original(&path);
        let entry = scan(&path)?;
        let id = entry.id;
        d.lib.entries.write().insert(id, entry);
        let old = Id([88; 32]);
        let key = id.to_string();
        let request = old.to_string();
        {
            let mut data = d.data.lock();
            let c = &mut data.catalog;
            c.private_tracks.insert(key.clone());
            c.replaced.insert(old, id);
            c.playlists.push(List {
                key: "mine-queue".into(),
                ids: vec![key.clone()],
                ..Default::default()
            });
        }
        assert!(d.original(&key).is_err());
        assert!(d.playlist_original(&key).is_err());
        d.data.lock().catalog.playlists[0].key = "mine-0000000000000001".into();
        assert_eq!(d.playlist_original(&request)?.entry.id, id);
        assert!(d.may_send_playlist(&request, &path, id));
        assert!(!d.may_send_playlist(&request, dir.path(), id));
        assert!(!d.may_send_playlist(&request, &path, old));
        assert!(d.playlist_original("rb:1").is_err());
        d.data.lock().catalog.playlists.clear();
        assert!(!d.may_send_playlist(&request, &path, id));
        Ok(())
    }
}
