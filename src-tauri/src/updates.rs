//! Optional updates for installed and portable Windows copies. Only a distributor's
//! compiled-in HTTPS feed and public key can supply a production release.
mod manifest;
mod stage;
#[cfg(test)]
mod tests;
use anyhow::{Context, Result, bail, ensure};
use manifest::{MAX_ENVELOPE, Release, read_small, regular_directory};
use parking_lot::Mutex;
use selecta_room::version::Build;
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use stage::Store;
pub(crate) use stage::{Launch, launch, open_tray, open_window, started};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use url::Url;

fn endpoint(url: &str, key: &str) -> Option<(Url, [u8; 32])> {
    let parsed = Url::parse(url).ok()?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port_or_known_default() != Some(443)
        || parsed.host_str().is_none()
        || !parsed.path().ends_with("/channel.json")
        || parsed.fragment().is_some()
        || parsed.query().is_some()
    {
        return None;
    }
    let bytes = hex::decode(key.trim()).ok()?.try_into().ok()?;
    let signer = ed25519_dalek::VerifyingKey::from_bytes(&bytes).ok()?;
    (!signer.is_weak()).then_some((parsed, bytes))
}
/// The public channel committed in update-channel.json. To test against
/// another feed, set SELECTA_DESKTOP_UPDATE_FEED and _KEY for the build.
fn production() -> Option<(Url, [u8; 32])> {
    let set = |v: Option<&'static str>| v.filter(|v| !v.is_empty());
    if let (Some(feed), Some(key)) = (
        set(option_env!("SELECTA_DESKTOP_UPDATE_FEED")),
        set(option_env!("SELECTA_DESKTOP_UPDATE_KEY")),
    ) {
        return endpoint(feed, key);
    }
    let channel: Value = serde_json::from_str(include_str!("../update-channel.json")).ok()?;
    endpoint(channel["feed"].as_str()?, channel["key"].as_str()?)
}

/// Inspect the actual executable before signing a release. No profile, window
/// or network request is needed. Never take the channel from the caller.
pub(crate) fn report_channel(dir: &Path) -> Result<()> {
    let channel = production().map(|(url, key)| {
        json!({
            "feed": url.as_str(), "key": hex::encode(key)
        })
    });
    let report = fs::File::create_new(dir.join("update-channel.json"))?;
    serde_json::to_writer(
        report,
        &json!({"build": Build::default(), "channel": channel, "kind": crate::flags::kind()}),
    )?;
    Ok(())
}

enum Feed {
    Online(Url),
    Fixture(PathBuf),
}
impl Feed {
    fn notice(&self) -> Result<Vec<u8>> {
        match self {
            Self::Fixture(path) => read_small(&path.join("channel.json"), MAX_ENVELOPE),
            Self::Online(url) => {
                let mut data = Vec::new();
                ensure!(
                    crate::https::public_file(url, MAX_ENVELOPE, &mut data)? == 200,
                    "Could not reach the update channel"
                );
                Ok(data)
            }
        }
    }
    // The archive sits beside the notice, as assets of the same GitHub release.
    fn download(&self, r: &Release, output: &mut dyn Write) -> Result<()> {
        const NAME: &str = "Selecta-win-x64.zip";
        match self {
            Self::Fixture(path) => {
                let file = fs::File::open(path.join(NAME))?;
                std::io::copy(&mut file.take((r.bytes + 1) as u64), output)?;
            }
            Self::Online(url) => ensure!(
                crate::https::public_file(&url.join(NAME)?, r.bytes, output)? == 200,
                "The update package is unavailable"
            ),
        }
        Ok(())
    }
}

/// Check the pinned endpoint and Windows policy without starting a session.
/// Full verification extracts only into a temporary folder.
pub(crate) fn verify_online(full: bool) -> Result<Value> {
    let exe = std::env::current_exe()?;
    let dir = exe.parent().context("Missing program folder")?;
    let updates = Updates::new(&selecta_room::version::data_dir(dir), "", dir);
    let (feed, store) = updates
        .origin
        .as_ref()
        .context("No update channel in this build")?;
    let release = Release::read(&store.key, &feed.notice()?)?;
    if full {
        let scratch = tempfile::tempdir()?;
        let archive = scratch.path().join("download.zip");
        let mut dest = fs::File::create_new(&archive)?;
        feed.download(&release, &mut dest)?;
        drop(dest);
        release.unpack(&archive, &scratch.path().join("app"))?;
    }
    Ok(json!({
        "current":updates.current, "release":release.release,
        "policy":updates.settings()["policy"], "installed":selecta_room::version::installed(dir),
        "signatureVerified":true, "archiveVerified":full, "archive":release.archive,
        "compatible":release.compatible(&updates.current)
    }))
}

#[derive(Default, Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Policy {
    Auto,
    Notify,
    #[default]
    Off,
}
struct Local {
    mode: Policy,
    available: Option<Release>,
    pending: bool,
    checked: bool,
    generation: u64,
    restart: bool,
}
pub struct Updates {
    path: PathBuf,
    origin: Option<(Feed, Store)>,
    isolated: bool,
    current: Build,
    state: Mutex<Local>,
    job: Mutex<()>,
}
impl Updates {
    pub fn new(root: &Path, qa: &str, app_dir: &Path) -> Self {
        let mut current = Build::default();
        let isolated = !qa.is_empty();
        let origin = match qa {
            "" => production().map(|(url, key)| {
                (
                    Feed::Online(url),
                    Store::new(selecta_room::version::portable_base(app_dir), key),
                )
            }),
            "updates-one" | "updates-review" => {
                // Simulate an older installation for the signed test package.
                // A fixture can only be unpacked under the isolated test tree.
                if qa == "updates-one" {
                    current.app = "0.0.0".to_owned()
                }
                let folder = root.join("Fixtures");
                read_small(&folder.join("public.hex"), 80)
                    .ok()
                    .and_then(|data| hex::decode(std::str::from_utf8(&data).ok()?.trim()).ok())
                    .and_then(|data| data.try_into().ok())
                    .map(|key| (Feed::Fixture(folder), Store::new(root, key)))
            }
            _ => None,
        };
        let path = root.join("updates.json");
        let mode = if origin.is_none() {
            Policy::Off
        } else if !isolated && matches!(path.try_exists(), Ok(false)) {
            Policy::Auto
        } else {
            read_small(&path, 128)
                .ok()
                .and_then(|data| serde_json::from_slice(&data).ok())
                .unwrap_or_default()
        };
        let available = origin
            .as_ref()
            .and_then(|(_, store)| store.pending())
            .filter(|r| Version::parse(&current.app).is_ok_and(|v| r.version() > v));
        Self {
            path,
            origin,
            isolated,
            current,
            state: Mutex::new(Local {
                mode,
                pending: available.is_some(),
                available,
                checked: false,
                generation: 0,
                restart: false,
            }),
            job: Mutex::new(()),
        }
    }
    pub fn settings(&self) -> Value {
        let busy = self.job.is_locked();
        let state = self.state.lock();
        let update=state.available.as_ref().map(|r|json!({
            "build":r.release,"bytes":r.bytes,"notes":r.notes,"digest":r.selection(),"compatible":r.compatible(&self.current)
        }));
        json!({"current":self.current,"configured":self.origin.is_some(),"isolated":self.isolated,
            "policy":state.mode,"update":update,"pending":state.pending,"checked":state.checked,"busy":busy})
    }
    pub fn handle(&self, v: &Value, idle: impl Fn() -> bool) -> Result<Value> {
        let op = v["action"].as_str().unwrap_or("status");
        match op {
            "status" => {}
            "policy" | "cancel" => {
                let mut state = self.state.lock();
                let (_, store) = self
                    .origin
                    .as_ref()
                    .context("No update channel in this build")?;
                if op == "policy" {
                    let mode: Policy = serde_json::from_value(v["policy"].clone())?;
                    if mode == Policy::Off {
                        store.cancel()?;
                        state.pending = false;
                    }
                    stage::write(&self.path, &serde_json::to_vec(&mode)?)?;
                    state.mode = mode;
                } else {
                    store.cancel()?;
                    state.pending = false;
                }
                state.generation += 1;
            }
            "restart" => {
                ensure!(
                    !self.isolated && self.origin.is_some(),
                    "Open Selecta again to finish updating"
                );
                let mut state = self.state.lock();
                ensure!(state.pending, "No update is ready");
                state.restart = true;
            }
            "check" | "prepare" | "startup" => {
                let _guard = self
                    .job
                    .try_lock()
                    .context("An update check is already in progress")?;
                self.check(op, v["digest"].as_str(), idle)?;
            }
            _ => bail!("Unknown update option"),
        }
        Ok(self.settings())
    }
    pub fn restarting(&self) -> bool {
        self.state.lock().restart
    }
    /// The window stayed open after a restart request, so finish normally.
    pub fn keep_running(&self) {
        self.state.lock().restart = false;
    }
    /// On exit after a restart request, the original launcher boots the
    /// pending version with the usual one-attempt rollback.
    /// Returns whether the launcher was started.
    pub fn relaunch(&self) -> Result<bool> {
        let state = self.state.lock();
        if !(state.restart && state.pending) {
            return Ok(false);
        }
        let (_, store) = self.origin.as_ref().context("No update channel")?;
        stage::spawn(store.top.parent().context("Missing program folder")?)?;
        Ok(true)
    }
    fn check(&self, op: &str, digest: Option<&str>, idle: impl Fn() -> bool) -> Result<()> {
        let (mode, generation, pending) = {
            let s = self.state.lock();
            (s.mode, s.generation, s.pending)
        };
        let auto = op == "startup";
        if auto && (self.isolated || mode == Policy::Off || pending || !idle()) {
            return Ok(());
        }
        let (feed, store) = self
            .origin
            .as_ref()
            .context("No update channel in this build")?;
        ensure!(!pending, "An update is ready for the next launch");
        ensure!(idle(), "Check for updates between sets, outside a room");
        let receipt = feed.notice()?;
        let r = Release::read(&store.key, &receipt)?;
        let newer = r.version() > Version::parse(&self.current.app)?;
        {
            let mut state = self.state.lock();
            ensure!(state.generation == generation, "Update canceled");
            state.available = newer.then(|| r.clone());
            state.checked = true;
        }
        let requested = op == "prepare";
        if requested {
            ensure!(
                newer && digest == Some(r.selection().as_str()),
                "The release changed. Review the new version first."
            )
        }
        if requested || (newer && auto && mode == Policy::Auto && r.compatible(&self.current)) {
            let permitted = || self.state.lock().generation == generation && idle();
            ensure!(permitted(), "Update paused. Try again between sets.");
            let ready = store.stage(&receipt, &self.current, |out| {
                let mut download = Download {
                    out,
                    permitted: &permitted,
                };
                feed.download(&r, &mut download)
            })?;
            let mut state = self.state.lock();
            if state.generation != generation || !idle() {
                store.cancel()?;
                bail!("Update canceled. Try again between sets.")
            }
            state.pending = true;
            state.available = Some(ready);
        }
        Ok(())
    }
}
struct Download<'a> {
    out: &'a mut fs::File,
    permitted: &'a dyn Fn() -> bool,
}
impl Write for Download<'_> {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if !(self.permitted)() {
            return Err(std::io::Error::other(
                "Update canceled. Try again between sets.",
            ));
        }
        self.out.write(bytes)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.out.flush()
    }
}
