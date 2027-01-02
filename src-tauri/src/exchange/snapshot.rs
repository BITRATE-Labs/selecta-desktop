//! The native reader only sees a private copy. The original DB, its WAL
//! and shared-memory sidecar are opened by the desktop for reading only.
pub mod beatgrid;
use super::*;
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, AtomicUsize, Ordering},
    thread,
    time::{Duration, Instant},
};

#[derive(Serialize, Deserialize)]
pub struct Index {
    pub schema: u32,
    pub items: HashMap<String, Exported>,
    // Local analysis references stay on the Rust side of the bridge.
    #[serde(default, skip_serializing)]
    pub analysis: HashMap<String, String>,
    #[serde(default, skip_serializing)]
    pub artwork: HashMap<String, String>,
    #[serde(skip)]
    pub provider_grids: beatport::GridSources,
    pub lists: Vec<List>,
    #[serde(default)]
    pub outline: Vec<Folder>,
    pub folders: usize,
    pub skipped_refs: usize,
    #[serde(default)]
    pub smart: usize,
    #[serde(skip)]
    pub unread: Unread,
}

pub fn standard() -> Option<PathBuf> {
    let base = PathBuf::from(std::env::var_os("APPDATA")?);
    [
        "Pioneer/rekordbox/master.db",
        "AlphaTheta/rekordbox/master.db",
    ]
    .into_iter()
    .map(|name| base.join(name))
    .find(|p| p.is_file())
}
/// Rekordbox's versioned settings folders, next to the library folder.
fn settings_folders() -> impl Iterator<Item = PathBuf> {
    let base = std::env::var_os("APPDATA").map(PathBuf::from);
    base.into_iter().flat_map(|base| {
        ["Pioneer", "AlphaTheta"]
            .into_iter()
            .flat_map(move |vendor| {
                ["rekordbox7", "rekordbox6", "rekordbox"].map(|v| base.join(vendor).join(v))
            })
    })
}
/// Rekordbox's cache of the account's Beatport streaming playlists.
pub fn beatport_cache() -> Option<PathBuf> {
    settings_folders()
        .map(|dir| dir.join(".cache/.beatport"))
        .find(|dir| dir.join("upl").is_file())
}
/// Rekordbox's saved preferences, as text.
pub fn settings() -> Option<String> {
    settings_folders().find_map(|dir| fs::read_to_string(dir.join("rekordbox3.settings")).ok())
}
fn parts(path: &Path) -> [PathBuf; 3] {
    ["", "-wal", "-shm"].map(|tail| {
        let mut p = path.as_os_str().to_owned();
        p.push(tail);
        PathBuf::from(p)
    })
}
pub fn fingerprint(db: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    // A new number reads the library again, for fields the saved index lacks:
    // v9 tells a file on a network drive from streaming.
    hash.update(b"second-rise-catalog-v9");
    hash.update(db.as_os_str().as_encoded_bytes());
    // Opening the application can change the shared-memory read marks.
    // Only a change to the database or its write-ahead log changes the index.
    for (i, p) in parts(db).iter().take(2).enumerate() {
        if i == 0 || p.try_exists()? {
            hash.update(stamp(p)?.as_bytes())
        }
        hash.update([0]);
    }
    Ok(hex::encode(hash.finalize()))
}
fn staged(
    db: &Path,
    temp: &Path,
    expected: &str,
    progress: &mut impl FnMut(usize, usize) -> Result<()>,
) -> Result<()> {
    const CHUNK: usize = 1024 * 1024;
    let mut buf = vec![0u8; CHUNK];
    for (i, input) in parts(db).into_iter().enumerate() {
        if i > 0 && !input.try_exists()? {
            continue;
        }
        let mut reader = fs::File::open(input)
            .context("The library is busy. Try again after it finishes saving.")?;
        let mut dest =
            fs::File::create(temp.join(["master.db", "master.db-wal", "master.db-shm"][i]))?;
        loop {
            progress(0, 0)?;
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            std::io::Write::write_all(&mut dest, &buf[..n])?;
        }
    }
    ensure!(
        fingerprint(db)? == expected,
        "Rekordbox was saving. Try again."
    );
    Ok(())
}
fn reader(
    app: &Path,
    scratch: &Path,
    sessions: bool,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<()> {
    let exe = app.join("LibraryReader.exe");
    ensure!(exe.is_file(), crate::missing_files(app));
    let mut command = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Keep the helper out of the foreground priority class.
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const BELOW_NORMAL: u32 = 0x00004000;
        command.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL);
    }
    command.arg(scratch);
    if sessions {
        command.arg("--sessions");
    }
    let mut child = command
        .current_dir(scratch)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("The library reader could not open")?;
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            ensure!(
                status.success(),
                "Couldn’t read this Rekordbox library. Try an XML export."
            );
            break;
        }
        let check = progress(0, 0);
        if check.is_err() || started.elapsed() > Duration::from_secs(180) {
            let _ = child.kill();
            let _ = child.wait();
            check?;
            bail!("The library reader timed out. Try refreshing later.")
        }
        thread::sleep(Duration::from_millis(55));
    }
    Ok(())
}
pub(super) fn safe_audio(path: &Path) -> bool {
    if !path.is_absolute()
        || path
            .components()
            .any(|p| p == std::path::Component::ParentDir)
    {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)))
            || path
                .to_string_lossy()
                .get(2..)
                .is_none_or(|s| s.contains(':'))
        {
            return false;
        }
    }
    // The names of a Mac's leftovers go through to `leftovers::drop_from`.
    selecta_engine::music_file(path) || leftovers::named(&path.to_string_lossy())
}
pub fn index_from(
    bytes: &[u8],
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<Index> {
    let mut index: Index =
        serde_json::from_slice(bytes).context("Cannot read the cached music index")?;
    ensure!(
        index.schema == 1
            && index
                .items
                .keys()
                .all(|s| s.starts_with("rb:") && s.len() < 120)
            && index
                .lists
                .iter()
                .all(|list| list.key.starts_with("rk-list-")
                    && list.ids.iter().all(|id| index.items.contains_key(id))),
        "Unknown or incomplete collection index"
    );
    let len = index.items.len();
    let (done, stop) = (AtomicUsize::new(0), AtomicBool::new(false));
    let mut rows: Vec<_> = index.items.values_mut().collect();
    std::thread::scope(|threads| {
        for part in rows.chunks_mut(len.div_ceil(8).max(1)) {
            threads.spawn(|| {
                for item in part {
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    check_file(item);
                    done.fetch_add(1, Ordering::Relaxed);
                }
            });
        }
        loop {
            let seen = done.load(Ordering::Relaxed);
            if let Err(e) = progress(seen, len) {
                stop.store(true, Ordering::Relaxed);
                return Err(e);
            }
            if seen == len {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    })?;
    Ok(index)
}
fn check_file(item: &mut Exported) {
    if !item.issue.is_empty() {
        return;
    }
    let path = Path::new(get(&item.fields, "Location"));
    if !safe_audio(path) {
        item.issue = "This entry needs a supported local audio file".into();
    } else if !path.is_file() {
        item.issue = "Original file unavailable. Connect its drive and refresh.".into();
    }
}
pub fn read(
    app: &Path,
    root: &Path,
    db: &Path,
    stamp: &str,
    lab: bool,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<(Index, Vec<u8>)> {
    let stage = tempfile::Builder::new()
        .prefix("selecta-library-")
        .tempdir_in(root)?;
    let bytes = if lab {
        // A lab cannot open the system database or run a third-party tool.
        ensure!(
            db.starts_with(root.join("Imports")),
            "Isolated library expected"
        );
        fs::read(db)?
    } else {
        staged(db, stage.path(), stamp, &mut progress)?;
        reader(app, stage.path(), false, &mut progress)?;
        fs::read(stage.path().join("library.json"))?
    };
    stage.close()?;
    let index = index_from(&bytes, progress)?;
    ensure!(
        fingerprint(db)? == stamp,
        "Rekordbox changed while reading. Try again after saving."
    );
    Ok((index, bytes))
}

// Only an invited set request opens history. The normal catalog and its
// saved index do not acquire listening history or pay for a second read.
pub(crate) fn sessions(
    app: &Path,
    root: &Path,
    db: &Path,
    stamp: &str,
) -> Result<serde_json::Value> {
    let stage = tempfile::Builder::new()
        .prefix("selecta-library-")
        .tempdir_in(root)?;
    ensure!(
        fingerprint(db)? == stamp,
        "Refresh the linked library first"
    );
    staged(db, stage.path(), stamp, &mut |_, _| Ok(()))?;
    reader(app, stage.path(), true, |_, _| Ok(()))?;
    let path = stage.path().join("library.json");
    ensure!(
        fs::metadata(&path)?.len() <= 4_000_000,
        "History is too large"
    );
    let rows: serde_json::Value = serde_json::from_slice(&fs::read(path)?)?;
    stage.close()?;
    ensure!(
        rows.is_array() && fingerprint(db)? == stamp,
        "Refresh the linked library first"
    );
    Ok(rows)
}

impl Default for Index {
    fn default() -> Self {
        Self {
            schema: 1,
            items: Default::default(),
            analysis: Default::default(),
            artwork: Default::default(),
            provider_grids: Default::default(),
            lists: vec![],
            outline: vec![],
            folders: 0,
            skipped_refs: 0,
            smart: 0,
            unread: Default::default(),
        }
    }
}
