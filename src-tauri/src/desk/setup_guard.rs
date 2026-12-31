//! Switching profiles and updating both close this desk. Check twice since
//! a controller or remote client can start work after the first request.
use super::*;
use crate::updates::Restart;
use std::time::Duration;

const BUSY: &str = "Selecta is busy. Try again in a moment.";
const WAIT: Duration = Duration::from_millis(100);

impl Desk {
    pub(crate) fn check_profile_switch(&self) -> Result<()> {
        ensure!(
            !self.updates.restarting(),
            "Finish updating Selecta before switching profiles."
        );
        self.restart_mode(None).map(drop)
    }

    pub(super) fn restart_mode(&self, update: Option<&Restart>) -> Result<MutexGuard<'_, Mode>> {
        self.check_restart_work(update.is_some())?;
        let mode = self.mode.try_lock_for(WAIT).context(BUSY)?;
        let Mode::Active(session) = &*mode else {
            bail!("Return to the decks first.")
        };
        ensure!(
            self.room_attempt.load(Ordering::Acquire) == 0,
            "Finish joining the room or cancel first."
        );
        {
            let status = session.status.lock();
            ensure!(
                status.role == Actor::Solo && (update.is_none() || status.group.is_none()),
                "Leave the room first."
            );
        }
        ensure!(!self.audio.input_live(), "Turn off live inputs first.");
        // Use the same lock order as Go live. A failed transport can leave
        // its audio tap in place until the window next reads its status.
        let direct = self.direct.try_lock_for(WAIT).context(BUSY)?;
        let failed = update.is_none() && direct.as_ref().is_some_and(direct::Active::failed);
        ensure!(direct.is_none() || failed, "Stop the stream first.");
        ensure!(
            !self
                .stage
                .try_lock_for(WAIT)
                .context(BUSY)?
                .as_ref()
                .is_some_and(stage::Link::sending_output),
            "Stop Spout or disconnect the Visuals viewer first."
        );
        let board = check_audio(&session.live.lock(), failed, update)?;
        self.check_profile_loads(session, &board)?;
        Ok(mode)
    }

    fn check_profile_loads(&self, session: &Session, board: &Board) -> Result<()> {
        for (i, deck) in board.decks.iter().enumerate() {
            if deck.id == Id::default() {
                continue;
            }
            // A linked track can play before its file has arrived. It can
            // also stay on the deck after a disconnection or a failed copy.
            if let Some(track) = self.lib.arriving(deck.id) {
                ensure!(
                    !track.coming.load(Ordering::Relaxed),
                    "Wait for the track from the other computer to finish copying."
                );
            } else if !deck.ready() {
                let status = session.status.lock();
                ensure!(
                    status.loading_error[i]
                        .as_ref()
                        .is_some_and(|(id, rev, _)| *id == deck.id && *rev == deck.rev),
                    "Wait for the track to load."
                );
            }
        }
        Ok(())
    }

    fn check_restart_work(&self, updating: bool) -> Result<()> {
        ensure!(
            !selecta_room::stage::keeping_time_for_others() && !session::previous_clock(&self.root),
            "This computer is keeping a room in time. Wait for the room to end first."
        );
        self.check_computer_work()?;
        ensure!(
            !self.agent.action_pending(),
            "Wait for the current agent action to finish."
        );
        ensure!(!self.midi.checking(), "Finish checking controls first.");
        ensure!(
            self.native.pending.lock().iter().all(Option::is_none),
            "Wait for the track to load."
        );
        ensure!(
            !self.importing.lock().in_progress(),
            "Finish or cancel the import first."
        );
        ensure!(
            !self.beatport_downloads_pending(),
            "Finish or cancel your Beatport downloads first."
        );
        // The account syncs in the background. An update closes Selecta as the
        // DJ would, which stops this work. Saved transfers go on at the next
        // launch.
        let transfers = {
            let vault = self.vault.lock();
            if updating {
                vault.unsaved()
            } else {
                vault.unfinished()
            }
        };
        ensure!(!transfers, "Finish or cancel your cloud transfers first.");
        ensure!(
            updating || self.account_work.try_write_for(WAIT).is_some(),
            "Wait for the account request to finish."
        );
        ensure!(
            self.files.try_lock_for(WAIT).is_some(),
            "Wait for the library to finish saving."
        );
        Ok(())
    }
}

fn check_audio(live: &Live, failed_stream: bool, update: Option<&Restart>) -> Result<Board> {
    ensure!(live.master_send.is_none(), "Disconnect OBS audio first.");
    ensure!(
        live.stream_send.is_none() || failed_stream,
        "Stop the stream first."
    );
    // Check the next queued board too. A controller press may be accepted
    // before the audio thread has played its first sample.
    let planned = live.mix.forecast().2;
    if let Some(intent) = update {
        ensure!(
            intent.covers(live),
            "The session changed. Review the update again."
        );
    } else {
        ensure!(
            live.recorder.is_none(),
            "Stop recording before switching profiles."
        );
        ensure!(
            live.idle_for_preview()
                && planned.sampler.mask == 0
                && planned.decks.iter().all(|d| !d.playing && !d.jog.moving()),
            "Stop playback before switching profiles."
        );
    }
    ensure!(
        live.clip.reader().strong_count() == 0
            && live
                .audition
                .as_ref()
                .is_none_or(|p| p.position().is_none())
            && live
                .drop_preview
                .as_ref()
                .is_none_or(|p| p.position().is_none())
            && live.pending_drop.is_none(),
        "Stop the preview first."
    );
    Ok(planned)
}

#[cfg(test)]
mod tests {
    use super::*;

    // The tray fixture uses a temporary library with no devices or services.
    fn desk() -> Result<(tempfile::TempDir, Arc<Desk>)> {
        let dir = tempfile::tempdir()?;
        let desk = Desk::open(
            dir.path().join("Data"),
            dir.path().into(),
            "auto-setup-guard".into(),
            true,
        )?;
        Ok((dir, desk))
    }

    fn blocked(desk: &Desk, reason: &str) {
        let err = desk.check_profile_switch().unwrap_err().to_string();
        assert!(err.contains(reason), "{err}");
    }

    #[test]
    fn the_second_check_catches_a_deck_or_sampler_started_after_confirmation() -> Result<()> {
        let (_dir, desk) = desk()?;
        let live = desk.mode.lock().session()?.live.clone();
        desk.check_profile_switch()?;
        live.lock().mix.board.decks[3].playing = true;
        blocked(&desk, "playback");
        live.lock().mix.board.decks[3].playing = false;
        live.lock().mix.board.sampler.mask = 1;
        blocked(&desk, "playback");
        live.lock().mix.board.sampler.mask = 0;
        live.lock().pending_drop = Some(12);
        blocked(&desk, "preview");
        live.lock().pending_drop = None;
        desk.check_profile_switch()
    }

    #[test]
    fn a_failed_admission_releases_only_its_own_attempt() -> Result<()> {
        let (_dir, desk) = desk()?;
        let failed = desk.with_room_attempt(10, || {
            blocked(&desk, "joining");
            Err::<(), _>(anyhow!("Not connected"))
        });
        assert!(failed.is_err());
        desk.check_profile_switch()?;
        let replaced = desk.with_room_attempt(11, || {
            desk.room_attempt.store(12, Ordering::Release);
            Ok(())
        });
        assert!(replaced.is_err());
        assert_eq!(desk.room_attempt.load(Ordering::Acquire), 12);
        blocked(&desk, "joining");
        desk.room_attempt.store(0, Ordering::Release);
        desk.with_room_attempt(13, || Ok(()))?;
        desk.check_profile_switch()
    }

    #[test]
    fn a_room_and_its_detached_clock_both_keep_the_profile_open() -> Result<()> {
        let (_dir, desk) = desk()?;
        desk.mode.lock().session()?.status.lock().role = Actor::Host;
        blocked(&desk, "Leave the room");
        desk.mode.lock().session()?.status.lock().role = Actor::Solo;
        let clocks = desk.root.join("RoomClocks");
        fs::create_dir(&clocks)?;
        let marker = tempfile::NamedTempFile::new_in(&clocks)?;
        blocked(&desk, "keeping a room");
        drop(marker);
        desk.check_profile_switch()
    }

    #[test]
    fn silent_streams_count_but_a_failed_transport_can_be_left() -> Result<()> {
        let mut live = Live::default();
        let (tx, _rx) = crossbeam_channel::bounded(1);
        live.master_send = Some(MasterSend::new(tx, Default::default()));
        assert!(
            check_audio(&live, false, None)
                .unwrap_err()
                .to_string()
                .contains("OBS")
        );
        live.stream_send = live.master_send.take().map(Box::new);
        assert!(
            check_audio(&live, false, None)
                .unwrap_err()
                .to_string()
                .contains("Stop the stream")
        );
        check_audio(&live, true, None).map(drop)
    }

    #[test]
    fn only_the_current_load_error_or_an_inactive_link_can_be_left() -> Result<()> {
        let (_dir, desk) = desk()?;
        let (live, status) = {
            let mode = desk.mode.lock();
            let session = mode.session()?;
            (session.live.clone(), session.status.clone())
        };
        let id = Id([7; 32]);
        {
            let mut live = live.lock();
            let deck = &mut live.mix.board.decks[1];
            deck.id = id;
            deck.rev = 12;
        }
        blocked(&desk, "track to load");
        status.lock().loading_error[1] = Some((id, 11, "Earlier failure".into()));
        blocked(&desk, "track to load");
        status.lock().loading_error[1] = Some((id, 12, "Could not load".into()));
        desk.check_profile_switch()?;

        let clip = Clip::paged(id, 48000, vec![])?;
        let track = desk
            .lib
            .expect(selecta_room::stage::Arriving::new(clip, 0))
            .unwrap();
        status.lock().loading_error[1] = None;
        live.lock().mix.board.decks[1].length = 48000;
        track.coming.store(true, Ordering::Relaxed);
        blocked(&desk, "other computer");
        track.coming.store(false, Ordering::Relaxed);
        desk.check_profile_switch()
    }

    #[test]
    fn an_armed_recorder_is_idle_but_an_active_recording_must_finish() -> Result<()> {
        let (dir, desk) = desk()?;
        let live = desk.mode.lock().session()?.live.clone();
        for auto in [true, false] {
            let rec = Recorder::prepare_session(
                dir.path().join(format!("take-{auto}")),
                true,
                false,
                Actor::Solo,
                auto,
            )?;
            live.lock().armed = Some(rec);
            desk.check_profile_switch()?;
            let mut recorder = live.lock().armed.take().unwrap();
            recorder.attach(&live.lock().mix);
            live.lock().recorder = Some(recorder);
            live.lock().render(&mut [Output::default(); BLOCK]);
            blocked(&desk, "recording");
            desk.finish()?;
        }
        desk.check_profile_switch()?;
        let history = History::open(&dir.path().join("take-false"))?;
        let replay = Player::new(Arc::new(history), HashMap::new());
        *desk.mode.lock() = Mode::Review("take-false".into(), Arc::new(Mutex::new(replay)));
        blocked(&desk, "Return to the decks");
        Ok(())
    }

    #[test]
    fn file_writes_loads_and_account_commands_must_finish() -> Result<()> {
        let (_dir, desk) = desk()?;
        let writer = desk.files.lock();
        blocked(&desk, "saving");
        drop(writer);
        let account = desk.account_work.read();
        blocked(&desk, "account");
        drop(desk.restart_mode(Some(&Restart::Idle))?);
        drop(account);
        desk.native.pending.lock()[2] = Some(19);
        blocked(&desk, "track to load");
        desk.native.pending.lock()[2] = None;
        desk.check_profile_switch()
    }
}
