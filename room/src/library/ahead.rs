//! Speculative local reads never register songs or satisfy room transfers.
//! Only a real load on the decoder worker can promote a prepared edit.
use super::*;
use std::{
    path::PathBuf,
    time::{Duration, SystemTime},
};

const TOTAL: usize = 90_000_000; // original cache budget in stereo frames
/// The longest track to read ahead, where memory for a longer one is not sure.
pub const MAX_AHEAD: usize = 10 * 60 * RATE as usize;

#[derive(PartialEq, Eq)]
struct FileState {
    path: PathBuf,
    bytes: u64,
    modified: SystemTime,
}
impl FileState {
    fn read(path: &Path) -> Result<Self> {
        let file = path.metadata()?;
        Ok(Self {
            path: path.to_owned(),
            bytes: file.len(),
            modified: file.modified()?,
        })
    }
}
struct Ready {
    stamp: FileState,
    clip: Arc<Clip>,
}
impl Ready {
    fn long(&self) -> bool {
        self.clip.frames() > MAX_AHEAD
    }
}
#[derive(Default)]
pub(super) struct Cache {
    played: VecDeque<Arc<Clip>>,
    ahead: VecDeque<Ready>,
}

impl Cache {
    // One long mix read ahead has room of its own. The tracks beside it
    // neither push it out nor are read for nothing.
    fn frames(&self) -> usize {
        let ahead = self.ahead.iter().filter(|r| !r.long()).map(|r| &r.clip);
        self.played.iter().chain(ahead).map(|x| x.frames()).sum()
    }
    /// `plan` is what this request reads, the likeliest first.
    fn stage(&mut self, ready: Ready, plan: &[Id]) {
        let id = ready.clip.id;
        self.ahead.retain(|x| {
            x.clip.id != id && (!x.long() || !ready.long() && plan.contains(&x.clip.id))
        });
        self.ahead.push_front(ready);
        // Only evict unreferenced edits outside the most recent deck loads.
        while self.frames() > TOTAL && self.played.len() > DECKS {
            let Some(pos) = self
                .played
                .iter()
                .rposition(|c| Arc::strong_count(c) == 1)
                .filter(|i| *i >= DECKS)
            else {
                break;
            };
            self.played.remove(pos);
        }
        loop {
            let crowded = self.ahead.len() > 3;
            let short = self.ahead.iter().filter(|r| !r.long()).count();
            if !crowded && (short <= 1 || self.frames() <= TOTAL) {
                break;
            }
            let rank = |r: &Ready| plan.iter().position(|id| *id == r.clip.id);
            let last = (0..self.ahead.len())
                .filter(|&i| crowded || !self.ahead[i].long())
                .max_by_key(|&i| (rank(&self.ahead[i]).unwrap_or(plan.len()), i));
            self.ahead.remove(last.unwrap());
        }
    }
}

impl Library {
    // This path is also used by the realtime control thread. No disk or
    // decoding gate here, even if the same file is currently being warmed.
    pub fn cached(&self, id: Id) -> Option<Arc<Clip>> {
        let played = self
            .cache
            .lock()
            .played
            .iter()
            .find(|c| c.id == id)
            .cloned();
        played.or_else(|| self.borrowed_clip(id))
    }
    pub fn remember(&self, c: Arc<Clip>) {
        let mut cache = self.cache.lock();
        cache.played.retain(|x| x.id != c.id);
        cache.ahead.retain(|x| x.clip.id != c.id);
        cache.played.push_front(c);
        while cache.played.len() > 6 {
            cache.played.pop_back();
        }
        while cache.frames() > TOTAL {
            if let Some(i) = cache.ahead.iter().rposition(|r| !r.long()) {
                cache.ahead.remove(i);
            } else if cache.played.len() <= 1 {
                break;
            } else {
                cache.played.pop_back();
            }
        }
    }
    /// Drop every cached clip no deck holds. A tab keeps only what plays.
    pub fn release(&self) {
        let mut cache = self.cache.lock();
        cache.played.retain(|c| Arc::strong_count(c) > 1);
        cache.ahead.clear();
    }
    // Only decoders for the same SHA wait for one another. If a foreground
    // job joins a speculative decode, keep it alive through pointer leave.
    fn gate(&self, id: Id) -> Arc<Mutex<()>> {
        let mut map = self.decoding.lock();
        map.retain(|_, weak| weak.strong_count() != 0);
        if let Some(gate) = map.get(&id).and_then(Weak::upgrade) {
            return gate;
        }
        let gate = Arc::new(Mutex::new(()));
        map.insert(id, Arc::downgrade(&gate));
        gate
    }
    pub fn preload_while(
        &self,
        entry: &Entry,
        longest: usize,
        plan: &[Id],
        current: &dyn Fn() -> bool,
    ) -> Result<()> {
        self.prepare(entry, Some((longest, plan)), current)
            .map(drop)
    }

    fn prepared_or_decode(
        &self,
        entry: &Entry,
        speculative: Option<usize>,
        current: &dyn Fn() -> bool,
    ) -> Result<(Arc<Clip>, Option<FileState>)> {
        let staged = {
            let mut cache = self.cache.lock();
            cache
                .ahead
                .iter()
                .position(|r| r.clip.id == entry.id)
                .and_then(|i| cache.ahead.remove(i))
        };
        let stamp = if speculative.is_some() || staged.is_some() {
            Some(FileState::read(&entry.path)?)
        } else {
            None
        };
        let clip = if let Some(r) = staged.filter(|r| Some(&r.stamp) == stamp.as_ref()) {
            r.clip
        } else {
            let clip = match speculative {
                Some(longest) => decode_bounded_while(entry, longest, current)?,
                None => decode_deck(entry, current)?,
            };
            if let Some(before) = &stamp {
                ensure!(
                    FileState::read(&entry.path)? == *before,
                    "The track changed during preparation"
                );
            }
            clip
        };
        Ok((clip, stamp))
    }

    pub(super) fn prepare(
        &self,
        entry: &Entry,
        ahead: Option<(usize, &[Id])>,
        current: &dyn Fn() -> bool,
    ) -> Result<Arc<Clip>> {
        ensure!(current(), "Selection changed");
        let id = entry.id;
        // Whatever put the clip in the cache may not have measured it.
        let cached = || {
            self.cached(id).inspect(|c| {
                c.find_loudness(entry.loudness());
                if entry.takes_grid() {
                    self.measure(c);
                }
            })
        };
        if let Some(c) = cached() {
            return Ok(c);
        }
        let gate = self.gate(id);
        let _decode = loop {
            ensure!(current(), "Selection changed");
            if let Some(guard) = gate.try_lock_for(Duration::from_millis(8)) {
                break guard;
            }
        };
        ensure!(current(), "Selection changed");
        if let Some(c) = cached() {
            return Ok(c);
        }
        let needed = || current() || Arc::strong_count(&gate) > 1;
        let (clip, stamp) = self.prepared_or_decode(entry, ahead.map(|a| a.0), &needed)?;
        ensure!(needed(), "Selection changed");
        clip.find_loudness(entry.loudness());
        if entry.takes_grid() {
            self.measure(&clip);
            ensure!(needed(), "Selection changed");
        }
        if let Some((_, plan)) = ahead {
            self.cache.lock().stage(
                Ready {
                    stamp: stamp.context("Missing preload stamp")?,
                    clip: clip.clone(),
                },
                plan,
            );
        } else {
            self.remember(clip.clone());
        }
        ensure!(current(), "Selection changed");
        Ok(clip)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, thread, time::Instant};
    fn make_song(path: &Path, n: u32) -> Result<Entry> {
        let mut w = hound::WavWriter::create(
            path,
            hound::WavSpec {
                channels: 2,
                sample_rate: RATE,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )?;
        demo::synth(0, n as usize, |sample| {
            w.write_sample(sample[0])?;
            w.write_sample(sample[1])?;
            Ok(())
        })?;
        w.finalize()?;
        let mut entry = scan(path)?;
        entry.tagged = true;
        Ok(entry)
    }
    #[test]
    fn a_clip_nobody_measured_gets_its_grid_on_the_way_to_a_deck() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let song = make_song(&dir.path().join("song.wav"), 40 * RATE)?;
        let lib = Library::default();
        lib.entries.write().insert(song.id, song.clone());
        // As the sampler leaves it.
        lib.remember(decode_while(&song, &|| true)?);
        assert!(lib.first_grid(song.id).is_none());
        assert!(lib.match_gain(&lib.cached(song.id).unwrap()).is_none());
        let clip = lib.load(song.id)?;
        assert!(lib.match_gain(&clip).is_some());
        let found = lib.first_grid(song.id).unwrap();
        assert_eq!(found.bpm, 174.);
        // One that still arrives from another computer has its whole waveform.
        let clip = lib.cached(song.id).unwrap();
        let lib = Library::default();
        lib.entries.write().insert(song.id, song.clone());
        let part = |bins: usize| Clip::paged(song.id, clip.frames(), clip.peaks[..bins].to_vec());
        assert!(lib.measure(&part(8192)?).is_none());
        lib.measure(&part(clip.peaks.len())?);
        assert_eq!(lib.first_grid(song.id), Some(found));
        Ok(())
    }

    #[test]
    fn analysis_limits_apply_to_new_results_without_reinterpreting_cached_grids() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut song = make_song(&dir.path().join("measured.wav"), RATE)?;
        let lib = Library::default();
        let id = song.id;
        song.marks.bpm = 87.;
        lib.entries.write().insert(id, song);
        let result = rhythm::Analysis {
            bpm: 174.,
            grid: 960,
            recommended: true,
            pulse: 1.,
            downbeat: 1.,
            cues: vec![],
            odd: true,
            three_two: None,
        };
        lib.measured(id, Some(result.clone()));
        let fast = lib.first_grid(id).unwrap();
        assert_eq!((fast.bpm, fast.grid), (174., 960.));
        lib.set_analysis_bpm(serde_json::from_str(r#"{"min":null,"max":120}"#)?);
        assert_eq!(lib.first_grid(id), Some(fast));
        lib.measured(id, Some(result));
        let slow = lib.first_grid(id).unwrap();
        assert_eq!(slow.bpm, 87.);
        assert!((slow.grid - fast.grid - 4. * beat(174.)).abs() < 0.01);
        // Once a real grid has arrived, the suggestion can no longer displace it.
        lib.entries.write().get_mut(&id).unwrap().has_grid = true;
        assert!(lib.first_grid(id).is_none());
        Ok(())
    }

    #[test]
    fn background_is_private_and_rechecks_the_file_before_promotion() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("light.wav");
        let entry = make_song(&path, 24000)?;
        let lib = Library::default();
        lib.preload_while(&entry, MAX_AHEAD, &[], &|| true)?;
        let prepared = lib.cache.lock().ahead[0].clip.clone();
        assert!(lib.cached(entry.id).is_none() && lib.list().is_empty());
        assert!(lib.load(entry.id).is_err());
        lib.entries.write().insert(entry.id, entry.clone());
        let requested = lib.load(entry.id)?;
        assert!(Arc::ptr_eq(&prepared, &requested));
        assert!(lib.cache.lock().ahead.is_empty());
        let another = Library::default();
        another.entries.write().insert(entry.id, entry.clone());
        another.preload_while(&entry, MAX_AHEAD, &[], &|| true)?;
        let changed = make_song(&path, 27000)?;
        assert_ne!(entry.id, changed.id);
        assert!(
            another
                .load(entry.id)
                .unwrap_err()
                .to_string()
                .contains("changed")
        );
        assert!(another.cached(entry.id).is_none());
        Ok(())
    }
    #[test]
    fn a_long_mix_read_ahead_stays_until_the_deck_takes_it() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("mix.wav");
        std::fs::write(&path, [])?;
        let ready = |n: u8, minutes: usize| -> Result<Ready> {
            let clip = Clip::paged(Id([n; 32]), minutes * 60 * RATE as usize, vec![])?;
            Ok(Ready {
                stamp: FileState::read(&path)?,
                clip: Arc::new(clip),
            })
        };
        let mut cache = Cache::default();
        let kept =
            |cache: &Cache| -> Vec<_> { cache.ahead.iter().map(|r| r.clip.id.0[0]).collect() };
        let plan = |ids: &[u8]| -> Vec<_> { ids.iter().map(|n| Id([*n; 32])).collect() };
        cache.stage(ready(1, 60)?, &plan(&[1]));
        // The pointer rests on other rows while the mix is selected.
        for n in [2, 3, 4, 5] {
            cache.stage(ready(n, 9)?, &plan(&[n, 1, 6]));
            assert!(kept(&cache).contains(&1) && kept(&cache)[0] == n);
        }
        // A neighbour comes after both, and a load needs room too.
        cache.stage(ready(6, 9)?, &plan(&[5, 1, 6]));
        assert_eq!(kept(&cache), [6, 5, 1]);
        for _ in 0..DECKS {
            cache.played.push_front(ready(7, 9)?.clip);
        }
        cache.stage(ready(8, 9)?, &plan(&[8, 1, 9]));
        assert_eq!(kept(&cache), [8, 1]);
        // One long mix at a time, and only while it is wanted.
        cache.stage(ready(9, 60)?, &plan(&[9, 1]));
        assert_eq!(kept(&cache), [9, 8]);
        cache.stage(ready(2, 9)?, &plan(&[2, 3]));
        assert_eq!(kept(&cache), [2]);
        Ok(())
    }
    #[test]
    fn interrupted_audio_is_never_a_shorter_edit() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let entry = make_song(&dir.path().join("no.wav"), 24000)?;
        let lib = Library::default();
        let calls = std::cell::Cell::new(0);
        assert!(
            lib.preload_while(&entry, MAX_AHEAD, &[], &|| {
                calls.set(calls.get() + 1);
                calls.get() < 6
            })
            .is_err()
        );
        assert!(lib.cache.lock().ahead.is_empty());
        assert!(decode_bounded_while(&entry, 12000, &|| true).is_err());
        assert_eq!(
            decode_bounded_while(&entry, 24000, &|| true)?.frames(),
            24000
        );
        Ok(())
    }
    #[test]
    fn foreground_joins_a_live_read_when_pointer_leaves() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let entry = make_song(&dir.path().join("echo.wav"), 24000)?;
        let id = entry.id;
        let lib = Library::default();
        lib.entries.write().insert(id, entry.clone());
        let (started, rx) = mpsc::channel();
        let (resume, go) = mpsc::channel();
        let background = lib.clone();
        let pending = thread::spawn(move || {
            let count = std::cell::Cell::new(0);
            background.preload_while(&entry, MAX_AHEAD, &[], &|| {
                let n = count.get() + 1;
                count.set(n);
                if n == 5 {
                    started.send(()).unwrap();
                    go.recv_timeout(Duration::from_secs(4)).unwrap();
                }
                n < 5
            })
        });
        rx.recv_timeout(Duration::from_secs(4))?;
        let foreground = lib.clone();
        let loading = thread::spawn(move || foreground.load(id));
        let limit = Instant::now() + Duration::from_secs(3);
        while lib.decoding.lock()[&id].strong_count() < 2 {
            assert!(Instant::now() < limit);
            thread::yield_now();
        }
        resume.send(())?;
        assert!(pending.join().unwrap().is_err());
        let ready = loading.join().unwrap()?;
        assert_eq!(ready.frames(), 24000);
        assert!(Arc::ptr_eq(&lib.cached(id).unwrap(), &ready));
        Ok(())
    }

    #[test]
    #[ignore = "Use a generated full-length file for release load timings"]
    fn time_solo_load() -> Result<()> {
        let path = std::env::var("SELECTA_DESKTOP_LOAD_FIXTURE")?;
        let mut entry = scan(Path::new(&path))?;
        entry.tagged = true;
        let t = Instant::now();
        let lib = Library::default();
        lib.entries.write().insert(entry.id, entry.clone());
        let cold = lib.load(entry.id)?;
        let cold_ms = t.elapsed().as_secs_f64() * 1000.;
        let preload = Library::default();
        preload.entries.write().insert(entry.id, entry.clone());
        let t = Instant::now();
        preload.preload_while(&entry, MAX_AHEAD, &[], &|| true)?;
        let ahead_ms = t.elapsed().as_secs_f64() * 1000.;
        let t = Instant::now();
        let warm = preload.load(entry.id)?;
        let warm_ms = t.elapsed().as_secs_f64() * 1000.;
        let t = Instant::now();
        let repeat = preload.load(entry.id)?;
        let again_ms = t.elapsed().as_secs_f64() * 1000.;
        assert!(Arc::ptr_eq(&warm, &repeat));
        assert_eq!(cold.data, warm.data);
        assert_eq!(cold.peaks, warm.peaks);
        println!(
            "{} frames, decoded {:.2} ms, background {:.2} ms, promoted {:.3} ms, repeat {:.3} ms, identical stereo samples and peaks",
            warm.frames(),
            cold_ms,
            ahead_ms,
            warm_ms,
            again_ms
        );
        Ok(())
    }
}
