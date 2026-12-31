//! Session transitions, including validation after a pending admission.
use super::*;

impl Desk {
    pub(super) fn list_rooms(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let rooms = match v.get("code") {
            None | Some(Value::Null) => selecta_room::stage::public_rooms()?,
            Some(code) => selecta_room::stage::lookup_listener(
                code.as_str().context("Invalid listener code")?,
            )?,
        };
        Ok(json!(
            rooms
                .iter()
                .map(|r| {
                    let mut v = json!(r);
                    v["invite"] = json!(r.invite());
                    v["problem"] = json!(r.problem());
                    v
                })
                .collect::<Vec<_>>()
        ))
    }

    pub(super) fn cancel_room_request(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let _ = self.room_attempt.compare_exchange(
            field(v, "attempt")?,
            0,
            Ordering::AcqRel,
            Ordering::Acquire,
        );
        Ok(Value::Null)
    }

    // Clear a failed attempt as well as a successful one. An earlier dial
    // finishing late must leave a newer request alone.
    pub(in crate::desk) fn with_room_attempt<T>(
        &self,
        attempt: u64,
        join: impl FnOnce() -> Result<T>,
    ) -> Result<T> {
        ensure!(attempt != 0, "Try opening the room again");
        self.room_attempt.store(attempt, Ordering::Release);
        let result = join();
        let current = self
            .room_attempt
            .compare_exchange(attempt, 0, Ordering::AcqRel, Ordering::Acquire)
            .is_ok();
        let pending = result?;
        ensure!(current, "Cancelled");
        Ok(pending)
    }

    pub(super) fn startup_check(self: &Arc<Self>) -> Result<Value> {
        Ok(json!(
            if self.startup_claimed.swap(true, Ordering::AcqRel) {
                "skip"
            } else if session::previous_clock(&self.root) {
                "previous"
            } else {
                "ready"
            }
        ))
    }

    pub(super) fn switch_session(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        let mut saving = takes::Saving(self, None);
        let mode = self.mode.lock();
        let startup = cmd == "room" && v["startup"] == true;
        self.check_switch(&mode, cmd, v, startup)?;
        let faults = self.trial_faults();
        let local_trial = self.loopback_trial();
        ensure!(local_trial || cmd != "host", "Create a room with a code");
        let (mut mode, session) = if matches!(cmd, "room" | "join") && !local_trial {
            self.enter_coded_session(mode, cmd, v, startup, faults)?
        } else {
            (mode, self.local_session(cmd, v, faults)?)
        };
        if session.status.lock().group.is_some() {
            self.usage.enter(cmd == "room")
        }
        let carry = Self::decks_to_bring(&mode, cmd, v)?;
        if let Ok(s) = mode.session() {
            saving.1 = takes::detach(&mut s.live.lock());
        }
        self.practice(&mut mode, session);
        self.midi.new_session();
        if startup {
            return Ok(json!(mode.session()?.status.lock().invite));
        }
        if let Some(decks) = carry {
            let room = mode.session()?;
            self.bring_decks(room, decks);
        }
        Ok(Value::Null)
    }

    fn check_switch(&self, mode: &Mode, cmd: &str, v: &Value, startup: bool) -> Result<()> {
        if startup {
            self.startup_idle(mode.session()?)?;
        }
        if cmd == "offline" && v["endShared"] == true {
            let session = mode.session()?;
            ensure!(session.status.lock().role != Actor::Solo, "No shared set");
        } else if matches!(cmd, "room" | "join") {
            mode.room_switch(v)?;
        } else {
            mode.replaceable()?;
        }
        if cmd != "offline" {
            self.audio.inputs_off(false)?;
        }
        Ok(())
    }

    fn loopback_trial(&self) -> bool {
        !self.qa.is_empty() && !self.qa.starts_with("internet-")
    }

    fn trial_faults(&self) -> Faults {
        let mut faults = Faults::default();
        if ["cuts-", "rates-", "duet-", "flip-", "quad-", "set"]
            .iter()
            .any(|p| self.qa.starts_with(p))
        {
            faults.delay =
                std::time::Duration::from_millis(if self.qa.ends_with("host") { 13 } else { 47 });
        }
        if matches!(self.qa.as_str(), "host" | "friend") {
            faults.delay =
                std::time::Duration::from_millis(if self.qa == "host" { 13 } else { 47 });
            faults.slow = self
                .lib
                .list()
                .iter()
                .find(|t| t.path.ends_with("Selecta Lab - Thread the Rain.wav"))
                .map(|e| e.id);
        }
        faults
    }

    fn enter_coded_session<'a>(
        self: &'a Arc<Self>,
        mode: MutexGuard<'a, Mode>,
        cmd: &str,
        v: &Value,
        startup: bool,
        faults: Faults,
    ) -> Result<(MutexGuard<'a, Mode>, Session)> {
        let current = mode.session()?;
        ensure!(
            current.status.lock().role == Actor::Solo,
            "Leave the current room first"
        );
        let previous = current.live.clone();
        let attempt: u64 = field(v, "attempt")?;
        self.with_room_attempt(attempt, || {
            // Don't disconnect an offline mixer or lock the device
            // while DNS, TLS or a room admission is pending.
            drop(mode);
            let pending = self.coded_room(cmd, v, attempt, faults)?;
            let mode = self.mode.lock();
            ensure!(
                Arc::ptr_eq(&previous, &mode.session()?.live),
                "Your session changed. Try again"
            );
            mode.room_switch(v)?;
            if startup {
                self.startup_idle(mode.session()?)?;
            }
            self.audio.inputs_off(false)?;
            Ok((mode, pending))
        })
    }

    fn local_session(self: &Arc<Self>, cmd: &str, v: &Value, faults: Faults) -> Result<Session> {
        let session = match cmd {
            // Offline regression runs keep their traffic on loopback.
            "host" => Session::host(self.lib.clone(), std::net::Ipv4Addr::LOCALHOST, 0, faults)?,
            "room" => {
                let playout = if v.get("playout").is_some() {
                    field(v, "playout")?
                } else {
                    Playout::Standard
                };
                let bootstrap = self.launch_clock(Some(std::net::Ipv4Addr::LOCALHOST), playout)?;
                self.shared_session(v, &bootstrap, faults)?
            }
            "join" => {
                let invite = field::<String>(v, "invite")?;
                let invite = invite.trim();
                if invite.starts_with("selecta1/127.0.0.1:") {
                    Session::join(self.lib.clone(), invite, faults)?
                } else {
                    ensure!(
                        invite.starts_with("selecta2/127.0.0.1:"),
                        "Only loopback rooms are available in this test profile"
                    );
                    self.shared_session(v, invite, faults)?
                }
            }
            _ => Session::solo(self.lib.clone(), self.preferences.get().offline()),
        };
        Ok(session)
    }

    fn decks_to_bring(mode: &Mode, cmd: &str, v: &Value) -> Result<Option<[Deck; DECKS]>> {
        let carry = if cmd == "room" && v["bringTracks"] == true && !v["replaceDecks"].is_null() {
            mode.room_switch(v)?;
            Some(mode.session()?.planned().decks)
        } else {
            None
        };
        Ok(carry)
    }

    fn bring_decks(&self, room: &Session, decks: [Deck; DECKS]) {
        for (side, d) in decks.into_iter().enumerate() {
            if d.ready()
                && let Err(e) =
                    self.submit_control(room, Change::select(side, d.id, d.marks, 0), None)
            {
                self.warn(format!("Deck {} could not load: {e}", side + 1));
            }
        }
    }
}
