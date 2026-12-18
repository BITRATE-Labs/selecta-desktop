//! Explicit one-way imports. An M3U line can match only a file already
//! found under the chosen folder. Never open paths supplied by playlists.
use super::*;
use std::path::PathBuf;

#[derive(Default)]
struct Batch {
    entries: Vec<Entry>,
    errors: Vec<String>,
    lists: Vec<(String, Vec<String>)>,
    missing: usize,
    skipped: usize,
}
fn lookup_key(p: &Path) -> String {
    // Resolve parent references lexically, including Windows paths written
    // with mixed separators. No file access or URL handling is needed.
    let mut path = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::CurDir => (),
            std::path::Component::ParentDir => {
                path.pop();
            }
            _ => path.push(c),
        }
    }
    let text = path.to_string_lossy().into_owned();
    if cfg!(windows) {
        text.trim_start_matches(r"\\?\").to_lowercase()
    } else {
        text
    }
}
fn playlist(file: &Path, index: &HashMap<String, Id>) -> Result<(Vec<String>, usize)> {
    ensure!(
        file.metadata()?.len() <= 16 * 1024 * 1024,
        "Playlist exceeds 16 MiB"
    );
    let text = fs::read_to_string(file).context("Save this playlist as UTF-8")?;
    let mut ids = Vec::new();
    let mut missed = 0;
    let base = file.parent().context("Missing playlist directory")?;
    for line in text.trim_start_matches('\u{feff}').lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let entry = line.replace('\\', "/");
        if entry.starts_with("//") || entry.contains("://") {
            missed += 1;
            continue;
        }
        if let Some(id) = index.get(&lookup_key(&base.join(entry))) {
            ids.push(id.to_string());
        } else {
            missed += 1;
        }
    }
    Ok((ids, missed))
}

impl Batch {
    fn collect(
        root: &Path,
        nested: bool,
        playlists: bool,
        mut report: impl FnMut(usize, usize) -> Result<()>,
    ) -> Result<Self> {
        let tree = music_folder(root, nested, |_| report(0, 0))?;
        let mut batch = Self {
            skipped: tree.skipped + tree.errors,
            ..Self::default()
        };
        let mut index = HashMap::new();
        let total = tree.songs.len() + if playlists { tree.lists.len() } else { 0 };
        let mut read = 0;
        for path in tree.songs {
            report(read, total)?;
            read += 1;
            match scan(&path) {
                Ok(e) => {
                    if playlists {
                        index.insert(lookup_key(&path), e.id);
                    }
                    batch.entries.push(e);
                }
                Err(e) => batch.errors.push(format!(
                    "{} · {e}",
                    path.file_name().unwrap_or_default().to_string_lossy()
                )),
            }
        }
        if playlists {
            for file in tree.lists {
                report(read, total)?;
                read += 1;
                let name = file
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(100)
                    .collect::<String>();
                match playlist(&file, &index) {
                    Ok((ids, missed)) => {
                        batch.missing += missed;
                        if !ids.is_empty() {
                            batch.lists.push((name, ids))
                        } else {
                            batch.skipped += 1;
                        }
                    }
                    Err(e) => batch.errors.push(format!("{name} · {e}")),
                }
            }
        }
        report(read, total)?;
        Ok(batch)
    }
    fn merge(self, lib: &Library, catalog: &mut Catalog, private: bool) -> Value {
        let count = self.entries.len();
        let mut new = 0;
        {
            let mut entries = lib.entries.write();
            for entry in self.entries {
                catalog.linked_only.remove(&entry.id.to_string());
                catalog.beatport.unavailable.remove(&entry.id);
                if private {
                    catalog.private_tracks.insert(entry.id.to_string());
                }
                match entries.entry(entry.id) {
                    std::collections::hash_map::Entry::Occupied(mut prev) => {
                        // Re-link the exact file while keeping edits and marks.
                        prev.get_mut().path = entry.path;
                    }
                    std::collections::hash_map::Entry::Vacant(slot) => {
                        slot.insert(entry);
                        new += 1;
                    }
                }
            }
        }
        let mut added = 0;
        for (name, ids) in self.lists {
            let base = match name.trim() {
                "" => "Imported playlist",
                other => other,
            };
            let mut candidate = base.to_string();
            let mut suffix = 1;
            loop {
                if let Some(prev) = catalog
                    .playlists
                    .iter()
                    .find(|l| l.name.to_lowercase() == candidate.to_lowercase())
                {
                    if prev.ids == ids {
                        break;
                    }
                    suffix += 1;
                    candidate = format!("{base} ({suffix})");
                } else {
                    let key = format!("mine-{:016x}", rand::random::<u64>());
                    if private {
                        catalog.private_lists.insert(key.clone());
                    }
                    catalog.playlists.push(List {
                        key,
                        name: candidate,
                        ids,
                        folder: vec![],
                    });
                    added += 1;
                    break;
                }
            }
        }
        json!({"count":count,"new":new,"lists":added,"errors":self.errors,"skipped":self.skipped,"missing":self.missing})
    }
}

impl Desk {
    pub(in crate::desk) fn add_folder(self: &Arc<Self>, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        let nested = v["nested"].as_bool().unwrap_or(false);
        let private = v["private"].as_bool().unwrap_or(false);
        let lists = v["lists"].as_bool().unwrap_or(false);
        let path = if self.qa.is_empty() {
            let title = if private {
                "Choose music to keep private"
            } else if nested {
                "Add this music folder and subfolders"
            } else {
                "Add audio from this folder, including AIFF, WAV, FLAC, MP3 and M4A"
            };
            let Some(p) = rfd::FileDialog::new().set_title(title).pick_folder() else {
                return Ok(Value::Null);
            };
            p
        } else {
            self.root.join("Input")
        };
        let mut can_match = false;
        let report = self.import_job(true, || {
            let batch = Batch::collect(&path, nested, lists, |i, n| self.advance_import(i, n))?;
            can_match = batch
                .entries
                .iter()
                .any(|e| exchange::beatport::file_id(e).is_some());
            self.mode.lock().session()?;
            let untagged = if v["analyze"] == true {
                batch
                    .entries
                    .iter()
                    .filter(|e| !e.tagged)
                    .map(|e| e.id)
                    .collect()
            } else {
                Vec::new()
            };
            let result = batch.merge(&self.lib, &mut self.data.lock().catalog, private);
            self.persist_library()?;
            if private {
                self.clear_previews();
            }
            self.prepare_grids(untagged);
            Ok(result)
        })?;
        let refresh = can_match && self.data.lock().catalog.linked.is_some();
        if refresh && let Err(error) = self.import_source(&json!({"method":"rebind"})) {
            self.warn(format!(
                "Music added. Refresh the linked library to match purchases. {error}"
            ));
        }
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tree_import_obeys_folder_privacy_and_preserves_playlist_order() -> Result<()> {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("work")
            .join(format!("import-{:016x}", rand::random::<u64>()));
        fs::create_dir_all(root.join("Edits"))?;
        fs::create_dir_all(root.join("Lists"))?;
        let one = root.join("One.wav");
        let two = root.join("Edits/Two Æ.wav");
        super::super::tests::original(&one);
        let mut bytes = fs::read(&one)?;
        bytes[64] = 99;
        fs::write(&two, bytes)?;
        fs::write(root.join("._One.wav"), b"sidecar")?;
        let list = root.join("Lists/Night.m3u8");
        fs::write(
            &list,
            format!(
                "\u{feff}#EXTM3U\n..\\Edits\\Two Æ.wav\n{}\n../Edits/Two Æ.wav\n../missing.aiff\nhttps://example.invalid/music.mp3\n",
                one.display()
            ),
        )?;
        let lib = Library::default();
        let mut catalog = Catalog::default();
        assert_eq!(
            Batch::collect(&root, false, true, |_, _| Ok(()))?
                .entries
                .len(),
            1
        );
        let stop = Batch::collect(&root, true, true, |i, _| {
            ensure!(i < 1, "stop");
            Ok(())
        });
        assert!(stop.is_err() && lib.list().is_empty());
        let collect = || Batch::collect(&root, true, true, |_, _| Ok(()));
        let result = collect()?.merge(&lib, &mut catalog, true);
        let a = scan(&one)?.id;
        let b = scan(&two)?.id;
        assert_ne!(a, b);
        assert!(catalog.protected(a) && catalog.protected(b));
        assert_eq!(result["missing"], 2);
        assert_eq!(result["new"], 2);
        assert_eq!(
            catalog.playlists[0].ids,
            [b.to_string(), a.to_string(), b.to_string()]
        );
        lib.entries.write().get_mut(&a).unwrap().marks.cue = 412.;
        let again = collect()?.merge(&lib, &mut catalog, false);
        assert_eq!(again["new"], 0);
        assert_eq!(again["lists"], 0);
        assert_eq!(lib.lookup(a)?.marks.cue, 412.);
        fs::write(&list, "../One.wav\n")?;
        collect()?.merge(&lib, &mut catalog, false);
        assert_eq!(catalog.playlists[1].name, "Night (2)");
        assert_eq!(catalog.playlists[0].ids.len(), 3);
        assert!(catalog.protected(a));
        Ok(())
    }
}
