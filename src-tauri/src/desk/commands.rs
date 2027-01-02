//! Route window and agent commands. Keep transport and frequent polls first.
//! Each group handles its own names and passes the rest to the next group.
//! Isolated rehearsal commands never fall through to normal desk operations.
use super::*;

mod devices;
mod media;
mod playback;
mod recording;
mod rehearsal;
mod rooms;
mod services;
mod settings;
mod soundcloud_set;

/// Commands that only change state reply with JSON null.
fn done(result: Result<()>) -> Result<Value> {
    result.map(|()| Value::Null)
}

impl Desk {
    pub(super) fn command(self: &Arc<Self>, v: Value) -> Result<Value> {
        let cmd = v["cmd"].as_str().context("Missing command")?;
        self.check_controller_access(cmd)?;
        match cmd {
            "snapshot" => Ok(self.snapshot(v["navigation"] == true)),
            "control" => self.control_command(&v),
            "play_all" => done(self.core.play_all(self.as_ref(), &v)),
            "mix_pair" => done(self.core.mix_pair(self.as_ref(), &v)),
            "stop_all" => done(self.core.stop_all(self.as_ref(), &v)),
            "phones" => done(self.phones(v)),
            "voice_key" => self.voice_key(v.get("key"), v["anywhere"] == true),
            "shown" => self.shown_command(&v),
            "edit" => done(self.edit(&v)),
            _ if cmd.starts_with("qa_") => self.rehearsal_command(cmd, &v),
            _ => self.playback_command(cmd, &v),
        }
    }

    fn control_command(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let approval = ShareOnce::requested(v)?;
        let change: Change = field(v, "change")?;
        let (side, id) = (change.side, change.id);
        self.smart_load(v, || self.control_in(change, approval))?;
        if v["goes_on"] == true
            && let Some(slot) = self.pads.lock().went_on.get_mut(side)
        {
            *slot = Some((id, std::time::Instant::now()));
        }
        done(Ok(()))
    }

    fn check_controller_access(&self, cmd: &str) -> Result<()> {
        // The rest of the desk stays with the DJ during a control check.
        if matches!(
            cmd,
            "devices" | "midi_patch" | "midi_options" | "learn" | "unbind"
        ) {
            ensure!(!self.midi.checking(), "Finish checking controls first");
        }
        Ok(())
    }

    // Polled throughout a call. Releasing Talk must never wait for a file or device.
    fn voice_key(&self, key: Option<&Value>, anywhere: bool) -> Result<Value> {
        if let Some(key) = key {
            // Rehearsals never look at the real keyboard.
            let key = key.as_str().filter(|_| !Midi::isolated(self));
            self.voice_keys.set(key, anywhere)?;
        }
        Ok(self.voice_keys.view())
    }

    fn shown_command(&self, v: &Value) -> Result<Value> {
        self.shown(field(v, "token")?, field(v, "board")?, field(v, "phones")?);
        Ok(Value::Null)
    }

    fn playback_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "buffer_hints" => self.buffer_hints(v),
            "prepare_local" => done(self.queue_local(v)),
            "cover" => self.cover_image(v),
            "spectrum" => self.read_spectrum(v),
            "stems" => done(self.stem_request(v)),
            "record_phrases" => self.record_phrases(v),
            "clip_open" | "clip_close" | "clip_preview" | "clip_at" | "clip_stop" | "clip_wave"
            | "clip_save" => self.clip_request(cmd, v),
            "cue_listen" | "cue_stop" => self.cue_preview(cmd, v),
            "drop_open" | "drop_listen" | "drop_stop" | "drop_mix" | "drop_status" => {
                self.drop_command(cmd, v)
            }
            "sample_open" | "sample_wave" | "sample_edit" | "sample_listen" | "sample_stop" => {
                self.sample_command(cmd, v)
            }
            "stem_cache" => self.stem_cache(v),
            _ => self.stage_command(cmd, v),
        }
    }

    fn stage_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "obs" => self.obs(v),
            "obs_control" => self.obs_control(v),
            "visuals" => self.visuals_command(v),
            "camera" => self.camera_request(v),
            "headset" => self.headset_command(v),
            "headset_state" => Ok(json!(self.headset.status())),
            "pointer" => self.point_at_deck(v),
            "sharing" => self.sharing.lock().request(self, v),
            "computers" => self.computers_request(v),
            _ => self.collection_command(cmd, v),
        }
    }

    fn analysis_command(&self, v: &Value) -> Result<Value> {
        match v["action"].as_str() {
            Some("reanalyze") => self.reanalyze(field(v, "id")?),
            Some("pause_work") => {
                self.grid_jobs.lock().user_paused = field(v, "paused")?;
                Ok(Value::Null)
            }
            _ => self.analyze_loaded(v),
        }
    }

    fn collection_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "library" => self.library_view(v),
            "analysis" => self.analysis_command(v),
            "cancel_grids" => {
                self.cancel_grids();
                Ok(Value::Null)
            }
            "native_resolve" => self.resolve_native(v),
            #[cfg(windows)]
            "reveal_track" => self.reveal_track(&field::<String>(v, "id")?, v["epoch"].as_u64()),
            "privacy" | "previews" | "xml" | "cancel_xml" | "cancel_import" | "playlist"
            | "track_tags" | "cues" | "pads" | "bank" | "pad" => self.library_request(cmd, v),
            #[cfg(windows)]
            "drop_files" => self.accept_file_drop(v),
            "playlist_export" => self.export_playlist(v),
            "playlist_pick" => self.pick_playlist(),
            "reference_file" => self.link_reference(v),
            "playlist_accept" => self.accept_playlist(v),
            "import" => self.add_folder(v),
            _ => self.settings_command(cmd, v),
        }
    }

    fn settings_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "settings" => {
                if v["master"] == "use" {
                    ensure!(
                        self.room_attempt.load(Ordering::Acquire) == 0,
                        "Finish joining the room first"
                    );
                    ensure!(!self.audio.input_live(), "Turn off live inputs first");
                }
                self.core.settings_request(v)
            }
            "deck_setting" if v["setting"] == "start_with_windows" => self.set_windows_start(v),
            "deck_setting" => done(self.deck_setting(v)),
            "updates" => self.update_request(v),
            "selecta_analytics" => crate::analytics::request(v, self.usage.network_available()),
            "discord_activity" => self.discord_activity(v),
            "usage_settings" => Ok(self.usage.settings()),
            "usage_set" => self.set_usage(v),
            "build" => Ok(json!(selecta_room::version::Build::default())),
            "features" => Ok(crate::flags::desktop_report(&self.root, &self.app_dir)),
            "feature_set" => self.set_feature(v),
            _ => self.service_command(cmd, v),
        }
    }

    fn service_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "agent" => self.agent(v),
            "agent_bridge" => self.agent.bridge(v),
            "open_friends" => self.launch_friends(v),
            "vrdex" | "vrdex_picture" | "vrdex_sets" => self.services.handle(cmd, v),
            // Help menu privacy link. A fixed page; the guide isn't shipped because
            // older updaters accept only the existing guide names.
            "privacy_page" => self.open_privacy(),
            "repository_page" => self.open_repository(),
            "soundcloud_upload_page" => self.open_upload(),
            "beatport" => self.beatport_request(v),
            "soundcloud_playlists" => self.soundcloud_lists(v),
            "soundcloud_connect" => self.connect_soundcloud(),
            "soundcloud_set" => self.soundcloud_set(v),
            "soundcloud_search" => self.search_soundcloud(v),
            _ => self.account_command(cmd, v),
        }
    }

    fn account_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "selecta"
                if v["op"]
                    .as_str()
                    .is_some_and(|s| s.starts_with("assistant_")) =>
            {
                self.assistant_request(v)
            }
            "selecta" if v["op"] == "sign_in" || v["op"] == "poll" => self.sign_in(cmd, v),
            "selecta" if v["op"] == "disconnect" => {
                let result = self.services.handle(cmd, v);
                self.leave_vault();
                result
            }
            "selecta" | "selecta_apply" | "selecta_send" | "selecta_download" | "selecta_vault" => {
                self.account_action(cmd, v)
            }
            _ => self.session_command(cmd, v),
        }
    }

    fn session_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "preview" | "manage" | "lead" | "react" | "annotate" => done(self.room_request(cmd, v)),
            // The public room list. Join one with {"cmd":"join","invite":room.invite}.
            "public_rooms" => self.list_rooms(v),
            "cancel_room" => self.cancel_room_request(v),
            "room" if v["startupCheck"] == true => self.startup_check(),
            "room" if v["decksBack"] == true => {
                self.bring_back();
                Ok(Value::Null)
            }
            "offline" | "host" | "room" | "join" => self.switch_session(cmd, v),
            _ => self.recording_command(cmd, v),
        }
    }

    fn recording_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "arm_recording" => self.arm_recording(v),
            "disarm_recording" => self.disarm_recording(),
            "start" => self.begin_recording(v),
            "stop" if v["finishSet"] == true => self.finish_set(v),
            "stop" => Ok(json!(self.finish()?)),
            "record_flag" => self.flag_recording(),
            "takes" => self.takes(),
            "recordings" => self.list_recordings(v),
            "review" => self.open_review(v),
            "listen" | "seek" | "review_range" => self.control_review(cmd, v),
            "moment" => self.edit_moment(v),
            "tracklist_sources" | "tracklist_preview" | "tracklist_save" | "tracklist_copy"
            | "tracklist_package" => self.tracklist(cmd, v),
            "export" => self.export_history(),
            "retry" => self.resume_recording(v),
            _ => self.sound_command(cmd, v),
        }
    }

    fn sound_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "desktop_cue_level" => done(self.audio.status.lock().desktop.level(field(v, "level")?)),
            "desktop_cue" => done(
                self.audio
                    .desktop_cue(field(v, "device")?, field(v, "level")?),
            ),
            "audio_devices" => done(self.audio.refresh()),
            "asio_drivers" => Ok(json!(self.audio.drivers()?)),
            "asio_inspect" => Ok(json!(self.audio.inspect(field(v, "name")?)?)),
            "audio" => self.change_audio(v),
            "speakers" => self.set_speakers(v),
            "local_audio" => self.set_local_audio(v),
            _ => self.controller_command(cmd, v),
        }
    }

    fn controller_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "devices" => self.set_devices(v),
            "dual" => done(self.dual(field(v, "side")?)),
            "midi" => Ok(self.midi.report()),
            "midi_decks" => self.midi.assign_decks(self, v),
            "midi_pickup" => done(self.midi.configure_pickup(v)),
            "midi_ports" => self.midi.port_report(self),
            "midi_patch" => self.set_midi_ports(v),
            "midi_check" => self.midi.check_action(
                self,
                v["action"].as_str().unwrap_or("stop"),
                v["side"].as_u64().map(|i| i as usize),
            ),
            "calibrate" => self.check_calibration(v),
            "midi_options" => self.set_midi_options(v),
            "midi_view" => done(self.pad_view(v)),
            "binding" => self.midi.binding(self, v),
            _ => Err(anyhow!("Unknown operation")),
        }
    }

    fn rehearsal_command(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "qa_bus" if self.qa.starts_with("flx10") => {
                return Ok(json!(self.audio.status.lock().simulated));
            }
            "qa_midi" if self.flx_fixture() => {
                self.midi.test_message(
                    self,
                    v["port"].as_str().unwrap_or("lab-flx"),
                    field(v, "packets")?,
                )?;
            }
            "qa_release" if self.qa.starts_with("flx10") => self.release_hardware(),
            "qa_lights" if self.flx_fixture() => {
                return Ok(json!(self.midi.test_packets(self.feedback_panel())));
            }
            _ => return self.playback_rehearsal(cmd, v),
        }
        Ok(Value::Null)
    }

    fn playback_rehearsal(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "qa_workload" if self.qa == "motion-one" => {
                Ok(json!(self.root.join("synthetic-load").is_file()))
            }
            "qa_blocks" if self.qa == "motion-one" => Ok(json!(self.audio.lab_blocks()?)),
            "qa_device" if self.qa.starts_with("rates-") => Ok(json!(
                self.audio.capture_device(&self.root, field(v, "start")?)?
            )),
            "qa_phase" if self.trial_has_phases() => self.trial_phase(v),
            "qa_arm" | "qa_read" if self.qa == "response" => self.measure_response(cmd),
            _ => self.room_rehearsal(cmd, v),
        }
    }

    fn room_rehearsal(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "qa_room_code" if self.qa.starts_with("internet-") => self.exchange_room_code(),
            "qa_code" if self.qa.starts_with("circle-") || self.qa.starts_with("roles-") => {
                self.trial_code()
            }
            "qa_invite"
                if self.qa.ends_with("host")
                    || matches!(self.qa.as_str(), "circle-one" | "roles-one" | "roles-two") =>
            {
                self.write_invite()
            }
            "qa_join" if self.qa.ends_with("friend") => self.join_trial(),
            _ => self.rehearsal_fault(cmd, v),
        }
    }

    fn rehearsal_fault(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "qa_duplicate" if self.qa == "friend" || self.qa == "circle-two" => {
                return self.repeat_action();
            }
            "qa_cut"
                if matches!(
                    self.qa.as_str(),
                    "friend" | "duet-flx10-parts-friend" | "circle-four" | "internet-two"
                ) =>
            {
                self.mode.lock().session()?.interrupt()
            }
            "qa_room_delay" if self.qa == "setroompilot-beat-recovery-host" => {
                return self.delay_room(v);
            }
            "qa_stall" if !self.qa.is_empty() => return self.stall_recorder(v),
            _ => return Err(anyhow!("Unknown operation")),
        }
        Ok(Value::Null)
    }
}
