use super::*;

#[test]
fn a_friends_track_finds_the_same_sound_and_never_a_private_file() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let mine = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    let title = lab.desk.lib.lookup(mine)?.title;
    let card = |id: Id, title: &str, sound: Option<String>| Card {
        id,
        title: title.into(),
        frames: pcm.len(),
        sound,
        ..Default::default()
    };
    let find = |lab: &Lab, card: Card| lab.desk.own_file(&card).map(|e| e.id);
    let other = Id([7; 32]);
    assert_eq!(find(&lab, card(mine, "Another", None)), Some(mine));
    // Not read yet: the title and the length say what to compare.
    assert!(lab.desk.sound(mine).is_none());
    let unread = card(other, &title, Some("another sound".into()));
    assert_eq!(find(&lab, unread.clone()), Some(mine));
    let longer = Card {
        frames: pcm.len() * 2,
        ..unread.clone()
    };
    assert_eq!(find(&lab, longer), None);
    lab.listen();
    assert_eq!(find(&lab, unread), None, "known to be another sound");
    let sound = lab.desk.sound(mine);
    assert!(sound.is_some());
    let copy = card(other, "Another", sound);
    assert_eq!(find(&lab, copy.clone()), Some(mine));

    // A tag edit: the friend still has the older file.
    lab.write("Rain.wav", &wav(&pcm, RATE, "Rain (Extended Mix)"))?;
    lab.import()?;
    lab.listen();
    let new = scan(&lab.path("Rain.wav"))?.id;
    assert_eq!(find(&lab, card(mine, &title, None)), Some(new));

    lab.desk
        .library_request("privacy", &json!({"id":new,"private":true}))?;
    assert_eq!(find(&lab, copy), None);
    Ok(())
}

#[test]
fn a_loaded_track_waits_until_it_leaves_the_deck() -> Result<()> {
    let mut lab = Lab::new()?;
    let pcm = tone(3);
    let old = lab.add("Rain.wav", &wav(&pcm, RATE, "Rain"))?;
    lab.work(old)?;
    lab.listen();
    lab.load(old)?;
    let new = lab.add("Rain.wav", &wav(&pcm, RATE, "New title"))?;
    assert!(lab.private(new) && lab.cues(new).is_empty());
    // A cue set now belongs to the version on the deck, and still arrives.
    lab.desk
        .change(|data| data.catalog.local_cue(old, 96_000, None, "Late".into()))?;
    lab.load(new)?;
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
    assert!(e.has_grid);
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
