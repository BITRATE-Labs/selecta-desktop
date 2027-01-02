//! Small, per-profile preferences. The audio thread never reads a file or
//! waits for the writer. Changed preferences coalesce before reaching storage.
use super::*;
mod choices;
pub use choices::Saved;
use choices::State;

#[derive(Clone, Copy, Serialize, Deserialize, Default, PartialEq, Debug)]
#[serde(default)]
struct Last {
    sync: Option<bool>,
    lock: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    quantize: Option<bool>,
    assign: Option<i8>,
    bank: Bank,
    page: u8,
}

/// Studio stems cache sizes in GB. 0 is no limit.
pub const STEM_CACHE: [u8; 6] = [1, 2, 4, 8, 16, 0];

/// Both the deck arrows and the controller's cue call buttons use these.
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Stops {
    pub stop_memory: bool,
    pub stop_hot: bool,
    pub stop_loops: bool,
    pub stop_sections: bool,
    pub stop_phrases: bool,
    pub stop_notes: bool,
}
impl Default for Stops {
    fn default() -> Self {
        Self {
            stop_memory: true,
            stop_hot: true,
            stop_loops: true,
            stop_sections: true,
            stop_phrases: true,
            stop_notes: true,
        }
    }
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Settings {
    pub sync: bool,
    pub lock: bool,
    pub remember: bool,
    pub live_eject: bool,
    pub smart_load: bool,
    pub jog_breaks_sync: bool,
    pub solo_fader: bool,
    pub match_loudness: bool,
    pub snap_cue: bool,
    pub phrase_call: bool,
    #[serde(flatten)]
    pub stops: Stops,
    pub analysis_bpm: rhythm::BpmRange,
    pub confirm_close: bool,
    /// Closing the window leaves an icon in the Windows tray.
    pub keep_in_tray: bool,
    /// Ask before that, even when nothing is active.
    pub tray_ask: bool,
    /// Prepare Studio stems for each local track as it loads.
    pub studio: bool,
    /// Largest Studio stems cache in GB, or 0 for no limit.
    pub stem_cache: u8,
    pub speakers: f32,
    pub monitor: Tone,
    pub output: MasterBus,
    last: [Last; DECKS],
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            sync: false,
            lock: false,
            remember: true,
            live_eject: false,
            smart_load: true,
            jog_breaks_sync: false,
            solo_fader: false,
            match_loudness: true,
            snap_cue: false,
            phrase_call: false,
            stops: Stops::default(),
            analysis_bpm: rhythm::BpmRange::default(),
            confirm_close: true,
            keep_in_tray: false,
            tray_ask: true,
            studio: true,
            stem_cache: 4,
            speakers: 1.,
            monitor: Tone::default(),
            output: MasterBus::performance(),
            last: Default::default(),
        }
    }
}

impl Settings {
    /// Saved settings, repaired where a value is out of range.
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        Ok(Saved::parse(bytes)?.section::<Self>("").repaired())
    }
    fn repaired(self) -> Self {
        let mut s = self;
        s.speakers = s.speakers.clamp(0., 1.);
        if !STEM_CACHE.contains(&s.stem_cache) {
            s.stem_cache = Self::default().stem_cache;
        }
        if !s.output.valid() || s.output.legacy {
            s.output = MasterBus::performance();
        }
        if !s.monitor.valid() {
            s.monitor = Tone::default();
        }
        for deck in &mut s.last {
            deck.assign = deck.assign.filter(|a| (-1..=1).contains(a));
            deck.page = deck.page.min(1);
        }
        s
    }
    fn last(&self, side: usize) -> Last {
        if self.remember {
            self.last[side]
        } else {
            Last::default()
        }
    }
    pub fn load(&self, i: usize) -> LoadOptions {
        let d = self.last(i);
        LoadOptions {
            sync: d.sync.unwrap_or(self.sync),
            lock: d.lock.unwrap_or(self.lock),
            match_loudness: self.match_loudness,
        }
    }
    pub fn pads(&self) -> Pads {
        Pads {
            banks: std::array::from_fn(|i| self.last(i).bank),
            pages: std::array::from_fn(|i| self.last(i).page),
            quant: self.quantize(),
            ..Default::default()
        }
    }
    /// On until a DJ turns it off for that deck.
    pub fn quantize(&self) -> [bool; DECKS] {
        std::array::from_fn(|i| self.last(i).quantize.unwrap_or(true))
    }
    pub fn offline(&self) -> Live {
        let mut live = Live::default();
        live.mix.board.output = self.output;
        live.mix.phones.eq = self.monitor;
        for (i, d) in live.mix.board.decks.iter_mut().enumerate() {
            if let Some(side) = self.last(i).assign {
                d.assign = side;
            }
        }
        live
    }
    fn control(&mut self, c: Change) {
        if !self.remember {
            return;
        }
        let d = &mut self.last[c.side];
        match c.op {
            Op::Assign if matches!(c.value, -1. | 0. | 1.) => d.assign = Some(c.value as i8),
            Op::Lock => d.lock = Some(c.value != 0.),
            Op::Sync => d.sync = Some(c.value != 0.),
            _ => {}
        }
    }
    fn set(&mut self, option: Choice, on: bool) {
        match option {
            Choice::Remember => self.remember = on,
            Choice::ConfirmClose => self.confirm_close = on,
            Choice::KeepInTray => self.keep_in_tray = on,
            Choice::TrayAsk => self.tray_ask = on,
            Choice::SmartLoad => self.smart_load = on,
            Choice::JogBreaksSync => self.jog_breaks_sync = on,
            Choice::SoloFader => self.solo_fader = on,
            Choice::MatchLoudness => self.match_loudness = on,
            Choice::SnapCue => self.snap_cue = on,
            Choice::PhraseCall => self.phrase_call = on,
            Choice::Stop(stop) => self.stops.set(stop, on),
            Choice::LiveEject => self.live_eject = on,
            Choice::Studio => self.studio = on,
            Choice::Sync => self.sync_by_default(on),
            Choice::Lock => self.lock_by_default(on),
        }
    }

    fn sync_by_default(&mut self, on: bool) {
        self.sync = on;
        for deck in &mut self.last {
            deck.sync = None;
        }
    }

    fn lock_by_default(&mut self, on: bool) {
        self.lock = on;
        for deck in &mut self.last {
            deck.lock = None;
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Choice {
    Sync,
    Lock,
    Remember,
    LiveEject,
    SmartLoad,
    JogBreaksSync,
    SoloFader,
    MatchLoudness,
    SnapCue,
    PhraseCall,
    ConfirmClose,
    KeepInTray,
    TrayAsk,
    Studio,
    #[serde(untagged)]
    Stop(StopChoice),
}

#[derive(Deserialize)]
pub enum StopChoice {
    #[serde(rename = "stop_memory")]
    Memory,
    #[serde(rename = "stop_hot")]
    Hot,
    #[serde(rename = "stop_loops")]
    Loops,
    #[serde(rename = "stop_sections")]
    Sections,
    #[serde(rename = "stop_phrases")]
    Phrases,
    #[serde(rename = "stop_notes")]
    Notes,
}
impl Stops {
    fn set(&mut self, stop: StopChoice, on: bool) {
        match stop {
            StopChoice::Phrases => self.stop_phrases = on,
            StopChoice::Memory => self.stop_memory = on,
            StopChoice::Hot => self.stop_hot = on,
            StopChoice::Loops => self.stop_loops = on,
            StopChoice::Sections => self.stop_sections = on,
            StopChoice::Notes => self.stop_notes = on,
        }
    }
}

/// Where settings are kept: a file on Windows, IndexedDB in the browser.
pub trait Store: Send + Sync {
    /// The settings changed. Save them without blocking the caller.
    fn changed(&self, now: &Saved);
    /// Wait until the last change is saved.
    fn flush(&self) {}
    /// A read or save failure, reported once.
    fn error(&self) -> Option<String> {
        None
    }
}

#[derive(Clone)]
pub struct Profile {
    current: Arc<Mutex<State>>,
    store: Arc<dyn Store>,
}

impl Profile {
    pub fn new(saved: Saved, store: Box<dyn Store>) -> Self {
        Self {
            current: Arc::new(Mutex::new(State::open(saved, store.as_ref()))),
            store: Arc::from(store),
        }
    }
    pub fn get(&self) -> Settings {
        self.current.lock().settings
    }
    fn update(&self, f: impl FnOnce(&mut Settings)) {
        let mut state = self.current.lock();
        let old = state.settings;
        f(&mut state.settings);
        let new = state.settings;
        if new != old {
            state.saved.record("", &old, &new);
            self.store.changed(&state.saved);
        }
    }
    /// A saved choice of the window.
    pub fn value(&self, key: &str) -> Value {
        self.current.lock().saved.value(key)
    }
    pub fn deck_setting(&self, v: &Value) -> Result<()> {
        if v["setting"] == "analysis_bpm" {
            let range = field(v, "value")?;
            self.update(|s| s.analysis_bpm = range);
        } else {
            self.change(field(v, "setting")?, field(v, "on")?);
        }
        Ok(())
    }
    pub fn change(&self, c: Choice, on: bool) {
        self.update(|s| s.set(c, on))
    }
    pub fn bank(&self, i: usize, bank: Bank, page: u8) {
        self.update(|s| {
            if s.remember {
                s.last[i].bank = bank;
                s.last[i].page = page;
            }
        });
    }
    pub fn quantize(&self, i: usize, on: bool) {
        self.update(|s| {
            if s.remember {
                s.last[i].quantize = Some(on);
            }
        });
    }
    pub fn record(&self, m: Change) {
        self.update(|s| s.control(m));
    }
    pub fn output(&self, m: MasterBus) {
        self.update(|s| s.output = m);
    }
    pub fn monitor(&self, m: Tone) {
        self.update(|s| s.monitor = m);
    }
    pub fn stem_cache(&self, gb: u8) -> Result<()> {
        ensure!(STEM_CACHE.contains(&gb), "Choose a stem cache size");
        self.update(|s| s.stem_cache = gb);
        Ok(())
    }
    pub fn speakers(&self, value: f32) {
        self.update(|s| s.speakers = value);
    }
    pub fn error(&self) -> Option<String> {
        self.store.error()
    }
    pub fn flush(&self) {
        self.store.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Memory;
    impl Store for Memory {
        fn changed(&self, _: &Saved) {}
    }
    #[test]
    fn previously_chosen_call_stops_survive_new_defaults() -> Result<()> {
        let old =
            Settings::parse(br#"{"stop_memory":false,"stop_hot":false,"stop_sections":false}"#)?;
        assert!(!old.stops.stop_hot && !old.stops.stop_memory && !old.stops.stop_sections);
        assert!(old.stops.stop_phrases && old.stops.stop_notes && old.stops.stop_loops);
        Ok(())
    }
    #[test]
    fn cue_stops_are_independent_persistent_and_reset_together() -> Result<()> {
        let profile = Profile::new(Saved::default(), Box::new(Memory));
        let defaults = profile.get();
        let controls = [
            ("stop_memory", true),
            ("stop_hot", true),
            ("stop_loops", true),
            ("stop_sections", true),
            ("stop_phrases", true),
            ("stop_notes", true),
        ];
        for (key, start) in controls {
            assert_eq!(json!(defaults)[key], start);
            profile.deck_setting(&json!({"setting":key,"on":!start}))?;
        }
        let reopen = |p: &Profile| -> Result<Profile> {
            let bytes = serde_json::to_vec(&p.request(&json!({}))?["values"])?;
            Ok(Profile::new(Saved::parse(&bytes)?, Box::new(Memory)))
        };
        let restored = reopen(&profile)?;
        assert_eq!(
            restored.get().stops,
            Stops {
                stop_memory: false,
                stop_hot: false,
                stop_loops: false,
                stop_sections: false,
                stop_phrases: false,
                stop_notes: false
            }
        );
        for (key, start) in controls {
            restored.deck_setting(&json!({"setting":key,"on":start}))?;
        }
        assert_eq!(reopen(&restored)?.get().stops, defaults.stops);
        Ok(())
    }
    #[test]
    fn older_profiles_keep_explicit_stops_and_include_new_phrase_stops() -> Result<()> {
        let saved =
            Settings::parse(br#"{"stop_memory":false,"stop_sections":false,"stop_hot":true}"#)?;
        assert_eq!(
            saved.stops,
            Stops {
                stop_memory: false,
                stop_sections: false,
                ..Stops::default()
            }
        );
        assert!(saved.stops.stop_phrases);
        Ok(())
    }
    #[test]
    fn four_deck_preferences_preserve_existing_choices() -> Result<()> {
        let saved = Settings::parse(br#"{"last":[{},{},{},{"lock":true}],"speakers":0.4}"#)?;
        assert_eq!(saved.speakers, 0.4);
        assert_eq!(saved.last[3].lock, Some(true));
        assert_eq!(saved.last[7], Last::default());
        assert_eq!(Settings::parse(&serde_json::to_vec(&saved)?)?, saved);
        Ok(())
    }
    #[test]
    fn analysis_limits_can_be_cleared_independently_saved_and_reset() -> Result<()> {
        let p = Profile::new(Saved::default(), Box::new(Memory));
        let before = p.request(&json!({"first": {}, "from": null}))?;
        let initial = json!({"min":90,"max":200});
        let set = |value: Value| p.deck_setting(&json!({"setting":"analysis_bpm","value":value}));
        assert_eq!(before["defaults"]["analysis_bpm"], initial);
        assert!(before["values"].get("analysis_bpm").is_none());
        for value in [
            json!({"min":null,"max":155}),
            json!({"min":123,"max":null}),
            json!({"min":null,"max":null}),
            json!({"min":120,"max":160}),
        ] {
            set(value.clone())?;
            assert_eq!(p.request(&json!({}))?["values"]["analysis_bpm"], value);
            let restored = Settings::parse(&serde_json::to_vec(&p.get())?)?;
            assert_eq!(json!(restored.analysis_bpm), value);
        }
        assert!(set(json!({"min":180,"max":140})).is_err());
        assert_eq!(json!(p.get().analysis_bpm), json!({"min":120,"max":160}));
        set(initial)?;
        let after = p.request(&json!({"clear":["analysis_bpm"]}))?;
        assert!(after["values"].get("analysis_bpm").is_none());
        let restored = Settings::parse(br#"{"sync":true,"analysis_bpm":{"min":189,"max":98}}"#)?;
        assert!(restored.sync);
        assert_eq!(restored.analysis_bpm, rhythm::BpmRange::default());
        Ok(())
    }

    #[test]
    fn a_retired_wait_time_cannot_override_room_timing() -> Result<()> {
        for ms in [0, 500, 5000] {
            let saved = Saved::parse(&serde_json::to_vec(
                &json!({"seek_timeout_ms": ms,"sync":true}),
            )?)?;
            let profile = Profile::new(saved, Box::new(Memory));
            let snapshot = profile.request(&json!({"first":{}, "from":"0.8.0"}))?;
            assert_eq!(
                snapshot["values"],
                json!({"sync":true,"output":profile.get().output})
            );
            assert!(snapshot["defaults"].get("seek_timeout_ms").is_none());
            assert!(
                profile
                    .deck_setting(&json!({"setting":"seek_timeout_ms","value":ms}))
                    .is_err()
            );
        }
        Ok(())
    }
}
