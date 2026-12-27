//! Recording and playback of saved sets.
use super::*;

impl Desk {
    pub(super) fn arm_recording(self: &Arc<Self>, v: &Value) -> Result<Value> {
        if !self.qa.is_empty() {
            return Ok(Value::Null);
        }
        let mode = self.mode.lock();
        let s = mode.session()?;
        let replay = field(v, "replay")?;
        let wav = field(v, "wav")?;
        {
            let live = s.live.lock();
            if live.recorder.is_some()
                || live
                    .armed
                    .as_ref()
                    .is_some_and(|r| r.wav == wav && r.replay == replay)
            {
                return Ok(Value::Null);
            }
        }
        self.prepare_recording(s, replay, wav, true)?;
        Ok(Value::Null)
    }

    pub(super) fn disarm_recording(self: &Arc<Self>) -> Result<Value> {
        let rec = {
            let mode = self.mode.lock();
            let mut live = mode.session()?.live.lock();
            live.armed = None;
            if live.recorder.as_ref().is_some_and(|r| r.automatic) {
                live.at_boundary();
                live.recorder.take()
            } else {
                None
            }
        };
        if let Some(rec) = rec {
            rec.close()?;
        }
        Ok(Value::Null)
    }

    pub(super) fn begin_recording(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let mode = self.mode.lock();
        Ok(json!(self.start(
            mode.session()?,
            field(v, "replay")?,
            field(v, "wav")?
        )?))
    }

    pub(super) fn flag_recording(self: &Arc<Self>) -> Result<Value> {
        // Sample the recorder's own clock. No disk access, serialization
        // or UI timing estimate while holding the live mixer lock.
        let (key, at) = {
            let mode = self.mode.lock();
            let mut live = mode.session()?.live.lock();
            let rec = live.recorder.as_mut().context("Start recording first")?;
            ensure!(!rec.failed, "The recording has stopped");
            let key = rec
                .root
                .file_name()
                .and_then(|n| n.to_str())
                .context("Missing recording name")?;
            (key.to_owned(), rec.flag())
        };
        self.data.lock().set_flag(&key, at, true);
        self.save()?;
        Ok(json!(at))
    }

    pub(super) fn list_recordings(self: &Arc<Self>, v: &Value) -> Result<Value> {
        if v["action"] == "passages" {
            return self.recorded_passages(v);
        }
        self.recordings(v)?;
        Ok(Value::Null)
    }

    pub(super) fn open_review(self: &Arc<Self>, v: &Value) -> Result<Value> {
        self.review_open(
            field::<String>(v, "key")?.as_str(),
            serde_json::from_value(v["consent"].clone())?,
        )
    }

    pub(super) fn control_review(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        let mode = self.mode.lock();
        let Mode::Review(key, player) = &*mode else {
            bail!("Open a recording first")
        };
        if let Some(for_key) = v["key"].as_str() {
            ensure!(key == for_key, "The recording changed");
        }
        let mut p = player.lock();
        if cmd == "review_range" {
            return Self::set_review_range(&mut p, v);
        }
        Self::play_review(&mut p, cmd, v)
    }

    fn set_review_range(p: &mut Player, v: &Value) -> Result<Value> {
        let start: u64 = field(v, "start")?;
        let end: u64 = field(v, "end")?;
        ensure!(
            start < end && end <= p.history.info.frames,
            "Invalid set range"
        );
        p.set_range = (start != 0 || end != p.history.info.frames).then_some(start..end);
        if !p.playing && v["focus"].as_bool() == Some(true) {
            p.seek(start);
        }
        Ok(Value::Null)
    }
    fn play_review(p: &mut Player, cmd: &str, v: &Value) -> Result<Value> {
        // An explicit pause is idempotent. A drag finishes in one step
        // so playback can never restart at the old position first.
        let playing = v["playing"].as_bool().unwrap_or_else(|| {
            if cmd == "listen" {
                !p.playing
            } else {
                p.playing
            }
        });
        if playing && !p.playing {
            ensure!(
                p.complete(),
                "Import all the exact edits to hear this recording"
            );
        }
        if cmd == "seek" {
            p.seek(field(v, "at")?);
        } else if playing
            && (p.cursor >= p.history.info.frames
                || p.set_range.as_ref().is_some_and(|r| r.end == p.cursor))
        {
            let start = p.set_range.as_ref().map_or(0, |r| r.start);
            p.seek(start);
        }
        p.playing = playing;
        Ok(Value::Null)
    }

    pub(super) fn edit_moment(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let key = field::<String>(v, "key")?;
        let at = field::<u64>(v, "at")?;
        let mode = self.mode.lock();
        let Mode::Review(name, player) = &*mode else {
            bail!("Open the recording first")
        };
        ensure!(
            *name == key && at <= player.lock().history.info.frames,
            "Choose a point in this recording"
        );
        let points = if let Some(flag) = v["flagged"].as_bool() {
            self.data.lock().set_flag(name, at, flag)
        } else {
            self.data
                .lock()
                .annotate(name, at, v["note"].as_str(), v["favorite"].as_bool())?
        };
        drop(mode);
        self.save()?;
        Ok(json!(points))
    }

    pub(super) fn export_history(self: &Arc<Self>) -> Result<Value> {
        let (key, history) = {
            let mode = self.mode.lock();
            let Mode::Review(key, p) = &*mode else {
                bail!("Open a replay first")
            };
            (key.clone(), p.lock().history.clone())
        };
        let path = self.root.join("Exports").join(format!("{key}.csv"));
        history.export(&path)?;
        Ok(json!(path))
    }

    pub(super) fn resume_recording(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let mut mode = self.mode.lock();
        let mut live = mode.review()?.lock().retry()?;
        live.mix.board.output = self.preferences.get().output;
        let s = Session::solo(self.lib.clone(), live);
        let key = self.start(&s, true, field(v, "wav")?)?;
        self.practice(&mut mode, s);
        Ok(json!(key))
    }
}
