//! Read-only VirtualDJ 8+ data. Hosts supply bytes and decide which songs match
//! local audio. Paths from a list never authorize opening a file.
mod song;
use crate::catalog::Cue;
use anyhow::{Context, Result, bail, ensure};
use quick_xml::{
    Reader, XmlVersion,
    events::{BytesStart, Event},
};
use selecta_engine::HZ;
pub use song::Raw;
use std::{
    collections::{BTreeMap, HashSet},
    io::{BufReader, Read},
};

pub type Fields = BTreeMap<String, String>;

pub const DATABASE: &str = "VirtualDJ_Database";
pub const LIST: &str = "VirtualFolder";
pub const MAX_DATABASE: u64 = 512 * 1024 * 1024;
pub const MAX_LIST: u64 = 32 * 1024 * 1024;

/// Only a host can turn one of these descriptions into a playable track.
#[derive(Default)]
pub struct Track {
    pub fields: Fields,
    pub tempos: Vec<Fields>,
    pub cues: Vec<Cue>,
    pub markers: Vec<Fields>,
}

fn fields(node: &BytesStart<'_>) -> Result<Fields> {
    let mut map = Fields::new();
    for a in node.attributes() {
        let a = a?;
        map.insert(
            a.key.as_ref().to_owned(),
            a.normalized_value(XmlVersion::Implicit1_0)?.into_owned(),
        );
    }
    Ok(map)
}
fn get<'a>(m: &'a Fields, k: &str) -> &'a str {
    m.get(k).map_or("", String::as_str)
}
fn number(m: &Fields, key: &str) -> Option<f64> {
    get(m, key).parse::<f64>().ok().filter(|v| v.is_finite())
}

// Reports the root attributes. Song callbacks run at the closing tag so a
// large database does not retain a second copy of every track's XML.
pub fn xml(
    source: impl Read,
    expected: &str,
    mut emit: impl FnMut(Raw) -> Result<()>,
) -> Result<Option<Fields>> {
    let limit = if expected == DATABASE {
        MAX_DATABASE
    } else {
        MAX_LIST
    };
    let mut reader = Reader::from_reader(BufReader::new(source.take(limit + 1)));
    let mut buf = Vec::new();
    let mut root = None;
    let mut depth = 0_usize;
    let mut row = None::<Raw>;
    let mut comment = false;
    let row_name = if expected == DATABASE { "Song" } else { "song" };
    loop {
        let event = reader.read_event_into(&mut buf)?;
        ensure!(
            reader.buffer_position() <= limit,
            "VirtualDJ file grew during import"
        );
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let key = tag.name();
                let name = key.as_ref();
                ensure!(depth < 32, "VirtualDJ XML is too deeply nested");
                if depth == 0 {
                    ensure!(root.is_none(), "Multiple XML roots");
                    // Filters, favorite folders and other live views.
                    if expected == LIST && name != LIST && name.ends_with("Folder") {
                        return Ok(None);
                    }
                    ensure!(name == expected, "Expected VirtualDJ {expected} XML");
                    let attributes = fields(tag)?;
                    // Earlier databases use different time units and element
                    // names. Do not present an incomplete conversion as a link.
                    if expected == DATABASE
                        && let Some(major) = get(&attributes, "Version")
                            .split('.')
                            .next()
                            .and_then(|v| v.parse::<u32>().ok())
                    {
                        ensure!(
                            major >= 8,
                            "Open this database in VirtualDJ 8 or later, then choose its database.xml."
                        );
                    }
                    root = Some(attributes);
                } else if depth == 1 && name == row_name {
                    row = Some(Raw {
                        attrs: fields(tag)?,
                        ..Default::default()
                    });
                    if empty {
                        emit(row.take().unwrap())?;
                    }
                } else if depth == 2
                    && expected == DATABASE
                    && let Some(song) = &mut row
                {
                    match name {
                        "Tags" => song.tags = fields(tag)?,
                        "Infos" => song.infos = fields(tag)?,
                        "Scan" => song.scan = fields(tag)?,
                        "Poi" => song.point(fields(tag)?)?,
                        "Comment" => comment = !empty,
                        _ => (),
                    }
                }
                if !empty {
                    depth += 1;
                }
            }
            Event::End(_) => {
                depth = depth.checked_sub(1).context("Unbalanced VirtualDJ XML")?;
                if depth == 2 {
                    comment = false;
                } else if depth == 1
                    && let Some(song) = row.take()
                {
                    emit(song)?;
                }
            }
            Event::DocType(_) => bail!("VirtualDJ XML cannot have a document type"),
            Event::CData(_) | Event::GeneralRef(_) if depth == 0 => {
                bail!("Unexpected data outside VirtualDJ XML")
            }
            Event::Text(ref text) if depth == 0 => {
                ensure!(
                    text.xml10_content().trim().is_empty(),
                    "Unexpected text outside VirtualDJ XML"
                );
            }
            Event::Eof => break,
            _ if comment && depth == 3 => {
                let text = &mut row.as_mut().context("Missing song")?.comment;
                match event {
                    Event::Text(s) => text.push_str(&s.xml10_content()),
                    Event::CData(s) => text.push_str(&s.xml10_content()),
                    Event::GeneralRef(s) => {
                        let reference = format!("&{};", s.xml10_content());
                        text.push_str(&quick_xml::escape::unescape(&reference)?);
                    }
                    _ => (),
                }
            }
            _ => (),
        }
        buf.clear();
    }
    ensure!(
        root.is_some() && depth == 0,
        "Incomplete VirtualDJ XML. Refresh after saving."
    );
    Ok(root)
}

// Partial or colliding indices cannot justify reordering a saved list.
pub fn sort(rows: &mut [Fields]) {
    let mut seen = HashSet::new();
    if rows
        .iter()
        .all(|r| get(r, "idx").parse::<u32>().is_ok_and(|n| seen.insert(n)))
    {
        rows.sort_by_cached_key(|r| get(r, "idx").parse::<u32>().ok());
    }
}

/// A playlist can name streaming or network items too. Never reinterpret
/// one as a moved local track merely because a file name and size agree.
pub fn local_reference(path: &str) -> bool {
    let path = path.trim();
    !path.is_empty()
        && !path.starts_with("//")
        && !path.starts_with(r"\\")
        && !path.chars().any(char::is_control)
        && !path.contains(['*', '?', '"', '<', '>', '|'])
        && match path.split_once(':') {
            None => true,
            Some((scheme, tail)) => {
                scheme.len() == 1
                    && scheme.as_bytes()[0].is_ascii_alphabetic()
                    && tail.starts_with(['/', '\\'])
                    && !tail.contains(':')
            }
        }
}

/// A legacy #EXTVDJ line carries cached descriptions and the original size.
/// Ignore arbitrary extensions. Artist and title alone never prove a match.
fn attributes(text: &str) -> Fields {
    let mut info = Fields::new();
    for (key, field) in [
        ("filesize", "size"),
        ("artist", "artist"),
        ("title", "title"),
        ("remix", "remix"),
        ("songlength", "songlength"),
        ("bpm", "bpm"),
        ("key", "key"),
    ] {
        let Some((_, rest)) = text.split_once(&format!("<{key}>")) else {
            continue;
        };
        let Some((value, _)) = rest.split_once(&format!("</{key}>")) else {
            continue;
        };
        let value = value.trim();
        if !value.is_empty() {
            info.insert(
                field.into(),
                quick_xml::escape::unescape(value)
                    .map_or_else(|_| value.to_owned(), |s| s.into_owned()),
            );
        }
    }
    info
}

fn m3u(source: impl Read) -> Result<Vec<Fields>> {
    let mut data = Vec::new();
    source.take(MAX_LIST + 1).read_to_end(&mut data)?;
    ensure!(data.len() as u64 <= MAX_LIST, "Playlist grew during import");
    // Before UTF-8, M3U on Windows usually used Windows-1252.
    let text = String::from_utf8(data).unwrap_or_else(|err| {
        const SPECIAL: [char; 32] = [
            '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž',
            '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–', '\u{2014}', '˜', '™', 'š', '›', 'œ',
            '\u{9d}', 'ž', 'Ÿ',
        ];
        err.as_bytes()
            .iter()
            .map(|&b| match b {
                128..=159 => SPECIAL[(b - 128) as usize],
                _ => b as char,
            })
            .collect()
    });
    ensure!(
        !text.contains('\0'),
        "Choose a plain text VirtualDJ playlist"
    );
    let mut rows = Vec::new();
    let mut info = Fields::new();
    for line in text.trim_start_matches('\u{feff}').lines().map(str::trim) {
        if let Some(ext) = line.strip_prefix("#EXTVDJ:") {
            info = attributes(ext);
        } else if !line.is_empty() && !line.starts_with('#') {
            info.insert("path".into(), line.into());
            rows.push(std::mem::take(&mut info));
        }
    }
    Ok(rows)
}

/// A dynamic list whose filters only VirtualDJ can run returns None.
pub fn list(source: impl Read, is_m3u: bool) -> Result<Option<Vec<Fields>>> {
    if is_m3u {
        return m3u(source).map(Some);
    }
    let mut rows = Vec::new();
    let Some(root) = xml(source, LIST, |raw| {
        rows.push(raw.attrs);
        Ok(())
    })?
    else {
        return Ok(None);
    };
    if get(&root, "ordered").eq_ignore_ascii_case("no") {
        for row in &mut rows {
            row.remove("idx");
        }
    }
    sort(&mut rows);
    Ok(Some(rows))
}
