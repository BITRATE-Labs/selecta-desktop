//! Excerpts are local file operations. No recorder lock during rendering,
//! disk reads, a writer flush, or clipboard access.
mod clipboard;
use super::*;
use excerpt::{RecordingAudio, Selection, recording_grid};
use std::{fs::File, time::Duration};

pub(super) struct SelectionSource {
    id: u64,
    audio: Mutex<RecordingAudio>,
    saved: Mutex<Option<PathBuf>>,
}
fn ticket(v: &Value) -> Result<u64> {
    let id = field::<String>(v, "id")?.parse::<u64>()?;
    ensure!(id != 0, "Choose a recording");
    Ok(id)
}
impl Desk {
    // The set view stays mounted while the user edits an unrelated clip.
    fn clip_slot(&self, v: &Value) -> &Mutex<Option<Arc<SelectionSource>>> {
        if v["set"] == true {
            &self.set_clip
        } else {
            &self.clip
        }
    }
    fn source_for(&self, v: &Value) -> Result<Arc<SelectionSource>> {
        let id = ticket(v)?;
        self.clip_slot(v)
            .lock()
            .as_ref()
            .filter(|s| s.id == id)
            .cloned()
            .context("Open this clip again")
    }
    pub fn copy_excerpt(&self, v: &Value, window: isize) -> Result<Value> {
        let source = self.source_for(v)?;
        let path = source.saved.lock().clone().context("Save the clip first")?;
        ensure!(
            path.is_file() && path.starts_with(self.root.join("Clips")),
            "The saved clip has moved"
        );
        clipboard::copy(&path, window, !self.qa.is_empty())?;
        Ok(json!({"copied":true,"test":!self.qa.is_empty()}))
    }
    fn open_clip(&self, v: &Value) -> Result<Value> {
        let id = self.serial.fetch_add(1, Ordering::Relaxed) + 1;
        let (mut audio, marks, name, focus, started) = if let Some(key) = v["key"].as_str() {
            let dir = self.take_dir(key)?;
            let info = takes::listed(&dir)?;
            ensure!(info.wav || info.replay, "No playable audio was saved");
            ensure!(info.frames > 0, "This recording is empty");
            // Replay-only clips render the full recording to a temporary
            // stereo float WAV. RIFF's 32-bit length includes 60 header bytes.
            ensure!(
                info.wav || info.frames <= (u64::from(u32::MAX) - 60) / 8,
                "This replay exceeds the 4 GiB WAV limit (about 3 hours 6 minutes)"
            );
            let focus = v["at"].as_u64().unwrap_or(info.frames).min(info.frames);
            let review = {
                let mode = self.mode.lock();
                match &*mode {
                    Mode::Review(current, p) if key == current => Some(p.clone()),
                    _ => None,
                }
            };
            let sources = review.map(|p| p.lock().excerpt_sources());
            let mut marks = sources.as_ref().and_then(|(h, _)| {
                let pos = focus.min(info.frames - 1);
                recording_grid(&h.inspect(pos).sound, pos)
            });
            if marks.is_none() && info.replay && sources.is_none() {
                // Reading only the control log keeps the recordings list light.
                if let Ok(moves) = File::open(dir.join("moves.jsonl")) {
                    use std::io::{BufRead, BufReader};
                    for line in BufReader::new(moves).lines().map_while(Result::ok) {
                        let Ok(e) = serde_json::from_str::<Event>(&line) else {
                            break;
                        };
                        if e.at > focus {
                            break;
                        }
                        if let Some(grid) = recording_grid(&e.board, e.at) {
                            marks = Some(grid);
                        }
                    }
                }
            }
            let file = if info.wav {
                RecordingAudio::from_path(&dir.join("master.wav"), info.frames)?
            } else {
                let (history, clips) =
                    sources.context("Open the replay first to recreate its stereo mix")?;
                RecordingAudio::render(history, clips, tempfile::tempfile_in(&self.root)?)?
            };
            (file, marks, key.to_owned(), focus, info.started)
        } else {
            let (path, reply, marks, started) = {
                let mode = self.mode.lock();
                let mut l = mode.session()?.live.lock();
                let board = l.mix.board;
                let rec = l
                    .recorder
                    .as_mut()
                    .context("Recording ended. Open it in Recordings.")?;
                let marks = recording_grid(&board, rec.accepted_frames());
                (rec.root.clone(), rec.snapshot_wav()?, marks, rec.started())
            };
            let frames = reply
                .recv_timeout(Duration::from_secs(4))
                .context("The recording writer is busy. Try again shortly.")?;
            let name = path
                .file_name()
                .context("Missing recording name")?
                .to_string_lossy()
                .to_string();
            (
                RecordingAudio::from_path(&path.join("master.wav"), frames)?,
                marks,
                name,
                frames,
                Some(started),
            )
        };
        let frames = audio.frames();
        let overview = audio.wave(0, frames)?;
        let flags = self.data.lock().flags(&name, u64::from(frames));
        let response = json!({"id":id.to_string(),"title":name,"started":started,"artist":"","frames":frames,"marks":marks.unwrap_or_default(),
            "beatgrid":marks.is_some(),"focus":focus,"limit":frames,"private":true,"flags":flags,"overview":overview});
        let mut slot = self.clip_slot(v).lock();
        ensure!(
            slot.as_ref().is_none_or(|s| s.id < id),
            "A newer clip is open"
        );
        *slot = Some(Arc::new(SelectionSource {
            id,
            audio: Mutex::new(audio),
            saved: Mutex::new(None),
        }));
        Ok(response)
    }
    fn stop_excerpt(&self, id: u64) {
        let route = self.route.lock().clone();
        let cancelled = match route {
            Source::Live(l) => {
                let mut live = l.lock();
                if live.audition.as_ref().and_then(Audition::excerpt_ticket) == Some(id) {
                    live.audition.take()
                } else {
                    None
                }
            }
            Source::Review(p) => {
                let mut player = p.lock();
                if player.excerpt.as_ref().and_then(Audition::excerpt_ticket) == Some(id) {
                    player.excerpt.take()
                } else {
                    None
                }
            }
        };
        drop(cancelled);
    }
    pub(super) fn clip_request(&self, cmd: &str, v: &Value) -> Result<Value> {
        if cmd == "clip_open" {
            return self.open_clip(v);
        }
        if cmd == "clip_close" || cmd == "clip_stop" {
            let id = ticket(v)?;
            if cmd == "clip_close" {
                let mut slot = self.clip_slot(v).lock();
                if slot.as_ref().is_some_and(|s| s.id == id) {
                    slot.take();
                }
            }
            self.stop_excerpt(id);
            return Ok(Value::Null);
        }
        let source = self.source_for(v)?;
        if cmd == "clip_wave" {
            let points = source
                .audio
                .lock()
                .wave(field(v, "start")?, field(v, "end")?)?;
            return Ok(json!(points));
        }
        let sel: Selection = field(v, "cut")?;
        if cmd == "clip_preview" {
            let review = v["review"] == true;
            let separate = v["separate"] == true && !review;
            let audio = source
                .audio
                .lock()
                .preview(sel, v["tail"] == true, separate, source.id)?;
            let slot = self.clip_slot(v).lock();
            ensure!(
                slot.as_ref().is_some_and(|s| s.id == source.id),
                "The clip is closed"
            );
            if review {
                let mode = self.mode.lock();
                let mut p = mode.review()?.lock();
                p.playing = false;
                p.excerpt = Some(audio);
            } else {
                self.preview_destination(separate)?.lock().audition = Some(audio);
            }
            return Ok(Value::Null);
        }
        ensure!(cmd == "clip_save", "Unknown clip action");
        let folder = self.root.join("Clips");
        fs::create_dir_all(&folder)?;
        let mut temp = tempfile::NamedTempFile::new_in(&folder)?;
        let db = source.audio.lock().write(sel, temp.as_file_mut())?;
        temp.as_file().sync_all()?;
        let path = folder.join(format!(
            "Mix clip {}-{:04x}.wav",
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis(),
            rand::random::<u16>()
        ));
        temp.persist_noclobber(&path)?;
        *source.saved.lock() = Some(path.clone());
        Ok(json!({"path":path,"attenuation":db,"frames":sel.end-sel.start}))
    }
}

#[cfg(test)]
#[test]
fn set_export_keeps_the_master_and_clip_editor_independent() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = Desk::new(root.path().join("Data"), root.path().into(), "trim".into())?;
    let take = desk.take_folder().join("trim");
    fs::create_dir(&take)?;
    fs::write(
        take.join("incomplete.json"),
        r#"{"written_frames":4,"reason":"test"}"#,
    )?;
    let mut wav = b"RIFF\x44\0\0\0WAVEfmt \x10\0\0\0\x03\0\x02\0".to_vec();
    wav.extend(RATE.to_le_bytes());
    wav.extend((RATE * 8).to_le_bytes());
    wav.extend(b"\x08\0\x20\0data\x20\0\0\0");
    for sample in [2f32, -2., 0.5, -0.5, 1., -1., 0., 0.] {
        wav.extend(sample.to_le_bytes());
    }
    fs::write(take.join("master.wav"), &wav)?;
    let set = desk.clip_request("clip_open", &json!({"key":"trim","set":true}))?;
    let clip = desk.clip_request("clip_open", &json!({"key":"trim"}))?;
    let mut request = json!({"id":set["id"],"set":true,"cut":{
        "start":1,"end":3,"curve":"linear","fade_in":0,"fade_out":0
    }});
    let result = desk.clip_request("clip_save", &request)?;
    let out = fs::read(result["path"].as_str().unwrap())?;
    assert_eq!(result["frames"], 2);
    assert_eq!(result["attenuation"], 0.);
    assert_eq!(&out[44..], &[0, 64, 0, 192, 255, 127, 1, 128]);
    request["cut"]["end"] = json!(5);
    assert!(desk.clip_request("clip_save", &request).is_err());
    desk.clip_request("clip_close", &request)?;
    assert!(desk.source_for(&request).is_err());
    assert!(desk.source_for(&clip).is_ok());
    assert_eq!(fs::read(take.join("master.wav"))?, wav);
    fs::write(
        take.join("take.json"),
        r#"{"version":1,"frames":536870912,"wav":false,"replay":true,"actor":"solo"}"#,
    )?;
    let error = desk
        .clip_request("clip_open", &json!({"key":"trim","set":true}))
        .unwrap_err();
    assert!(error.to_string().contains("4 GiB"));
    Ok(())
}
