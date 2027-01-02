//! Optional updates for installed and portable Windows copies. Only a distributor's
//! compiled-in HTTPS feed and public key can supply a production release.
mod cleanup;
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
    time::{Duration, Instant},
};
use url::Url;

fn endpoint(url: &str, key: &str) -> Option<(Url, [u8; 32])> {
    let parsed = Url::parse(url).ok()?;
    let online = parsed.scheme() == "https" && parsed.port_or_known_default() == Some(443);
    if !(online || crate::https::stand_in(&parsed))
        || !parsed.username().is_empty()
        || parsed.password().is_some()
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
        &json!({
            "build": Build::default(), "kind": crate::flags::kind(), "features": {
                "ask": bundled(|name, _| name.starts_with("/assets/panel-")),
                "discord": crate::desk::discord_built_in(),
                "usage": crate::analytics::built_in(),
                "updates": channel.is_some(),
            }, "channel": channel,
        }),
    )?;
    Ok(())
}

/// Looks through the window's own files, as they are inside this program.
pub(crate) fn bundled(found: impl Fn(&str, &[u8]) -> bool) -> bool {
    let context = crate::context();
    let assets = context.assets();
    assets.iter().any(|(name, _)| {
        name.ends_with(".js")
            && assets
                .get(&name.as_ref().into())
                .is_some_and(|text| found(&name, &text))
    })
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
        release.unpack(&archive, &scratch.path().join("app"), || {})?;
    }
    Ok(json!({
        "current":updates.current, "release":release.release,
        "policy":updates.settings()["policy"], "installed":selecta_room::version::installed(dir),
        "signatureVerified":true, "archiveVerified":full, "archive":release.archive,
        "compatible":release.compatible(&updates.current)
    }))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Policy {
    Auto,
    Notify,
    Off,
}
/// What an update is doing now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Step {
    Download,
    Check,
    Install,
}
impl Step {
    fn line(self) -> &'static str {
        match self {
            Self::Download => "downloading",
            Self::Check => "checking",
            Self::Install => "installing",
        }
    }
    fn failed(self) -> &'static str {
        match self {
            Self::Download => "Download failed",
            Self::Check => "Check failed",
            Self::Install => "Install failed",
        }
    }
}
struct Local {
    mode: Policy,
    available: Option<Release>,
    /// Signed notice awaiting automatic download. No second channel request.
    deferred: Option<Vec<u8>>,
    /// The files are verified. Only pending selects them for the next launch.
    downloaded: bool,
    pending: bool,
    checked: bool,
    /// Per cent, while an update downloads.
    progress: Option<u8>,
    step: Option<Step>,
    generation: u64,
    /// Never persisted, and only asked of a desk at rest.
    restart: bool,
}

/// The release, signed notice and cancellation generation stay together from
/// discovery to selection. Only a deferred transfer stores the notice for later.
struct Notice {
    release: Release,
    receipt: Vec<u8>,
    generation: u64,
}

impl Local {
    /// Publish the offer immediately. Return the notice only when the caller
    /// requested a transfer of this same release.
    fn review(
        &mut self,
        notice: Notice,
        newer: bool,
        op: &str,
        digest: Option<&str>,
    ) -> Result<Option<Notice>> {
        ensure!(self.generation == notice.generation, "Update canceled");
        // Don't re-arm a canceled update at every automatic check.
        self.downloaded = self.downloaded
            && newer
            && self
                .available
                .as_ref()
                .is_some_and(|previous| previous.selection() == notice.release.selection());
        self.available = newer.then(|| notice.release.clone());
        self.checked = true;
        if matches!(op, "startup" | "check") {
            self.deferred =
                (newer && self.mode == Policy::Auto && op == "startup" && !self.downloaded)
                    .then_some(notice.receipt);
            return Ok(None);
        }
        self.deferred = None;
        ensure!(
            newer && (op == "download" || digest == Some(notice.release.selection().as_str())),
            "The release changed. Review the new version first."
        );
        Ok(Some(notice))
    }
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
        } else {
            // Only a DJ turns updates off. A missing or damaged file does not.
            read_small(&path, 128)
                .ok()
                .and_then(|data| serde_json::from_slice(&data).ok())
                .unwrap_or(if isolated { Policy::Off } else { Policy::Auto })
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
                deferred: None,
                downloaded: available.is_some(),
                pending: available.is_some(),
                available,
                checked: false,
                progress: None,
                step: None,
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
            "policy":state.mode,"update":update,"pending":state.pending,"checked":state.checked,"busy":busy,"progress":state.progress,"step":state.step,
            "deferred":state.deferred.is_some(),"downloaded":state.downloaded})
    }
    pub fn handle(&self, v: &Value, idle: impl Fn() -> bool) -> Result<Value> {
        let op = v["action"].as_str().unwrap_or("status");
        match op {
            "status" => {}
            "policy" => self.change_policy(Some(&v["policy"]))?,
            "cancel" => self.change_policy(None)?,
            "restart" => {
                ensure!(
                    !self.isolated && self.origin.is_some(),
                    "Open Selecta again to finish updating"
                );
                ensure!(idle(), "The session changed. Review the update again.");
                let mut state = self.state.lock();
                ensure!(state.pending, "No update is ready");
                ensure!(
                    state
                        .available
                        .as_ref()
                        .is_some_and(|r| v["digest"] == r.selection()),
                    "The release changed. Review the new version first."
                );
                state.restart = true;
            }
            "check" | "prepare" | "startup" | "download" => {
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
    /// Cancel interrupts a job without changing the saved preference. Policy
    /// changes also interrupt a job, but only Off removes a pending selection.
    fn change_policy(&self, value: Option<&Value>) -> Result<()> {
        let mut state = self.state.lock();
        let (_, store) = self
            .origin
            .as_ref()
            .context("No update channel in this build")?;
        let mode = value
            .map(|v| serde_json::from_value(v.clone()))
            .transpose()?;
        if matches!(mode, None | Some(Policy::Off)) {
            store.cancel()?;
            state.pending = false;
        }
        if let Some(mode) = mode {
            stage::write(&self.path, &serde_json::to_vec(&mode)?)?;
            state.mode = mode;
        }
        if !state.pending {
            state.restart = false;
        }
        state.deferred = None;
        state.generation += 1;
        Ok(())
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
        let automatic = matches!(op, "startup" | "download");
        if automatic && (self.isolated || mode == Policy::Off || pending) {
            return Ok(());
        }
        let (feed, store) = self
            .origin
            .as_ref()
            .context("No update channel in this build")?;
        ensure!(!pending, "An update is ready for the next launch");
        // Discovery returns immediately. The window can show the offer before
        // the transfer starts, even on a slow connection.
        let receipt = if op == "download" {
            let mut state = self.state.lock();
            let Some(receipt) = state.deferred.take() else {
                return Ok(());
            };
            receipt
        } else {
            feed.notice().context(if op == "prepare" {
                Step::Download.failed()
            } else {
                "Update check failed"
            })?
        };
        let release = Release::read(&store.key, &receipt)?;
        let newer = release.version() > Version::parse(&self.current.app)?;
        let notice = Notice {
            release,
            receipt,
            generation,
        };
        // Release the state lock before any transfer, including the idle check.
        let transfer = self.state.lock().review(notice, newer, op, digest)?;
        if let Some(notice) = transfer {
            self.transfer(feed, store, notice, automatic, idle)?;
        }
        Ok(())
    }

    fn transfer(
        &self,
        feed: &Feed,
        store: &Store,
        notice: Notice,
        automatic: bool,
        idle: impl Fn() -> bool,
    ) -> Result<()> {
        let Notice {
            release,
            receipt,
            generation,
        } = notice;
        let paused = std::cell::Cell::new(false);
        let permitted = || {
            if self.state.lock().generation != generation {
                return false;
            }
            if !idle() {
                paused.set(true);
                return false;
            }
            true
        };
        let app = &release.release.app;
        let step = |step: Step| {
            crate::logs::line(&format!("updates: {app} {}", step.line()));
            self.state.lock().step = Some(step);
        };
        let checked = if permitted() {
            store.stage(&receipt, &self.current, &step, |out| {
                self.state.lock().progress = Some(0);
                let mut done = 0;
                let begun = Instant::now();
                let mut told = begun;
                feed.download(
                    &release,
                    &mut Download {
                        out,
                        permitted: &permitted,
                        wrote: &mut |bytes| {
                            done += bytes;
                            let share = (done * 100 / release.bytes).min(100) as u8;
                            self.state.lock().progress = Some(share);
                            if told.elapsed() >= Duration::from_secs(10) || done == release.bytes {
                                told = Instant::now();
                                crate::logs::line(&format!(
                                    "updates: {app} {} of {} MB after {} s",
                                    done / 1_000_000,
                                    release.bytes / 1_000_000,
                                    begun.elapsed().as_secs()
                                ));
                            }
                        },
                    },
                )?;
                // Windows can report a broken connection as the end of the file.
                ensure!(done == release.bytes, "The connection broke off");
                Ok(())
            })
        } else {
            Err(anyhow::anyhow!("Update canceled"))
        };
        // A set might have started during unpacking. Check again before
        // selecting the version, outside the state lock.
        let busy = paused.get() || !idle();
        let mut state = self.state.lock();
        state.progress = None;
        let step = state.step.take();
        if state.generation != generation {
            // What is here stays here for the next time.
            state.downloaded |= checked.is_ok()
                && state
                    .available
                    .as_ref()
                    .is_some_and(|r| r.selection() == release.selection());
            bail!("Update canceled");
        }
        if busy {
            if automatic {
                state.deferred = Some(receipt);
                return Ok(());
            }
            bail!("The session changed. Open the update from the title bar and try again.");
        }
        let ready = checked.context(step.unwrap_or(Step::Download).failed())?;
        state.downloaded = true;
        if !automatic || ready.compatible(&self.current) {
            store.schedule(&receipt)?;
            state.pending = true;
        }
        Ok(())
    }
}
struct Download<'a> {
    out: &'a mut fs::File,
    permitted: &'a dyn Fn() -> bool,
    wrote: &'a mut dyn FnMut(usize),
}
impl Write for Download<'_> {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if !(self.permitted)() {
            return Err(std::io::Error::other(
                "Update canceled. Try again between sets.",
            ));
        }
        let n = self.out.write(bytes)?;
        (self.wrote)(n);
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.out.flush()
    }
}
