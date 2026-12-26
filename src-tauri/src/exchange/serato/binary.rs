//! Length-bounded big-endian records for binary crates and legacy databases.
use super::*;
use std::{collections::hash_map::Entry, fs::File, io::Read};

fn record<'a>(input: &mut &'a [u8]) -> Result<(&'a [u8], &'a [u8])> {
    let (head, rest) = input
        .split_at_checked(8)
        .context("Incomplete Serato record")?;
    let size = u32::from_be_bytes(head[4..].try_into()?) as usize;
    let (body, tail) = rest
        .split_at_checked(size)
        .context("Serato record extends beyond its parent")?;
    *input = tail;
    Ok((&head[..4], body))
}

fn text(data: &[u8]) -> Result<String> {
    ensure!(
        data.len() <= 65_536 && data.len().is_multiple_of(2),
        "Invalid Serato text size"
    );
    let words = data
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(u16::from_be_bytes);
    let mut value = char::decode_utf16(words).collect::<Result<String, _>>()?;
    if value.ends_with('\0') {
        value.pop();
    }
    ensure!(!value.contains('\0'), "Invalid embedded NUL");
    Ok(value)
}

fn location(data: &[u8]) -> Result<String> {
    let path = text(data)?;
    ensure!(path.len() <= 32_768, "Serato path is too long");
    Ok(path)
}

/// Database fields that hold plain text.
fn label(tag: &[u8]) -> Option<&'static str> {
    Some(match tag {
        b"tsng" => "Name",
        b"tart" => "Artist",
        b"tbpm" => "AverageBpm",
        b"tkey" => "Tonality",
        b"talb" => "Album",
        b"tgen" => "Genre",
        // Not the composer. That is tcmp.
        b"tcom" => "Comments",
        b"tcmp" => "Composer",
        b"trmx" => "Remixer",
        b"tgrp" => "Grouping",
        b"tlbl" => "Label",
        b"ttyr" => "Year",
        b"tlen" => "TotalTime",
        _ => return None,
    })
}

/// "06:22.93" or "1:02:03" as seconds.
fn seconds(clock: &str) -> Option<String> {
    let mut total = 0.0;
    for part in clock.split(':') {
        total = total * 60.0 + part.parse::<f64>().ok().filter(|n| *n >= 0.0)?;
    }
    (total > 0.0).then(|| total.to_string())
}

fn clean(name: &str, value: String) -> Option<String> {
    match name {
        "AverageBpm" => value
            .parse::<f64>()
            .is_ok_and(|v| (30.0..=360.0).contains(&v))
            .then_some(value),
        "TotalTime" => seconds(&value),
        _ => (!value.trim().is_empty()).then_some(value),
    }
}

fn track(mut bytes: &[u8], legacy: bool) -> Result<(String, Fields)> {
    let mut path = None;
    let mut fields = Fields::new();
    let pointer = if legacy { b"pfil" } else { b"ptrk" };
    while !bytes.is_empty() {
        let (tag, field) = record(&mut bytes)?;
        if tag == pointer {
            ensure!(path.is_none(), "Ambiguous track path in Serato library");
            path = Some(location(field)?);
            continue;
        }
        if !legacy {
            continue;
        }
        // One unreadable tag costs that tag, not the library.
        let number = || Some(u32::from_be_bytes(field.try_into().ok()?));
        let value = match tag {
            b"uadd" => number()
                .and_then(|n| date(n.into()))
                .map(|v| ("DateAdded", v)),
            b"utpc" => number().map(|n| ("PlayCount", n.to_string())),
            b"utkn" => number()
                .filter(|n| *n > 0)
                .map(|n| ("TrackNumber", n.to_string())),
            b"ulbl" => number()
                .and_then(track_color)
                .map(|v| ("Colour", v.to_owned())),
            _ => label(tag).and_then(|name| Some((name, clean(name, text(field).ok()?)?))),
        };
        if let Some((name, value)) = value {
            fields.insert(name.to_owned(), value);
        }
    }
    Ok((path.unwrap_or_default(), fields))
}

fn place(library: &mut Collection, volume: usize, path: String, fields: Fields) -> Result<usize> {
    let path = if path.is_empty() {
        // A cloud-only row can lack any file field. Keep its occurrence
        // but never turn unknown bytes into a playback path.
        format!("unresolved:{}", library.rows.len())
    } else {
        path
    };
    library.track(volume, path, fields)
}

fn load(input: &files::Input) -> Result<Vec<u8>> {
    let max = match input.kind {
        files::Kind::Legacy => 512 << 20,
        files::Kind::Order => 4 << 20,
        _ => 64 << 20,
    };
    let file = File::open(&input.path)?;
    ensure!(file.metadata()?.len() <= max, "Serato source is too large");
    let mut data = Vec::new();
    file.take(max + 1).read_to_end(&mut data)?;
    ensure!(data.len() as u64 <= max, "Serato source grew while reading");
    Ok(data)
}

/// The records after a file's header, which must name the expected kind.
fn body<'a>(mut bytes: &'a [u8], suffix: &str) -> Result<&'a [u8]> {
    let (first, value) = record(&mut bytes)?;
    let version = text(value)?;
    ensure!(
        first == b"vrsn" && version.contains("Serato") && version.ends_with(suffix),
        "Unsupported Serato file header"
    );
    Ok(bytes)
}

fn crate_rows(data: &[u8]) -> Result<Vec<String>> {
    let mut bytes = body(data, "Crate")?;
    let mut rows = Vec::new();
    while !bytes.is_empty() {
        let (tag, payload) = record(&mut bytes)?;
        ensure!(tag != b"vrsn", "Unexpected second Serato header");
        if tag == b"otrk" {
            ensure!(rows.len() < MAX_REFS, "Too many crate entries");
            rows.push(track(payload, false)?.0);
        }
    }
    Ok(rows)
}

/// Serato writes one `[crate]Name` line per crate in big-endian UTF-16.
/// Names nest with %% and, for a smart crate, with ≫≫.
fn order(data: &[u8], library: &mut Collection) {
    let words = data
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(u16::from_be_bytes);
    let lines: String = char::decode_utf16(words)
        .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect();
    for line in lines.lines().take(MAX_LISTS) {
        if let Some(name) = line.strip_prefix("[crate]") {
            let next = library.pref.len() as i64;
            library.pref.entry(name.to_owned()).or_insert(next);
        }
    }
}

/// The path of a crate from its file name, with each level's place.
fn steps(name: &str, smart: bool, library: &Collection) -> Vec<Step> {
    let mark = if smart { "≫≫" } else { "%%" };
    let parts: Vec<_> = name.split(mark).collect();
    (1..=parts.len())
        .map(|depth| {
            let here = &parts[..depth];
            let leaf = depth == parts.len();
            let ranks = [mark, "%%", "≫≫"];
            let mut identity = here.join("\0");
            let mut name = here[depth - 1].to_owned();
            if smart && leaf {
                identity.push_str("\0smart\0");
                name.push_str(SMART);
            }
            Step {
                identity,
                name,
                order: ranks
                    .iter()
                    .find_map(|mark| library.pref.get(&here.join(mark)).copied()),
            }
        })
        .collect()
}

fn database(
    data: &[u8],
    mut progress: impl FnMut() -> Result<()>,
) -> Result<Vec<(String, Fields)>> {
    let mut bytes = body(data, "Database")?;
    let mut songs = Vec::new();
    let mut records = 0;
    while !bytes.is_empty() {
        let (tag, payload) = record(&mut bytes)?;
        records += 1;
        if records % 512 == 0 {
            progress()?;
        }
        ensure!(tag != b"vrsn", "Unexpected second Serato header");
        if tag == b"otrk" {
            ensure!(songs.len() < MAX_ROWS, "Too many tracks in this library");
            songs.push(track(payload, true)?);
        }
    }
    Ok(songs)
}

pub(super) fn read(
    input: &files::Input,
    library: &mut Collection,
    progress: &mut Progress<'_>,
) -> Result<()> {
    let volume = library.volume(Some(&input.volume));
    if matches!(input.kind, files::Kind::Order) {
        // Without it the crates still come over, by name.
        match load(input) {
            Ok(data) => order(&data, library),
            Err(_) => library.skipped += 1,
        }
        return Ok(());
    }
    if matches!(input.kind, files::Kind::Legacy) {
        let mut cancelled = false;
        let songs = load(input)
            .and_then(|data| database(&data, || progress(0, 0).inspect_err(|_| cancelled = true)));
        match songs {
            Ok(songs) => {
                for (path, fields) in songs {
                    place(library, volume, path, fields)?;
                }
            }
            Err(_) if input.lenient && !cancelled => library.unread.push(input.volume.clone()),
            Err(error) => return Err(error),
        }
        return Ok(());
    }
    let smart = matches!(input.kind, files::Kind::Smart);
    let name = input
        .path
        .file_stem()
        .and_then(|n| n.to_str())
        .context("Unreadable crate name")?;
    let steps = steps(name, smart, library);
    let mut damaged = false;
    let paths = match load(input).and_then(|data| crate_rows(&data)) {
        Ok(paths) => paths,
        // One damaged crate must not hide the rest of the library.
        Err(_) if input.lenient => {
            damaged = true;
            Vec::new()
        }
        Err(error) => return Err(error),
    };
    let rows = paths
        .into_iter()
        .map(|path| place(library, volume, path, Fields::new()))
        .collect::<Result<_>>()?;
    library.insert(steps, rows, damaged)
}

/// One evening's history up to Serato 3. A later record with the same number
/// replaces an earlier one, and a song only loaded was not played.
pub(super) fn session(input: &files::Input, library: &mut Collection) -> Result<()> {
    let file = input.path.file_stem().unwrap_or_default().to_string_lossy();
    let Ok(entries) = load(input).and_then(|data| plays(&data)) else {
        library.skipped += 1;
        library.lost.push(set(&file));
        return Ok(());
    };
    let start = entries
        .iter()
        .map(|e| e.start)
        .find(|n| *n > 0)
        .unwrap_or(0);
    let mut rows = Vec::new();
    for entry in entries.into_iter().filter(|e| e.played) {
        // The history has whole paths, unlike the rest of the library.
        let path = entry.path.replace('\\', "/");
        let (volume, path) = match path.split_once(":/") {
            Some((letter, rest)) if letter.len() == 1 => (
                library.volume(Some(Path::new(&format!("{letter}:\\")))),
                rest.to_owned(),
            ),
            _ => (
                library.volume(Some(&input.volume)),
                path.trim_start_matches('/').to_owned(),
            ),
        };
        if !path.is_empty() {
            rows.push(library.track(volume, path, entry.fields)?);
        }
    }
    library.session(&file, session_name(start, ""), start, rows)
}

struct Play {
    number: u32,
    path: String,
    start: i64,
    played: bool,
    fields: Fields,
}

fn plays(data: &[u8]) -> Result<Vec<Play>> {
    let mut bytes = data;
    let mut plays: Vec<Play> = Vec::new();
    let mut seen = HashMap::new();
    while !bytes.is_empty() {
        let (tag, mut entry) = record(&mut bytes)?;
        if tag != b"oent" {
            continue;
        }
        let (tag, mut fields) = record(&mut entry)?;
        if tag != b"adat" {
            continue;
        }
        ensure!(plays.len() < MAX_ROWS, "Too many played songs");
        let mut play = Play {
            number: 0,
            path: String::new(),
            start: 0,
            played: false,
            fields: Fields::new(),
        };
        while !fields.is_empty() {
            let (tag, value) = record(&mut fields)?;
            let number = || value.try_into().map(u32::from_be_bytes).unwrap_or(0);
            let label = match u32::from_be_bytes(tag.try_into()?) {
                1 => {
                    play.number = number();
                    continue;
                }
                2 => {
                    play.path = location(value)?;
                    continue;
                }
                28 => {
                    play.start = number().into();
                    continue;
                }
                50 => {
                    play.played = value.iter().any(|b| *b != 0);
                    continue;
                }
                6 => "Name",
                7 => "Artist",
                8 => "Album",
                9 => "Genre",
                51 => "Tonality",
                _ => continue,
            };
            if let Some(value) = text(value).ok().and_then(|v| clean(label, v)) {
                play.fields.insert(label.into(), value);
            }
        }
        if play.number == 0 {
            plays.push(play);
            continue;
        }
        match seen.entry(play.number) {
            Entry::Occupied(earlier) => plays[*earlier.get()] = play,
            Entry::Vacant(first) => {
                first.insert(plays.len());
                plays.push(play);
            }
        }
    }
    Ok(plays)
}
