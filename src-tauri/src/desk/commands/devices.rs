//! Audio routes and controller configuration.
use super::*;

impl Desk {
    pub(super) fn change_audio(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let c: audio::Choice = field(v, "choice")?;
        ensure!(c.pair <= 32, "Invalid channel pair");
        // Another mic on the same outputs leaves them playing.
        if v["choice"]["microphone"].is_string() && self.audio.only_mic_changes(&c) {
            self.choose_mic(&c.microphone)?;
            return Ok(Value::Null);
        }
        let wired = c.wired();
        let mut saving = takes::Saving(self, None);
        // Output-only driver checks can take seconds. Keep transport
        // available while the existing device is still playing.
        // Inputs that are armed now would come back after a failed switch,
        // so no room or replay may start meanwhile.
        let mode = (wired || self.audio.armed()).then(|| self.mode.lock());
        if let Some(mode) = &mode
            && wired
        {
            Self::check_wired_input(mode, &c)?;
        }
        let unless = v["unless"].as_str();
        self.audio
            .change(c, || self.check_audio_switch(mode.as_deref(), unless))?;
        self.remember(
            microphone::OUTPUTS,
            &self.audio.outputs(),
            "your audio outputs",
        );
        let mode = mode.unwrap_or_else(|| self.mode.lock());
        // Only now: a refused or failed change keeps the recording whole.
        // The mic opens muted. A line already selected on the mixer can
        // reach the last few milliseconds of this recording's WAV.
        if wired && let Ok(s) = mode.session() {
            let mut live = s.live.lock();
            if live.clock.is_none() && live.recorder.as_ref().is_some_and(|r| r.replay) {
                saving.1 = takes::detach(&mut live);
            }
        }
        drop(mode);
        self.end_mic_effect()?;
        Ok(Value::Null)
    }
    fn check_wired_input(mode: &Mode, c: &audio::Choice) -> Result<()> {
        let s = mode.session()?;
        let room = s.status.lock().role != Actor::Solo;
        ensure!(
            !(room && c.lined()),
            "Use line inputs only during offline practice"
        );
        // A replay can't contain a live input. The next recording can.
        ensure!(
            s.live
                .lock()
                .recorder
                .as_ref()
                .is_none_or(|r| room || r.automatic || !r.replay),
            FINISH_RECORDING
        );
        Ok(())
    }

    fn check_audio_switch(&self, mode: Option<&Mode>, unless: Option<&str>) -> Result<()> {
        let strict = unless == Some("busy");
        if unless.is_none() {
            return Ok(());
        }
        if let Some(mode) = mode {
            return self.interruptible(mode.session()?, strict);
        }
        // Audio access is held here, and others take it after the mode.
        let mode = self
            .mode
            .try_lock_for(std::time::Duration::from_secs(1))
            .context("Selecta is busy. Audio unchanged.")?;
        self.interruptible(mode.session()?, strict)
    }

    pub(super) fn set_speakers(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let value = field::<f32>(v, "value")?;
        ensure!((0.0..=1.0).contains(&value), "Invalid speaker level");
        self.audio.local.lock().speakers = value;
        self.preferences.speakers(value);
        Ok(Value::Null)
    }

    pub(super) fn set_local_audio(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let name = field::<String>(v, "name")?;
        let value: f64 = field(v, "value")?;
        if matches!(name.as_str(), "mic" | "miccue") && value > 0. {
            let press = self.audio.press(name == "miccue");
            self.mic_live(&name, value, press)?;
            return Ok(Value::Null);
        }
        let mode = self.mode.lock();
        mode.session()?;
        self.audio.local_control(&name, field(v, "side")?, value)?;
        if name == "mic" {
            self.leave_air(&mode);
        }
        Ok(Value::Null)
    }

    pub(super) fn set_devices(self: &Arc<Self>, v: &Value) -> Result<Value> {
        self.midi
            .connect(Arc::downgrade(self), field(v, "enable")?)?;
        Ok(Value::Null)
    }

    pub(super) fn set_midi_ports(self: &Arc<Self>, v: &Value) -> Result<Value> {
        self.midi.choose_ports(self, field(v, "patch")?)?;
        Ok(Value::Null)
    }

    pub(super) fn check_calibration(self: &Arc<Self>, v: &Value) -> Result<Value> {
        self.midi
            .calibrate(self, v["action"].as_str().unwrap_or("cancel"))?;
        Ok(Value::Null)
    }

    pub(super) fn set_midi_options(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let change = field(v, "settings")?;
        self.midi.configure(self, change)?;
        if matches!(change, crate::midi::Setting::Remaining(_)) {
            self.pads.lock().time = [None; DECKS];
        }
        Ok(Value::Null)
    }
}
