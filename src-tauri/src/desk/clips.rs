//! Excerpts are local file operations. No recorder lock during rendering,
//! disk reads, a writer flush, or clipboard access.
mod clipboard;
use super::*;
use crossbeam_channel::{Sender, TrySendError, bounded};
use excerpt::{ClipPlayer, RecordingAudio, Selection, recording_grid};
use std::{fs::File, sync::Weak, time::Duration};

pub(super) struct SelectionSource {
    id: u64,
    audio: Mutex<RecordingAudio>,
    saved: Mutex<Option<PathBuf>>,
}

/// Only the reader waits for a full queue. Blocking in `send` would make
/// the audio callback wake this thread for every frame.
fn queue_audio(tx: &Sender<Stereo>, reader: &Weak<()>, frames: &[Stereo]) -> bool {
    for sample in frames {
        while let Err(e) = tx.try_send(*sample) {
            if reader.strong_count() == 0 || matches!(e, TrySendError::Disconnected(_)) {
                return false;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    true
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
    fn clip_player<T>(&self, act: impl FnOnce(&mut ClipPlayer) -> T) -> T {
        let route = self.route.lock().clone();
        match route {
            Source::Live(l) => act(&mut l.lock().clip),
            Source::Review(p) => act(&mut p.lock().clip),
        }
    }
    /// The window and the final commit check the same destination. Hold the
    /// session while arming it, then check the device again after any wait.
    fn clip_output<T>(
        &self,
        use_it: impl FnOnce(&mut ClipPlayer, bool, u64) -> Result<T>,
    ) -> Result<T> {
        let (output, phones, speaker_cue) = {
            let d = self.audio.status.lock();
            ensure!(d.running, "Open a working audio output first");
            (d.output_id, d.separate, d.choice.speaker_cue)
        };
        ensure!(
            phones || !self.audio.armed(),
            "Turn off inputs or use separate headphones"
        );
        let ready = |clip: &mut ClipPlayer| {
            let d = self.audio.status.lock();
            ensure!(
                d.running && d.output_id == output && d.separate == phones,
                "The audio output changed. Check it before pressing Play"
            );
            use_it(clip, phones, output)
        };
        match &*self.mode.lock() {
            Mode::Active(s) => {
                let mut live = s.live.lock();
                ensure!(
                    phones
                        || live.idle_for_clip()
                            && !(speaker_cue
                                && (live.mix.phones.cue.contains(&true)
                                    || live.mix.phones.sampler)),
                    "Use separate headphones while the mix is in use"
                );
                ready(&mut live.clip)
            }
            Mode::Review(_, player) => {
                let mut p = player.lock();
                ensure!(
                    phones || !p.playing,
                    "Pause the replay or use separate headphones"
                );
                ready(&mut p.clip)
            }
        }
    }
    pub(super) fn clip_status(&self, audio: &mut Value) {
        let editing = self.clip.lock().is_some() || self.set_clip.lock().is_some();
        if editing {
            let reason = self
                .clip_output(|_, _, _| Ok(()))
                .err()
                .map(|e| e.to_string());
            audio["clip_blocked"] = json!(reason);
        }
    }
    fn play_clip(&self, v: &Value, source: Arc<SelectionSource>, sel: Selection) -> Result<()> {
        let separate: bool = field(v, "separate")?;
        let output_id: u64 = field(v, "output_id")?;
        let at: u32 = field(v, "at")?;
        let peak = source.audio.lock().peak(sel)?;
        ensure!(
            (sel.start..sel.end).contains(&at),
            "Choose a point inside the clip"
        );
        // Two seconds ahead of the ears, however long the clip is.
        let (tx, rx) = bounded(2 * RATE as usize);
        let slot = self.clip_slot(v).lock();
        ensure!(
            slot.as_ref().is_some_and(|s| s.id == source.id),
            "The clip is closed"
        );
        let (reader, old) = self.clip_output(|clip, phones, output| {
            ensure!(
                phones == separate && output_id == output,
                "The audio output changed. Check it before pressing Play"
            );
            let old = clip.play(source.id, at..sel.end, rx, phones);
            Ok((clip.reader(), old))
        })?;
        drop(slot);
        drop(old);
        std::thread::spawn(move || {
            let mut pcm = Vec::new();
            for start in (at..sel.end).step_by(RATE as usize / 4) {
                if reader.strong_count() == 0 {
                    return;
                }
                let end = sel.end.min(start.saturating_add(RATE / 4));
                pcm.clear();
                let read = source.audio.lock().read(sel, peak, start..end, &mut pcm);
                if read.is_err() {
                    return;
                }
                if start == at && at > sel.start {
                    for (i, s) in pcm.iter_mut().take(192).enumerate() {
                        *s = s.map(|x| x * i as f32 / 192.);
                    }
                }
                if !queue_audio(&tx, &reader, &pcm) {
                    return;
                }
            }
        });
        Ok(())
    }
    fn clip_at(&self, id: u64) -> Result<Value> {
        let (running, separate) = {
            let device = self.audio.status.lock();
            (device.running, device.separate)
        };
        let (at, interruption) = self.clip_player(|c| {
            let position = c.position(id);
            if position.is_some() && (!running || c.on_phones() != separate) {
                c.cancel();
            }
            (position, c.interruption(id))
        });
        if let Some(reason) = interruption {
            anyhow::bail!(reason);
        }
        Ok(json!(at))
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
            self.clip_player(|c| c.stop(id));
            return Ok(Value::Null);
        }
        if cmd == "clip_at" {
            return self.clip_at(ticket(v)?);
        }
        let source = self.source_for(v)?;
        if cmd == "clip_wave" {
            let (start, end): (u32, u32) = (field(v, "start")?, field(v, "end")?);
            let stride = end.saturating_sub(start).div_ceil(2000).max(1);
            let mut points = Vec::new();
            // A clip that plays reads its next part in between.
            for from in (start..end).step_by(stride as usize * 32) {
                let to = end.min(from.saturating_add(stride * 32));
                points.extend(source.audio.lock().bins(from, to, stride as usize)?);
            }
            return Ok(json!(points));
        }
        let sel: Selection = field(v, "cut")?;
        if cmd == "clip_preview" {
            self.play_clip(v, source, sel)?;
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
fn open_long_clip(desk: &Desk) -> Result<(u32, Value)> {
    let take = desk.take_folder().join("long");
    fs::create_dir(&take)?;
    // An hour, almost all of it past the end of the file.
    let frames = 3600 * RATE;
    fs::write(
        take.join("take.json"),
        format!(r#"{{"version":1,"frames":{frames},"wav":true,"replay":false,"actor":"solo"}}"#),
    )?;
    let mut wav = b"RIFF\x24\xdc\x05\0WAVEfmt \x10\0\0\0\x03\0\x02\0".to_vec();
    wav.extend(RATE.to_le_bytes());
    wav.extend((RATE * 8).to_le_bytes());
    wav.extend(b"\x08\0\x20\0data");
    wav.extend((RATE * 8).to_le_bytes());
    wav.resize(wav.len() + RATE as usize * 8, 0);
    fs::write(take.join("master.wav"), wav)?;
    let clip = desk.clip_request("clip_open", &json!({"key":"long"}))?;
    Ok((frames, clip))
}

#[cfg(test)]
fn check_headphone_playback(
    desk: &Desk,
    ask: &mut Value,
    frames: u32,
    at: &impl Fn() -> Result<Option<u64>>,
) -> Result<()> {
    let until = |test: &dyn Fn(Option<u64>) -> bool| -> Result<()> {
        let since = std::time::Instant::now();
        while !test(at()?) {
            ensure!(since.elapsed() < Duration::from_secs(20), "timeout");
            std::thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    };
    desk.clip_request("clip_preview", ask)?;
    until(&|at| at.is_some_and(|at| at > 9_600))?;
    desk.clip_request("clip_stop", ask)?;
    assert_eq!(at()?, None);
    ask["at"] = json!(frames - 4_800);
    desk.clip_request("clip_preview", ask)?;
    assert!(at()?.is_some_and(|at| at >= u64::from(frames) - 4_800));
    until(&|at| at.is_none())?;
    Ok(())
}

#[cfg(test)]
#[test]
fn a_clip_plays_to_its_end_and_stops_when_asked() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = Desk::new(root.path().join("Data"), root.path().into(), "trim".into())?;
    let (frames, clip) = open_long_clip(&desk)?;
    let id = json!({"id":clip["id"]});
    let mut ask = json!({"id":clip["id"],"at":0,"cut":{
        "start":0,"end":frames,"curve":"linear","fade_in":0,"fade_out":0
    }});
    let at = || desk.clip_request("clip_at", &id).map(|v| v.as_u64());
    assert_eq!(at()?, None);
    let output = desk.audio.status.lock().output_id;
    assert!(desk.clip_request("clip_preview", &ask).is_err());
    ask["output_id"] = json!(output);
    ask["separate"] = json!(true);
    let mut status = json!({});
    desk.clip_status(&mut status);
    assert_eq!(status.get("clip_blocked"), Some(&Value::Null));
    check_headphone_playback(&desk, &mut ask, frames, &at)?;
    // Headphones that go away never hand the clip to the speakers.
    ask["at"] = json!(0);
    desk.clip_request("clip_preview", &ask)?;
    desk.audio.status.lock().separate = false;
    assert!(at().unwrap_err().to_string().contains("audio output"));
    // A pending Play still names the headphones. A replacement pair of
    // speakers is also a different destination, even with the same settings.
    assert!(desk.clip_request("clip_preview", &ask).is_err());
    ask["separate"] = json!(false);
    desk.audio.status.lock().output_id += 1;
    assert!(desk.clip_request("clip_preview", &ask).is_err());
    ask["output_id"] = json!(output + 1);
    let role = |role| {
        let mode = desk.mode.lock();
        let Mode::Active(session) = &*mode else {
            unreachable!()
        };
        session.status.lock().role = role;
    };
    // Only sound holds it back, also in a room.
    role(Actor::Host);
    desk.clip_status(&mut status);
    assert_eq!(status.get("clip_blocked"), Some(&Value::Null));
    // The device thread would stop an empty deck. A mic on the air stays.
    let talking = |mic| {
        let mode = desk.mode.lock();
        mode.session().unwrap().live.lock().mix.board.mic = mic;
    };
    talking(Some(selecta_engine::OnAir {
        who: Actor::Host,
        mode: 1,
    }));
    desk.clip_status(&mut status);
    assert!(status["clip_blocked"].is_string());
    assert!(desk.clip_request("clip_preview", &ask).is_err());
    talking(None);
    role(Actor::Solo);
    desk.audio.status.lock().choice.microphone = "Test".into();
    desk.audio.local.lock().mic_cue = true;
    assert!(desk.clip_request("clip_preview", &ask).is_err());
    desk.audio.local.lock().mic_cue = false;
    desk.audio.status.lock().choice.microphone.clear();
    desk.clip_status(&mut status);
    assert_eq!(status.get("clip_blocked"), Some(&Value::Null));
    // Without headphones it plays on the speakers, until they are gone.
    desk.clip_request("clip_preview", &ask)?;
    assert!(at()?.is_some());
    desk.audio.status.lock().running = false;
    assert!(at().unwrap_err().to_string().contains("audio output"));
    assert!(desk.clip_request("clip_preview", &ask).is_err());
    desk.audio.status.lock().running = true;
    ask["at"] = json!(frames);
    assert!(desk.clip_request("clip_preview", &ask).is_err());
    ask["at"] = json!(0);
    desk.clip_request("clip_preview", &ask)?;
    desk.clip_request("clip_close", &ask)?;
    assert_eq!(at()?, None);
    assert!(desk.clip_request("clip_preview", &ask).is_err());
    Ok(())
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
