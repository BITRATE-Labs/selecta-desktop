//! Automatic transfers wait for idle. A requested transfer can continue
//! during a local set. A restart never ends one.
use super::*;

/// Why a download waits.
fn transfer_hold(s: &Session, during_session: bool) -> Option<&'static str> {
    if s.status.lock().with_people() {
        return Some("other people are in the room");
    }
    let live = s.live.lock();
    [
        (live.master_send.is_some(), "sound goes to OBS"),
        (live.stream_send.is_some(), "a stream is live"),
        (
            !during_session && live.recorder.is_some(),
            "a recording runs",
        ),
        (!during_session && !live.idle_for_preview(), "a deck plays"),
    ]
    .into_iter()
    .find_map(|(holds, why)| holds.then_some(why))
}

impl Desk {
    // Go live also takes mode before checking the restart flag. Neither
    // operation can slip between the other one's check and its state change.
    fn restart_update(&self, v: &Value) -> Result<Value> {
        let mode = self.restart_mode(true)?;
        let result = self.updates.handle(v, || true);
        drop(mode);
        result
    }

    /// Asked again from CloseRequested. A controller can have started a deck
    /// since, which keeps this window open.
    pub(crate) fn check_update_restart(&self) -> Result<()> {
        self.restart_mode(true).map(drop)
    }

    pub(super) fn update_request(&self, v: &Value) -> Result<Value> {
        let old_policy =
            (v["action"] == "policy").then(|| self.updates.settings()["policy"].clone());

        let held = std::cell::Cell::new(None);
        let result = if v["action"] == "restart" {
            self.restart_update(v)
        } else {
            let during_session = v["action"] == "prepare" && v["duringSession"] == true;
            self.updates.handle(v, || {
                held.set(if selecta_room::stage::keeping_time_for_others() {
                    Some("this computer keeps a room in time")
                } else if self.room_attempt.load(Ordering::Acquire) != 0 {
                    Some("a room opens")
                } else {
                    self.mode.lock().session().map_or_else(
                        |_| Some("the decks are not ready"),
                        |s| transfer_hold(s, during_session),
                    )
                });
                let goes = held.get().is_none();
                if goes {
                    // The same reason counts again after a transfer went on.
                    crate::logs::changed("updates", "");
                }
                goes
            })
        };
        if let (Some(before), Ok(after)) = (old_policy, &result)
            && before != after["policy"]
        {
            self.preferences.touched("updates");
        }
        let action = v["action"].as_str().unwrap_or("status");
        // The window asks again until the desk lets it, so say it once.
        let waits = held
            .get()
            .map_or_else(String::new, |why| format!("updates {action} waits: {why}"));
        if action != "status" {
            crate::logs::changed("updates", &waits);
        }
        if action != "status" && (result.is_err() || waits.is_empty()) {
            crate::logs::line(&match &result {
                Ok(s) => format!(
                    "updates {action}: available {} · downloaded {} · pending {}",
                    s["update"]["build"], s["downloaded"], s["pending"]
                ),
                Err(e) => format!("updates {action} failed. {e:#}"),
            });
        }
        result
    }
}

#[test]
fn updates_wait_for_solo_idle_with_no_active_recording() -> Result<()> {
    let can_transfer = |s: &Session, during| transfer_hold(s, during).is_none();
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
    assert_eq!(transfer_hold(&s, true), Some("sound goes to OBS"));
    s.live.lock().master_send = None;
    assert!(idle_for_update(&s));
    s.live.lock().mix.board.decks[1].playing = true;
    assert_eq!(transfer_hold(&s, false), Some("a deck plays"));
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
fn an_update_never_restarts_over_a_deck_a_stream_or_a_recording() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = Desk::open(
        dir.path().join("Data"),
        dir.path().into(),
        "auto-update-rest".into(),
        true,
    )?;
    let live = desk.mode.lock().session()?.live.clone();
    let refused = |why: &str| {
        for asked in [
            desk.check_update_restart(),
            desk.restart_update(&json!({"action":"restart"})).map(drop),
        ] {
            let error = asked.unwrap_err().to_string();
            assert!(error.contains(why), "{error}");
        }
        assert!(!desk.updates.restarting());
    };
    desk.check_update_restart()?;

    live.lock().mix.board.decks[2].playing = true;
    refused("playback");
    live.lock().mix.board.decks[2].playing = false;
    desk.check_update_restart()?;

    let (tx, _stream) = crossbeam_channel::bounded(1);
    live.lock().stream_send = Some(Box::new(MasterSend::new(tx, Default::default())));
    refused("stream");
    live.lock().stream_send = None;
    let (tx, _obs) = crossbeam_channel::bounded(1);
    live.lock().master_send = Some(MasterSend::new(tx, Default::default()));
    refused("OBS");
    live.lock().master_send = None;
    desk.check_update_restart()?;

    for automatic in [true, false] {
        live.lock().recorder = Some(Recorder::prepare_session(
            dir.path().join(format!("take-{automatic}")),
            true,
            false,
            Actor::Solo,
            automatic,
        )?);
        refused("recording");
        live.lock().recorder = None;
        desk.check_update_restart()?;
    }
    Ok(())
}
