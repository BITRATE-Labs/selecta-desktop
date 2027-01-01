//! Signed, side-by-side releases. User data never enters a release directory.
//! The first exe remains the launcher. A pending version gets one boot attempt.
//! It becomes active only after its window has been created successfully.
use super::*;
use std::{io::Write, time::SystemTime};
use tempfile::{Builder, NamedTempFile};
const PENDING: &str = "pending.json";
const STARTING: &str = "starting.json";
const ACTIVE: &str = "active.json";
const PRIOR: &str = "previous.json";

pub(super) fn write(path: &Path, bytes: &[u8]) -> Result<()> {
    let folder = path.parent().context("No folder for this setting")?;
    let mut t = NamedTempFile::new_in(folder)?;
    t.write_all(bytes)?;
    t.as_file().sync_all()?;
    t.persist(path).map_err(|e| e.error)?;
    Ok(())
}

pub(super) struct Store {
    pub top: PathBuf,
    pub key: [u8; 32],
}
impl Store {
    pub fn new(base: &Path, key: [u8; 32]) -> Self {
        Self {
            top: base.join("Versions"),
            key,
        }
    }
    fn read(&self, slot: &str) -> Result<(Release, Vec<u8>)> {
        regular_directory(&self.top)?;
        let bytes = read_small(&self.top.join(slot), MAX_ENVELOPE)?;
        Ok((Release::read(&self.key, &bytes)?, bytes))
    }
    pub fn pending(&self) -> Option<Release> {
        self.read(PENDING).ok().map(|p| p.0)
    }
    pub fn cancel(&self) -> Result<()> {
        if self.top.try_exists()? {
            regular_directory(&self.top)?;
            let path = self.top.join(PENDING);
            if path.try_exists()? {
                fs::remove_file(path)?
            }
        }
        Ok(())
    }
    pub fn stage(
        &self,
        receipt: &[u8],
        current: &Build,
        step: &dyn Fn(Step),
        download: impl FnOnce(&mut fs::File) -> Result<()>,
    ) -> Result<Release> {
        let release = Release::read(&self.key, receipt)?;
        ensure!(
            release.version() > Version::parse(&current.app)?,
            "This version is already installed"
        );
        if !self.top.try_exists()? {
            fs::create_dir(&self.top)?
        }
        regular_directory(&self.top)?;
        for slot in [ACTIVE, STARTING, PENDING] {
            if let Ok((other, _)) = self.read(slot) {
                ensure!(
                    release.version() > other.version()
                        || (release.archive == other.archive && release.release == other.release),
                    "A newer or different release is already here"
                );
            }
        }
        let dest = self.top.join(&release.archive);
        step(Step::Check);
        if !dest.try_exists()? {
            let scratch = Builder::new().prefix("check-").tempdir_in(&self.top)?;
            let zip = scratch.path().join("download.zip");
            let mut f = fs::File::create_new(&zip)?;
            step(Step::Download);
            download(&mut f)?;
            f.sync_all()?;
            drop(f);
            let bundle = scratch.path().join("app");
            step(Step::Check);
            release.unpack(&zip, &bundle, || step(Step::Install))?;
            fs::rename(bundle, &dest)?;
        }
        release.verify(&dest)?;
        Ok(release)
    }
    /// Only this step selects a verified version for the next launch.
    pub fn schedule(&self, receipt: &[u8]) -> Result<()> {
        write(&self.top.join(PENDING), receipt)
    }
    fn inspect(&self, slot: &str, base: &Version) -> Option<(Release, PathBuf)> {
        let (release, _) = self.read(slot).ok()?;
        if &release.version() <= base {
            return None;
        }
        let dest = self.top.join(&release.archive);
        release.verify(&dest).ok()?;
        Some((release, dest))
    }
    fn active(&self, installed: &Version) -> Option<(Release, PathBuf)> {
        self.inspect(ACTIVE, installed)
            .or_else(|| self.inspect(PRIOR, installed))
    }
    /// The version to open. The tray never spends a waiting update's one boot
    /// attempt, because it has no window to prove. The next window does.
    pub fn next(&self, installed: &Version, tray: bool) -> Option<PathBuf> {
        let active = self.active(installed);
        if tray {
            return active.map(|v| v.1);
        }
        let floor = active
            .as_ref()
            .map_or_else(|| installed.clone(), |v| v.0.version());
        if let Some((_, dest)) = self.inspect(PENDING, &floor)
            && fs::rename(self.top.join(PENDING), self.top.join(STARTING)).is_ok()
        {
            return Some(dest);
        }
        active.map(|v| v.1)
    }
    fn matches(&self, dir: &Path, release: &Release, build: &Build) -> bool {
        self.top.join(&release.archive) == dir && &release.release == build
    }
    /// Once this version is the active one, no start falls back to an earlier
    /// one. The original program still opens if this one is damaged.
    pub fn tidy(&self, dir: &Path, start: SystemTime) {
        let named = |slot| self.read(slot).ok().map(|(r, _)| r.archive);
        if named(ACTIVE).is_none_or(|active| self.top.join(active) != dir) {
            return;
        }
        let Ok(unpacked) = fs::metadata(dir).and_then(|m| m.created()) else {
            return;
        };
        // A later download can wait for the DJ's choice without any slot.
        let kept = [named(STARTING), named(PENDING)];
        cleanup::sweep(&self.top, "SHA256SUMS.txt", |name, made| {
            made < unpacked && manifest::digest(name) && !kept.iter().flatten().any(|k| k == name)
        });
        // Selecta closed during these downloads.
        cleanup::sweep(&self.top, "download.zip", |name, made| {
            made < start && name.starts_with("check-")
        });
    }
    pub fn started(&self, dir: &Path, build: &Build) -> Result<()> {
        if let Ok((pending, _)) = self.read(STARTING)
            && self.matches(dir, &pending, build)
        {
            if let Ok((old, receipt)) = self.read(ACTIVE) {
                ensure!(
                    old.version() < pending.version(),
                    "This version is already installed"
                );
                if old.verify(&self.top.join(&old.archive)).is_ok() {
                    write(&self.top.join(PRIOR), &receipt)?;
                }
            }
            fs::rename(self.top.join(STARTING), self.top.join(ACTIVE))?;
        }
        Ok(())
    }
    // Reject direct starts from unknown or incomplete version folders. The
    // launcher or an earlier start has read what is in the files.
    pub fn installed(&self, dir: &Path, build: &Build) -> Result<()> {
        for slot in [STARTING, ACTIVE, PRIOR] {
            if let Ok((r, _)) = self.read(slot)
                && self.matches(dir, &r, build)
            {
                return r.complete(dir).map(drop);
            }
        }
        bail!("Open Selecta.exe in the original folder to finish updating")
    }
}

pub(crate) enum Launch {
    Forwarded,
    Local(PathBuf),
}
/// Never invoked for --lab. The signing key is pinned at compile time.
pub(crate) fn launch(dir: &Path) -> Result<Launch> {
    let base = selecta_room::version::portable_base(dir);
    let Some((_, key)) = production() else {
        ensure!(base == dir, "Open Selecta.exe in the original folder");
        return Ok(Launch::Local(selecta_room::version::data_dir(base)));
    };
    let store = Store::new(base, key);
    if base != dir {
        store.installed(dir, &Build::default())?;
    } else if let Some(next) = store.next(
        &Version::parse(selecta_room::version::APP)?,
        crate::tray::requested(&std::env::args_os().collect::<Vec<_>>()),
    ) && spawn_with_invite(&next, crate::invite::argument()?, true).is_ok()
    {
        return Ok(Launch::Forwarded);
    }
    Ok(Launch::Local(selecta_room::version::data_dir(base)))
}
pub(super) fn spawn(dir: &Path) -> std::io::Result<()> {
    spawn_with_invite(dir, None, false)
}
/// Open the window from the tray, in the version that is running. Only the
/// original launcher can start a waiting update.
pub(crate) fn open_window(dir: &Path) -> std::io::Result<()> {
    let base = selecta_room::version::portable_base(dir);
    let waiting = production().is_some_and(|(_, key)| Store::new(base, key).pending().is_some());
    spawn(if waiting { base } else { dir })
}
/// Start this same version in the tray. A launcher from before tray mode
/// drops `--tray` and would open a window with sound, so do not go through it.
pub(crate) fn open_tray(dir: &Path) -> std::io::Result<()> {
    start(command(dir).arg("--tray"), dir)
}
fn command(dir: &Path) -> std::process::Command {
    std::process::Command::new(dir.join("Selecta.exe"))
}
/// `forward` passes `--agent-access` or `--tray` on to the staged version,
/// which checks it.
fn spawn_with_invite(
    dir: &Path,
    target: Option<crate::invite::Activation>,
    forward: bool,
) -> std::io::Result<()> {
    let mut command = command(dir);
    if let Some(target) = target {
        command.arg("--invite").arg(target.uri());
    } else if forward
        && std::env::args_os()
            .nth(1)
            .is_some_and(|a| a == "--agent-access" || a == "--tray")
    {
        command.args(std::env::args_os().skip(1));
    }
    start(&mut command, dir)
}
fn start(command: &mut std::process::Command, dir: &Path) -> std::io::Result<()> {
    command.current_dir(dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.spawn().map(drop)
}
pub(crate) fn started(dir: &Path) -> Result<()> {
    let base = selecta_room::version::portable_base(dir);
    let store = production()
        .filter(|_| base != dir)
        .map(|(_, key)| Store::new(base, key));
    if let Some(store) = &store {
        store.started(dir, &Build::default())?
    }
    let (dir, now) = (dir.to_owned(), SystemTime::now());
    // A start never waits for this, or fails because of it.
    let _ = std::thread::Builder::new()
        .name("old-versions".into())
        .spawn(move || {
            if let Some(store) = store {
                store.tidy(&dir, now)
            }
            if selecta_room::version::installed(&dir) {
                cleanup::installed(selecta_room::version::portable_base(&dir))
            }
        });
    Ok(())
}
