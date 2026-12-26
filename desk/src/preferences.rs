//! Small, per-profile preferences. The audio thread never reads a file or
//! waits for the writer. Changed preferences coalesce before reaching storage.
use super::*;

#[derive(Clone, Copy, Serialize, Deserialize, Default, PartialEq, Debug)]
#[serde(default)]
struct Last {
    sync: Option<bool>,
    lock: Option<bool>,
    assign: Option<i8>,
    bank: Bank,
    page: u8,
}

/// Studio stems cache sizes in GB. 0 is no limit.
pub const STEM_CACHE: [u8; 6] = [1, 2, 4, 8, 16, 0];

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Settings {
    pub sync: bool,
    pub lock: bool,
    pub remember: bool,
    pub live_eject: bool,
    pub smart_load: bool,
    pub seek_timeout_ms: u32,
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
            seek_timeout_ms: 2000,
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
        let mut saved: serde_json::Value = serde_json::from_slice(bytes)?;
        if let Some(last) = saved.get_mut("last").and_then(|v| v.as_array_mut())
            && last.len() == 4
        {
            last.resize(DECKS, serde_json::json!({}));
        }
        let mut s: Self = serde_json::from_value(saved)?;
        s.seek_timeout_ms = s.seek_timeout_ms.min(5000);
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
        Ok(s)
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
        }
    }
    pub fn pads(&self) -> Pads {
        Pads {
            banks: std::array::from_fn(|i| self.last(i).bank),
            pages: std::array::from_fn(|i| self.last(i).page),
            ..Default::default()
        }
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
            Choice::LiveEject => self.live_eject = on,
            Choice::Studio => self.studio = on,
            Choice::Sync => {
                self.sync = on;
                for deck in &mut self.last {
                    deck.sync = None;
                }
            }
            Choice::Lock => {
                self.lock = on;
                for deck in &mut self.last {
                    deck.lock = None;
                }
            }
            Choice::Reset => {
                *self = Self {
                    monitor: self.monitor,
                    speakers: self.speakers,
                    output: self.output,
                    ..Self::default()
                }
            }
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
    ConfirmClose,
    KeepInTray,
    TrayAsk,
    Studio,
    Reset,
}

/// Where settings are kept: a file on Windows, IndexedDB in the browser.
pub trait Store: Send + Sync {
    /// The settings changed. Save them without blocking the caller.
    fn changed(&self, now: Settings);
    /// Wait until the last change is saved.
    fn flush(&self) {}
    /// A read or save failure, reported once.
    fn error(&self) -> Option<String> {
        None
    }
}

pub struct Profile {
    current: Mutex<Settings>,
    store: Box<dyn Store>,
}

impl Profile {
    pub fn new(value: Settings, store: Box<dyn Store>) -> Self {
        Self {
            current: Mutex::new(value),
            store,
        }
    }
    pub fn get(&self) -> Settings {
        *self.current.lock()
    }
    fn update(&self, f: impl FnOnce(&mut Settings)) {
        let mut s = self.current.lock();
        let old = *s;
        f(&mut s);
        if *s != old {
            self.store.changed(*s);
        }
    }
    pub fn deck_setting(&self, v: &Value) -> Result<()> {
        if v["setting"] == "seek_timeout_ms" {
            let ms: u32 = field(v, "value")?;
            ensure!(ms <= 5000, "Choose a seek timeout up to 5 seconds");
            self.update(|s| s.seek_timeout_ms = ms);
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
mod seek_tests {
    use super::*;
    struct Memory;
    impl Store for Memory {
        fn changed(&self, _: Settings) {}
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
    fn room_seek_timeout_is_bounded_and_survives_reload() -> Result<()> {
        let profile = Profile::new(Settings::parse(b"{}")?, Box::new(Memory));
        assert_eq!(profile.get().seek_timeout_ms, 2000);
        for ms in [0, 500, 5000] {
            profile.deck_setting(&json!({"setting":"seek_timeout_ms","value":ms}))?;
            let restored = Settings::parse(&serde_json::to_vec(&profile.get())?)?;
            assert_eq!(restored.seek_timeout_ms, ms);
        }
        assert!(
            profile
                .deck_setting(&json!({"setting":"seek_timeout_ms","value":6000}))
                .is_err()
        );
        Ok(())
    }
}
