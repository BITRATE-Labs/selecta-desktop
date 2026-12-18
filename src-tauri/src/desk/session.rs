use super::*;
use selecta_room::stage::{Playout, Reason};
use std::{
    io::{BufRead, BufReader},
    net::Ipv4Addr,
    process::{Command, Stdio},
};
impl Desk {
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
        .arg("--from-desktop");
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
            .stdin(Stdio::null())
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
            {
                let state = pending.status.lock();
                if state.group.as_ref().is_some_and(|g| g.ended.is_some()) {
                    bail!("{}", state.message);
                }
                if state.role != Actor::Dj(0) {
                    break;
                }
                if state.notice > 0 {
                    bail!("Could not connect. Check your internet connection and try again.");
                }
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
        let enabled = !self.data.lock().catalog.previews_off;
        s.status.lock().group.as_mut().unwrap().prefetch = enabled;
        Ok(s)
    }
    pub(super) fn room_request(&self, cmd: &str, v: &Value) -> Result<()> {
        let mode = self.mode.lock();
        let s = mode.session()?;
        match cmd {
            "preview" => {
                let id: Option<Id> = field(v, "id")?;
                let data = self.data.lock();
                let safe = id.filter(|i| data.catalog.automatic(*i));
                let reason = match v["reason"].as_str() {
                    Some("next") => Reason::Next,
                    Some("hover") => Reason::Hover,
                    _ => bail!("Choose hover or next track"),
                };
                s.prefetch(safe, reason)
            }
            "lead" => s.lead(field(v, "change")?),
            "manage" => s.manage(field(v, "change")?),
            "react" => s.react(field(v, "kind")?),
            _ => bail!("Unknown room action"),
        }
    }
    pub(super) fn clear_previews(&self) {
        let mode = self.mode.lock();
        if let Ok(s) = mode.session() {
            let enabled = !self.data.lock().catalog.previews_off;
            let mut status = s.status.lock();
            if let Some(g) = &mut status.group {
                g.prefetch = enabled;
                drop(status);
                let _ = s.prefetch(None, Reason::Next);
                let _ = s.prefetch(None, Reason::Hover);
            }
        }
    }
}
