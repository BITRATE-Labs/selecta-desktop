//! Prepare, list and finalize recordings in the active desk.
use crate::desk::*;

impl Desk {
    pub(in crate::desk) fn take_dir(&self, key: &str) -> Result<PathBuf> {
        self.find_take(key, &self.take_folders())
    }

    fn find_take(&self, key: &str, folders: &[PathBuf]) -> Result<PathBuf> {
        if key == "example" && !self.qa.is_empty() && !self.demo_ids.is_empty() {
            Ok(self.app_dir.join("Example"))
        } else {
            // A recording stays where it was made, in this or an earlier folder.
            let key = simple(key)?;
            Ok(folders
                .iter()
                .map(|f| f.join(key))
                .find(|d| d.is_dir())
                .unwrap_or_else(|| folders[0].join(key)))
        }
    }

    fn take_names(&self, folders: &[PathBuf]) -> Result<Vec<String>> {
        let mut names = Vec::new();
        if !self.demo_ids.is_empty() && self.app_dir.join("Example/take.json").is_file() {
            names.push("example".to_owned());
        }
        for folder in folders {
            let Ok(list) = fs::read_dir(folder) else {
                continue;
            };
            for p in list {
                let p = p?;
                if p.file_type()?.is_dir() {
                    names.push(p.file_name().to_string_lossy().into_owned())
                }
            }
        }
        names.sort_by(|a, b| b.cmp(a));
        names.dedup();
        Ok(names)
    }

    pub(in crate::desk) fn takes(&self) -> Result<Value> {
        let open = self
            .mode
            .lock()
            .session()
            .ok()
            .and_then(|s| s.live.lock().recorder.as_ref().map(|r| r.root.clone()));
        // Keep the same search order for the whole list, even if the DJ
        // changes the recording folder while we read the headers.
        let folders = self.take_folders();
        let mut result = vec![];
        for key in self.take_names(&folders)? {
            let Ok(dir) = self.find_take(&key, &folders) else {
                continue;
            };
            if open.as_ref() == Some(&dir) {
                continue;
            }
            if let Ok(info) = takes::listed(&dir) {
                let data = self.data.lock();
                let favorite = data.favorites.get(&key).copied();
                let flags = data.flags(&key, info.frames);
                result.push(
                    json!({"name":key,"info":info,"favorite":favorite,"flags":flags,"folder":dir}),
                )
            }
        }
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

    pub fn finish(&self) -> Result<Option<String>> {
        let rec = match &*self.mode.lock() {
            Mode::Active(s) => takes::detach(&mut s.live.lock()),
            _ => None,
        };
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
