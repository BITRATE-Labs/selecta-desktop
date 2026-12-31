//! The audience mic: when it may open, what going on air does to a recording,
//! and what this computer remembers. The device itself is `audio::microphone`.
use super::*;
use std::path::Path;

pub(super) const FILE: &str = "microphone.json";
pub(super) const OUTPUTS: &str = "outputs.json";

pub(super) fn saved<T: serde::de::DeserializeOwned + Default>(root: &Path, file: &str) -> T {
    fs::read(root.join(file))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn split_solo_replay(live: &mut selecta_engine::take::Live, saving: &mut takes::Saving<'_>) {
    // One waiting for the first play would hold a replay too. The
    // window arms the right kind next.
    if live.armed.as_ref().is_some_and(|r| r.replay) {
        live.armed = None;
    }
    if live.recorder.as_ref().is_some_and(|r| r.replay) {
        saving.1 = takes::detach(live);
    }
}

impl Desk {
    fn remember_mic(&self) {
        self.remember(FILE, &self.audio.saved_mic(), "your microphone");
    }
    pub(super) fn remember(&self, file: &str, value: &impl serde::Serialize, what: &str) {
        let path = self.root.join(file);
        let temp = path.with_extension("tmp");
        let result = serde_json::to_vec(value)
            .map_err(anyhow::Error::from)
            .and_then(|b| Ok(fs::write(&temp, b)?))
            .and_then(|()| Ok(fs::rename(&temp, &path)?));
        if let Err(e) = result {
            self.warn(format!("Could not remember {what}. {e}"));
        }
    }
    /// For whoever plays. In a room the clock decides who has it.
    fn mic_allowed<'a>(&self, mode: &'a Mode) -> Result<&'a Session> {
        let s = mode.session()?;
        ensure!(!s.listening(), "Ask to play first");
        Ok(s)
    }
    /// How this DJ is on the air: 0 = off, 1 = on, 2 = talkover. The room
    /// closes the mic of whoever loses the connection.
    pub(super) fn mic_mode(&self, room: &selecta_room::Status, board: &Board) -> u8 {
        if room.role == Actor::Solo {
            return self.audio.local.lock().mic;
        }
        let mine = board.mic.filter(|m| room.online && m.who == room.role);
        mine.map_or(0, |m| m.mode)
    }
    /// This DJ's mic is off here. Tell the room, so the music comes back now.
    pub(super) fn leave_air(&self, mode: &Mode) {
        if let Ok(s) = mode.session()
            && s.status.lock().role != Actor::Solo
            && !s.listening()
            && s.planned()
                .mic
                .is_none_or(|m| s.status.lock().role == m.who)
        {
            let _ = s.request(Change::new(0, Op::Mic, 0.));
        }
    }
    /// Pick a Windows microphone. It opens muted beside the running output.
    pub(super) fn choose_mic(&self, name: &str) -> Result<()> {
        self.mic_allowed(&self.mode.lock())?;
        // Opening takes a moment. Nothing else waits for it.
        self.audio.choose_mic(name)?;
        if let Err(e) = self.mic_allowed(&self.mode.lock()) {
            self.audio.close_mic();
            return Err(e);
        }
        self.remember_mic();
        self.leave_air(&self.mode.lock());
        self.end_mic_effect()
    }
    /// The Beat FX cannot stay on a mic that is gone.
    pub(super) fn end_mic_effect(&self) -> Result<()> {
        if !self.audio.mic_enabled()
            && let Ok(s) = self.mode.lock().session()
            && s.planned().beat_fx.target == MIC
        {
            s.request(Change::new(0, Op::BeatOn, 0.))?;
            s.request(Change::new(0, Op::BeatTarget, DECKS as f64))?;
        }
        Ok(())
    }

    fn check_mic_live(&self, mode: &Mode, cue: bool) -> Result<()> {
        let s = self.mic_allowed(mode)?;
        // A replay can't contain a live input. Selecta's own recording is
        // split instead. A room's replay has the voice as the room does.
        let live = s.live.lock();
        let own = live.clock.is_none()
            && live
                .recorder
                .as_ref()
                .is_some_and(|r| r.replay && !r.automatic);
        ensure!(!own, FINISH_RECORDING);
        let (role, mic) = (s.status.lock().role, live.mix.forecast().2.mic);
        ensure!(
            cue || mic.is_none_or(|m| m.who == role),
            "Another DJ has the audience mic"
        );
        Ok(())
    }

    fn recheck_open_mic(&self, mode: &Mode, cue: bool) -> Result<()> {
        if let Err(e) = self.check_mic_live(mode, cue) {
            if self.mic_allowed(mode).is_err() {
                self.audio.close_mic();
            }
            return Err(e);
        }
        Ok(())
    }

    /// `mic` (1 on, 2 talkover) or `miccue` up. Opens the chosen microphone
    /// first when it is closed, so it can wait on a device: never call this on
    /// the controller's thread. `press` is the ticket from `Audio::press`.
    pub(super) fn mic_live(&self, name: &str, value: f64, press: u64) -> Result<()> {
        let cue = name == "miccue";
        self.check_mic_live(&self.mode.lock(), cue)?;
        self.audio.open_mic()?;
        let mut saving = takes::Saving(self, None);
        {
            let mode = self.mode.lock();
            self.recheck_open_mic(&mode, cue)?;
            // Turned off again while it opened.
            if !self.audio.latest(cue, press) {
                return Ok(());
            }
            self.audio.local_control(name, 0, value)?;
            let s = mode.session()?;
            let room = s.status.lock().role != Actor::Solo;
            if room && !cue {
                s.request(Change::new(0, Op::Mic, value))?;
            }
            let mut live = s.live.lock();
            if !room {
                split_solo_replay(&mut live, &mut saving);
            }
        }
        if !cue && self.audio.mic_mode(value as u8) {
            self.remember_mic();
        }
        Ok(())
    }
    pub(crate) fn mic_on_air(&self) -> bool {
        self.mode.lock().session().is_ok_and(|s| {
            let board = s.planned();
            self.mic_mode(&s.status.lock(), &board) > 0
        })
    }
    /// The switch was already up when the controller connected.
    pub(crate) fn mic_switch_waits(&self) {
        if self.audio.mic_enabled() && !self.mic_on_air() {
            self.warn("Flip the mic switch off and on to use your microphone.".into());
        }
    }
    /// A controller's mic switch. Off acts at once. On may wait for a device
    /// or finish a recording, so it leaves the controller's thread.
    pub(super) fn mic_switch(&self, value: f64) -> Result<()> {
        if value <= 0. {
            self.audio.local_control("mic", 0, 0.)?;
            self.leave_air(&self.mode.lock());
            return Ok(());
        }
        let Some(me) = self.me.get().cloned() else {
            return Ok(());
        };
        // Taken here, so an Off that follows wins however the threads run.
        let press = self.audio.press(false);
        std::thread::Builder::new()
            .name("mic-switch".into())
            .spawn(move || {
                if let Some(desk) = me.upgrade()
                    && let Err(e) = desk.mic_live("mic", value, press)
                {
                    desk.warn(e.to_string());
                }
            })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    struct Lab {
        dir: tempfile::TempDir,
        desk: Arc<Desk>,
    }
    fn lab() -> Lab {
        let dir = tempfile::tempdir().unwrap();
        let desk = open(dir.path());
        Lab { dir, desk }
    }
    fn open(dir: &Path) -> Arc<Desk> {
        Desk::new(dir.join("Data"), dir.to_owned(), "microphone".into()).unwrap()
    }
    impl Lab {
        fn send(&self, v: Value) -> Result<Value, String> {
            self.desk.dispatch(v).map_err(|e| e.to_string())
        }
        fn choose(&self, name: &str) -> Result<Value, String> {
            self.send(json!({"cmd": "audio", "choice":
                {"main": "", "phones": "", "pair": 0, "microphone": name}}))
        }
        fn local(&self, name: &str, value: f64) -> Result<Value, String> {
            self.send(json!({"cmd": "local_audio", "name": name, "side": 0, "value": value}))
        }
        fn mic(&self) -> (bool, u8, bool) {
            let l = *self.desk.audio.local.lock();
            (self.desk.audio.status.lock().mic_open, l.mic, l.mic_cue)
        }
        fn record(&self, key: &str, automatic: bool) -> PathBuf {
            takes::tests::record(&self.desk, key, automatic).unwrap()
        }
        fn recording(&self) -> bool {
            let mode = self.desk.mode.lock();
            mode.session().unwrap().live.lock().recorder.is_some()
        }
        fn until(&self, what: &str, done: impl Fn(&Self) -> bool) {
            let end = std::time::Instant::now() + Duration::from_secs(10);
            while !done(self) {
                assert!(std::time::Instant::now() < end, "{what}");
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }
    const TEST: &str = "Test microphone";

    #[test]
    fn choosing_a_mic_is_remembered_and_opens_nothing_after_a_restart() {
        let mut lab = lab();
        assert!(
            lab.choose("Gone microphone")
                .unwrap_err()
                .contains("Reconnect")
        );
        assert_eq!(lab.desk.audio.status.lock().choice.microphone, "");
        lab.choose(TEST).unwrap();
        // Open for the meter, and heard nowhere.
        assert_eq!(lab.mic(), (true, 0, false));
        lab.local("mic", 1.).unwrap();
        lab.local("mic", 0.).unwrap();
        let dir = lab.dir;
        drop(lab.desk);
        lab = Lab {
            desk: open(dir.path()),
            dir,
        };
        assert_eq!(lab.desk.audio.status.lock().choice.microphone, TEST);
        assert_eq!(lab.mic(), (false, 0, false));
        // The way it last went on air.
        let view = lab.desk.snapshot(false);
        assert_eq!(view["audio"]["mic_mode"], 1);
        assert_eq!(view["audio"]["mic_open"], false);
        // One press opens it and goes on air.
        lab.local("mic", 2.).unwrap();
        assert_eq!(lab.mic(), (true, 2, false));
        lab.choose("").unwrap();
        assert_eq!(lab.mic(), (false, 0, false));
        let kept: crate::audio::SavedMic = saved(&lab.desk.root, FILE);
        assert_eq!(kept.device, "");
    }

    #[test]
    fn the_chosen_outputs_are_remembered_after_a_restart() {
        let lab = lab();
        lab.send(json!({"cmd": "audio", "choice":
            {"main": "Mixer", "phones": "Headset", "pair": 0}}))
            .unwrap();
        let kept = lab.desk.audio.outputs();
        let dir = lab.dir;
        drop(lab.desk);
        let desk = open(dir.path());
        assert_eq!(desk.audio.outputs(), kept);
        assert_eq!(
            serde_json::to_value(kept).unwrap(),
            json!({"main": "Mixer", "phones": "Headset", "pair": 0, "speaker_cue": false})
        );
    }

    #[test]
    fn a_recording_splits_when_the_mic_is_heard_not_when_it_is_chosen() {
        let lab = lab();
        let folder = lab.record("take-1000-aaaa", true);
        lab.choose(TEST).unwrap();
        assert!(lab.recording() && !folder.join("take.json").exists());
        lab.local("miccue", 1.).unwrap();
        assert_eq!(
            lab.desk.audio.mic_view(false),
            json!({"on_air": false, "in_headphones": true})
        );
        assert!(!lab.recording() && folder.join("take.json").is_file());
        lab.local("miccue", 0.).unwrap();
        // One the DJ started is theirs to finish. Off never asks.
        lab.record("take-1001-aaaa", false);
        for name in ["mic", "miccue"] {
            let e = lab.local(name, 1.).unwrap_err();
            assert!(e.starts_with("Finish your recording first"), "{e}");
        }
        lab.local("mic", 0.).unwrap();
        assert!(lab.recording());
        assert_eq!(lab.mic(), (true, 0, false));
    }

    #[test]
    fn joining_a_room_closes_an_off_mic_and_asks_about_a_live_one() {
        let lab = lab();
        lab.choose(TEST).unwrap();
        for name in ["mic", "miccue"] {
            lab.local(name, 1.).unwrap();
            let e = lab.send(json!({"cmd": "host"})).unwrap_err();
            assert!(e.starts_with("Turn off your microphone and line inputs first"));
            assert!(lab.mic().0, "a refused join closed the mic");
            // What "Turn off and continue" sends.
            lab.local(name, 0.).unwrap();
        }
        lab.send(json!({"cmd": "host"})).unwrap();
        assert_eq!(lab.mic(), (true, 0, false));
    }

    #[test]
    fn a_room_hears_the_mic_and_every_way_off_reaches_it() {
        use selecta_room::stage::{Playout, Relay};
        let lab = lab();
        lab.choose(TEST).unwrap();
        let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)
            .unwrap()
            .with_playout(Playout::Internet);
        let invite = relay.invite();
        std::thread::spawn(move || relay.run(Duration::from_secs(1)));
        lab.send(json!({"cmd": "join", "invite": invite, "name": "Mic", "replaceDecks": null}))
            .unwrap();
        lab.until("the room", |l| {
            l.desk.snapshot(false)["room"]["online"] == true
        });
        let on_air = |l: &Lab| l.desk.snapshot(false)["audio"]["local"]["mic"] == 1;
        let off: [&dyn Fn(); 4] = [
            &|| drop(lab.local("mic", 0.).unwrap()),
            &|| lab.desk.mic_switch(0.).unwrap(),
            &|| lab.desk.release_hardware(),
            &|| drop(lab.choose("").unwrap()),
        ];
        // The room's replay holds the voice, so nothing is split.
        lab.record("take-1000-aaaa", false);
        for (i, off) in off.iter().enumerate() {
            lab.desk.mic_switch(1.).unwrap();
            lab.until("on air", on_air);
            assert!(lab.desk.mic_on_air());
            off();
            // Before the clock would close it for want of a voice.
            let end = std::time::Instant::now() + Duration::from_millis(1500);
            lab.until(&format!("off {i}"), |l| !on_air(l));
            assert!(std::time::Instant::now() < end, "way {i}");
        }
        assert!(lab.recording());
        // A lost connection reads as off, as the room has it.
        lab.choose(TEST).unwrap();
        lab.desk.mic_switch(1.).unwrap();
        lab.until("on air", on_air);
        lab.desk.mode.lock().session().unwrap().interrupt();
        lab.until("offline", |l| {
            l.desk.snapshot(false)["room"]["online"] == false
        });
        assert!(!on_air(&lab) && !lab.desk.mic_on_air());
    }

    #[test]
    fn a_drivers_mic_joins_a_room_and_its_lines_do_not() {
        let lab = lab();
        let audio = &lab.desk.audio;
        let device = audio.inspect(audio.drivers().unwrap().remove(0)).unwrap();
        let open = |line: Value| {
            lab.send(
                json!({"cmd": "audio", "choice": {"main": "", "phones": "", "pair": 0,
                "asio": {"device": device, "frames": device.preferred, "master": 0,
                    "phones": null, "booth": null, "channels": [line, null, null, null], "mic": 0}}}),
            )
        };
        let host = || lab.send(json!({"cmd": "host"}));
        open(json!(1)).unwrap();
        assert_eq!(host().unwrap_err(), "Disconnect line inputs in Audio first");
        open(Value::Null).unwrap();
        lab.local("mic", 1.).unwrap();
        assert!(host().unwrap_err().starts_with("Turn off your microphone"));
        lab.local("mic", 0.).unwrap();
        host().unwrap();
        let e = open(json!(1)).unwrap_err();
        assert_eq!(e, "Use line inputs only during offline practice");
    }

    #[test]
    fn a_controller_switch_opens_the_chosen_mic_and_off_always_wins() {
        let lab = lab();
        lab.choose(TEST).unwrap();
        lab.desk.audio.close_mic();
        assert_eq!(lab.mic(), (false, 0, false));
        lab.desk.mic_switch(2.).unwrap();
        lab.until("on air", |l| l.mic() == (true, 2, false));
        // Off again before the device is ready.
        for _ in 0..20 {
            lab.desk.audio.close_mic();
            lab.desk.mic_switch(1.).unwrap();
            lab.desk.mic_switch(0.).unwrap();
        }
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(lab.mic().1, 0);
    }
}
