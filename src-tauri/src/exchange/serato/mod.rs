//! Read a selected Serato library without changing the source.
mod binary;
mod files;
mod markers;
#[cfg(windows)]
mod sqlite;
#[cfg(test)]
pub(crate) mod tests;

use super::{Exported, Fields, Folder, Linked, List, local_day as date, stamp};
use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
};
#[cfg(test)]
use {super::Prepared, selecta_engine::scan_while, std::cell::RefCell};

const MAX_ROWS: usize = 500_000;
const MAX_LISTS: usize = 32_768;
const MAX_REFS: usize = 2_000_000;
const MAX_DEPTH: usize = 32;
/// A smart crate arrives with the songs Serato last found for it.
const SMART: &str = " (smart crate)";
type Progress<'a> = dyn FnMut(usize, usize) -> Result<()> + 'a;

fn token(parts: &[&[u8]]) -> String {
    let mut hash = Sha256::new();
    for bytes in parts {
        hash.update((bytes.len() as u64).to_be_bytes());
        hash.update(bytes);
    }
    hex::encode(hash.finalize())
}

/// One level of a crate's path. `identity` is stable and unique beside its
/// siblings. A regular crate and a smart crate can share a name.
struct Step {
    identity: String,
    name: String,
    order: Option<i64>,
}

#[derive(Default)]
struct Tree {
    // A crate may have its own ordered rows and also contain child crates.
    // An intermediate path with no crate file is just a heading.
    name: String,
    rows: Option<Vec<usize>>,
    children: BTreeMap<String, Tree>,
    order: Option<i64>,
    /// A part of this crate could not be read, whatever the others hold.
    damaged: bool,
}

/// What a crate or a drive that could not be read is called.
fn unread(name: &str) -> String {
    format!("{name} (could not be read)")
}

impl Tree {
    fn emit(self, source: &mut Linked, namespace: &str, path: &mut Vec<String>, ids: &[String]) {
        let mut children: Vec<_> = self.children.into_iter().collect();
        children.sort_by(|(_, a), (_, b)| {
            let rank = |t: &Tree| t.order.unwrap_or(i64::MAX - 1);
            rank(a).cmp(&rank(b)).then_with(|| a.name.cmp(&b.name))
        });
        for (identity, mut child) in children {
            let key = token(&[namespace.as_bytes(), identity.as_bytes()]);
            let name = child.name.clone();
            // An empty crate that only holds others is just their folder.
            if let Some(rows) = child.rows.take()
                && (!rows.is_empty() || child.children.is_empty() || child.damaged)
            {
                if child.damaged {
                    source.unread.lists.insert(format!("serato-list-{key}"));
                }
                source.lists.push(List {
                    key: format!("serato-list-{key}"),
                    name: if child.damaged {
                        unread(&name)
                    } else {
                        name.clone()
                    },
                    folder: path.clone(),
                    ids: rows.into_iter().map(|i| ids[i].clone()).collect(),
                    ..Default::default()
                });
            }
            if !child.children.is_empty() {
                source.outline.push(Folder {
                    key: format!("serato-folder-{key}"),
                    name: name.clone(),
                    depth: path.len(),
                    at: source.lists.len(),
                });
                path.push(name);
                child.emit(source, namespace, path, ids);
                path.pop();
            }
        }
    }
}

/// A file as Serato names it: a drive and a path from that drive's root.
struct Row {
    volume: usize,
    path: String,
    fields: Fields,
}

struct Collection {
    /// The drives in use, the library's own first. `None` is a drive that
    /// is not connected.
    volumes: Vec<Option<PathBuf>>,
    /// Paths can lead to other drives. Off when a music folder was chosen.
    automatic: bool,
    /// The connected drives.
    drives: Vec<PathBuf>,
    /// Other drives whose library could not be read.
    unread: Vec<PathBuf>,
    rows: Vec<Row>,
    by_path: HashMap<(usize, String), usize>,
    pref: HashMap<String, i64>,
    tree: Tree,
    refs: usize,
    lists: usize,
    skipped: usize,
    /// Played sets that could not be read, by identity.
    lost: Vec<String>,
}

impl Collection {
    fn new(volume: &Path, automatic: bool, drives: &[PathBuf], unread: Vec<PathBuf>) -> Self {
        Self {
            volumes: vec![Some(volume.to_owned())],
            automatic,
            drives: drives.to_owned(),
            unread,
            rows: Vec::new(),
            by_path: HashMap::new(),
            pref: HashMap::new(),
            tree: Tree::default(),
            refs: 0,
            lists: 0,
            skipped: 0,
            lost: Vec::new(),
        }
    }

    fn volume(&mut self, root: Option<&Path>) -> usize {
        if !self.automatic {
            return 0;
        }
        let same = |known: &Option<PathBuf>| match (known, root) {
            (Some(a), Some(b)) => a.as_os_str().eq_ignore_ascii_case(b.as_os_str()),
            (None, None) => true,
            _ => false,
        };
        self.volumes.iter().position(same).unwrap_or_else(|| {
            self.volumes.push(root.map(Path::to_owned));
            self.volumes.len() - 1
        })
    }

    fn track(&mut self, volume: usize, path: String, fields: Fields) -> Result<usize> {
        // A metadata join is exact, never a title or filename search. A
        // non-file reference remains a visible, unplayable row.
        ensure!(path.len() <= 32_768, "Serato path is too long");
        let path = path.replace('\\', "/");
        if let Some(&i) = self.by_path.get(&(volume, path.clone())) {
            let existing = &mut self.rows[i].fields;
            for (key, value) in fields {
                existing.entry(key).or_insert(value);
            }
            return Ok(i);
        }
        let i = self.rows.len();
        ensure!(i < MAX_ROWS, "Too many tracks in this library");
        self.by_path.insert((volume, path.clone()), i);
        self.rows.push(Row {
            volume,
            path,
            fields,
        });
        Ok(i)
    }

    fn insert(&mut self, path: Vec<Step>, rows: Vec<usize>, damaged: bool) -> Result<()> {
        ensure!(
            !path.is_empty() && path.len() <= MAX_DEPTH,
            "Invalid crate hierarchy"
        );
        self.refs += rows.len();
        self.lists += 1;
        ensure!(
            self.lists <= MAX_LISTS && self.refs <= MAX_REFS,
            "Too many crate entries"
        );
        let mut branch = &mut self.tree;
        for step in path {
            branch = branch.children.entry(step.identity).or_default();
            branch.name = if step.name.trim().is_empty() {
                "Untitled".into()
            } else {
                step.name.chars().take(256).collect()
            };
            branch.order = step.order;
        }
        // Serato splits a crate over the drives that hold its songs.
        branch.rows.get_or_insert_default().extend(rows);
        branch.damaged |= damaged;
        Ok(())
    }

    /// One played set, under a History folder below the crates.
    fn session(
        &mut self,
        identity: &str,
        name: String,
        start: i64,
        rows: Vec<usize>,
    ) -> Result<()> {
        if rows.is_empty() {
            return Ok(());
        }
        self.insert(
            vec![
                Step {
                    identity: "\0history".into(),
                    name: "History".into(),
                    order: Some(i64::MAX),
                },
                Step {
                    identity: set(identity),
                    name,
                    order: Some(start.saturating_neg()),
                },
            ],
            rows,
            false,
        )
    }
}

/// The identity of one played set in the tree.
fn set(name: &str) -> String {
    format!("\0history:{name}")
}

/// "2026-11-17", plus the name when the DJ gave the set one.
fn session_name(start: i64, given: &str) -> String {
    let given = given.trim();
    let day = date(start);
    let named = given.chars().any(char::is_alphabetic);
    match (day, named) {
        (Some(day), true) => format!("{day} {given}"),
        (Some(day), false) => day,
        (None, _) if !given.is_empty() => given.into(),
        _ => "Played set".into(),
    }
}

/// Serato keeps a lighter shade of the track color it shows.
fn track_color(rgb: u32) -> Option<&'static str> {
    use selecta_desk::catalog::Ink;
    Some(match markers::ink(rgb)? {
        Ink::Red => "Red",
        Ink::Orange => "Orange",
        Ink::Gold => "Yellow",
        Ink::Mint => "Green",
        Ink::Sky => "Blue",
        Ink::Violet => "Purple",
        Ink::Pink => "Pink",
        Ink::Light | Ink::Custom(_) => return None,
    })
}

pub(crate) use files::installed;

/// The volume is chosen separately because Serato stores paths relative to
/// a volume, even in a backup copied to another drive. When it is simply the
/// drive the library is on, the library's own drives are followed instead.
pub fn fingerprint(source: &Path, volume_root: &Path) -> Result<String> {
    let others = files::companions(source, volume_root);
    Ok(files::inventory(source, volume_root, &others, &files::drives())?.stamp)
}

pub(crate) struct Local {
    path: PathBuf,
    stamp: String,
    fallback_title: bool,
}

impl Local {
    pub(crate) fn validate(&self, path: &Path, stamp: &str) -> Result<()> {
        ensure!(
            path == self.path && self.stamp == stamp,
            "The original changed. Refresh before loading this edit"
        );
        files::plain(path)?;
        ensure!(selecta_engine::available_file(path), "No local track");
        Ok(())
    }
    pub(crate) fn apply(&self, item: &mut Exported, entry: &mut selecta_engine::Entry) {
        markers::attach(&self.path, entry, item);
        if self.fallback_title {
            item.fields.remove("Name");
        }
        item.apply(entry);
    }

    #[cfg(test)]
    fn resolve(
        &self,
        item: &mut Exported,
        current: &dyn Fn() -> bool,
    ) -> Result<selecta_engine::Entry> {
        ensure!(current(), "Selection changed");
        self.validate(&self.path, &stamp(&self.path)?)?;
        let mut entry =
            scan_while(&self.path, current).context("Unsupported or unreadable local audio")?;
        self.apply(item, &mut entry);
        ensure!(current(), "Selection changed");
        ensure!(
            stamp(&self.path)? == self.stamp,
            "Audio changed while reading. Refresh this library"
        );
        Ok(entry)
    }
}

/// A read-only browse snapshot. Only resolve() may turn one of its keys into
/// a playable entry. Keep this object on the Rust side of the epoch boundary.
pub struct Browser {
    source: Linked,
    local: HashMap<String, Local>,
    #[cfg(test)]
    order: Vec<String>,
}

impl Browser {
    pub(crate) fn split(self) -> (Linked, HashMap<String, Local>) {
        (self.source, self.local)
    }
    #[cfg(test)]
    pub fn source(&self) -> &Linked {
        &self.source
    }

    /// Resolve the original selection only. The callback checks the epoch
    /// and selection nonce while hashing. No title or basename matching.
    #[cfg(test)]
    pub fn resolve(
        &self,
        key: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<(selecta_engine::Entry, Exported)> {
        let local = self
            .local
            .get(key)
            .context("Select an available Serato track")?;
        let mut item = self
            .source
            .items
            .get(key)
            .context("The library changed. Choose again")?
            .clone();
        let entry = local.resolve(&mut item, current)?;
        Ok((entry, item))
    }
}

/// Index file references and metadata without hashing or decoding music.
pub fn browse(
    source: &Path,
    volume_root: &Path,
    progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<Browser> {
    browse_all(
        source,
        volume_root,
        files::automatic(source, volume_root),
        &files::companions(source, volume_root),
        &files::drives(),
        progress,
    )
}

/// `others` are the `_Serato_` folders of the same library on other drives.
fn browse_all(
    source: &Path,
    volume_root: &Path,
    automatic: bool,
    others: &[PathBuf],
    drives: &[PathBuf],
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<Browser> {
    progress(0, 0)?;
    let inventory = files::inventory(source, volume_root, others, drives)?;
    let mut library = Collection::new(volume_root, automatic, drives, inventory.unread);
    for file in &inventory.files {
        progress(0, 0)?;
        match file.kind {
            files::Kind::Sqlite => {
                #[cfg(windows)]
                sqlite::read(&file.path, &mut library, &mut progress)?;
                #[cfg(not(windows))]
                bail!("Serato database snapshots require Windows");
            }
            files::Kind::Session => binary::session(file, &mut library)?,
            _ => binary::read(file, &mut library, &mut progress)?,
        }
    }
    ensure!(
        library.lists > 0 || !library.rows.is_empty(),
        "No Serato crates or tracks found"
    );
    drop(library.by_path);
    let volumes = library.volumes;
    let mut linked = Linked {
        native: true,
        file: source.to_owned(),
        stamp: inventory.stamp,
        skipped_refs: library.skipped,
        ..Default::default()
    };
    let namespace = token(&[
        source.as_os_str().as_encoded_bytes(),
        volume_root.as_os_str().as_encoded_bytes(),
    ]);
    let count = library.rows.len();
    let mut order = Vec::with_capacity(count);
    let mut local = HashMap::new();
    for (i, row) in library.rows.into_iter().enumerate() {
        let Row {
            volume,
            path: raw,
            fields,
        } = row;
        if i.is_multiple_of(64) {
            progress(i, count)?;
        }
        let mut item = Exported {
            fields,
            ..Default::default()
        };
        let drive = volumes[volume].as_deref();
        let key = if volume == 0 {
            token(&[namespace.as_bytes(), raw.as_bytes()])
        } else {
            let drive = drive.map_or(&b"unknown"[..], |d| d.as_os_str().as_encoded_bytes());
            token(&[namespace.as_bytes(), drive, raw.as_bytes()])
        };
        let selected = files::relative(&raw).and_then(|relative| {
            let fallback_title = !item.fields.contains_key("Name");
            item.fields.entry("Name".into()).or_insert_with(|| {
                relative
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            });
            let path = drive
                .context("Connect the drive with this song and refresh")?
                .join(relative);
            item.fields
                .insert("Location".into(), path.to_string_lossy().into_owned());
            files::plain(&path)?;
            ensure!(
                selecta_engine::available_file(&path),
                "Connect the drive with the original audio and refresh"
            );
            Ok(Local {
                stamp: stamp(&path)?,
                path,
                fallback_title,
            })
        });
        let id = match selected {
            Ok(candidate) => {
                let id = format!("serato:{key}");
                local.insert(id.clone(), candidate);
                id
            }
            Err(error) => {
                linked.missing += 1;
                item.issue = error.to_string();
                if super::streaming(&raw) {
                    item.fields.insert("Kind".into(), "Streaming".into());
                }
                if super::leftovers::named(&raw) {
                    let raw = raw.replace('/', std::path::MAIN_SEPARATOR_STR);
                    let path = drive.map_or(PathBuf::from(&raw), |d| d.join(&raw));
                    item.fields
                        .insert("Location".into(), path.to_string_lossy().into_owned());
                }
                format!("serato:missing:{key}")
            }
        };
        linked.items.insert(id.clone(), item);
        order.push(id);
    }
    library
        .tree
        .emit(&mut linked, &namespace, &mut Vec::new(), &order);
    for lost in &library.lost {
        let key = token(&[namespace.as_bytes(), lost.as_bytes()]);
        linked.unread.lists.insert(format!("serato-list-{key}"));
    }
    linked.unread.part = !library.unread.is_empty();
    for drive in library.unread {
        let key = token(&[namespace.as_bytes(), drive.as_os_str().as_encoded_bytes()]);
        linked.lists.push(List {
            key: format!("serato-unread-{key}"),
            name: unread(&format!("Serato on {}", drive.display())),
            folder: Vec::new(),
            ids: Vec::new(),
            ..Default::default()
        });
    }
    progress(count, count)?;
    ensure!(
        linked.stamp == files::inventory(source, volume_root, others, drives)?.stamp,
        "Serato changed during import. Refresh again after saving"
    );
    Ok(Browser {
        source: linked,
        local,
        #[cfg(test)]
        order,
    })
}

/// Eager variant for the existing Prepared -> Catalog::merge path. No
/// provisional keys survive for playable rows. Missing rows keep their place.
#[cfg(test)]
pub fn prepare(
    source: &Path,
    volume_root: &Path,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<Prepared> {
    let Browser {
        mut source,
        mut local,
        order,
    } = browse(source, volume_root, |_, _| progress(0, 0))?;
    let count = order.len();
    source.native = false;
    let mut audio = Vec::new();
    let mut rebound = HashMap::new();
    let progress = RefCell::new(progress);
    for (i, key) in order.into_iter().enumerate() {
        progress.borrow_mut()(i, count)?;
        let Some(candidate) = local.remove(&key) else {
            continue;
        };
        let mut item = source
            .items
            .remove(&key)
            .context("Incomplete Serato index")?;
        let cancelled = RefCell::new(None);
        let result = candidate.resolve(&mut item, &|| {
            *cancelled.borrow_mut() = progress.borrow_mut()(i, count).err();
            cancelled.borrow().is_none()
        });
        if let Some(error) = cancelled.into_inner() {
            return Err(error);
        }
        let id = match result {
            Ok(entry) => {
                let id = entry.id.to_string();
                if !source.items.contains_key(&id) {
                    audio.push(entry);
                }
                id
            }
            Err(error) => {
                source.missing += 1;
                item.issue = error.to_string();
                key.replacen("serato:", "serato:missing:", 1)
            }
        };
        source.items.entry(id.clone()).or_insert(item);
        rebound.insert(key, id);
    }
    for list in &mut source.lists {
        for id in &mut list.ids {
            if let Some(exact) = rebound.get(id) {
                id.clone_from(exact);
            }
        }
    }
    progress.borrow_mut()(count, count)?;
    ensure!(
        source.stamp == fingerprint(&source.file, volume_root)?,
        "Serato changed during import. Refresh again after saving"
    );
    Ok(Prepared { source, audio })
}
