//! Route page requests to the desk, keeping validation with each command.
use super::*;

impl Desk {
    pub(super) fn command(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        match cmd {
            "cloud" => self.cloud(v),
            "virtualdj" => self.virtualdj(v),
            "snapshot" | "shown" | "buffer_hints" | "notice" | "proofs" | "build" | "features" => {
                self.display(cmd, v)
            }
            "stop_previews" | "cue_listen" | "cue_stop" | "cue_route" | "phones" | "spectrum" => {
                self.monitor(cmd, v)
            }
            "sample_open" | "sample_wave" | "sample_edit" | "sample_listen" | "sample_stop"
            | "sample_cached" => self.sample_command(cmd, v),
            "drop_open" | "drop_listen" | "drop_stop" | "drop_status" | "drop_mix" => {
                self.drop_command(cmd, v)
            }
            "dual" | "load_empty" | "control" | "play_all" => self.decks(cmd, v),
            "settings" | "midi_pickup" | "deck_setting" | "speakers" | "pads" => {
                self.preferences(cmd, v)
            }
            "bank" | "pad" | "midi_view" => self.pad_input(cmd, v),
            "library" | "add_rows" | "desktop_closed" | "importing" | "grid_next" | "grid_done"
            | "row" | "demos" | "wanted" | "refuse" | "borrowed_row" | "borrowed_discard" => {
                self.files(cmd, v)
            }
            "edit" | "cues" | "playlist" | "track_tags" | "analysis" | "record_phrases"
            | "cancel_grids" => self.markers(cmd, v),
            "join" | "admitted" | "cancel_room" | "offline" => self.connection(cmd, v),
            "privacy" | "previews" | "public_rooms" | "sharing" | "pointer" | "manage" | "lead"
            | "preview" | "react" | "annotate" => self.room_command(cmd, v),
            _ => bail!(LATER),
        }
    }

    pub(super) fn display(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        let core = &self.core;
        Ok(match cmd {
            "snapshot" => self.snapshot(v["navigation"] == true),
            "shown" => {
                core.shown(field(v, "token")?, field(v, "board")?, field(v, "phones")?);
                Value::Null
            }
            "buffer_hints" => return self.buffer_hints(v),
            "notice" => {
                core.warn(field(v, "text")?);
                Value::Null
            }
            // A check run's per-second digests so far (see `capture`).
            "proofs" => json!(
                self.capture
                    .as_mut()
                    .map(|c| std::mem::take(&mut c.witness.proofs))
                    .unwrap_or_default()
            ),
            "build" => json!(selecta_room::version::Build::default()),
            // Desktop-only panels stay hidden: stems, ASIO, FLX, SteamVR
            // and Beatport sign-in are all off.
            "features" => json!({"kind": "release", "on": {"stage":true}, "list": []}),
            _ => bail!(LATER),
        })
    }

    pub(super) fn monitor(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        let core = &self.core;
        Ok(match cmd {
            "stop_previews" => {
                self.session(|s| {
                    let mut live = s.live.lock();
                    live.audition = None;
                    live.drop_preview = None;
                })?;
                Value::Null
            }
            "cue_listen" => return self.listen_to_cue(v),
            "cue_stop" => {
                let token = field(v, "token")?;
                json!(self.session(|s| s.live.lock().stop_cue_preview(token))?)
            }
            "cue_route" => {
                self.separate = field(v, "separate")?;
                if !self.separate {
                    self.session(|s| s.live.lock().drop_preview = None)?;
                }
                Value::Null
            }
            "phones" => {
                core.phones(v.clone())?;
                Value::Null
            }
            "spectrum" => {
                let mut block = spectrum::buffer();
                self.session(|s| s.live.lock().spectrum.read(v["phones"] == true, &mut block))?;
                json!(spectrum::measure(&block))
            }
            _ => bail!(LATER),
        })
    }

    fn listen_to_cue(&self, v: &Value) -> Result<Value> {
        let preview: take::CuePreview = field(v, "preview")?;
        ensure!(
            preview.separate == self.separate,
            "Check the preview output again"
        );
        let mode = self.core.mode.lock();
        let session = mode.session()?;
        ensure!(
            session.status.lock().role == Actor::Solo,
            "Leave the room to preview auto cues"
        );
        if v["library"] == true {
            let clip = self.core.lib.load(preview.id)?;
            session.live.lock().listen_to_library_cue(preview, clip)?;
        } else {
            session.live.lock().listen_to_cue(preview)?;
        }
        Ok(Value::Null)
    }

    pub(super) fn decks(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        let core = &self.core;
        Ok(match cmd {
            "dual" => {
                self.dual(field(v, "side")?)?;
                Value::Null
            }
            "load_empty" => return self.load_empty(v),
            "play_all" => {
                core.play_all(self, v)?;
                Value::Null
            }
            "control" => {
                core.control_in(
                    self,
                    field(v, "change")?,
                    selecta_desk::ShareOnce::requested(v)?,
                )?;
                Value::Null
            }
            _ => bail!(LATER),
        })
    }

    pub(super) fn preferences(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        let core = &self.core;
        Ok(match cmd {
            "settings" => {
                ensure!(
                    v["master"] != "use" || self.joining.is_none(),
                    "Finish joining the room first"
                );
                return core.settings_request(v);
            }
            "midi_pickup" => {
                let before = core.preferences.section::<Pickup>("pickup.");
                let next: Pickup = serde_json::from_value(v.clone())?;
                core.preferences.record_options("pickup.", &before, &next);
                Value::Null
            }
            "deck_setting" => {
                core.deck_setting(v)?;
                Value::Null
            }
            "speakers" if v["listener"] == true => {
                let value = field::<Option<f32>>(v, "value")?;
                ensure!(
                    value.is_none_or(|x| (0.0..=2.0).contains(&x)),
                    "Invalid listener level"
                );
                self.listener_volume = value;
                self.speakers
                    .set(value.unwrap_or_else(|| core.preferences.get().speakers));
                Value::Null
            }
            "speakers" => {
                let value = field::<f32>(v, "value")?;
                ensure!((0.0..=1.0).contains(&value), "Invalid speaker level");
                core.preferences.speakers(value);
                Value::Null
            }
            "pads" => {
                let mut shelf = self.shelf.lock();
                let before = [shelf.jumps, shelf.jumps2];
                let next = catalog::jumps(v, before)?;
                [shelf.jumps, shelf.jumps2] = next;
                drop(shelf);
                if before != next {
                    core.preferences.touched("decks.jumpPads");
                }
                self.changed();
                Value::Null
            }
            _ => bail!(LATER),
        })
    }

    pub(super) fn pad_input(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        let core = &self.core;
        Ok(match cmd {
            "bank" => {
                core.bank(
                    field(v, "side")?,
                    field(v, "bank")?,
                    field(v, "page").unwrap_or(0),
                )?;
                Value::Null
            }
            "pad" => return self.pad_gesture(v),
            "midi_view" => {
                core.pad_view(v)?;
                Value::Null
            }
            _ => bail!(LATER),
        })
    }

    fn load_empty(&mut self, v: &Value) -> Result<Value> {
        let core = &self.core;
        // The usual empty-only gesture picks the first free deck.
        // A button naming a deck must never move to a different one.
        let side = field(v, "side")?;
        let change = Change {
            id: field(v, "id")?,
            empty_only: true,
            ..Change::new(side, Op::Select, 0.)
        };
        self.session(|s| {
            ensure!(side < DECKS, "Unknown deck");
            ensure!(
                s.planned().decks[side].id == Id::default()
                    && s.live.lock().mix.board.decks[side].id == Id::default(),
                "This deck is already occupied"
            );
            core.submit_control(self, s, change, None)
        })??;
        Ok(Value::Null)
    }

    fn buffer_hints(&mut self, v: &Value) -> Result<Value> {
        let hints = selecta_desk::buffer::Hints::read(v)?;
        hints.offer(&self.core, |d, forward| {
            self.marker_change(hints.side, d, forward, false)
        })?;
        Ok(Value::Null)
    }

    fn pad_gesture(&mut self, v: &Value) -> Result<Value> {
        self.core.pad_gesture(self, v)?;
        Ok(Value::Null)
    }
}
