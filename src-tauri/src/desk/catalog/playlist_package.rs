//! Portable personal playlists. Only the manifest names recordings and only an
//! exact, verified file hash can become an imported recording. No path in a
//! manifest is used as a filesystem destination.
use super::*;
use sha2::{Digest, Sha256};
use std::io::{BufWriter, Read};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

const INDEX: &str = "playlist.json";
const MAX_INDEX: u64 = 32 * 1024 * 1024;
const MAX_FILE: u64 = 4 * 1024 * 1024 * 1024;
const MAX_AUDIO: u64 = 256 * 1024 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Manifest {
    pub version: u8,
    pub name: String,
    pub rows: Vec<Row>,
    #[serde(skip)]
    fingerprint: [u8; 32],
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::desk) struct Row {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub key: String,
    pub bpm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub analysis: Option<Analysis>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::desk) struct Analysis {
    pub marks: Marks,
    pub has_grid: bool,
    pub tagged: bool,
    pub notes: shared::Edits,
}
impl Analysis {
    /// Drop or shorten what doesn't fit the decoded file. A linked library
    /// can hold an outro loop that ends just past it. The audio is still good.
    pub(super) fn fit(&mut self, frames: usize) {
        let len = frames as u64;
        let inside = |at: f64| (0.0..frames as f64).contains(&at);
        let marks = &mut self.marks;
        if !inside(marks.grid) {
            (marks.grid, self.has_grid) = (0., false);
        }
        for at in [&mut marks.cue, &mut marks.drop] {
            if !inside(*at) {
                *at = 0.;
            }
        }
        if marks.validate(frames).is_err() {
            *marks = Marks::default();
            (self.has_grid, self.tagged) = (false, false);
        }
        let notes = &mut self.notes;
        notes.cues.retain_mut(|cue| {
            cue.end = cue.end.map(|end| end.min(len));
            cue.at < len
                && cue.end.is_none_or(|end| end > cue.at)
                && cue.slot.is_none_or(|slot| slot < 16)
        });
        notes.cues.truncate(4096);
        if let Some(edits) = &mut notes.phrases {
            edits.retain(|edit| edit.validate(len).is_ok());
            edits.truncate(4096);
        }
        notes.primary_drop = notes.primary_drop.filter(|at| *at < len);
        let edits = notes.phrases.as_deref().unwrap_or_default();
        notes.phrase_anchor = notes.phrase_anchor.filter(|at| {
            edits
                .iter()
                .any(|edit| edit.replacement.is_some_and(|p| p.at == *at))
        });
    }
    pub(super) fn validate(&self, frames: usize) -> Result<()> {
        self.marks.validate(frames)?;
        let len = frames as u64;
        let notes = &self.notes;
        ensure!(
            notes
                .styles
                .values()
                .chain(notes.cues.iter().filter_map(|cue| cue.art.as_ref()))
                .all(|art| art.icon != shared::Symbol::Note),
            "The note icon is only for places"
        );
        let edits = notes.phrases.as_deref().unwrap_or_default();
        ensure!(
            notes.cues.len() <= 4096 && edits.len() <= 4096,
            "Too many markers"
        );
        for cue in &notes.cues {
            ensure!(
                cue.at < len
                    && cue.end.is_none_or(|end| end > cue.at && end <= len)
                    && cue.slot.is_none_or(|slot| slot < 16),
                "Invalid cue or loop in the playlist"
            );
        }
        for edit in edits {
            edit.validate(len)?;
        }
        ensure!(
            notes.primary_drop.is_none_or(|at| at < len),
            "Invalid drop in the playlist"
        );
        if let Some(anchor) = notes.phrase_anchor {
            ensure!(
                edits
                    .iter()
                    .any(|edit| edit.replacement.is_some_and(|p| p.at == anchor)),
                "Invalid phrase anchor"
            );
        }
        Ok(())
    }
}

pub(super) fn provider(id: &str) -> bool {
    let (digits, limit) = if let Some(raw) = id.strip_prefix("ref:soundcloud:") {
        (raw, 19)
    } else if let Some(raw) = id.strip_prefix("ref:beatport:") {
        (raw, 10)
    } else {
        return false;
    };
    !digits.is_empty()
        && digits.len() <= limit
        && !digits.starts_with('0')
        && digits.bytes().all(|b| b.is_ascii_digit())
}
fn filename(id: &str, path: &Path) -> Result<String> {
    ensure!(music_file(path), "Unsupported audio type");
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .context("Missing audio extension")?;
    Ok(format!("{id}.{}", ext.to_ascii_lowercase()))
}
impl Manifest {
    fn validate(&self) -> Result<HashMap<&str, &Row>> {
        ensure!(self.version == 1, "Unsupported Selecta playlist version");
        ensure!(
            !self.name.trim().is_empty()
                && self.name.len() <= 256
                && !self.name.chars().any(char::is_control),
            "Invalid playlist name"
        );
        ensure!(
            (1..=100_000).contains(&self.rows.len()),
            "Choose a playlist with 1 to 100,000 rows"
        );
        let mut files = HashMap::new();
        let mut seen = HashMap::new();
        for row in &self.rows {
            ensure!(
                row.title.len() <= 4096
                    && row.artist.len() <= 4096
                    && row.key.len() <= 256
                    && row
                        .bpm
                        .is_none_or(|b| b.is_finite() && b > 0. && b <= 1000.),
                "Invalid playlist metadata"
            );
            if provider(&row.id) {
                ensure!(
                    row.analysis.is_none() && row.audio.is_none(),
                    "Provider links cannot include audio or analysis"
                );
                continue;
            }
            let id = Id::try_from(row.id.clone())
                .context("Unresolved track. Link the file before exporting.")?;
            ensure!(
                id.to_string() == row.id && id != Id::default(),
                "Invalid local track ID"
            );
            if let Some(other) = seen.insert(id, row) {
                ensure!(
                    serde_json::to_value(other)? == serde_json::to_value(row)?,
                    "Conflicting rows for the same recording"
                );
                continue;
            }
            if let Some(a) = &row.analysis {
                a.validate(MAX_FRAMES)?;
            }
            if let Some(name) = row.audio.as_deref() {
                ensure!(
                    name == format!("audio/{}", filename(&row.id, Path::new(name))?),
                    "Invalid audio name"
                );
                files.insert(name, row);
            }
        }
        Ok(files)
    }
}

type Archive = ZipArchive<BufReader<fs::File>>;
fn open(path: &Path) -> Result<(Archive, Manifest)> {
    let mut archive = ZipArchive::new(BufReader::new(fs::File::open(path)?))?;
    ensure!(
        (1..=100_001).contains(&archive.len()),
        "Unexpected number of files"
    );
    let mut bytes = Vec::new();
    {
        let index = archive.by_name(INDEX).context("Missing Selecta playlist")?;
        ensure!(
            index.size() <= MAX_INDEX && index.compression() == CompressionMethod::Stored,
            "Invalid playlist manifest"
        );
        index.take(MAX_INDEX + 1).read_to_end(&mut bytes)?;
    }
    ensure!(
        bytes.len() as u64 <= MAX_INDEX,
        "Playlist manifest too large"
    );
    let mut manifest: Manifest = serde_json::from_slice(&bytes)?;
    manifest.fingerprint = Sha256::digest(&bytes).into();
    let mut files = manifest.validate()?;
    ensure!(
        archive.len() == files.len() + 1,
        "Unexpected playlist contents"
    );
    let mut available = MAX_AUDIO;
    for i in 0..archive.len() {
        let item = archive.by_index(i)?;
        ensure!(
            item.is_file()
                && !item.is_symlink()
                && item.enclosed_name().is_some()
                && item.compression() == CompressionMethod::Stored
                && item.compressed_size() == item.size(),
            "Invalid playlist package entry"
        );
        if item.name() != INDEX {
            ensure!(
                files.remove(item.name()).is_some() && (1..=MAX_FILE).contains(&item.size()),
                "Unexpected audio entry"
            );
            available = available
                .checked_sub(item.size())
                .context("Playlist exceeds 256 GiB")?;
        }
    }
    ensure!(files.is_empty(), "Missing playlist audio");
    Ok((archive, manifest))
}

pub(super) fn review(path: &Path) -> Result<Manifest> {
    Ok(open(path)?.1)
}

pub(super) fn extract(path: &Path, expected: &Manifest, target: &Path) -> Result<Vec<Entry>> {
    let (mut archive, manifest) = open(path)?;
    ensure!(
        manifest.fingerprint == expected.fingerprint,
        "Playlist changed. Review the file again."
    );
    ensure!(
        target.symlink_metadata()?.is_dir() && target.read_dir()?.next().is_none(),
        "Choose an empty staging directory"
    );
    let mut entries = Vec::new();
    for (name, row) in manifest.validate()? {
        let item = archive.by_name(name)?;
        let size = item.size();
        let dest = target.join(filename(&row.id, Path::new(name))?);
        {
            let mut out = BufWriter::new(fs::File::create_new(&dest)?);
            ensure!(
                std::io::copy(&mut item.take(size + 1), &mut out)? == size,
                "Incomplete playlist file"
            );
            out.flush()?;
        }
        let mut entry = scan(&dest)?;
        ensure!(
            entry.id.to_string() == row.id,
            "Recording hash does not match the playlist"
        );
        apply_analysis(&mut entry, row)?;
        entries.push(entry);
    }
    Ok(entries)
}

pub(in crate::desk) fn apply_analysis(entry: &mut Entry, row: &Row) -> Result<()> {
    let frames = playable_frames(entry)?;
    apply_verified(entry, row, frames)
}
/// `frames` is the length of the decoded, verified file.
pub(super) fn apply_verified(entry: &mut Entry, row: &Row, frames: usize) -> Result<()> {
    ensure!(entry.id.to_string() == row.id, "Different audio recording");
    if let Some(a) = &row.analysis {
        a.validate(frames)?;
        entry.marks = a.marks;
        entry.tagged = a.tagged;
        entry.has_grid = a.has_grid;
    }
    if !row.title.is_empty() {
        entry.title.clone_from(&row.title);
    }
    entry.artist.clone_from(&row.artist);
    entry.key.clone_from(&row.key);
    Ok(())
}

/// `linked` holds cues of a linked row that isn't in the library yet.
pub(super) fn analysis_for(c: &Catalog, entry: &Entry, linked: &[Cue]) -> Analysis {
    let mut notes = c.local.get(&entry.id).cloned().unwrap_or_default();
    // Portable cues contain the effective points, without source file paths
    // or hidden points from a linked application.
    for cue in c.imported(entry.id).chain(linked) {
        if !notes.hidden.contains(&cue.key)
            && !notes
                .cues
                .iter()
                .any(|other| other.key == cue.key || (cue.slot.is_some() && other.slot == cue.slot))
        {
            notes.cues.push(cue.clone());
        }
    }
    notes
        .styles
        .retain(|key, _| notes.cues.iter().any(|cue| cue.key == *key));
    notes.hidden.clear();
    Analysis {
        marks: entry.marks,
        tagged: entry.tagged,
        has_grid: entry.has_grid,
        notes,
    }
}

fn ordered(c: &Catalog, native: &rekordbox::Source, key: &str) -> Result<List> {
    let list = c
        .lists()
        .find(|p| p.key == key)
        .context("Select the playlist again")?;
    let Some((source, bindings)) = c.source_list(key) else {
        return Ok(list.clone());
    };
    let edition = if source.native {
        let current = native
            .originals(source)
            .context("Refresh the linked library before exporting")?;
        let original = current
            .index
            .lists
            .iter()
            .find(|l| l.key == key)
            .context("Refresh the linked playlist")?;
        ensure!(
            original.ids.iter().all(|id| bindings.contains_key(id)),
            "Make a local copy of this linked playlist first to resolve its recordings"
        );
        Some(current)
    } else {
        None
    };
    let originals = edition.as_ref().map_or(&source.lists, |e| &e.index.lists);
    let mut list = list.clone();
    if let Some(combined) = c.copy_including_additions(key, originals, false) {
        list.ids = combined.ids;
    }
    Ok(list)
}

impl Desk {
    pub(in crate::desk) fn export_playlist(&self, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        ensure!(self.qa.is_empty(), "Export outside the test session");
        let key = field::<String>(v, "key")?;
        let audio = field(v, "audio")?;
        let analysis = field(v, "analysis")?;
        let name = self
            .data
            .lock()
            .catalog
            .lists()
            .find(|l| l.key == key)
            .context("Select the playlist again")?
            .name
            .clone();
        let safe: String = name
            .chars()
            .take(100)
            .map(|c| {
                if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        let Some(mut path) = rfd::FileDialog::new()
            .set_title("Export playlist")
            .add_filter("Selecta playlist", &["selecta"])
            .set_file_name(format!("{safe}.selecta"))
            .save_file()
        else {
            return Ok(Value::Null);
        };
        if path.extension().is_none() {
            path.set_extension("selecta");
        }
        self.export_package(&key, audio, analysis, &path)
    }

    pub(super) fn export_package(
        &self,
        key: &str,
        audio: bool,
        analysis: bool,
        path: &Path,
    ) -> Result<Value> {
        ensure!(
            path.extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("selecta")),
            "Use the .selecta extension"
        );
        ensure!(
            !path.try_exists()?,
            "Choose a new file name to keep the existing playlist"
        );
        let mut paths = HashMap::new();
        let mut manifest = {
            // Snapshot the playlist once. Disk access and hashing must not
            // hold the library or control locks while a set is running.
            let data = self.data.lock();
            let c = &data.catalog;
            let list = ordered(c, &self.native, key)?;
            let entries = self.lib.entries.read();
            let mut rows = Vec::with_capacity(list.ids.len());
            let mut bytes = 0u64;
            for id in list.ids {
                let row = if let Some(track) =
                    Id::try_from(id.clone()).ok().and_then(|i| entries.get(&i))
                {
                    paths.insert(id.clone(), track.path.clone());
                    Row {
                        id,
                        title: track.title.clone(),
                        artist: track.artist.clone(),
                        key: track.key.clone(),
                        bpm: (track.tagged || track.has_grid).then_some(track.marks.bpm),
                        audio: None,
                        analysis: analysis.then(|| analysis_for(c, track, &[])),
                    }
                } else {
                    let lookup = |field: &str| {
                        c.playlist_references
                            .get(&id)
                            .and_then(|labels| labels.get(field))
                            .cloned()
                            .unwrap_or_default()
                    };
                    Row {
                        title: lookup("title"),
                        artist: lookup("artist"),
                        key: lookup("key"),
                        bpm: lookup("bpm").parse().ok(),
                        audio: None,
                        analysis: None,
                        id,
                    }
                };
                bytes += serde_json::to_vec(&row)?.len() as u64;
                ensure!(
                    bytes <= MAX_INDEX,
                    "Playlist metadata exceeds 32 MiB. Export a smaller playlist."
                );
                rows.push(row);
            }
            Manifest {
                version: 1,
                name: list.name,
                rows,
                fingerprint: [0; 32],
            }
        };
        paths.retain(|_, p| p.is_file());
        let mut missing = 0;
        let mut references = 0;
        for row in &mut manifest.rows {
            if provider(&row.id) {
                references += 1;
            } else if let Some(p) = paths.get(&row.id) {
                if audio {
                    row.audio = Some(format!("audio/{}", filename(&row.id, p)?));
                }
            } else {
                missing += 1;
            }
        }
        let files = manifest.validate()?;
        let bytes = serde_json::to_vec(&manifest)?;
        ensure!(
            bytes.len() as u64 <= MAX_INDEX,
            "Playlist metadata exceeds 32 MiB. Export a smaller playlist."
        );
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().context("Choose a folder")?)?;
        {
            let mut zip = ZipWriter::new(BufWriter::new(temp.as_file_mut()));
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            zip.start_file(INDEX, options)?;
            zip.write_all(&bytes)?;
            let mut available = MAX_AUDIO;
            let mut buffer = vec![0u8; 128 * 1024];
            for (name, row) in &files {
                let mut input = fs::File::open(&paths[&row.id])
                    .with_context(|| format!("Could not open {}", row.title))?;
                let size = input.metadata()?.len();
                ensure!(
                    (1..=MAX_FILE).contains(&size),
                    "Recording must be between 1 byte and 4 GiB"
                );
                available = available
                    .checked_sub(size)
                    .context("Playlist exceeds 256 GiB")?;
                zip.start_file(*name, options.large_file(size >= u32::MAX as u64))?;
                let mut hash = Sha256::new();
                let mut remaining = size;
                loop {
                    let n = input.read(&mut buffer)?;
                    if n == 0 {
                        break;
                    }
                    remaining = remaining
                        .checked_sub(n as u64)
                        .context("File changed during export")?;
                    hash.update(&buffer[..n]);
                    zip.write_all(&buffer[..n])?;
                }
                ensure!(
                    remaining == 0 && Id(hash.finalize().into()).to_string() == row.id,
                    "Audio changed for {}. Refresh your library before exporting.",
                    row.title
                );
            }
            zip.finish()?.flush()?;
        }
        temp.as_file().sync_all()?;
        temp.persist_noclobber(path)
            .context("Could not save the playlist. Choose a new file name.")?;
        Ok(
            json!({"name":manifest.name,"path":path,"rows":manifest.rows.len(),"files":files.len(),
            "references":references,"missing":missing,"analysis":manifest.rows.iter().filter(|r|r.analysis.is_some()).count()}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_are_independent_and_repeated_audio_is_written_once() -> Result<()> {
        let root = tempfile::tempdir()?;
        let file = root.path().join("private-location.wav");
        super::super::tests::original(&file);
        let desk = Desk::new(
            root.path().join("Data"),
            root.path().to_owned(),
            "package".into(),
        )?;
        let mut song = scan(&file)?;
        song.title = "Portable title".into();
        song.has_grid = true;
        song.marks.bpm = 174.;
        song.marks.grid = 512.;
        let id = song.id;
        desk.lib.entries.write().insert(id, song);
        let missing = Id([13; 32]).to_string();
        let ids = vec![
            id.to_string(),
            "ref:beatport:913".into(),
            missing.clone(),
            id.to_string(),
            "ref:soundcloud:77".into(),
        ];
        {
            let mut data = desk.data.lock();
            let c = &mut data.catalog;
            c.playlists.push(List {
                key: "mine-test".into(),
                name: "Trip".into(),
                ids: ids.clone(),
                ..List::default()
            });
            c.playlist_references.insert(
                missing,
                HashMap::from([
                    ("title".into(), "Offline".into()),
                    ("bpm".into(), "140".into()),
                ]),
            );
            c.local_cue(id, 5000, Some(1), "Cue".into())?;
        }
        for audio in [false, true] {
            for analysis in [false, true] {
                let path = root.path().join(format!("{audio}-{analysis}.selecta"));
                let summary = desk.export_package("mine-test", audio, analysis, &path)?;
                assert_eq!(summary["files"], usize::from(audio));
                assert_eq!(summary["references"], 2);
                assert_eq!(summary["missing"], 1);
                let manifest = review(&path)?;
                assert_eq!(
                    manifest
                        .rows
                        .iter()
                        .map(|r| r.id.clone())
                        .collect::<Vec<_>>(),
                    ids
                );
                assert_eq!(manifest.rows[2].title, "Offline");
                assert_eq!(manifest.rows[2].bpm, Some(140.));
                assert_eq!(manifest.rows[0].audio.is_some(), audio);
                assert_eq!(manifest.rows[0].analysis.is_some(), analysis);
                assert!(!serde_json::to_string(&manifest)?.contains("private-location"));
                if analysis {
                    let measured = manifest.rows[0].analysis.as_ref().unwrap();
                    assert_eq!(measured.notes.cues[0].at, 5000);
                    assert_eq!(measured.marks.grid, 512.);
                }
                let stage = tempfile::tempdir()?;
                let recordings = extract(&path, &manifest, stage.path())?;
                assert_eq!(recordings.len(), usize::from(audio));
                if audio {
                    assert_eq!(recordings[0].id, id);
                    assert_eq!(recordings[0].title, "Portable title");
                    assert!(recordings[0].path.starts_with(stage.path()));
                    if analysis {
                        assert_eq!(recordings[0].marks.grid, 512.);
                    }
                }
                assert!(
                    desk.export_package("mine-test", audio, analysis, &path)
                        .is_err()
                );
            }
        }
        fs::write(file, b"changed")?;
        let output = root.path().join("changed.selecta");
        assert!(
            desk.export_package("mine-test", true, true, &output)
                .is_err()
        );
        assert!(!output.exists());
        Ok(())
    }

    #[test]
    fn reject_unsafe_entries_swapped_manifests_and_wrong_audio() -> Result<()> {
        let root = tempfile::tempdir()?;
        let package = root.path().join("input.selecta");
        let audio = root.path().join("audio.wav");
        super::super::tests::original(&audio);
        let id = Id([7; 32]).to_string();
        let stage = tempfile::tempdir()?;
        let make = |name: &str, entry: &str| -> Result<()> {
            let mut zip = ZipWriter::new(fs::File::create(&package)?);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            zip.start_file(INDEX, opts)?;
            serde_json::to_writer(
                &mut zip,
                &json!({"version":1,"name":name,"rows":[{"id":id,"title":"A","artist":"B","key":"","audio":entry}]}),
            )?;
            zip.start_file(entry, opts)?;
            zip.write_all(&fs::read(&audio)?)?;
            zip.finish()?;
            Ok(())
        };
        make("Test", "../unsafe.wav")?;
        assert!(review(&package).is_err());
        let entry = format!("audio/{id}.wav");
        make("One", &entry)?;
        let first = review(&package)?;
        make("Two", &entry)?;
        assert!(extract(&package, &first, stage.path()).is_err());
        assert!(stage.path().read_dir()?.next().is_none());
        assert!(extract(&package, &review(&package)?, stage.path()).is_err());
        Ok(())
    }
}
