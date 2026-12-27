use super::*;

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
            ..Default::default()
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
