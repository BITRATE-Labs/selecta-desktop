//! Length-bounded big-endian records for binary crates and legacy databases.
use super::*;
use std::{fs::File, io::Read};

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

fn label(tag: &[u8]) -> Option<&'static str> {
    Some(match tag {
        b"tsng" => "Name",
        b"tart" => "Artist",
        b"tbpm" => "AverageBpm",
        b"tkey" => "Tonality",
        b"talb" => "Album",
        b"tgen" => "Genre",
        b"tcmt" => "Comments",
        b"tcom" => "Composer",
        b"tgrp" => "Grouping",
        b"tlbl" => "Label",
        _ => return None,
    })
}

fn track(mut bytes: &[u8], library: &mut Collection, legacy: bool) -> Result<usize> {
    let mut path = None;
    let mut fields = Fields::new();
    let pointer = if legacy { b"pfil" } else { b"ptrk" };
    while !bytes.is_empty() {
        let (tag, field) = record(&mut bytes)?;
        if tag == pointer {
            ensure!(path.is_none(), "Ambiguous track path in Serato library");
            path = Some(text(field)?);
        } else if legacy && let Some(name) = label(tag) {
            let value = text(field)?;
            if !value.trim().is_empty()
                && (name != "AverageBpm"
                    || value
                        .parse::<f64>()
                        .is_ok_and(|v| (30.0..=360.0).contains(&v)))
            {
                fields.insert(name.to_owned(), value);
            }
        }
    }
    let locator = path.unwrap_or_default();
    if locator.is_empty() {
        // A cloud-only row can lack any file field. Keep its occurrence
        // but never turn unknown bytes into a playback path.
        let key = format!("unresolved:{}", library.rows.len());
        return library.track(key, fields);
    }
    library.track(locator, fields)
}

pub(super) fn read(
    input: &files::Input,
    library: &mut Collection,
    progress: &mut Progress<'_>,
) -> Result<()> {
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
    if matches!(input.kind, files::Kind::Order) {
        // Only exact UTF-8 crate names in a text preference are recognized.
        // Missing names and opaque preference formats sort by sibling name.
        if let Ok(s) = std::str::from_utf8(&data) {
            for (i, line) in s
                .trim_start_matches('\u{feff}')
                .lines()
                .take(MAX_LISTS)
                .enumerate()
            {
                let name = line.strip_prefix("crate:").unwrap_or(line);
                if !name.is_empty() && !name.contains('\0') {
                    library.pref.entry(name.to_owned()).or_insert(i as i64);
                }
            }
        }
        return Ok(());
    }
    let legacy = matches!(input.kind, files::Kind::Legacy);
    let mut bytes = data.as_slice();
    let (first, value) = record(&mut bytes)?;
    let version = text(value)?;
    let suffix = if legacy { "Database" } else { "Crate" };
    ensure!(
        first == b"vrsn" && version.contains("Serato") && version.ends_with(suffix),
        "Unsupported Serato file header"
    );
    let mut rows = Vec::new();
    let mut records = 0;
    while !bytes.is_empty() {
        let (tag, payload) = record(&mut bytes)?;
        records += 1;
        if records % 512 == 0 {
            progress(0, 0)?;
        }
        ensure!(tag != b"vrsn", "Unexpected second Serato header");
        if tag == b"otrk" {
            let index = track(payload, library, legacy)?;
            if !legacy {
                ensure!(
                    library.refs + rows.len() < MAX_REFS,
                    "Too many crate entries"
                );
                rows.push(index);
            }
        }
    }
    if !legacy {
        let path: Vec<_> = input
            .path
            .file_stem()
            .and_then(|n| n.to_str())
            .context("Unreadable crate name")?
            .split("%%")
            .map(str::to_owned)
            .collect();
        library.insert(&path, rows, None, None)?;
        library.order(&path);
    }
    Ok(())
}
