use super::*;
use crate::exchange::Cue;

/// Two seconds or more of generated 16-bit noise. Each seed is another edit.
fn recording(path: &Path, seed: u32, seconds: u32) -> Id {
    let bytes = 48000 * 2 * seconds;
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + bytes).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wav.extend(48000u32.to_le_bytes());
    wav.extend(96000u32.to_le_bytes());
    wav.extend(b"\x02\0\x10\0data");
    wav.extend(bytes.to_le_bytes());
    let mut n = seed;
    wav.extend((0..bytes / 2).flat_map(|_| {
        n = n.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        ((n >> 20) as i16).to_le_bytes()
    }));
    fs::write(path, wav).unwrap();
    scan(path).unwrap().id
}
fn cue(key: &str, at: u64, end: Option<u64>, slot: usize) -> Cue {
    Cue {
        key: key.into(),
        name: key.to_uppercase(),
        at,
        end,
        slot: Some(slot),
        kind: if end.is_some() { "loop" } else { "cue" }.into(),
        art: None,
    }
}
fn desk(root: &Path, name: &str) -> Arc<Desk> {
    Desk::new(root.join(name), root.to_owned(), format!("auto-{name}")).unwrap()
}
pub(in crate::desk) struct Home {
    pub root: tempfile::TempDir,
    pub desk: Arc<Desk>,
    /// In Selecta's library, with a grid, hot cue and loop.
    pub own: Id,
    /// Only in the linked index, as rb:1.
    pub linked: Id,
}
pub(in crate::desk) fn home(seconds: u32) -> Home {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("home");
    fs::create_dir_all(dir.join("Imports")).unwrap();
    let file = |n: &str| root.path().join(format!("{n}.wav"));
    let own = recording(&file("own"), 1, seconds);
    let linked = recording(&file("linked"), 2, seconds);
    recording(&file("secret"), 3, 2);
    let row = |n: &str| {
        json!({"fields":{"Location":file(n),"Name":n,"Artist":"Lake","AverageBpm":"174"},
        "tempos":[{"Bpm":"174","Inizio":"0.5","Battito":"1"}],
        "cues":[cue("hot-0", 9000, None, 0)]})
    };
    let index = json!({"schema":1,"folders":0,"skipped_refs":0,
        "items":{"rb:1":row("linked"),"rb:2":row("secret"),
            "rb:3":{"fields":{"Name":"Cloud"},"issue":"Streaming track"}},
        "lists":[{"key":"rk-list-1","name":"Dubs","folder":[],"ids":["rb:2"]}]});
    fs::write(
        dir.join("Imports/master.db"),
        serde_json::to_vec(&index).unwrap(),
    )
    .unwrap();
    let desk = desk(root.path(), "home");
    let mut entry = scan(&file("own")).unwrap();
    entry.title = "Tide".into();
    entry.marks = Marks {
        bpm: 172.,
        grid: 512.,
        cue: 4000.,
        drop: 48000.,
        bar_offset: 1,
        ..Marks::default()
    };
    (entry.tagged, entry.has_grid) = (true, true);
    desk.lib.entries.write().insert(own, entry);
    let notes = Notes {
        cues: vec![cue("a", 5000, None, 0), cue("b", 9000, Some(18000), 1)],
        ..Notes::default()
    };
    desk.data.lock().catalog.local.insert(own, notes);
    desk.library_request("xml", &json!({"method":"connect"}))
        .unwrap();
    desk.library_request("privacy", &json!({"key":"rk-list-1","private":true}))
        .unwrap();
    Home {
        root,
        desk,
        own,
        linked,
    }
}
fn ask(reader: &mut Reader, request: Value) -> Value {
    let (reply, bytes) = reader.reply(request);
    let mut reply = json!(reply);
    reply["bytes"] = json!(bytes.len());
    reply
}

/// The tray keeps the library's place without answering paired computers.
#[cfg(windows)]
#[test]
fn the_tray_serves_no_paired_computer() -> Result<()> {
    let root = tempfile::tempdir()?;
    let window = desk(root.path(), "home");
    window.keep_computer("Travel", &[7; 32], true)?;
    drop(window);
    let folder = root.path().join("home");
    // No test name: a named desk never serves anyway.
    let tray = Desk::open(folder, root.path().into(), String::new(), true)?;
    assert_eq!(read_book(&tray.root)?.len(), 1);
    assert!(tray.computers.serving.lock().is_empty());
    assert_eq!(Arc::weak_count(&tray), 0);
    Ok(())
}
#[test]
fn reading_for_another_computer_adds_nothing_and_withholds_private_tracks() -> Result<()> {
    let home = home(2);
    let desk = &home.desk;
    let saved = fs::read(desk.root.join("collection.json"))?;
    let mut reader = Reader::new(Arc::downgrade(desk));
    // An open review, a load or a join holds the mode. None may block this.
    let session = desk.mode.lock();
    let list = ask(&mut reader, json!({"op":"list","offset":0,"later":1}));
    let rows = list["rows"].as_array().unwrap();
    let titles: Vec<_> = rows.iter().map(|r| r["title"].as_str().unwrap()).collect();
    assert_eq!(titles, ["Cloud", "linked", "Tide"]);
    assert_eq!((&list["total"], &list["withheld"]), (&json!(3), &json!(1)));
    assert_eq!(rows[0]["unavailable"], "Streaming track");
    assert!(rows[1].get("id").is_none() && rows[1].get("unavailable").is_none());

    let track = ask(&mut reader, json!({"op":"track","key":"rb:1"}));
    assert_eq!(track["id"], json!(home.linked));
    assert_eq!(track["marks"]["bpm"], 174.);
    assert_eq!(track["marks"]["grid"], 24000.);
    assert_eq!(track["notes"]["cues"][0]["at"], 9000);
    drop(session);
    assert_eq!(desk.lib.list().len(), 1);
    assert_eq!(saved, fs::read(desk.root.join("collection.json"))?);
    // Neither replies nor errors name a file on this computer.
    let folder = home.root.path().file_name().unwrap().to_str().unwrap();
    for reply in [&list, &track] {
        assert!(!reply.to_string().contains(folder));
    }

    let block = |offset: u64, id: &Value| json!({"op":"block","transfer":id,"offset":offset});
    let id = &track["transfer"];
    assert_eq!(ask(&mut reader, block(0, id))["bytes"], json!(192044));
    let own = home.root.path().join("own.wav");
    for bad in [
        block(1, id),
        block(BLOCK as u64, id),
        block(0, &json!("0")),
        json!({"op":"block","transfer":own,"offset":0}),
        json!({"op":"track","key":own}),
        json!({"op":"track","key":"rb:2"}),
        json!({"op":"track","key":"rb:3"}),
        json!({"op":"added later"}),
        json!([]),
    ] {
        let reply = ask(&mut reader, bad);
        assert_eq!(
            (&reply["op"], &reply["bytes"]),
            (&json!("error"), &json!(0))
        );
        assert!(!reply["message"].as_str().unwrap().is_empty());
        assert!(!reply.to_string().contains(folder));
    }
    // A transfer id belongs to one connection and follows later changes.
    let mut other = Reader::new(Arc::downgrade(desk));
    assert_eq!(ask(&mut other, block(0, id))["op"], "error");
    let own = ask(&mut reader, json!({"op":"track","key":home.own}));
    desk.library_request("privacy", &json!({"id":home.own,"private":true}))?;
    assert_eq!(ask(&mut reader, block(0, &own["transfer"]))["op"], "error");
    assert_eq!(
        ask(&mut reader, json!({"op":"track","key":home.own}))["op"],
        "error"
    );
    reader
        .transfers
        .values_mut()
        .for_each(|t| t.used -= TRANSFER);
    assert_eq!(ask(&mut reader, block(0, id))["op"], "error");
    Ok(())
}

#[test]
fn a_private_file_stays_private_after_its_tags_change() -> Result<()> {
    let home = home(2);
    let desk = &home.desk;
    let load = || {
        let epoch = desk.collection()["native"]["epoch"].clone();
        desk.resolve_native(&json!({"key":"rb:1","epoch":epoch}))
    };
    load()?;
    let private =
        |id: Id, on: bool| desk.library_request("privacy", &json!({"id":id,"private":on}));
    private(home.linked, true)?;
    let mut reader = Reader::new(Arc::downgrade(desk));
    let mut check = |shown: bool| {
        let list = ask(&mut reader, json!({"op":"list","offset":0}));
        let rows = list["rows"].as_array().unwrap();
        assert_eq!(rows.iter().any(|r| r["title"] == "linked"), shown);
        assert_eq!(list["withheld"], if shown { 1 } else { 2 });
        let track = ask(&mut reader, json!({"op":"track","key":"rb:1"}));
        assert_eq!(track["op"], if shown { "track" } else { "error" });
        list
    };
    check(false);
    // Another tag chunk: new bytes and a new hash for the same recording.
    let path = home.root.path().join("linked.wav");
    let mut file = fs::OpenOptions::new().append(true).open(&path)?;
    file.write_all(b"LIST\x04\0\0\0INFO")?;
    drop(file);
    let id = scan(&path)?.id;
    assert_ne!(id, home.linked);
    check(false);
    desk.library_request("xml", &json!({"method":"refresh"}))?;
    check(false);
    // Loading the new version at home doesn't share it either.
    load()?;
    check(false);
    assert_eq!(
        ask(
            &mut Reader::new(Arc::downgrade(desk)),
            json!({"op":"track","key":id})
        )["op"],
        "error"
    );
    // The owner can still lift the mark from the row the library shows.
    private(id, false)?;
    let mut reader = Reader::new(Arc::downgrade(desk));
    assert_eq!(
        ask(&mut reader, json!({"op":"track","key":id}))["op"],
        "track"
    );
    Ok(())
}

#[test]
fn another_computers_list_has_limits() -> Result<()> {
    let page = |n: usize| -> Vec<Listed> {
        (0..n)
            .map(|_| Listed {
                key: "rb:1".into(),
                title: "\u{7}T".repeat(1000),
                bpm: Some(-1.),
                ..Default::default()
            })
            .collect()
    };
    let (mut rows, mut size) = (vec![], 0);
    add_page(&mut rows, &mut size, page(PAGE), PAGE + 1)?;
    assert_eq!((rows[0].title.len(), rows[0].bpm), (160, None));
    assert_eq!(size, PAGE * 164);
    // More rows than it announced, too long a page, too long a list.
    assert!(add_page(&mut rows, &mut size, page(2), PAGE + 1).is_err());
    assert!(add_page(&mut vec![], &mut 0, page(PAGE + 1), MAX_ROWS).is_err());
    assert!(add_page(&mut vec![], &mut 0, page(1), usize::MAX).is_err());
    assert!(add_page(&mut vec![], &mut (MAX_LIST - 10), page(1), 1).is_err());
    Ok(())
}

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
        notes: Notes {
            cues,
            ..Notes::default()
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
    let id = desk.import_track(&row, entry)?;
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
            let mut notes = Notes {
                manual: true,
                ..Notes::default()
            };
            notes.pinned.insert(selecta_desk::catalog::Field::Grid);
            desk.data.lock().catalog.local.insert(id, notes);
        }
        assert!(!desk.complete_track(id) && desk.completes(&own, &sent()));
        desk.import_track(&row, own)?;
        let kept = desk.lib.lookup(id)?;
        assert_eq!(
            (kept.marks.bpm, kept.marks.grid, kept.marks.cue),
            (87., 100., 4000.)
        );
        assert!(desk.complete_track(id) && !desk.completes(&kept, &sent()));
        assert!(!desk.private(id), "It was here before");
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
    let mine = Notes {
        cues: vec![cue("mine", 700, None, 0)],
        ..Notes::default()
    };
    desk.data.lock().catalog.local.insert(id, mine);
    assert!(!desk.complete_track(id));
    desk.import_track(&row, own)?;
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
    assert!(desk.import_track(&row, entry.clone()).is_err());
    assert_eq!(shown(), 0);
    assert!(!desk.private(entry.id));
    fs::remove_dir(desk.root.join("collection.tmp"))?;
    desk.import_track(&row, entry)?;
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
            let saving = s.spawn(|| desk.import_track(&row, entry.clone()));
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
        assert_eq!(desk.private(id), !here, "A new copy stays out of rooms");
    }
    Ok(())
}

#[test]
fn a_copied_track_keeps_what_this_library_has_and_stays_out_of_rooms() -> Result<()> {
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
    // A failed save leaves no track, cues or privacy mark behind.
    fs::create_dir(travel.root.join("collection.tmp"))?;
    let entry = copy(&travel, "a.wav")?;
    assert!(
        travel
            .import_track(&row(source.analysis.clone()), entry.clone())
            .is_err()
    );
    assert!(travel.lib.list().is_empty());
    assert_eq!(travel.data.lock().catalog.local.len(), 0);
    assert!(!travel.private(home.own));
    fs::remove_dir(travel.root.join("collection.tmp"))?;

    travel.import_track(&row(source.analysis.clone()), entry)?;
    let added = travel.lib.lookup(home.own)?;
    assert_eq!((added.marks, added.has_grid), (source.entry.marks, true));
    let cues = |desk: &Desk| desk.data.lock().catalog.local[&home.own].cues.clone();
    assert_eq!(cues(&travel), cues(&home.desk));
    assert!(!travel.data.lock().catalog.visible_edit(home.own));
    // Sharing it is the owner's choice, and a later copy keeps that choice.
    travel.library_request("privacy", &json!({"id":home.own,"private":false}))?;
    travel.import_track(&row(source.analysis.clone()), added)?;
    assert!(travel.data.lock().catalog.visible_edit(home.own));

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
    other.import_track(&row(source.analysis), entry.clone())?;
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
    let kept = desk.keep_computer("Laptop", &[7; 32], true)?;
    let bytes = fs::read(desk.root.join(FILE))?;
    assert!(!bytes.windows(6).any(|w| w == b"Laptop"));
    assert!(!desk.computers_view()?.to_string().contains("secret"));
    assert!(
        desk.computer(&kept.id).is_err(),
        "Home has nothing to browse"
    );
    desk.remove_computer(&kept.id)?;
    assert!(read_book(&desk.root)?.is_empty());
    // A backup tool that holds the file for a moment must not unpair anything.
    desk.keep_computer("Laptop", &[7; 32], true)?;
    {
        use std::os::windows::fs::OpenOptionsExt;
        let _held = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(desk.root.join(FILE))?;
        assert!(desk.keep_computer("Tablet", &[9; 32], true).is_err());
    }
    assert_eq!(read_book(&desk.root)?[0].name, "Laptop");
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

/// Wait until the deck holds `id`, decoded, and no load is still on its way to
/// the mixer.
fn loaded(desk: &Desk, side: usize, id: Id) -> selecta_engine::Deck {
    let end = Instant::now() + Duration::from_secs(10);
    loop {
        let (d, now) = {
            let mode = desk.mode.lock();
            let live = mode.session().unwrap().live.lock();
            (
                live.mix.forecast().2.decks[side],
                live.mix.board.decks[side],
            )
        };
        if d.id == id && d.ready() && now.rev == d.rev && now.ready() {
            return d;
        }
        assert!(Instant::now() < end, "Load never completed");
        std::thread::sleep(Duration::from_millis(2));
    }
}

#[test]
fn a_remote_load_holds_a_free_deck_and_never_replaces_a_changed_one() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "travel");
    let add = |name: &str, seed| {
        let path = root.path().join(name);
        let id = recording(&path, seed, 2);
        desk.lib.entries.write().insert(id, scan(&path).unwrap());
        id
    };
    let (a, b) = (add("a.wav", 1), add("b.wav", 2));
    let free = json!({"side":0,"before":0,"emptyOnly":true,"muteOnLoad":true});
    let rev = || desk.mode.lock().session().unwrap().planned().decks[0].rev;

    // Two double-clicks before either copy ends take two decks. The desk can
    // offer both to an explicit load, but not to another double-click.
    let first = desk.reserve_computer(&free)?;
    let second = desk.reserve_computer(&free)?;
    assert_eq!((first.side, second.side), (0, 1));
    assert!(desk.checking(0) && desk.checking(1) && !desk.checking(2));
    // The screen skips them too, without refusing an explicit load.
    let view = desk.snapshot(false);
    assert_eq!(
        view["copying"],
        json!([true, true, false, false, false, false, false, false])
    );
    assert_eq!(view["checking"], Value::Null);
    assert_eq!(
        desk.load_copy(&free, second, |current| {
            assert!(current());
            Ok(b)
        })?,
        json!(b)
    );
    loaded(&desk, 1, b);
    // An explicit local load wins, and the copy is told to stop.
    let select = json!({"cmd":"control","change":{"op":"select","side":0,"value":0,"id":b}});
    let result = desk.load_copy(&free, first, |current| {
        assert!(current());
        desk.command(select.clone())?;
        assert!(!current());
        Ok(a)
    })?;
    assert_eq!(result, Value::Null);
    loaded(&desk, 0, b);

    // So does another copy for that deck, and a load that starts muted.
    let third = desk.reserve_computer(&free)?.side;
    let click = |mute: bool| json!({"side":third,"before":0,"muteOnLoad":mute});
    let older = desk.reserve_computer(&click(false))?;
    let newer = desk.reserve_computer(&click(false))?;
    let result = desk.load_copy(&click(false), older, |current| {
        assert!(!current());
        Ok(a)
    })?;
    assert_eq!(result, Value::Null);
    let muted = json!({"cmd":"control","change":{"op":"select","side":third,"value":0,"id":b,"mute_on_load":true}});
    let result = desk.load_copy(&click(false), newer, |current| {
        desk.command(muted)?;
        assert!(!current());
        Ok(a)
    })?;
    assert_eq!(result, Value::Null);
    loaded(&desk, third, b);

    // A paused deck stays usable while the copy runs. Its load still lands.
    let onto = json!({"side":0,"before":rev()});
    let kept = desk.reserve_computer(&onto)?;
    assert!(!desk.checking(0));
    assert_eq!(desk.load_copy(&onto, kept, |_| Ok(a))?, json!(a));
    loaded(&desk, 0, a);

    // Another track on it means the copy no longer has a deck.
    let onto = json!({"side":0,"before":rev()});
    let late = desk.reserve_computer(&onto)?;
    let error = desk
        .load_copy(&onto, late, |current| {
            desk.command(select.clone())?;
            loaded(&desk, 0, b);
            assert!(!current());
            Ok(a)
        })
        .map(|v| assert_eq!(v, Value::Null));
    assert!(error.is_ok());
    assert_eq!(
        desk.mode.lock().session()?.planned().decks[0].id,
        b,
        "The newer choice stays"
    );

    // Nor does a finished copy replace a deck that started meanwhile.
    let onto = json!({"side":0,"before":rev()});
    let late = desk.reserve_computer(&onto)?;
    let error = desk
        .load_copy(&onto, late, |_| {
            let d = desk.mode.lock().session()?.planned().decks[0];
            desk.command(json!({"cmd":"control","change":
                {"op":"play","side":0,"value":1,"id":d.id,"rev":d.rev}}))?;
            let end = Instant::now() + Duration::from_secs(10);
            while !desk.mode.lock().session()?.planned().decks[0].playing {
                ensure!(Instant::now() < end, "It never started");
                std::thread::sleep(Duration::from_millis(1));
            }
            Ok(a)
        })
        .unwrap_err();
    assert!(error.to_string().contains("in your library"), "{error}");
    assert!(desk.reserve_computer(&onto).is_err(), "Pause it first");
    // A failed copy frees its deck.
    let next = desk.reserve_computer(&free)?;
    let side = next.side;
    assert!(desk.load_copy(&free, next, |_| bail!("Offline")).is_err());
    assert!(!desk.checking(side));
    Ok(())
}

#[cfg(windows)]
#[test]
fn a_cancel_during_the_last_check_leaves_the_deck_alone() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "travel");
    let there = desk.keep_computer("Home", &[7; 32], false)?;
    let (row, entry) = received(&desk, 1, analysis(vec![cue("a", 9000, None, 0)]));
    let id = desk.import_track(&row, entry)?;
    let click = json!({"side":0,"before":0,"job":"late","id":there.id,"key":id});
    let reservation = desk.reserve_computer(&click)?;
    std::thread::scope(|s| -> Result<()> {
        // Stands in for the save at the end of a copy.
        let data = desk.data.lock();
        let load = s.spawn(|| desk.pick_computer(&click, reservation));
        while !desk.computers.jobs.lock().contains_key("late") {
            std::thread::sleep(Duration::from_millis(1));
        }
        desk.computers_request(&json!({"action":"stop","job":"late"}))?;
        drop(data);
        let error = load.join().unwrap().unwrap_err().to_string();
        assert!(error.contains("in your library"), "{error}");
        Ok(())
    })?;
    let empty = desk.mode.lock().session()?.planned().decks[0].id == Id::default();
    assert!(empty && !desk.checking(0));
    Ok(())
}

#[test]
fn another_computers_list_opens_offline_until_it_is_removed() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "travel");
    let there = desk.keep_computer("Home", &[7; 32], false)?;
    let ask = |v: Value| desk.computers_request(&v);
    let saved = json!({"action":"saved","id":there.id});
    assert_eq!(ask(saved.clone())?["list"], Value::Null);
    let row = |key: &str| Listed {
        key: key.into(),
        title: "Tide".into(),
        ..Default::default()
    };
    let id = Id([9; 32]);
    desk.keep_listing(
        &there.id,
        &mut Listing {
            rows: vec![row("rb:1"), row("rb:2")],
            withheld: 2,
            saved: 5,
        },
    )?;
    // The exact file behind a linked row is known once it was copied.
    desk.note_copy(&there.id, "rb:1", id)?;
    let list = ask(saved.clone())?;
    assert_eq!(list["busy"], false);
    let list = &list["list"];
    assert_eq!((&list["withheld"], &list["saved"]), (&json!(2), &json!(5)));
    assert_eq!(list["rows"][0]["id"], json!(id));
    assert!(list["rows"][1].get("id").is_none());
    assert!(ask(json!({"action":"saved","id":"../collection"})).is_err());
    ask(json!({"action":"remove","id":there.id}))?;
    assert!(ask(saved).is_err());
    assert_eq!(fs::read_dir(desk.root.join(LISTS))?.count(), 0);
    // An answer that arrives after the removal leaves nothing behind.
    let mut late = Listing::default();
    assert!(desk.keep_listing(&there.id, &mut late).is_err());
    assert_eq!(fs::read_dir(desk.root.join(LISTS))?.count(), 0);
    Ok(())
}

/// `node Tests/own-devices.mjs` starts the relay in Rooms/ and runs this.
#[test]
#[ignore = "needs a local relay"]
fn two_desks_pair_and_copy_through_a_local_relay() -> Result<()> {
    let relay: std::net::SocketAddrV4 = std::env::var("SELECTA_ROOMS_LOCAL")?.parse()?;
    assert!(relay.ip().is_loopback());
    const CUT: u64 = 4 * BLOCK as u64;
    let home = home(60);
    let travel = desk(home.root.path(), "travel");
    let saved = home.desk.lib.list().len();

    // Pair once with a code. Home confirms before anything is stored.
    let code = |desk: &Arc<Desk>| -> Result<String> {
        desk.computers_request(&json!({"action":"offer"}))?;
        Ok(desk.computers_view()?["offer"]["code"]
            .as_str()
            .unwrap()
            .into())
    };
    let old = code(&home.desk)?;
    let new = code(&home.desk)?;
    let join =
        |code: &str| travel.computers_request(&json!({"action":"join","job":code,"code":code}));
    std::thread::sleep(Duration::from_secs(1));
    assert!(join(&old).is_err());
    std::thread::scope(|s| -> Result<()> {
        let joined = s.spawn(|| join(&new));
        while home.desk.computers_view()?["offer"]["pairing"]["state"] != "asking" {
            ensure!(!joined.is_finished(), "Pairing ended early");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(read_book(&home.desk.root)?.is_empty());
        assert!(read_book(&travel.root)?.is_empty());
        home.desk
            .computers_request(&json!({"action":"decide","accept":true}))?;
        assert_eq!(joined.join().unwrap()?, json!(my_name()));
        Ok(())
    })?;
    assert!(join(&new).is_err(), "A code works once");
    home.desk
        .computers_request(&json!({"action":"cancel_offer"}))?;
    let there = read_book(&travel.root)?.remove(0);
    let here = read_book(&home.desk.root)?.remove(0);
    assert_eq!(there.secret, here.secret);
    assert!(!there.serves && here.serves);

    let started = Instant::now();
    let listing = loop {
        match travel.browse_computer(&there.id, &|| true) {
            Ok(list) => break list,
            Err(e) => ensure!(started.elapsed() < Duration::from_secs(10), "{e}"),
        }
    };
    assert_eq!((listing.rows.len(), listing.withheld), (3, 1));

    // A cut in the middle: home's door closes and opens again.
    let seen = Mutex::new(Vec::new());
    let cut = Cell::new(false);
    let id = travel.copy_from_computer(&there.id, &home.own.to_string(), &|done, _| {
        seen.lock().push(done);
        if done >= CUT && !cut.replace(true) {
            home.desk.computers.serving.lock().clear();
            home.desk.start_computers().unwrap();
        }
        true
    })?;
    assert!(cut.get());
    let seen = seen.into_inner();
    assert!(seen.is_sorted(), "The copy started over");
    assert_eq!(id, home.own);
    let (a, b) = (home.desk.lib.lookup(id)?, travel.lib.lookup(id)?);
    assert_eq!(fs::read(&a.path)?, fs::read(&b.path)?);
    assert!(b.path.starts_with(travel.root.join(FOLDER)));
    assert_eq!(
        (a.marks, a.has_grid, a.tagged),
        (b.marks, b.has_grid, b.tagged)
    );
    assert_eq!((a.title, a.artist, a.key), (b.title, b.artist, b.key));
    let cues = |desk: &Desk| desk.data.lock().catalog.local[&id].cues.clone();
    assert_eq!(cues(&home.desk), cues(&travel));
    assert_eq!(cues(&travel)[1].end, Some(18000));
    assert!(travel.private(id), "A copy stays out of rooms");

    // Stop a copy of a linked row, then continue it from there.
    let copy = |step: &dyn Fn(u64, u64) -> bool| travel.copy_from_computer(&there.id, "rb:1", step);
    assert!(copy(&|done, _| done < CUT).is_err());
    let partial = travel
        .root
        .join(FOLDER)
        .join(format!("partial-{}.wav", home.linked));
    assert!(partial.metadata()?.len() >= CUT);
    assert!(travel.lib.lookup(home.linked).is_err());
    let first = Cell::new(0);
    assert_eq!(
        copy(&|done, _| {
            if first.get() == 0 {
                first.set(done);
            }
            true
        })?,
        home.linked
    );
    assert!(first.get() >= CUT && !partial.exists());
    let linked = travel.lib.lookup(home.linked)?;
    assert_eq!((linked.marks.bpm, linked.marks.grid), (174., 24000.));
    assert_eq!(
        travel.data.lock().catalog.local[&home.linked].cues[0].at,
        9000
    );
    // Home served a linked row without adopting it.
    assert_eq!(home.desk.lib.list().len(), saved);

    // Too little room for a recording beside it: the space comes back.
    let path = home.root.path().join("room.wav");
    let room = recording(&path, 12, 60);
    home.desk.lib.entries.write().insert(room, scan(&path)?);
    let partial = travel.root.join(FOLDER).join(format!("partial-{room}.wav"));
    let copy_room = |step: &dyn Fn(u64, u64) -> bool| {
        travel.copy_from_computer(&there.id, &room.to_string(), step)
    };
    assert!(copy_room(&|done, _| done < CUT).is_err());
    assert!(partial.exists());
    *travel.computers.free.lock() = Some(1 << 30);
    let error = copy_room(&|_, _| true).unwrap_err();
    assert!(error.to_string().contains("free space"), "{error:#}");
    assert!(!partial.exists());
    *travel.computers.free.lock() = None;
    // It is looked at again during the copy.
    let error = copy_room(&|done, _| {
        if done >= CUT && travel.computers.free.lock().replace(0).is_none() {
            std::thread::sleep(SPACE);
        }
        true
    });
    assert!(error.unwrap_err().to_string().contains("free space"));
    assert!(!partial.exists());
    *travel.computers.free.lock() = None;

    // Bytes that change during the copy, behind an unchanged time and size.
    let path = home.root.path().join("changing.wav");
    let changing = recording(&path, 9, 60);
    home.desk.lib.entries.write().insert(changing, scan(&path)?);
    let swapped = Cell::new(false);
    let error = travel
        .copy_from_computer(&there.id, &changing.to_string(), &|done, _| {
            if done >= CUT && !swapped.replace(true) {
                let time = path.metadata().unwrap().modified().unwrap();
                let mut file = fs::OpenOptions::new().write(true).open(&path).unwrap();
                file.seek(SeekFrom::End(-4)).unwrap();
                file.write_all(&[1, 2, 3, 4]).unwrap();
                file.set_modified(time).unwrap();
            }
            true
        })
        .unwrap_err();
    assert!(error.to_string().contains("doesn’t match"), "{error:#}");
    assert!(travel.lib.lookup(changing).is_err());
    let again = travel.copy_from_computer(&there.id, &changing.to_string(), &|_, _| true);
    assert!(again.unwrap_err().to_string().contains("changed"));
    let left = fs::read_dir(travel.root.join(FOLDER))?.count();
    assert_eq!(left, 2);

    // The deck load itself, from click to a playable deck.
    let click = json!({"side":0,"before":0,"emptyOnly":true,"job":"load",
        "id":there.id,"key":"rb:1"});
    let reservation = travel.reserve_computer(&click)?;
    assert_eq!(
        travel.pick_computer(&click, reservation)?,
        json!(home.linked)
    );
    loaded(&travel, 0, home.linked);

    // How fast a big file moves with both ends on this computer.
    let path = home.root.path().join("long.wav");
    let long = recording(&path, 11, 1100);
    home.desk.lib.entries.write().insert(long, scan(&path)?);
    let size = path.metadata()?.len();
    let (started, moved) = (Instant::now(), Cell::new(None));
    travel.copy_from_computer(&there.id, &long.to_string(), &|done, _| {
        if done == size && moved.get().is_none() {
            moved.set(Some(started.elapsed()));
        }
        true
    })?;
    let mb = |t: Duration| size as f64 / 1e6 / t.as_secs_f64();
    println!(
        "{:.0} MB: received at {:.1} MB/s, {:.1} MB/s with checks and import",
        size as f64 / 1e6,
        mb(moved.get().unwrap()),
        mb(started.elapsed())
    );

    // Home closes. The list and the copies stay, a new track says why not.
    home.desk.computers.serving.lock().clear();
    let offline = Instant::now();
    while Link::dial(&there.secret, "Travel").is_ok() {
        ensure!(offline.elapsed() < Duration::from_secs(5), "Still serving");
        std::thread::sleep(Duration::from_millis(50));
    }
    let list = travel.computers_request(&json!({"action":"saved","id":there.id}))?;
    let rows = list["list"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[1]["id"], json!(home.linked));
    assert_eq!(copy(&|_, _| true)?, home.linked);
    let missing = travel.copy_from_computer(&there.id, "rb:9", &|_, _| true);
    assert!(missing.unwrap_err().to_string().contains("isn’t available"));
    home.desk.start_computers()?;
    std::thread::sleep(Duration::from_secs(1));

    // Removed on this side in the middle: nothing more arrives or is added.
    let book = fs::read(travel.root.join(FILE))?;
    let error = copy_room(&|done, _| {
        if done >= CUT && travel.paired(&there.id) {
            travel.remove_computer(&there.id).unwrap();
        }
        true
    });
    assert!(error.unwrap_err().to_string().contains("removed"));
    assert!(read_book(&travel.root)?.is_empty() && travel.lib.lookup(room).is_err());
    fs::write(travel.root.join(FILE), book)?;
    travel.computers.removed.lock().clear();
    fs::remove_file(&partial)?;

    // Removing the computer ends its open link and refuses the next one.
    let mut link = Link::dial(&there.secret, "Travel")?;
    link.send(&Request::List { offset: 0 }, &[])?;
    assert!(matches!(reply(&mut link, &|| true)?.0, Reply::List { .. }));
    home.desk.remove_computer(&here.id)?;
    let ended = link.receive::<Value>(Duration::from_secs(5), &|| true);
    assert!(ended.unwrap_err().is::<Cut>());
    assert!(Link::dial(&there.secret, "Travel").is_err());
    assert!(
        travel
            .copy_from_computer(&there.id, "rb:9", &|_, _| true)
            .is_err()
    );
    assert!(read_book(&home.desk.root)?.is_empty());
    // Both copies still play with home gone.
    for id in [home.own, home.linked] {
        assert_eq!(travel.lib.load(id)?.frames(), 60 * 48000);
    }
    Ok(())
}
