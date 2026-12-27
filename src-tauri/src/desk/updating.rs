//! Keep downloads and restarts out of a set, including silent streams.
use super::*;

fn idle_for_update(s: &Session) -> bool {
    if s.status.lock().role != Actor::Solo {
        return false;
    }
    let live = s.live.lock();
    live.recorder.is_none()
        && live.stream_send.is_none()
        && live.mix.board.decks.iter().all(|d| !d.playing)
}

impl Desk {
    // Go live also takes mode before checking the restart flag. Neither
    // operation can slip between the other one's check and its state change.
    fn restart_update(&self, v: &Value) -> Result<Value> {
        let mode = self.mode.lock();
        ensure!(
            self.direct.lock().is_none(),
            "Stop the VRCDN stream before restarting Selecta."
        );
        self.updates.handle(v, || {
            !selecta_room::stage::keeping_time_for_others()
                && mode.session().is_ok_and(idle_for_update)
        })
    }

    pub(super) fn update_request(&self, v: &Value) -> Result<Value> {
        let old_policy =
            (v["action"] == "policy").then(|| self.updates.settings()["policy"].clone());

        let result = if v["action"] == "restart" {
            self.restart_update(v)
        } else {
            self.updates.handle(v, || {
                !selecta_room::stage::keeping_time_for_others()
                    && self.mode.lock().session().is_ok_and(idle_for_update)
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
    let s = Session::polled(Library::default(), Live::default(), Faults::default());
    assert!(idle_for_update(&s));
    s.status.lock().role = Actor::Host;
    assert!(!idle_for_update(&s));
    s.status.lock().role = Actor::Solo;
    let (tx, _rx) = crossbeam_channel::bounded(1);
    s.live.lock().stream_send = Some(Box::new(MasterSend::new(tx, Default::default())));
    assert!(!idle_for_update(&s), "a silent stream is still on air");
    s.live.lock().stream_send = None;
    assert!(idle_for_update(&s));
    s.live.lock().mix.board.decks[1].playing = true;
    assert!(!idle_for_update(&s));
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
        s.live.lock().recorder = None;
        assert!(idle_for_update(&s));
    }
    Ok(())
}
