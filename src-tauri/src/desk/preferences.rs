//! Small, per-profile preferences. The audio thread never reads a file or
//! waits for the writer. Changed preferences coalesce before reaching disk.
use super::*;
use crossbeam_channel::{Sender, bounded};
use std::{path::Path, thread};

#[derive(Clone, Copy, Serialize, Deserialize, Default, PartialEq, Debug)]
#[serde(default)]
struct Last {
    sync: Option<bool>,
    lock: Option<bool>,
    assign: Option<i8>,
    bank: Bank,
    page: u8,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub(super) struct Settings {
    pub sync: bool,
    pub lock: bool,
    pub remember: bool,
    pub live_eject: bool,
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
            speakers: 1.,
            monitor: Tone::default(),
            output: MasterBus::performance(),
            last: Default::default(),
        }
    }
}

impl Settings {
    fn read(path: &Path) -> Result<Self> {
        if !path.is_file() {
            return Ok(Self::default());
        }
        let mut s: Self = serde_json::from_slice(&fs::read(path)?)?;
        s.speakers = s.speakers.clamp(0., 1.);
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
    pub(super) fn load(&self, i: usize) -> LoadOptions {
        let d = self.last(i);
        LoadOptions {
            sync: d.sync.unwrap_or(self.sync),
            lock: d.lock.unwrap_or(self.lock),
        }
    }
    pub(super) fn pads(&self) -> Pads {
        Pads {
            banks: std::array::from_fn(|i| self.last(i).bank),
            pages: std::array::from_fn(|i| self.last(i).page),
            ..Default::default()
        }
    }
    pub(super) fn offline(&self) -> Live {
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
            Choice::LiveEject => self.live_eject = on,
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
pub(super) enum Choice {
    Sync,
    Lock,
    Remember,
    LiveEject,
    Reset,
}

pub(super) struct Profile {
    current: Arc<Mutex<Settings>>,
    pending: Sender<Option<Sender<()>>>,
    fault: Arc<Mutex<Option<String>>>,
}

impl Profile {
    pub fn open(root: &Path) -> Result<Self> {
        let path = root.join("decks.json");
        let fault = Arc::new(Mutex::new(None));
        let value = Settings::read(&path).unwrap_or_else(|e| {
            *fault.lock() = Some(format!("Could not read deck preferences. {e}"));
            Settings::default()
        });
        let current = Arc::new(Mutex::new(value));
        let (pending, rx) = bounded::<Option<Sender<()>>>(1);
        let data = current.clone();
        let error = fault.clone();
        thread::Builder::new()
            .name("deck-preferences".into())
            .spawn(move || {
                let temp = path.with_extension("tmp");
                let mut written = value;
                while let Ok(ack) = rx.recv() {
                    let next = *data.lock();
                    if next != written {
                        let result = (|| -> Result<()> {
                            fs::write(&temp, serde_json::to_vec_pretty(&next)?)?;
                            fs::rename(&temp, &path)?;
                            Ok(())
                        })();
                        match result {
                            Ok(()) => written = next,
                            Err(e) => {
                                *error.lock() =
                                    Some(format!("Could not save deck preferences. {e}"))
                            }
                        }
                    }
                    if let Some(reply) = ack {
                        let _ = reply.send(());
                    }
                }
            })?;
        Ok(Self {
            current,
            pending,
            fault,
        })
    }
    pub fn get(&self) -> Settings {
        *self.current.lock()
    }
    fn update(&self, f: impl FnOnce(&mut Settings)) {
        let mut s = self.current.lock();
        let old = *s;
        f(&mut s);
        if *s != old {
            let _ = self.pending.try_send(None);
        }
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
    pub fn speakers(&self, value: f32) {
        self.update(|s| s.speakers = value);
    }
    pub fn error(&self) -> Option<String> {
        self.fault.lock().take()
    }
    pub fn flush(&self) {
        let (tx, rx) = bounded(1);
        if self.pending.send(Some(tx)).is_ok() {
            let _ = rx.recv();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_profiles_start_compressed_and_keep_an_explicit_opt_out() {
        let root = tempfile::tempdir().unwrap();
        let p = Profile::open(root.path()).unwrap();
        let out = p.get().offline().mix.board.output;
        assert!(out.compressor && out.makeup > 0. && out.ceiling <= -1.);
        p.output(MasterBus {
            compressor: false,
            ..out
        });
        p.flush();
        drop(p);
        let p = Profile::open(root.path()).unwrap();
        assert!(!p.get().offline().mix.board.output.compressor);
    }
    #[test]
    fn independent_eq_survives_reset_without_restoring_cue_or_sending_audio() {
        let root = tempfile::tempdir().unwrap();
        let p = Profile::open(root.path()).unwrap();
        let mut eq = Tone {
            low: 4.,
            graphic: true,
            ..Tone::default()
        };
        assert_eq!(
            serde_json::to_value(Phones {
                eq,
                ..Phones::default()
            })
            .unwrap()["eq"]["graphic"],
            true
        );
        eq.points[5].gain = -2.;
        let mut bus = MasterBus {
            threshold: -22.,
            compressor: true,
            upward: true,
            lift_threshold: -4.5,
            lift_ratio: 3.5,
            lift_attack_ms: 120.,
            lift_release_ms: 8.5,
            lift_makeup: -1.5,
            multiband: true,
            limiter: false,
            ..MasterBus::default()
        };
        bus.eq.graphic = true;
        bus.eq.points[2].gain = 3.;
        p.monitor(eq);
        p.output(bus);
        p.change(Choice::Reset, true);
        p.flush();
        drop(p);
        let p = Profile::open(root.path()).unwrap();
        let mix = p.get().offline().mix;
        assert_eq!(mix.phones.eq, eq);
        assert_eq!(mix.board.output, bus);
        assert!(!mix.phones.master && !mix.phones.cue.iter().any(|v| *v));
        assert!(mix.board.decks.iter().all(|d| !d.playing));
    }
    #[test]
    fn per_profile_defaults_survive_a_restart_but_never_restore_a_playing_deck() {
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let p = Profile::open(root.path()).unwrap();
        assert!(!p.get().live_eject);
        p.change(Choice::LiveEject, true);
        p.change(Choice::Sync, true);
        p.record(Change::new(3, Op::Sync, 0.));
        p.record(Change::new(2, Op::Lock, 1.));
        p.record(Change::new(1, Op::Assign, -1.));
        p.record(Change::new(0, Op::Master, 1.4));
        for n in 0..90 {
            p.bank(1, Bank::Loop, n % 2);
        }
        p.flush();
        drop(p);
        let p = Profile::open(root.path()).unwrap();
        let x = p.get();
        assert!(x.live_eject);
        assert!(x.load(2).lock && x.load(2).sync);
        assert!(!x.load(3).lock && !x.load(3).sync);
        assert_eq!(x.offline().mix.board.decks[1].assign, -1);
        assert!(x.offline().mix.board.tempo_master.is_none());
        assert_eq!(x.pads().pages[1], 1);
        assert_eq!(x.pads().banks[1], Bank::Loop);
        assert_eq!(
            Profile::open(other.path()).unwrap().get(),
            Settings::default()
        );
        p.change(Choice::Sync, true);
        assert!(p.get().load(3).sync);
        p.change(Choice::Remember, false);
        assert_eq!(
            p.get().offline().mix.board,
            Board {
                output: MasterBus::performance(),
                ..Default::default()
            }
        );
        assert!(!p.get().load(2).lock);
        assert_eq!(p.get().pads().banks, [Bank::Jump; DECKS]);
        p.flush();
    }
}
