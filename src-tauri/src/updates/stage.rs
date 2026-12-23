//! Signed, side-by-side releases. User data never enters a release directory.
//! The first exe remains the launcher. A pending version gets one boot attempt.
//! It becomes active only after its window has been created successfully.
use super::*;
use std::io::Write;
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
        if !dest.try_exists()? {
            let scratch = Builder::new().prefix("check-").tempdir_in(&self.top)?;
            let zip = scratch.path().join("download.zip");
            let mut f = fs::File::create_new(&zip)?;
            download(&mut f)?;
            f.sync_all()?;
            drop(f);
            let bundle = scratch.path().join("app");
            release.unpack(&zip, &bundle)?;
            fs::rename(bundle, &dest)?;
        }
        release.verify(&dest)?;
        write(&self.top.join(PENDING), receipt)?;
        Ok(release)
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
    pub fn next(&self, installed: &Version) -> Option<PathBuf> {
        let active = self
            .inspect(ACTIVE, installed)
            .or_else(|| self.inspect(PRIOR, installed));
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
    // Reject direct starts from unknown or incomplete version folders.
    pub fn installed(&self, dir: &Path, build: &Build) -> Result<()> {
        for slot in [STARTING, ACTIVE, PRIOR] {
            if let Ok((r, _)) = self.read(slot)
                && self.matches(dir, &r, build)
            {
                return r.verify(dir);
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
    } else if let Some(next) = store.next(&Version::parse(selecta_room::version::APP)?)
        && spawn_with_invite(&next, crate::invite::argument()?).is_ok()
    {
        return Ok(Launch::Forwarded);
    }
    Ok(Launch::Local(selecta_room::version::data_dir(base)))
}
pub(super) fn spawn(dir: &Path) -> std::io::Result<()> {
    spawn_with_invite(dir, None)
}
fn spawn_with_invite(dir: &Path, code: Option<String>) -> std::io::Result<()> {
    let mut command = std::process::Command::new(dir.join("Selecta.exe"));
    if let Some(code) = code {
        command
            .arg("--invite")
            .arg(format!("selecta://join/{code}"));
    }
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
    if base != dir
        && let Some((_, key)) = production()
    {
        Store::new(base, key).started(dir, &Build::default())?
    }
    Ok(())
}
