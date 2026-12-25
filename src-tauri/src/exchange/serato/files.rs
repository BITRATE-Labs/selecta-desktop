//! All external file access starts from explicit user selections.
use super::*;
use std::{fs, path::Component};

#[derive(Clone, Copy)]
pub(super) enum Kind {
    Crate,
    Smart,
    Session,
    Legacy,
    Order,
    Sqlite,
}

pub(super) struct Input {
    pub path: PathBuf,
    pub kind: Kind,
    /// The drive its paths start from.
    pub volume: PathBuf,
    /// Damage here must not hide the rest. Only a file that was chosen
    /// itself, or the chosen library's own database, stops the import.
    pub lenient: bool,
}

pub(super) struct Inventory {
    pub files: Vec<Input>,
    pub stamp: String,
    /// Other drives whose library could not be read.
    pub unread: Vec<PathBuf>,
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
    if let Some(rest) = raw.strip_prefix("streaming://") {
        let service: String = rest
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        let name = match service.as_str() {
            "spotify" => "Spotify",
            "tidal" => "TIDAL",
            "soundcloud" => "SoundCloud",
            "beatport" => "Beatport",
            "beatsource" => "Beatsource",
            "applemusic" => "Apple Music",
            _ => "a streaming service",
        };
        bail!("This song streams from {name}. Selecta plays files on this computer");
    }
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

fn is_a(file: &Path, extension: &str) -> bool {
    file.extension()
        .is_some_and(|s| s.eq_ignore_ascii_case(extension))
        && !file
            .file_name()
            .is_some_and(|s| s.to_string_lossy().starts_with("._"))
}

/// The library is on the drive its songs are counted from, so it can also
/// name songs on other drives. A chosen music folder keeps everything there.
pub(super) fn automatic(source: &Path, volume: &Path) -> bool {
    source.ancestors().last() == Some(volume)
}

#[cfg(windows)]
pub(super) fn drives() -> Vec<PathBuf> {
    ('C'..='Z')
        .map(|d| PathBuf::from(format!("{d}:\\")))
        .filter(|root| local_drive(root).is_ok())
        .collect()
}
#[cfg(not(windows))]
pub(super) fn drives() -> Vec<PathBuf> {
    Vec::new()
}

/// The drive a file is on. Serato counts song paths from there, even when its
/// own folder is inside the Music folder.
pub(super) fn drive_of(path: &Path, drives: &[PathBuf]) -> Option<PathBuf> {
    let on = |drive: &&PathBuf| {
        path.ancestors()
            .any(|a| a.as_os_str().eq_ignore_ascii_case(drive.as_os_str()))
    };
    drives
        .iter()
        .find(on)
        .map(PathBuf::as_path)
        .or_else(|| path.ancestors().last())
        .filter(|root| root.is_absolute())
        .map(Path::to_owned)
}

/// This computer's `_Serato_` folders, home first. Up to version 3, songs on
/// another drive and their crates are kept in a folder on that drive.
pub(crate) fn installed() -> Vec<PathBuf> {
    #[cfg(windows)]
    let home = dirs::audio_dir();
    #[cfg(not(windows))]
    let home = None::<PathBuf>;
    home.into_iter()
        .chain(drives())
        .map(|root| root.join("_Serato_"))
        .filter(|dir| {
            selecta_engine::available_file(&dir.join("database V2"))
                || selecta_engine::available_folder(&dir.join("Subcrates"))
        })
        .collect()
}

/// The other parts of the same library. A backup or a copy stands alone.
pub(super) fn companions(source: &Path, volume: &Path) -> Vec<PathBuf> {
    let same = |p: &PathBuf| p.as_os_str().eq_ignore_ascii_case(source.as_os_str());
    if !automatic(source, volume) || !source.ends_with("_Serato_") {
        return Vec::new();
    }
    let mut all = installed();
    if !all.iter().any(same) {
        return Vec::new();
    }
    all.retain(|p| !same(p));
    all
}

fn exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

fn listed(dir: &Path, extension: &str) -> Result<Vec<PathBuf>> {
    if !exists(dir)? {
        return Ok(Vec::new());
    }
    plain(dir)?;
    ensure!(
        selecta_engine::available_folder(dir),
        "Choose a local crate folder"
    );
    let mut paths = Vec::new();
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if is_a(&path, extension) {
            ensure!(paths.len() < MAX_LISTS, "Too many crates in this folder");
            paths.push(path);
        }
    }
    paths.sort();
    Ok(paths)
}

fn library(source: &Path, volume: &Path, other: bool) -> Result<Vec<Input>> {
    let mut files = Vec::new();
    let mut add = |path: PathBuf, kind| {
        files.push(Input {
            path,
            kind,
            volume: volume.to_owned(),
            lenient: other || !matches!(kind, Kind::Legacy),
        });
    };
    let named = |name| {
        source
            .file_name()
            .is_some_and(|s| s.eq_ignore_ascii_case(name))
    };
    // Only choosing the whole folder opts in to the files beside the crates.
    // Choosing Subcrates alone never imports old rows from database V2.
    if named("Subcrates") || named("Crates") {
        for path in listed(source, "crate")? {
            add(path, Kind::Crate);
        }
        return Ok(files);
    }
    for (file, kind) in [
        ("database V2", Kind::Legacy),
        ("neworder.pref", Kind::Order),
    ] {
        let path = source.join(file);
        if exists(&path)? {
            add(path, kind);
        }
    }
    let sub = source.join("Subcrates");
    let sub = if exists(&sub)? {
        sub
    } else {
        source.join("Crates")
    };
    for (dir, extension, kind) in [
        (sub, "crate", Kind::Crate),
        (source.join("SmartCrates"), "scrate", Kind::Smart),
        (source.join("History/Sessions"), "session", Kind::Session),
    ] {
        for path in listed(&dir, extension)? {
            add(path, kind);
        }
    }
    Ok(files)
}

fn readable(input: &Input) -> Result<()> {
    plain(&input.path)?;
    ensure!(
        selecta_engine::available_file(&input.path),
        "A library file is unavailable"
    );
    Ok(())
}

pub(super) fn inventory(
    source: &Path,
    volume: &Path,
    others: &[PathBuf],
    drives: &[PathBuf],
) -> Result<Inventory> {
    plain(source)?;
    plain(volume)?;
    ensure!(
        selecta_engine::available_folder(volume),
        "Choose the root of a local music volume"
    );
    let mut files = Vec::new();
    let mut unread = Vec::new();
    let name = source.file_name().and_then(|s| s.to_str()).unwrap_or("");
    if selecta_engine::available_folder(source) {
        files = library(source, volume, false)?;
        for other in others {
            let root = drive_of(other, drives).context("Choose a Serato folder")?;
            match library(other, &root, true) {
                Ok(part) if part.iter().all(|f| readable(f).is_ok()) => files.extend(part),
                _ => unread.push(root),
            }
        }
    } else {
        let mut path = source.to_owned();
        let kind = if is_a(source, "crate") {
            Kind::Crate
        } else if is_a(source, "scrate") {
            Kind::Smart
        } else if name.eq_ignore_ascii_case("database V2") {
            Kind::Legacy
        } else if is_a(source, "sqlite") {
            // Serato shows master.sqlite. The file beside it only knows the
            // songs on the computer's own drive.
            let master = source.with_file_name("master.sqlite");
            if name.eq_ignore_ascii_case("root.sqlite") && exists(&master)? {
                path = master;
            }
            Kind::Sqlite
        } else {
            bail!("Choose a Serato folder, a crate, database V2 or master.sqlite")
        };
        files.push(Input {
            path,
            kind,
            volume: volume.to_owned(),
            lenient: false,
        });
    }
    ensure!(
        files
            .iter()
            .any(|f| !matches!(f.kind, Kind::Order | Kind::Session)),
        "No Serato crate or database found"
    );
    let mut hash = Sha256::new();
    hash.update(b"selecta-serato-v2\0");
    hash.update(volume.as_os_str().as_encoded_bytes());
    for root in &unread {
        hash.update(b"\0unread\0");
        hash.update(root.as_os_str().as_encoded_bytes());
    }
    for input in &files {
        readable(input)?;
        hash.update([0]);
        hash.update(input.path.as_os_str().as_encoded_bytes());
        hash.update([0]);
        hash.update(stamp(&input.path)?.as_bytes());
        // Serato's newest changes can still be in a file beside the database.
        #[cfg(windows)]
        if matches!(input.kind, Kind::Sqlite) {
            for side in crate::exchange::sqlite::pending(&input.path)? {
                hash.update(stamp(&side)?.as_bytes());
            }
        }
    }
    Ok(Inventory {
        files,
        stamp: hex::encode(hash.finalize()),
        unread,
    })
}
