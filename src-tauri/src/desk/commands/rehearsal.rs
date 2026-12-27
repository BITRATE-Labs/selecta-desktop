//! Rehearsal controls for isolated test profiles.
use super::*;

impl Desk {
    pub(super) fn trial_phase(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let phase: String = field(v, "phase")?;
        ensure!(
            !phase.is_empty()
                && phase.len() <= 50
                && phase
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-'),
            "Invalid test phase"
        );
        let path = self
            .root
            .parent()
            .context("No trial root")?
            .join(format!("event-{phase}"));
        if v["set"] == true {
            fs::write(&path, [])?;
        }
        Ok(json!(path.is_file()))
    }

    pub(super) fn trial_has_phases(&self) -> bool {
        matches!(
            self.qa.as_str(),
            "tracklist-one"
                | "tools-one"
                | "diagnostics-one"
                | "meters-one"
                | "replay-one"
                | "drops-one"
        ) || [
            "auto-",
            "beatport-",
            "set-pass-",
            "tempo-",
            "rates-",
            "faders-",
            "monitor-",
            "displays-",
            "resize-",
            "mapping-",
            "pointers-",
            "internet-",
            "libraries-",
            "updates-",
            "group-",
            "connections-",
            "cuts-",
            "circle-",
            "roles-",
        ]
        .iter()
        .any(|p| self.qa.starts_with(p))
    }

    pub(super) fn measure_response(self: &Arc<Self>, cmd: &str) -> Result<Value> {
        let mut measure = self
            .audio
            .probe
            .as_ref()
            .context("No isolated observer")?
            .lock();
        ensure!(measure.peak == 0., "Cue reached the master");
        if cmd == "qa_arm" {
            Ok(json!(measure.arm()))
        } else {
            Ok(json!(measure.result))
        }
    }

    pub(super) fn stall_recorder(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let mode = self.mode.lock();
        let s = mode.session()?;
        let mut live = s.live.lock();
        live.recorder.as_mut().context("No recorder")?.stall_writer(
            std::time::Duration::from_millis(v["ms"].as_u64().unwrap_or(950).min(20_000)),
        );
        Ok(Value::Null)
    }

    pub(super) fn exchange_room_code(self: &Arc<Self>) -> Result<Value> {
        // The lab passes the ephemeral code once between two owned
        // profiles. No system clipboard, logs or persistent receipt.
        let path = self
            .root
            .parent()
            .context("No trial root")?
            .join("handover.tmp");
        if self.qa == "internet-one" {
            let mode = self.mode.lock();
            let session = mode.session()?;
            let state = session.status.lock();
            ensure!(
                state.online && state.invite.len() == 24 && !state.invite.contains('/'),
                "No room code"
            );
            use std::io::Write;
            fs::File::create_new(path)?.write_all(state.invite.as_bytes())?;
        } else if path.is_file() {
            let code = fs::read_to_string(&path)?;
            if code.len() == 24 && !code.contains('/') {
                fs::remove_file(&path)?;
                return Ok(json!(code));
            }
        }
        Ok(Value::Null)
    }

    pub(super) fn trial_code(self: &Arc<Self>) -> Result<Value> {
        let path = self
            .root
            .parent()
            .context("No trial root")?
            .join(if self.qa == "roles-five" {
                "new-invite"
            } else {
                "handshake"
            });
        if !path.is_file() {
            return Ok(Value::Null);
        }
        let code = fs::read_to_string(path)?;
        if !code.starts_with("selecta2/127.0.0.1:") {
            return Ok(Value::Null);
        }
        Ok(json!(code))
    }

    pub(super) fn write_invite(self: &Arc<Self>) -> Result<Value> {
        let mode = self.mode.lock();
        let code = mode.session()?.status.lock().invite.clone();
        ensure!(
            code.starts_with("selecta1/127.0.0.1:") || code.starts_with("selecta2/127.0.0.1:"),
            "Only loopback in test mode"
        );
        let path = self
            .root
            .parent()
            .context("No trial root")?
            .join(if self.qa == "roles-two" {
                "new-invite"
            } else {
                "handshake"
            });
        use std::io::Write;
        fs::File::create_new(path)?.write_all(code.as_bytes())?;
        Ok(Value::Null)
    }

    pub(super) fn join_trial(self: &Arc<Self>) -> Result<Value> {
        let code = fs::read_to_string(
            self.root
                .parent()
                .context("No trial root")?
                .join("handshake"),
        )?;
        ensure!(
            code.starts_with("selecta1/127.0.0.1:") || code.starts_with("selecta2/127.0.0.1:"),
            "Only loopback in test mode"
        );
        self.dispatch(json!({"cmd":"join","invite":code,"name":"Friend"}))
    }

    pub(super) fn repeat_action(self: &Arc<Self>) -> Result<Value> {
        let mode = self.mode.lock();
        let s = mode.session()?;
        s.submit(s.change(1, Op::Play, 1.), None, true)?;
        Ok(Value::Null)
    }

    pub(super) fn delay_room(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let delay = v["ms"].as_u64().context("Missing delay")?;
        ensure!(matches!(delay, 185 | 245), "Unknown rehearsal delay");
        self.mode
            .lock()
            .session()?
            .delay_receiver(std::time::Duration::from_millis(delay))?;
        Ok(Value::Null)
    }
}
