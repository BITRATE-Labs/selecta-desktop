//! Map the documented data fields to the desktop's straight-grid model. A
//! changing tempo still places loops saved in beats.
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

/// Runs of equal beats as (start, seconds per beat). The text is a version
/// followed by `[start:beats,period]`. An unchanged period is left out.
fn runs(text: &str) -> Vec<(f64, f64)> {
    let mut period = None;
    text.split('[')
        .skip(1)
        .filter_map(|run| {
            let (start, rest) = run.split(']').next()?.split_once(':')?;
            if let Some(value) = rest.split(',').nth(1) {
                period = value.parse().ok().filter(|p| bpm(60.0 / p).is_some());
            }
            Some((start.parse().ok().filter(|n: &f64| n.is_finite())?, period?))
        })
        .collect()
}

/// Move by a number of beats across any tempo changes.
fn advance(mut at: f64, mut beats: f64, runs: &[(f64, f64)]) -> Option<f64> {
    let mut i = runs.partition_point(|r| r.0 <= at).saturating_sub(1);
    loop {
        let period = runs.get(i)?.1;
        let end = at + beats * period;
        match runs.get(i + 1) {
            Some(next) if next.0 < end => {
                beats -= (next.0 - at) / period;
                at = next.0;
                i += 1;
            }
            _ => return Some(end),
        }
    }
}

fn position(point: &Fields) -> Option<f64> {
    // A zero position may be elided. An explicit malformed position is invalid.
    if point.contains_key("Pos") {
        number(point, "Pos").filter(|v| (-86400.0..=86400.0).contains(v))
    } else {
        Some(0.0)
    }
}

fn cue(point: &Fields, runs: &[(f64, f64)], seconds: Option<f64>) -> Option<Cue> {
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
        // Explicit duration wins. Size counts beats.
        let stop = if point.contains_key("Seconds") {
            at + number(point, "Seconds")?
        } else {
            advance(at, number(point, "Size")?, runs)?
        };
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
    let slot = number.filter(|n| *n <= 16).map(|n| (n - 1) as usize);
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
        art: None,
        ..Default::default()
    })
}

/// Older libraries can store one or more beatgrid marks in place of a scanned phase.
fn anchor(point: &Fields, base: Option<f64>, seconds: Option<f64>) -> Option<Fields> {
    let mut start = position(point)?;
    // Beatgrid Bpm is a display tempo, unlike Scan and Tags.
    let rate = number(point, "Bpm").and_then(bpm).or(base);
    if start < 0.0 {
        start = start.rem_euclid(240.0 / rate?);
    }
    if seconds.is_some_and(|duration| start >= duration) {
        return None;
    }
    let mut anchor = Fields::from([
        ("Inizio".into(), start.to_string()),
        ("Battito".into(), "1".into()),
    ]);
    if let Some(rate) = rate {
        anchor.insert("Bpm".into(), rate.to_string());
    }
    Some(anchor)
}

fn locate(row: &mut Exported, path: &Path, checked: &mut HashSet<PathBuf>) {
    let fields = &mut row.fields;
    if !snapshot::safe_audio(path) || !local_path(path) {
        row.issue = "VirtualDJ entry needs a supported local audio file".into();
        return;
    }
    fields.insert("Location".into(), path.to_string_lossy().into_owned());
    put(fields, "Kind", &extension(path).to_ascii_uppercase());
    if !fields.contains_key("Name")
        && let Some(name) = path.file_stem()
    {
        put(fields, "Name", &name.to_string_lossy());
    }
    match plain_file(path, checked) {
        Err(_) => row.issue = "Original file is unavailable. Check the drive and refresh.".into(),
        Ok(m)
            if fields
                .get("Size")
                .is_some_and(|s| s != &m.len().to_string()) =>
        {
            row.issue = "File size differs from the VirtualDJ database. Check the edit.".into();
        }
        Ok(m) => {
            fields
                .entry("Size".into())
                .or_insert_with(|| m.len().to_string());
        }
    }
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

    fn metadata(&self, fields: &mut Fields) -> Option<f64> {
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
        if let Some(value) = color(get(&self.infos, "UserColor")) {
            fields.insert("Colour".into(), value);
        }
        if let Ok(count) = get(&self.infos, "PlayCount").parse::<u32>() {
            fields.insert("PlayCount".into(), count.to_string());
        }
        for (src, dest) in [("FirstSeen", "DateAdded"), ("LastPlay", "LastPlayed")] {
            if let Some(day) = get(&self.infos, src).parse().ok().and_then(local_day) {
                fields.insert(dest.into(), day);
            }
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
        seconds
    }

    fn grid(&self, row: &mut Exported, seconds: Option<f64>) -> Vec<(f64, f64)> {
        // The screen shows the scanned tempo. Tags can hold an older one.
        let base = period_rate(&self.scan).or_else(|| period_rate(&self.tags));
        // Current versions keep the first beat in Scan and leave an older
        // beatgrid mark behind. Rigid is the best steady tempo of a song
        // that varies.
        if let Some(rate) = number(&self.scan, "Rigid")
            .and_then(|p| bpm(60.0 / p))
            .or(base)
            && let Some(phase) = number(&self.scan, "Phase")
            && (0.0..=86400.).contains(&phase)
            && seconds.is_none_or(|duration| phase < duration)
        {
            row.tempos.push(Fields::from([
                ("Inizio".into(), phase.to_string()),
                ("Battito".into(), "1".into()),
                ("Bpm".into(), rate.to_string()),
            ]));
        } else {
            row.tempos.extend(
                self.points
                    .iter()
                    .filter(|p| get(p, "Type") == "beatgrid")
                    .filter_map(|p| anchor(p, base, seconds)),
            );
        }
        let rate = row.tempos.first().and_then(|p| number(p, "Bpm")).or(base);
        if let Some(rate) = rate {
            row.fields.insert("AverageBpm".into(), rate.to_string());
        }
        let mut tempo = runs(get(&self.scan, "BeatGrid"));
        if tempo.is_empty() {
            tempo = row
                .tempos
                .iter()
                .filter_map(|t| Some((number(t, "Inizio")?, 60.0 / number(t, "Bpm")?)))
                .collect();
        }
        if tempo.is_empty() {
            tempo.extend(rate.map(|r| (0.0, 60.0 / r)));
        }
        tempo.sort_by(|a, b| a.0.total_cmp(&b.0));
        tempo
    }

    pub(super) fn export(self, checked: &mut HashSet<PathBuf>) -> Exported {
        let mut row = Exported::default();
        let seconds = self.metadata(&mut row.fields);
        let path = Path::new(get(&self.attrs, "FilePath"));
        locate(&mut row, path, checked);
        let tempo = self.grid(&mut row, seconds);
        let mut used = HashSet::new();
        for p in &self.points {
            if let Some(mark) = cue(p, &tempo, seconds)
                && used.insert(mark.key.clone())
            {
                row.cues.push(mark);
            }
        }
        row.markers = self.points;
        row
    }
}
