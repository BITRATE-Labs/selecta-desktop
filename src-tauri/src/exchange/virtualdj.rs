//! Read-only VirtualDJ 8 database and saved-list adapter.
//! A playlist can reference a database row, never authorize another file.
mod lists;
mod song;
#[cfg(test)]
mod tests;

use super::{snapshot::Index, *};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, io::Read};

const DATABASE: &str = "VirtualDJ_Database";
const FILE: &str = "database.xml";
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

/// Every place this computer's VirtualDJ reads, home first. Songs on another
/// drive are kept in that drive's own `VirtualDJ` folder.
#[cfg(windows)]
fn installed() -> Vec<PathBuf> {
    let home = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey(r"Software\VirtualDJ")
        .ok()
        .and_then(|k| k.get_value::<std::ffi::OsString, _>("HomeFolder").ok())
        .map(PathBuf::from)
        .filter(|p| p.is_absolute());
    let homes: Vec<_> = [
        home,
        dirs::data_local_dir().map(|p| p.join("VirtualDJ")),
        dirs::document_dir().map(|p| p.join("VirtualDJ")),
    ]
    .into_iter()
    .flatten()
    .map(|p| p.join(FILE))
    .collect();
    // Without a home database, home can still hold lists of songs elsewhere.
    let home = homes
        .iter()
        .find(|p| present(p))
        .or_else(|| homes.iter().find(|p| p.parent().is_some_and(Path::is_dir)))
        .cloned();
    let drives = ('C'..='Z')
        .map(|d| PathBuf::from(format!("{d}:\\VirtualDJ\\{FILE}")))
        .filter(|p| local_path(p) && present(p));
    let mut seen = HashSet::new();
    home.into_iter()
        .chain(drives)
        .filter(|p| seen.insert(comparison_key(&p.to_string_lossy())))
        .collect()
}
#[cfg(not(windows))]
fn installed() -> Vec<PathBuf> {
    Vec::new()
}

fn present(db: &Path) -> bool {
    plain_file(db, &mut HashSet::new()).is_ok()
}

pub(crate) fn installed_library() -> Option<PathBuf> {
    installed().into_iter().find(|p| present(p))
}

/// The other parts of the same library. A backup or a copy stands alone.
fn companions(db: &Path) -> Vec<PathBuf> {
    let key = |p: &Path| comparison_key(&p.to_string_lossy());
    let mut all = installed();
    let count = all.len();
    all.retain(|p| key(p) != key(db));
    if all.len() == count {
        all.clear();
    }
    all
}

/// The drive a `X:\VirtualDJ\database.xml` belongs to.
fn drive(db: &Path) -> Option<&Path> {
    db.parent()?.parent().filter(|root| root.parent().is_none())
}

/// A drive's letter can change after VirtualDJ wrote the path.
fn relocate(path: &str, root: &Path) -> Option<String> {
    let rest = path
        .get(1..3)
        .filter(|s| matches!(*s, ":\\" | ":/"))
        .and_then(|_| path.get(3..))?;
    let moved = root.join(rest.replace('/', std::path::MAIN_SEPARATOR_STR));
    let old = Path::new(path);
    (!(local_path(old) && old.exists()) && local_path(&moved) && moved.is_file())
        .then(|| moved.to_string_lossy().into_owned())
}

struct Inventory {
    stamp: String,
    databases: Vec<PathBuf>,
    lists: Vec<lists::Saved>,
    /// Other drives whose saved lists could not be read.
    unread: Vec<PathBuf>,
    /// Something in the list folders was passed over, such as a link or a
    /// file that is only in the cloud.
    passed: bool,
}

fn inventory(db: &Path, others: &[PathBuf]) -> Result<Inventory> {
    ensure!(
        extension(db) == "xml" && local_path(db),
        "Choose a local VirtualDJ database.xml"
    );
    let mut databases = vec![db.to_owned()];
    databases.extend(others.iter().filter(|p| present(p)).cloned());
    plain_file(db, &mut HashSet::new())?;
    let mut homes = std::iter::once(db)
        .chain(others.iter().map(PathBuf::as_path))
        .map(|p| p.parent().context("Choose a VirtualDJ library"))
        .collect::<Result<Vec<_>>>()?;
    let mut unread = Vec::new();
    let mut lists = match lists::Lists::find(&homes) {
        // Only the chosen library may stop the import.
        Err(_) if homes.len() > 1 => {
            homes.retain(|home| {
                let good = Some(*home) == db.parent() || lists::Lists::find(&[home]).is_ok();
                if !good {
                    unread.push(home.join(FILE));
                }
                good
            });
            lists::Lists::find(&homes)?
        }
        lists => lists?,
    };
    lists.sources.sort();
    let mut digest = Sha256::new();
    digest.update(b"virtualdj-library-2\0");
    for home in &unread {
        digest.update(b"unread\0");
        digest.update(home.as_os_str().as_encoded_bytes());
    }
    for source in databases.iter().chain(&lists.sources) {
        digest.update(source.as_os_str().as_encoded_bytes());
        digest.update([0]);
        digest.update(stamp(source)?);
        digest.update([0]);
    }
    // A drive's own database knows its songs best. Read it before home.
    databases.sort_by_key(|p| drive(p).is_none());
    Ok(Inventory {
        stamp: hex::encode(digest.finalize()),
        databases,
        lists: lists.saved,
        unread,
        passed: lists.passed,
    })
}

pub fn fingerprint(db: &Path) -> Result<String> {
    Ok(inventory(db, &companions(db))?.stamp)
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
    let source = fs::File::open(file)?;
    ensure!(
        source.metadata()?.len() <= limit,
        "This VirtualDJ file is too large to import"
    );
    let mut reader = Reader::from_reader(BufReader::new(source.take(limit + 1)));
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
                    // Filters, favorite folders and other live views.
                    if expected == LIST && name != LIST && name.ends_with("Folder") {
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

/// Songs by file name and size. `None` when several songs share both.
type Moved = HashMap<(String, u64), Option<String>>;

fn moved_key(path: &str, size: u64) -> Option<(String, u64)> {
    let name = path.rsplit(['/', '\\']).next()?;
    (size != 0).then(|| (name.to_lowercase(), size))
}

fn reference(index: &mut Index, moved: &Moved, row: &Fields) -> Option<String> {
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
    // VirtualDJ also finds a moved file by its name and size.
    if found.is_none()
        && let Some(Some(key)) = size
            .and_then(|n| moved_key(path, n))
            .and_then(|k| moved.get(&k))
    {
        return Some(key.clone());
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
        if leftovers::named(path) {
            item.fields.insert("Location".into(), path.into());
        }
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

pub fn read(db: &Path, progress: impl FnMut(usize, usize) -> Result<()>) -> Result<Index> {
    read_all(db, &companions(db), progress)
}

fn read_all(
    db: &Path,
    others: &[PathBuf],
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<Index> {
    progress(0, 0)?;
    let mut before = inventory(db, others)?;
    let mut index = Index::default();
    let mut checked = HashSet::new();
    for source in &before.databases {
        // Kept apart until the whole file is known to be good.
        let mut songs = HashMap::<String, Exported>::new();
        let mut skipped = 0;
        let mut cancelled = false;
        let result = xml(source, DATABASE, |mut raw| {
            if songs.len().is_multiple_of(64) {
                progress(0, 0).inspect_err(|_| cancelled = true)?;
            }
            let path = get(&raw.attrs, "FilePath");
            if path.trim().is_empty() {
                skipped += 1;
                return Ok(());
            }
            if let Some(path) = drive(source).and_then(|root| relocate(path, root)) {
                raw.attrs.insert("FilePath".into(), path);
            }
            let key = id(get(&raw.attrs, "FilePath"));
            if index.items.contains_key(&key) {
                return Ok(());
            }
            match songs.entry(key) {
                std::collections::hash_map::Entry::Vacant(entry) => {
                    entry.insert(raw.export(&mut checked));
                }
                std::collections::hash_map::Entry::Occupied(mut entry) => {
                    entry.get_mut().issue =
                        "Multiple VirtualDJ songs use this path. Check this edit.".into();
                }
            }
            Ok(())
        });
        match result {
            Ok(_) => {
                index.items.extend(songs);
                index.skipped_refs += skipped;
            }
            // A damaged drive must not hide the chosen library.
            Err(_) if source != db && !cancelled => before.unread.push(source.clone()),
            Err(e) => return Err(e),
        }
    }
    let mut moved = Moved::new();
    for (key, item) in &index.items {
        if let Ok(size) = get(&item.fields, "Size").parse()
            && let Some(name) = moved_key(get(&item.fields, "Location"), size)
        {
            moved
                .entry(name)
                .and_modify(|found| *found = None)
                .or_insert_with(|| Some(key.clone()));
        }
    }
    let mut previous = Vec::<String>::new();
    let count = before.lists.len();
    for (n, list) in before.lists.into_iter().enumerate() {
        progress(n, count)?;
        let key = format!(
            "vdj-list-{}",
            hash(&comparison_key(&list.place.to_string_lossy()))
        );
        let (name, rows) = match list.rows() {
            Ok(Some(rows)) if rows.is_empty() && list.parent => continue,
            Ok(Some(rows)) => (list.name, rows),
            Ok(None) => {
                index.smart += 1;
                continue;
            }
            // One damaged list must not hide the rest of the library.
            Err(_) => {
                index.unread.lists.insert(key.clone());
                (format!("{} (could not be read)", list.name), Vec::new())
            }
        };
        let folder = list.folder;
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
            .filter_map(|row| reference(&mut index, &moved, row))
            .collect();
        index.lists.push(List {
            key,
            name,
            folder,
            ids,
            ..Default::default()
        });
    }
    index.unread.part = before.passed || !before.unread.is_empty();
    before.unread.sort();
    before.unread.dedup();
    for other in before.unread {
        let root = drive(&other).or(other.parent()).unwrap_or(&other);
        index.lists.push(List {
            key: format!("vdj-unread-{}", id(&root.to_string_lossy())),
            name: format!("VirtualDJ on {} (could not be read)", root.display()),
            folder: Vec::new(),
            ids: Vec::new(),
            ..Default::default()
        });
    }
    index.folders = index.outline.len();
    let count = index.items.len();
    progress(count, count)?;
    ensure!(
        inventory(db, others)?.stamp == before.stamp,
        "VirtualDJ saved changes during import. Refresh again."
    );
    Ok(index)
}
