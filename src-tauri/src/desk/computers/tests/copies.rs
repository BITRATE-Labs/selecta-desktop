//! What a copied track adds to a local library.
use super::*;

/// A row as another computer sends it, and a verified file for it.
fn received(desk: &Desk, seed: u32, analysis: Analysis) -> (Row, Entry) {
    let path = desk.root.join(format!("copy-{seed}.wav"));
    recording(&path, seed, 2);
    let entry = scan(&path).unwrap();
    let row = Row {
        id: entry.id.to_string(),
        title: "Tide".into(),
        artist: String::new(),
        key: "8A".into(),
        bpm: None,
        audio: None,
        analysis: Some(analysis),
    };
    (row, entry)
}
fn analysis(cues: Vec<Cue>) -> Analysis {
    Analysis {
        marks: Marks {
            bpm: 172.,
            grid: 512.,
            cue: 4000.,
            ..Marks::default()
        },
        has_grid: true,
        tagged: true,
        notes: Edits {
            cues,
            ..Edits::default()
        },
    }
}

#[test]
fn marks_past_the_end_do_not_refuse_the_file() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "travel");
    let mut sent = analysis(vec![
        cue("a", 9000, None, 0),
        cue("out", 90_000, Some(100_000), 1),
        cue("gone", 96_000, None, 2),
    ]);
    sent.marks.drop = 96_000.;
    sent.notes.primary_drop = Some(96_000);
    let (row, entry) = received(&desk, 1, sent);
    // A playlist package keeps the strict rule.
    let mut strict = entry.clone();
    assert!(catalog::playlist_package::apply_analysis(&mut strict, &row).is_err());
    let id = desk.import_track(&row, entry, None)?;
    let kept = desk.lib.lookup(id)?;
    assert_eq!(
        (kept.marks.grid, kept.marks.cue, kept.marks.drop),
        (512., 4000., 0.)
    );
    let data = desk.data.lock();
    let notes = &data.catalog.local[&id];
    let cues: Vec<_> = notes.cues.iter().map(|c| (c.at, c.end)).collect();
    assert_eq!(cues, [(9000, None), (90_000, Some(96_000))]);
    assert_eq!(notes.primary_drop, None);
    Ok(())
}

#[test]
fn a_sync_before_the_file_keeps_its_keys_and_accepts_the_other_cues() -> Result<()> {
    use selecta_desk::written::When;
    let root = tempfile::tempdir()?;
    let d = desk(root.path(), "new");
    for (seed, existing) in [(31, true), (33, false)] {
        let (row, entry) = received(
            &d,
            seed,
            analysis(vec![
                cue("changed", 1000, None, 0),
                cue("gone", 2000, None, 1),
                cue("other", 3000, None, 2),
            ]),
        );
        let id = entry.id;
        if existing {
            d.lib.entries.write().insert(id, entry.clone());
        }
        {
            let mut data = d.data.lock();
            let notes = data.catalog.notes.entry(id.to_string()).or_default();
            for key in ["changed", "gone"] {
                notes.when.insert(key.into(), When::default());
            }
            data.catalog.local.insert(
                id,
                Edits {
                    cues: vec![cue("changed", 2400, None, 0)],
                    ..Default::default()
                },
            );
        }
        assert!(d.completes(&entry, row.analysis.as_ref().unwrap()));
        d.import_track(&row, entry, None)?;
        let data = d.data.lock();
        let cues = &data.catalog.local[&id].cues;
        assert_eq!(
            cues,
            &[cue("changed", 2400, None, 0), cue("other", 3000, None, 2)]
        );
    }
    Ok(())
}

#[test]
fn a_track_already_here_still_gets_the_cues_it_lacks() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "travel");
    let sent = || analysis(vec![cue("a", 9000, None, 0)]);
    for (seed, edited) in [(1, false), (2, true)] {
        let (row, mut own) = received(&desk, seed, sent());
        own.marks.bpm = 87.;
        own.marks.grid = 100.;
        (own.has_grid, own.tagged) = (true, true);
        let id = own.id;
        desk.lib.entries.write().insert(id, own.clone());
        if edited {
            // The DJ moved the grid here. That says nothing about cues.
            let mut notes = Edits {
                manual: true,
                ..Edits::default()
            };
            notes.pinned.insert(selecta_desk::catalog::Field::Grid);
            desk.data.lock().catalog.local.insert(id, notes);
        }
        assert!(!desk.complete_track(id) && desk.completes(&own, &sent()));
        desk.import_track(&row, own, None)?;
        let kept = desk.lib.lookup(id)?;
        assert_eq!(
            (kept.marks.bpm, kept.marks.grid, kept.marks.cue),
            (87., 100., 4000.)
        );
        assert!(desk.complete_track(id) && !desk.completes(&kept, &sent()));
        let mut data = desk.data.lock();
        let notes = data.catalog.local.get_mut(&id).unwrap();
        assert_eq!((notes.cues[0].at, notes.manual), (9000, edited));
        // Cues deleted here stay deleted.
        if !edited {
            notes.cues.clear();
            drop(data);
            assert!(desk.complete_track(id));
        }
    }
    // A tempo from a tag is no grid, and hot cues here win.
    let (row, mut own) = received(&desk, 3, sent());
    own.tagged = true;
    let id = own.id;
    desk.lib.entries.write().insert(id, own.clone());
    let mine = Edits {
        cues: vec![cue("mine", 700, None, 0)],
        ..Edits::default()
    };
    desk.data.lock().catalog.local.insert(id, mine);
    assert!(!desk.complete_track(id));
    desk.import_track(&row, own, None)?;
    let kept = desk.lib.lookup(id)?;
    assert_eq!(
        (kept.marks.grid, kept.marks.cue, kept.has_grid),
        (512., 0., true)
    );
    assert_eq!(desk.data.lock().catalog.local[&id].cues[0].at, 700);
    Ok(())
}

#[test]
fn a_copy_shows_a_track_that_an_unlinked_library_left_hidden() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "travel");
    let (row, entry) = received(&desk, 1, analysis(vec![]));
    let mut hidden = entry.clone();
    hidden.path = desk.root.join("gone.wav");
    desk.lib.entries.write().insert(entry.id, hidden);
    desk.data.lock().catalog = serde_json::from_value(json!({"linked_only":[entry.id]}))?;
    let shown = || desk.collection()["songs"].as_array().unwrap().len();
    assert_eq!(shown(), 0);
    fs::create_dir(desk.root.join("collection.tmp"))?;
    assert!(desk.import_track(&row, entry.clone(), None).is_err());
    assert_eq!(shown(), 0);
    assert!(!desk.private(entry.id));
    fs::remove_dir(desk.root.join("collection.tmp"))?;
    desk.import_track(&row, entry, None)?;
    assert_eq!(shown(), 1);
    Ok(())
}

#[test]
fn a_failed_import_keeps_a_mark_set_during_the_save() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "travel");
    // One track is new. The other was here without cues or a file.
    for (seed, here) in [(1, false), (2, true)] {
        let (row, entry) = received(&desk, seed, analysis(vec![cue("a", 9000, None, 0)]));
        let id = entry.id;
        if here {
            let mut old = entry.clone();
            old.path = desk.root.join("gone.wav");
            desk.lib.entries.write().insert(id, old);
        }
        fs::create_dir(desk.root.join("collection.tmp"))?;
        let disk = desk.disk.lock();
        std::thread::scope(|s| -> Result<()> {
            let saving = s.spawn(|| desk.import_track(&row, entry.clone(), None));
            let end = Instant::now() + Duration::from_secs(30);
            // The import shows once its save has let go of the library.
            while !desk.data.lock().catalog.local.contains_key(&id) {
                ensure!(Instant::now() < end, "No import");
                std::thread::sleep(Duration::from_millis(1));
            }
            // What `mark_soon` and a hot cue pad change.
            {
                let mut data = desk.data.lock();
                desk.lib.entries.write().get_mut(&id).unwrap().marks.cue = 7000.;
                let notes = data.catalog.local.get_mut(&id).unwrap();
                notes.cues.push(cue("mine", 800, None, 1));
            }
            drop(disk);
            assert!(saving.join().unwrap().is_err());
            Ok(())
        })?;
        fs::remove_dir(desk.root.join("collection.tmp"))?;
        let kept = desk.lib.lookup(id)?;
        assert_eq!(kept.marks.cue, 7000.);
        assert_eq!(kept.path.ends_with("gone.wav"), here);
        assert_eq!(desk.data.lock().catalog.local[&id].cues.len(), 2);
    }
    Ok(())
}

#[test]
fn a_copied_track_keeps_what_this_library_has_and_its_privacy_here() -> Result<()> {
    let home = home(2);
    let source = home.desk.original(&home.own.to_string())?;
    let row = |analysis: Analysis| Row {
        id: home.own.to_string(),
        title: "Tide".into(),
        artist: String::new(),
        key: "8A".into(),
        bpm: None,
        audio: None,
        analysis: Some(analysis),
    };
    let copy = |desk: &Desk, name: &str| -> Result<Entry> {
        let path = desk.root.join(name);
        fs::copy(home.root.path().join("own.wav"), &path)?;
        scan(&path)
    };
    let travel = desk(home.root.path(), "travel");
    // A failed save leaves no track or cues behind.
    fs::create_dir(travel.root.join("collection.tmp"))?;
    let entry = copy(&travel, "a.wav")?;
    assert!(
        travel
            .import_track(&row(source.analysis.clone()), entry.clone(), None)
            .is_err()
    );
    assert!(travel.lib.list().is_empty());
    assert_eq!(travel.data.lock().catalog.local.len(), 0);
    fs::remove_dir(travel.root.join("collection.tmp"))?;

    travel.import_track(&row(source.analysis.clone()), entry, None)?;
    let added = travel.lib.lookup(home.own)?;
    assert_eq!((added.marks, added.has_grid), (source.entry.marks, true));
    let cues = |desk: &Desk| desk.data.lock().catalog.local[&home.own].cues.clone();
    assert_eq!(cues(&travel), cues(&home.desk));
    // Only a mark set here keeps it out of rooms, also after a later copy.
    assert!(!travel.private(home.own));
    travel.library_request("privacy", &json!({"id":home.own,"private":true}))?;
    travel.import_track(&row(source.analysis.clone()), added, None)?;
    assert!(travel.private(home.own));

    // This computer knows the track from its own linked library, but the
    // file is gone. The copy restores it without touching the grid or cues.
    let other = desk(home.root.path(), "other");
    let mut mine = scan(&home.root.path().join("own.wav"))?;
    mine.path = other.root.join("gone.wav");
    mine.title = "Mine".into();
    mine.marks.bpm = 87.;
    (mine.tagged, mine.has_grid) = (true, true);
    other.lib.entries.write().insert(home.own, mine);
    other.data.lock().catalog.linked = Some(serde_json::from_value(json!({
        "file":"x.xml","stamp":"1","lists":[],"missing":0,"skipped_refs":0,
        "items":{home.own.to_string():{"cues":[cue("hot-0", 700, None, 0)]}}}))?);
    assert!(!other.complete_track(home.own));
    let entry = copy(&other, "b.wav")?;
    other.import_track(&row(source.analysis), entry.clone(), None)?;
    let kept = other.lib.lookup(home.own)?;
    assert_eq!((kept.path, kept.title.as_str()), (entry.path, "Mine"));
    assert_eq!((kept.marks.bpm, kept.marks.cue), (87., 0.));
    assert!(!other.data.lock().catalog.local.contains_key(&home.own));
    assert!(other.complete_track(home.own));
    Ok(())
}

#[test]
fn copies_slow_down_during_a_set() {
    let root = tempfile::tempdir().unwrap();
    let desk = desk(root.path(), "travel");
    assert!(!desk.in_a_set());
    {
        let mode = desk.mode.lock();
        mode.session().unwrap().live.lock().mix.board.decks[0].playing = true;
    }
    assert!(desk.in_a_set());
    let mut pace = Pace(Instant::now());
    let time = |pace: &mut Pace, careful| {
        let started = Instant::now();
        (0..3).for_each(|_| pace.wait(careful, BLOCK as u64));
        started.elapsed()
    };
    // The first goes at once, then one block each quarter second.
    assert!(time(&mut pace, true) >= Duration::from_millis(480));
    assert!(time(&mut pace, false) < Duration::from_millis(100));
}

#[cfg(windows)]
#[test]
fn secrets_are_sealed_and_an_unreadable_file_is_set_aside() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "home");
    desk.keep_computer("Laptop", &[7; 32], true)?;
    let bytes = fs::read(desk.root.join(FILE))?;
    assert!(!bytes.windows(6).any(|w| w == b"Laptop"));
    assert!(!desk.computers_view()?.to_string().contains("secret"));
    // A backup tool that holds the file for a moment must not unpair anything.
    {
        use std::os::windows::fs::OpenOptionsExt;
        let _held = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(desk.root.join(FILE))?;
        assert!(desk.keep_computer("Tablet", &[9; 32], true).is_err());
    }
    assert_eq!(read_book(&desk.root)?[0].name, "Laptop");
    // Nor may a removal it kept from being saved end the next link.
    {
        use std::os::windows::fs::OpenOptionsExt;
        let _held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(desk.root.join(FILE))?;
        assert!(desk.drop_computer(|_| true, false).is_err());
    }
    assert!(desk.paired(&desk.keep_computer("Laptop", &[9; 32], true)?.id));
    assert_eq!(read_book(&desk.root)?.len(), 1);
    for damage in [b"damaged", b"another"] {
        fs::write(desk.root.join(FILE), damage)?;
        assert!(desk.computers_view().is_err());
        desk.keep_computer("Laptop", &[8; 32], false)?;
        assert_eq!(read_book(&desk.root)?.len(), 1);
    }
    let mut aside: Vec<_> = fs::read_dir(&desk.root)?
        .flatten()
        .filter(|f| {
            f.file_name()
                .to_string_lossy()
                .starts_with("computers.unreadable-")
        })
        .map(|f| fs::read(f.path()).unwrap())
        .collect();
    aside.sort();
    assert_eq!(aside, [b"another", b"damaged"]);
    Ok(())
}

#[test]
fn in_a_room_a_copied_track_loads_and_a_private_one_does_not() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "travel");
    let (row, entry) = received(&desk, 1, analysis(vec![]));
    let id = desk.import_track(&row, entry, None)?;
    desk.mode.lock().session()?.status.lock().group = Some(Default::default());
    let load = |side: usize| {
        let click = json!({"side":side,"before":0,"emptyOnly":true});
        let r = desk.reserve_computer(&click)?;
        desk.load_copy(&click, r, |_| Ok(id))
    };
    assert_eq!(load(0)?, json!(id));
    loaded(&desk, 0, id);
    desk.library_request("privacy", &json!({"id":id,"private":true}))?;
    let error = load(1).unwrap_err().to_string();
    assert!(error.contains("private"), "{error}");
    Ok(())
}
