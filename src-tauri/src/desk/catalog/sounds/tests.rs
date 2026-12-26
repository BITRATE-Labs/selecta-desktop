use super::*;

const RATE: u32 = 48000;
fn tone(seconds: u32) -> Vec<i16> {
    (0..RATE * seconds)
        .map(|i| ((f64::from(i) * 0.061).sin() * f64::from(i % 24_000) * 0.9) as i16)
        .collect()
}
fn chunk(id: &[u8], body: &[u8], big: bool) -> Vec<u8> {
    let n = body.len() as u32;
    let size = if big {
        n.to_be_bytes()
    } else {
        n.to_le_bytes()
    };
    [id, &size, body, &[0][..body.len() % 2]].concat()
}
fn wav(pcm: &[i16], rate: u32, title: &str) -> Vec<u8> {
    let mut fmt = [1u16, 1].map(u16::to_le_bytes).concat();
    fmt.extend([rate, rate * 2].map(u32::to_le_bytes).concat());
    fmt.extend([2u16, 16].map(u16::to_le_bytes).concat());
    let data: Vec<u8> = pcm.iter().flat_map(|s| s.to_le_bytes()).collect();
    let info = [b"INFO".to_vec(), chunk(b"INAM", title.as_bytes(), false)].concat();
    let body = [
        b"WAVE".to_vec(),
        chunk(b"fmt ", &fmt, false),
        chunk(b"LIST", &info, false),
        chunk(b"data", &data, false),
    ];
    chunk(b"RIFF", &body.concat(), false)
}
fn aiff(pcm: &[i16], title: &str) -> Vec<u8> {
    let mut comm = 1u16.to_be_bytes().to_vec();
    comm.extend((pcm.len() as u32).to_be_bytes());
    comm.extend(16u16.to_be_bytes());
    comm.extend([0x40, 0x0e, 0xbb, 0x80, 0, 0, 0, 0, 0, 0]);
    let mut data = vec![0; 8];
    data.extend(pcm.iter().flat_map(|s| s.to_be_bytes()));
    let body = [
        b"AIFF".to_vec(),
        chunk(b"COMM", &comm, true),
        chunk(b"NAME", title.as_bytes(), true),
        chunk(b"SSND", &data, true),
    ];
    chunk(b"FORM", &body.concat(), true)
}

struct Lab {
    dir: tempfile::TempDir,
    desk: Arc<Desk>,
    listener: Listener,
}
impl Lab {
    fn new() -> Result<Self> {
        let dir = tempfile::tempdir()?;
        fs::create_dir(dir.path().join("Music"))?;
        let desk = Self::open(&dir)?;
        Ok(Self {
            dir,
            desk,
            listener: Listener::default(),
        })
    }
    fn open(dir: &tempfile::TempDir) -> Result<Arc<Desk>> {
        Desk::new(
            dir.path().join("Data"),
            dir.path().into(),
            "playlist-test".into(),
        )
    }
    fn reopen(self) -> Result<Self> {
        let Self { dir, desk, .. } = self;
        drop(desk);
        let desk = Self::open(&dir)?;
        Ok(Self {
            dir,
            desk,
            listener: Listener::default(),
        })
    }
    fn path(&self, name: &str) -> PathBuf {
        self.dir.path().join("Music").join(name)
    }
    fn write(&self, name: &str, bytes: &[u8]) -> Result<()> {
        Ok(fs::write(self.path(name), bytes)?)
    }
    fn import(&self) -> Result<Value> {
        let folder = self.dir.path().join("Music");
        self.desk
            .add_folder(&json!({"path":folder,"nested":true,"lists":false}))
    }
    fn add(&self, name: &str, bytes: &[u8]) -> Result<Id> {
        self.write(name, bytes)?;
        self.import()?;
        Ok(scan(&self.path(name))?.id)
    }
    fn listen(&mut self) {
        while self.listener.turn(&self.desk) {}
    }
    /// A playlist, two cues, a private mark, a Beatport choice and a play.
    fn work(&self, id: Id) -> Result<()> {
        let list = self.desk.library_request(
            "playlist",
            &json!({"action":"create","name":format!("Set {id}"),"id":id}),
        )?;
        assert!(list["created"].is_string());
        self.desk
            .library_request("privacy", &json!({"id":id,"private":true}))?;
        self.desk.change(|data| {
            let cat = &mut data.catalog;
            cat.local_cue(id, 4_800, Some(0), "Intro".into())?;
            cat.local_cue(id, 48_000, None, "Drop".into())?;
            cat.beatport.pinned.insert("501923".into(), Some(id));
            data.links.push(Link {
                ids: [id, Id::default()],
                marks: Default::default(),
            });
            Ok(())
        })?;
        self.play(id)
    }
    fn play(&self, id: Id) -> Result<()> {
        let before = self.desk.plays.totals().get(&id).copied();
        self.desk.plays.tx.send(id)?;
        let end = Instant::now() + Duration::from_secs(10);
        while self.desk.plays.totals().get(&id).copied() == before {
            ensure!(Instant::now() < end, "Play not counted");
            thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    }
    fn cues(&self, id: Id) -> Vec<u64> {
        let data = self.desk.data.lock();
        let notes = data.catalog.local.get(&id);
        notes.map_or(vec![], |n| n.cues.iter().map(|c| c.at).collect())
    }
    fn private(&self, id: Id) -> bool {
        self.desk.data.lock().catalog.protected(id)
    }
    fn lists(&self) -> Vec<Vec<String>> {
        let data = self.desk.data.lock();
        data.catalog
            .playlists
            .iter()
            .map(|l| l.ids.clone())
            .collect()
    }
    fn shown(&self) -> HashSet<Id> {
        let view = self.desk.collection();
        let songs: Vec<Entry> = serde_json::from_value(view["songs"].clone()).unwrap();
        songs.into_iter().map(|e| e.id).collect()
    }
    fn holds_work(&self, id: Id, plays: u64) {
        assert_eq!(self.cues(id), [4_800, 48_000]);
        assert!(self.private(id));
        assert_eq!(self.lists(), [[id.to_string()]]);
        assert_eq!(self.desk.plays.totals()[&id], plays);
        assert_eq!(self.shown(), HashSet::from([id]));
        let data = self.desk.data.lock();
        assert_eq!(data.catalog.beatport.pinned["501923"], Some(id));
        assert!(data.links.iter().any(|l| l.ids[0] == id));
    }
}

#[test]
fn a_retagged_file_keeps_its_work_and_can_go_back() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let first = wav(&pcm, RATE, "Rain");
    let old = lab.add("Artist - Rain.wav", &first)?;
    lab.work(old)?;
    lab.listen();
    let before = fs::read(lab.desk.root.join("collection.json"))?;
    assert!(!lab.desk.root.join(BEFORE).exists());

    lab.write("Artist - Rain.wav", &wav(&pcm, RATE, "Rain (Extended Mix)"))?;
    let report = lab.import()?;
    assert_eq!((&report["kept"], &report["new"]), (&json!(1), &json!(1)));
    let new = scan(&lab.path("Artist - Rain.wav"))?.id;
    assert_ne!(new, old);
    lab.holds_work(new, 1);
    assert_eq!(lab.desk.lib.lookup(new)?.title, "Rain (Extended Mix)");
    // The older version is out of sight, not gone.
    assert_eq!(lab.cues(old), [4_800, 48_000]);
    assert!(lab.desk.lib.lookup(old).is_ok());
    assert_eq!(fs::read(lab.desk.root.join(BEFORE))?, before);

    lab.play(new)?;
    assert_eq!(lab.desk.plays.record.lock().recent[0], (new, 2));
    let mut lab = lab.reopen()?;
    lab.holds_work(new, 2);
    lab.listen();
    assert_eq!(lab.import()?["kept"], Value::Null, "nothing left to move");
    lab.holds_work(new, 2);

    // A new title, then the first file again from a backup.
    lab.desk.change(|data| {
        data.catalog
            .local_cue(new, 96_000, None, "Outro".to_owned())
    })?;
    lab.write("Artist - Rain.wav", &first)?;
    assert_eq!(lab.import()?["kept"], 1);
    assert_eq!(lab.cues(old), [4_800, 48_000, 96_000]);
    assert_eq!(lab.lists(), [[old.to_string()]]);
    assert_eq!(lab.desk.plays.totals()[&old], 2);
    assert_eq!(lab.shown(), HashSet::from([old]));
    assert_eq!(lab.reopen()?.desk.plays.totals()[&old], 2);
    Ok(())
}

#[test]
fn a_loaded_track_waits_until_it_leaves_the_deck() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.work(old)?;
    lab.listen();
    let load = |id: Id| -> Result<()> {
        let mut change = Change::new(0, Op::Select, 0.);
        change.id = id;
        lab.desk.control(change)?;
        let end = Instant::now() + Duration::from_secs(10);
        while !lab.desk.prepared(0).is_ok_and(|d| d.id == id) {
            ensure!(Instant::now() < end, "Track not loaded");
            thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    };
    load(old)?;
    let new = lab.add("Rain.wav", &wav(&pcm, RATE, "New title"))?;
    assert!(lab.private(new) && lab.cues(new).is_empty());
    // A cue set now belongs to the version on the deck, and still arrives.
    lab.desk
        .change(|data| data.catalog.local_cue(old, 96_000, None, "Late".into()))?;
    load(new)?;
    assert_eq!(lab.desk.follow_sounds(Arrival::default())?, 1);
    assert_eq!(lab.cues(new), [4_800, 48_000, 96_000]);
    assert_eq!(lab.lists(), [[new.to_string()]]);
    Ok(())
}

#[test]
fn a_grid_and_a_key_follow_but_new_names_win() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.desk.change(|data| {
        let mut entries = lab.desk.lib.entries.write();
        let e = entries.get_mut(&old).unwrap();
        let before = e.clone();
        e.artist = "My own name".into();
        e.marks = Marks {
            bpm: 174.,
            grid: 1234.,
            phrase_offset: 2,
            ..Marks::default()
        };
        (e.tagged, e.has_grid, e.key) = (true, true, "8A".into());
        e.meta.insert("DateAdded".into(), "2024-01-10".into());
        let after = e.clone();
        let notes = data.catalog.local.entry(old).or_default();
        notes.remember(&before, &after);
        notes.pinned.remove(&shared::Field::Key);
        Ok(())
    })?;
    lab.listen();
    lab.write("Rain.wav", &wav(&pcm, RATE, "Rain again"))?;
    lab.import()?;
    let e = lab.desk.lib.lookup(scan(&lab.path("Rain.wav"))?.id)?;
    assert_ne!(e.id, old);
    assert_eq!((&*e.title, &*e.artist), ("Rain again", "My own name"));
    assert_eq!((e.marks.bpm, e.marks.grid), (174., 1234.));
    assert_eq!((e.marks.phrase_offset, e.has_grid), (2, true));
    assert_eq!((&*e.key, &*e.meta["DateAdded"]), ("8A", "2024-01-10"));
    Ok(())
}

#[test]
fn other_audio_never_takes_the_work() -> Result<()> {
    let pcm = tone(3);
    let mut one_sample = pcm.clone();
    one_sample[70_000] ^= 1;
    let mut quieter = pcm.clone();
    quieter.iter_mut().for_each(|s| *s /= 2);
    for (what, bytes) in [
        ("one sample", wav(&one_sample, RATE, "Rain")),
        ("trimmed", wav(&pcm[960..], RATE, "Rain")),
        ("another speed", wav(&pcm, 47_999, "Rain")),
        ("quieter", wav(&quieter, RATE, "Rain")),
    ] {
        let mut lab = Lab::new()?;
        let old = lab.add("Artist - Rain.wav", &wav(&pcm, RATE, "Rain"))?;
        lab.work(old)?;
        lab.listen();
        let new = lab.add("Artist - Rain.wav", &bytes)?;
        lab.listen();
        assert_ne!(new, old, "{what}");
        assert!(lab.cues(new).is_empty(), "{what}");
        assert_eq!(lab.cues(old), [4_800, 48_000], "{what}");
        assert_eq!(lab.lists(), [[old.to_string()]], "{what}");
        assert!(lab.desk.data.lock().catalog.replaced.is_empty(), "{what}");
        assert!(!lab.desk.root.join(BEFORE).exists(), "{what}");
    }
    Ok(())
}

#[test]
fn two_mixes_with_one_name_stay_two_tracks() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let radio = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.work(radio)?;
    lab.listen();
    fs::create_dir(lab.path("Extended"))?;
    let longer = [&pcm[..], &pcm[..48_000]].concat();
    let extended = lab.add("Extended/Rain.wav", &wav(&longer, RATE, "Rain"))?;
    fs::remove_file(lab.path("Rain.wav"))?;
    lab.listen();
    assert!(lab.cues(extended).is_empty() && !lab.private(extended));
    assert_eq!(lab.lists(), [[radio.to_string()]]);
    Ok(())
}

#[test]
fn a_converted_copy_is_private_at_once_and_takes_over_when_the_original_goes() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.work(old)?;
    lab.listen();
    fs::create_dir(lab.path("Converted"))?;
    let new = lab.add("Converted/Other name.aiff", &aiff(&pcm, "Rain"))?;
    assert!(lab.private(new), "before any quiet moment");
    assert!(lab.cues(new).is_empty() && lab.shown().len() == 2);
    // The DJ shares the copy. Nothing locks it again while both are here.
    let lock = |id: Id, private: bool| {
        lab.desk
            .library_request("privacy", &json!({"id":id,"private":private}))
    };
    lock(new, false)?;
    lab.import()?;
    lab.listener.checked = None;
    while lab.listener.turn(&lab.desk) {}
    assert!(!lab.private(new) && lab.private(old));
    // Locking either one locks both.
    lock(old, false)?;
    lock(new, true)?;
    assert!(lab.private(old) && lab.private(new));

    fs::remove_file(lab.path("Rain.wav"))?;
    lab.listener.checked = None;
    lab.listen();
    lab.holds_work(new, 1);
    let line = lab.desk.take_warning();
    assert_eq!(line, "Kept your cues and playlists for 1 changed file.");
    Ok(())
}

#[test]
fn work_on_the_new_file_is_never_replaced() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    let new = lab.add("Rain 2.aiff", &aiff(&pcm, "Rain"))?;
    lab.work(old)?;
    lab.desk
        .change(|data| data.catalog.local_cue(new, 777, None, "Mine".into()))?;
    lab.listen();
    fs::remove_file(lab.path("Rain.wav"))?;
    lab.listener.checked = None;
    lab.listen();
    assert_eq!(lab.cues(new), [777]);
    assert_eq!(lab.cues(old), [4_800, 48_000]);
    assert_eq!(lab.lists(), [[new.to_string()]]);
    Ok(())
}

/// The DJ had only nudged the new version's grid, or set its main cue.
#[test]
fn a_grid_or_main_cue_on_the_new_file_does_not_keep_the_cues_out() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    let new = lab.add("Rain 2.aiff", &aiff(&pcm, "Rain"))?;
    lab.work(old)?;
    let mark = |id: Id, bpm: f64, cue: f64, title: &str| {
        lab.desk.change(|data| {
            let mut entries = lab.desk.lib.entries.write();
            let e = entries.get_mut(&id).unwrap();
            let before = e.clone();
            e.title = title.into();
            (e.marks.bpm, e.marks.grid, e.marks.cue) = (bpm, 1234., cue);
            (e.tagged, e.has_grid) = (true, true);
            let notes = data.catalog.local.entry(id).or_default();
            notes.remember(&before, e);
            Ok(())
        })
    };
    mark(old, 170., 0., "Old title")?;
    mark(new, 174., 900., "Rain")?;
    lab.listen();
    fs::remove_file(lab.path("Rain.wav"))?;
    lab.listener.checked = None;
    lab.listen();
    lab.holds_work(new, 1);
    let e = lab.desk.lib.lookup(new)?;
    assert_eq!((e.marks.bpm, e.marks.cue), (174., 900.));
    assert_eq!(e.title, "Old title");
    assert_eq!(
        lab.desk.take_warning(),
        "Kept your cues and playlists for 1 changed file."
    );
    Ok(())
}

#[test]
fn an_old_file_that_comes_back_still_has_the_cues_left_on_it() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let first = wav(&pcm, RATE, "Rain");
    let old = lab.add("Rain.wav", &first)?;
    let new = lab.add("Rain 2.aiff", &aiff(&pcm, "Rain"))?;
    lab.work(old)?;
    lab.desk
        .change(|data| data.catalog.local_cue(new, 777, None, "Mine".into()))?;
    lab.listen();
    lab.desk.take_warning();
    fs::remove_file(lab.path("Rain.wav"))?;
    lab.listener.checked = None;
    lab.listen();
    assert_eq!(lab.shown(), HashSet::from([new]));
    assert_eq!(lab.desk.take_warning(), "", "the old cues didn't move");
    let lab = lab.reopen()?;

    fs::remove_file(lab.path("Rain 2.aiff"))?;
    lab.write("Rain.wav", &first)?;
    lab.import()?;
    lab.holds_work(old, 1);
    assert_eq!(lab.cues(new), [777], "nor are these lost");
    // And the other way round.
    fs::remove_file(lab.path("Rain.wav"))?;
    lab.add("Rain 2.aiff", &aiff(&pcm, "Rain"))?;
    assert_eq!(lab.cues(new), [777]);
    assert_eq!(lab.cues(old), [4_800, 48_000]);
    Ok(())
}

#[test]
fn a_copy_is_locked_even_if_the_private_original_was_never_read() -> Result<()> {
    let lab = Lab::new()?;
    let pcm = tone(3);
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.work(old)?;
    // Read together with its copy, during the import.
    let new = lab.add("Rain 2.aiff", &aiff(&pcm, "Rain"))?;
    assert!(lab.private(new));

    // Now the original is away until after the copy joined and was read.
    let mut lab = Lab::new()?;
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.work(old)?;
    fs::rename(lab.path("Rain.wav"), lab.dir.path().join("away.wav"))?;
    let new = lab.add("Rain 2.aiff", &aiff(&pcm, "Rain"))?;
    lab.listen();
    assert!(!lab.private(new));
    let mut lab = lab.reopen()?;
    lab.listen();
    fs::rename(lab.dir.path().join("away.wav"), lab.path("Rain.wav"))?;
    let mut lab = lab.reopen()?;
    lab.listen();
    assert!(lab.private(new) && lab.private(old));
    Ok(())
}

/// Such as a track opened through Rekordbox, then a restart.
#[test]
fn a_copy_that_joined_without_an_import_is_locked_after_a_restart() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let shared = lab.add("Shared.wav", &wav(&tone(2), RATE, "Shared"))?;
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.work(old)?;
    lab.listen();
    let join = |lab: &mut Lab, name: &str, bytes: &[u8]| -> Result<Id> {
        let path = lab.dir.path().join(name);
        fs::write(&path, bytes)?;
        let entry = scan(&path)?;
        let id = entry.id;
        lab.desk.change(|_| {
            lab.desk.lib.entries.write().insert(id, entry);
            Ok(())
        })?;
        lab.desk.generation.fetch_add(1, Ordering::Relaxed);
        Ok(id)
    };
    let new = join(&mut lab, "Rain.aiff", &aiff(&pcm, "Rain"))?;
    let mut lab = lab.reopen()?;
    assert!(!lab.private(new));
    lab.listen();
    assert!(lab.private(new));

    // A track shared before never gets locked by a later private copy.
    let copy = join(&mut lab, "Shared.aiff", &aiff(&tone(2), "Shared"))?;
    lab.desk.change(|data| {
        data.catalog.private_tracks.insert(copy.to_string());
        Ok(())
    })?;
    lab.listen();
    assert!(lab.private(copy) && !lab.private(shared));
    // Nor does one the DJ unlocked.
    lab.desk
        .library_request("privacy", &json!({"id":new,"private":false}))?;
    let mut lab = lab.reopen()?;
    lab.listen();
    assert!(!lab.private(new));
    Ok(())
}

#[test]
fn many_changed_files_need_one_save() -> Result<()> {
    let mut lab = Lab::new()?;
    let sound = |n: usize| tone(2)[n * 100..].to_vec();
    for n in 0..12 {
        lab.write(&format!("{n}.wav"), &wav(&sound(n), RATE, "Before"))?;
    }
    lab.import()?;
    lab.listen();
    for n in 0..12 {
        lab.write(&format!("{n}.wav"), &wav(&sound(n), RATE, "After"))?;
    }
    lab.import()?;
    assert_eq!(lab.shown().len(), 24);
    let before = lab.desk.generation.load(Ordering::Relaxed);
    lab.listen();
    assert_eq!(lab.shown().len(), 12);
    assert_eq!(lab.desk.generation.load(Ordering::Relaxed), before + 1);
    // Nothing left to do costs nothing.
    lab.listener.checked = None;
    lab.listen();
    assert_eq!(lab.desk.generation.load(Ordering::Relaxed), before + 1);
    Ok(())
}

#[test]
fn an_import_reads_only_what_could_be_a_private_track() -> Result<()> {
    let lab = Lab::new()?;
    let pcm = tone(4);
    let old = lab.add("Rain.wav", &wav(&pcm[..150_000], RATE, "Rain"))?;
    lab.work(old)?;
    // Half a second apart, and the same length with other audio.
    lab.write("Longer.wav", &wav(&pcm[..174_000], RATE, "Longer"))?;
    lab.write("Other.wav", &wav(&pcm[960..150_960], RATE, "Other"))?;
    lab.import()?;
    let other = scan(&lab.path("Other.wav"))?.id;
    let known: HashSet<Id> = lab.desk.sounds.book.lock().known.keys().copied().collect();
    assert_eq!(known, HashSet::from([old, other]));
    assert!(!lab.private(other));
    Ok(())
}

#[test]
fn another_disk_under_the_same_letter_is_not_a_deleted_file() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.work(old)?;
    lab.listen();
    let new = lab.add("Rain.aiff", &aiff(&pcm, "Rain"))?;
    // The folder is there, but on another disk than the file was.
    let disk = lab.desk.sounds.book.lock().volumes[&old];
    let swap = |lab: &Lab, disk: Option<u64>| {
        let mut book = lab.desk.sounds.book.lock();
        book.volumes.remove(&old);
        book.volumes.extend(disk.map(|d| (old, d)));
    };
    fs::remove_file(lab.path("Rain.wav"))?;
    for other in [Some(disk + 1), None] {
        swap(&lab, other);
        lab.listener.checked = None;
        lab.listen();
        assert_eq!(lab.lists(), [[old.to_string()]]);
        assert!(lab.cues(new).is_empty() && lab.shown().contains(&old));
    }
    swap(&lab, Some(disk));
    lab.listener.checked = None;
    lab.listen();
    lab.holds_work(new, 1);
    Ok(())
}

#[test]
fn one_private_older_version_keeps_the_new_file_private() -> Result<()> {
    for private in [0, 1] {
        let mut lab = Lab::new()?;
        let pcm = tone(3);
        let ids = [
            lab.add("A.wav", &wav(&pcm, RATE, "A"))?,
            lab.add("B.aiff", &aiff(&pcm, "B"))?,
        ];
        lab.listen();
        lab.desk.change(|data| {
            let locked = &mut data.catalog.private_tracks;
            locked.insert(ids[private].to_string());
            Ok(())
        })?;
        fs::remove_file(lab.path("A.wav"))?;
        fs::remove_file(lab.path("B.aiff"))?;
        lab.write("C.wav", &wav(&pcm, RATE, "C"))?;
        // As a watched folder adds it.
        let entry = scan(&lab.path("C.wav"))?;
        let new = entry.id;
        lab.desk.change(|data| {
            lab.desk.lib.entries.write().insert(new, entry.clone());
            data.catalog.private_tracks.insert(new.to_string());
            Ok(())
        })?;
        lab.desk.sounds.read(&entry, &|| true)?;
        lab.desk.follow_sounds(Arrival {
            files: vec![entry],
            new: HashSet::from([new]),
            unasked: true,
        })?;
        assert_eq!(lab.shown(), HashSet::from([new]));
        assert!(lab.private(new), "{private}");
    }
    Ok(())
}

#[test]
fn an_unplugged_drive_is_not_a_deleted_file() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.work(old)?;
    lab.listen();
    // The same row on a drive that isn't there, then on a network share.
    let free = ('F'..='Z')
        .map(|c| PathBuf::from(format!(r"{c}:\Sets\Rain.wav")))
        .find(|p| !p.ancestors().last().unwrap().exists());
    fs::remove_file(lab.path("Rain.wav"))?;
    let away = free.into_iter().chain([r"\\nas\music\Rain.wav".into()]);
    let mut n = 0;
    for path in away {
        lab.desk.lib.entries.write().get_mut(&old).unwrap().path = path;
        n += 1;
        let name = format!("Rain {n}.aiff");
        let new = lab.add(&name, &aiff(&pcm, &name))?;
        lab.listener.checked = None;
        lab.listen();
        assert!(lab.cues(new).is_empty(), "{n}");
        assert!(lab.private(new), "a copy of a private track, {n}");
        assert_eq!(lab.lists(), [[old.to_string()]], "{n}");
    }
    Ok(())
}

#[test]
fn listening_waits_for_a_quiet_moment_and_survives_a_restart() -> Result<()> {
    let mut lab = Lab::new()?;
    let plain = lab.add("Plain.wav", &wav(&tone(2), RATE, "Plain"))?;
    let id = lab.add("Rain.wav", &wav(&tone(3), RATE, "Rain"))?;
    lab.work(id)?;
    let known = |lab: &Lab| lab.desk.sounds.book.lock().known.clone();
    lab.desk.importing.lock().active = true;
    lab.listen();
    assert!(known(&lab).is_empty());
    lab.desk.importing.lock().active = false;
    // The track with something to lose comes first.
    assert!(lab.listener.turn(&lab.desk));
    assert_eq!(known(&lab).keys().collect::<Vec<_>>(), [&id]);
    lab.listen();
    assert!(known(&lab).contains_key(&plain));
    let saved = known(&lab);
    let lab = lab.reopen()?;
    assert_eq!(known(&lab), saved);
    // An older library has neither file nor field, and opens the same.
    fs::remove_file(lab.desk.root.join(FILE))?;
    let book = fs::read_to_string(lab.desk.root.join("collection.json"))?;
    assert!(!book.contains("\"replaced\""));
    let lab = lab.reopen()?;
    assert!(known(&lab).is_empty() && lab.cues(id).len() == 2);
    Ok(())
}

#[test]
fn a_playlist_file_finds_the_track_after_a_change() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.listen();
    let list = lab.path("Night.m3u8");
    fs::write(&list, "Rain.wav\n")?;
    let missing = |lab: &Lab| -> Result<Value> {
        let review = lab.desk.preview_playlist(list.clone())?;
        Ok(review["lists"][0]["missing"].clone())
    };
    let new = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain, new title"))?;
    lab.listen();
    assert_eq!(missing(&lab)?, 0);
    assert_eq!(lab.shown(), HashSet::from([new]));
    // Other audio under the same name: the row that fits the file.
    let edit = lab.add("Rain.wav", &wav(&pcm[960..], RATE, "Edit"))?;
    assert_eq!(missing(&lab)?, 0);

    let id = "ref:beatport:501923";
    lab.desk.change(|data| {
        let cat = &mut data.catalog;
        cat.playlist_references
            .insert(id.into(), Default::default());
        cat.playlists.push(List {
            key: "mine-1".into(),
            name: "Refs".into(),
            folder: vec![],
            ids: vec![id.into()],
        });
        Ok(())
    })?;
    let link = || {
        let path = lab.path("Rain.wav");
        lab.desk.link_reference_file("mine-1", id, 0, &path, None)
    };
    assert_eq!(link()?, edit);
    assert!(lab.desk.lib.lookup(old).is_ok());
    Ok(())
}

/// Real encoders: new tags, artwork, a new name, a new folder and a new
/// format, then files that must stay apart.
#[test]
#[ignore = "requires FFmpeg"]
fn every_format_keeps_its_work_through_real_tag_edits() -> Result<()> {
    let ffmpeg = |args: &[&str], out: &Path| -> Result<()> {
        let status = std::process::Command::new("ffmpeg")
            .args(["-nostdin", "-v", "error", "-y"])
            .args(args)
            .arg(out)
            .status()?;
        ensure!(status.success(), "ffmpeg {args:?}");
        Ok(())
    };
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let store = tempfile::tempdir()?;
    let master = store.path().join("master.wav");
    let art = store.path().join("art.png");
    let source = "aevalsrc='0.4*sin(2*PI*t*(110+40*t))|0.3*sin(2*PI*330*t)*mod(t,0.5)':s=44100:d=8";
    ffmpeg(&["-f", "lavfi", "-i", source, "-c:a", "pcm_s16le"], &master)?;
    ffmpeg(
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc=s=300x300:d=1",
            "-frames:v",
            "1",
        ],
        &art,
    )?;
    let (master, art) = (text(&master), text(&art));
    let codecs: [(&str, &[&str]); 5] = [
        ("wav", &["-c:a", "pcm_s16le"]),
        ("flac", &["-c:a", "flac"]),
        ("aiff", &["-c:a", "pcm_s16be", "-write_id3v2", "1"]),
        ("mp3", &["-c:a", "libmp3lame", "-b:a", "320k"]),
        ("m4a", &["-c:a", "aac", "-b:a", "256k"]),
    ];
    // What became of a track with work after its file turned into `new`.
    let change = |ext: &str,
                  codec: &[&str],
                  name: &str,
                  make: &dyn Fn(&str, &Path) -> Result<()>|
     -> Result<bool> {
        let mut lab = Lab::new()?;
        let path = lab.path(&format!("Artist - Rain.{ext}"));
        let mut args = vec!["-i", &master, "-metadata", "title=Rain"];
        args.extend(codec);
        ffmpeg(&args, &path)?;
        lab.import()?;
        let old = scan(&path)?.id;
        lab.work(old)?;
        lab.listen();
        let next = lab.path("next");
        fs::create_dir(&next)?;
        let made = next.join(Path::new(name).file_name().unwrap());
        make(&text(&path), &made)?;
        fs::remove_file(&path)?;
        let target = lab.path(name);
        fs::create_dir_all(target.parent().unwrap())?;
        fs::rename(&made, &target)?;
        lab.import()?;
        let new = scan(&target)?.id;
        let kept = lab.cues(new).len() == 2;
        if kept {
            lab.holds_work(new, 1);
        } else {
            assert_eq!(lab.cues(old).len(), 2, "never lost");
        }
        Ok(kept)
    };
    let copy: &[&str] = &["-map_metadata", "0", "-c:a", "copy"];
    for (ext, codec) in codecs {
        let same = format!("Artist - Rain.{ext}");
        // AAC is still known by its exact bytes: a rename keeps the work, a
        // tag edit doesn't yet.
        let named = ext != "m4a";
        let id3: &[&str] = if ext == "aiff" {
            &["-write_id3v2", "1"]
        } else {
            &[]
        };
        let retag = |from: &str, to: &Path| {
            let args = [&["-i", from], copy, id3, &["-metadata", "title=New title"]];
            ffmpeg(&args.concat(), to)
        };
        assert_eq!(change(ext, codec, &same, &retag)?, named, "{ext} tags");
        let moved = format!("Elsewhere/Another name.{ext}");
        let rename = |from: &str, to: &Path| Ok(fs::copy(from, to).map(|_| ())?);
        assert!(change(ext, codec, &moved, &rename)?, "{ext} rename");
        assert_eq!(change(ext, codec, &moved, &retag)?, named, "{ext} both");
        if ext != "wav" {
            let picture = |from: &str, to: &Path| {
                let map = ["-map", "0:a", "-map", "1:v", "-c:v", "png"];
                let cover = ["-disposition:v", "attached_pic"];
                let args = [&["-i", from, "-i", &art][..], &map, copy, id3, &cover];
                ffmpeg(&args.concat(), to)
            };
            assert_eq!(change(ext, codec, &same, &picture)?, named, "{ext} art");
        }
        // The same samples in every lossless format.
        for (other, codec_to) in &codecs[..3] {
            if matches!(ext, "wav" | "flac" | "aiff") && *other != ext {
                let to = format!("Converted/Artist - Rain.{other}");
                let convert =
                    |from: &str, out: &Path| ffmpeg(&[&["-i", from], *codec_to].concat(), out);
                assert!(change(ext, codec, &to, &convert)?, "{ext} to {other}");
            }
        }
        // Encoded again, cut, or without the header that says where it starts.
        let apart: [(&str, &[&str]); 3] = [
            ("again", &["-c:a", "libmp3lame", "-b:a", "192k"]),
            (
                "cut",
                &["-ss", "0.02", "-c:a", "libmp3lame", "-b:a", "320k"],
            ),
            ("cut lossless", &["-ss", "0.02", "-c:a", "flac"]),
        ];
        for (what, args) in apart {
            let to = format!(
                "Artist - Rain.{}",
                if what == "cut lossless" {
                    "flac"
                } else {
                    "mp3"
                }
            );
            let encode = |from: &str, out: &Path| ffmpeg(&[&["-i", from], args].concat(), out);
            assert!(!change(ext, codec, &to, &encode)?, "{ext} {what}");
        }
    }
    let headless =
        |from: &str, to: &Path| ffmpeg(&["-i", from, "-c:a", "copy", "-write_xing", "0"], to);
    assert!(!change("mp3", codecs[3].1, "Artist - Rain.mp3", &headless)?);
    Ok(())
}

/// The first start of 0.8.0: the DJ shares both, and one or neither has been
/// read when they lock the first.
#[test]
fn a_mark_also_locks_copies_that_were_not_read_yet() -> Result<()> {
    for read in 0..3 {
        let lab = Lab::new()?;
        let pcm = tone(3);
        let mut ids = vec![];
        for (name, pcm) in [
            ("A.wav", &pcm),
            ("B.wav", &pcm),
            ("C.wav", &tone(3).split_off(1)),
        ] {
            ids.push(lab.add(name, &wav(pcm, RATE, name))?);
        }
        fs::remove_file(lab.desk.root.join(FILE))?;
        let lab = lab.reopen()?;
        if let Some(id) = ids[..2].get(read) {
            let entry = lab.desk.lib.lookup(*id)?;
            lab.desk.sounds.read(&entry, &|| true)?;
        }
        lab.desk
            .library_request("privacy", &json!({"id":ids[0],"private":true}))?;
        let mut lab = lab.reopen()?;
        lab.listen();
        assert!(lab.private(ids[0]) && lab.private(ids[1]), "read {read}");
        assert!(!lab.private(ids[2]), "another sound of about that length");
        // Unlocked by the DJ, it stays so.
        lab.desk
            .library_request("privacy", &json!({"id":ids[1],"private":false}))?;
        lab.listener.checked = None;
        lab.listen();
        assert!(!lab.private(ids[1]), "read {read}");
    }
    Ok(())
}

#[test]
fn a_new_title_on_an_unlocked_copy_never_locks_it_again() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let first = lab.add("A.wav", &wav(&pcm, RATE, "A"))?;
    lab.desk
        .library_request("privacy", &json!({"id":first,"private":true}))?;
    lab.listen();
    let copy = lab.add("B.wav", &wav(&pcm, RATE, "B"))?;
    assert!(lab.private(copy));
    lab.desk
        .library_request("privacy", &json!({"id":copy,"private":false}))?;
    for title in ["B (Extended Mix)", "B (Extended)"] {
        let next = lab.add("B.wav", &wav(&pcm, RATE, title))?;
        assert!(!lab.private(next));
        lab.listener.checked = None;
        lab.listen();
        assert!(!lab.private(next) && lab.private(first));
    }
    // Another file with this sound is still a copy of a private track.
    let other = lab.add("C.wav", &wav(&pcm, RATE, "C"))?;
    assert!(lab.private(other));
    // Locking one locks them all, whatever was unlocked before.
    let last = scan(&lab.path("B.wav"))?.id;
    lab.desk
        .library_request("privacy", &json!({"id":first,"private":true}))?;
    assert!(lab.private(last));
    Ok(())
}

/// The playlist follows the new file. The old one is no less private.
#[test]
fn an_old_file_from_a_private_playlist_stays_private_when_it_comes_back() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let first = wav(&pcm, RATE, "Rain");
    let old = lab.add("Rain.wav", &first)?;
    let list = lab.desk.library_request(
        "playlist",
        &json!({"action":"create","name":"Dubs","id":old}),
    )?;
    let lock_list = |lab: &Lab, on: bool| {
        lab.desk
            .library_request("privacy", &json!({"key":list["created"],"private":on}))
    };
    lock_list(&lab, true)?;
    lab.listen();
    // Converted twice, each time without the file before it.
    let mut last = old;
    for (from, to) in [("Rain.wav", "Rain.aiff"), ("Rain.aiff", "Rain 2.aiff")] {
        fs::remove_file(lab.path(from))?;
        let new = lab.add(to, &aiff(&pcm, to))?;
        lab.listener.checked = None;
        lab.listen();
        assert_eq!(lab.lists(), [[new.to_string()]]);
        assert!(lab.private(new) && lab.private(last));
        last = new;
    }
    let mut lab = lab.reopen()?;
    assert_eq!(lab.add("Rain.wav", &first)?, old);
    lab.listener.checked = None;
    lab.listen();
    assert!(lab.shown().contains(&old));
    assert!(lab.private(old) && lab.private(last));
    assert!(!lab.desk.data.lock().catalog.visible_edit(old));
    lock_list(&lab, false)?;
    assert!(!lab.private(old) && !lab.private(last));
    Ok(())
}

/// The watched folder finds the new title while the old file is on a deck.
#[test]
fn a_new_title_on_a_loaded_shared_track_stays_shared() -> Result<()> {
    for private in [false, true] {
        let mut lab = Lab::new()?;
        let pcm = tone(3);
        let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
        lab.desk
            .change(|data| data.catalog.local_cue(old, 4_800, None, "Mine".into()))?;
        if private {
            lab.desk
                .library_request("privacy", &json!({"id":old,"private":true}))?;
        }
        lab.listen();
        let load = |id: Id| -> Result<()> {
            let mut change = Change::new(0, Op::Select, 0.);
            change.id = id;
            lab.desk.control(change)?;
            let end = Instant::now() + Duration::from_secs(10);
            while !lab.desk.prepared(0).is_ok_and(|d| d.id == id) {
                ensure!(Instant::now() < end, "Track not loaded");
                thread::sleep(Duration::from_millis(5));
            }
            Ok(())
        };
        load(old)?;
        lab.write("Rain.wav", &wav(&pcm, RATE, "New title"))?;
        let entry = scan(&lab.path("Rain.wav"))?;
        let new = entry.id;
        lab.desk
            .listen_now(std::slice::from_ref(&entry), false, &|| true, |_, _| Ok(()))?;
        lab.desk.change(|data| {
            lab.desk.lib.entries.write().insert(new, entry.clone());
            data.catalog.private_tracks.insert(new.to_string());
            Ok(())
        })?;
        let kept = lab.desk.follow_sounds(Arrival {
            files: vec![entry],
            new: HashSet::from([new]),
            unasked: true,
        })?;
        assert_eq!(kept, 0, "the old one is still on the deck");
        assert_eq!((lab.private(old), lab.private(new)), (private, private));
        load(new)?;
        assert_eq!(lab.desk.follow_sounds(Arrival::default())?, 1);
        assert_eq!(lab.cues(new), [4_800]);
        assert_eq!((lab.private(old), lab.private(new)), (private, private));
    }
    Ok(())
}

/// The first set of an evening opens the recorder, and it stays open.
#[test]
fn listening_waits_while_a_recording_is_open() -> Result<()> {
    let lab = Lab::new()?;
    assert!(lab.desk.music_idle());
    let recorder = |on: bool| -> Result<()> {
        let mode = lab.desk.mode.lock();
        let live = mode.session()?.live.clone();
        let mut live = live.lock();
        live.recorder = if on {
            let take = lab.dir.path().join("Take");
            Some(selecta_engine::take::Recorder::start(
                take,
                true,
                false,
                Actor::Solo,
                &live.mix,
            )?)
        } else {
            None
        };
        Ok(())
    };
    recorder(true)?;
    assert!(!lab.desk.music_idle());
    recorder(false)?;
    assert!(lab.desk.music_idle());
    Ok(())
}
