//! Deck preferences in the profile folder (decks.json). The rules live in
//! `selecta_desk::preferences`; this file only stores them. A writer thread
//! coalesces changes, so no caller waits for the disk.
use super::*;
use crossbeam_channel::{Sender, bounded};
use selecta_desk::preferences::{Profile, Saved, Store};
use std::{
    path::Path,
    thread,
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;

pub(super) const FILE: &str = "decks.json";

struct File {
    latest: Arc<Mutex<Saved>>,
    pending: Sender<Option<Sender<()>>>,
    fault: Arc<Mutex<Option<String>>>,
}

impl Store for File {
    fn changed(&self, now: &Saved) {
        *self.latest.lock() = now.clone();
        let _ = self.pending.try_send(None);
    }
    fn flush(&self) {
        let (tx, rx) = bounded(1);
        if self.pending.send(Some(tx)).is_err() || rx.recv().is_err() {
            *self.fault.lock() = Some("The deck settings writer stopped.".into());
        }
    }
    fn error(&self) -> Option<String> {
        self.fault.lock().take()
    }
}

fn read(path: &Path, fault: &mut Option<String>) -> Result<Saved> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Saved::default()),
        Err(e) => return Err(e.into()),
    };
    match Saved::parse(&bytes) {
        Ok(saved) => Ok(saved),
        Err(e) => {
            // Never overwrite an earlier rescue copy or a file that failed to open.
            let mut backup = path.with_extension("damaged.json");
            let mut n = 2;
            while backup.try_exists()? {
                backup = path.with_extension(format!("damaged.{n}.json"));
                n += 1;
            }
            fs::rename(path, backup)?;
            *fault = Some(format!("Could not read deck preferences. {e}"));
            Ok(Saved::default())
        }
    }
}

fn save(path: &Path, value: &Saved) -> Result<()> {
    let mut temp = NamedTempFile::new_in(path.parent().unwrap())?;
    serde_json::to_writer_pretty(&mut temp, value)?;
    temp.as_file().sync_all()?;
    // A virus scanner or search index may hold the old file for a moment.
    let mut tries = 20;
    while let Err(e) = temp.persist(path) {
        tries -= 1;
        if tries == 0 || e.error.kind() != std::io::ErrorKind::PermissionDenied {
            return Err(e.error.into());
        }
        temp = e.file;
        thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

pub(crate) fn open(root: &Path) -> Result<Profile> {
    let path = root.join(FILE);
    let fault = Arc::new(Mutex::new(None));
    let mut value = read(&path, &mut fault.lock())?;
    Midi::import_preferences(root, &mut value);
    let latest = Arc::new(Mutex::new(value.clone()));
    let (pending, rx) = bounded::<Option<Sender<()>>>(1);
    let data = latest.clone();
    let error = fault.clone();
    // A loaded snapshot may already include repaired values or legacy MIDI
    // imports that have never reached decks.json. Save it on the first flush.
    let mut written = None;
    thread::Builder::new()
        .name("deck-preferences".into())
        .spawn(move || {
            let mut ready = Instant::now();
            while let Ok(mut ack) = rx.recv() {
                // A drag can change many settings between writes. A flush
                // bypasses the timer, including while a drag is in progress.
                while ack.is_none() && Instant::now() < ready {
                    match rx.recv_timeout(ready.saturating_duration_since(Instant::now())) {
                        Ok(next) => ack = next,
                        Err(_) => break,
                    }
                }
                let next = data.lock().clone();
                if written.as_ref() != Some(&next) {
                    ready = Instant::now() + Duration::from_millis(500);
                    match save(&path, &next) {
                        Ok(()) => written = Some(next),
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
    use selecta_desk::preferences::{Choice, Settings};
    use std::os::windows::fs::OpenOptionsExt;
    #[test]
    fn a_file_held_for_a_moment_is_still_saved() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join(FILE);
        save(&path, &Saved::default())?;
        // An open file that nobody may replace, as a virus scanner keeps it.
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)?;
        assert!(NamedTempFile::new_in(dir.path())?.persist(&path).is_err());
        let free = thread::spawn(move || {
            thread::sleep(Duration::from_millis(200));
            drop(held);
        });
        let result = save(&path, &Saved::default());
        free.join().unwrap();
        result
    }
    #[test]
    fn only_successful_outside_edits_leave_names_without_values() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let desk = Desk::open(
            dir.path().join("Data"),
            dir.path().to_owned(),
            "choices".into(),
            true,
        )?;
        let ask = |v: Value| desk.dispatch(v);
        ask(json!({"cmd":"settings","first":{},"from":null}))?;
        let told = || desk.preferences.request(&json!({})).unwrap()["about"]["touched"].clone();
        ask(json!({"cmd":"updates","action":"status"}))?;
        ask(json!({"cmd":"recordings","action":"dismiss"}))?;
        ask(json!({"cmd":"previews","enabled":true}))?;
        assert!(ask(json!({"cmd":"pads","jumps":vec![0; 8]})).is_err());
        assert!(ask(json!({"cmd":"previews","enabled":"no"})).is_err());
        assert_eq!(told(), json!([]));
        ask(json!({"cmd":"previews","enabled":false}))?;
        ask(json!({"cmd":"previews","enabled":true}))?;
        ask(json!({"cmd":"pads","jumps":[1,2,3,4,5,6,7,8]}))?;
        let state = desk.preferences.request(&json!({}))?;
        assert_eq!(told(), json!(["decks.jumpPads", "previews"]));
        assert_eq!(state["values"], json!({}));
        assert!(state["about"]["seen"].as_object().unwrap().is_empty());
        Ok(())
    }

    #[test]
    fn a_damaged_document_is_recovered_without_overwriting_an_earlier_rescue() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        fs::write(root.join("decks.damaged.json"), b"earlier")?;
        fs::write(root.join("decks.json"), b"{broken")?;
        let p = open(root)?;
        assert!(p.error().is_some());
        assert!(p.error().is_none());
        p.request(&json!({"first":{},"from":null}))?;
        p.flush();
        assert_eq!(fs::read(root.join("decks.damaged.json"))?, b"earlier");
        assert_eq!(fs::read(root.join("decks.damaged.2.json"))?, b"{broken");
        assert!(!Saved::parse(&fs::read(root.join("decks.json"))?)?.first());
        Ok(())
    }

    #[test]
    fn controller_preferences_migrate_once_and_leave_the_old_files_for_rollback() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let controller = br#"{"automatic":true,"feedback":false,"jog_media":false,"ticks":"bad"}"#;
        let pickup = br#"{"mode":"catch","overrides":{"a.low":"instant"}}"#;
        fs::write(root.join("controller.json"), controller)?;
        fs::write(root.join("midi-pickup.json"), pickup)?;
        let p = open(root)?;
        let midi = Midi::using(root.join("midi.json"), p.clone());
        let current = p.request(&json!({"first":{},"from":"0.8.0"}))?;
        // Those of the old files. The change list adds its own.
        let moved = |k: &&String| k.starts_with("midi.") || k.starts_with("pickup.");
        let values = current["values"].as_object().unwrap();
        assert_eq!(values.keys().filter(moved).count(), 3);
        let output = json!(p.get().output);
        assert_eq!(current["values"]["output"], output);
        assert_eq!(current["values"]["midi.feedback"], false);
        assert_eq!(current["values"]["pickup.mode"], "catch");
        assert_eq!(current["values"]["pickup.overrides"]["a.low"], "instant");
        assert!(midi.prefs().jog_media && !midi.prefs().feedback);
        assert!(
            current["about"]["told"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["id"] == "0.8.1-jog-media")
        );
        midi.configure_pickup(&json!({"mode":"instant","overrides":{}}))?;
        p.request(&json!({"clear":["pickup.mode","pickup.overrides"]}))?;
        p.flush();
        drop(midi);
        drop(p);
        assert_eq!(fs::read(root.join("controller.json"))?, controller);
        assert_eq!(fs::read(root.join("midi-pickup.json"))?, pickup);
        let after = open(root)?.request(&json!({}))?;
        let values = after["values"].as_object().unwrap();
        assert_eq!(values.keys().filter(moved).count(), 1);
        assert_eq!(after["values"]["midi.feedback"], false);
        assert_eq!(after["values"]["output"], output);
        Ok(())
    }

    #[test]
    fn new_profiles_start_uncompressed_and_keep_an_explicit_choice() {
        let root = tempfile::tempdir().unwrap();
        let p = open(root.path()).unwrap();
        let out = p.get().offline().mix.board.output;
        assert!(out.limiter && out.ceiling <= -1.);
        assert_eq!((out.headroom, out.makeup, out.threshold), (4., 0., -6.));
        assert!(!out.compressor && !out.upward && !out.multiband && out.rider);
        assert_eq!((out.rider_max, out.lift_max), (0., 2.));
        p.output(MasterBus {
            compressor: true,
            upward: true,
            multiband: true,
            rider_max: 2.,
            ..out
        });
        p.flush();
        drop(p);
        let p = open(root.path()).unwrap();
        let chosen = p.get().offline().mix.board.output;
        assert!(chosen.compressor && chosen.upward && chosen.multiband);
        assert_eq!(chosen.rider_max, 2.);
    }

    #[test]
    fn reset_master_reaches_the_defaults_in_the_mix_and_in_the_profile() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("Data");
        fs::create_dir(&root)?;
        let desk = Desk::open(root, dir.path().into(), "reset".into(), true)?;
        for (op, value) in [("compressor", 1.), ("ceiling", -3.), ("reset_output", 0.)] {
            let change = json!({"op":op,"side":0,"value":value});
            desk.dispatch(json!({"cmd":"control","change":change}))?;
        }
        // The moves of a reset reach the mixer one after the other.
        let planned = || -> Result<MasterBus> { Ok(desk.mode.lock().session()?.planned().output) };
        let end = Instant::now() + Duration::from_secs(5);
        while planned()? != MasterBus::performance() && Instant::now() < end {
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(planned()?, MasterBus::performance());
        assert_eq!(desk.preferences.get().output, MasterBus::performance());
        Ok(())
    }

    #[test]
    fn the_master_choice_updates_the_idle_mixer_and_survives_restart() -> Result<()> {
        for choice in ["keep", "use"] {
            let dir = tempfile::tempdir()?;
            let root = dir.path().join("Data");
            fs::create_dir(&root)?;
            let mut old = MasterBus {
                multiband: false,
                upward: false,
                lift_threshold: -20.,
                lift_max: 7.,
                lift_attack_ms: 75.,
                lift_release_ms: 10.,
                lift_makeup: 4.,
                lift_ratio: 4.,
                rider_max: 5.,
                headroom: 7.,
                ceiling: -3.,
                compressor: false,
                threshold: -18.,
                limiter: false,
                rider: false,
                ..MasterBus::performance()
            };
            old.eq.points[3].gain = 3.;
            old.response.hold_s = 9.;
            let document = json!({"about":{"shown":"0.8.2"},"output":old,"speakers":0.5});
            fs::write(root.join("decks.json"), serde_json::to_vec(&document)?)?;
            let desk = Desk::open(root.clone(), dir.path().into(), "choices".into(), true)?;
            let live = desk.mode.lock().session()?.live.clone();
            assert_eq!(live.lock().mix.board.output, old);
            let settings = |choice| desk.dispatch(json!({"cmd":"settings","master":choice}));
            assert!(settings("invalid").is_err());
            let reply = settings(choice)?;
            let wanted = if choice == "keep" {
                old
            } else {
                MasterBus {
                    eq: old.eq,
                    ..MasterBus::performance()
                }
            };
            assert_eq!(reply["values"]["output"], json!(wanted));
            assert_eq!(reply["values"]["speakers"], 0.5);
            assert_eq!(live.lock().mix.board.output, wanted);
            assert_eq!(desk.preferences.get().output, wanted);
            assert!(settings("use").is_err());
            let copy = dir.path().join("Duplicate");
            fs::create_dir(&copy)?;
            desk.copy_setup(&copy)?;
            drop(desk);
            for folder in [&root, &copy] {
                let reopened = open(folder)?;
                assert_eq!(reopened.get().output, wanted);
                let saved = reopened.request(&json!({}))?;
                assert!(
                    saved["about"]["done"]
                        .as_array()
                        .unwrap()
                        .contains(&json!("master-dynamics-v1"))
                );
            }
        }
        Ok(())
    }

    #[test]
    fn refusing_a_master_change_never_spends_the_choice_or_changes_the_sound() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("Data");
        fs::create_dir(&root)?;
        fs::write(root.join("decks.json"), br#"{"about":{"shown":"0.8.2"}}"#)?;
        let desk = Desk::open(root, dir.path().into(), "choices".into(), true)?;
        let (live, status) = {
            let mode = desk.mode.lock();
            let session = mode.session()?;
            (session.live.clone(), session.status.clone())
        };
        let original = desk.preferences.request(&json!({}))?;
        let refused = || {
            assert!(
                desk.dispatch(json!({"cmd":"settings","master":"use"}))
                    .is_err()
            );
            assert_eq!(desk.preferences.request(&json!({})).unwrap(), original);
            assert_eq!(
                json!(live.lock().mix.board.output),
                original["values"]["output"]
            );
        };
        desk.room_attempt.store(1, Ordering::Release);
        refused();
        desk.room_attempt.store(0, Ordering::Release);
        status.lock().role = Actor::Host;
        refused();
        status.lock().role = Actor::Solo;
        status.lock().group = Some(Default::default());
        refused();
        status.lock().group = None;
        live.lock().mix.board.decks[0].playing = true;
        refused();
        live.lock().mix.board.decks[0].playing = false;
        let (tx, _rx) = bounded(1);
        live.lock().stream_send = Some(Box::new(MasterSend::new(tx, Default::default())));
        refused();
        live.lock().stream_send = None;
        let take = dir.path().join("take");
        let recorder = Recorder::start(take.clone(), true, false, Actor::Solo, &live.lock().mix)?;
        live.lock().recorder = Some(recorder);
        live.lock().render(&mut [Output::default(); BLOCK]);
        refused();
        desk.finish()?;
        let replay = Player::new(Arc::new(History::open(&take)?), HashMap::new());
        *desk.mode.lock() = Mode::Review("take".into(), Arc::new(Mutex::new(replay)));
        refused();
        Ok(())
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
        p.change(Choice::Sync, true);
        p.change(Choice::Sync, false);
        p.request(&json!({"clear":["sync"]})).unwrap();
        assert!(p.request(&json!({"clear":["monitor","output"]})).is_err());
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
        p.request(&json!({"first":{},"from":null})).unwrap();
        assert!(p.get().confirm_close);
        assert!(!p.get().keep_in_tray && p.get().tray_ask);
        p.change(Choice::KeepInTray, true);
        p.change(Choice::ConfirmClose, false);
        p.change(Choice::TrayAsk, false);
        assert!(!p.get().smart_load);
        p.change(Choice::SmartLoad, true);
        assert!(!p.get().jog_breaks_sync);
        p.change(Choice::JogBreaksSync, true);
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
        assert!(x.smart_load);
        assert!(x.jog_breaks_sync);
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
