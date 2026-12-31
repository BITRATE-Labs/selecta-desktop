use super::*;

#[test]
fn a_grid_choice_keeps_the_file_timing_available_for_restore() -> Result<()> {
    let (_root, desk) = crate::desk::agent::tests::desk("stored-grid");
    let id = *desk.lib.entries.read().keys().next().unwrap();
    {
        let mut entries = desk.lib.entries.write();
        let source = entries.get_mut(&id).unwrap();
        source.has_grid = true;
        source.tagged = true;
        source.marks.bpm = 174.;
    }
    let row = desk.lib.lookup(id)?;
    let next = Marks {
        grid: row.marks.grid + 960.,
        ..row.marks
    };
    desk.dispatch(json!({"cmd":"edit","library":true,"id":id,"from":row.marks,
        "marks":next,"gridSet":true,"selectaGrid":true}))?;
    let saved = || json!(desk.data.lock().catalog.local[&id]);
    assert_eq!(saved()["source_grid"]["grid"], json!(row.marks.grid));
    assert_eq!(saved()["source_grid"]["bpm"], row.marks.bpm);
    assert_eq!(saved()["selecta_grid"], true);
    desk.dispatch(json!({"cmd":"edit","library":true,"id":id,"from":next,
        "marks":row.marks,"restoreGrid":true,"gridSet":true}))?;
    assert_eq!(row.marks, desk.lib.lookup(id)?.marks);
    assert!(saved()["source_grid"].is_null());
    assert_ne!(saved()["selecta_grid"], true);
    Ok(())
}

#[test]
fn library_editor_uses_the_file_without_claiming_or_moving_a_deck() -> Result<()> {
    let (_root, desk) = crate::desk::agent::tests::desk("file-edit");
    let id = *desk.lib.entries.read().keys().next().unwrap();
    let decks = || desk.mode.lock().session().unwrap().planned().decks;
    let before = json!(decks());
    let open = || desk.dispatch(json!({"cmd":"analysis","library":true,"id":id}));
    let opened = open()?;
    let d: Deck = serde_json::from_value(opened["deck"].clone())?;
    assert_eq!(d.id, id);
    assert!(d.length > 50);
    assert_eq!(d.marks, desk.lib.lookup(id)?.marks);
    let mut marks = d.marks;
    marks.grid = 12.;
    marks.bpm = 164.;
    let save = json!({"cmd":"edit","library":true,"id":id,"from":d.marks,
        "marks":marks,"gridSet":true});
    let mut invalid = save.clone();
    invalid["marks"]["cue"] = json!(d.length + 1);
    assert!(desk.dispatch(invalid).is_err());
    let mut ambiguous = save.clone();
    ambiguous["side"] = json!(0);
    assert!(desk.dispatch(ambiguous).is_err());
    desk.dispatch(save.clone())?;
    assert_eq!(open()?["deck"]["marks"], json!(marks));
    assert!(desk.dispatch(save).is_err(), "ignore a stale edit");
    let original = desk.dispatch(json!({"cmd":"cues", "action":"originals",
        "library":true, "id":id, "rev":d.rev, "from":marks}))?;
    assert!(original.is_array());
    for action in ["go", "memory", "adjacent"] {
        assert!(
            desk.dispatch(json!({"cmd":"cues","action":action,
            "library":true,"id":id,"rev":0}))
                .is_err()
        );
    }
    assert_eq!(json!(decks()), before);
    Ok(())
}

fn unmeasured_entry(id: Id, title: &str) -> Entry {
    Entry {
        id,
        path: Default::default(),
        title: title.into(),
        artist: String::new(),
        key: String::new(),
        marks: Marks::default(),
        tagged: false,
        has_grid: false,
        meta: Default::default(),
    }
}

fn tagged_tempo(id: Id, title: &str, bpm: f64) -> Entry {
    let mut entry = unmeasured_entry(id, title);
    entry.marks.bpm = bpm;
    entry.tagged = true;
    entry
}

#[test]
fn marker_memory_cues_set_the_load_point_and_annotations_stay_out_of_exports() -> Result<()> {
    let id = Id([42; 32]);
    let mut entry = unmeasured_entry(id, "");
    let mut source = exchange::Exported::default();
    for (n, memory) in [false, true].into_iter().enumerate() {
        source.cues.push(Cue {
            key: format!("slot-{n}"),
            slot: Some(n),
            memory,
            at: 10 + n as u64,
            kind: "cue".into(),
            ..Default::default()
        });
    }
    source.apply(&mut entry);
    assert_eq!(entry.marks.cue, 11.);
    let mut c = Catalog::default();
    let notes = c.notes.entry(id.to_string()).or_default();
    notes.track = "private fixture".into();
    notes.on.entry("slot-0".into()).or_default().text = "private fixture".into();
    notes.places.push(Cue {
        name: "private fixture".into(),
        ..Default::default()
    });
    let export = playlist_package::analysis_for(&c, &entry, &source.cues);
    assert_eq!(export.notes.cues.len(), 2);
    assert!(export.notes.cues[1].memory);
    assert!(!json!(export).to_string().contains("private fixture"));
    Ok(())
}

#[test]
fn marker_track_notes_have_no_deck_and_are_distinct_from_playlist_notes() -> Result<()> {
    let mut c = Catalog::default();
    let id = "ref:test:1";
    let mut req = json!({"id":id, "was":"","text":"First"});
    c.track_note(&req)?;
    req["text"] = json!("Second");
    c.track_note(&req)?;
    assert_eq!(c.notes[id].track, "Second\nFirst");
    assert_eq!(c.notes[id].when["track"].last.len(), 1);
    assert!(c.notes[id].when["track"].last.contains_key(&Part::Note));
    assert!(c.local.is_empty());
    req["row"] = json!("row");
    assert!(c.track_note(&req).is_err());
    Ok(())
}

#[test]
fn memory_cue_snaps_on_the_source_grid_even_at_the_edges() {
    let mut d = Deck {
        length: 64_000,
        ..Deck::default()
    };
    d.marks.bpm = 120.;
    d.marks.grid = 19_000.;
    for (pos, expected) in [
        (0., 19_000),
        (30_999., 19_000),
        (31_001., 43_000),
        (63_999., 43_000),
        (64_000., 43_000),
    ] {
        d.pos = pos;
        assert_eq!(nearest_memory_beat(&d), expected);
    }
    d.marks.bpm = 174.;
    d.marks.grid = 1_010.5;
    d.pos = 35_128.;
    assert_eq!(nearest_memory_beat(&d), 34_114);
}

fn marker_change(catalog: &Catalog, id: Id, key: &str) -> Value {
    let notes = catalog
        .notes
        .get(&id.to_string())
        .cloned()
        .unwrap_or_default();
    let imported = catalog.imported(id).find(|c| c.key == key);
    let state = shared::State::read(key, &catalog.local[&id], &notes, imported).unwrap();
    json!({"key":key, "was":state, "now":state})
}

#[test]
fn refreshed_library_preserves_custom_cues_hidden_imports_and_local_lists() {
    let base = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!("fixture-{:016x}", rand::random::<u64>()));
    fs::create_dir_all(base.join("Imports")).unwrap();
    let path = base.join("a #1 & Æ.wav");
    let file = base.join("Imports/rekordbox.xml");
    original(&path);
    let url = url::Url::from_file_path(&path)
        .unwrap()
        .to_string()
        .replace("file:///", "file://localhost/")
        .replace('&', "&amp;");
    let make = |extra: &str, plays: usize| {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="2">
<TRACK TrackID="5" Location="{url}" Name="Glass &amp; Ice" Artist="A" PlayCount="{plays}" Album="Rose" Tonality="Gm" AverageBpm="172">
<TEMPO Inizio="0.550" Bpm="120" Battito="2" Metro="4/4"/><TEMPO Inizio="0.825" Bpm="172" Battito="1"/>
<POSITION_MARK Type="0" Num="0" Start="0.025" Name="In"/>
<POSITION_MARK Type="4" Num="-1" Start="0.2" End="0.4" Name="Turn"/>
<POSITION_MARK Type="0" Num="-1" Start="0.1" Name="Drop"/>{extra}
</TRACK>
<TRACK TrackID="6" Location="https://example.invalid/music.wav" Name="Offline"/>
</COLLECTION><PLAYLISTS><NODE Name="ROOT" Type="0"><NODE Name="Current" Type="0">
<NODE Name="Order" Type="1" KeyType="0"><TRACK Key="6"/><TRACK Key="5"/></NODE>
<NODE Name="Local paths" Type="1" KeyType="1"><TRACK Key="{url}"/></NODE></NODE></NODE></PLAYLISTS></DJ_PLAYLISTS>"#
        )
    };
    let xml = make("", 15);
    fs::write(&file, &xml).unwrap();
    let detect = exchange::discover(&base, &base, true);
    assert_eq!(detect.files, vec![file.clone()]);
    let staged = exchange::prepare(&file, |_, _| Ok(())).unwrap();
    let id = staged.audio[0].id;
    let lib = Library::default();
    let mut c = Catalog::default();
    c.merge(&lib, staged);
    let list = c.linked.as_ref().unwrap();
    assert_eq!(list.missing, 1);
    assert_eq!(list.lists[0].folder, ["Current"]);
    assert_eq!(list.lists[1].ids, [id.to_string()]);
    assert_eq!(list.lists[0].ids[1], id.to_string());
    let item = &list.items[&id.to_string()];
    assert_eq!(item.markers.len(), 3);
    assert_eq!(item.cues[1].end, Some(19200));
    assert_eq!(item.tempos.len(), 2);
    let e = lib.lookup(id).unwrap();
    assert_eq!(e.title, "Glass & Ice");
    assert_eq!(e.marks.bpm, 120.);
    assert_eq!(e.marks.grid, 2400.);
    assert!(e.has_grid);
    assert_eq!(e.marks.cue, 4800.);
    assert_eq!(e.marks.drop, 4800.);
    let first = list.lists[0].key.clone();
    c.list(
        &json!({"action":"duplicate","key":first,"name":"Warm up"}),
        &lib,
        None,
    )
    .unwrap();
    assert_eq!(c.playlists[0].ids, [id.to_string()]);
    c.additions = serde_json::from_value(json!([{
        "key":first, "source":file, "revision":"first", "rows":[
            {"id":id,"near":{"row":id,"nth":0,"after":true}}
        ]
    }]))
    .unwrap();
    c.local_cue(id, 7020, Some(1), "Top".into()).unwrap();
    c.local_cue(id, 8000, None, "Mine".into()).unwrap();
    let style = CueStyle {
        ink: Ink::Violet,
        icon: Symbol::Drop,
    };
    let owned = c.point(id, 1).unwrap().key.clone();
    // A saved pad from before marker puts carries its look in the styles
    // map. Style the other local cue with a put to exercise both formats.
    c.local
        .get_mut(&id)
        .unwrap()
        .styles
        .insert(owned.clone(), style);
    let d = Deck {
        id,
        length: 48000,
        ..Default::default()
    };
    let mut local = marker_change(&c, id, &c.local[&id].cues[1].key);
    let mut imported = marker_change(&c, id, "hot-0");
    local["now"]["art"] = json!(style);
    imported["now"]["art"] = json!(style);
    c.put(&d, &json!({"puts":[local, imported]})).unwrap();
    imported["key"] = json!("missing");
    assert!(c.put(&d, &json!({"puts":[imported]})).is_err());
    let mut hide = marker_change(&c, id, "hot-0");
    hide["now"]["hidden"] = json!(true);
    c.put(&d, &json!({"puts":[hide]})).unwrap();
    assert!(c.point(id, 0).is_none());
    let mut remove = marker_change(&c, id, "hot-0");
    remove["now"] = Value::Null;
    assert!(c.put(&d, &json!({"puts":[remove]})).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), xml);
    lib.entries.write().get_mut(&id).unwrap().marks.cue = 7612.;
    c.local.get_mut(&id).unwrap().manual = true;
    let extra = r#"<POSITION_MARK Type="0" Num="1" Start="0.72"/><POSITION_MARK Type="0" Num="2" Start="0.6"/>"#;
    let newer = make(extra, 19);
    fs::write(&file, &newer).unwrap();
    let staged = exchange::prepare(&file, |_, _| Ok(())).unwrap();
    c.merge(&lib, staged);
    let bytes = serde_json::to_vec(&c).unwrap();
    let mut c: Catalog = serde_json::from_slice(&bytes).unwrap();
    assert!(c.point(id, 0).is_none());
    assert_eq!(c.point(id, 1).unwrap().at, 7020);
    assert_eq!(c.point(id, 2).unwrap().at, 28800);
    assert_eq!(c.playlists[0].ids, [id.to_string()]);
    c.list(
        &json!({"action":"duplicate","key":first,"name":"Keep local additions"}),
        &lib,
        None,
    )
    .unwrap();
    assert_eq!(c.playlists[0].ids, [id.to_string(), id.to_string()]);
    assert_eq!(c.playlists[1].name, "Warm up");
    assert_eq!(
        c.linked.as_ref().unwrap().items[&id.to_string()].fields["PlayCount"],
        "19"
    );
    assert_eq!(c.local[&id].cues[1].name, "Mine");
    assert_eq!(c.local[&id].cues[1].art, Some(style));
    let key = c.point(id, 1).unwrap().key.clone();
    assert_eq!(c.local[&id].styles.get(&owned), Some(&style));
    let mut remove = marker_change(&c, id, &key);
    remove["now"] = Value::Null;
    c.put(&d, &json!({"puts":[remove]})).unwrap();
    assert!(!c.local[&id].styles.contains_key(&owned));
    assert_eq!(c.local[&id].styles.get("hot-0"), Some(&style));
    assert_eq!(c.point(id, 1).unwrap().at, 34560);
    let mut restore = marker_change(&c, id, "hot-0");
    restore["now"]["hidden"] = json!(false);
    c.put(&d, &json!({"puts":[restore]})).unwrap();
    assert_eq!(c.point(id, 0).unwrap().at, 1200);
    assert_eq!(lib.lookup(id).unwrap().marks.cue, 7612.);
    assert_eq!(fs::read_to_string(&file).unwrap(), newer);
    assert!(exchange::prepare(&file, |_, _| bail!("test cancel")).is_err());
    fs::write(&file, "<DJ_PLAYLISTS><COLLECTION Entries=\"2\">").unwrap();
    assert!(exchange::prepare(&file, |_, _| Ok(())).is_err());
    assert_eq!(c.point(id, 0).unwrap().at, 1200);
}

// The library worker may finish while the previous row is still on screen.
#[test]
fn ordinary_load_reads_the_latest_grid_and_saved_pairs_keep_theirs() -> Result<()> {
    use std::time::{Duration, Instant};
    let root = tempfile::tempdir_in(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("work"),
    )?;
    original(&root.path().join("Sea.wav"));
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "grid-load".into(),
    )?;
    assert_eq!(desk.lib.import(root.path())?.0, 1);
    let old_row = desk.lib.list().remove(0);
    assert!(!old_row.tagged);
    let measured = Marks {
        bpm: 174.,
        grid: 10224.,
        ..Default::default()
    };
    {
        let mut entries = desk.lib.entries.write();
        let song = entries.get_mut(&old_row.id).unwrap();
        song.tagged = true;
        song.marks = measured;
    }
    // Regular loads send the edit ID alone. Recall sends the saved grid.
    let mut row = Change::new(0, Op::Select, 0.);
    row.id = old_row.id;
    desk.control(row)?;
    let saved = Marks {
        bpm: 170.,
        grid: 48.,
        ..Default::default()
    };
    desk.control(Change::select(1, old_row.id, saved, 0))?;
    // This pair was saved while nobody knew the tempo.
    desk.control(Change::select(2, old_row.id, old_row.marks, 0))?;
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let board = desk.mode.lock().session()?.planned();
        if board.decks[..3].iter().all(|d| d.ready()) {
            assert_eq!(board.decks[0].marks, measured);
            assert_eq!(board.decks[1].marks, saved);
            assert_eq!(board.decks[2].marks, measured);
            return Ok(());
        }
        assert!(Instant::now() < deadline, "Missing library grid on load");
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn live_load_rechecks_the_target_and_resolves_the_file_before_muting() -> Result<()> {
    use std::time::{Duration, Instant};
    let root = tempfile::tempdir()?;
    original(&root.path().join("Sea.wav"));
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "live-load".into(),
    )?;
    desk.lib.import(root.path())?;
    let song = desk.lib.list().remove(0);
    let mut row = Change::new(0, Op::Select, 0.);
    row.id = song.id;
    desk.control(row)?;
    let live = desk.mode.lock().session()?.live.clone();
    let current = || live.lock().mix.board.decks[0];
    let wait = |test: &dyn Fn() -> bool| {
        let deadline = Instant::now() + Duration::from_secs(4);
        while !test() {
            assert!(
                Instant::now() < deadline,
                "Deck did not reach the expected state"
            );
            thread::sleep(Duration::from_millis(5));
        }
    };
    wait(&|| current().ready());
    let d = current();
    desk.control(Change::new(0, Op::Play, 0.).on(&d))?;
    wait(&|| current().playing);
    row.mute_on_load = true;
    row.replace_before = Some(d.rev + 1);
    assert!(desk.control(row).is_err());
    row.replace_before = Some(d.rev);
    let mut automatic = row;
    automatic.off_master_only = true;
    automatic.mute_on_load = false;
    assert!(desk.control(automatic).is_err());
    assert!(current().playing && current().fader > 0.);
    let mut missing = row;
    missing.id = Id([77; 32]);
    assert!(desk.control(missing).is_err());
    assert!(current().playing && current().fader > 0.);
    desk.control(row)?;
    wait(&|| current().rev > d.rev && current().ready());
    assert!(!current().playing);
    assert_eq!(current().fader, 0.);

    let loaded = current();
    desk.control(Change::new(0, Op::Play, 0.).on(&loaded))?;
    wait(&|| current().playing);
    automatic.replace_before = Some(loaded.rev);
    desk.control(automatic)?;
    wait(&|| current().rev > loaded.rev && current().ready());
    assert!(!current().playing);
    assert_eq!(current().fader, 0.);

    let loaded = current();
    desk.control(Change::new(0, Op::Play, 0.).on(&loaded))?;
    wait(&|| current().playing);
    let mut eject = Change::new(0, Op::Unload, 1.).on(&loaded);
    assert!(desk.control(eject).is_err());
    eject.replace_before = Some(d.rev);
    assert!(desk.control(eject).is_err());
    assert!(current().playing);
    eject.replace_before = Some(loaded.rev);
    desk.control(eject)?;
    wait(&|| current().id == Id::default());
    Ok(())
}

#[test]
fn a_tagged_tempo_and_an_explicit_zero_downbeat_are_distinct() {
    let mut row = tagged_tempo(Id([11; 32]), "Eight", 174.);
    row.path = "test.wav".into();
    let marks = row.marks;
    assert!(!on_grid(marks, &row, None, false));
    assert!(on_grid(marks, &row, None, true));
    let mut saved = row.clone();
    saved.has_grid = true;
    assert!(on_grid(marks, &saved, None, false));
    let first = Marks {
        grid: 10224.,
        ..marks
    };
    assert!(on_grid(first, &row, None, false));
    let mut old = json!(saved);
    old.as_object_mut().unwrap().remove("has_grid");
    assert!(!serde_json::from_value::<Entry>(old).unwrap().has_grid);
}

#[test]
fn changing_one_field_does_not_freeze_unrelated_export_updates() {
    let before = Entry {
        id: Id([7; 32]),
        path: "desk.wav".into(),
        title: "Old title".into(),
        artist: "Solo".into(),
        key: "F".into(),
        tagged: true,
        has_grid: true,
        marks: Marks {
            bpm: 172.,
            grid: 7.,
            cue: 180.,
            drop: 490.,
        },
        meta: Default::default(),
    };
    let mut local = before.clone();
    local.marks.cue = 360.;
    let mut overlay = Edits::default();
    overlay.remember(&before, &local);
    let mut current = local.clone();
    current.key = "8A".into();
    current.marks.bpm = 174.;
    overlay.remember(&local, &current);
    let mut update = before.clone();
    update.artist = "Ensemble".into();
    update.title = "New title".into();
    update.marks = Marks {
        bpm: 128.,
        grid: 71.,
        cue: 190.,
        drop: 821.,
    };
    update.key = "C".into();
    update.path = "new-location.wav".into();
    let kept: Edits = serde_json::from_slice(&serde_json::to_vec(&overlay).unwrap()).unwrap();
    kept.apply(&current, &mut update);
    assert_eq!(update.path, Path::new("new-location.wav"));
    assert_eq!(update.artist, "Ensemble");
    assert_eq!(update.title, "New title");
    assert_eq!(update.key, "8A");
    assert_eq!(update.marks.cue, 360.);
    assert_eq!(update.marks.drop, 821.);
    assert_eq!(update.marks.bpm, 174.);
    assert_eq!(update.marks.grid, 7.);

    // Profiles without per-field ownership must keep their existing edits.
    let legacy: Edits = serde_json::from_str(r#"{"manual":true,"cues":[],"hidden":[]}"#).unwrap();
    legacy.apply(&current, &mut update);
    assert_eq!(update.artist, "Solo");
    assert_eq!(update.title, "Old title");
    assert_eq!(update.marks.drop, 490.);
}

#[test]
fn a_saved_xml_collection_loses_a_macs_leftover_files() {
    let item = |file: &str| json!({"fields":{"Location":format!("file://localhost/C:/None/{file}")},"issue":"File not found"});
    let mut c: Catalog = serde_json::from_value(json!({
        "linked":{"file":"x.xml","stamp":"1","missing":2,"skipped_refs":0,
            "items":{"unavailable-0-1":item("._a.mp3"),"unavailable-1-2":item("a.mp3")},
            "lists":[{"key":"xml:1","name":"One","folder":[],"ids":["unavailable-0-1","unavailable-1-2"]}]},
        "additions":[{"key":"xml:1","source":"x.xml","revision":"1","rows":[
            {"id":Id::default(),"near":{"row":"unavailable-0-1","nth":0,"after":true}}]}]
    }))
    .unwrap();
    c.drop_leftovers();
    let link = c.linked.as_ref().unwrap();
    assert_eq!((link.missing, link.items.len()), (1, 1));
    assert_eq!(link.lists[0].ids, ["unavailable-1-2"]);
    assert_eq!(
        serde_json::to_value(&c.additions).unwrap()[0]["rows"][0]["near"],
        json!({"row":"unavailable-1-2","nth":0,"after":false})
    );
}

#[test]
fn library_pause_keeps_analysis_queued_and_the_editor_available() -> Result<()> {
    let (root, desk) = crate::desk::agent::tests::desk("analysis-pause");
    let pause =
        |paused| desk.dispatch(json!({"cmd":"analysis","action":"pause_work","paused":paused}));
    let state = || desk.dispatch(json!({"cmd":"snapshot"}));
    assert_eq!(state()?["library_paused"], false);
    pause(true)?;
    assert!(
        desk.dispatch(json!({"cmd":"analysis","action":"pause_work"}))
            .is_err()
    );
    assert_eq!(state()?["library_paused"], true);
    assert!(state()?.get("grids").is_none());

    let row = drums(&root.path().join("Queued.wav"));
    let id = row.id;
    desk.lib.entries.write().insert(id, row);
    desk.grid_jobs.lock().add(vec![id]);
    assert_eq!(desk.grid_jobs.lock().up_next(), None);
    assert_eq!(state()?["grids"]["paused"], true);
    assert_eq!(
        desk.analyze(id, |_| panic!("Paused analysis tried to start")),
        None
    );
    let editor = desk.dispatch(json!({"cmd":"analysis","library":true,"id":id}))?;
    assert_eq!(editor["deck"]["id"], json!(id));
    assert_eq!(state()?["grids"]["done"], 0);
    pause(false)?;
    assert_eq!(desk.grid_jobs.lock().up_next(), Some(id));
    assert_eq!(desk.analyze(id, |_| false), None);
    assert_eq!(desk.grid_jobs.lock().up_next(), Some(id));
    assert_eq!(desk.analyze(id, |_| true), Some(true));
    assert!(desk.lib.lookup(id)?.has_grid);
    assert!(state()?.get("grids").is_none());
    Ok(())
}

fn playing_retry_track(desk: &Desk, path: &Path) -> Result<(Entry, Edits, Marks)> {
    let mut song = drums(path);
    let id = song.id;
    song.tagged = true;
    song.marks.bpm = 174.;
    song.marks.cue = 1280.;
    song.marks.drop = 32000.;
    song.meta
        .insert(Entry::GRID_TRIED.into(), Entry::GRID_UNCERTAIN.into());
    song.key = "4B".into();
    let notes = Edits {
        manual: true,
        pinned: [shared::Field::Cue, shared::Field::Drop, shared::Field::Key].into(),
        cues: [false, true]
            .into_iter()
            .enumerate()
            .map(|(i, memory)| shared::Cue {
                key: format!("test-{i}"),
                at: 1024 + 2000 * i as u64,
                memory,
                slot: Some(i),
                ..Default::default()
            })
            .collect(),
        phrase_anchor: Some(4500),
        primary_drop: Some(32000),
        ..Default::default()
    };
    desk.data.lock().catalog.local.insert(id, notes.clone());
    desk.lib.entries.write().insert(id, song.clone());
    // The same file is already playing on its own grid in the virtual session.
    let live_marks = Marks {
        bpm: 132.,
        grid: 400.,
        ..song.marks
    };
    {
        let mode = desk.mode.lock();
        let mut live = mode.session()?.live.lock();
        let length = 1_440_000;
        live.mix.clips[1] = Some(Arc::new(Clip::new(id, vec![[0.; 2]; length])));
        let deck = &mut live.mix.board.decks[1];
        deck.id = id;
        deck.rev = 5;
        deck.length = length;
        deck.marks = live_marks;
        deck.playing = true;
    }
    Ok((song, notes, live_marks))
}

fn check_paused_reanalysis(desk: &Arc<Desk>, song: &Entry) -> Result<()> {
    let id = song.id;
    let request = || desk.dispatch(json!({"cmd":"analysis","action":"reanalyze","id":id}));
    let snapshot = || desk.dispatch(json!({"cmd":"snapshot","navigation":true}));
    let pause =
        |paused| desk.dispatch(json!({"cmd":"analysis","action":"pause_work","paused":paused}));
    pause(true)?;
    assert!(request()?.as_str().unwrap().contains("Resume"));
    request()?;
    assert_eq!(snapshot()?["grids"]["requested"], json!([id]));
    assert_eq!(snapshot()?["grids"]["total"], 1);
    assert_eq!(desk.grid_jobs.lock().up_next(), None);
    pause(false)?;
    assert_eq!(desk.grid_jobs.lock().up_next(), Some(id));
    assert_eq!(desk.analyze(id, |_| false), None);
    assert_eq!(json!(desk.lib.lookup(id)?), json!(song));
    assert_eq!(desk.grid_jobs.lock().up_next(), Some(id));
    assert_eq!(desk.analyze(id, |_| true), Some(true));
    assert!(
        desk.dispatch(json!({"cmd":"snapshot"}))?
            .get("reanalysis")
            .is_none()
    );
    assert!(
        snapshot()?["reanalysis"]
            .as_str()
            .unwrap()
            .contains("measured")
    );
    assert!(snapshot()?.get("reanalysis").is_none());
    Ok(())
}

#[test]
fn reanalyze_respects_pause_backpressure_cues_and_the_playing_copy() -> Result<()> {
    let (root, desk) = crate::desk::agent::tests::desk("reanalyze");
    let path = root.path().join("Retry.wav");
    let (song, notes, live_marks) = playing_retry_track(&desk, &path)?;
    let bytes = fs::read(&path)?;
    let id = song.id;
    check_paused_reanalysis(&desk, &song)?;
    let measured = desk.lib.lookup(id)?;
    assert!(measured.has_grid && (measured.marks.bpm - 174.).abs() < 0.02);
    assert!(!measured.meta.contains_key(Entry::GRID_TRIED));

    // Revisit a successful automatic pass under a different counting preference.
    desk.dispatch(
        json!({"cmd":"deck_setting","setting":"analysis_bpm","value":{"min":null,"max":120}}),
    )?;
    desk.dispatch(json!({"cmd":"analysis","action":"reanalyze","id":id}))?;
    assert_eq!(desk.grid_jobs.lock().up_next(), Some(id));
    assert_eq!(desk.analyze(id, |_| true), Some(true));
    let row = desk.lib.lookup(id)?;
    assert!((row.marks.bpm - 87.).abs() < 0.02);
    assert_eq!(row.key, song.key);
    assert_eq!(
        (row.marks.cue, row.marks.drop),
        (song.marks.cue, song.marks.drop)
    );
    assert_eq!(json!(desk.data.lock().catalog.local[&id]), json!(notes));
    assert!(desk.lib.cached(id).is_none());
    assert_eq!(fs::read(&path)?, bytes);
    let mode = desk.mode.lock();
    let live = mode.session()?.live.lock();
    let playing = &live.mix.board.decks[1];
    assert!(playing.playing && playing.id == id && playing.rev == 5);
    assert_eq!(playing.marks, live_marks);
    Ok(())
}

#[test]
fn reanalyze_reports_uncertainty_and_skips_unavailable_or_newly_linked_tracks() -> Result<()> {
    let (root, desk) = crate::desk::agent::tests::desk("reanalyze-quiet");
    let mut song = scan(&root.path().join("One.wav"))?;
    song.meta.remove("TotalTime");
    song.tagged = true;
    song.marks.bpm = 123.;
    song.meta
        .insert(Entry::GRID_TRIED.into(), "uncertain".into());
    song.key = "9B".into();
    let id = song.id;
    desk.lib.entries.write().insert(id, song.clone());
    let request = || desk.dispatch(json!({"cmd":"analysis","action":"reanalyze","id":id}));
    for changed in [true, false] {
        request()?;
        assert_eq!(desk.grid_jobs.lock().up_next(), Some(id));
        assert_eq!(desk.analyze(id, |_| true), Some(changed));
        let row = desk.lib.lookup(id)?;
        assert!(row.tagged && !row.gridded() && !row.wants_grid());
        assert_eq!(row.marks, song.marks);
        assert_eq!(row.meta[Entry::GRID_TRIED], Entry::GRID_UNCERTAIN);
        let result = desk.dispatch(json!({"cmd":"snapshot","navigation":true}))?;
        assert!(
            result["reanalysis"]
                .as_str()
                .unwrap()
                .contains("Grid & cues")
        );
    }
    desk.lib.entries.write().get_mut(&id).unwrap().path = root.path().join("Absent.wav");
    assert!(request().is_err());
    // A failed decode cannot turn a readable file's previous result into
    // an inconclusive measurement, even after this ID was tried before.
    let broken = root.path().join("Broken.wav");
    fs::write(&broken, b"invalid audio")?;
    desk.lib.entries.write().get_mut(&id).unwrap().path = broken;
    let before = json!(desk.lib.lookup(id)?);
    request()?;
    assert_eq!(desk.grid_jobs.lock().up_next(), Some(id));
    assert_eq!(desk.analyze(id, |_| true), Some(false));
    assert_eq!(json!(desk.lib.lookup(id)?), before);
    let result = desk.dispatch(json!({"cmd":"snapshot","navigation":true}))?;
    assert!(
        result["reanalysis"]
            .as_str()
            .unwrap()
            .contains("Could not read")
    );
    desk.lib.entries.write().insert(id, song.clone());
    request()?;
    desk.data.lock().catalog.linked = Some(Linked {
        items: [(id.to_string(), Default::default())].into(),
        ..Default::default()
    });
    assert_eq!(desk.grid_jobs.lock().up_next(), Some(id));
    assert_eq!(
        desk.analyze(id, |_| panic!("Linked row reached decode")),
        Some(false)
    );
    assert_eq!(json!(desk.lib.lookup(id)?), json!(song));
    assert!(request().is_err());
    Ok(())
}

#[test]
fn queued_analysis_skips_tracks_completed_or_linked_before_their_turn() -> Result<()> {
    let (root, desk) = crate::desk::agent::tests::desk("analysis-current");
    let song = drums(&root.path().join("Queued.wav"));
    let linked = scan(&root.path().join("One.wav"))?;
    let ids = [song.id, linked.id];
    for mut row in [song, linked] {
        row.keep_loudness(Some(-4.));
        desk.lib.entries.write().insert(row.id, row);
    }
    desk.grid_jobs.lock().add(ids.to_vec());
    // A deck filled the first row. The second row now has its own source.
    {
        let mut rows = desk.lib.entries.write();
        let entry = rows.get_mut(&ids[0]).unwrap();
        entry.has_grid = true;
        entry.key = "8A".into();
    }
    desk.data.lock().catalog.linked = Some(Linked {
        items: [(ids[1].to_string(), Default::default())].into(),
        ..Default::default()
    });
    for _ in 0..2 {
        let id = desk.grid_jobs.lock().up_next().unwrap();
        assert_eq!(desk.analyze(id, |_| false), Some(false));
    }
    assert!(desk.grid_jobs.lock().up_next().is_none());
    Ok(())
}

#[test]
fn a_track_is_analyzed_once_whatever_way_it_came() -> Result<()> {
    let (root, desk) = crate::desk::agent::tests::desk("analysis");
    // Neither a source nor a date says it is new, as after an agent's import.
    let plain = drums(&root.path().join("Plain.wav"));
    let mut meta = plain.meta.clone();
    meta.insert(Entry::LOUDNESS.into(), "-4.00".into());
    let row = |n: u8, tagged, has_grid, key: &str| Entry {
        id: Id([n; 32]),
        meta: meta.clone(),
        path: root.path().join("gone.wav"),
        key: key.into(),
        tagged,
        has_grid,
        ..plain.clone()
    };
    let [tagged, complete, linked] = [
        row(1, true, false, "4A"),
        row(2, true, true, "4A"),
        row(3, false, false, ""),
    ];
    {
        let mut entries = desk.lib.entries.write();
        entries.clear();
        for e in [&plain, &tagged, &complete, &linked] {
            entries.insert(e.id, e.clone());
        }
    }
    desk.data.lock().catalog.linked = Some(Linked {
        items: [(linked.id.to_string(), Default::default())].into(),
        ..Default::default()
    });
    let left = || {
        let mut ids = desk.unmeasured();
        ids.sort_by_key(|id| id.0);
        ids
    };
    let mut expected = vec![tagged.id, plain.id];
    expected.sort_by_key(|id| id.0);
    assert_eq!(left(), expected);

    let step = |id| {
        desk.grid_jobs.lock().add(vec![id]);
        assert_eq!(desk.grid_jobs.lock().up_next(), Some(id));
        desk.analyze(id, |_| true)
    };
    // It gives way to an import, and the same track comes again.
    desk.importing.lock().active = true;
    assert_eq!(step(plain.id), None);
    desk.importing.lock().active = false;
    assert_eq!(step(plain.id), Some(true));
    let found = desk.lib.lookup(plain.id)?;
    assert!(found.has_grid && (found.marks.bpm - 174.).abs() < 0.02);
    assert!(found.loudness().is_some());
    assert!(
        desk.lib.cached(plain.id).is_none(),
        "the clip cache is the DJ's"
    );
    // A new range counts the next measurement at half time. Existing
    // grids and a linked library are never rewritten by the change.
    desk.dispatch(
        json!({"cmd":"deck_setting","setting":"analysis_bpm","value":{"min":null,"max":120}}),
    )?;
    let half = drums_with_seed(&root.path().join("Half.wav"), 2);
    desk.lib.entries.write().insert(half.id, half.clone());
    assert_eq!(step(half.id), Some(true));
    assert!((desk.lib.lookup(half.id)?.marks.bpm - 87.).abs() < 0.02);
    assert_eq!(desk.lib.lookup(plain.id)?.marks, found.marks);
    assert_eq!(desk.lib.lookup(linked.id)?.marks, linked.marks);
    // Its drive is away. It stays open for the next start.
    assert_eq!(step(tagged.id), Some(false));
    assert_eq!(left(), [tagged.id]);
    // A linked track keeps its missing grid and still gets its loudness.
    {
        let mut entries = desk.lib.entries.write();
        let e = entries.get_mut(&linked.id).unwrap();
        e.meta.remove(Entry::LOUDNESS);
    }
    assert!(left().contains(&linked.id));
    let (_, fields) = desk.pending_measurements(linked.id).unwrap();
    assert_eq!(fields, [false; 2]);
    desk.keep_loudness(linked.id, Some(-4.));
    assert_eq!(left(), [tagged.id]);

    // Tried without a result: remembered across a restart, not tried again.
    let quiet = root.path().join("One.wav");
    let mut quiet = scan(&quiet)?;
    quiet.meta.remove("TotalTime");
    desk.lib.entries.write().insert(quiet.id, quiet.clone());
    // A missing duration needs the full reservation. A memory pause must
    // leave the same job queued, even on a busy test machine.
    desk.grid_jobs.lock().add(vec![quiet.id]);
    assert_eq!(desk.grid_jobs.lock().up_next(), Some(quiet.id));
    assert_eq!(desk.analyze(quiet.id, |mib| mib <= 800), None);
    assert_eq!(desk.grid_jobs.lock().up_next(), Some(quiet.id));
    assert_eq!(step(quiet.id), Some(true));
    let saved: Entry = serde_json::from_value(json!(desk.lib.lookup(quiet.id)?))?;
    assert!(!saved.has_tempo() && !saved.wants_grid());
    assert_eq!(left(), [tagged.id]);
    Ok(())
}

#[test]
fn a_title_saved_in_0_8_0_does_not_leave_a_made_up_tempo() {
    let entry = |bpm| tagged_tempo(Id([1; 32]), "Named", bpm);
    let notes = shared::Edits {
        manual: true,
        pinned: [shared::Field::Title, shared::Field::Grid].into(),
        ..Default::default()
    };
    let settle = |bpm| {
        let mut catalog = Catalog::default();
        catalog.local.insert(Id([1; 32]), notes.clone());
        let mut entries = HashMap::from([(Id([1; 32]), entry(bpm))]);
        catalog.settle_tempos(&mut entries);
        entries.remove(&Id([1; 32])).unwrap()
    };
    assert!(!settle(120.).has_tempo() && settle(120.).wants_grid());
    assert!(settle(174.).has_tempo() && !settle(174.).takes_grid());
}
