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
pub(in crate::desk::catalog) fn wav(pcm: &[i16], rate: u32, title: &str) -> Vec<u8> {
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

pub(in crate::desk::catalog) struct Lab {
    pub(in crate::desk::catalog) dir: tempfile::TempDir,
    pub(in crate::desk::catalog) desk: Arc<Desk>,
    pub(in crate::desk::catalog) listener: Listener,
}
impl Lab {
    pub(in crate::desk::catalog) fn new() -> Result<Self> {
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
        let desk = Desk::new(
            dir.path().join("Data"),
            dir.path().into(),
            "playlist-test".into(),
        )?;
        // Worker tests control when memory becomes available on their desk.
        *desk.sounds.test_free_mib.lock() = Some(4096);
        Ok(desk)
    }
    pub(in crate::desk::catalog) fn reopen(self) -> Result<Self> {
        let Self { dir, desk, .. } = self;
        drop(desk);
        let desk = Self::open(&dir)?;
        Ok(Self {
            dir,
            desk,
            listener: Listener::default(),
        })
    }
    pub(in crate::desk::catalog) fn path(&self, name: &str) -> PathBuf {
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
    pub(in crate::desk::catalog) fn add(&self, name: &str, bytes: &[u8]) -> Result<Id> {
        self.write(name, bytes)?;
        self.import()?;
        Ok(scan(&self.path(name))?.id)
    }
    pub(in crate::desk::catalog) fn listen(&mut self) {
        while self.listener.turn(&self.desk) {}
    }
    fn load(&self, id: Id) -> Result<()> {
        let mut change = Change::new(0, Op::Select, 0.);
        change.id = id;
        self.desk.control(change)?;
        let end = Instant::now() + Duration::from_secs(10);
        while !self.desk.prepared(0).is_ok_and(|d| d.id == id) {
            ensure!(Instant::now() < end, "Track not loaded");
            thread::sleep(Duration::from_millis(5));
        }
        Ok(())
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
    }
}

#[test]
fn a_folder_reimport_joins_both_notes_and_retries_the_current_file_without_losing_privacy()
-> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let first = wav(&pcm, RATE, "One");
    let other = wav(&pcm, RATE, "Two");
    let old = lab.add("Sound.wav", &first)?;
    lab.work(old)?;
    lab.listen();
    let sound = lab.desk.sound(old).unwrap();
    lab.write("Sound.wav", &other)?;
    let new = scan(&lab.path("Sound.wav"))?.id;
    assert_ne!(old, new);
    for (id, text) in [(old, "First"), (new, "Second")] {
        lab.desk.library_request(
            "cues",
            &json!({"action":"note","id":id,"was":"","text":text}),
        )?;
    }
    // A third exact id is missing, but the sender knows its sound.
    let missing = Id([25; 32]);
    lab.desk.library_request(
        "cues",
        &json!({"action":"note","id":missing,"was":"","text":"Waiting"}),
    )?;
    lab.desk
        .data
        .lock()
        .catalog
        .notes
        .get_mut(&missing.to_string())
        .unwrap()
        .sound = sound;
    lab.import()?;
    {
        let data = lab.desk.data.lock();
        let text = &data.catalog.notes[&new.to_string()].track;
        assert_eq!(text.lines().count(), 3);
        for line in ["First", "Second", "Waiting"] {
            assert!(text.lines().any(|s| s == line));
        }
        assert!(!data.catalog.notes.contains_key(&missing.to_string()));
        assert!(data.catalog.protected(new));
    }
    // A playlist whose row still knows the old id only serves its current file.
    let old_key = old.to_string();
    assert_eq!(lab.desk.playlist_original(&old_key)?.entry.id, new);
    lab.write("Sound.wav", &first)?;
    assert!(lab.desk.playlist_original(&old_key).is_err());
    lab.import()?;
    let again = lab.reopen()?;
    let data = again.desk.data.lock();
    assert!(data.catalog.protected(old));
    assert_eq!(data.catalog.notes[&old_key].track.lines().count(), 3);
    Ok(())
}

#[test]
fn a_retagged_file_keeps_its_work_and_can_go_back() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let first = wav(&pcm, RATE, "Rain");
    let old = lab.add("Artist - Rain.wav", &first)?;
    lab.work(old)?;
    let retired = json!({"ids":[old, Id::default()], "marks":[Marks::default(), Marks::default()]});
    lab.desk.change(|data| {
        data.retired_pairs.push(retired.clone());
        Ok(())
    })?;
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
    assert_eq!(lab.desk.data.lock().retired_pairs, [retired]);
    lab.listen();
    assert_eq!(lab.import()?["kept"], Value::Null, "nothing left to move");
    lab.holds_work(new, 2);

    restore_first(lab, old, new, &first)
}

fn restore_first(lab: Lab, old: Id, new: Id, first: &[u8]) -> Result<()> {
    // A new title, then the first file again from a backup.
    lab.desk.change(|data| {
        data.catalog
            .local_cue(new, 96_000, None, "Outro".to_owned())
    })?;
    lab.write("Artist - Rain.wav", first)?;
    assert_eq!(lab.import()?["kept"], 1);
    assert_eq!(lab.cues(old), [4_800, 48_000, 96_000]);
    assert_eq!(lab.lists(), [[old.to_string()]]);
    assert_eq!(lab.desk.plays.totals()[&old], 2);
    assert_eq!(lab.shown(), HashSet::from([old]));
    assert_eq!(lab.reopen()?.desk.plays.totals()[&old], 2);
    Ok(())
}

mod imports;
mod replacements;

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
    let metadata = |ext: &str, codec: &[&str]| -> Result<()> {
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
        Ok(())
    };
    let lossless = |ext: &str, codec: &[&str]| -> Result<()> {
        // The same samples in every lossless format.
        for (other, codec_to) in &codecs[..3] {
            if matches!(ext, "wav" | "flac" | "aiff") && *other != ext {
                let to = format!("Converted/Artist - Rain.{other}");
                let convert =
                    |from: &str, out: &Path| ffmpeg(&[&["-i", from], *codec_to].concat(), out);
                assert!(change(ext, codec, &to, &convert)?, "{ext} to {other}");
            }
        }
        Ok(())
    };
    let different = |ext: &str, codec: &[&str]| -> Result<()> {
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
        Ok(())
    };
    for (ext, codec) in codecs {
        metadata(ext, codec)?;
        lossless(ext, codec)?;
        different(ext, codec)?;
    }
    let headless =
        |from: &str, to: &Path| ffmpeg(&["-i", from, "-c:a", "copy", "-write_xing", "0"], to);
    assert!(!change("mp3", codecs[3].1, "Artist - Rain.mp3", &headless)?);
    Ok(())
}

fn check_lock_precedence(lab: &Lab, key: &Value, first: Id, copy: Id) -> Result<()> {
    // A new playlist lock must beat any older exception on another copy.
    let track = |id, private| {
        lab.desk
            .library_request("privacy", &json!({"id":id, "private":private}))
    };
    track(first, true)?;
    track(copy, false)?;
    assert!(!lab.private(copy));
    lab.desk
        .library_request("privacy", &json!({"key":key,"private":true}))?;
    assert!(
        lab.private(copy),
        "a new playlist lock covers an older unlock"
    );
    track(copy, true)?;
    assert!(
        lab.desk
            .data
            .lock()
            .catalog
            .private_tracks
            .contains(&copy.to_string())
    );
    track(copy, false)?;
    assert!(
        lab.private(copy),
        "a track unlock leaves playlist coverage intact"
    );
    lab.desk
        .library_request("privacy", &json!({"key":key,"private":false}))?;
    assert!(lab.private(first), "its separate track lock survived");
    Ok(())
}

#[test]
fn playlist_privacy_covers_exact_sound_copies_only_during_membership() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let first = lab.add("a.wav", &wav(&pcm, 48000, "First"))?;
    let copy = lab.add("b.wav", &wav(&pcm, 48000, "Second"))?;
    let mut other = pcm.clone();
    other[40] = other[40].wrapping_add(2);
    let different = lab.add("c.wav", &wav(&other, 48000, "First"))?;
    lab.listen();
    let list = lab.desk.library_request(
        "playlist",
        &json!({"action":"create","name":"Practice","id":first}),
    )?;
    let key = &list["created"];
    let lock = |locked| {
        lab.desk
            .library_request("privacy", &json!({"key":key,"private":locked}))
    };
    lock(true)?;
    assert!(lab.private(first));
    assert!(lab.private(copy), "another tag on the same audio");
    assert!(!lab.private(different), "matching title and duration alone");
    let add = lab.add("d.wav", &wav(&pcm, 48000, "Later"))?;
    lab.listen();
    assert!(lab.private(add));
    lab.desk
        .library_request("privacy", &json!({"key":key,"private":false}))?;
    assert!(!lab.private(first) && !lab.private(copy) && !lab.private(add));
    check_lock_precedence(&lab, key, first, copy)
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
        lab.load(old)?;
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
        lab.load(new)?;
        assert_eq!(lab.desk.follow_sounds(Arrival::default())?, 1);
        assert_eq!(lab.cues(new), [4_800]);
        assert_eq!((lab.private(old), lab.private(new)), (private, private));
    }
    Ok(())
}

#[test]
fn a_tight_memory_budget_defers_both_sound_workers_without_losing_the_track() -> Result<()> {
    let mut lab = Lab::new()?;
    let mut comparer = alike::Comparer::default();
    let id = lab.add("Rain.wav", &wav(&tone(6), RATE, "Rain"))?;
    // Six seconds is just over half a MiB. The file and scratch copy need
    // one more MiB than the background reserve alone.
    let desk = &lab.desk;
    *desk.sounds.test_free_mib.lock() = Some(1200);
    assert!(!lab.listener.turn(desk));
    assert!(!comparer.turn(desk));
    assert!(desk.sound(id).is_none());
    assert!(desk.alike(id).is_none());

    *desk.sounds.test_free_mib.lock() = Some(1201);
    assert!(lab.listener.turn(desk));
    assert!(comparer.turn(desk));
    while comparer.turn(desk) {}
    assert!(desk.sound(id).is_some());
    assert!(desk.alike(id).is_some());
    Ok(())
}

#[test]
fn both_sound_workers_notice_an_import_after_running_out_of_work() -> Result<()> {
    let mut lab = Lab::new()?;
    let mut comparer = alike::Comparer::default();
    assert!(!lab.listener.turn(&lab.desk));
    assert!(!comparer.turn(&lab.desk));

    let id = lab.add("Rain.wav", &wav(&tone(3), RATE, "Rain"))?;
    lab.desk.importing.lock().active = true;
    assert!(!lab.listener.turn(&lab.desk));
    assert!(!comparer.turn(&lab.desk));
    lab.desk.importing.lock().active = false;

    lab.listen();
    while comparer.turn(&lab.desk) {}
    assert!(lab.desk.sound(id).is_some());
    assert!(lab.desk.alike(id).is_some());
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
