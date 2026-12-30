//! A file picker and Explorer drops share a read-only review. Only resolve
//! indexed paths. Never open a path or URL supplied by the playlist itself.
mod portable;
mod soundcloud;
use super::*;
use folders::lookup_key;
use std::io::Read;

pub(in crate::desk) struct Review {
    ticket: String,
    lists: Vec<List>,
    labels: Labels,
    package: Option<(PathBuf, playlist_package::Manifest)>,
}
fn resolve(
    loc: &str,
    base: &Path,
    index: &HashMap<String, String>,
    labels: &mut Labels,
    title: &str,
    artist: &str,
) -> String {
    let raw = loc.strip_prefix("file://localhost/").unwrap_or(loc);
    let provider = if let Some(id) = exchange::spotify_track(loc) {
        Some(format!("ref:spotify:{id}"))
    } else if let Some(id) = exchange::tidal_track(loc) {
        Some(format!("ref:tidal:{id}"))
    } else if let Some(id) = raw.strip_prefix("soundcloud:tracks:") {
        (!id.is_empty()
            && !id.starts_with('0')
            && id.len() <= 19
            && id.bytes().all(|b| b.is_ascii_digit()))
        .then(|| format!("ref:soundcloud:{id}"))
    } else {
        exchange::beatport::links::from_xml(raw).map(|id| format!("ref:beatport:{id}"))
    };
    if let Some(id) = provider {
        labels.entry(id.clone()).or_insert_with(|| {
            HashMap::from([
                ("title".into(), title.chars().take(256).collect()),
                ("artist".into(), artist.chars().take(256).collect()),
            ])
        });
        return id;
    }
    let path = if loc.starts_with("file:") {
        let Ok(path) = exchange::local(loc) else {
            return String::new();
        };
        path
    } else {
        let entry = loc.replace('\\', "/");
        if entry.starts_with("//") || entry.contains("://") {
            return String::new();
        }
        base.join(entry)
    };
    index.get(&lookup_key(&path)).cloned().unwrap_or_default()
}

fn read(file: &Path, index: &HashMap<String, String>) -> Result<Review> {
    let ext = file
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    ensure!(
        matches!(ext.as_str(), "xml" | "m3u" | "m3u8"),
        "Choose a Rekordbox XML, M3U or M3U8 playlist"
    );
    let base = file.parent().context("Missing playlist directory")?;
    let limit = 64 * 1024 * 1024;
    let mut bytes = Vec::new();
    fs::File::open(file)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 <= limit,
        "Choose a playlist smaller than 64 MiB"
    );
    let mut labels = Labels::new();
    let lists = if ext == "xml" {
        let doc = exchange::read_document(bytes.as_slice())?;
        let mut by_id = HashMap::new();
        let mut by_location = HashMap::new();
        for song in &doc.songs {
            let attr = |key: &str| song.fields.get(key).map(String::as_str).unwrap_or_default();
            let loc = attr("Location");
            let id = resolve(loc, base, index, &mut labels, attr("Name"), attr("Artist"));
            for (key, map) in [(attr("TrackID"), &mut by_id), (loc, &mut by_location)] {
                if !key.is_empty() {
                    map.entry(key)
                        .and_modify(|old: &mut String| {
                            if *old != id {
                                old.clear()
                            }
                        })
                        .or_insert_with(|| id.clone());
                }
            }
        }
        doc.lists
            .into_iter()
            .map(|(mut list, location)| {
                let lookup = if location { &by_location } else { &by_id };
                for key in &mut list.ids {
                    *key = lookup.get(key.as_str()).cloned().unwrap_or_default();
                }
                list
            })
            .collect::<Vec<_>>()
    } else {
        let text = std::str::from_utf8(&bytes).context("Save the playlist as UTF-8")?;
        let mut ids = Vec::new();
        for line in text
            .trim_start_matches('\u{feff}')
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
        {
            ensure!(ids.len() < 100_000, "Playlist exceeds 100,000 tracks");
            ids.push(resolve(line, base, index, &mut labels, "", ""));
        }
        vec![List {
            key: String::new(),
            name: file
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            folder: vec![],
            ids,
            ..Default::default()
        }]
    };
    ensure!(!lists.is_empty(), "No playlists found in this file");
    Ok(Review {
        ticket: format!("{:032x}", rand::random::<u128>()),
        lists,
        package: None,
        labels,
    })
}
impl Desk {
    pub(in crate::desk) fn preview_playlist(&self, file: PathBuf) -> Result<Value> {
        self.mode.lock().session()?;
        if file
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("selecta"))
        {
            return self.preview_package(file);
        }
        let mut index = HashMap::new();
        let inactive = self.data.lock().catalog.inactive_edits();
        // Rows of older versions stay. Of several at one path, take the one
        // that fits the file.
        let mut shared: HashMap<String, Vec<(String, String)>> = HashMap::new();
        for entry in self.lib.entries.read().values() {
            let id = entry.id.to_string();
            if !inactive.contains(&id) {
                let size = entry.meta.get("Size").cloned().unwrap_or_default();
                shared
                    .entry(lookup_key(&entry.path))
                    .or_default()
                    .push((id, size));
            }
        }
        for (path, mut rows) in shared {
            if rows.len() > 1 {
                let size = fs::metadata(&path).map_or(0, |m| m.len()).to_string();
                rows.retain(|(_, s)| *s == size);
            }
            let id = if rows.len() == 1 {
                rows.remove(0).0
            } else {
                String::new()
            };
            index.insert(path, id);
        }
        Ok(self.stage_review(read(&file, &index)?))
    }
    fn stage_review(&self, review: Review) -> Value {
        let lists: Vec<_> = review.lists.iter().map(|l| {
            let missing = l.ids.iter().filter(|id| id.is_empty()).count();
            let refs = l.ids.iter().filter(|id| id.starts_with("ref:")).count();
            json!({"name":l.name,"folder":l.folder,"local":l.ids.len()-missing-refs,"references":refs,"missing":missing})
        }).collect();
        let result = json!({"ticket":review.ticket,"lists":lists});
        *self.playlist_review.lock() = Some(review);
        result
    }
    pub(in crate::desk) fn accept_playlist(self: &Arc<Self>, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        self.import_job(true, || {
            let review = self
                .playlist_review
                .lock()
                .take_if(|p| v["ticket"] == p.ticket)
                .context("Open the playlist again to refresh the review")?;
            let mut list = review
                .lists
                .into_iter()
                .nth(field(v, "index")?)
                .context("Choose a playlist")?;
            ensure!(
                !list.ids.is_empty() && !list.ids.iter().any(String::is_empty),
                "Add missing music to your library first"
            );
            let name = list.name.trim().to_owned();
            ensure!(
                !name.is_empty() && name.len() <= 256 && !name.chars().any(char::is_control),
                "Invalid playlist name"
            );
            if let Some((path, manifest)) = review.package {
                return self.import_package(path, manifest, list, review.labels);
            }
            let serialize = self.files.lock();
            let mut data = self.data.lock();
            let c = &mut data.catalog;
            let entries = self.lib.entries.read();
            for id in &list.ids {
                if !review.labels.contains_key(id) {
                    let local: Id = serde_json::from_value(json!(id))?;
                    ensure!(
                        entries.contains_key(&local) && !c.beatport.unavailable.contains(&local),
                        "A local track is unavailable. Check your music folders."
                    );
                }
            }
            drop(entries);
            list.folder.clear();
            list.name = name.clone();
            let mut n = 1;
            while let Some(existing) = c
                .playlists
                .iter()
                .find(|l| l.name.to_lowercase() == list.name.to_lowercase())
            {
                if existing.ids == list.ids
                    && c.private_lists.contains(&existing.key)
                    && !c.selecta_links.contains_key(&existing.key)
                {
                    return Ok(json!({"key":existing.key,"name":existing.name,"existing":true}));
                }
                n += 1;
                list.name = format!("{name} ({n})");
            }
            list.key = format!("mine-{:016x}", rand::random::<u64>());
            let result = json!({"key":list.key,"name":list.name,"existing":false});
            let prior_labels = c.playlist_references.clone();
            for id in &list.ids {
                if let Some(label) = review.labels.get(id) {
                    c.playlist_references
                        .entry(id.clone())
                        .or_insert_with(|| label.clone());
                }
            }
            c.private_lists.insert(list.key.clone());
            c.playlists.insert(0, list);
            if let Err(error) = self.store_collection(&mut data) {
                let c = &mut data.catalog;
                let inserted = c.playlists.remove(0);
                c.private_lists.remove(&inserted.key);
                c.playlist_references = prior_labels;
                return Err(error);
            }
            drop(data);
            drop(serialize);
            self.generation.fetch_add(1, Ordering::Relaxed);
            self.clear_previews();
            Ok(result)
        })
    }
}

impl Desk {
    pub(in crate::desk) fn link_reference(self: &Arc<Self>, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        ensure!(self.qa.is_empty(), "Choose audio outside the test session");
        let key: String = field(v, "key")?;
        let id: String = field(v, "id")?;
        let index: usize = field(v, "index")?;
        let expected: Option<Id> = v
            .get("local_id")
            .map(|_| field(v, "local_id"))
            .transpose()?;
        let path = if let Some(local) = expected {
            self.lib.lookup(local)?.path
        } else if let Some(path) = rfd::FileDialog::new()
            .set_title("Choose the local recording for this playlist row")
            .add_filter(
                "Audio",
                &[
                    "wav", "mp3", "flac", "m4a", "aac", "ogg", "aif", "aiff", "opus",
                ],
            )
            .pick_file()
        {
            path
        } else {
            return Ok(Value::Null);
        };
        self.import_job(true, || {
            let local = self.link_reference_file(&key, &id, index, &path, expected)?;
            Ok(json!({"id":local}))
        })
    }

    pub(super) fn link_reference_file(
        &self,
        key: &str,
        id: &str,
        index: usize,
        path: &Path,
        expected: Option<Id>,
    ) -> Result<Id> {
        ensure!(
            path.is_absolute() && music_file(path) && path.is_file(),
            "Choose an available local audio file"
        );
        let entry = scan(path).context("Selecta could not read that recording")?;
        let local = entry.id;
        ensure!(
            expected.is_none_or(|id| id == local),
            "This file has changed. Refresh your music folder first."
        );
        self.mode.lock().session()?;
        let serialize = self.files.lock();
        let mut data = self.data.lock();
        let c = &mut data.catalog;
        ensure!(
            id.starts_with("ref:") && c.playlist_references.contains_key(id),
            "Choose a reference in an editable playlist"
        );
        let at = c
            .playlists
            .iter()
            .position(|l| l.key == key && l.ids.get(index).is_some_and(|old| old == id))
            .context("Playlist changed. Select the track again.")?;
        let prior = {
            let mut entries = self.lib.entries.write();
            // Rows of older versions stay after a refresh adds the new one.
            ensure!(
                entries.contains_key(&local) || !entries.values().any(|e| e.path == path),
                "This file has changed. Refresh your music folder first."
            );
            let prior = entries.get(&local).cloned();
            if let Some(old) = &prior {
                c.also_at(local, path, &old.path);
            }
            if prior.as_ref().is_none_or(|old| !old.path.is_file()) {
                shared::admit(&mut entries, entry);
            }
            prior
        };
        let offline = c.beatport.unavailable.remove(&local);
        c.playlists[at].ids[index] = local.to_string();
        if let Err(err) = self.store_collection(&mut data) {
            data.catalog.playlists[at].ids[index] = id.to_owned();
            if offline {
                data.catalog.beatport.unavailable.insert(local);
            }
            let mut entries = self.lib.entries.write();
            if let Some(old) = prior {
                entries.insert(local, old);
            } else {
                entries.remove(&local);
            }
            return Err(err);
        }
        drop(data);
        drop(serialize);
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.clear_previews();
        Ok(local)
    }
}
impl Catalog {
    pub(in crate::desk) fn reference_search(&self, id: &str) -> Result<String> {
        let label = self
            .playlist_references
            .get(id)
            .context("Track no longer available")?;
        Ok(["artist", "title"]
            .into_iter()
            .filter_map(|k| label.get(k).map(String::as_str))
            .collect::<Vec<_>>()
            .join(" "))
    }
}
