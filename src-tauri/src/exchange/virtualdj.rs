//! Read-only VirtualDJ 8 database and saved-list adapter.
//! A playlist can reference a database row, never authorize another file.
mod song;
#[cfg(test)]
mod tests;

use super::{snapshot::Index, *};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, io::Read};

const DATABASE: &str = "VirtualDJ_Database";
const LIST: &str = "VirtualFolder";
const MAX_DATABASE: u64 = 512 * 1024 * 1024;
const MAX_LIST: u64 = 32 * 1024 * 1024;

fn hash(value: &str) -> String {
    hex::encode(Sha256::digest(value.as_bytes()))
}

fn comparison_key(path: &str) -> String {
    if cfg!(windows) {
        path.replace('/', "\\").to_ascii_lowercase()
    } else {
        path.to_owned()
    }
}

fn id(path: &str) -> String {
    format!("vdj:{}", hash(&comparison_key(path)))
}

fn extension(file: &Path) -> String {
    file.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

// Reject network drives, device names, streams, redirects and placeholders
// before opening a source or treating a database location as playable.
#[cfg(windows)]
pub(crate) fn local_path(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return false;
    };
    if !path.is_absolute()
        || path.components().any(|c| match c {
            Component::ParentDir => true,
            Component::Normal(name) => {
                let name = name.to_string_lossy();
                let base = name
                    .split('.')
                    .next()
                    .unwrap_or_default()
                    .trim_end()
                    .to_ascii_uppercase();
                name.contains([':', '*', '?', '"', '|', '<', '>'])
                    || name.ends_with([' ', '.'])
                    || name.chars().any(char::is_control)
                    || matches!(
                        base.as_str(),
                        "AUX" | "CON" | "NUL" | "PRN" | "CONIN$" | "CONOUT$"
                    )
                    || ["COM", "LPT"].iter().any(|prefix| {
                        base.strip_prefix(prefix)
                            .is_some_and(|n| n.chars().count() == 1 && "123456789¹²³".contains(n))
                    })
            }
            _ => false,
        })
    {
        return false;
    }
    let drive = [u16::from(letter), 58, 92, 0];
    // SAFETY: drive is a NUL-terminated local drive root.
    matches!(unsafe { GetDriveTypeW(drive.as_ptr()) }, 2 | 3 | 6)
}

#[cfg(not(windows))]
pub(crate) fn local_path(path: &Path) -> bool {
    path.is_absolute()
        && !path.as_os_str().to_string_lossy().starts_with("//")
        && !path
            .components()
            .any(|part| part == std::path::Component::ParentDir)
}

fn ordinary(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
            FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_ATTRIBUTE_REPARSE_POINT,
        };
        m.file_attributes()
            & (FILE_ATTRIBUTE_OFFLINE
                | FILE_ATTRIBUTE_REPARSE_POINT
                | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
                | FILE_ATTRIBUTE_RECALL_ON_OPEN)
            == 0
    }
    #[cfg(not(windows))]
    {
        !m.is_symlink()
    }
}

pub(crate) fn plain_file(path: &Path, checked: &mut HashSet<PathBuf>) -> Result<fs::Metadata> {
    for dir in path
        .ancestors()
        .skip(1)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
    {
        if !checked.contains(dir) {
            let m = dir.symlink_metadata()?;
            ensure!(
                ordinary(&m) && m.is_dir(),
                "Choose a local folder without links"
            );
            checked.insert(dir.to_owned());
        }
    }
    let m = path.symlink_metadata()?;
    ensure!(
        ordinary(&m) && m.is_file(),
        "Choose a local file without links"
    );
    Ok(m)
}

fn collect(dir: &Path, depth: usize, modern: bool, files: &mut Vec<PathBuf>) -> Result<()> {
    ensure!(depth <= 32, "VirtualDJ lists are too deeply nested");
    let m = match dir.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        result => result?,
    };
    if !m.is_dir() || !ordinary(&m) {
        return Ok(());
    }
    for child in fs::read_dir(dir)? {
        let file = child?.path();
        let m = file.symlink_metadata()?;
        if !ordinary(&m) {
            continue;
        }
        if m.is_dir() {
            collect(&file, depth + 1, modern, files)?;
        } else if m.is_file()
            && match extension(&file).as_str() {
                "vdjfolder" | "xml" => modern,
                "m3u" | "m3u8" => !modern,
                _ => false,
            }
        {
            ensure!(
                files.len() < 25_000 && m.len() <= MAX_LIST,
                "VirtualDJ lists exceed the import limit"
            );
            files.push(file);
        }
    }
    Ok(())
}

fn inventory(db: &Path) -> Result<(String, Vec<PathBuf>)> {
    ensure!(
        extension(db) == "xml" && local_path(db),
        "Choose a local VirtualDJ database.xml"
    );
    let meta = plain_file(db, &mut HashSet::new())?;
    ensure!(
        meta.len() <= MAX_DATABASE,
        "VirtualDJ database exceeds 512 MiB"
    );
    let home = db.parent().context("Choose a VirtualDJ library")?;
    let mut lists = Vec::new();
    for root in ["MyLists", "My Lists", "Playlists"] {
        collect(&home.join(root), 0, root != "Playlists", &mut lists)?;
        if !lists.is_empty() {
            break;
        }
    }
    lists.sort();
    let mut digest = Sha256::new();
    digest.update(b"virtualdj-library-1\0");
    for source in std::iter::once(db).chain(lists.iter().map(PathBuf::as_path)) {
        digest.update(source.as_os_str().as_encoded_bytes());
        digest.update([0]);
        digest.update(stamp(source)?);
        digest.update([0]);
    }
    Ok((hex::encode(digest.finalize()), lists))
}

pub fn fingerprint(db: &Path) -> Result<String> {
    Ok(inventory(db)?.0)
}

// Reports the root attributes. Song callbacks run at the closing tag so a
// large database does not retain a second copy of every track's XML.
fn xml(
    file: &Path,
    expected: &str,
    mut emit: impl FnMut(song::Raw) -> Result<()>,
) -> Result<Option<Fields>> {
    let limit = if expected == DATABASE {
        MAX_DATABASE
    } else {
        MAX_LIST
    };
    let mut reader = Reader::from_reader(BufReader::new(fs::File::open(file)?.take(limit + 1)));
    let mut buf = Vec::new();
    let mut root = None;
    let mut depth = 0_usize;
    let mut row = None::<song::Raw>;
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
                    if expected == LIST && name == "FilterFolder" {
                        return Ok(None);
                    }
                    ensure!(name == expected, "Expected VirtualDJ {expected} XML");
                    root = Some(fields(tag)?);
                } else if depth == 1 && name == row_name {
                    row = Some(song::Raw {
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

fn playlist(
    file: &Path,
    progress: &mut impl FnMut(usize, usize) -> Result<()>,
) -> Result<Option<Vec<Fields>>> {
    let mut rows = Vec::new();
    if matches!(extension(file).as_str(), "m3u" | "m3u8") {
        let base = file.parent().context("Missing playlist directory")?;
        let mut text = String::new();
        fs::File::open(file)?
            .take(MAX_LIST + 1)
            .read_to_string(&mut text)
            .context("Save the legacy M3U playlist as UTF-8")?;
        ensure!(text.len() as u64 <= MAX_LIST, "Playlist grew during import");
        for line in text.trim_start_matches('\u{feff}').lines().map(str::trim) {
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            // Only a lookup against the database. No path from this list is opened.
            let mut resolved = PathBuf::new();
            for part in base.join(line).components() {
                match part {
                    std::path::Component::CurDir => (),
                    std::path::Component::ParentDir => {
                        resolved.pop();
                    }
                    _ => resolved.push(part),
                }
            }
            rows.push(Fields::from([(
                "path".into(),
                resolved.to_string_lossy().into_owned(),
            )]));
            if rows.len().is_multiple_of(256) {
                progress(0, 0)?;
            }
        }
        return Ok(Some(rows));
    }
    let Some(root) = xml(file, LIST, |raw| {
        rows.push(raw.attrs);
        if rows.len().is_multiple_of(256) {
            progress(0, 0)?;
        }
        Ok(())
    })?
    else {
        return Ok(None);
    };
    // Partial or colliding indices cannot justify reordering a saved list.
    let mut seen = HashSet::new();
    if !get(&root, "ordered").eq_ignore_ascii_case("no")
        && rows
            .iter()
            .all(|r| get(r, "idx").parse::<u32>().is_ok_and(|n| seen.insert(n)))
    {
        rows.sort_by_cached_key(|r| get(r, "idx").parse::<u32>().ok());
    }
    Ok(Some(rows))
}

fn reference(index: &mut Index, row: &Fields) -> Option<String> {
    let path = get(row, "path");
    if path.trim().is_empty() {
        index.skipped_refs += 1;
        return None;
    }
    let key = id(path);
    let size = get(row, "size").parse::<u64>().ok().filter(|n| *n != 0);
    let found = index.items.get(&key);
    if let Some(track) = found
        && size.is_none_or(|n| get(&track.fields, "Size").parse::<u64>().ok() == Some(n))
    {
        return Some(key);
    }
    let issue = if found.is_some() {
        "Playlist size does not match the database. Check this edit."
    } else {
        "This playlist entry is absent from the selected VirtualDJ database."
    };
    // Preserve missing rows and repetitions without granting file access.
    let key = format!("vdj:missing-{}", hash(&format!("{key}/{size:?}")));
    index.items.entry(key.clone()).or_insert_with(|| {
        let mut item = Exported {
            issue: issue.into(),
            ..Default::default()
        };
        for (source, dest) in [
            ("title", "Name"),
            ("artist", "Artist"),
            ("remix", "Mix"),
            ("key", "Tonality"),
        ] {
            if !get(row, source).is_empty() {
                item.fields.insert(dest.into(), get(row, source).into());
            }
        }
        if let Some(rate) = number(row, "bpm").filter(|r| (30.0..=360.0).contains(r)) {
            item.fields.insert("AverageBpm".into(), rate.to_string());
        }
        if let Some(duration) = number(row, "songlength").filter(|n| *n > 0.0) {
            item.fields.insert("TotalTime".into(), duration.to_string());
        }
        item
    });
    Some(key)
}

pub(crate) fn validate(path: &Path, item: &Exported) -> Result<()> {
    let meta = plain_file(path, &mut HashSet::new())?;
    ensure!(
        item.fields
            .get("Size")
            .is_none_or(|size| size.parse::<u64>().ok() == Some(meta.len())),
        "The file has changed. Refresh the library before loading it."
    );
    Ok(())
}
pub fn read(db: &Path, mut progress: impl FnMut(usize, usize) -> Result<()>) -> Result<Index> {
    progress(0, 0)?;
    let (before, files) = inventory(db)?;
    let mut index = Index {
        schema: 1,
        items: HashMap::new(),
        analysis: HashMap::new(),
        provider_grids: HashMap::new(),
        lists: Vec::new(),
        outline: Vec::new(),
        folders: 0,
        skipped_refs: 0,
        smart: 0,
    };
    let mut checked = HashSet::new();
    xml(db, DATABASE, |raw| {
        if index.items.len().is_multiple_of(64) {
            progress(0, 0)?;
        }
        let path = get(&raw.attrs, "FilePath");
        ensure!(!path.trim().is_empty(), "VirtualDJ song has no FilePath");
        let key = id(path);
        let item = raw.export(&mut checked);
        match index.items.entry(key) {
            std::collections::hash_map::Entry::Vacant(entry) => {
                entry.insert(item);
            }
            std::collections::hash_map::Entry::Occupied(mut entry) => {
                entry.get_mut().issue =
                    "Multiple VirtualDJ songs use this path. Check this edit.".into();
            }
        }
        Ok(())
    })?;
    let mut previous = Vec::<String>::new();
    for (n, file) in files.iter().enumerate() {
        progress(n, files.len())?;
        let Some(rows) = playlist(file, &mut progress)? else {
            index.smart += 1;
            continue;
        };
        let relative = file.strip_prefix(db.parent().context("No source folder")?)?;
        let folder: Vec<_> = relative
            .parent()
            .context("Missing list folder")?
            .iter()
            .skip(1)
            .map(|part| part.to_string_lossy().into_owned())
            .collect();
        let common = previous
            .iter()
            .zip(&folder)
            .take_while(|(a, b)| a == b)
            .count();
        for depth in common..folder.len() {
            index.outline.push(Folder {
                key: format!("vdj-folder-{}", hash(&folder[..=depth].join("/"))),
                name: folder[depth].clone(),
                depth,
                at: index.lists.len(),
            });
        }
        previous.clone_from(&folder);
        let ids = rows
            .iter()
            .filter_map(|row| reference(&mut index, row))
            .collect();
        index.lists.push(List {
            key: format!(
                "vdj-list-{}",
                hash(&comparison_key(&file.to_string_lossy()))
            ),
            name: file
                .file_stem()
                .context("Missing playlist name")?
                .to_string_lossy()
                .into_owned(),
            folder,
            ids,
        });
    }
    index.folders = index.outline.len();
    let count = index.items.len();
    progress(count, count)?;
    ensure!(
        fingerprint(db)? == before,
        "VirtualDJ saved changes during import. Refresh again."
    );
    Ok(index)
}
