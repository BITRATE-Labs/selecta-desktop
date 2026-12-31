use super::*;
use crate::desk::catalog::tests::folder_check_playback;
use std::io::Write;
use std::time::SystemTime;

fn signal(path: &Path, bits: u16, damage: bool) -> Result<Id> {
    padded_signal(path, bits, damage, 0)
}
fn padded_signal(path: &Path, bits: u16, damage: bool, lead: u32) -> Result<Id> {
    let width = bits / 8;
    let bytes = (48000 * 4 + lead) * 2 * u32::from(width);
    let mut pcm = Vec::with_capacity(bytes as usize + 44);
    for s in [
        &b"RIFF"[..],
        &(36 + bytes).to_le_bytes(),
        b"WAVEfmt ",
        &16u32.to_le_bytes(),
        &1u16.to_le_bytes(),
        &2u16.to_le_bytes(),
        &48000u32.to_le_bytes(),
        &(96000u32 * u32::from(width)).to_le_bytes(),
        &(2 * width).to_le_bytes(),
        &bits.to_le_bytes(),
        b"data",
        &bytes.to_le_bytes(),
    ] {
        pcm.extend_from_slice(s);
    }
    pcm.resize(pcm.len() + lead as usize * 2 * width as usize, 0);
    for i in 0..48000 * 4 {
        let t = i as f64 / HZ;
        for k in [441., 705.] {
            let sample = if damage && (12000..24000).contains(&i) {
                0
            } else {
                (12_000. * ((k + t * t * 215.) * t).sin()) as i32
            };
            pcm.extend_from_slice(&(sample << (bits - 16)).to_le_bytes()[..width as usize]);
        }
    }
    let mut out = fs::File::create(path)?;
    out.write_all(&pcm)?;
    out.set_times(fs::FileTimes::new().set_modified(SystemTime::now() - Duration::from_secs(10)))?;
    drop(out);
    Ok(scan(path)?.id)
}

fn lab() -> Result<(tempfile::TempDir, Arc<Desk>, Id)> {
    let dir = tempfile::tempdir_in(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("work"),
    )?;
    let root = dir.path().join("profile");
    for name in ["LibraryOne/Tracks", "LibraryTwo", "Imports"] {
        fs::create_dir_all(root.join(name))?;
    }
    let path = root.join("Imports/501923_Cove - Still.wav");
    let id = signal(&path, 16, false)?;
    let doc = json!({"schema":1,"folders":0,"skipped_refs":0,"items":{
        "rb:stream":{"fields":{"Name":"Still","BeatportID":"501923","Artist":"Cove","TotalTime":"4"},"issue":"Streaming"},
        "rb:local":{"fields":{"Name":"Still","Artist":"Cove","TotalTime":"4","Location":path}},
        "rb:other":{"fields":{"Name":"Stars","BeatportID":"501924","Artist":"Cove","TotalTime":"4"},"issue":"Streaming"},
        "rb:last":{"fields":{"Name":"Stars (VIP)","BeatportID":"501925","Artist":"Cove","TotalTime":"4"},"issue":"Streaming"}
    },"lists":[{"key":"rk-list-1","name":"Day","folder":[],"ids":["rb:stream","rb:other","rb:stream","rb:local","rb:last"]}]});
    fs::write(root.join("Imports/master.db"), serde_json::to_vec(&doc)?)?;
    let desk = Desk::new(root, dir.path().into(), "beatport-folders".into())?;
    desk.read_native("connect", &Value::Null)?;
    Ok((dir, desk, id))
}
/// Take the index worker's turns here until nothing is due. Only the test
/// that starts the real thread waits for it, for as long as it runs.
fn wait(desk: &Desk) -> Result<Value> {
    let music = &desk.beatport.music;
    let threaded = music.wake.lock().is_some();
    if !threaded {
        let mut worker = music.stepped.lock();
        while worker.turn(desk) {}
    }
    loop {
        let s = desk.music_status();
        let p = &s["progress"];
        if p["phase"] == "ready" {
            return Ok(s);
        }
        let running = music.wake.lock().as_ref().is_some_and(|w| !w.is_finished());
        ensure!(p["phase"] != "error" && running, "Music worker {s}");
        thread::sleep(Duration::from_millis(25));
    }
}
fn trigger(desk: &Desk, op: &str, request: Value) -> Result<Value> {
    desk.music_request(op, &request)?;
    wait(desk)
}

#[test]
fn library_pause_holds_the_watched_folder_and_respects_playback_on_resume() -> Result<()> {
    let (dir, desk, _) = lab()?;
    let root = desk.root.clone();
    let song = signal(&root.join("LibraryOne/Tracks/Still.wav"), 24, false)?;
    let pause =
        |paused| desk.dispatch(json!({"cmd":"analysis","action":"pause_work","paused":paused}));
    pause(true)?;
    desk.music_request("music_add", &Value::Null)?;
    let turn = || desk.beatport.music.stepped.lock().turn(&desk);
    assert!(!turn());
    assert_eq!(desk.music_status()["progress"]["phase"], "paused");
    assert!(desk.lib.lookup(song).is_err());

    folder_check_playback(&desk, true)?;
    pause(false)?;
    assert!(!turn());
    assert!(desk.lib.lookup(song).is_err());
    folder_check_playback(&desk, false)?;
    assert_eq!(wait(&desk)?["progress"]["checked"], 1);
    assert!(desk.lib.lookup(song).is_ok());
    pause(true)?;
    desk.music_request("music_check", &Value::Null)?;
    assert!(!turn());
    assert!(desk.lib.lookup(song).is_ok());
    drop(desk);
    let again = Desk::new(root, dir.path().into(), "beatport-folders".into())?;
    assert_eq!(
        again.dispatch(json!({"cmd":"snapshot"}))?["library_paused"],
        false
    );
    assert_eq!(wait(&again)?["progress"]["reused"], 1);
    Ok(())
}

#[test]
fn roots_scan_in_background_and_restart_without_rehashing() -> Result<()> {
    let (dir, desk, first) = lab()?;
    let root = desk.root.clone();
    let second = signal(&root.join("LibraryOne/Tracks/Cove - Stars.wav"), 16, true)?;
    let best = signal(&root.join("LibraryOne/Tracks/Cove - Still.wav"), 24, false)?;
    fs::write(root.join("LibraryOne/song.mp3.crdownload"), b"partial")?;
    fs::write(root.join("LibraryOne/.pending.wav"), b"partial")?;
    fs::write(root.join("LibraryOne/broken.flac"), b"broken")?;
    let native = desk.native.summary()["epoch"].clone();
    desk.resolve_native(&json!({"key":"rb:local","epoch":native}))?;
    assert!(desk.data.lock().catalog.beatport.pinned.is_empty());
    desk.music_request("music_add", &Value::Null)?;
    desk.start_music_index()?;
    let state = wait(&desk)?;
    assert_eq!(state["prefer"], true);
    assert_eq!(state["progress"]["unreadable"], 1);
    assert_eq!(state["matches"], 2, "{state}");
    assert_eq!(state["compared"], 1);
    let list = || desk.collection()["catalog"]["linked"]["lists"][0]["ids"].clone();
    assert_eq!(list(), json!([best, second, best, first]));
    assert_eq!(state["private"], false);
    assert!(!desk.data.lock().catalog.protected(best));
    let look = trigger(&desk, "music_prefer", json!({"enabled":false}))?;
    assert_eq!(look["prefer"], false);
    assert_eq!(list(), json!([first, second, first, first]));
    trigger(&desk, "music_prefer", json!({"enabled":true}))?;
    assert_eq!(list(), json!([best, second, best, first]));
    assert_eq!(
        trigger(&desk, "music_add", json!({"fixture":"nested"}))?["progress"]["total"],
        3
    );
    assert_eq!(
        trigger(&desk, "music_add", json!({"fixture":"second"}))?["roots"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    let check = trigger(&desk, "music_check", Value::Null)?;
    assert_eq!(check["progress"]["reused"], 2);
    assert_eq!(check["progress"]["compared"], 0);
    assert_eq!(
        desk.mode.lock().session()?.planned().decks[0].id,
        Id::default()
    );
    desk.beatport_request(&json!({"op":"unlink","track":"501924"}))?;
    trigger(&desk, "music_check", Value::Null)?;
    assert_eq!(list(), json!([best, best, first]));
    drop(desk);
    let desk = Desk::new(root.clone(), dir.path().into(), "beatport-folders".into())?;
    desk.read_native("connect", &Value::Null)?;
    desk.start_music_index()?;
    let state = wait(&desk)?;
    assert_eq!(state["roots"].as_array().unwrap().len(), 3);
    assert_eq!(state["progress"]["reused"], 2);
    assert_eq!(state["progress"]["compared"], 0);
    assert_eq!(
        desk.collection()["catalog"]["linked"]["lists"][0]["ids"],
        json!([best, best, first])
    );
    fs::rename(root.join("LibraryOne"), root.join("Detached"))?;
    let offline = trigger(&desk, "music_check", Value::Null)?;
    assert_eq!(offline["progress"]["offline"].as_array().unwrap().len(), 2);
    assert!(
        !desk.collection()["catalog"]["linked"]["lists"][0]["ids"]
            .as_array()
            .unwrap()
            .contains(&json!(best))
    );
    fs::rename(root.join("Detached"), root.join("LibraryOne"))?;
    trigger(&desk, "music_check", Value::Null)?;
    assert_eq!(
        desk.collection()["catalog"]["linked"]["lists"][0]["ids"],
        json!([best, best, first])
    );
    Ok(())
}

#[test]
fn surviving_duplicate_is_reverified_before_switching_the_library_path() -> Result<()> {
    let (_dir, desk, _) = lab()?;
    let first = desk.root.join("LibraryOne/Tracks/Cove - Stars.wav");
    let second = desk.root.join("LibraryTwo").join("Cove - Stars.wav");
    let edit = signal(&first, 24, false)?;
    desk.music_request("music_add", &Value::Null)?;
    wait(&desk)?;
    assert_eq!(signal(&second, 24, false)?, edit);
    trigger(&desk, "music_add", json!({"fixture":"second"}))?;
    let unchanged = trigger(&desk, "music_check", Value::Null)?;
    assert_eq!(unchanged["progress"]["reused"], 2);
    assert_eq!(unchanged["progress"]["checked"], 0);
    assert_eq!(desk.lib.lookup(edit)?.path, first);

    let primary = desk.root.join("LibraryOne");
    let offline = desk.root.join("Offline");
    fs::rename(&primary, &offline)?;
    let moved = trigger(&desk, "music_check", Value::Null)?;
    assert_eq!(moved["progress"]["checked"], 1);
    assert_eq!(desk.lib.lookup(edit)?.path, second);
    let view = desk.collection();
    let bp = &view["catalog"]["beatport"];
    assert_eq!(bp["automatic"]["501924"]["edit"], json!(edit));
    assert_eq!(bp["review"], json!([]));
    assert_eq!(bp["unavailable"], json!([]));
    assert_eq!(
        view["catalog"]["linked"]["items"][edit.to_string()]["fields"]["Location"],
        json!(second)
    );

    fs::rename(&offline, &primary)?;
    let restored = trigger(&desk, "music_check", Value::Null)?;
    assert_eq!(restored["progress"]["checked"], 0);
    assert_eq!(desk.lib.lookup(edit)?.path, second);

    // A different song at the old path is never an exact backup, even if a
    // copy tool happened to preserve the prior size and modified timestamp.
    let modified = fs::metadata(&first)?.modified()?;
    let replacement = signal(&first, 24, true)?;
    assert_ne!(replacement, edit);
    fs::OpenOptions::new()
        .write(true)
        .open(&first)?
        .set_times(fs::FileTimes::new().set_modified(modified))?;
    fs::rename(&second, desk.root.join("Former.wav"))?;
    trigger(&desk, "music_check", Value::Null)?;
    let view = desk.collection();
    assert!(
        view["catalog"]["beatport"]["unavailable"]
            .as_array()
            .unwrap()
            .contains(&json!(edit))
    );
    assert!(
        !view["catalog"]["linked"]["lists"][0]["ids"]
            .as_array()
            .unwrap()
            .contains(&json!(replacement))
    );
    Ok(())
}

#[test]
fn alternate_edit_and_manual_choice_survive_the_watcher() -> Result<()> {
    let (_dir, desk, first) = lab()?;
    let path = desk.root.join("LibraryOne/Tracks/Cove - Still.wav");
    let edit = signal(&path, 24, true)?;
    desk.music_request("music_add", &Value::Null)?;
    wait(&desk)?;
    let before = desk.collection();
    let pick = &before["catalog"]["beatport"]["automatic"]["501923"];
    assert_eq!(pick["edit"], json!(first));
    assert_eq!(pick["other_edits"], true);
    let preview = desk.beatport_request(&json!({"op":"preview","track":"501923","key":edit}))?;
    desk.beatport_request(&json!({"op":"link","track":"501923","ticket":preview["ticket"]}))?;
    trigger(&desk, "music_check", Value::Null)?;
    assert_eq!(
        desk.collection()["catalog"]["beatport"]["pinned"]["501923"],
        json!(edit)
    );
    let replacement = signal(&path, 24, false)?;
    trigger(&desk, "music_check", Value::Null)?;
    assert!(
        !desk.collection()["catalog"]["linked"]["lists"][0]["ids"]
            .as_array()
            .unwrap()
            .contains(&json!(replacement))
    );
    assert_eq!(
        desk.collection()["catalog"]["beatport"]["pinned"]["501923"],
        json!(edit)
    );
    let root = desk.root.join("LibraryOne");
    let state = trigger(&desk, "music_remove", json!({"path":root,"index":0}))?;
    assert_eq!(state["roots"], json!([]));
    assert_eq!(scan(&path)?.id, replacement);
    assert!(desk.lib.lookup(replacement).is_ok());
    let ignored = signal(&root.join("Cove - Stars.wav"), 16, true)?;
    trigger(&desk, "music_check", Value::Null)?;
    assert!(desk.lib.lookup(ignored).is_err());
    Ok(())
}

#[test]
fn conflicting_audio_stops_the_automatic_match_until_resolved() -> Result<()> {
    let (_dir, desk, _) = lab()?;
    let path = desk.root.join("LibraryOne/Tracks/Cove - Stars.wav");
    let clean = signal(&path, 24, false)?;
    desk.music_request("music_add", &Value::Null)?;
    wait(&desk)?;
    let selected = || {
        desk.collection()["catalog"]["linked"]["lists"][0]["ids"]
            .as_array()
            .is_some_and(|ids| ids.contains(&json!(clean)))
    };
    assert!(selected());
    // A numbered file shows up later, with a mute in the middle. The old
    // filename fallback must not silently choose the incompatible edit.
    let conflict = desk.root.join("LibraryOne/501924_Cove - Stars.wav");
    let edited = signal(&conflict, 16, true)?;
    trigger(&desk, "music_check", Value::Null)?;
    assert!(!selected());
    assert!(desk.data.lock().catalog.beatport.review.contains("501924"));
    let native = desk.native.state.lock().clone().unwrap();
    assert_eq!(
        native.index.items["rb:other"].fields["BeatportState"],
        "review"
    );
    assert!(desk.lib.lookup(edited).is_ok());
    fs::rename(conflict, desk.root.join("LibraryTwo/alternate.wav"))?;
    trigger(&desk, "music_check", Value::Null)?;
    assert!(selected());
    assert!(desk.data.lock().catalog.beatport.review.is_empty());
    Ok(())
}

#[test]
fn a_different_number_blocks_an_unconfirmed_suggestion_without_burying_it() -> Result<()> {
    let (_dir, desk, _) = lab()?;
    let wrong = desk.root.join("LibraryOne/880011_Cove - Stars.wav");
    signal(&wrong, 16, true)?;
    let plain = signal(
        &desk.root.join("LibraryOne/Tracks/Cove - Stars.wav"),
        24,
        false,
    )?;
    desk.music_request("music_add", &Value::Null)?;
    wait(&desk)?;
    {
        let data = desk.data.lock();
        let bp = &data.catalog.beatport;
        assert!(!bp.automatic.contains_key("501924"));
        assert!(!bp.review.contains("501924"));
        let native = desk.native.state.lock().clone().unwrap();
        assert_eq!(
            native.index.items["rb:other"].fields["BeatportState"],
            "missing"
        );
    }
    fs::rename(wrong, desk.root.join("LibraryTwo/released.wav"))?;
    trigger(&desk, "music_check", Value::Null)?;
    assert_eq!(
        desk.data.lock().catalog.beatport.automatic["501924"].edit,
        plain
    );
    Ok(())
}

#[test]
fn xml_rows_follow_a_local_file_after_import_and_across_refresh() -> Result<()> {
    let (_dir, desk, _) = lab()?;
    let file = desk.root.join("Imports/rekordbox.xml");
    let original = r#"<DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="1">
        <TRACK TrackID="43" Name="Stars" Artist="Cove" TotalTime="4" Location="file://localhost/v4/catalog/tracks/501924/">
        <TEMPO Inizio="0.25" Bpm="174" Battito="1"/>
        <POSITION_MARK Name="Intro" Type="0" Start="1.5" Num="-1"/>
        </TRACK></COLLECTION><PLAYLISTS><NODE Name="ROOT" Type="0">
        <NODE Name="Repeats" Type="1" KeyType="0"><TRACK Key="43"/><TRACK Key="43"/></NODE>
        </NODE></PLAYLISTS></DJ_PLAYLISTS>"#;
    fs::write(&file, original)?;
    desk.import_source(&json!({"method":"choose"}))?;
    let clean = signal(
        &desk.root.join("LibraryOne/Tracks/Cove - Stars.wav"),
        24,
        false,
    )?;
    desk.music_request("music_add", &Value::Null)?;
    wait(&desk)?;
    for action in ["check", "refresh"] {
        if action == "refresh" {
            desk.import_source(&json!({"method":"refresh"}))?;
        }
        trigger(&desk, "music_check", Value::Null)?;
        let view = desk.collection();
        let link = &view["catalog"]["linked"];
        assert_eq!(link["lists"][0]["ids"], json!([clean, clean]));
        assert_eq!(link["items"][clean.to_string()]["cues"][0]["at"], 72000);
        let track = desk.lib.lookup(clean)?;
        assert_eq!(track.marks.cue, 72000.);
        assert_eq!(track.marks.grid, 12000.);
        assert_eq!(track.marks.bpm, 174.);
        assert_eq!(fs::read_to_string(&file)?, original);
    }
    Ok(())
}

#[test]
fn a_title_only_wave_needs_a_full_audio_match_before_use() -> Result<()> {
    let (_dir, desk, original) = lab()?;
    let tracks = desk.root.join("LibraryOne/Tracks");
    let wave = tracks.join("Still.wav");
    let copy = signal(&wave, 24, false)?;
    let other = signal(&tracks.join("Stars.wav"), 16, true)?;
    assert!(scan(&wave)?.artist.is_empty());
    desk.music_request("music_add", &Value::Null)?;
    wait(&desk)?;
    for enabled in [true, false, true] {
        trigger(&desk, "music_prefer", json!({"enabled":enabled}))?;
        let view = desk.collection();
        let auto = &view["catalog"]["beatport"]["automatic"];
        assert!(auto.get("501924").is_none());
        let selected = if enabled { copy } else { original };
        assert_eq!(auto["501923"]["edit"], json!(selected));
        assert_eq!(auto["501923"]["anchor"], json!(original));
        let linked = &view["catalog"]["linked"];
        let ids = linked["lists"][0]["ids"].as_array().unwrap();
        assert!(ids.contains(&json!(selected)));
        assert!(!ids.contains(&json!(other)));
        assert_eq!(
            linked["items"][selected.to_string()]["fields"]["Artist"],
            "Cove"
        );
        assert!(scan(&wave)?.artist.is_empty());
    }
    Ok(())
}

#[test]
fn a_missing_artist_cannot_disguise_a_muted_section() -> Result<()> {
    let (_dir, desk, original) = lab()?;
    let wave = desk.root.join("LibraryOne/Tracks/Still.wav");
    let alternative = signal(&wave, 24, true)?;
    desk.music_request("music_add", &Value::Null)?;
    wait(&desk)?;
    let view = desk.collection();
    let pick = &view["catalog"]["beatport"]["automatic"]["501923"];
    assert_eq!(pick["edit"], json!(original));
    assert_eq!(pick["other_edits"], true);
    assert!(desk.lib.lookup(alternative)?.artist.is_empty());
    Ok(())
}

#[test]
fn verified_copy_keeps_the_reference_cue_loop_and_bar_across_rebinds() -> Result<()> {
    let (_dir, desk, original) = lab()?;
    let db = desk.root.join("Imports/master.db");
    let mut source: Value = serde_json::from_slice(&fs::read(&db)?)?;
    let row = &mut source["items"]["rb:stream"];
    row["tempos"] = json!([{"Inizio":"0.25","Bpm":"174","Battito":"1"}]);
    row["cues"] = json!([
        {"key":"memory","name":"Beginning","at":72000,"kind":"cue"},
        {"key":"loop","name":"Repeat","at":96000,"end":144000,"slot":1,"kind":"loop"}
    ]);
    let raw = serde_json::to_vec(&source)?;
    fs::write(&db, &raw)?;
    desk.read_native("refresh", &Value::Null)?;
    let epoch = desk.native.summary()["epoch"].clone();
    desk.resolve_native(&json!({"key":"rb:local","epoch":epoch}))?;
    let path = desk.root.join("LibraryOne/Tracks/Cove - Still.wav");
    let best = padded_signal(&path, 24, false, 960)?;
    desk.music_request("music_add", &Value::Null)?;
    wait(&desk)?;
    for (prefer, id, lag) in [(true, best, 960), (false, original, 0), (true, best, 960)] {
        trigger(&desk, "music_prefer", json!({"enabled":prefer}))?;
        desk.read_native("refresh", &Value::Null)?;
        let view = desk.collection();
        let bp = &view["catalog"]["beatport"]["automatic"]["501923"];
        assert_eq!(bp["anchor"], json!(original));
        assert_eq!(bp["edit"], json!(id));
        assert_eq!(bp["offset"], lag);
        let link = &view["catalog"]["linked"];
        let points = &link["items"][id.to_string()]["cues"];
        assert_eq!(points[0]["at"], 72000 + lag);
        assert_eq!(points[1]["at"], 96000 + lag);
        assert_eq!(points[1]["end"], 144000 + lag);
        assert_eq!(points[1]["slot"], 1);
        let loaded = desk.lib.lookup(id)?;
        assert_eq!(loaded.marks.grid, f64::from(12000 + lag));
        assert_eq!(loaded.marks.cue, f64::from(72000 + lag));
        assert_eq!(loaded.marks.bpm, 174.);
        assert_eq!(fs::read(&db)?, raw);
    }

    // A subsequent scan cannot move the DJ's own grid and cue.
    {
        let mut data = desk.data.lock();
        let mut entries = desk.lib.entries.write();
        let row = entries.get_mut(&best).unwrap();
        let before = row.clone();
        row.marks.cue = 33333.;
        row.marks.grid = 4444.;
        data.catalog
            .local
            .entry(best)
            .or_default()
            .remember(&before, row);
    }
    desk.read_native("refresh", &Value::Null)?;
    let edited = desk.lib.lookup(best)?;
    assert_eq!(edited.marks.cue, 33333.);
    assert_eq!(edited.marks.grid, 4444.);
    Ok(())
}

#[test]
fn automatic_matches_respect_private_audio_without_locking_unrelated_tracks() -> Result<()> {
    let (_dir, desk, _) = lab()?;
    let pass = Pass {
        desk: &desk,
        epoch: desk.beatport.music.epoch.load(Ordering::Acquire),
    };
    let admit = |files| {
        pass.commit(
            files,
            Some(worker::Decisions {
                automatic: BTreeMap::new(),
                review: HashSet::new(),
            }),
            None,
            Some(desk.generation.load(Ordering::Acquire)),
        )
    };
    let example = |name: &str, damaged| -> Result<Entry> {
        let path = desk.root.join("LibraryTwo").join(name);
        signal(&path, 24, damaged)?;
        scan(&path)
    };
    let source = example("source.wav", true)?;
    let id = source.id;
    admit(vec![source.clone()])?;
    assert!(!desk.data.lock().catalog.protected(id));
    desk.library_request("privacy", &json!({"id":id,"private":true}))?;
    let protected = example("copy.wav", true)?;
    retag(&protected.path)?;
    let protected = scan(&protected.path)?;
    let copy = protected.id;
    assert_ne!(copy, id);
    let other = example("other.wav", false)?;
    let unrelated = other.id;
    admit(vec![source, protected, other])?;
    let view = desk.collection();
    let locks = &view["catalog"]["lock_sources"];
    assert_eq!(locks[id.to_string()], "track");
    assert_eq!(locks[copy.to_string()], "copy");
    assert!(locks[unrelated.to_string()].is_null());
    assert!(!desk.data.lock().catalog.protected(unrelated));
    desk.library_request("privacy", &json!({"id":copy,"private":false}))?;
    assert!(desk.collection()["catalog"]["lock_sources"][copy.to_string()].is_null());
    assert!(desk.data.lock().catalog.protected(id));
    Ok(())
}

#[test]
fn a_library_edit_during_a_pass_restarts_it_without_an_error() -> Result<()> {
    let (_dir, desk, _) = lab()?;
    let pass = Pass {
        desk: &desk,
        epoch: desk.beatport.music.epoch.load(Ordering::Acquire),
    };
    let seen = desk.generation.load(Ordering::Acquire);
    pass.commit(vec![], None, None, Some(seen))?;
    let late = pass.commit(vec![], None, None, Some(seen)).unwrap_err();
    assert!(worker::overtaken(&late), "{late:#}");
    Ok(())
}

#[test]
fn a_change_that_touches_no_recording_does_not_match_everything_again() -> Result<()> {
    let (_dir, desk, _) = lab()?;
    signal(&desk.root.join("LibraryOne/Tracks/Still.wav"), 24, false)?;
    trigger(&desk, "music_add", Value::Null)?;
    let turn = || desk.beatport.music.stepped.lock().turn(&desk);
    let matched = || {
        let worker = desk.beatport.music.stepped.lock();
        worker.cache.as_ref().unwrap().matched.unwrap()
    };
    let before = matched();
    // A finished upload marks its track as changed.
    desk.generation.fetch_add(1, Ordering::Relaxed);
    desk.beatport.music.phase("idle");
    assert!(turn());
    assert_eq!(matched(), before);
    // A new title is something to match.
    let id = desk.lib.list()[0].id;
    desk.lib.entries.write().get_mut(&id).unwrap().title = "Tides".into();
    desk.generation.fetch_add(1, Ordering::Relaxed);
    wait(&desk)?;
    assert_ne!(matched().0, before.0);
    Ok(())
}

#[test]
fn queued_work_reorders_by_id_and_embedded_title() {
    let job = |s: &str| queue::Job::new(PathBuf::from(s), String::new());
    let mut q = queue::Queue::new(vec![
        job("unrelated.wav"),
        job("501923_Cove - Still.flac"),
        job("misc.mp3"),
    ]);
    let mut focus = queue::Focus::default();
    focus.update(&json!({"rows":[{"id":"501923","title":"Still"}]}));
    q.focus(&focus);
    let first = q.peek().unwrap();
    assert!(first.path.ends_with("501923_Cove - Still.flac"));
    q.push(first);
    assert!(q.next().unwrap().1);
    let mut other = q.peek().unwrap();
    other.tags(&Entry {
        title: "Right Now".into(),
        artist: String::new(),
        key: String::new(),
        path: other.path.clone(),
        id: Id::default(),
        marks: Marks::default(),
        meta: Default::default(),
        tagged: false,
        has_grid: false,
    });
    q.push(other);
    focus.update(&json!({"rows":[{"title":"Right Now (Original Mix)"}]}));
    q.focus(&focus);
    assert!(q.next().unwrap().1);
}

fn retag(path: &Path) -> Result<Id> {
    let mut bytes = fs::read(path)?;
    bytes.extend(b"id3 \x04\0\0\0tags");
    let mut out = fs::File::create(path)?;
    out.write_all(&bytes)?;
    out.set_times(fs::FileTimes::new().set_modified(SystemTime::now() - Duration::from_secs(9)))?;
    drop(out);
    Ok(scan(path)?.id)
}

#[test]
fn a_retagged_file_in_a_watched_folder_keeps_its_cues_and_stays_shared() -> Result<()> {
    let (_dir, desk, _) = lab()?;
    let mut listener = sounds::Listener::default();
    let path = desk.root.join("LibraryOne/Tracks/Cove - Rain.wav");
    let old = signal(&path, 24, true)?;
    desk.music_request("music_privacy", &json!({"enabled":true}))?;
    desk.music_request("music_add", &Value::Null)?;
    wait(&desk)?;
    assert!(desk.data.lock().catalog.protected(old));
    assert_eq!(
        desk.collection()["catalog"]["lock_sources"][old.to_string()],
        "music_folder"
    );
    // Keep new files private, except for this one deliberately shared track.
    desk.library_request("privacy", &json!({"id":old,"private":false}))?;
    desk.library_request(
        "playlist",
        &json!({"action":"create","name":"Rain","id":old}),
    )?;
    desk.change(|data| data.catalog.local_cue(old, 4800, Some(1), "In".into()))?;
    while listener.turn(&desk) {}

    let new = retag(&path)?;
    assert_ne!(new, old);
    trigger(&desk, "music_check", Value::Null)?;
    {
        let data = desk.data.lock();
        let cat = &data.catalog;
        assert_eq!(cat.local[&new].cues[0].at, 4800);
        assert_eq!(cat.playlists[0].ids, [new.to_string()]);
        assert!(!cat.protected(new));
        assert!(!cat.visible_edit(old) && cat.visible_edit(new));
    }
    Ok(())
}

#[test]
fn music_status_omits_offline_and_unresolved_copies_from_both_counts() {
    let mut bp = beatport::Choices::default();
    for n in 1..=5 {
        let mut pick = matching::Pick::original(Id([n; 32]));
        if n != 1 {
            pick.reason = "audio".into();
        }
        bp.automatic.insert(n.to_string(), pick);
    }
    bp.review.extend(["3".into(), "5".into()]);
    bp.unavailable.extend([Id([4; 32]), Id([5; 32])]);
    assert_eq!(match_counts(&bp), (2, 1));
}

#[test]
fn old_folders_keep_their_policy_and_changing_it_does_not_unlock_existing_files() -> Result<()> {
    let (_dir, desk, _) = lab()?;
    desk.data
        .lock()
        .catalog
        .beatport
        .roots
        .push(desk.root.join("LibraryOne"));
    assert_eq!(desk.music_status()["private"], true);
    let prior = signal(&desk.root.join("LibraryOne/Tracks/One.wav"), 16, true)?;
    trigger(&desk, "music_check", Value::Null)?;
    assert!(desk.data.lock().catalog.protected(prior));
    let changed = trigger(&desk, "music_privacy", json!({"enabled":false}))?;
    assert_eq!(changed["private"], false);
    let other = signal(&desk.root.join("LibraryOne/Tracks/Two.wav"), 16, false)?;
    trigger(&desk, "music_check", Value::Null)?;
    let data = desk.data.lock();
    assert!(data.catalog.protected(prior));
    assert!(!data.catalog.protected(other));
    Ok(())
}
