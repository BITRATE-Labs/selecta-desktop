use super::*;
use selecta_room::stage::Playout;
use std::{
    io::{BufRead, BufReader},
    net::Ipv4Addr,
    process::{Command, Stdio},
};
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
            .context("Keep SelectaClock.exe beside Selecta.exe")?;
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
                        && settings
                            .auto_approve
                            .is_some_and(|a| policy["autoApprove"] == a)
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
