//! All external file access starts from explicit user selections.
use super::*;
use std::{fs, path::Component};

#[derive(Clone, Copy)]
pub(super) enum Kind {
    Crate,
    Legacy,
    Order,
    Sqlite,
}

pub(super) struct Input {
    pub path: PathBuf,
    pub kind: Kind,
}

pub(super) struct Inventory {
    pub files: Vec<Input>,
    pub stamp: String,
}

fn valid_part(part: &str) -> bool {
    let stem = part
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let numbered = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"));
    !part.is_empty()
        && !part.ends_with([' ', '.'])
        && !part.contains([':', '<', '>', '|', '"', '?', '*', '\\', '/'])
        && !part.chars().any(char::is_control)
        && !matches!(
            stem.as_str(),
            "CON" | "CONIN$" | "CONOUT$" | "PRN" | "AUX" | "NUL"
        )
        && !numbered.is_some_and(|n| {
            n.len() == 1 && n.as_bytes()[0].is_ascii_digit() || matches!(n, "¹" | "²" | "³")
        })
}

pub(super) fn relative(raw: &str) -> Result<PathBuf> {
    ensure!(
        raw.split(['/', '\\']).all(valid_part),
        "This reference is not a local volume path"
    );
    let path: PathBuf = raw.split(['/', '\\']).collect();
    ensure!(
        selecta_engine::music_file(&path),
        "This track needs a supported local audio file"
    );
    Ok(path)
}

#[cfg(windows)]
fn local_drive(path: &Path) -> Result<()> {
    use std::path::Prefix;
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        bail!("Select a local drive")
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        bail!("Select a local drive")
    };
    let root = [u16::from(letter), b':' as u16, b'\\' as u16, 0];
    // SAFETY: NUL-terminated UTF-16 drive root valid for this call. Only
    // removable, fixed and RAM disks qualify. Mapped shares fail closed.
    let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
    ensure!(matches!(kind, 2 | 3 | 6), "Select a connected local drive");
    Ok(())
}

pub(super) fn plain(path: &Path) -> Result<()> {
    ensure!(path.is_absolute(), "Choose an absolute local path");
    #[cfg(windows)]
    local_drive(path)?;
    let mut walked = PathBuf::new();
    for part in path.components() {
        walked.push(part);
        match part {
            Component::Prefix(_) | Component::RootDir => continue,
            Component::Normal(name) if name.to_str().is_some_and(valid_part) => {}
            _ => bail!("Invalid local path"),
        }
        let meta = fs::symlink_metadata(&walked)
            .context("Original file unavailable. Connect the drive and refresh")?;
        ensure!(!meta.is_symlink(), "Choose the original file directly");
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            ensure!(
                meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
                "This library needs local files without junctions or cloud placeholders"
            );
        }
    }
    Ok(())
}

fn is_crate(file: &Path) -> bool {
    file.extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("crate"))
        && !file
            .file_name()
            .is_some_and(|s| s.to_string_lossy().starts_with("._"))
}

fn exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

pub(super) fn closed(db: &Path) -> Result<()> {
    for suffix in ["-wal", "-journal"] {
        let mut sidecar = db.as_os_str().to_owned();
        sidecar.push(suffix);
        match fs::symlink_metadata(sidecar) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => (),
            Ok(meta) if meta.is_file() && meta.len() == 0 => (),
            _ => bail!("Close Serato and choose a saved snapshot with no pending journal"),
        }
    }
    Ok(())
}

pub(super) fn inventory(source: &Path, volume: &Path) -> Result<Inventory> {
    plain(source)?;
    plain(volume)?;
    ensure!(
        selecta_engine::available_folder(volume),
        "Choose the root of a local music volume"
    );
    let mut files = Vec::new();
    let name = source.file_name().and_then(|s| s.to_str()).unwrap_or("");
    if selecta_engine::available_folder(source) {
        let sub = if name.eq_ignore_ascii_case("Subcrates") || name.eq_ignore_ascii_case("Crates") {
            source.to_owned()
        } else {
            // Only this selection opts in to adjacent legacy files. Selecting
            // Subcrates alone never imports old rows from database V2.
            for (file, kind) in [
                ("database V2", Kind::Legacy),
                ("neworder.pref", Kind::Order),
            ] {
                let path = source.join(file);
                if exists(&path)? {
                    files.push(Input { path, kind });
                }
            }
            let sub = source.join("Subcrates");
            if exists(&sub)? {
                sub
            } else {
                source.join("Crates")
            }
        };
        if exists(&sub)? {
            plain(&sub)?;
            ensure!(
                selecta_engine::available_folder(&sub),
                "Choose a local crate folder"
            );
            let mut paths = Vec::new();
            for entry in fs::read_dir(sub)? {
                let path = entry?.path();
                if is_crate(&path) {
                    ensure!(paths.len() < MAX_LISTS, "Too many crates in this folder");
                    paths.push(path);
                }
            }
            paths.sort();
            files.extend(paths.into_iter().map(|path| Input {
                path,
                kind: Kind::Crate,
            }));
        }
    } else {
        let kind = if is_crate(source) {
            Kind::Crate
        } else if name.eq_ignore_ascii_case("database V2") {
            Kind::Legacy
        } else if source
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("sqlite"))
        {
            closed(source)?;
            Kind::Sqlite
        } else {
            bail!("Choose a Serato folder, .crate file, database V2 or closed SQLite snapshot")
        };
        files.push(Input {
            path: source.to_owned(),
            kind,
        });
    }
    ensure!(
        files.iter().any(|f| !matches!(f.kind, Kind::Order)),
        "No Serato crate or database found"
    );
    let mut hash = Sha256::new();
    hash.update(b"selecta-serato-v1\0");
    hash.update(volume.as_os_str().as_encoded_bytes());
    for input in &files {
        plain(&input.path)?;
        ensure!(
            selecta_engine::available_file(&input.path),
            "A library file is unavailable"
        );
        hash.update([0]);
        hash.update(input.path.as_os_str().as_encoded_bytes());
        hash.update([0]);
        hash.update(stamp(&input.path)?.as_bytes());
    }
    Ok(Inventory {
        files,
        stamp: hex::encode(hash.finalize()),
    })
}
