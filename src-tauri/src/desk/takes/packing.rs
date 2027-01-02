//! Make finished recordings smaller, one at a time, while Selecta has nothing
//! else to do. Playing anything, recording, a room or an output to OBS or a
//! stream holds it where it is.
use crate::desk::*;
use selecta_engine::take::pack::{pack, unpacked};
use std::{
    collections::HashSet,
    path::PathBuf,
    sync::Weak,
    thread,
    time::{Duration, Instant},
};

/// Nothing may have happened for this long.
const SETTLED: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(in crate::desk) struct Packing {
    /// All that the packer reads. Behind everything else, it could hold a lock
    /// for long.
    free: AtomicBool,
    since: Mutex<Option<Instant>>,
}

impl Desk {
    fn at_rest(&self) -> bool {
        if self.direct.lock().is_some() || self.audio.armed() {
            return false;
        }
        let mode = self.mode.lock();
        let Mode::Active(s) = &*mode else {
            return false;
        };
        let solo = {
            let status = s.status.lock();
            status.role == Actor::Solo && status.group.is_none()
        };
        solo && s.live.lock().idle_for_clip()
    }
    /// Twice a second: may the packer go on?
    pub(crate) fn watch_packing(&self) {
        let mut since = self.packing.since.lock();
        if self.at_rest() {
            let since = *since.get_or_insert_with(Instant::now);
            let settled = since.elapsed() >= SETTLED;
            self.packing.free.store(settled, Ordering::Relaxed);
        } else {
            *since = None;
            self.packing.free.store(false, Ordering::Relaxed);
        }
    }
    /// The newest first. A drive that is away has none, and is asked again.
    /// What an earlier version recorded stays as it is.
    fn next_to_pack(&self, failed: &HashSet<PathBuf>) -> Option<PathBuf> {
        let found = self.take_dirs().ok()?;
        found.into_values().rev().find(|dir| {
            !failed.contains(dir)
                && takes::listed(dir).is_ok_and(|t| t.version >= Some(COMPRESSED))
                && unpacked(dir)
                    .is_some_and(|bytes| takes::leaves_room(takes::free_bytes(dir), bytes))
        })
    }
}

/// One recording. False when there was none, or it has to wait.
fn turn(weak: &Weak<Desk>, failed: &mut HashSet<PathBuf>) -> bool {
    let Some((dir, state)) = weak.upgrade().and_then(|desk| {
        let free = desk.packing.free.load(Ordering::Relaxed);
        let dir = free.then(|| desk.next_to_pack(failed)).flatten()?;
        Some((dir, desk.packing.clone()))
    }) else {
        return false;
    };
    let stopped = AtomicBool::new(false);
    let go = || {
        while !state.free.load(Ordering::Relaxed) {
            // What is written so far must not take the space of a recording.
            if weak.strong_count() == 0 || !takes::leaves_room(takes::free_bytes(&dir), 0) {
                stopped.store(true, Ordering::Relaxed);
                return false;
            }
            thread::sleep(Duration::from_millis(250));
        }
        true
    };
    let result = selecta_room::scheduler::behind(|| pack(&dir, &go));
    if let Err(e) = result {
        if stopped.into_inner() {
            return false;
        }
        crate::logs::line(&format!("a recording stays as it is. {e:#}"));
        failed.insert(dir.clone());
    }
    true
}

/// The packer's thread, for as long as the desk is there.
pub(crate) fn run(weak: Weak<Desk>) {
    let mut failed = HashSet::new();
    while weak.strong_count() > 0 {
        let more = turn(&weak, &mut failed);
        thread::sleep(Duration::from_secs(if more { 1 } else { 15 }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desk::takes::tests::record;

    /// `old` leaves text files, like an earlier version.
    fn take(desk: &Desk, key: &str, old: bool) -> Result<PathBuf> {
        let dir = desk.take_dir(key)?;
        let (id, n) = (Id([3; 32]), 2 * RATE as usize);
        let audio = (0..n).map(|i| [(i as f32 * 0.01).sin() * 0.3; 2]);
        let mut live = Live::default();
        live.mix.clips[0] = Some(Arc::new(Clip::new(id, audio.collect())));
        live.mix.board.decks[0] = Deck {
            id,
            length: n,
            playing: true,
            fader: 1.,
            rev: 1,
            ..Default::default()
        };
        let rec = Recorder::start(dir.clone(), true, true, Actor::Solo, &live.mix)?;
        live.recorder = Some(rec);
        for _ in 0..150 {
            live.render(&mut [Output::default(); BLOCK]);
        }
        live.recorder.take().unwrap().close()?;
        if !old {
            return Ok(dir);
        }
        let mut info: Value = serde_json::from_slice(&fs::read(dir.join("take.json"))?)?;
        info["version"] = json!(COMPRESSED - 1);
        fs::write(dir.join("take.json"), info.to_string())?;
        for name in ["moves.jsonl", "levels.jsonl", "display.jsonl"] {
            let text = std::io::read_to_string(open_log(&dir, name, u64::MAX)?)?;
            fs::write(dir.join(name), text)?;
            fs::remove_file(dir.join(format!("{name}.gz")))?;
        }
        Ok(dir)
    }

    #[test]
    fn recordings_are_packed_only_at_rest_and_open_everywhere_after() -> Result<()> {
        let base = tempfile::tempdir()?;
        let desk = Desk::new(
            base.path().join("Data"),
            base.path().to_owned(),
            "pack".into(),
        )?;
        let key = "take-1000-aaaa";
        let dir = take(&desk, key, false)?;
        let old = take(&desk, "take-1002-aaaa", true)?;
        let files = || -> Result<Vec<(PathBuf, Vec<u8>)>> {
            let mut all = vec![];
            for f in fs::read_dir(&old)? {
                let path = f?.path();
                all.push((path.clone(), fs::read(path)?));
            }
            Ok(all)
        };
        let untouched = files()?;
        let wav = fs::read(dir.join("master.wav"))?;
        let row = || -> Result<Value> {
            let rows = desk.takes()?;
            let rows = rows.as_array().unwrap();
            Ok(rows.iter().find(|r| r["name"] == key).unwrap().clone())
        };
        let before = row()?["info"].clone();
        let big = row()?["bytes"].as_u64();
        let weak = Arc::downgrade(&desk);
        let mut failed = HashSet::new();
        let long_ago = || Instant::now().checked_sub(SETTLED * 2);

        // Not yet quiet for long enough.
        desk.watch_packing();
        assert!(!turn(&weak, &mut failed));
        // Nor while a recording is open.
        let open = record(&desk, "take-1001-aaaa", false)?;
        *desk.packing.since.lock() = long_ago();
        desk.watch_packing();
        assert!(!turn(&weak, &mut failed));
        desk.finish()?;
        assert!(dir.join("master.wav").is_file());

        // Reviewing it holds the files as they are.
        desk.dispatch(json!({"cmd":"review","key":key}))?;
        *desk.packing.since.lock() = long_ago();
        desk.watch_packing();
        assert!(!turn(&weak, &mut failed));
        desk.dispatch(json!({"cmd":"offline"}))?;

        *desk.packing.since.lock() = long_ago();
        desk.watch_packing();
        assert!(turn(&weak, &mut failed) && failed.is_empty());
        assert!(!dir.join("master.wav").exists() && dir.join("master.flac").is_file());
        // The other one had nothing to pack.
        assert!(open.join("take.json").is_file() && !turn(&weak, &mut failed));
        assert_eq!(row()?["info"], before);
        assert!(row()?["bytes"].as_u64() < big);

        let passages = desk.dispatch(json!({"cmd":"recordings","action":"passages","key":key}))?;
        assert_eq!(passages["name"], key);
        let clip = desk.clip_request("clip_open", &json!({"key":key}))?;
        assert_eq!(clip["frames"], before["frames"]);
        let opened = desk.dispatch(json!({"cmd":"review","key":key,"listen_first":true}))?;
        assert_eq!(opened["master"], true);
        desk.dispatch(json!({"cmd":"review","key":key,"action":"timeline"}))?;
        // A WAV again, for programs that want one.
        let out = desk.save_wav(key)?;
        assert_eq!(fs::read(&out)?, wav);
        assert_eq!(desk.save_wav(key)?, out);
        // An earlier version's recording opens, and nobody asked to change it.
        desk.dispatch(json!({"cmd":"review","key":"take-1002-aaaa"}))?;
        assert_eq!(files()?, untouched);
        Ok(())
    }
}
