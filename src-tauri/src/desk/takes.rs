//! Where new recordings go, the space left there, and a recording that
//! stopped by itself: the DJ sees why, how much was kept and where.
pub(crate) mod packing;
mod record;
use super::*;
use excerpt::RecordingAudio;
use std::{
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
    thread,
    time::{Duration, Instant},
};

/// Below this, a recording stops and saves while it still can. One that
/// starts by itself leaves more for everything else. Silence takes almost no
/// space, so a higher limit would only cost music.
const HAND_RESERVE: u64 = 64 << 20;
const AUTO_RESERVE: u64 = 1 << 30;
/// A recording starts only with this much above its limit.
const START_BYTES: u64 = 64 << 20;
fn reserve(automatic: bool) -> u64 {
    if automatic {
        AUTO_RESERVE
    } else {
        HAND_RESERVE
    }
}
/// Minutes until a recording stops by itself. A stereo WAV is 384 kB a second.
/// Compressed replay data of a busy mix is about 9 kB, rounded up. The same
/// rates are in minutesLeft in src/recording-space.ts.
pub(super) fn minutes_left(free: u64, automatic: bool, replay: bool, wav: bool) -> Option<u64> {
    let rate = if wav { 384_000 } else { 0 } + if replay { 15_000 } else { 0 };
    (rate > 0).then(|| free.saturating_sub(reserve(automatic)) / rate / 60)
}
/// The one-time notice when under two hours of space are left. In the last
/// hour the warning line in the footer stands instead (health.rs).
fn space_left(free: u64, automatic: bool, replay: bool, wav: bool) -> Option<String> {
    let left = match minutes_left(free, automatic, replay, wav)? {
        90..120 => "2 hours",
        60..90 => "1 hour",
        _ => return None,
    };
    Some(format!(
        "About {left} of recording space left. Free some space or choose another folder."
    ))
}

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
    /// Free bytes by folder, read at most every few seconds.
    free: Mutex<HashMap<PathBuf, (Instant, Option<u64>)>>,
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
    /// Pretend a drive has this much space for the next minute.
    #[cfg(test)]
    pub fn place(&self, dir: &Path, free: u64) {
        let at = Instant::now() + Duration::from_secs(60);
        self.free.lock().insert(dir.into(), (at, Some(free)));
    }
    pub fn free_in(&self, dir: &Path) -> Option<u64> {
        let mut cached = self.free.lock();
        match cached.get(dir) {
            Some((at, free)) if at.elapsed() < Duration::from_secs(5) => *free,
            _ => {
                let free = free_bytes(dir);
                cached.insert(dir.into(), (Instant::now(), free));
                free
            }
        }
    }
}

/// Room for `bytes` more without stopping or refusing a recording.
pub(super) fn leaves_room(free: Option<u64>, bytes: u64) -> bool {
    free.is_none_or(|f| f >= bytes.saturating_add(AUTO_RESERVE + START_BYTES))
}
#[cfg(windows)]
pub(super) fn free_bytes(dir: &Path) -> Option<u64> {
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
pub(super) fn free_bytes(_: &Path) -> Option<u64> {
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
    pub started: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    incomplete: Option<String>,
}

#[derive(Deserialize)]
struct Failure {
    written_frames: u64,
    reason: String,
}

pub(super) fn listed(dir: &Path) -> Result<ListedTake> {
    // Nearly every recording is finished, so this is the only file it opens.
    let manifest = match fs::read(dir.join("take.json")) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        manifest => Some(manifest?),
    };
    let finished = manifest.is_some();
    if finished || (!dir.join("incomplete.json").is_file() && dir.join("checkpoint.json").is_file())
    {
        let info: Info = if let Some(manifest) = manifest {
            serde_json::from_slice(&manifest)?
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
            started: info.started,
            incomplete: (!finished).then(|| "Recovered through the last checkpoint".to_owned()),
        });
    }
    let failure: Failure = serde_json::from_slice(&fs::read(dir.join("incomplete.json"))?)?;
    // The last silence of an automatic recording may not be in the file yet.
    let saved = RecordingAudio::from_path(&dir.join("master.wav"), failure.written_frames)
        .map_or(0, |audio| u64::from(audio.saved()));
    let wav = saved > 0;
    let frames = if wav { saved } else { failure.written_frames };
    Ok(ListedTake {
        frames,
        wav,
        replay: false,
        actor: None,
        version: None,
        room_frame: None,
        started: None,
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

/// What a recording takes, from the folder alone. A silent stretch counts as if
/// it were stored.
pub(super) fn bytes(dir: &Path) -> u64 {
    let files = fs::read_dir(dir).into_iter().flatten().flatten();
    files.map(|f| f.metadata().map_or(0, |m| m.len())).sum()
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
            "Recording stopped at {}: the drive is almost full. Saved in {place}",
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
                    "Recording stopped. {why}. Saved up to {}: {}",
                    minutes(frames),
                    folder.join("master.wav").display()
                ),
                _ => format!(
                    "Recording stopped. {why}. Nothing playable was saved. Partial files: {place}"
                ),
            }
        }
    }
}

/// A recording taken out of the mixer, saved when this is dropped. Saving waits
/// for the writer, so declare it before locking the mode.
pub(super) struct Saving<'a>(pub &'a Desk, pub Option<Recorder>);
impl Drop for Saving<'_> {
    fn drop(&mut self) {
        let Some(rec) = self.1.take() else { return };
        match rec.close() {
            Ok(info) if info.frames == 0 => {}
            Ok(_) => self.0.usage.capture(Metric::TakeSaved),
            Err(e) => self
                .0
                .warn(format!("Your recording was not fully saved. {e}")),
        }
    }
}
pub(super) fn detach(live: &mut Live) -> Option<Recorder> {
    live.at_boundary();
    live.armed = None;
    live.recorder.take()
}

// The audio callback attaches the prepared recorder on the next slice of
// master audio. Empty time between sets does not create an empty take.
fn roll(s: &Session, live: &mut Live, next: Option<Recorder>) -> Option<Recorder> {
    let old = detach(live);
    if let Some(mut next) = next {
        next.origin = live.mix.frame;
        next.notes.origin = next.origin;
        if let Some(group) = &s.status.lock().group {
            group.remember(&mut next, live.mix.frame);
        }
        live.armed = Some(next);
    }
    old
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
            free_bytes(&folder).is_none_or(|f| f >= reserve(automatic) + START_BYTES),
            "The recordings drive is full. Free some space or choose another folder in Recordings"
        );
        Ok(())
    }
    /// The whole stereo mix as WAV in Exports, for programs that want one.
    fn save_wav(&self, key: &str) -> Result<PathBuf> {
        let dir = self.take_dir(key)?;
        let info = listed(&dir)?;
        ensure!(info.wav, "This recording has no captured stereo master");
        let folder = self.root.join("Exports");
        fs::create_dir_all(&folder)?;
        let path = folder.join(format!("{key}.wav"));
        if !path.is_file() {
            ensure!(
                leaves_room(free_bytes(&folder), info.frames * 8),
                "Free some space before saving this WAV"
            );
            RecordingAudio::from_path(&dir.join("master.wav"), info.frames)?.save_wav(&path)?;
        }
        Ok(path)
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
        let mut result = json!({"name":key, "info":info, "passages":[]});
        if info.replay {
            let open = match &*self.mode.lock() {
                Mode::Review(name, player) if name == key => Some(player.lock().history.clone()),
                _ => None,
            };
            let history = if let Some(history) = open {
                ensure!(
                    history.has_timeline(),
                    "Wait for the recording timeline to load."
                );
                history
            } else {
                Arc::new(History::open(&dir)?)
            };
            result["passages"] = json!(history.entries);
            if v["includeLoads"] == true {
                // A deck can be loaded, previewed and replaced without ever
                // contributing samples to the master mix.
                let mut previous = [None; DECKS];
                let mut loads = Vec::new();
                for event in &history.events {
                    for (last, deck) in previous.iter_mut().zip(event.board.decks.iter()) {
                        let current = deck.ready().then_some((deck.id, deck.rev));
                        if current.is_some() && *last != current {
                            loads.push(deck.id);
                        }
                        *last = current;
                    }
                }
                result["loads"] = json!(loads);
                if let Some(notes) = &history.notes {
                    result["credits"] = json!(notes.tracks);
                }
            }
        } else {
            let path = dir.join("master-tracks.json");
            if let Ok(meta) = path.symlink_metadata()
                && meta.is_file()
                && meta.len() <= (4 << 20)
                && let Ok(bytes) = fs::read(path)
                && let Ok(rows) = serde_json::from_slice::<Vec<Passage>>(&bytes)
                && rows.iter().all(|p| {
                    p.start < p.end && p.end <= info.frames && p.side < DECKS && p.bars > 0.
                })
                && rows.is_sorted_by_key(|p| p.start)
            {
                result["passages"] = json!(rows);
            }
        }
        Ok(result)
    }

    /// Choose, reset, close, show or save:
    /// `{"action":"choose"|"default"|"dismiss"|"reveal"|"wav"}`.
    pub(super) fn recordings(&self, v: &Value) -> Result<()> {
        let action = v["action"].as_str().unwrap_or_default();
        #[cfg(windows)]
        if action == "reveal" {
            return catalog::show_in_explorer(self.take_dir(&field::<String>(v, "key")?)?);
        }
        #[cfg(windows)]
        if action == "wav" {
            return catalog::show_in_explorer(self.save_wav(&field::<String>(v, "key")?)?);
        }
        if action == "dismiss" {
            *self.recordings.stopped.lock() = None;
            return Ok(());
        }
        let folder = match action {
            "default" => None,
            "choose" => {
                let named = (!v["path"].is_null())
                    .then(|| super::agent::session::local_path(v))
                    .transpose()?;
                ensure!(named.is_some() || self.qa.is_empty(), "Not in an exercise");
                let Some(p) = named.or_else(|| {
                    rfd::FileDialog::new()
                        .set_title("Choose where to save new recordings")
                        .set_directory(self.take_folder())
                        .pick_folder()
                }) else {
                    return Ok(());
                };
                tempfile::NamedTempFile::new_in(&p)
                    .with_context(|| format!("Selecta can't save in {}", p.display()))?;
                Some(p)
            }
            _ => bail!("Unknown recordings option"),
        };
        let mode = self.mode.lock();
        let mut saved = self.recordings.saved.lock();
        let next = saved.choosing(folder);
        let tmp = self.recordings.file.with_extension("tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(&next)?)?;
        fs::rename(tmp, &self.recordings.file)?;
        if saved.folder != next.folder {
            self.preferences.touched("record.folder");
        }
        *saved = next;
        drop(saved);
        if let Ok(s) = mode.session() {
            s.live.lock().armed = None;
        }
        self.recordings.free.lock().clear();
        Ok(())
    }
    /// Look after the open recording twice a second, also while the window
    /// is not painting: stop it before the drive is full, end an automatic
    /// one when the music is over, and say once what the DJ should know.
    pub(crate) fn watch_recording(&self) {
        let (folder, failed, over) = {
            let mode = self.mode.lock();
            let Ok(s) = mode.session() else { return };
            let live = s.live.lock();
            let Some(r) = &live.recorder else { return };
            (r.root.clone(), r.failed, r.over())
        };
        let free = folder.parent().and_then(|p| self.recordings.free_in(p));
        let mut low = false;
        let mut notices = vec![];
        if let Ok(s) = self.mode.lock().session()
            && let Some(r) = &mut s.live.lock().recorder
            && r.root == folder
        {
            low = free.is_some_and(|f| f < reserve(r.automatic));
            if !r.told_space
                && let Some(text) = free.and_then(|f| space_left(f, r.automatic, r.replay, r.wav))
            {
                r.told_space = true;
                notices.push(text);
            }
            if !r.automatic && !r.told_silent && r.silent_frames() >= 600 * u64::from(RATE) {
                r.told_silent = true;
                notices.push("Nothing has played for 10 minutes. Still recording.".into());
            }
        }
        if failed || low {
            self.stop_by_itself(low);
        } else if over {
            self.next_recording();
        } else {
            notices.into_iter().for_each(|text| self.warn(text));
        }
    }
    /// Save an automatic recording whose music is over. The next one is
    /// already waiting when it ends, so no sound falls between them.
    fn next_recording(&self) {
        // Declared before the locks: saving waits for the writer.
        let mut saving = Saving(self, None);
        let mode = self.mode.lock();
        let Ok(s) = mode.session() else { return };
        let Some((replay, wav)) = s.live.lock().recorder.as_ref().map(|r| (r.replay, r.wav)) else {
            return;
        };
        // Without one, as while a room reconnects, this one stays open. Silence
        // costs nothing, and no sound falls between them.
        let Ok((_, next)) = self.new_recorder(s, replay, wav, true) else {
            return;
        };
        let mut live = s.live.lock();
        // Music may have started meanwhile. Then this one goes on.
        if !live.recorder.as_ref().is_some_and(Recorder::over) {
            return;
        }
        saving.1 = roll(s, &mut live, Some(next));
    }
    /// The recordings part of a snapshot. A recording that failed, or whose
    /// drive is nearly full, stops here and its notice stays until closed.
    pub(super) fn recordings_view(&self, result: &mut Value) {
        let folder = self.take_folder();
        let free_in = |dir: &Path| self.recordings.free_in(dir);
        let free = free_in(&folder);
        let failed = result["record"][3] == true;
        let (armed, automatic, active, started) = match &*self.mode.lock() {
            Mode::Active(s) => {
                let live = s.live.lock();
                (
                    live.armed.as_ref().map(|r| (r.replay, r.wav)),
                    live.recorder.as_ref().is_some_and(|r| r.automatic),
                    live.recorder.as_ref().map(|r| r.root.clone()),
                    live.recorder.as_ref().map(Recorder::started),
                )
            }
            _ => (None, false, None, None),
        };
        // An open recording stays in its folder when the next one's changes.
        let active_free = active.as_deref().and_then(Path::parent).and_then(free_in);
        let low =
            !result["record"].is_null() && active_free.is_some_and(|f| f < reserve(automatic));
        if failed || low {
            self.stop_by_itself(low);
        }
        result["recordings"] = json!({
            "armed": armed,
            "automatic": automatic,
            "active": active.as_deref().and_then(Path::file_name).and_then(|n| n.to_str()),
            "active_free": active_free,
            "started": started,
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
                let result = rec.close();
                // Nothing to report about one that never had a sound.
                if result.as_ref().is_ok_and(|info| info.frames == 0) {
                    *stopped.lock() = None;
                    return;
                }
                let text = notice(result, &folder, wav, low);
                crate::logs::line(&format!("recording stopped by itself. {text}"));
                *stopped.lock() = Some(text);
            });
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    #[test]
    fn the_list_has_every_folder_newest_first_with_its_flags() -> Result<()> {
        let base = tempfile::tempdir()?;
        let desk = Desk::new(
            base.path().join("Data"),
            base.path().to_owned(),
            "list".into(),
        )?;
        let first = desk.take_folder();
        let second = base.path().join("Second");
        let gone = base.path().join("Unplugged");
        *desk.recordings.saved.lock() = Saved {
            folder: Some(second.clone()),
            previous: vec![gone],
        };
        let save = |folder: &Path, name: &str, frames: u64| -> Result<()> {
            let dir = folder.join(name);
            fs::create_dir_all(&dir)?;
            let info = json!({"version":9,"frames":frames,"replay":true,"wav":true,
                "actor":"solo","room_frame":null,"started":1000});
            fs::write(dir.join("take.json"), serde_json::to_vec(&info)?)?;
            Ok(())
        };
        save(&first, "take-1000-aaaa", 10)?;
        save(&second, "take-3000-aaaa", 30)?;
        // The same recording copied to the new folder is listed from there.
        save(&first, "take-2000-aaaa", 20)?;
        save(&second, "take-2000-aaaa", 21)?;
        // Not recordings: nothing saved yet, or a name Selecta never gives.
        fs::create_dir_all(first.join("take-4000-aaaa"))?;
        save(&first, "My backup", 40)?;
        desk.data.lock().set_flag("take-1000-aaaa", 5, true);
        desk.data.lock().set_flag("take-1000-aaaa", 11, true);
        let rows = desk.takes()?;
        let rows: Vec<_> = rows
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r["name"].clone(), r["info"]["frames"].clone()))
            .collect();
        assert_eq!(
            rows,
            [
                (json!("take-3000-aaaa"), json!(30)),
                (json!("take-2000-aaaa"), json!(21)),
                (json!("take-1000-aaaa"), json!(10)),
            ]
        );
        assert_eq!(desk.takes()?[2]["flags"], json!([5]));
        assert_eq!(
            desk.takes()?[1]["folder"],
            json!(desk.take_dir("take-2000-aaaa")?)
        );
        Ok(())
    }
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
        assert!(
            result["passages"][0]["bars"]
                .as_f64()
                .is_some_and(|n| n > 0.)
        );
        assert!(result.get("loads").is_none());
        let with_loads = desk.dispatch(
            json!({"cmd":"recordings","action":"passages","key":key,"includeLoads":true}),
        )?;
        assert_eq!(with_loads["loads"], json!([id]));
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
    pub(in crate::desk) fn record(desk: &Desk, key: &str, automatic: bool) -> Result<PathBuf> {
        let folder = desk.take_dir(key)?;
        let mut rec =
            Recorder::prepare_session(folder.clone(), true, false, Actor::Solo, automatic)?;
        let live = desk.mode.lock().session()?.live.clone();
        let mut live = live.lock();
        rec.attach(&live.mix);
        // A silent automatic recording would not be kept.
        rec.flag();
        live.recorder = Some(rec);
        live.render(&mut [Output::default(); BLOCK]);
        Ok(folder)
    }
    #[test]
    fn wav_only_tracks_time_on_master_and_skips_closed_faders() -> Result<()> {
        let base = tempfile::tempdir()?;
        let desk = Desk::new(
            base.path().join("Data"),
            base.path().to_owned(),
            "wav-list".into(),
        )?;
        let key = "take-1000-aa12";
        let rec = Recorder::prepare_session(desk.take_dir(key)?, false, true, Actor::Solo, true)?;
        let session = desk.mode.lock().session()?.live.clone();
        {
            let mut live = session.lock();
            for i in 0..2 {
                let id = Id([i as u8 + 1; 32]);
                let length = RATE as usize * 5;
                live.mix.clips[i] = Some(Arc::new(Clip::new(id, vec![[0.12; 2]; length])));
                live.mix.board.decks[i] = Deck {
                    id,
                    length,
                    playing: true,
                    fader: if i == 0 { 1. } else { 0. },
                    ..Default::default()
                };
            }
            live.armed = Some(rec);
            for _ in 0..20 {
                live.render(&mut [Output::default(); BLOCK]);
            }
        }
        assert_eq!(desk.finish()?.as_deref(), Some(key));
        let result = desk.dispatch(json!({"cmd":"recordings","action":"passages","key":key}))?;
        assert_eq!(result["info"]["replay"], false);
        assert_eq!(result["passages"].as_array().unwrap().len(), 1);
        let row = &result["passages"][0];
        assert_eq!(row["id"], json!(Id([1; 32])));
        assert_eq!(row["end"], result["info"]["frames"]);
        assert!(row["bars"].as_f64().unwrap() > 0.);
        Ok(())
    }
    #[test]
    fn end_set_keeps_the_next_master_block_and_rejects_stale_confirmation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let desk = Desk::new(
            dir.path().join("Data"),
            dir.path().to_owned(),
            "set-roll".into(),
        )?;
        desk.audio.status.lock().running = true;
        let key = "take-1001-abcd";
        let session = desk.mode.lock().session()?.live.clone();
        {
            let mut live = session.lock();
            let id = Id([4; 32]);
            let length = RATE as usize * 120;
            live.mix.clips[0] = Some(Arc::new(Clip::new(id, vec![[0.12; 2]; length])));
            live.mix.board.decks[0] = Deck {
                id,
                length,
                playing: true,
                fader: 1.,
                ..Default::default()
            };
        }
        let folder = record(&desk, key, true)?;
        let origin = session.lock().recorder.as_ref().unwrap().origin;
        let req =
            json!({"cmd":"stop","finishSet":true,"key":key,"arm":true,"replay":true,"wav":false});
        let result = desk.dispatch(req.clone())?;
        assert_eq!(result["saved"], key);
        assert!(result["problem"].is_null(), "{result}");
        let took = History::open(&folder)?.info.frames;
        {
            let mut live = session.lock();
            live.render(&mut [Output::default(); BLOCK]);
            let active = live.recorder.as_ref().expect("a new session");
            assert_ne!(active.root, folder);
            assert_eq!(active.origin, origin + took);
            assert!(active.accepted_frames() >= BLOCK as u64);
            assert!(live.mix.board.decks[0].playing);
        }
        assert!(desk.dispatch(req).is_err());
        assert!(session.lock().recorder.is_some());
        desk.finish()?;
        Ok(())
    }
    #[test]
    fn changing_rooms_saves_an_open_recording_and_carries_on() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let desk = Desk::new(
            dir.path().join("Data"),
            dir.path().to_owned(),
            "room-recording".into(),
        )?;
        let steps = [
            (true, json!({"cmd": "host"})),
            (false, json!({"cmd": "offline", "endShared": true})),
            (true, json!({"cmd": "offline"})),
        ];
        for (i, (automatic, step)) in steps.into_iter().enumerate() {
            let folder = record(&desk, &format!("take-100{i}-aaaa"), automatic)?;
            desk.dispatch(step)?;
            assert!(folder.join("take.json").is_file(), "step {i} saved");
            assert!(desk.mode.lock().session()?.live.lock().recorder.is_none());
        }
        // Playing music is still never cut without a choice.
        record(&desk, "take-1009-aaaa", true)?;
        let live = desk.mode.lock().session()?.live.clone();
        {
            // The output renders meanwhile, and stops a deck without audio.
            let mut live = live.lock();
            let (id, n) = (Id([3; 32]), 60 * RATE as usize);
            live.mix.clips[0] = Some(Arc::new(Clip::new(id, vec![[0.2; 2]; n])));
            live.mix.board.decks[0] = Deck {
                id,
                length: n,
                playing: true,
                ..Default::default()
            };
        }
        let error = desk.dispatch(json!({"cmd": "offline"})).unwrap_err();
        assert!(error.to_string().starts_with("Stop the decks first"));
        assert!(live.lock().recorder.is_some());
        Ok(())
    }
    #[test]
    fn an_open_recording_keeps_its_folder_when_the_next_one_changes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let desk = Desk::new(
            dir.path().join("Data"),
            dir.path().to_owned(),
            "folder-change".into(),
        )?;
        *desk.recordings.saved.lock() = Saved::default().choosing(Some(dir.path().join("Old")));
        let key = "take-1000-aaaa";
        fs::create_dir_all(&desk.root)?;
        fs::create_dir_all(desk.take_folder())?;
        let folder = record(&desk, key, true)?;
        desk.dispatch(json!({"cmd": "recordings", "action": "default"}))?;
        // Space is read where the open recording is written, not in the new folder.
        let place = |p: &Path, free| desk.recordings.place(p, free);
        place(&desk.take_folder(), 0);
        place(folder.parent().unwrap(), 2 * AUTO_RESERVE);
        let mut view = json!({"record": [0, true, false, false, 0]});
        desk.recordings_view(&mut view);
        assert_eq!(view["recordings"]["active"], key);
        assert_eq!(view["recordings"]["free"], 0);
        assert_eq!(view["recordings"]["active_free"], 2 * AUTO_RESERVE);
        assert!(desk.mode.lock().session()?.live.lock().recorder.is_some());
        assert_eq!(desk.finish()?.as_deref(), Some(key));
        assert!(folder.join("take.json").is_file());
        Ok(())
    }
    #[test]
    fn an_input_finishes_an_automatic_replay_and_asks_about_yours() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let desk = Desk::new(
            dir.path().join("Data"),
            dir.path().to_owned(),
            "input-recording".into(),
        )?;
        let device = desk.audio.inspect(desk.audio.drivers()?.remove(0))?;
        let connect = |master: usize| {
            desk.dispatch(json!({"cmd": "audio", "choice": {
                "main": "", "phones": "", "pair": 0,
                "asio": {"device": device, "frames": device.preferred, "master": master,
                    "phones": null, "booth": null, "channels": [null, null, null, null], "mic": 0},
            }}))
            .map_err(|e| e.to_string())
        };
        let recording = || {
            desk.mode
                .lock()
                .session()
                .unwrap()
                .live
                .lock()
                .recorder
                .is_some()
        };
        record(&desk, "take-1000-aaaa", false)?;
        let error = connect(0).unwrap_err();
        assert!(error.starts_with("Finish your recording first"), "{error}");
        assert!(recording());
        desk.finish()?;
        let folder = record(&desk, "take-1001-aaaa", true)?;
        // The outputs did not change, so the set is not split either.
        connect(99).unwrap_err();
        assert!(recording() && !folder.join("take.json").exists());
        connect(0).unwrap();
        assert!(!recording() && folder.join("take.json").is_file());
        Ok(())
    }
    #[test]
    fn a_refused_review_keeps_recording_and_an_opened_one_saves_it() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let desk = Desk::new(
            dir.path().join("Data"),
            dir.path().to_owned(),
            "review-recording".into(),
        )?;
        let old = "take-1000-aaaa";
        record(&desk, old, true)?;
        desk.finish()?;
        let current = "take-1001-aaaa";
        let folder = record(&desk, current, false)?;
        let live = desk.mode.lock().session()?.live.clone();
        let review = |key: &str, consent: Value| {
            desk.dispatch(json!({"cmd": "review", "key": key, "consent": consent}))
                .map_err(|e| e.to_string())
        };
        let agreed = || {
            let decks = live.lock().mix.board.decks.map(|d| (d.id, d.rev, d.starts));
            json!({"shared": false, "decks": decks})
        };
        let going = || live.lock().recorder.is_some() && !folder.join("take.json").exists();
        // One the DJ started needs their answer.
        let error = review(old, Value::Null).unwrap_err();
        assert!(error.starts_with("Finish your recording first"), "{error}");
        // A missing recording or a deck that changed while asking.
        desk.audio.status.lock().choice.microphone = "Mic".into();
        desk.audio.local.lock().mic = 1;
        review("take-9999-aaaa", agreed()).unwrap_err();
        let before = agreed();
        live.lock().mix.board.decks[0].starts += 1;
        assert!(review(old, before).unwrap_err().contains("decks changed"));
        assert!(going(), "a refused review keeps the recording");
        assert_eq!(desk.audio.local.lock().mic, 1, "and the microphone");

        review(old, agreed()).unwrap();
        assert_eq!(desk.audio.local.lock().mic, 0);
        assert!(live.lock().recorder.is_none() && folder.join("take.json").is_file());
        // The current recording is finished first, then opened whole.
        desk.dispatch(json!({"cmd": "offline"}))?;
        let key = "take-1002-aaaa";
        let folder = record(&desk, key, false)?;
        assert_eq!(review(key, Value::Null).unwrap()["name"], key);
        assert!(folder.join("take.json").is_file());
        Ok(())
    }
    #[test]
    fn a_copy_never_takes_the_space_a_recording_needs() {
        for bytes in [0, 1, 700 << 20, 4 << 30] {
            for automatic in [false, true] {
                let least = bytes + reserve(automatic) + START_BYTES;
                assert!(!leaves_room(Some(least - 1), bytes));
            }
            let enough = bytes + AUTO_RESERVE + START_BYTES;
            assert!(leaves_room(Some(enough), bytes));
        }
        // Three hours of music with 7 GB free fit, by either start.
        let set = 3 * 3600 * (384_000 + 40_000);
        for automatic in [false, true] {
            assert!((7 << 30) - set > reserve(automatic));
        }
    }
    #[test]
    fn quiet_ends_an_automatic_recording_with_the_next_one_waiting() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let desk = Desk::new(
            dir.path().join("Data"),
            dir.path().to_owned(),
            "quiet-recording".into(),
        )?;
        desk.take_warning();
        fs::create_dir_all(desk.take_folder())?;
        let place = |free| {
            let now = Instant::now() + Duration::from_secs(600);
            let folder = desk.take_folder();
            desk.recordings
                .free
                .lock()
                .insert(folder, (now, Some(free)));
        };
        place(100 * AUTO_RESERVE);
        let live = desk.mode.lock().session()?.live.clone();
        let silence = |minutes: u64| {
            for _ in 0..minutes * 6000 {
                let mut live = live.lock();
                live.render(&mut [Output::default(); BLOCK]);
                while live
                    .recorder
                    .as_ref()
                    .is_some_and(|r| r.backlog() > 480_000)
                {
                    thread::yield_now();
                }
            }
        };
        let folder = record(&desk, "take-1000-aaaa", true)?;
        silence(4);
        desk.watch_recording();
        assert!(live.lock().recorder.is_some());
        silence(1);
        // While the next one can't be prepared, this one stays open.
        let online = |on| -> Result<()> {
            desk.mode.lock().session()?.status.lock().online = on;
            Ok(())
        };
        online(false)?;
        desk.watch_recording();
        assert!(live.lock().recorder.is_some() && live.lock().armed.is_none());
        online(true)?;
        desk.watch_recording();
        assert!(live.lock().recorder.is_none());
        assert!(live.lock().armed.is_some(), "the next one waits");
        let info: Info = serde_json::from_slice(&fs::read(folder.join("take.json"))?)?;
        assert!(info.frames < 11 * RATE as u64, "{info:?}");
        assert_eq!(History::open(&folder)?.info.frames, info.frames);
        assert_eq!(desk.take_warning(), "");

        // One started by hand goes on, and says so once.
        record(&desk, "take-1001-aaaa", false)?;
        silence(11);
        desk.watch_recording();
        assert_eq!(
            desk.take_warning(),
            "Nothing has played for 10 minutes. Still recording."
        );
        // Space runs short, then out, with no window asking.
        place(HAND_RESERVE + 100 * 60 * 15_000);
        desk.watch_recording();
        let text = desk.take_warning();
        assert!(
            text.as_str().unwrap().starts_with("About 2 hours"),
            "{text}"
        );
        desk.watch_recording();
        assert_eq!(desk.take_warning(), "");
        assert!(live.lock().recorder.is_some());
        // The last hour belongs to the footer's warning line.
        assert_eq!(
            space_left(HAND_RESERVE + 59 * 60 * 15_000, false, true, false),
            None
        );
        place(HAND_RESERVE - 1);
        desk.watch_recording();
        assert!(live.lock().recorder.is_none());
        let stopped = || desk.recordings.stopped.lock().clone().unwrap_or_default();
        let until = Instant::now() + Duration::from_secs(10);
        while !stopped().contains("almost full") {
            assert!(Instant::now() < until, "{}", stopped());
            thread::sleep(Duration::from_millis(20));
        }
        assert!(desk.take_dir("take-1001-aaaa")?.join("take.json").is_file());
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

    fn check_incomplete_listing(dir: &Path, frames: u64, fixed: &[u8]) -> Result<()> {
        // The list and Clip use the same read-only view. A live folder
        // without a completion or failure marker must stay hidden.
        assert!(listed(dir).is_err());
        fs::write(
            dir.join("incomplete.json"),
            serde_json::to_vec(&json!({"written_frames": frames, "reason": "Disk full"}))?,
        )?;
        let row = listed(dir)?;
        assert!(row.wav && !row.replay && row.actor.is_none());
        assert_eq!(row.incomplete.as_deref(), Some("Disk full"));
        assert_eq!(row.frames, frames);
        assert!(!dir.join("take.json").exists());
        assert_eq!(fs::read(dir.join("master.wav"))?, fixed);
        // Silence it had not saved yet is left out, not refused.
        fs::write(
            dir.join("incomplete.json"),
            serde_json::to_vec(&json!({"written_frames": frames + 9000, "reason": "Disk full"}))?,
        )?;
        let row = listed(dir)?;
        assert!(row.wav && row.frames == frames);
        fs::remove_file(dir.join("master.wav"))?;
        let row = listed(dir)?;
        assert!(!row.wav && !row.replay);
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
        assert!(text.starts_with("Recording stopped. There is not enough space"));
        assert!(text.contains("Saved up to 0:03: ") && text.ends_with("master.wav"));
        let fixed = fs::read(dir.path().join("master.wav"))?;
        assert_eq!(fixed.len() as u64, 44 + frames * 8);
        assert_eq!(&fixed[4..8], &(36 + frames as u32 * 8).to_le_bytes());
        assert_eq!(&fixed[40..44], &(frames as u32 * 8).to_le_bytes());
        check_incomplete_listing(dir.path(), frames, &fixed)?;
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
