//! djay Pro's playlist CSV columns are Title, Artist, Album, Time, BPM, Key, URL.
use super::*;
use sha2::{Digest, Sha256};
use std::io::Read;

pub(super) fn read(
    path: &Path,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<snapshot::Index> {
    const MAX: u64 = 64 * 1024 * 1024;
    let mut data = String::new();
    fs::File::open(path)?
        .take(MAX + 1)
        .read_to_string(&mut data)?;
    ensure!(
        data.len() <= MAX as usize && !data.contains('\0'),
        "Expected a UTF-8 djay playlist up to 64 MiB"
    );
    let mut input = data.trim_start_matches('\u{feff}').chars().peekable();
    let headers = row(&mut input)?;
    let columns = headers
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .collect::<Vec<_>>();
    ensure!(
        ["title", "artist", "url"]
            .iter()
            .all(|key| columns.iter().filter(|s| *s == key).count() == 1),
        "Choose a djay CSV with Title, Artist and URL columns"
    );
    let mut index = snapshot::Index::default();
    let mut list = List {
        name: path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        key: format!(
            "djay:list:{}",
            hex::encode(Sha256::digest(path.as_os_str().as_encoded_bytes()))
        ),
        ..Default::default()
    };
    while input.peek().is_some() {
        let fields = row(&mut input)?;
        if fields.iter().all(|value| value.trim().is_empty()) {
            continue;
        }
        ensure!(fields.len() == columns.len(), "Incomplete djay CSV row");
        if list.ids.len().is_multiple_of(256) {
            progress(0, 0)?;
        }
        ensure!(list.ids.len() < 500_000, "Too many djay playlist entries");
        let cell = |key: &str| {
            columns
                .iter()
                .position(|s| s == key)
                .map_or("", |i| fields[i].trim())
        };
        let url = cell("url");
        let digest = if url.is_empty() {
            Sha256::digest(serde_json::to_vec(&fields)?)
        } else {
            Sha256::digest(url.as_bytes())
        };
        let id = format!("djay:csv:{}", hex::encode(digest));
        index.items.entry(id.clone()).or_insert_with(|| {
            let mut song = Exported::default();
            for (key, label) in [
                ("title", "Name"),
                ("artist", "Artist"),
                ("album", "Album"),
                ("bpm", "AverageBpm"),
                ("key", "Tonality"),
            ] {
                if !cell(key).is_empty() {
                    song.fields.insert(label.into(), cell(key).into());
                }
            }
            if let Some(path) = location(url) {
                song.fields.insert("Location".into(), path);
            }
            if let Some(seconds) = seconds(cell("time")) {
                song.fields.insert("TotalTime".into(), seconds.to_string());
            }
            check_location(&mut song);
            song
        });
        list.ids.push(id);
    }
    index.lists.push(list);
    Ok(index)
}

fn seconds(raw: &str) -> Option<f64> {
    let mut time = 0.;
    for (i, part) in raw.split(':').enumerate() {
        let n = part.parse::<f64>().ok()?;
        if i > 2 || n < 0. || (i > 0 && n >= 60.) {
            return None;
        }
        time = time * 60. + n;
    }
    (time > 0. && time <= 86400.).then_some(time)
}

// Quoted cells can contain delimiters, newlines and doubled quotes.
fn row(input: &mut std::iter::Peekable<std::str::Chars<'_>>) -> Result<Vec<String>> {
    let mut fields = Vec::new();
    loop {
        ensure!(fields.len() < 128, "Too many djay CSV columns");
        let mut value = String::new();
        if input.next_if_eq(&'"').is_some() {
            loop {
                let ch = input.next().context("Unclosed djay CSV quote")?;
                if ch == '"' && input.next_if_eq(&'"').is_none() {
                    break;
                }
                value.push(ch);
            }
        } else {
            while input
                .peek()
                .is_some_and(|ch| !matches!(ch, ',' | '\r' | '\n' | '"'))
            {
                value.push(input.next().unwrap());
            }
        }
        ensure!(value.len() <= 65536, "Oversized djay CSV cell");
        fields.push(value);
        match input.next() {
            Some(',') => (),
            Some('\r') => {
                input.next_if_eq(&'\n');
                break;
            }
            Some('\n') | None => break,
            _ => bail!("Invalid djay CSV quote"),
        }
    }
    Ok(fields)
}
