//! Local projection of measured master passages. Only the types in this
//! module can enter the public file. No replay or catalog object is written.
use super::*;
use std::{collections::BTreeMap, io::Write, path::Path};

const LIMIT: usize = 512;
const MAX_BYTES: usize = 192 * 1024;
const MAX_FRAME: u64 = 24 * 3600 * RATE as u64;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    index: usize,
    label: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    start: u64,
    end: u64,
    choices: Vec<Choice>,
}

#[derive(Serialize, Debug)]
struct PublicEntry {
    label: String,
    start: u64,
    end: u64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Tracklist {
    version: u8,
    sample_rate: u32,
    frames: u64,
    entries: Vec<PublicEntry>,
}

// Match the v1 label and size constraints, including UTF-16 string length.
// Also reject relative parent paths and backslashes.
fn valid_label(s: &str) -> bool {
    !s.is_empty()
        && s.trim() == s
        && !s.starts_with('\u{feff}')
        && !s.ends_with('\u{feff}')
        && s.encode_utf16().count() <= 160
        && !s.contains('\\')
        && !s.contains(":/")
        && !s.contains("../")
        && !s.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        && !s
            .split_whitespace()
            .any(|x| x.starts_with('/') && x.len() > 1)
        && !s
            .split(|c: char| !c.is_ascii_hexdigit())
            .any(|x| x.len() >= 40)
}

impl Draft {
    fn project(self, frames: u64, passages: &[Passage], catalog: &Catalog) -> Result<Tracklist> {
        ensure!(
            self.start < self.end && self.end <= frames.min(MAX_FRAME),
            "Choose a start and end within the first 24 hours of the recording"
        );
        ensure!(
            (1..=LIMIT).contains(&self.choices.len()),
            "Choose between 1 and 512 passages"
        );
        let mut selected = BTreeMap::new();
        for choice in self.choices {
            ensure!(
                valid_label(&choice.label),
                "Use a public label up to 160 characters without a path, link or file ID"
            );
            ensure!(
                selected.insert(choice.index, choice.label).is_none(),
                "A passage can have only one public label"
            );
        }
        let mut entries = Vec::with_capacity(selected.len());
        // Preserve entrance order when two passages straddle the trim point.
        let mut selected: Vec<_> = selected.into_iter().collect();
        selected.sort_by_key(|(i, _)| passages.get(*i).map(|p| p.start));
        for (i, label) in selected {
            let p = passages
                .get(i)
                .context("This passage is no longer available")?;
            ensure!(
                !catalog.protected(p.id),
                "A track is private. Reopen the tracklist to refresh it"
            );
            ensure!(
                p.start < p.end && p.end <= frames,
                "Invalid recording times"
            );
            let a = p.start.max(self.start);
            let b = p.end.min(self.end);
            if a < b {
                entries.push(PublicEntry {
                    label,
                    start: a - self.start,
                    end: b - self.start,
                });
            }
        }
        ensure!(
            !entries.is_empty(),
            "Choose a passage inside the recording range"
        );
        let result = Tracklist {
            version: 1,
            sample_rate: RATE,
            frames: self.end - self.start,
            entries,
        };
        ensure!(
            serde_json::to_vec(&result)?.len() <= MAX_BYTES,
            "The tracklist is over 192 KB. Shorten some labels"
        );
        Ok(result)
    }
}

fn reviewed_json(list: &Tracklist, preview: &Value) -> Result<String> {
    ensure!(
        serde_json::to_value(list)? == *preview,
        "The tracklist changed. Review it again"
    );
    Ok(serde_json::to_string(list)?)
}
fn save(dir: &Path, list: &Tracklist, preview: &Value) -> Result<PathBuf> {
    let text = reviewed_json(list, preview)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(text.as_bytes())?;
    tmp.as_file().sync_all()?;
    for n in 1..=10000 {
        let path = dir.join(if n == 1 {
            "Tracklist.json".to_owned()
        } else {
            format!("Tracklist ({n}).json")
        });
        match tmp.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => tmp = e.file,
            Err(e) => return Err(e.error.into()),
        }
    }
    bail!("Move some tracklists out of Exports before saving another")
}

fn save_package(
    dir: &Path,
    source: &Path,
    frames: u64,
    start: u64,
    list: &Tracklist,
    request: &Value,
) -> Result<PathBuf> {
    reviewed_json(list, &request["preview"])?;
    let mut description = String::from("Track List:");
    for (i, entry) in list.entries.iter().enumerate() {
        description.push_str(&format!("\n{}. {}", i + 1, entry.label));
    }
    ensure!(
        request["description"] == description,
        "The description changed. Review it again"
    );
    let mut audio = excerpt::RecordingAudio::from_path(source, frames)?;
    let staging = tempfile::Builder::new()
        .prefix("SoundCloud-")
        .tempdir_in(dir)?;
    let text = staging.path().join("Description.txt");
    let mut file = fs::File::create_new(&text)?;
    file.write_all(description.as_bytes())?;
    file.sync_all()?;
    drop(file);
    audio.write_master(
        start.try_into()?,
        (start + list.frames).try_into()?,
        &staging.path().join("Master.wav"),
    )?;
    Ok(staging.keep())
}

impl Desk {
    pub(super) fn tracklist(&self, cmd: &str, v: &Value) -> Result<Value> {
        let history = {
            let mode = self.mode.lock();
            let Mode::Review(key, p) = &*mode else {
                bail!("Open a recording first")
            };
            ensure!(
                v["key"] == key.as_str(),
                "Reopen the tracklist for this recording"
            );
            p.lock().history.clone()
        };
        ensure!(
            history.has_timeline(),
            "Wait for the recording timeline to load."
        );
        if cmd == "tracklist_sources" {
            let data = self.data.lock();
            let result: Vec<_> = history
                .entries
                .iter()
                .enumerate()
                .filter_map(|(i, p)| (!data.catalog.protected(p.id)).then_some(i))
                .collect();
            return Ok(json!(result));
        }
        let draft: Draft = field(v, "draft")?;
        let start = draft.start;
        let list = draft.project(
            history.info.frames,
            &history.entries,
            &self.data.lock().catalog,
        )?;
        match cmd {
            "tracklist_package" => {
                ensure!(
                    history.info.wav,
                    "This recording has no captured stereo master"
                );
                let source = self
                    .take_dir(v["key"].as_str().context("Choose a recording")?)?
                    .join("master.wav");
                Ok(json!(save_package(
                    &self.root.join("Exports"),
                    &source,
                    history.info.frames,
                    start,
                    &list,
                    v
                )?))
            }
            "tracklist_preview" => Ok(serde_json::to_value(list)?),
            "tracklist_copy" => Ok(Value::String(reviewed_json(&list, &v["preview"])?)),
            "tracklist_save" => Ok(json!(save(
                &self.root.join("Exports"),
                &list,
                &v["preview"]
            )?)),
            _ => bail!("Unknown tracklist action"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn passage(id: u8, start: u64, end: u64) -> Passage {
        Passage {
            side: 0,
            id: Id([id; 32]),
            start,
            end,
            bars: 0.,
        }
    }
    fn draft(start: u64, end: u64, labels: &[(usize, &str)]) -> Draft {
        Draft {
            start,
            end,
            choices: labels
                .iter()
                .map(|(index, label)| Choice {
                    index: *index,
                    label: label.to_string(),
                })
                .collect(),
        }
    }
    #[test]
    fn overlap_trim_order_and_omissions_are_recorder_relative() -> Result<()> {
        let spans = [
            passage(1, 0, 100),
            passage(2, 12, 22),
            passage(3, 22, 80),
            passage(2, 65, 90),
            passage(4, 90, 99),
        ];
        let list = draft(
            14,
            90,
            &[(3, "Blue"), (4, "Out"), (1, "Blue"), (0, "Yellow")],
        )
        .project(100, &spans, &Catalog::default())?;
        assert_eq!(
            serde_json::to_value(list)?,
            json!({"version":1,"frames":76,"sampleRate":48000,"entries":[
                {"start":0,"end":76,"label":"Yellow"},{"start":0,"end":8,"label":"Blue"},{"start":51,"end":76,"label":"Blue"}
            ]})
        );
        Ok(())
    }
    #[test]
    fn recheck_privacy_indices_and_range_on_every_request() -> Result<()> {
        let spans = [passage(1, 0, 55), passage(2, 30, 50)];
        let locked: Catalog =
            serde_json::from_value(json!({"private_tracks":[Id([1;32]).to_string()]}))?;
        assert!(locked.protected(spans[0].id));
        for d in [
            draft(0, 55, &[(0, "Locked")]),
            draft(0, 55, &[(2, "Forged")]),
            draft(0, 55, &[(1, "A"), (1, "B")]),
            draft(30, 56, &[(1, "X")]),
            draft(50, 54, &[(1, "Out")]),
            draft(0, 30, &[(1, "Out")]),
            draft(4, 4, &[(1, "X")]),
            draft(0, 55, &[]),
        ] {
            assert!(d.project(55, &spans, &locked).is_err());
        }
        assert!(
            serde_json::from_value::<Draft>(
                json!({"start":0,"end":55,"choices":[{"index":1,"label":"B","id":"private"}]})
            )
            .is_err()
        );
        Ok(())
    }
    #[test]
    fn public_names_only() {
        for name in [
            "",
            " Name",
            "Name\nNext",
            "Album\tmix",
            "Name\u{202e}text",
            r"X:\Folder\Track",
            r"\\files\Music",
            "Me /home/dj/file",
            "https://example.test",
            "path ../music",
            "0123456789abcdef0123456789abcdef01234567",
            &"🟢".repeat(81),
        ] {
            assert!(!valid_label(name));
        }
        assert!(valid_label("Álice / A friend"));
        assert!(valid_label(&"🟢".repeat(80)));
    }
    #[test]
    fn cap_source_time_count_and_bytes() {
        let cases = vec![passage(2, 0, 1); LIMIT + 1];
        let make = |n: usize, s: &str| draft(0, 1, &(0..n).map(|i| (i, s)).collect::<Vec<_>>());
        let data = Catalog::default();
        assert!(make(513, "Y").project(1, &cases, &data).is_err());
        assert!(make(512, "Y").project(1, &cases, &data).is_ok());
        assert!(
            make(512, &"曲".repeat(160))
                .project(1, &cases, &data)
                .is_err()
        );
        assert!(
            draft(0, MAX_FRAME + 1, &[(0, "X")])
                .project(MAX_FRAME + 1, &cases, &data)
                .is_err()
        );
    }
    #[test]
    fn soundcloud_package_uses_only_reviewed_labels_and_the_exact_range() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut wav = b"RIFF\x44\0\0\0WAVEfmt \x10\0\0\0\x03\0\x02\0".to_vec();
        wav.extend(RATE.to_le_bytes());
        wav.extend((RATE * 8).to_le_bytes());
        wav.extend(b"\x08\0\x20\0data\x20\0\0\0");
        for sample in [2f32, -2., 0.5, -0.5, 1., -1., 0., 0.] {
            wav.extend(sample.to_le_bytes());
        }
        let source = dir.path().join("master.wav");
        fs::write(&source, &wav)?;
        let list = draft(1, 3, &[(0, "ID"), (1, "Artist - Tune VIP")]).project(
            4,
            &[passage(1, 2, 4), passage(2, 0, 3)],
            &Catalog::default(),
        )?;
        let reviewed =
            json!({"preview":list,"description":"Track List:\n1. Artist - Tune VIP\n2. ID"});
        let save = |v: &Value| save_package(dir.path(), &source, 4, 1, &list, v);
        assert!(save(&json!({"preview":list,"description":"Private draft"})).is_err());
        assert!(save(&json!({"preview":null,"description":reviewed["description"]})).is_err());
        assert_eq!(fs::read_dir(dir.path())?.count(), 1);
        let path = save(&reviewed)?;
        assert_eq!(
            fs::read_to_string(path.join("Description.txt"))?,
            reviewed["description"]
        );
        assert_eq!(fs::read_dir(&path)?.count(), 2);
        assert!(fs::read(path.join("Master.wav"))?.ends_with(&wav[52..68]));
        assert_ne!(path, save(&reviewed)?);
        assert_eq!(fs::read(source)?, wav);
        Ok(())
    }
    #[test]
    fn save_requires_matching_preview_and_keeps_both_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let list =
            draft(0, 10, &[(0, "One")]).project(10, &[passage(2, 1, 8)], &Catalog::default())?;
        assert!(save(dir.path(), &list, &json!(null)).is_err());
        let value = serde_json::to_value(&list)?;
        let a = save(dir.path(), &list, &value)?;
        let b = save(dir.path(), &list, &value)?;
        assert_ne!(a, b);
        assert_eq!(fs::read(a)?, serde_json::to_vec(&list)?);
        assert_eq!(
            reviewed_json(&list, &value)?.as_bytes(),
            serde_json::to_vec(&list)?
        );
        assert!(reviewed_json(&list, &Value::Null).is_err());
        assert_eq!(fs::read(b)?, serde_json::to_vec(&list)?);
        Ok(())
    }
}
