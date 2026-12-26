//! Deck preferences in the profile folder (decks.json). The rules live in
//! `selecta_desk::preferences`; this file only stores them. A writer thread
//! coalesces changes, so no caller waits for the disk.
use super::*;
use crossbeam_channel::{Sender, bounded};
use selecta_desk::preferences::{Profile, Settings, Store};
use std::{path::Path, thread};

struct File {
    latest: Arc<Mutex<Settings>>,
    pending: Sender<Option<Sender<()>>>,
    fault: Arc<Mutex<Option<String>>>,
}

impl Store for File {
    fn changed(&self, now: Settings) {
        *self.latest.lock() = now;
        let _ = self.pending.try_send(None);
    }
    fn flush(&self) {
        let (tx, rx) = bounded(1);
        if self.pending.send(Some(tx)).is_ok() {
            let _ = rx.recv();
        }
    }
    fn error(&self) -> Option<String> {
        self.fault.lock().take()
    }
}

fn read(path: &Path) -> Result<Settings> {
    if !path.is_file() {
        return Ok(Settings::default());
    }
    Settings::parse(&fs::read(path)?)
}

pub(super) fn open(root: &Path) -> Result<Profile> {
    let path = root.join("decks.json");
    let fault = Arc::new(Mutex::new(None));
    let value = read(&path).unwrap_or_else(|e| {
        *fault.lock() = Some(format!("Could not read deck preferences. {e}"));
        Settings::default()
    });
    let latest = Arc::new(Mutex::new(value));
    let (pending, rx) = bounded::<Option<Sender<()>>>(1);
    let data = latest.clone();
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
                            *error.lock() = Some(format!("Could not save deck preferences. {e}"))
                        }
                    }
                }
                if let Some(reply) = ack {
                    let _ = reply.send(());
                }
            }
        })?;
    Ok(Profile::new(
        value,
        Box::new(File {
            latest,
            pending,
            fault,
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use selecta_desk::preferences::Choice;
    #[test]
    fn new_profiles_start_compressed_and_keep_an_explicit_opt_out() {
        let root = tempfile::tempdir().unwrap();
        let p = open(root.path()).unwrap();
        let out = p.get().offline().mix.board.output;
        assert!(out.compressor && out.makeup > 0. && out.ceiling <= -1.);
        p.output(MasterBus {
            compressor: false,
            ..out
        });
        p.flush();
        drop(p);
        let p = open(root.path()).unwrap();
        assert!(!p.get().offline().mix.board.output.compressor);
    }
    #[test]
    fn studio_stems_default_on_for_new_and_existing_profiles_and_a_saved_off_wins() {
        let root = tempfile::tempdir().unwrap();
        assert!(open(root.path()).unwrap().get().studio);
        // A profile saved before the preference existed.
        fs::write(root.path().join("decks.json"), r#"{"sync":true}"#).unwrap();
        let p = open(root.path()).unwrap();
        assert!(p.get().studio && p.get().sync);
        p.change(Choice::Studio, false);
        p.flush();
        drop(p);
        assert!(!open(root.path()).unwrap().get().studio);
    }
    #[test]
    fn independent_eq_survives_reset_without_restoring_cue_or_sending_audio() {
        let root = tempfile::tempdir().unwrap();
        let p = open(root.path()).unwrap();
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
        let p = open(root.path()).unwrap();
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
        let p = open(root.path()).unwrap();
        assert!(p.get().confirm_close);
        assert!(!p.get().keep_in_tray && p.get().tray_ask);
        p.change(Choice::KeepInTray, true);
        p.change(Choice::ConfirmClose, false);
        p.change(Choice::TrayAsk, false);
        assert!(p.get().smart_load);
        p.change(Choice::SmartLoad, false);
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
        let p = open(root.path()).unwrap();
        let x = p.get();
        assert!(x.live_eject);
        assert!(!x.smart_load);
        assert!(!x.confirm_close);
        assert!(x.keep_in_tray && !x.tray_ask);
        assert!(x.load(2).lock && x.load(2).sync);
        assert!(!x.load(3).lock && !x.load(3).sync);
        assert_eq!(x.offline().mix.board.decks[1].assign, -1);
        assert!(x.offline().mix.board.tempo_master.is_none());
        assert_eq!(x.pads().pages[1], 1);
        assert_eq!(x.pads().banks[1], Bank::Loop);
        assert_eq!(open(other.path()).unwrap().get(), Settings::default());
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
