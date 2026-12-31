//! Prepare, list and finalize recordings in the active desk.
use crate::desk::*;
use std::collections::BTreeMap;

impl Desk {
    pub(in crate::desk) fn take_dir(&self, key: &str) -> Result<PathBuf> {
        if key == "example" && self.has_example() {
            return Ok(self.app_dir.join("Example"));
        }
        // A recording stays where it was made, in this or an earlier folder.
        let key = simple(key)?;
        let folders = self.take_folders();
        Ok(folders
            .iter()
            .map(|f| f.join(key))
            .find(|d| d.is_dir())
            .unwrap_or_else(|| folders[0].join(key)))
    }

    fn has_example(&self) -> bool {
        !self.qa.is_empty() && !self.demo_ids.is_empty()
    }

    /// Every recording by name, from the same folders as `take_dir`.
    pub(in crate::desk) fn take_dirs(&self) -> Result<BTreeMap<String, PathBuf>> {
        let mut found = BTreeMap::new();
        if self.has_example() {
            found.insert("example".to_owned(), self.app_dir.join("Example"));
        }
        for folder in self.take_folders() {
            let Ok(list) = fs::read_dir(folder) else {
                continue;
            };
            for p in list {
                let p = p?;
                let name = p.file_name().to_string_lossy().into_owned();
                if p.file_type()?.is_dir() && simple(&name).is_ok() {
                    found.entry(name).or_insert_with(|| p.path());
                }
            }
        }
        Ok(found)
    }

    pub(in crate::desk) fn takes(&self) -> Result<Value> {
        let open = self
            .mode
            .lock()
            .session()
            .ok()
            .and_then(|s| s.live.lock().recorder.as_ref().map(|r| r.root.clone()));
        let mut found = vec![];
        for (key, dir) in self.take_dirs()?.into_iter().rev() {
            if open.as_ref() != Some(&dir)
                && let Ok(info) = takes::listed(&dir)
            {
                let bytes = takes::bytes(&dir);
                found.push((key, dir, info, bytes));
            }
        }
        // Saves and background work hold the library for a while at a time.
        // Wait for it once, not once per recording.
        let data = self.data.lock();
        let mut result: Vec<_> = found
            .into_iter()
            .map(|(key, dir, info, bytes)| {
                let favorite = data.favorites.get(&key);
                let flags = data.flags(&key, info.frames);
                json!({"name":key,"info":info,"favorite":favorite,"flags":flags,"folder":dir,"bytes":bytes})
            })
            .collect();
        drop(data);
        result.sort_by_key(|r| r["favorite"].is_null());
        Ok(Value::Array(result))
    }

    pub(in crate::desk) fn start(&self, s: &Session, replay: bool, wav: bool) -> Result<String> {
        self.prepare_recording(s, replay, wav, false)
    }
    pub(in crate::desk) fn prepare_recording(
        &self,
        s: &Session,
        replay: bool,
        wav: bool,
        automatic: bool,
    ) -> Result<String> {
        ensure!(s.live.lock().recorder.is_none(), "Already recording");
        let (key, mut rec) = self.new_recorder(s, replay, wav, automatic)?;
        let mut live = s.live.lock();
        ensure!(live.recorder.is_none(), "Already recording");
        live.armed = None;
        if automatic {
            rec.origin = live.mix.frame;
            rec.notes.origin = rec.origin;
        } else {
            rec.attach(&live.mix);
        }
        if let Some(group) = &s.status.lock().group {
            group.remember(&mut rec, live.mix.frame);
        }
        let clock = counter_ms();
        self.screens.lock().clear();
        if automatic {
            live.armed = Some(rec);
        } else {
            live.recorder = Some(rec);
        }
        drop(live);
        if !self.qa.is_empty() {
            fs::write(
                self.root.join(format!("{}-clock.txt", self.qa)),
                clock.to_string(),
            )?;
        }
        Ok(key)
    }
    /// Files and buffers for a recording that has not started. Dropping it
    /// removes them again if it is automatic.
    pub(in crate::desk) fn new_recorder(
        &self,
        s: &Session,
        replay: bool,
        wav: bool,
        automatic: bool,
    ) -> Result<(String, Recorder)> {
        ensure!(
            self.audio.status.lock().mixing(),
            "Open a working audio output first"
        );
        // A replay can't contain a live input. Only the WAV can.
        // A room's replay has the audience mic from the room.
        if replay && s.live.lock().clock.is_none() {
            self.audio
                .inputs_off(true)
                .map_err(|e| anyhow!("{e}. A Replay can't contain them"))?;
        }
        let (online, role) = {
            let status = s.status.lock();
            (status.online, status.role)
        };
        ensure!(online, "Wait for the private connection");
        self.check_take_folder(automatic)?;
        let key = format!(
            "take-{}-{:04x}",
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis(),
            rand::random::<u16>()
        );
        let rec = Recorder::prepare_session(self.take_dir(&key)?, replay, wav, role, automatic)?;
        Ok((key, rec))
    }

    /// A deliberate set boundary must not close a newer recording if the
    /// dialog was left open during an automatic split. Prepare off the mixer
    /// lock, swap at a render boundary, then flush the old writer separately.
    pub(in crate::desk) fn finish_set(&self, v: &Value) -> Result<Value> {
        let key = v["key"]
            .as_str()
            .context("Choose the recording to finish")?;
        let mut next_problem = None;
        let rec = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let check = |live: &Live| -> Result<()> {
                ensure!(
                    live.recorder.as_ref().is_some_and(|r| {
                        r.root.file_name().and_then(|n| n.to_str()) == Some(key)
                    }),
                    "The recording changed. Check Recordings before ending the set."
                );
                Ok(())
            };
            check(&s.live.lock())?;
            let next = if v["arm"] == true {
                match self.new_recorder(s, field(v, "replay")?, field(v, "wav")?, true) {
                    Ok((_, rec)) => Some(rec),
                    Err(error) => {
                        next_problem = Some(error.to_string());
                        None
                    }
                }
            } else {
                None
            };
            let mut live = s.live.lock();
            check(&live)?;
            takes::roll(s, &mut live, next)
        };
        let saved = self.finish_detached(rec)?;
        Ok(json!({"saved":saved,"problem":next_problem}))
    }

    pub fn finish(&self) -> Result<Option<String>> {
        let rec = match &*self.mode.lock() {
            Mode::Active(s) => takes::detach(&mut s.live.lock()),
            _ => None,
        };
        self.finish_detached(rec)
    }

    pub(in crate::desk) fn finish_detached(&self, rec: Option<Recorder>) -> Result<Option<String>> {
        if let Some(rec) = rec {
            let key = rec.root.file_name().unwrap().to_string_lossy().into_owned();
            // An automatic recording without a sound is not kept.
            if rec.close()?.frames > 0 {
                self.usage.capture(Metric::TakeSaved);
                return Ok(Some(key));
            }
        }
        Ok(None)
    }
}
