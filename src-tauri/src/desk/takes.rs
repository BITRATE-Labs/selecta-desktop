//! Where new recordings go, the space left there, and a recording that
//! stopped by itself: the DJ sees why, how much was kept and where.
use super::*;
use std::{
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
    thread,
    time::{Duration, Instant},
};

/// Below this, a recording stops and saves while it still can.
const STOP_BYTES: u64 = 64 << 20;
const AUTO_RESERVE: u64 = 1 << 30;

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    folder: Option<PathBuf>,
    #[serde(default)]
    previous: Vec<PathBuf>,
}
impl Saved {
    fn choosing(&self, folder: Option<PathBuf>) -> Self {
        let mut previous = self.previous.clone();
        if let Some(old) = &self.folder {
            previous.push(old.clone());
        }
        previous.retain(|p| Some(p) != folder.as_ref());
        Self { folder, previous }
    }

    fn folders(&self, default: PathBuf) -> Vec<PathBuf> {
        let mut folders = vec![self.folder.clone().unwrap_or_else(|| default.clone())];
        for path in std::iter::once(&default).chain(&self.previous) {
            if !folders.contains(path) {
                folders.push(path.clone());
            }
        }
        folders
    }
}

pub(super) struct Recordings {
    file: PathBuf,
    /// The chosen folder. None is the profile's Data\Takes.
    saved: Mutex<Saved>,
    /// Free bytes where new recordings go, read at most every few seconds.
    free: Mutex<Option<(Instant, Option<u64>)>>,
    /// Why the last recording stopped by itself, until the DJ closes it.
    stopped: Arc<Mutex<Option<String>>>,
}
impl Recordings {
    pub fn open(root: &Path) -> Self {
        let file = root.join("recordings.json");
        let saved: Saved = fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self {
            file,
            saved: Mutex::new(saved),
            free: Mutex::default(),
            stopped: Arc::default(),
        }
    }
}

#[cfg(windows)]
fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    // SAFETY: a nul-terminated path and one writable u64. The other
    // outputs are optional.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}
#[cfg(not(windows))]
fn free_bytes(_: &Path) -> Option<u64> {
    None
}

/// Partial takes have no trustworthy replay or performer metadata.
#[derive(Serialize)]
pub(super) struct ListedTake {
    pub frames: u64,
    pub wav: bool,
    pub replay: bool,
    actor: Option<Actor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    room_frame: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    incomplete: Option<String>,
}

#[derive(Deserialize)]
struct Failure {
    written_frames: u64,
    reason: String,
}

pub(super) fn listed(dir: &Path) -> Result<ListedTake> {
    let manifest = dir.join("take.json");
    let finished = manifest.try_exists()?;
    if finished || (!dir.join("incomplete.json").is_file() && dir.join("checkpoint.json").is_file())
    {
        let info: Info = if finished {
            serde_json::from_slice(&fs::read(manifest)?)?
        } else {
            let saved: Value = serde_json::from_slice(&fs::read(dir.join("checkpoint.json"))?)?;
            serde_json::from_value(saved["info"].clone())?
        };
        return Ok(ListedTake {
            frames: info.frames,
            wav: info.wav,
            replay: info.replay,
            actor: Some(info.actor),
            version: Some(info.version),
            room_frame: info.room_frame,
            incomplete: (!finished).then(|| "Recovered through the last checkpoint".to_owned()),
        });
    }
    let failure: Failure = serde_json::from_slice(&fs::read(dir.join("incomplete.json"))?)?;
    let frames = failure.written_frames;
    let wav = fs::File::open(dir.join("master.wav"))
        .ok()
        .is_some_and(|file| {
            file.metadata()
                .is_ok_and(|m| m.len().saturating_sub(44) / 8 >= frames)
                && excerpt::RecordingAudio::open(file, frames).is_ok()
        });
    Ok(ListedTake {
        frames,
        wav,
        replay: false,
        actor: None,
        version: None,
        room_frame: None,
        incomplete: Some(failure.reason),
    })
}

/// Make a WAV cut short by a failed write playable: whole frames only, and
/// header sizes that match. Rewrites bytes in place, so it works on a full
/// disk. Returns the frames kept.
fn salvage(path: &Path) -> Result<u64> {
    let mut f = fs::OpenOptions::new().read(true).write(true).open(path)?;
    let mut head = vec![];
    (&mut f).take(512).read_to_end(&mut head)?;
    ensure!(
        head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WAVE",
        "Not a WAV file"
    );
    let (mut at, mut align) = (12, 0);
    loop {
        ensure!(at + 8 <= head.len(), "No audio data");
        let len = u32::from_le_bytes(head[at + 4..at + 8].try_into()?) as usize;
        match &head[at..at + 4] {
            b"data" => break,
            b"fmt " if at + 22 <= head.len() => {
                align = u16::from_le_bytes(head[at + 20..at + 22].try_into()?) as u64
            }
            _ => {}
        }
        at += 8 + len + (len & 1);
    }
    ensure!(align > 0, "No audio format");
    let start = at as u64 + 8;
    let frames = f.metadata()?.len().saturating_sub(start) / align;
    let data = frames * align;
    let riff = u32::try_from(start - 8 + data)?;
    f.set_len(start + data)?;
    f.seek(SeekFrom::Start(4))?;
    f.write_all(&riff.to_le_bytes())?;
    f.seek(SeekFrom::Start(at as u64 + 4))?;
    f.write_all(&(data as u32).to_le_bytes())?;
    f.flush()?;
    Ok(frames)
}

fn minutes(frames: u64) -> String {
    let s = frames / RATE as u64;
    format!("{}:{:02}", s / 60, s % 60)
}

/// What the DJ reads after a recording stopped by itself.
fn notice(result: Result<Info>, folder: &Path, wav: bool, low: bool) -> String {
    let place = folder.display();
    match result {
        Ok(info) => format!(
            "Recording stopped at {}: the drive is almost full. It is saved in Recordings ({place}).",
            minutes(info.frames)
        ),
        Err(e) => {
            let text = e.to_string();
            let why = text.split_once(" seconds. ").map_or(&*text, |x| x.1);
            let why = if low {
                format!("The drive is almost full ({why})")
            } else {
                why.to_owned()
            };
            match wav.then(|| salvage(&folder.join("master.wav"))) {
                Some(Ok(frames)) if frames > 0 => format!(
                    "Recording stopped by itself. {why}. The stereo mix up to {} is saved as master.wav in {place}. Open it from Recordings if the drive saved the failure details.",
                    minutes(frames)
                ),
                _ => format!(
                    "Recording stopped by itself. {why}. Nothing playable was saved. Any partial files are in {place}."
                ),
            }
        }
    }
}

impl Desk {
    /// Where new recordings go.
    pub(super) fn take_folder(&self) -> PathBuf {
        self.recordings
            .saved
            .lock()
            .folder
            .clone()
            .unwrap_or_else(|| self.root.join("Takes"))
    }
    /// Every folder with recordings to list: current, default and previously selected.
    pub(super) fn take_folders(&self) -> Vec<PathBuf> {
        self.recordings
            .saved
            .lock()
            .folders(self.root.join("Takes"))
    }
    /// Before a recording: the folder exists and has room to start.
    pub(super) fn check_take_folder(&self, automatic: bool) -> Result<()> {
        let folder = self.take_folder();
        fs::create_dir_all(&folder)
            .with_context(|| format!("Selecta can't save in {}", folder.display()))?;
        ensure!(
            free_bytes(&folder).is_none_or(|f| f
                >= if automatic {
                    AUTO_RESERVE + STOP_BYTES
                } else {
                    2 * STOP_BYTES
                }),
            "The recordings drive is full. Free some space or choose another folder in Recordings"
        );
        Ok(())
    }
    // Read only the saved recording. Unlike opening Review, this never loads
    // original tracks, replaces a session or takes over the output.
    pub(super) fn recorded_passages(&self, v: &Value) -> Result<Value> {
        let key = v["key"].as_str().context("Choose a recording")?;
        let dir = self.take_dir(key)?;
        if let Ok(s) = self.mode.lock().session() {
            let live = s.live.lock();
            if live
                .recorder
                .iter()
                .chain(&live.armed)
                .any(|r| r.root == dir)
            {
                return Ok(Value::Null);
            }
        }
        // The recorder can still be flushing after it left the mixer.
        if !dir.join("take.json").is_file() && v["recover"] != true {
            return Ok(Value::Null);
        }
        let Ok(info) = listed(&dir) else {
            return Ok(Value::Null);
        };
        if info.actor.is_none() {
            return Ok(Value::Null);
        }
        let passages = if info.replay {
            let open = match &*self.mode.lock() {
                Mode::Review(name, player) if name == key => Some(player.lock().history.clone()),
                _ => None,
            };
            if let Some(history) = open {
                history.entries.clone()
            } else {
                History::open(&dir)?.entries
            }
        } else {
            vec![]
        };
        Ok(json!({"name":key, "info":info, "passages":passages}))
    }

    /// Choose, reset or close: `{"action":"choose"|"default"|"dismiss"}`.
    pub(super) fn recordings(&self, v: &Value) -> Result<()> {
        let action = v["action"].as_str().unwrap_or_default();
        if action == "dismiss" {
            *self.recordings.stopped.lock() = None;
            return Ok(());
        }
        if let Ok(s) = self.mode.lock().session() {
            ensure!(s.live.lock().recorder.is_none(), "Stop recording first");
        }
        let folder = match action {
            "default" => None,
            "choose" => {
                ensure!(self.qa.is_empty(), "Not in an exercise");
                let Some(p) = rfd::FileDialog::new()
                    .set_title("Choose where to save new recordings")
                    .set_directory(self.take_folder())
                    .pick_folder()
                else {
                    return Ok(());
                };
                tempfile::NamedTempFile::new_in(&p)
                    .with_context(|| format!("Selecta can't save in {}", p.display()))?;
                Some(p)
            }
            _ => bail!("Unknown recordings option"),
        };
        let mode = self.mode.lock();
        if let Ok(s) = mode.session() {
            ensure!(
                s.live.lock().recorder.is_none(),
                "Recording started while choosing a folder"
            );
        }
        let mut saved = self.recordings.saved.lock();
        let next = saved.choosing(folder);
        let tmp = self.recordings.file.with_extension("tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(&next)?)?;
        fs::rename(tmp, &self.recordings.file)?;
        *saved = next;
        drop(saved);
        if let Ok(s) = mode.session() {
            s.live.lock().armed = None;
        }
        *self.recordings.free.lock() = None;
        Ok(())
    }
    /// The recordings part of a snapshot. A recording that failed, or whose
    /// drive is nearly full, stops here and its notice stays until closed.
    pub(super) fn recordings_view(&self, result: &mut Value) {
        let folder = self.take_folder();
        let free = {
            let mut cached = self.recordings.free.lock();
            match *cached {
                Some((at, free)) if at.elapsed() < Duration::from_secs(5) => free,
                _ => {
                    let free = free_bytes(&folder);
                    *cached = Some((Instant::now(), free));
                    free
                }
            }
        };
        let failed = result["record"][3] == true;
        let (armed, automatic, active) = match &*self.mode.lock() {
            Mode::Active(s) => {
                let live = s.live.lock();
                (
                    live.armed.as_ref().map(|r| (r.replay, r.wav)),
                    live.recorder.as_ref().is_some_and(|r| r.automatic),
                    live.recorder
                        .as_ref()
                        .and_then(|r| r.root.file_name()?.to_str().map(str::to_owned)),
                )
            }
            _ => (None, false, None),
        };
        let reserve = if automatic { AUTO_RESERVE } else { STOP_BYTES };
        let low = !result["record"].is_null() && free.is_some_and(|f| f < reserve);
        if failed || low {
            self.stop_by_itself(low);
        }
        result["recordings"] = json!({
            "armed": armed,
            "automatic": automatic,
            "active": active,
            "folder": folder,
            "custom": self.recordings.saved.lock().folder.is_some(),
            "free": free,
            "stopped": *self.recordings.stopped.lock(),
        });
    }
    fn stop_by_itself(&self, low: bool) {
        let rec = match &*self.mode.lock() {
            Mode::Active(s) => {
                let mut live = s.live.lock();
                if live.recorder.is_none() {
                    return;
                }
                live.at_boundary();
                live.recorder.take()
            }
            _ => None,
        };
        let Some(rec) = rec else { return };
        let stopped = self.recordings.stopped.clone();
        *stopped.lock() = Some("Saving interrupted recording…".into());
        // Closing waits for the writer to drain. Never on the snapshot.
        let _ = thread::Builder::new()
            .name("take-stop".into())
            .spawn(move || {
                let (folder, wav) = (rec.root.clone(), rec.wav);
                let text = notice(rec.close(), &folder, wav, low);
                crate::logs::line(&format!("recording stopped by itself. {text}"));
                *stopped.lock() = Some(text);
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn session_label_reads_mix_passages_only_after_close_without_entering_review() -> Result<()> {
        let base = tempfile::tempdir_in(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .join("work"),
        )?;
        let desk = Desk::new(
            base.path().join("Data"),
            base.path().to_owned(),
            "set-label".into(),
        )?;
        let key = "take-1000-aaaa";
        let rec = Recorder::prepare_session(desk.take_dir(key)?, true, false, Actor::Solo, true)?;
        let session = desk.mode.lock().session()?.live.clone();
        let id = Id([3; 32]);
        {
            let mut live = session.lock();
            let n = RATE as usize;
            live.mix.clips[0] = Some(Arc::new(Clip::new(id, vec![[0.2; 2]; n])));
            live.mix.board.decks[0] = Deck {
                id,
                length: n,
                playing: true,
                fader: 1.,
                ..Default::default()
            };
            live.armed = Some(rec);
            for _ in 0..10 {
                live.render(&mut [Output::default(); BLOCK]);
            }
        }
        assert_eq!(desk.snapshot(false)["recordings"]["active"], key);
        let read = || {
            desk.dispatch(json!({"cmd":"recordings","action":"passages","key":key,"recover":true}))
        };
        assert!(read()?.is_null());
        assert_eq!(desk.finish()?.as_deref(), Some(key));
        let result = read()?;
        assert_eq!(result["name"], key);
        assert_eq!(result["passages"][0]["id"], json!(id));
        // The lab clock may have rendered a partial block before finish.
        assert!(result["info"]["frames"].as_u64().unwrap() >= (10 * BLOCK) as u64);
        assert_eq!(
            result["passages"],
            json!(History::open(&desk.take_dir(key)?)?.entries)
        );
        assert!(Arc::ptr_eq(&session, &desk.mode.lock().session()?.live));
        assert!(desk.snapshot(false)["recordings"]["active"].is_null());
        Ok(())
    }
    #[test]
    fn selecting_a_new_drive_keeps_previous_takes_visible_after_restart() -> Result<()> {
        let old: Saved = serde_json::from_str(r#"{"folder":"first"}"#)?;
        let second = old.choosing(Some("second".into()));
        let reset = second.choosing(None);
        let saved: Saved = serde_json::from_slice(&serde_json::to_vec(&reset)?)?;
        assert_eq!(
            saved.folders("default".into()),
            ["default", "first", "second"].map(PathBuf::from)
        );
        let again = saved.choosing(Some("first".into()));
        assert_eq!(
            again.folders("default".into()),
            ["first", "default", "second"].map(PathBuf::from)
        );
        Ok(())
    }

    #[test]
    fn a_wav_cut_short_by_a_full_disk_is_kept_up_to_its_last_whole_frame() -> Result<()> {
        let dir = tempfile::tempdir()?;
        // A stereo 32-bit float WAV whose header still says "no data", as
        // after a write failed before finalize, ending in half a frame.
        let mut wav = b"RIFF\0\0\0\0WAVEfmt ".to_vec();
        wav.extend(16u32.to_le_bytes());
        wav.extend(3u16.to_le_bytes());
        wav.extend(2u16.to_le_bytes());
        wav.extend(RATE.to_le_bytes());
        wav.extend((RATE * 8).to_le_bytes());
        wav.extend(8u16.to_le_bytes());
        wav.extend(32u16.to_le_bytes());
        wav.extend(b"data\0\0\0\0");
        let frames = RATE as u64 * 3;
        for i in 0..frames * 2 {
            wav.extend((i as f32).to_le_bytes());
        }
        wav.extend([1, 2, 3]);
        fs::write(dir.path().join("master.wav"), &wav)?;
        let error = anyhow!(
            "Recording incomplete at 3.0 seconds. There is not enough space on the disk. (os error 112)"
        );
        let text = notice(Err(error), dir.path(), true, false);
        assert!(text.starts_with("Recording stopped by itself. There is not enough space"));
        assert!(text.contains("up to 0:03 is saved as master.wav in"));
        let fixed = fs::read(dir.path().join("master.wav"))?;
        assert_eq!(fixed.len() as u64, 44 + frames * 8);
        assert_eq!(&fixed[4..8], &(36 + frames as u32 * 8).to_le_bytes());
        assert_eq!(&fixed[40..44], &(frames as u32 * 8).to_le_bytes());
        // The list and Clip use the same read-only view. A live folder
        // without a completion or failure marker must stay hidden.
        assert!(listed(dir.path()).is_err());
        fs::write(
            dir.path().join("incomplete.json"),
            serde_json::to_vec(&json!({"written_frames": frames, "reason": "Disk full"}))?,
        )?;
        let row = listed(dir.path())?;
        assert!(row.wav && !row.replay && row.actor.is_none());
        assert_eq!(row.incomplete.as_deref(), Some("Disk full"));
        assert_eq!(row.frames, frames);
        assert!(!dir.path().join("take.json").exists());
        assert_eq!(fs::read(dir.path().join("master.wav"))?, fixed);
        fs::remove_file(dir.path().join("master.wav"))?;
        let row = listed(dir.path())?;
        assert!(!row.wav && !row.replay);
        // Replay only: nothing playable, and the notice says so.
        let text = notice(
            Err(anyhow!("Recording worker ended")),
            dir.path(),
            false,
            true,
        );
        assert!(text.contains("almost full") && text.contains("Nothing playable"));
        Ok(())
    }
}
