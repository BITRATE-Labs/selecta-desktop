//! Read-only Rekordbox Device Library and unprotected OneLibrary exports.
use super::*;
use std::{collections::HashSet, io::Read};

#[cfg(windows)]
mod onelibrary;
mod pdb;
#[cfg(test)]
mod tests;

struct Node {
    id: u32,
    order: u32,
    folder: bool,
    name: String,
}

#[derive(Default)]
struct Library {
    root: PathBuf,
    checked: HashSet<PathBuf>,
    index: snapshot::Index,
    children: HashMap<u32, Vec<Node>>,
    ids: HashSet<u32>,
    entries: HashMap<u32, Vec<(u32, u32)>>,
    rows: usize,
    text_bytes: usize,
}

impl Library {
    // Repeated artist names and nested folder names can expand many times
    // beyond their original on-disk size when copied into the index.
    fn charge(&mut self, bytes: usize) -> Result<()> {
        self.text_bytes += bytes;
        ensure!(
            self.text_bytes <= 256 * 1024 * 1024,
            "USB library metadata exceeds 256 MiB"
        );
        Ok(())
    }

    fn count_row(&mut self) -> Result<()> {
        self.rows += 1;
        ensure!(self.rows <= 2_000_000, "USB library has too many rows");
        Ok(())
    }

    fn track(&mut self, id: u32, raw: &str, bpm: u32, mut fields: Fields) -> Result<()> {
        ensure!(
            self.index.items.len() < 250_000,
            "USB library has too many tracks"
        );
        fields.insert("TrackID".into(), id.to_string());
        if let Some(number) = fields.remove("Colour")
            && let Some(at) = number.parse::<usize>().ok().and_then(|n| n.checked_sub(1))
            && let Some(name) = COLORS.get(at)
        {
            fields.insert("Colour".into(), (*name).into());
        }
        if (3000..=36000).contains(&bpm) {
            fields.insert("AverageBpm".into(), (f64::from(bpm) / 100.).to_string());
        }
        let mut item = Exported {
            fields,
            ..Default::default()
        };
        let relative = raw.strip_prefix('/').unwrap_or(raw);
        // Never join a drive, UNC prefix or parent component to the selected root.
        if !relative.contains([':', '\\', '\0'])
            && relative.split('/').all(|s| !matches!(s, "" | "." | ".."))
            && relative.len() <= 4096
            && relative.split('/').count() <= 128
            && let path = self.root.join(relative)
            && snapshot::safe_audio(&path)
            && virtualdj::local_path(&path)
        {
            if virtualdj::plain_file(&path, &mut self.checked).is_ok() {
                item.fields
                    .insert("Location".into(), path.to_string_lossy().into_owned());
                if let Some(name) = path.file_stem() {
                    item.fields
                        .entry("Name".into())
                        .or_insert_with(|| name.to_string_lossy().into_owned());
                }
            } else {
                item.issue =
                    "USB audio unavailable. Connect the original drive and refresh.".into();
            }
        } else {
            item.issue =
                "This entry needs a supported local audio file on the selected USB drive.".into();
        }
        self.charge(item.fields.values().map(String::len).sum())?;
        ensure!(
            self.index.items.insert(format!("usb:{id}"), item).is_none(),
            "Duplicate USB track ID"
        );
        Ok(())
    }

    fn node(&mut self, parent: u32, id: u32, order: u32, folder: bool, name: String) -> Result<()> {
        ensure!(
            id != 0 && self.ids.insert(id),
            "Invalid or duplicate USB playlist ID"
        );
        ensure!(
            self.ids.len() <= 50_000 && name.len() <= 1024,
            "USB playlist tree too large"
        );
        self.children.entry(parent).or_default().push(Node {
            id,
            order,
            folder,
            name,
        });
        Ok(())
    }

    fn entry(&mut self, playlist: u32, order: u32, track: u32) {
        self.entries
            .entry(playlist)
            .or_default()
            .push((order, track));
    }

    fn walk(&mut self, parent: u32, folder: &mut Vec<String>) -> Result<()> {
        ensure!(
            folder.len() <= 64,
            "USB playlist folders are nested too deeply"
        );
        let mut children = self.children.remove(&parent).unwrap_or_default();
        children.sort_by_key(|node| (node.order, node.id));
        for node in children {
            if node.folder {
                self.index.outline.push(Folder {
                    key: format!("usb:folder:{}", node.id),
                    name: node.name.clone(),
                    depth: folder.len(),
                    at: self.index.lists.len(),
                });
                folder.push(node.name);
                self.walk(node.id, folder)?;
                folder.pop();
            } else {
                let mut entries = self.entries.remove(&node.id).unwrap_or_default();
                entries.sort_by_key(|&(order, _)| order);
                self.charge(folder.iter().map(String::len).sum())?;
                let mut list = List {
                    key: format!("usb:list:{}", node.id),
                    name: node.name,
                    folder: folder.clone(),
                    ids: Vec::new(),
                    ..Default::default()
                };
                for (_, id) in entries {
                    let key = format!("usb:{id}");
                    if self.index.items.contains_key(&key) {
                        list.ids.push(key);
                    } else {
                        self.index.skipped_refs += 1;
                    }
                }
                self.index.lists.push(list);
            }
        }
        Ok(())
    }
}

pub fn read(
    path: &Path,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<snapshot::Index> {
    progress(0, 0)?;
    let named = |p: &Path, name: &str| p.file_name().is_some_and(|n| n.eq_ignore_ascii_case(name));
    let root = path
        .parent()
        .filter(|p| named(p, "rekordbox"))
        .and_then(Path::parent)
        .filter(|p| named(p, "PIONEER"))
        .and_then(Path::parent)
        .context("Select the original export inside PIONEER/rekordbox on the USB drive")?;
    ensure!(virtualdj::local_path(path), "Select a local USB library");
    let mut library = Library {
        root: root.to_owned(),
        ..Default::default()
    };
    let metadata = virtualdj::plain_file(path, &mut library.checked)?;
    ensure!(
        metadata.len() <= 1024 * 1024 * 1024,
        "USB library exceeds 1 GiB"
    );
    let mut file = fs::File::open(path)?;
    if named(path, "export.pdb") {
        pdb::load(file, &mut library, &mut progress)?;
    } else if named(path, "exportLibrary.db") {
        let mut signature = [0; 16];
        ensure!(
            file.read_exact(&mut signature).is_ok() && &signature == b"SQLite format 3\0",
            "This OneLibrary file is encrypted or unreadable. Choose the Device Library export.pdb on this drive or a Rekordbox XML export."
        );
        #[cfg(windows)]
        onelibrary::load(path, &mut library, &mut progress)?;
        #[cfg(not(windows))]
        bail!("Choose a Device Library export.pdb or a Rekordbox XML export on this platform");
    } else {
        bail!("Choose export.pdb or exportLibrary.db");
    }
    library.walk(0, &mut Vec::new())?;
    ensure!(
        library.children.is_empty(),
        "USB playlist tree contains missing or circular folders"
    );
    library.index.skipped_refs += library.entries.values().map(Vec::len).sum::<usize>();
    library.index.folders = library.index.outline.len();
    let count = library.index.items.len();
    progress(count, count)?;
    Ok(library.index)
}
