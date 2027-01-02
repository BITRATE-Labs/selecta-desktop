use super::*;
use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256};
use std::time::SystemTime;
use zip::{ZipWriter, write::SimpleFileOptions};

fn hash(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}
fn sign(key: &SigningKey, r: &Release) -> Vec<u8> {
    let payload = serde_json::to_string(r).unwrap();
    let signature = hex::encode(key.sign(payload.as_bytes()).to_bytes());
    serde_json::to_vec(&json!({ "payload":payload,"signature":signature })).unwrap()
}
struct Fixture {
    dir: tempfile::TempDir,
    key: SigningKey,
    store: Store,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let key = SigningKey::from_bytes(&rand::random());
        let store = Store::new(dir.path(), key.verifying_key().to_bytes());
        fs::write(dir.path().join("Selecta.exe"), b"original").unwrap();
        Self { dir, key, store }
    }
    fn report(&self, app: &str, extra: Option<&str>) -> (Release, Vec<u8>) {
        let mut index = String::new();
        let mut zip = ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let mut add = |name: &str, bytes: &[u8]| {
            zip.start_file(format!("Selecta/{name}"), SimpleFileOptions::default())
                .unwrap();
            zip.write_all(bytes).unwrap();
        };
        for name in [
            "Selecta.exe",
            "SelectaTool.exe",
            "SelectaClock.exe",
            "LICENSE",
            "OpenVR/openvr_api.dll",
            "OpenVR/LICENSE",
        ]
        .into_iter()
        .chain(extra)
        {
            let content = format!("test {app} {name}");
            index.push_str(&format!(
                "{}  {name}\r\n",
                hash(content.as_bytes()).to_uppercase()
            ));
            add(name, content.as_bytes());
        }
        add("SHA256SUMS.txt", index.as_bytes());
        let bytes = zip.finish().unwrap().into_inner();
        (
            Release {
                product: "net.basicbit.selecta.desktop".into(),
                target: "windows-x86_64".to_owned(),
                release: Build {
                    app: app.into(),
                    ..Build::default()
                },
                index: hash(index.as_bytes()),
                archive: hash(&bytes),
                bytes: bytes.len(),
                notes: "A new version".into(),
            },
            bytes,
        )
    }
    fn prepare(&self, r: &Release, zip: &[u8]) -> Result<Release> {
        let receipt = sign(&self.key, r);
        let checked = self
            .store
            .stage(&receipt, &Build::default(), &|_| {}, |w| {
                Ok(w.write_all(zip)?)
            })?;
        self.store.schedule(&receipt)?;
        Ok(checked)
    }
    /// Exercise normal automatic policy against only the signed local fixture.
    fn transfer_case(&self) -> (Updates, Release, Vec<u8>) {
        let (release, bytes) = self.report("40.5.2", None);
        self.feed(&release, &bytes);
        let dir = self.dir.path();
        let mut updates = Updates::new(dir, "updates-one", dir);
        updates.isolated = false;
        (updates, release, bytes)
    }
    fn feed(&self, r: &Release, bytes: &[u8]) {
        let fixtures = self.dir.path().join("Fixtures");
        fs::create_dir_all(&fixtures).unwrap();
        fs::write(fixtures.join("public.hex"), hex::encode(self.store.key)).unwrap();
        fs::write(fixtures.join("channel.json"), sign(&self.key, r)).unwrap();
        fs::write(fixtures.join("Selecta-win-x64.zip"), bytes).unwrap();
    }
}
#[test]
fn release_probe_reports_only_the_compiled_build_and_channel() {
    let dir = tempfile::tempdir().unwrap();
    report_channel(dir.path()).unwrap();
    let path = dir.path().join("update-channel.json");
    let report: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let channel =
        production().map(|(url, key)| json!({"feed": url.as_str(), "key": hex::encode(key)}));
    let features = &report["features"];
    assert_eq!(features["updates"], channel.is_some());
    for name in ["ask", "discord", "usage"] {
        assert!(features[name].is_boolean(), "{name}");
    }
    assert_eq!(
        report,
        json!({"build": Build::default(), "channel": channel, "kind": crate::flags::kind(),
            "features": features})
    );
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    assert!(report_channel(dir.path()).is_err());
}

#[test]
fn feed_requires_a_pinned_public_key_and_an_exact_https_channel() {
    let f = Fixture::new();
    let key = hex::encode(f.store.key);
    let url = "https://example.invalid/portable/channel.json";
    assert!(endpoint(url, &key).is_some());
    // Every build carries the committed public channel unless a test overrides it.
    let committed: Value = serde_json::from_str(include_str!("../../update-channel.json")).unwrap();
    let public = endpoint(
        committed["feed"].as_str().unwrap(),
        committed["key"].as_str().unwrap(),
    );
    assert!(public.is_some());
    if option_env!("SELECTA_DESKTOP_UPDATE_FEED").is_none() {
        assert_eq!(production(), public);
    }
    assert!(endpoint(url, &"00".repeat(32)).is_none());
    for bad in [
        "http://example.invalid/channel.json",
        "https://name@example.invalid/channel.json",
        "https://example.invalid/manifest",
        "https://example.invalid/channel.json?redirect=anything",
        "https://example.invalid:234/channel.json",
    ] {
        assert!(endpoint(bad, &key).is_none())
    }
}
#[test]
fn no_staging_for_other_products_invalid_signatures_tampering_or_unlisted_files() {
    let f = Fixture::new();
    let (r, bytes) = f.report("40.0.0", None);
    let mut receipt: Value = serde_json::from_slice(&sign(&f.key, &r)).unwrap();
    receipt["payload"] = json!(
        receipt["payload"]
            .as_str()
            .unwrap()
            .replace("40.0.0", "88.0.0")
    );
    assert!(Release::read(&f.store.key, &serde_json::to_vec(&receipt).unwrap()).is_err());
    assert!(Release::read(&Fixture::new().store.key, &sign(&f.key, &r)).is_err());
    let mut corrupt = bytes.clone();
    corrupt[90] ^= 1;
    assert!(f.prepare(&r, &corrupt).is_err());
    assert!(f.prepare(&r, &bytes[..bytes.len() - 1]).is_err());
    assert!(
        f.prepare(
            &Release {
                target: "different".into(),
                ..r.clone()
            },
            &bytes
        )
        .is_err()
    );
    assert!(
        f.prepare(
            &Release {
                product: "different".into(),
                ..r.clone()
            },
            &bytes
        )
        .is_err()
    );
    assert!(
        f.prepare(
            &Release {
                index: "0".repeat(64),
                ..r.clone()
            },
            &bytes
        )
        .is_err()
    );
    assert!(
        f.prepare(
            &Release {
                release: Build::default(),
                ..r
            },
            &bytes
        )
        .is_err()
    );
    for name in [
        "Data/collection.json",
        "../file",
        "Crate/../extra",
        "Example/bad.exe",
        "Example/master.wav",
        "Crate/crate.json",
        "Crate/Selecta Lab - A.wav",
        "more.dll",
        "OPENVR/license",
        "Crate/Selecta Lab - A.wav:etc",
    ] {
        let (r, zip) = f.report("40.1.2", Some(name));
        assert!(f.prepare(&r, &zip).is_err(), "{name}");
    }
    assert!(f.store.pending().is_none());
    assert!(fs::read_dir(&f.store.top).unwrap().next().is_none());
}
#[test]
fn failed_boot_recovers_and_active_release_is_verified_on_every_start() {
    let f = Fixture::new();
    let base = Version::parse(&Build::default().app).unwrap();
    let (first, a) = f.report("39.0.1", None);
    let (next, b) = f.report("40.1.3", None);
    f.prepare(&first, &a).unwrap();
    let one = f.store.next(&base, false).unwrap();
    assert_eq!(selecta_room::version::portable_base(&one), f.dir.path());
    assert!(f.store.installed(&one, &first.release).is_ok());
    assert!(f.store.installed(&one, &next.release).is_err());
    assert!(
        f.store.next(&base, false).is_none(),
        "failed first boot must fall back"
    );
    f.store.started(&one, &first.release).unwrap();
    assert_eq!(f.store.next(&base, false), Some(one.clone()));
    f.prepare(&next, &b).unwrap();
    assert_eq!(f.store.next(&base, true), Some(one.clone()));
    assert!(
        f.store.pending().is_some(),
        "the tray leaves the update waiting"
    );
    let two = f.store.next(&base, false).unwrap();
    assert_ne!(one, two);
    assert_eq!(f.store.next(&base, false), Some(one.clone()));
    f.store.started(&two, &next.release).unwrap();
    assert_eq!(f.store.next(&base, false), Some(two.clone()));
    assert!(f.prepare(&first, &a).is_err());
    fs::write(two.join("more.dll"), b"extra").unwrap();
    assert_eq!(f.store.next(&base, false), Some(one.clone()));
    assert!(f.store.installed(&two, &next.release).is_err());
    fs::remove_file(two.join("more.dll")).unwrap();
    assert!(f.store.installed(&two, &next.release).is_ok());
    let license = fs::read(two.join("LICENSE")).unwrap();
    fs::remove_file(two.join("LICENSE")).unwrap();
    assert!(f.store.installed(&two, &next.release).is_err());
    fs::write(two.join("LICENSE"), license).unwrap();
    fs::write(two.join("Selecta.exe"), b"damaged").unwrap();
    assert_eq!(f.store.next(&base, false), Some(one.clone()));
    fs::write(one.join("LICENSE"), b"wrong").unwrap();
    assert!(f.store.next(&base, false).is_none());
    assert_eq!(
        fs::read(f.dir.path().join("Selecta.exe")).unwrap(),
        b"original"
    );
}
/// Windows keeps a file that is open this way, such as a running program.
fn hold(path: &Path) -> std::io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    fs::OpenOptions::new().read(true).share_mode(1).open(path)
}
#[test]
fn earlier_versions_go_once_the_new_one_has_started() -> Result<()> {
    let f = Fixture::new();
    let top = &f.store.top;
    let base = Version::parse(&Build::default().app)?;
    let moment = || {
        std::thread::sleep(std::time::Duration::from_millis(30));
        SystemTime::now()
    };
    let update = |app: &str| -> Result<(PathBuf, Build)> {
        moment();
        let (release, zip) = f.report(app, None);
        f.prepare(&release, &zip)?;
        let dir = f.store.next(&base, false).context("No update")?;
        Ok((dir, release.release))
    };
    let (one, first) = update("39.0.1")?;
    f.store.started(&one, &first)?;
    let (two, second) = update("40.0.1")?;
    // The new version has no window yet, so the next start opens the first.
    f.store.tidy(&two, moment());
    f.store.tidy(f.dir.path(), moment());
    f.store.tidy(&one, moment());
    assert!(two.exists());
    assert_eq!(f.store.next(&base, false), Some(one.clone()));

    f.store.started(&two, &second)?;
    let foreign = top.join("f".repeat(64));
    let [stopped, running] = ["check-1", "check-2"].map(|name| top.join(name));
    for (dir, file) in [(&foreign, "Notes.txt"), (&stopped, "download.zip")] {
        fs::create_dir(dir)?;
        fs::write(dir.join(file), b"x")?;
    }
    let start = moment();
    moment();
    fs::create_dir(&running)?;
    fs::write(running.join("download.zip"), b"x")?;
    // Downloaded, but the DJ has not chosen it yet.
    let (offer, zip) = f.report("41.0.1", None);
    f.prepare(&offer, &zip)?;
    f.store.cancel()?;
    let held = hold(&one.join("Selecta.exe"))?;
    f.store.tidy(&two, start);
    assert!(!one.join("LICENSE").exists() && one.join("SHA256SUMS.txt").exists());
    drop(held);
    f.store.tidy(&two, start);
    assert!(!one.exists() && !stopped.exists());
    assert!(two.exists() && foreign.exists() && running.exists());
    assert!(top.join(&offer.archive).exists());
    assert_eq!(f.store.next(&base, false), Some(two));
    Ok(())
}
#[test]
fn only_marked_folders_without_links_or_data_go() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let programs = dir.path();
    let base = programs.join("Selecta");
    let music = programs.join("Music");
    fs::create_dir(&music)?;
    fs::write(music.join("Track.wav"), b"x")?;
    for (name, inside) in [
        ("Selecta", "docs"),
        ("Selecta.before-0.8.9", "docs"),
        ("Selecta.next-0.8.9-77", "docs"),
        ("Selecta.before-data", "Versions/a/data"),
        ("Selecta.before-link", "docs"),
        ("Selecta.before-unknown", "docs"),
        ("Selecta-other", "docs"),
    ] {
        let folder = programs.join(name);
        fs::create_dir_all(folder.join(inside))?;
        fs::write(folder.join(inside).join("file"), [0; 1025])?;
        if name != "Selecta.before-unknown" {
            fs::write(folder.join("Selecta.install"), b"")?;
        }
    }
    let junction = |link: &Path| {
        std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .args([link, &music])
            .output()
    };
    fs::write(music.join("Selecta.install"), b"")?;
    assert!(
        junction(
            &programs
                .join("Selecta.before-link")
                .join("docs")
                .join("link")
        )?
        .status
        .success()
    );
    assert!(
        junction(&programs.join("Selecta.before-junction"))?
            .status
            .success()
    );
    cleanup::beside(&base);
    let mut left: Vec<_> = fs::read_dir(programs)?
        .map(|e| Ok(e?.file_name().into_string().unwrap()))
        .collect::<Result<_>>()?;
    left.sort();
    assert_eq!(
        left,
        [
            "Music",
            "Selecta",
            "Selecta-other",
            "Selecta.before-data",
            "Selecta.before-junction",
            "Selecta.before-link",
            "Selecta.before-unknown"
        ]
    );
    assert!(music.join("Track.wav").exists());

    // Windows' list of apps follows only the copy it names.
    let key = format!(r"Software\Selecta-test-{:016x}", rand::random::<u64>());
    let user = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let entry = user.create_subkey(&key)?.0;
    entry.set_value("InstallLocation", &base.as_os_str())?;
    entry.set_value("DisplayVersion", &"0.8.8")?;
    let other = cleanup::register(&key, &programs.join("Selecta-other"), "9.9.9");
    let version = entry.get_value::<String, _>("DisplayVersion");
    let own = cleanup::register(&key, &base, "0.8.9");
    let updated = entry.get_value::<String, _>("DisplayVersion");
    let size = entry.get_value::<u32, _>("EstimatedSize");
    user.delete_subkey(&key)?;
    assert!(other.is_err() && own.is_ok());
    assert_eq!(
        (version?, updated?, size?),
        ("0.8.8".into(), "0.8.9".into(), 2)
    );
    Ok(())
}
#[test]
fn a_damaged_choice_file_is_not_off() {
    let dir = tempfile::tempdir().unwrap();
    let policy = || Updates::new(dir.path(), "", dir.path()).settings()["policy"].clone();
    assert_eq!(policy(), "auto");
    for (saved, expected) in [("\"off\"", "off"), ("\"no", "auto"), ("", "auto")] {
        fs::write(dir.path().join("updates.json"), saved).unwrap();
        assert_eq!(policy(), expected);
    }
}
#[test]
fn updates_respect_offline_live_rooms_off_notify_and_compatibility() {
    let f = Fixture::new();
    let (mut r, bytes) = f.report("40.5.2", None);
    f.feed(&r, &bytes);
    let dir = f.dir.path();
    let startup = json!({"action":"startup"});
    let download = json!({"action":"download"});
    let mut u = Updates::new(dir, "updates-one", dir);
    let set = |policy: &str| json!({"action":"policy","policy":policy});
    let live = || false;
    let idle = || true;
    assert_eq!(u.settings()["policy"], "off");
    u.handle(&set("auto"), idle).unwrap();
    assert_eq!(
        u.handle(&startup, idle).unwrap()["checked"],
        false,
        "labs cannot auto-check"
    );
    u.isolated = false; // Enable the policy logic using only a local, signed fixture.
    u.handle(&set("off"), idle).unwrap();
    assert_eq!(u.handle(&startup, idle).unwrap()["checked"], false);
    // During a set the version is found, and its download waits.
    u.handle(&set("auto"), idle).unwrap();
    let state = u.handle(&startup, live).unwrap();
    assert_eq!(state["update"]["build"]["app"], "40.5.2");
    assert_eq!(state["pending"], false);
    assert_eq!(state["deferred"], true);
    assert_eq!(u.handle(&download, live).unwrap()["deferred"], true);
    assert!(!f.store.top.exists());
    let prepare = json!({"action":"prepare","digest":r.selection()});
    assert!(u.handle(&prepare, live).is_err());
    u.handle(&set("notify"), idle).unwrap();
    let state = u.handle(&startup, idle).unwrap();
    assert_eq!(state["update"]["compatible"], true);
    assert_eq!(state["pending"], false);
    assert_eq!(u.handle(&download, idle).unwrap()["downloaded"], false);
    r.release.network.major += 1;
    f.feed(&r, &bytes);
    u.handle(&set("auto"), idle).unwrap();
    let state = u.handle(&startup, idle).unwrap();
    assert_eq!(state["update"]["compatible"], false);
    assert_eq!(state["pending"], false);
    assert_eq!(state["deferred"], true);
    assert!(
        !f.store.top.exists(),
        "the check returns before the transfer"
    );
    let state = u.handle(&download, idle).unwrap();
    assert_eq!(state["downloaded"], true);
    assert_eq!(state["pending"], false);
    assert_eq!(state["deferred"], false);
    assert!(f.store.pending().is_none());
    assert!(f.store.next(&Version::new(0, 0, 0), false).is_none());
    assert_eq!(u.handle(&startup, idle).unwrap()["deferred"], false);
    // Consent uses the verified copy, even without another archive download.
    fs::remove_file(dir.join("Fixtures/Selecta-win-x64.zip")).unwrap();
    assert!(
        u.handle(&json!({"action":"prepare","digest":"unknown"}), idle)
            .is_err()
    );
    assert_eq!(
        u.handle(&json!({"action":"prepare","digest":r.selection()}), idle)
            .unwrap()["pending"],
        true
    );
    u.handle(&set("off"), idle).unwrap();
    assert!(f.store.pending().is_none());
    r.release.network.major -= 1;
    f.feed(&r, &bytes);
    u.handle(&set("auto"), idle).unwrap();
    assert_eq!(u.handle(&startup, idle).unwrap()["deferred"], true);
    assert_eq!(u.handle(&download, idle).unwrap()["pending"], true);
    assert!(f.store.pending().is_some());
    assert_eq!(
        Updates::new(dir, "updates-one", dir).settings()["pending"],
        true
    );
    assert_eq!(
        Updates::new(dir, "tools-one", dir).settings()["configured"],
        false
    );
    // Restart only after a real request, and not after a refused close.
    let restart = json!({"action":"restart","digest":u.settings()["update"]["digest"]});
    assert!(!u.relaunch().unwrap());
    let mut stale = restart.clone();
    stale["digest"] = json!("superseded");
    assert!(u.handle(&stale, idle).is_err());
    assert!(!u.restarting());
    u.handle(&restart, idle).unwrap();
    u.keep_running();
    assert!(!u.relaunch().unwrap());
    u.handle(&restart, idle).unwrap();
    // Exit opens the launcher in the program folder, which this fixture lacks.
    assert!(u.relaunch().is_err());
    u.isolated = true;
    assert!(u.handle(&restart, idle).is_err(), "labs never relaunch");
    u.isolated = false;
    u.handle(&json!({"action":"cancel"}), idle).unwrap();
    assert!(u.handle(&restart, idle).is_err(), "nothing staged");
    assert_eq!(u.handle(&startup, idle).unwrap()["deferred"], false);
    assert!(
        f.store.pending().is_none(),
        "cancel lasts through the next poll"
    );
}

#[test]
fn a_requested_update_stages_during_a_take_and_leaves_it_running() -> Result<()> {
    use selecta_engine::{Actor, BLOCK, Output, take::Recorder};
    use std::sync::Arc;

    for automatic in [true, false] {
        let f = Fixture::new();
        let (updates, release, _) = f.transfer_case();
        let root = f.dir.path();
        // The tray fixture has no devices or services. Its only update source
        // is the signed package in this temporary directory.
        let mut desk =
            crate::Desk::open(root.join("Data"), root.into(), "auto-update".into(), true)?;
        Arc::get_mut(&mut desk).unwrap().updates = updates;
        let live = desk.mode.lock().session()?.live.clone();
        let key = "take-1000-aaaa";
        let folder = root.join(key);
        {
            let mut rec =
                Recorder::prepare_session(folder.clone(), true, false, Actor::Solo, automatic)?;
            let mut live = live.lock();
            rec.attach(&live.mix);
            rec.flag();
            live.recorder = Some(rec);
            live.render(&mut [Output::default(); BLOCK]);
            live.mix.board.decks[0].playing = !automatic;
        }
        let digest = release.selection();
        desk.dispatch(json!({"cmd":"updates","action":"policy","policy":"auto"}))?;
        desk.dispatch(json!({"cmd":"updates","action":"startup"}))?;
        let deferred =
            desk.dispatch(json!({"cmd":"updates","action":"download","duringSession":true}))?;
        assert_eq!(deferred["deferred"], true, "automatic transfer still waits");
        let staged = desk.dispatch(
            json!({"cmd":"updates","action":"prepare","digest":digest,"duringSession":true}),
        )?;
        assert_eq!(staged["pending"], true);
        assert!(live.lock().recorder.is_some());
        assert!(!desk.updates.restarting());

        let restart = json!({"cmd":"updates","action":"restart","digest":digest});
        assert!(desk.dispatch(restart).is_err());
        assert!(!desk.updates.restarting());
        assert!(live.lock().recorder.is_some());
        assert!(!folder.join("take.json").exists());
    }
    Ok(())
}

#[test]
fn automatic_transfer_yields_to_the_set_and_uses_the_original_notice() {
    let f = Fixture::new();
    let (u, _, _) = f.transfer_case();
    let dir = f.dir.path();
    let idle = || true;
    let startup = json!({"action":"startup"});
    let download = json!({"action":"download"});
    u.handle(&json!({"action":"policy","policy":"auto"}), idle)
        .unwrap();
    assert_eq!(u.handle(&startup, idle).unwrap()["deferred"], true);
    fs::remove_file(dir.join("Fixtures/channel.json")).unwrap();
    let playing = std::cell::Cell::new(false);
    let interrupted = u
        .handle(&download, || {
            if playing.replace(true) {
                assert_eq!(u.settings()["progress"], 0);
                false
            } else {
                true
            }
        })
        .unwrap();
    assert_eq!(interrupted["deferred"], true);
    assert!(interrupted["progress"].is_null());
    assert!(!interrupted["busy"].as_bool().unwrap());
    assert!(f.store.pending().is_none());
    assert_eq!(u.handle(&download, idle).unwrap()["pending"], true);
    for when_idle in [true, false] {
        let restart = json!({"action":"restart","whenIdle":when_idle,"digest":u.settings()["update"]["digest"]});
        assert!(u.handle(&restart, || false).is_err());
    }
    assert!(!u.restarting());
}

#[test]
fn policy_change_failure_and_cancel_stop_the_queued_download() {
    let f = Fixture::new();
    let (u, r, bytes) = f.transfer_case();
    let dir = f.dir.path();
    let idle = || true;
    let startup = json!({"action":"startup"});
    let download = json!({"action":"download"});
    for change in [
        json!({"action":"cancel"}),
        json!({"action":"policy","policy":"notify"}),
        json!({"action":"policy","policy":"off"}),
    ] {
        u.handle(&json!({"action":"policy","policy":"auto"}), idle)
            .unwrap();
        assert_eq!(u.handle(&startup, idle).unwrap()["deferred"], true);
        u.handle(&change, idle).unwrap();
        assert_eq!(u.handle(&download, idle).unwrap()["deferred"], false);
        assert!(!f.store.top.exists());
    }
    u.handle(&json!({"action":"policy","policy":"auto"}), idle)
        .unwrap();
    u.handle(&startup, idle).unwrap();
    fs::write(dir.join("Fixtures/Selecta-win-x64.zip"), b"incomplete").unwrap();
    let error = format!("{:#}", u.handle(&download, idle).unwrap_err());
    assert_eq!(error, "Download failed: The connection broke off");
    assert_eq!(u.settings()["deferred"], false, "don't loop on errors");
    assert!(u.settings()["progress"].is_null());
    assert!(f.store.pending().is_none());
    f.feed(&r, &bytes);
    assert_eq!(u.handle(&startup, idle).unwrap()["deferred"], true);
    assert_eq!(u.handle(&download, idle).unwrap()["pending"], true);
}

#[test]
fn a_replaced_release_needs_fresh_approval() {
    let f = Fixture::new();
    let (first, bytes) = f.report("40.5.2", None);
    f.feed(&first, &bytes);
    let dir = f.dir.path();
    let u = Updates::new(dir, "updates-one", dir);
    let idle = || true;
    let checked = u.handle(&json!({"action":"check"}), idle).unwrap();
    let (replacement, bytes) = f.report("40.5.3", None);
    f.feed(&replacement, &bytes);
    let prepare = json!({"action":"prepare","digest":checked["update"]["digest"]});
    assert!(u.handle(&prepare, idle).is_err());
    let state = u.settings();
    assert_eq!(state["update"]["digest"], replacement.selection());
    assert_eq!(state["checked"], true);
    assert_eq!(state["deferred"], false);
    assert!(!f.store.top.exists(), "no unapproved transfer");
}

#[test]
fn a_set_starting_during_verification_blocks_selection_even_with_cached_files() {
    let f = Fixture::new();
    let (u, release, bytes) = f.transfer_case();
    let dir = f.dir.path();
    let idle = || true;
    u.handle(&json!({"action":"policy","policy":"auto"}), idle)
        .unwrap();
    u.handle(&json!({"action":"startup"}), idle).unwrap();
    f.store
        .stage(&sign(&f.key, &release), &u.current, &|_| {}, |out| {
            Ok(out.write_all(&bytes)?)
        })
        .unwrap();
    fs::remove_file(dir.join("Fixtures/Selecta-win-x64.zip")).unwrap();

    // The cached copy needs no network chunks. The set starts after the
    // initial permission check, before the final selection.
    let playing = std::cell::Cell::new(false);
    let starts_playing = || !playing.replace(true);
    let download = json!({"action":"download"});
    let deferred = u.handle(&download, starts_playing).unwrap();
    assert_eq!(deferred["deferred"], true);
    assert!(f.store.pending().is_none());
    playing.set(false);
    let prepare = json!({"action":"prepare","digest":release.selection()});
    assert!(u.handle(&prepare, starts_playing).is_err());
    assert_eq!(u.settings()["deferred"], false);
    assert!(f.store.pending().is_none());
    assert_eq!(u.handle(&prepare, idle).unwrap()["pending"], true);
}

#[test]
fn cancel_during_transfer_blocks_selection_and_checks_cannot_overlap() {
    let f = Fixture::new();
    let (u, _, _) = f.transfer_case();
    let idle = || true;
    let startup = json!({"action":"startup"});
    let download = json!({"action":"download"});
    u.handle(&json!({"action":"policy","policy":"auto"}), idle)
        .unwrap();
    u.handle(&startup, idle).unwrap();
    let canceled = std::cell::Cell::new(false);
    let result = u.handle(&download, || {
        if u.settings()["progress"] == 0 && !canceled.replace(true) {
            assert!(u.handle(&startup, idle).is_err());
            u.handle(&json!({"action":"cancel"}), idle).unwrap();
        }
        true
    });
    assert!(canceled.get() && result.is_err());
    assert!(u.settings()["progress"].is_null());
    assert_eq!(u.settings()["deferred"], false);
    assert!(f.store.pending().is_none());
}

#[test]
fn a_cancel_after_the_download_keeps_the_files_for_the_next_press() {
    let f = Fixture::new();
    let (u, release, _) = f.transfer_case();
    let idle = || true;
    u.handle(&json!({"action":"check"}), idle).unwrap();
    let prepare = json!({"action":"prepare","digest":release.selection()});
    let steps = std::cell::RefCell::new(vec![]);
    let result = u.handle(&prepare, || {
        let step = u.settings()["step"].clone();
        if step == "install" {
            u.handle(&json!({"action":"cancel"}), idle).unwrap();
        }
        steps.borrow_mut().push(step);
        true
    });
    assert!(result.is_err());
    assert!(steps.borrow().contains(&json!("download")));
    let state = u.settings();
    assert_eq!(
        (&state["pending"], &state["step"]),
        (&json!(false), &Value::Null)
    );
    assert_eq!(state["downloaded"], true);
    fs::remove_file(f.dir.path().join("Fixtures/Selecta-win-x64.zip")).unwrap();
    assert_eq!(u.handle(&prepare, idle).unwrap()["pending"], true);
}

#[test]
fn a_failed_update_names_its_step_and_can_be_tried_again() {
    let f = Fixture::new();
    let (u, release, bytes) = f.transfer_case();
    let idle = || true;
    let package = f.dir.path().join("Fixtures/Selecta-win-x64.zip");
    u.handle(&json!({"action":"check"}), idle).unwrap();
    let prepare = json!({"action":"prepare","digest":release.selection()});
    let failure = || format!("{:#}", u.handle(&prepare, idle).unwrap_err());
    fs::remove_file(&package).unwrap();
    assert!(failure().starts_with("Download failed: "));
    let mut damaged = bytes.clone();
    *damaged.last_mut().unwrap() ^= 1;
    fs::write(&package, damaged).unwrap();
    assert_eq!(failure(), "Check failed: A file is damaged");
    let state = u.settings();
    assert_eq!(
        (&state["pending"], &state["step"]),
        (&json!(false), &Value::Null)
    );
    assert!(f.store.pending().is_none());
    fs::write(&package, bytes).unwrap();
    assert_eq!(u.handle(&prepare, idle).unwrap()["pending"], true);
}
