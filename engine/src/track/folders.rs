//! A folder selection is local. Skip cloud placeholders and links to other
//! locations. An explicit top-level folder may be hidden.
use super::*;
use std::fs;

#[derive(Default)]
pub struct Folder {
    pub songs: Vec<PathBuf>,
    pub lists: Vec<PathBuf>,
    pub skipped: usize,
    pub sidecars: usize,
    pub errors: usize,
    pub files: usize,
}
fn available(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Reparse point, offline, recall on open, recall on data access.
        if meta.file_attributes() & (0x400 | 0x1000 | 0x40000 | 0x400000) != 0 {
            return false;
        }
    }
    !meta.is_symlink()
}
pub fn available_folder(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|s| s.is_dir() && available(&s))
}
pub fn available_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|s| s.is_file() && available(&s))
}
pub fn music_folder(
    root: &Path,
    nested: bool,
    mut check: impl FnMut(usize) -> Result<()>,
) -> Result<Folder> {
    let mut queue = vec![root.to_path_buf()];
    let mut files = Folder::default();
    while let Some(dir) = queue.pop() {
        check(files.songs.len())?;
        let entries = match fs::read_dir(&dir) {
            Ok(v) => v,
            Err(e) if dir == root => return Err(e.into()),
            Err(_) => {
                files.errors += 1;
                continue;
            }
        };
        for item in entries {
            let Ok(item) = item else {
                files.errors += 1;
                continue;
            };
            let Ok(meta) = item.metadata() else {
                files.errors += 1;
                continue;
            };
            if !available(&meta) {
                files.skipped += 1;
                continue;
            }
            let path = item.path();
            let name = item.file_name();
            let name = name.to_string_lossy();
            if meta.is_dir() {
                if nested
                    && !name.starts_with('.')
                    && !matches!(
                        name.to_ascii_lowercase().as_str(),
                        "node_modules" | "__pycache__"
                    )
                {
                    queue.push(path)
                }
            } else if meta.is_file() {
                files.files += 1;
                if files.files.is_multiple_of(128) {
                    check(files.songs.len())?
                }
                if music_file(&path) {
                    files.songs.push(path)
                } else if let Some(raw) = name.strip_prefix("._") {
                    if music_file(Path::new(raw)) {
                        files.sidecars += 1
                    }
                } else if path.extension().is_some_and(|s| {
                    s.eq_ignore_ascii_case("m3u") || s.eq_ignore_ascii_case("m3u8")
                }) {
                    files.lists.push(path)
                }
            }
        }
    }
    files.songs.sort();
    files.lists.sort();
    Ok(files)
}
