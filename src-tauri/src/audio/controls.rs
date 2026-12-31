//! Changes requested by the desk. Check new drivers before disturbing the
//! current route, then fall back to that route if a switch fails.
use super::*;

impl Audio {
    pub fn mic_ready(&self) -> bool {
        let s = self.status.lock();
        s.mic_open || s.choice.asio.as_ref().is_some_and(|p| p.mic.is_some())
    }
    /// Open the chosen microphone, muted. Decks play on.
    pub fn open_mic(&self) -> Result<()> {
        let _guard = self.access.lock();
        if self.mic_ready() {
            return Ok(());
        }
        let name = self.status.lock().choice.microphone.clone();
        ensure!(!name.is_empty(), "Choose a microphone in Audio first");
        self.set_mic(name)
    }
    /// Remember a microphone and open it, muted. Empty forgets it.
    pub fn choose_mic(&self, name: &str) -> Result<()> {
        let _guard = self.access.lock();
        ensure!(
            self.status.lock().choice.asio.is_none(),
            "Choose the driver's mic input under Local line and mic inputs"
        );
        self.set_mic(name.to_owned())?;
        self.status.lock().choice.microphone = name.to_owned();
        self.status.lock().mic_error.clear();
        self.saved_mic.lock().device = name.to_owned();
        Ok(())
    }
    fn set_mic(&self, name: String) -> Result<()> {
        self.send(Request {
            mic: Some(name),
            ..Default::default()
        })
    }
    /// At once for anyone listening. The audio thread lets the device go.
    pub fn close_mic(&self) {
        self.mic_off();
        self.local.lock().mic_cue = false;
        // Nothing to say otherwise, least of all to a running ASIO driver.
        if std::mem::take(&mut self.status.lock().mic_open) {
            // A busy audio thread tidies it up within three seconds.
            let _ = self.tx.try_send(Request {
                mic: Some(String::new()),
                ..Default::default()
            });
        }
    }
    pub fn mic_off(&self) {
        for press in &self.presses {
            press.fetch_add(1, Ordering::AcqRel);
        }
        self.local.lock().mic = 0;
    }
    /// A ticket for a press that may have to wait for the device.
    pub fn press(&self, cue: bool) -> u64 {
        self.presses[usize::from(cue)].fetch_add(1, Ordering::AcqRel) + 1
    }
    pub fn latest(&self, cue: bool, ticket: u64) -> bool {
        self.presses[usize::from(cue)].load(Ordering::Acquire) == ticket
    }
    pub fn saved_mic(&self) -> SavedMic {
        self.saved_mic.lock().clone()
    }
    pub fn outputs(&self) -> Outputs {
        self.wanted.lock().clone()
    }
    /// Remember how it went on air. True when that is new.
    pub fn mic_mode(&self, mode: u8) -> bool {
        std::mem::replace(&mut self.saved_mic.lock().mode, mode) != mode
    }
    /// The loudest input sample since the last call.
    pub fn mic_peak(&self) -> f32 {
        let peak = self.status.lock().mic_peak.clone();
        f32::from_bits(peak.swap(0, Ordering::Relaxed))
    }
    /// The same outputs with another microphone need no new output stream.
    pub fn only_mic_changes(&self, c: &Choice) -> bool {
        let s = self.status.lock();
        c.same_outputs(&s.choice) && c.microphone != s.choice.microphone
    }
    pub fn mic_enabled(&self) -> bool {
        let s = self.status.lock();
        !s.choice.microphone.is_empty() || s.choice.asio.as_ref().is_some_and(|p| p.mic.is_some())
    }
    /// A microphone or line input that can be heard now.
    pub fn input_live(&self) -> bool {
        let local = *self.local.lock();
        (local.mic > 0 && self.mic_enabled())
            || (0..DECKS).any(|i| local.input[i] == 1 && self.input_enabled(i))
    }
    pub fn input_enabled(&self, i: usize) -> bool {
        self.status
            .lock()
            .choice
            .asio
            .as_ref()
            .is_some_and(|p| p.channels[i].is_some())
    }
    pub fn local_control(&self, name: &str, i: usize, value: f64) -> Result<()> {
        ensure!(i < DECKS && value.is_finite(), "Invalid local input");
        if name == "mic" && value > 0. && !self.mic_enabled() {
            return Ok(());
        }
        if name == "miccue" && value > 0. {
            ensure!(
                {
                    let s = self.status.lock();
                    s.separate || (s.running && s.choice.speaker_cue)
                },
                "Choose a cue output first"
            );
            ensure!(self.mic_enabled(), "Choose a microphone first");
        }
        if matches!(name, "mic" | "miccue") {
            ensure!(value <= 0. || self.mic_ready(), "The microphone is closed");
            self.press(name == "miccue");
        }
        let mut p = self.local.lock();
        apply_local_control(&mut p, name, i, value)
    }

    pub fn drivers(&self) -> Result<Vec<String>> {
        if !crate::flags::on(crate::flags::Flag::Asio) {
            Ok(vec![])
        } else if self.isolated {
            Ok(vec![asio::simulated().driver])
        } else {
            asio::list()
        }
    }
    pub fn inspect(&self, name: String) -> Result<asio::Inventory> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Asio),
            "ASIO is off in this build"
        );
        let _guard = self.access.lock();
        if let Some(p) = &self.status.lock().choice.asio
            && p.device.driver == name
        {
            return Ok(p.device.clone());
        }
        if self.isolated {
            ensure!(name == asio::simulated().driver, "Unknown virtual driver");
            return Ok(asio::simulated());
        }
        thread::spawn(move || asio::inspect(&name))
            .join()
            .unwrap_or_else(|_| bail!("ASIO inspection failed"))
            .map_err(|e| self.unchanged(e))
    }
    /// The new driver failed before the working output was closed.
    pub(super) fn unchanged(&self, why: anyhow::Error) -> anyhow::Error {
        let s = self.status.lock();
        if s.running {
            kept(&s.choice, &why)
        } else {
            why
        }
    }
    /// List the Windows outputs again, for one plugged in after launch.
    /// The open streams are untouched.
    pub fn refresh(&self) -> Result<()> {
        if self.isolated {
            self.status.lock().microphones = vec![microphone::TEST.into()];
            return Ok(());
        }
        // A fresh thread, as for ASIO inspection: never the caller's COM state.
        let (found, inputs) = thread::spawn(|| -> Result<(Vec<DeviceInfo>, Vec<String>)> {
            let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
            let inputs = host
                .input_devices()
                .into_iter()
                .flatten()
                .filter_map(|d| d.name().ok())
                .collect();
            Ok((outputs(&host)?.into_iter().map(|d| d.0).collect(), inputs))
        })
        .join()
        .map_err(|_| anyhow::anyhow!("Could not list audio outputs"))??;
        let mut s = self.status.lock();
        s.devices = found;
        s.microphones = inputs;
        Ok(())
    }

    fn check_asio(&self, c: &Choice) -> Result<()> {
        if let Some(ref p) = c.asio {
            ensure!(
                crate::flags::on(crate::flags::Flag::Asio),
                "ASIO is off in this build"
            );
            ensure!(
                c.main.is_empty() && c.phones.is_empty() && c.pair == 0 && c.microphone.is_empty(),
                "Choose a single Windows audio driver"
            );
            if self.isolated {
                p.check(&asio::simulated())?
            } else {
                p.check(&p.device)?;
                // Do not open a second instance of an active single-client driver.
                let current = self.status.lock().choice.asio.clone();
                if current
                    .as_ref()
                    .is_none_or(|a| a.device.driver != p.device.driver)
                {
                    asio::check_driver(p).map_err(|e| self.unchanged(e))?;
                }
            }
        }
        Ok(())
    }

    /// `ready` runs after any driver check, just before the working output closes.
    pub fn change(&self, c: Choice, ready: impl Fn() -> Result<()>) -> Result<()> {
        let _guard = self.access.lock();
        ensure!(
            !c.speaker_cue || (c.asio.is_none() && c.phones.is_empty() && c.pair == 0),
            "Choose one cue output"
        );
        let previous = {
            let s = self.status.lock();
            // A lost Windows output that is being retried counts too.
            (s.running || s.retry_output().is_some()).then(|| s.choice.clone())
        };
        self.check_asio(&c)?;
        ready()?;
        // A fresh physical switch or explicit UI action is required after
        // arming a new microphone route.
        microphone::mute(&self.local);
        let before = self.wanted.lock().clone();
        let wanted = {
            let now = self.status.lock();
            let wanted = before.chosen(&c, &now.choice);
            // The same outputs again while others stand in for a missing one.
            (wanted != before || !before.away(&now)).then_some(wanted)
        };
        let windows = c.asio.is_none();
        let opened = if windows && wanted.is_none() {
            self.send(Request {
                wanted: true,
                ..Default::default()
            })
        } else {
            self.request(c, false)
        };
        let Err(e) = opened else {
            if let Some(wanted) = wanted.filter(|_| windows) {
                *self.wanted.lock() = wanted;
            }
            return Ok(());
        };
        let Some(previous) = previous else {
            bail!("{e}. Cue muted. Retry in Audio.")
        };
        if let Err(again) = self.request(previous.clone(), true) {
            if self.status.lock().retry_output().is_some() {
                bail!("{e}. Selecta keeps trying {}.", previous.main)
            }
            bail!("{e}. The previous output did not reopen ({again}). Choose one in Audio.")
        }
        Err(kept(&previous, &e))
    }
    fn request(&self, choice: Choice, fallback: bool) -> Result<()> {
        self.send(Request {
            choice,
            fallback,
            ..Default::default()
        })
    }
    fn send(&self, request: Request) -> Result<()> {
        let (done, rx) = bounded(1);
        self.tx
            .try_send(Request {
                done: Some(done),
                ..request
            })
            .map_err(|_| anyhow::anyhow!("Wait for audio setup"))?;
        rx.recv().context("Audio setup stopped")?
    }
}

fn kept(previous: &Choice, why: &anyhow::Error) -> anyhow::Error {
    let name = match &previous.asio {
        Some(p) => &p.device.driver,
        None if previous.main.is_empty() => "the previous output",
        None => &previous.main,
    };
    let why = why.to_string();
    anyhow::anyhow!("{}. Still on {name}.", why.trim_end_matches('.'))
}

fn apply_local_control(p: &mut LocalControls, name: &str, i: usize, value: f64) -> Result<()> {
    match name {
        "input" if matches!(value, 0. | 1. | 2.) => p.input[i] = value as u8,
        "line" if i >= 2 => p.line[i] = value > 0.,
        "mic" if matches!(value, 0. | 1. | 2.) => p.mic = value as u8,
        "miccue" => p.mic_cue = value > 0.,
        "booth" => p.booth = value.clamp(0., 1.) as f32,
        "miclow" => p.mic_low = value.clamp(0., 2.) as f32,
        "michigh" => p.mic_high = value.clamp(0., 2.) as f32,
        "miclevel" => p.mic_level = value.clamp(0., 1.5) as f32,
        _ => bail!("Unknown external signal control"),
    }
    Ok(())
}
