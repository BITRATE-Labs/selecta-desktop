use super::*;

#[derive(Default)]
pub(super) struct Track {
    row: Exported,
    location: Fields,
    musical_key: Option<usize>,
}

fn copy_tags(target: &mut Fields, source: &Fields, names: &[(&str, &str)]) {
    for &(src, dst) in names {
        let text = get(source, src).trim();
        if !text.is_empty() {
            target.insert(dst.into(), text.into());
        }
    }
}

impl Track {
    // Traktor 4 stores each flexible grid segment inside its CUE_V2.
    pub(super) fn grid(&mut self, attrs: &Fields) {
        if let Some(mark) = self.row.markers.last_mut()
            && let Some(bpm) = number(attrs, "BPM").filter(|v| (30.0..=360.).contains(v))
        {
            mark.insert("GridBpm".into(), bpm.to_string());
        }
    }

    pub(super) fn new(attrs: Fields) -> Self {
        let mut song = Self::default();
        copy_tags(
            &mut song.row.fields,
            &attrs,
            &[("TITLE", "Name"), ("ARTIST", "Artist")],
        );
        song
    }

    pub(super) fn child(&mut self, tag: &[u8], attrs: Fields) -> Result<()> {
        let fields = &mut self.row.fields;
        match tag {
            b"LOCATION" => self.location = attrs,
            b"ALBUM" => copy_tags(
                fields,
                &attrs,
                &[("TITLE", "Album"), ("TRACK", "TrackNumber")],
            ),
            b"INFO" => {
                copy_tags(
                    fields,
                    &attrs,
                    &[
                        ("GENRE", "Genre"),
                        ("LABEL", "Label"),
                        ("COMMENT", "Comments"),
                        ("KEY", "Tonality"),
                        ("PLAYCOUNT", "PlayCount"),
                        ("IMPORT_DATE", "DateAdded"),
                        ("REMIXER", "Remixer"),
                        ("MIX", "Mix"),
                        ("PRODUCER", "Composer"),
                    ],
                );
                if let Some(seconds) = ["PLAYTIME_FLOAT", "PLAYTIME"]
                    .iter()
                    .find_map(|k| number(&attrs, k).filter(|v| *v > 0.0))
                {
                    fields.insert("TotalTime".into(), seconds.to_string());
                }
                let color = get(&attrs, "COLOR").parse::<usize>().unwrap_or(0);
                // The last two are its Violet and Magenta.
                let colors = ["Red", "Orange", "Yellow", "Green", "Blue", "Purple", "Pink"];
                if let Some(name) = color.checked_sub(1).and_then(|n| colors.get(n)) {
                    fields.insert("Colour".into(), (*name).into());
                }
                if let Some(bits) = number(&attrs, "BITRATE").filter(|v| *v > 0.0) {
                    fields.insert("BitRate".into(), (bits / 1000.0).round().to_string());
                }
                if let Some(year) = get(&attrs, "RELEASE_DATE")
                    .split('/')
                    .next()
                    .filter(|s| s.len() == 4 && s.parse::<u16>().is_ok())
                {
                    fields.insert("Year".into(), year.into());
                }
            }
            b"TEMPO" => {
                if let Some(bpm) = number(&attrs, "BPM").filter(|v| (30.0..=360.).contains(v)) {
                    fields.insert("AverageBpm".into(), bpm.to_string());
                }
            }
            b"MUSICAL_KEY" => self.musical_key = get(&attrs, "VALUE").parse().ok(),
            b"CUE_V2" => {
                ensure!(
                    self.row.markers.len() < 4096,
                    "Too many Traktor markers on one track"
                );
                self.row.markers.push(attrs);
            }
            _ => (),
        }
        Ok(())
    }

    pub(super) fn finish(
        mut self,
        count: usize,
        checked: &mut HashSet<PathBuf>,
    ) -> (String, Exported) {
        let fields = &mut self.row.fields;
        let volume = get(&self.location, "VOLUME");
        let dir = get(&self.location, "DIR");
        let file = get(&self.location, "FILE");
        let key = if file.is_empty() {
            id("missing", &count.to_string())
        } else {
            track_id(&format!("{volume}{dir}{file}"))
        };
        if let Some(name) = Path::new(file).file_stem() {
            fields
                .entry("Name".into())
                .or_insert_with(|| name.to_string_lossy().into_owned());
        }
        if let Some(k @ 0..=23) = self.musical_key {
            let note = [
                "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B",
            ][k % 12];
            fields
                .entry("Tonality".into())
                .or_insert_with(|| format!("{note}{}", if k >= 12 { "m" } else { "" }));
        }
        if let Some(path) = audio_path(volume, dir, file) {
            fields.insert("Location".into(), path.to_string_lossy().into_owned());
            if let Some(ext) = path.extension() {
                fields.insert("Kind".into(), ext.to_string_lossy().to_ascii_uppercase());
            }
            match virtualdj::plain_file(&path, checked) {
                Ok(meta) => {
                    fields.insert("Size".into(), meta.len().to_string());
                }
                Err(_) => {
                    self.row.issue =
                        "Original file unavailable. Check the drive and refresh.".into()
                }
            }
        } else {
            self.row.issue = "Traktor entry needs a supported local audio file.".into();
        }
        interpret(&mut self.row);
        (key, self.row)
    }
}

fn audio_path(volume: &str, dir: &str, file: &str) -> Option<PathBuf> {
    if !dir.starts_with("/:") || !dir.ends_with("/:") || file.contains(['/', '\\', ':']) {
        return None;
    }
    let dir = dir.replace("/:", "/");
    let path =
        if volume.len() == 2 && volume.ends_with(':') && volume.as_bytes()[0].is_ascii_alphabetic()
        {
            PathBuf::from(format!("{volume}{dir}{file}").replace('/', "\\"))
        } else if !cfg!(windows) && matches!(volume, "" | "Macintosh HD" | "osx") {
            PathBuf::from(format!("{dir}{file}"))
        } else {
            return None;
        };
    (snapshot::safe_audio(&path) && virtualdj::local_path(&path)).then_some(path)
}

fn interpret(row: &mut Exported) {
    let duration = number(&row.fields, "TotalTime")
        .unwrap_or(86400.)
        .min(86400.);
    let mut used = HashSet::new();
    for mark in &row.markers {
        let Some(ms) = number(mark, "START") else {
            continue;
        };
        let mut start = ms / 1000.;
        let kind = get(mark, "TYPE");
        if kind == "4" {
            let Some(bpm) = number(mark, "GridBpm").or_else(|| number(&row.fields, "AverageBpm"))
            else {
                continue;
            };
            if start < 0. {
                start = start.rem_euclid(240. / bpm);
            }
            if start < duration {
                row.tempos.push(Fields::from([
                    ("Inizio".into(), start.to_string()),
                    ("Bpm".into(), bpm.to_string()),
                    ("Battito".into(), "1".into()),
                ]));
            }
        }
        if !(0.0..duration).contains(&start) {
            continue;
        }
        let slot = get(mark, "HOTCUE").parse::<usize>().ok().filter(|s| *s < 8);
        let kind = match kind {
            "0" => "cue",
            "1" => "fade in",
            "2" => "fade out",
            "3" => "load",
            "4" if slot.is_some() => "cue",
            "5" => "loop",
            _ => continue,
        };
        let at = (start * HZ).round() as u64;
        let end = if kind == "loop" {
            let Some(len) = number(mark, "LEN") else {
                continue;
            };
            let stop = start + len / 1000.;
            let frame = (stop * HZ).round() as u64;
            if stop > duration || frame <= at {
                continue;
            }
            Some(frame)
        } else {
            None
        };
        let key = match slot {
            Some(n) => format!("traktor-hot-{n}"),
            None => format!("traktor-{kind}-{at}-{}", end.unwrap_or_default()),
        };
        if used.insert(key.clone()) {
            let name = get(mark, "NAME").trim();
            row.cues.push(Cue {
                key,
                at,
                end,
                slot,
                kind: kind.into(),
                name: if name == "n.n." {
                    String::new()
                } else {
                    name.into()
                },
                art: None,
                ..Default::default()
            });
        }
    }
}
