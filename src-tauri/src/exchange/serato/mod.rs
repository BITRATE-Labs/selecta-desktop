//! Read a selected Serato library without changing the source.
mod binary;
mod files;
mod markers;
#[cfg(windows)]
mod sqlite;
#[cfg(test)]
mod tests;

use super::{Exported, Fields, Folder, Linked, List, stamp};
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
type Progress<'a> = dyn FnMut(usize, usize) -> Result<()> + 'a;

fn token(parts: &[&[u8]]) -> String {
    let mut hash = Sha256::new();
    for bytes in parts {
        hash.update((bytes.len() as u64).to_be_bytes());
        hash.update(bytes);
    }
    hex::encode(hash.finalize())
}

#[derive(Default)]
struct Tree {
    // A crate may have its own ordered rows and also contain child crates.
    // An intermediate path with no crate file is just a heading.
    rows: Option<Vec<usize>>,
    children: BTreeMap<String, Tree>,
    order: Option<i64>,
    identity: Option<String>,
}

impl Tree {
    fn emit(self, source: &mut Linked, namespace: &str, path: &mut Vec<String>, ids: &[String]) {
        let mut children: Vec<_> = self.children.into_iter().collect();
        children.sort_by_key(|(_, child)| child.order.unwrap_or(i64::MAX));
        for (name, child) in children {
            let parent = path.len();
            path.push(name.clone());
            let identity = child.identity.unwrap_or_else(|| path.join("\0"));
            let key = token(&[namespace.as_bytes(), identity.as_bytes()]);
            if let Some(rows) = child.rows {
                source.lists.push(List {
                    key: format!("serato-list-{key}"),
                    name: name.clone(),
                    folder: path[..parent].to_vec(),
                    ids: rows.into_iter().map(|i| ids[i].clone()).collect(),
                });
            }
            if !child.children.is_empty() {
                source.outline.push(Folder {
                    key: format!("serato-folder-{key}"),
                    name,
                    depth: parent,
                    at: source.lists.len(),
                });
                Tree {
                    children: child.children,
                    ..Default::default()
                }
                .emit(source, namespace, path, ids);
            }
            path.pop();
        }
    }
}

#[derive(Default)]
struct Collection {
    rows: Vec<(String, Fields)>,
    by_path: HashMap<String, usize>,
    pref: HashMap<String, i64>,
    tree: Tree,
    refs: usize,
    lists: usize,
}

impl Collection {
    fn track(&mut self, path: String, fields: Fields) -> Result<usize> {
        // A metadata join is exact, never a title or filename search. A
        // non-file reference remains a visible, unplayable row.
        ensure!(path.len() <= 32_768, "Serato path is too long");
        let path = path.replace('\\', "/");
        if let Some(&i) = self.by_path.get(&path) {
            let existing = &mut self.rows[i].1;
            for (key, value) in fields {
                existing.entry(key).or_insert(value);
            }
            return Ok(i);
        }
        let i = self.rows.len();
        ensure!(i < MAX_ROWS, "Too many tracks in this library");
        self.by_path.insert(path.clone(), i);
        self.rows.push((path, fields));
        Ok(i)
    }

    fn insert(
        &mut self,
        path: &[String],
        rows: Vec<usize>,
        order: Option<i64>,
        identity: Option<String>,
    ) -> Result<()> {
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
        for name in path {
            ensure!(
                !name.trim().is_empty() && name.len() <= 1024 && !name.contains('\0'),
                "Invalid crate name"
            );
            branch = branch.children.entry(name.clone()).or_default();
        }
        ensure!(
            branch.rows.is_none(),
            "Duplicate crate path in Serato library"
        );
        branch.rows = Some(rows);
        branch.order = order;
        branch.identity = identity;
        Ok(())
    }

    fn order(&mut self, path: &[String]) {
        let mut current = &mut self.tree;
        for depth in 1..=path.len() {
            current = current.children.get_mut(&path[depth - 1]).unwrap();
            current.order = self.pref.get(&path[..depth].join("%%")).copied();
        }
    }
}

/// The volume is chosen separately because Serato stores paths relative to
/// a volume, even in a backup copied to another drive.
pub fn fingerprint(source: &Path, volume_root: &Path) -> Result<String> {
    Ok(files::inventory(source, volume_root)?.stamp)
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

fn verify(source: &Linked, volume_root: &Path) -> Result<()> {
    ensure!(
        source.stamp == fingerprint(&source.file, volume_root)?,
        "Serato changed during import. Refresh again after saving"
    );
    Ok(())
}

/// Index file references and metadata without hashing or decoding music.
pub fn browse(
    source: &Path,
    volume_root: &Path,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<Browser> {
    progress(0, 0)?;
    let inventory = files::inventory(source, volume_root)?;
    let mut library = Collection::default();
    for file in &inventory.files {
        progress(0, 0)?;
        match file.kind {
            files::Kind::Sqlite => {
                #[cfg(windows)]
                sqlite::read(&file.path, &mut library, &mut progress)?;
                #[cfg(not(windows))]
                bail!("Serato database snapshots require Windows");
            }
            _ => binary::read(file, &mut library, &mut progress)?,
        }
    }
    ensure!(
        library.lists > 0 || !library.rows.is_empty(),
        "No Serato crates or tracks found"
    );
    drop(library.by_path);
    let mut linked = Linked {
        native: true,
        file: source.to_owned(),
        stamp: inventory.stamp,
        ..Default::default()
    };
    let namespace = token(&[
        source.as_os_str().as_encoded_bytes(),
        volume_root.as_os_str().as_encoded_bytes(),
    ]);
    let count = library.rows.len();
    let mut order = Vec::with_capacity(count);
    let mut local = HashMap::new();
    for (i, (raw, fields)) in library.rows.into_iter().enumerate() {
        if i.is_multiple_of(64) {
            progress(i, count)?;
        }
        let mut item = Exported {
            fields,
            ..Default::default()
        };
        let key = token(&[namespace.as_bytes(), raw.as_bytes()]);
        let selected = files::relative(&raw).and_then(|relative| {
            let path = volume_root.join(relative);
            let fallback_title = !item.fields.contains_key("Name");
            item.fields.entry("Name".into()).or_insert_with(|| {
                path.file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            });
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
                format!("serato:missing:{key}")
            }
        };
        linked.items.insert(id.clone(), item);
        order.push(id);
    }
    library
        .tree
        .emit(&mut linked, &namespace, &mut Vec::new(), &order);
    progress(count, count)?;
    verify(&linked, volume_root)?;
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
    verify(&source, volume_root)?;
    Ok(Prepared { source, audio })
}
