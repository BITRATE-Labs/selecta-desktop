//! Automatic transfers wait for idle. A requested transfer can continue
//! during a local set, but only an explicit confirmation can end that set.
use super::*;
use crate::updates::Restart;

fn can_transfer(s: &Session, during_session: bool) -> bool {
    if s.status.lock().with_people() {
        return false;
    }
    let live = s.live.lock();
    live.master_send.is_none()
        && live.stream_send.is_none()
        && (during_session || (live.recorder.is_none() && live.idle_for_preview()))
}

impl Restart {
    /// Cover both audible and queued playback. A controller may have started
    /// another track after the DJ confirmed in the window.
    pub(super) fn covers(&self, live: &Live) -> bool {
        let matches = |board: &Board| {
            board.sampler.mask == 0
                && board.decks.iter().all(|d| !d.jog.moving())
                && match self {
                    Self::Idle => board.decks.iter().all(|d| !d.playing && !d.sounding()),
                    Self::EndSession { decks, .. } => {
                        **decks == board.decks.map(|d| (d.id, d.rev, d.starts, d.playing))
                    }
                }
        };
        let recording = match self {
            Self::Idle => None,
            Self::EndSession { recording, .. } => recording.as_ref(),
        };
        let same_take = match (&live.recorder, recording) {
            (None, None) => true,
            (Some(rec), Some((id, automatic))) => {
                rec.automatic == *automatic
                    && rec.root.file_name().and_then(|n| n.to_str()) == Some(id.as_str())
            }
            _ => false,
        };
        same_take
            && live.clock.is_none()
            && live.master_send.is_none()
            && live.stream_send.is_none()
            && matches(&live.mix.board)
            && matches(&live.mix.forecast().2)
    }
}

impl Desk {
    // Go live also takes mode before checking the restart flag. Neither
    // operation can slip between the other one's check and its state change.
    fn restart_update(&self, v: &Value) -> Result<Value> {
        let intent: Restart = serde_json::from_value(v["endSession"].clone())?;
        let mode = self.restart_mode(Some(&intent))?;
        self.updates.handle(v, || {
            !selecta_room::stage::keeping_time_for_others()
                && mode.session().is_ok_and(|s| intent.covers(&s.live.lock()))
        })
    }

    /// Called from CloseRequested. Never stop a recording during transfer or
    /// while the DJ can still cancel. Release audio locks before flushing it.
    pub(crate) fn finish_update_session(&self, intent: &Restart) -> Result<()> {
        let rec = {
            let mode = self.restart_mode(Some(intent))?;
            let mut live = mode.session()?.live.lock();
            ensure!(
                intent.covers(&live),
                "The session changed. Review the update again."
            );
            takes::detach(&mut live)
        };
        self.finish_detached(rec)
            .context("The recording could not be saved. Selecta stayed open.")?;
        Ok(())
    }

    pub(super) fn update_request(&self, v: &Value) -> Result<Value> {
        let old_policy =
            (v["action"] == "policy").then(|| self.updates.settings()["policy"].clone());

        let result = if v["action"] == "restart" {
            self.restart_update(v)
        } else {
            let during_session = v["action"] == "prepare" && v["duringSession"] == true;
            self.updates.handle(v, || {
                !selecta_room::stage::keeping_time_for_others()
                    && self.room_attempt.load(Ordering::Acquire) == 0
                    && self
                        .mode
                        .lock()
                        .session()
                        .is_ok_and(|s| can_transfer(s, during_session))
            })
        };
        if let (Some(before), Ok(after)) = (old_policy, &result)
            && before != after["policy"]
        {
            self.preferences.touched("updates");
        }
        let action = v["action"].as_str().unwrap_or("status");
        if action != "status" {
            crate::logs::line(&match &result {
                Ok(s) => format!(
                    "updates {action}: available {} · pending {}",
                    s["update"]["build"], s["pending"]
                ),
                Err(e) => format!("updates {action} failed. {e:#}"),
            });
        }
        result
    }
}

#[test]
fn updates_wait_for_solo_idle_with_no_active_recording() -> Result<()> {
    let idle_for_update = |s: &Session| can_transfer(s, false);
    let s = Session::polled(Library::default(), Live::default(), Faults::default());
    assert!(idle_for_update(&s));
    s.status.lock().role = Actor::Host;
    assert!(!idle_for_update(&s));
    assert!(!can_transfer(&s, true));
    let me = selecta_room::stage::Person {
        role: Actor::Host,
        ..Default::default()
    };
    let people = |list: &[selecta_room::stage::Person]| {
        s.status.lock().group.get_or_insert_default().people = list.to_vec();
    };
    people(std::slice::from_ref(&me));
    s.live.lock().clock = Some(selecta_engine::take::RoomClock::waiting());
    assert!(idle_for_update(&s), "nobody else is here");
    let mut listener = me.clone();
    listener.role = Actor::Dj(2);
    listener.access = selecta_room::stage::Access::Listener;
    people(&[me, listener]);
    assert!(!idle_for_update(&s) && !can_transfer(&s, true));
    s.live.lock().clock = None;
    s.status.lock().group = None;
    s.status.lock().role = Actor::Solo;
    let (tx, _rx) = crossbeam_channel::bounded(1);
    s.live.lock().stream_send = Some(Box::new(MasterSend::new(tx, Default::default())));
    assert!(!idle_for_update(&s), "a silent stream is still on air");
    assert!(!can_transfer(&s, true));
    s.live.lock().stream_send = None;
    let (tx, _rx) = crossbeam_channel::bounded(1);
    s.live.lock().master_send = Some(MasterSend::new(tx, Default::default()));
    assert!(!can_transfer(&s, true), "OBS audio is still on");
    s.live.lock().master_send = None;
    assert!(idle_for_update(&s));
    s.live.lock().mix.board.decks[1].playing = true;
    assert!(!idle_for_update(&s));
    assert!(can_transfer(&s, true));
    s.live.lock().mix.board.decks[1].playing = false;
    for automatic in [true, false] {
        let dir = tempfile::tempdir()?;
        s.live.lock().recorder = Some(Recorder::prepare_session(
            dir.path().join("take-1000-aaaa"),
            true,
            false,
            Actor::Solo,
            automatic,
        )?);
        assert!(!idle_for_update(&s));
        assert!(can_transfer(&s, true));
        s.live.lock().recorder = None;
        assert!(idle_for_update(&s));
    }
    Ok(())
}

#[test]
fn a_failed_recording_save_prevents_update_close() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = Desk::open(
        dir.path().join("Data"),
        dir.path().into(),
        "auto-update-save".into(),
        true,
    )?;
    let key = "take-1000-aaaa";
    let folder = takes::tests::record(&desk, key, true)?;
    fs::create_dir(folder.join("take.tmp"))?;
    let decks = desk
        .mode
        .lock()
        .session()?
        .live
        .lock()
        .mix
        .board
        .decks
        .map(|d| (d.id, d.rev, d.starts, d.playing));
    let intent = Restart::EndSession {
        decks: Box::new(decks),
        recording: Some((key.into(), true)),
    };
    let error = desk.finish_update_session(&intent).unwrap_err();
    assert!(error.to_string().contains("could not be saved"), "{error}");
    assert!(!folder.join("take.json").is_file());
    Ok(())
}
