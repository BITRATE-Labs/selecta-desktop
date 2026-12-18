//! Map the documented data fields to the desktop's straight-grid model.
use super::*;

#[derive(Default)]
pub(super) struct Raw {
    pub attrs: Fields,
    pub tags: Fields,
    pub infos: Fields,
    pub scan: Fields,
    pub comment: String,
    pub(super) points: Vec<Fields>,
}

fn put(fields: &mut Fields, key: &str, value: &str) {
    let value = value.trim();
    if !value.is_empty() {
        fields.insert(key.to_owned(), value.to_owned());
    }
}

fn bpm(rate: f64) -> Option<f64> {
    (30.0..=360.0).contains(&rate).then_some(rate)
}

fn period_rate(fields: &Fields) -> Option<f64> {
    bpm(60.0 / number(fields, "Bpm")?)
}

fn position(point: &Fields) -> Option<f64> {
    // A zero position may be elided. An explicit malformed position is invalid.
    if point.contains_key("Pos") {
        number(point, "Pos").filter(|v| (-86400.0..=86400.0).contains(v))
    } else {
        Some(0.0)
    }
}

fn cue(point: &Fields, rate: Option<f64>, seconds: Option<f64>) -> Option<Cue> {
    let at = position(point)?;
    if at < 0.0 || seconds.is_some_and(|n| at >= n) {
        return None;
    }
    let kind = match get(point, "Type") {
        "cue" | "" => "cue",
        "loop" => "loop",
        _ => return None,
    };
    let end = if kind == "loop" {
        // Explicit duration wins. Only derive Size on a known straight grid.
        let length = if point.contains_key("Seconds") {
            number(point, "Seconds")?
        } else {
            number(point, "Size")? * 60.0 / rate?
        };
        let stop = at + length;
        if !(at..=86400.0).contains(&stop) || seconds.is_some_and(|n| stop > n) {
            return None;
        }
        Some((stop * HZ).round() as u64)
    } else {
        None
    };
    let at = (at * HZ).round() as u64;
    if end.is_some_and(|n| n <= at) {
        return None;
    }
    // Slot is the saved-loop bank. Only Num denotes a hot cue pad.
    let number = get(point, "Num").parse::<u32>().ok().filter(|n| *n > 0);
    let slot = number.filter(|n| *n <= 8).map(|n| (n - 1) as usize);
    let key = match number {
        Some(n) => format!("vdj-hot-{n}"),
        None => format!("vdj-{kind}-{at}-{}", end.unwrap_or_default()),
    };
    Some(Cue {
        key,
        name: get(point, "Name").trim().into(),
        at,
        end,
        slot,
        kind: kind.into(),
    })
}

impl Raw {
    pub(super) fn point(&mut self, mut attrs: Fields) -> Result<()> {
        match get(&attrs, "Type") {
            "beatgrid" | "cue" | "loop" => (),
            "" if attrs.contains_key("Num") => (),
            _ => return Ok(()),
        }
        ensure!(
            self.points.len() < 4096,
            "Too many VirtualDJ marks on one track"
        );
        attrs.retain(|k, _| {
            matches!(
                k.as_str(),
                "Type" | "Name" | "Num" | "Slot" | "Pos" | "Seconds" | "Size" | "Color" | "Bpm"
            )
        });
        self.points.push(attrs);
        Ok(())
    }

    pub(super) fn export(self, checked: &mut HashSet<PathBuf>) -> Exported {
        let mut row = Exported::default();
        let fields = &mut row.fields;
        let path = Path::new(get(&self.attrs, "FilePath"));
        for (src, dest) in [
            ("Author", "Artist"),
            ("Title", "Name"),
            ("Key", "Tonality"),
            ("Year", "Year"),
            ("Genre", "Genre"),
            ("Album", "Album"),
            ("Composer", "Composer"),
            ("Label", "Label"),
            ("TrackNumber", "TrackNumber"),
            ("Remix", "Mix"),
            ("Stars", "Rating"),
            ("Remixer", "Remixer"),
            ("Grouping", "Grouping"),
        ] {
            put(fields, dest, get(&self.tags, src));
        }
        if !fields.contains_key("Tonality") {
            put(fields, "Tonality", get(&self.scan, "Key"));
        }
        put(fields, "Comments", &self.comment);
        put(fields, "BitRate", get(&self.infos, "Bitrate"));
        if let Ok(count) = get(&self.infos, "PlayCount").parse::<u32>() {
            fields.insert("PlayCount".into(), count.to_string());
        }
        let seconds = number(&self.infos, "SongLength").filter(|n| *n > 0.0);
        if let Some(n) = seconds {
            fields.insert("TotalTime".into(), n.to_string());
        }
        if let Ok(size) = get(&self.attrs, "FileSize").parse::<u64>()
            && size != 0
        {
            fields.insert("Size".into(), size.to_string());
        }
        if !snapshot::safe_audio(path) || !local_path(path) {
            row.issue = "VirtualDJ entry needs a supported local audio file".into();
        } else {
            fields.insert("Location".into(), path.to_string_lossy().into_owned());
            put(fields, "Kind", &extension(path).to_ascii_uppercase());
            if !fields.contains_key("Name")
                && let Some(name) = path.file_stem()
            {
                put(fields, "Name", &name.to_string_lossy());
            }
            match plain_file(path, checked) {
                Err(_) => {
                    row.issue = "Original file is unavailable. Check the drive and refresh.".into()
                }
                Ok(m)
                    if fields
                        .get("Size")
                        .is_some_and(|s| s != &m.len().to_string()) =>
                {
                    row.issue =
                        "File size differs from the VirtualDJ database. Check the edit.".into();
                }
                Ok(m) => {
                    fields
                        .entry("Size".into())
                        .or_insert_with(|| m.len().to_string());
                }
            }
        }
        let base = period_rate(&self.tags).or_else(|| period_rate(&self.scan));
        for p in self.points.iter().filter(|p| get(p, "Type") == "beatgrid") {
            let Some(mut start) = position(p) else {
                continue;
            };
            // Beatgrid Bpm is a display tempo, unlike Scan and Tags.
            let rate = number(p, "Bpm").and_then(bpm).or(base);
            if start < 0.0 {
                let Some(rate) = rate else { continue };
                start = start.rem_euclid(240.0 / rate);
            }
            if seconds.is_some_and(|duration| start >= duration) {
                continue;
            }
            let mut anchor = Fields::from([
                ("Inizio".into(), start.to_string()),
                ("Battito".into(), "1".into()),
            ]);
            if let Some(rate) = rate {
                anchor.insert("Bpm".into(), rate.to_string());
            }
            row.tempos.push(anchor);
        }
        // Current databases can carry the steady-grid downbeat in Scan.
        // An explicit beatgrid POI takes precedence over the scan.
        if row.tempos.is_empty()
            && !self.scan.contains_key("BeatGrid")
            && let Some(rate) = base
            && let Some(phase) = number(&self.scan, "Phase")
            && (0.0..=86400.).contains(&phase)
            && seconds.is_none_or(|duration| phase < duration)
        {
            row.tempos.push(Fields::from([
                ("Inizio".into(), phase.to_string()),
                ("Battito".into(), "1".into()),
                ("Bpm".into(), rate.to_string()),
            ]));
        }
        let rate = row.tempos.first().and_then(|p| number(p, "Bpm")).or(base);
        if let Some(rate) = rate {
            fields.insert("AverageBpm".into(), rate.to_string());
        }
        let straight =
            rate.filter(|_| row.tempos.len() <= 1 && !self.scan.contains_key("BeatGrid"));
        let mut used = HashSet::new();
        for p in &self.points {
            if let Some(mark) = cue(p, straight, seconds)
                && used.insert(mark.key.clone())
            {
                row.cues.push(mark);
            }
        }
        row.markers = self.points;
        row
    }
}
