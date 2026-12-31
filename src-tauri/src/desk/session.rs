use super::*;
use selecta_room::stage::Playout;
use std::{
    io::{BufRead, BufReader},
    net::Ipv4Addr,
    process::{Command, Stdio},
};

fn same_deck_policy(policy: &Value, settings: &selecta_room::stage::Settings) -> bool {
    let assigned = policy["splitDecks"] == true;
    if assigned != settings.split_decks.is_some() {
        return false;
    }
    !assigned
        || policy.get("defaultDecks").is_none()
        || settings.deck_limits.is_some_and(|limits| {
            policy["defaultDecks"] == limits.default && policy["maxDecks"] == limits.max
        })
}

// On Windows the unnamed temporary file is deleted when the final handle
// closes. The clock inherits that handle as its unused stdin, so a crash or
// desktop restart cannot orphan an invite or lose track of a running clock.
fn clock_marker(root: &std::path::Path) -> Result<std::fs::File> {
    let dir = root.join("RoomClocks");
    fs::create_dir_all(&dir)?;
    Ok(tempfile::tempfile_in(dir)?)
}
pub(super) fn previous_clock(root: &std::path::Path) -> bool {
    match fs::read_dir(root.join("RoomClocks")) {
        Ok(mut entries) => entries.next().is_some(),
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
    }
}
#[cfg(all(test, windows))]
#[test]
fn startup_clock_marker_survives_desktop_handle() -> Result<()> {
    let dir = tempfile::tempdir()?;
    assert!(!previous_clock(dir.path()));
    let marker = clock_marker(dir.path())?;
    let child = marker.try_clone()?;
    drop(marker);
    assert!(previous_clock(dir.path()));
    drop(child);
    assert!(!previous_clock(dir.path()));
    Ok(())
}
impl Desk {
    pub(super) fn startup_idle(&self, s: &Session) -> Result<()> {
        ensure!(
            !self.audio.armed()
                && self.native.pending.lock().iter().all(Option::is_none)
                && s.planned().decks.iter().all(|d| !d.ready()),
            "The decks or inputs changed"
        );
        let live = s.live.lock();
        ensure!(
            live.recorder.is_none() && live.mix.board.decks.iter().all(|d| !d.ready()),
            "The session changed"
        );
        Ok(())
    }
    // A separate clock lets the creator leave their decks without stopping the room.
    pub(super) fn launch_clock(&self, ip: Option<Ipv4Addr>, playout: Playout) -> Result<String> {
        ensure!(
            ip.is_none_or(|ip| ip.is_loopback()),
            "Test sessions must use loopback"
        );
        let exe = ["SelectaClock.exe", "selecta-clock.exe"]
            .into_iter()
            .map(|p| self.app_dir.join(p))
            .find(|p| p.is_file())
            .context(crate::missing_files(&self.app_dir))?;
        let mut cmd = Command::new(exe);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        cmd.arg(
            ip.map(|ip| ip.to_string())
                .unwrap_or_else(|| "--code".into()),
        )
        .arg("--from-desktop")
        .env(selecta_room::logs::CLOCK_ROOT, &self.root)
        .env(
            "SELECTA_ROOM_OUTPUT",
            serde_json::to_string(&self.preferences.get().output)?,
        );
        match playout {
            Playout::Internet | Playout::Standard => {}
            Playout::Short => {
                cmd.arg("--short-buffer");
            }
            Playout::Extra => {
                cmd.arg("--extra-buffer");
            }
        }
        let mut child = cmd
            .stdin(if cfg!(windows) && ip.is_none() {
                Stdio::from(clock_marker(&self.root)?)
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .context("Could not start the room clock")?;
        let out = child
            .stdout
            .take()
            .context("Could not read the room invitation")?;
        let mut line = String::new();
        BufReader::new(out).read_line(&mut line)?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        ensure!(
            line.starts_with(if ip.is_some() {
                "selecta2/"
            } else {
                "local/selecta2/"
            }),
            "Could not open the room. Check your internet connection and try again."
        );
        Ok(line.trim().to_string())
    }
    pub(super) fn coded_room(
        &self,
        cmd: &str,
        v: &Value,
        attempt: u64,
        faults: Faults,
    ) -> Result<Session> {
        let code = if cmd == "room" {
            self.launch_clock(None, Playout::Internet)?
        } else {
            let invite: String = field(v, "invite")?;
            ensure!(
                !invite.contains('/') || invite.starts_with("listen/"),
                "Ask for a room code from the latest version of Selecta."
            );
            invite
        };
        let pending = self.shared_session(v, &code, faults)?;
        // Welcome follows authentication on both lanes. Wait for it before
        // switching. Music preparation and late-join catch-up can continue
        // in the room with visible progress.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(16);
        loop {
            ensure!(
                self.room_attempt.load(Ordering::Acquire) == attempt,
                "Cancelled"
            );
            if selecta_desk::session::admitted(&pending)? {
                break;
            }
            ensure!(
                std::time::Instant::now() < deadline,
                "Room took too long to respond. Try again."
            );
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        Ok(pending)
    }
    pub(super) fn shared_session(
        &self,
        v: &Value,
        code: &str,
        mut faults: Faults,
    ) -> Result<Session> {
        if self.qa.starts_with("circle-") {
            let ms = match self.qa.as_str() {
                "circle-one" => 1,
                "circle-two" => 13,
                "circle-three" => 5,
                _ => 8,
            };
            faults.delay = std::time::Duration::from_millis(ms);
            if self.qa == "circle-three" {
                faults.slow = self
                    .lib
                    .list()
                    .iter()
                    .find(|e| e.path.starts_with(self.root.join("Input")))
                    .map(|e| e.id);
            }
        }
        if self.qa.starts_with("roles-") {
            faults.delay = std::time::Duration::from_millis(match self.qa.as_str() {
                "roles-one" => 13,
                "roles-two" => 47,
                "roles-three" => 5,
                "roles-four" => 9,
                _ => 11,
            });
        }
        super::sharing::ask_as_device(&self.root);
        let s = Session::room_with_profile(
            self.lib.clone(),
            code,
            v["name"].as_str().unwrap_or(""),
            serde_json::from_value(v["profile"].clone())?,
            faults,
        )?;
        selecta_desk::session::previews(&s, !self.data.lock().catalog.previews_off);
        Ok(s)
    }
    pub(super) fn room_request(&self, cmd: &str, v: &Value) -> Result<()> {
        let mode = self.mode.lock();
        let s = mode.session()?;
        if let Some(invite) = v.get("startupInvite") {
            self.startup_idle(s)?;
            let status = s.status.lock();
            ensure!(status.online && invite == &status.invite, "Room changed");
            if let Some(policy) = v.get("startupPolicy") {
                let settings = &status.group.as_ref().context("Room changed")?.settings;
                ensure!(
                    settings.listing.is_none()
                        && settings.listed == "Listener code off"
                        && policy["openControl"] == settings.open_control
                        && same_deck_policy(policy, settings)
                        && policy["autoApprove"] == settings.auto_approve
                        && policy["askLibrary"].as_bool().unwrap_or(false) == settings.ask_library
                        && policy["allowCursors"].as_bool().unwrap_or(true)
                            == settings.cursors_allowed()
                        && policy["offerTheme"].as_bool().unwrap_or(false)
                            == settings.theme.is_some()
                        && policy["requests"] == settings.requests
                        && policy["reactions"] == settings.reactions,
                    "Room permissions changed"
                );
            }
        }
        selecta_desk::session::request(s, cmd, v, |id| self.data.lock().catalog.automatic(id))
    }
    pub(super) fn clear_previews(&self) {
        let mode = self.mode.lock();
        if let Ok(s) = mode.session() {
            let enabled = !self.data.lock().catalog.previews_off;
            selecta_desk::session::clear_previews(s, enabled);
        }
    }
}
#[test]
#[ignore = "real loopback room with paced output"]
fn optional_theme_arrives_in_a_new_djs_roster_and_can_be_withdrawn() -> Result<()> {
    use super::sharing::tests::{enter, relay};
    use std::time::{Duration, Instant};

    fn wait_for(desk: &Arc<Desk>, expected: &Value) -> Result<()> {
        let start = Instant::now();
        loop {
            let current = desk.dispatch(json!({"cmd":"snapshot"}))?;
            if current["room"]["group"]["settings"].get("theme") == Some(expected) {
                return Ok(());
            }
            ensure!(start.elapsed().as_secs() < 10, "Room colors did not arrive");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    let host = computers::tests::home(1);
    let guest = computers::tests::home(1);
    enter(&host.desk, "Host", &relay()?)?;
    wait_for(&host.desk, &Value::Null)?;
    let change = |theme| json!({"cmd":"manage","change":{"action":"theme","theme":theme}});
    let colors = json!({"light":true,"colors":[[235,245,255],[26,29,45],[76,23,155]],
                        "decks":([[40,100,244];8]),"vocal":[31,120,255]});
    host.desk.dispatch(change(colors.clone()))?;
    wait_for(&host.desk, &colors)?;
    let invite = host
        .desk
        .mode
        .lock()
        .session()?
        .status
        .lock()
        .invite
        .clone();
    enter(&guest.desk, "Guest", &invite)?;
    wait_for(&guest.desk, &colors)?;
    host.desk.dispatch(change(Value::Null))?;
    wait_for(&guest.desk, &Value::Null)
}

// The clock is its own program. What it knows about a room must reach the
// same log as the app, and must still do so after the app has gone.
#[cfg(all(test, windows))]
#[test]
fn the_separate_clock_writes_joins_and_drops_to_the_app_log() -> Result<()> {
    use std::time::{Duration, Instant};
    let built = Command::new(env!("CARGO"))
        .args(["build", "--offline", "-p", "selecta-room"])
        .args(["--bin", "selecta-clock"])
        .status()?;
    ensure!(built.success(), "Could not build the clock");
    let (root, desk) = super::agent::tests::desk("clock-log");
    let bin = std::env::current_exe()?;
    let clock = bin
        .ancestors()
        .map(|p| p.join("selecta-clock.exe"))
        .find(|p| p.is_file())
        .context("Target folder")?;
    fs::copy(clock, root.path().join("SelectaClock.exe"))?;
    desk.dispatch(json!({"cmd":"room","name":"Hidden Name","profile":null}))?;
    let log = root.path().join("Data/Logs/selecta.log");
    let wait = |line: &str| -> Result<String> {
        let start = Instant::now();
        loop {
            let text = fs::read_to_string(&log).unwrap_or_default();
            if text.contains(line) {
                return Ok(text);
            }
            ensure!(start.elapsed().as_secs() < 30, "No {line:?} in {text}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    wait(": Dj(1) joined as Owner")?;
    wait(": Dj(1) live after ")?;
    let invite = desk.mode.lock().session()?.status.lock().invite.clone();
    // Every notice with a name is marked, so the window leaves it to the clock.
    let guest = Session::room(desk.lib.clone(), &invite, "Bea", Default::default())?;
    wait(": Dj(2) live after ")?;
    {
        let mode = desk.mode.lock();
        mode.session()?.manage(selecta_room::stage::Manage::Grant {
            target: Actor::Dj(2),
        })?;
    }
    wait(": Dj(2) is now a moderator.")?;
    let start = Instant::now();
    loop {
        let status = desk.mode.lock().session()?.status.lock().clone();
        if status.message == "Bea is now a moderator." {
            assert_eq!(status.named, status.notice);
            break;
        }
        ensure!(start.elapsed().as_secs() < 10, "{}", status.message);
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(guest);
    desk.mode.lock().session()?.interrupt();
    wait(": Dj(1) dropped")?;
    wait(": Dj(1) rejoined")?;
    // Nothing of the app is left. The clock closes an empty room itself.
    drop(desk);
    let text = wait(": clock closed")?;
    println!("{text}");
    let secret = invite.rsplit('/').next().unwrap();
    let clock = |x: &&str| x.contains("clock started") || x.contains(": Dj(");
    let tag = |x: &str| x.split(' ').nth(3).unwrap().to_owned();
    let tags: std::collections::HashSet<_> = text.lines().filter(clock).map(tag).collect();
    assert!(
        tags.len() == 1 && tags.iter().all(|t| t.ends_with(".1:")),
        "{tags:?}"
    );
    assert!(!text.contains("Hidden Name") && !text.contains("Bea") && !text.contains(secret));
    assert!(!text.contains("127.0.0.1"));
    Ok(())
}
