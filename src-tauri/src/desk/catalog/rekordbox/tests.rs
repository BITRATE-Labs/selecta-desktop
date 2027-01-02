use super::super::tests::original;
use super::*;
use std::io::{Seek, SeekFrom, Write};
mod private_rows;
mod spotify;
mod waiting;

fn profile() -> Result<(tempfile::TempDir, Arc<Desk>, PathBuf)> {
    let root = tempfile::tempdir_in(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("work"),
    )?;
    let dir = root.path().join("Data");
    fs::create_dir_all(dir.join("Imports"))?;
    let a = dir.join("a.wav");
    let b = dir.join("b.wav");
    original(&a);
    original(&b);
    let mut track = fs::OpenOptions::new().write(true).open(&b)?;
    track.seek(SeekFrom::Start(140))?;
    track.write_all(&[1, 2, 3, 4])?;
    drop(track);
    let db = dir.join("Imports/master.db");
    let bytes = serde_json::to_vec(&json!({
        "schema":1,"folders":1,"skipped_refs":0,
        "artwork":{"rb:1":"01234567-89ab-cdef-0123-456789abcdef"},
        "items":{
            "rb:1":{"fields":{"Location":a,"Name":"Tide","Artist":"Lake","AverageBpm":"174"}},
            "rb:2":{"fields":{"Location":b,"Name":"Tide","Artist":"Lake","AverageBpm":"174"}},
            "rb:3":{"fields":{"Name":"Archive"},"issue":"No local audio"}},
        "lists":[{"key":"rk-list-1","name":"Echo","folder":["Sets"],"ids":["rb:2","rb:1","rb:3","rb:2"]}]
    }))?;
    fs::write(&db, bytes)?;
    let desk = Desk::new(dir, root.path().to_owned(), "auto-test".to_string())?;
    desk.read_native("connect", &Value::Null)?;
    Ok((root, desk, db))
}

#[test]
fn linked_artwork_is_read_only_and_tied_to_the_open_collection() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let before = desk.lib.entries.read().len();
    let epoch = desk.native.editions()[0].epoch;
    let folder = db
        .parent()
        .unwrap()
        .join("share/PIONEER/Artwork/012/34567-89ab-cdef-0123-456789abcdef");
    fs::create_dir_all(&folder)?;
    image::RgbImage::new(512, 256).save(folder.join("artwork.jpg"))?;
    let cover = desk.jacket("rb:1", epoch, crate::art::Size::List)?.unwrap();
    let small = image::load_from_memory(&cover)?;
    assert_eq!((small.width(), small.height()), (64, 32));
    let packed = desk.native_index(epoch)?;
    let index: Value = serde_json::from_reader(flate2::read::GzDecoder::new(packed.as_slice()))?;
    assert_eq!(index["covers"], json!(["rb:1"]));
    assert!(index.get("artwork").is_none());
    assert!(
        desk.jacket("rb:2", epoch, crate::art::Size::List)?
            .is_none()
    );
    assert!(desk.jacket("rb:3", epoch, crate::art::Size::List).is_err());
    assert!(
        desk.jacket("rb:1", epoch + 1, crate::art::Size::List)
            .is_err()
    );
    assert!(
        crate::art::linked_art(
            &db,
            "../34567-89ab-cdef-0123-456789abcdef",
            crate::art::Size::List
        )
        .is_none()
    );
    assert_eq!(
        desk.linked_cover_path("rb:1", epoch)?,
        desk.root.join("a.wav")
    );
    assert!(desk.linked_cover_path("rb:1", epoch + 1).is_err());
    assert!(desk.linked_cover_path("other", epoch).is_err());
    desk.native.clear();
    assert!(desk.jacket("rb:1", epoch, crate::art::Size::List).is_err());
    assert!(desk.linked_cover_path("rb:1", epoch).is_err());
    assert_eq!(desk.lib.entries.read().len(), before);
    Ok(())
}

#[cfg(windows)]
#[test]
fn reveal_linked_rows_checks_the_exact_edition_and_skips_import() -> Result<()> {
    let (_root, desk, _db) = profile()?;
    let before = desk.lib.entries.read().len();
    let epoch = desk.native.editions()[0].epoch;
    assert_eq!(
        desk.reveal_path("rb:2", Some(epoch))?,
        desk.root.join("b.wav")
    );
    assert!(desk.reveal_path("rb:3", Some(epoch)).is_err());
    assert!(desk.reveal_path("rb:2", None).is_err());
    desk.native.clear();
    assert!(desk.reveal_path("rb:2", Some(epoch)).is_err());
    assert_eq!(desk.lib.entries.read().len(), before);
    Ok(())
}

fn write_linked_cue_fixture(db: &Path) -> Result<(Vec<u8>, Vec<u8>)> {
    let mut index: Value = serde_json::from_slice(&fs::read(db)?)?;
    index["analysis"] = json!({"rb:1":"ANLZ0001.DAT"});
    let hot = Cue {
        key: "rb-cue-1".into(),
        kind: "cue".into(),
        slot: Some(0),
        at: 6000,
        ..Default::default()
    };
    let free = Cue {
        key: "rb-cue-2".into(),
        at: 18000,
        slot: Some(1),
        ..hot.clone()
    };
    index["items"]["rb:1"]["cues"] = json!([hot, free]);
    let bytes = serde_json::to_vec(&index)?;
    fs::write(db, &bytes)?;
    let mut dat = vec![];
    for word in [
        *b"PMAI",
        12u32.to_be_bytes(),
        52u32.to_be_bytes(),
        *b"PQTZ",
        24u32.to_be_bytes(),
        40u32.to_be_bytes(),
        [0; 4],
        [0; 4],
        2u32.to_be_bytes(),
        [0, 1, 46, 224],
        125u32.to_be_bytes(),
        [0, 2, 46, 224],
        625u32.to_be_bytes(),
    ] {
        dat.extend_from_slice(&word);
    }
    let file = db.with_file_name("ANLZ0001.DAT");
    fs::write(&file, &dat)?;
    Ok((bytes, dat))
}

fn assert_saved_linked_cue(desk: &Arc<Desk>, id: Id) -> Result<()> {
    let stored: Data = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
    assert_eq!(stored.catalog.point(id, 0).unwrap().at, 0);
    assert!(stored.catalog.local[&id].selecta_grid);
    let current = desk.dispatch(json!({"cmd":"analysis","library":true,"id":id}))?;
    assert_eq!(
        current["linked_cues"]["current"]["rb-cue-1"],
        json!([0, null])
    );
    Ok(())
}

#[test]
fn linked_cue_timing_survives_reload_and_can_return_to_source() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let (bytes, dat) = write_linked_cue_fixture(&db)?;
    desk.read_native("refresh", &Value::Null)?;
    let a: Entry = serde_json::from_value(desk.resolve_native(&json!({"epoch":2,"key":"rb:1"}))?)?;
    assert_eq!(a.marks.grid, 6000.);
    assert_eq!(a.marks.bpm, 120.);
    let id = a.id;
    let read = || desk.dispatch(json!({"cmd":"analysis","library":true,"id":id}));
    let next = Marks {
        grid: 0.,
        cue: 0.,
        ..a.marks
    };
    let save = |from: Marks, marks: Marks, align: bool| {
        desk.dispatch(json!({
            "cmd":"edit","library":true,"id":id,"marks":marks,"from":from,
            "alignLinked":align,"selectaGrid":true,"gridSet":true
        }))
    };
    assert_eq!(
        read()?["linked_cues"]["original"]["rb-cue-1"],
        json!([6000, null])
    );
    save(a.marks, next, true)?;
    let pad = |n| desk.data.lock().catalog.point(id, n).unwrap().at;
    assert_eq!((pad(0), pad(1)), (0, 18000));
    assert_saved_linked_cue(&desk, id)?;
    desk.resolve_native(&json!({"epoch":2,"key":"rb:2"}))?;
    desk.read_native("refresh", &Value::Null)?;
    assert_eq!(pad(0), 0);
    assert_eq!(desk.lib.lookup(id)?.marks, next);
    let manual = Marks {
        grid: 12000.,
        cue: 12000.,
        ..next
    };
    let snapshot = desk.collection();
    let source = &snapshot["catalog"]["linked"]["items"][id.to_string()]["cue_grid"];
    assert_eq!(source["pins"]["rb-cue-1"][0]["original"], 6000);
    desk.dispatch(json!({
        "cmd":"edit", "library":true, "id":id, "marks":manual,
        "from":next, "alignLinked":true, "gridSet":true
    }))?;
    assert_eq!((pad(0), pad(1)), (12000, 18000));
    assert_eq!(
        read()?["linked_cues"]["current"]["rb-cue-1"],
        json!([12000, null])
    );
    assert_eq!(
        read()?["linked_cues"]["original"]["rb-cue-1"],
        json!([6000, null])
    );
    save(manual, Marks { cue: 6000., ..next }, false)?;
    assert_eq!((pad(0), pad(1)), (6000, 18000));
    assert_eq!(fs::read(&db)?, bytes);
    assert_eq!(fs::read(db.with_file_name("ANLZ0001.DAT"))?, dat);
    Ok(())
}

#[test]
fn a_cue_color_from_rekordbox_never_replaces_the_one_chosen_here() -> Result<()> {
    let (_root, desk, db) = profile()?;
    write_linked_cue_fixture(&db)?;
    desk.read_native("refresh", &Value::Null)?;
    let a: Entry = serde_json::from_value(desk.resolve_native(&json!({"epoch":2,"key":"rb:1"}))?)?;
    let look = |n| -> Result<Value> {
        let data = desk.data.lock();
        let cue = data.catalog.point(a.id, n).unwrap();
        let chosen = data.catalog.local.get(&a.id);
        let chosen = chosen.and_then(|l| l.styles.get(&cue.key)).copied();
        Ok(json!(chosen.or(cue.art)))
    };
    assert_eq!((look(0)?, look(1)?), (Value::Null, Value::Null));
    let mine = json!({"ink":"violet","icon":"drop"});
    let style = serde_json::from_value(mine.clone())?;
    let mut data = desk.data.lock();
    let local = data.catalog.local.entry(a.id).or_default();
    local.styles.insert("rb-cue-1".into(), style);
    drop(data);
    let mut index: Value = serde_json::from_slice(&fs::read(&db)?)?;
    let red = json!({"ink":"#e62828","icon":"mark"});
    for cue in index["items"]["rb:1"]["cues"].as_array_mut().unwrap() {
        cue["art"] = red.clone();
    }
    fs::write(&db, serde_json::to_vec(&index)?)?;
    desk.read_native("refresh", &Value::Null)?;
    assert_eq!((look(0)?, look(1)?), (mine, red));
    Ok(())
}

#[test]
fn linked_playlist_additions_are_private_persistent_and_source_scoped() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let source = fs::read(&db)?;
    let a: Entry = serde_json::from_value(desk.resolve_native(&json!({"epoch":1,"key":"rb:1"}))?)?;
    let stamp = desk
        .data
        .lock()
        .catalog
        .linked
        .as_ref()
        .unwrap()
        .stamp
        .clone();
    let mut add = json!({"key":"rk-list-1","source":db,"stamp":stamp,"rows":[
        {"id":a.id,"near":{"row":"rb:2","nth":1,"after":false}},
        {"id":a.id,"near":null}
    ]});
    desk.edit_additions(&add)?;
    let on_disk = fs::read(desk.root.join("collection.json"))?;
    let mut restored: Data = serde_json::from_slice(&on_disk)?;
    assert_eq!(restored.catalog.added_tracks().count(), 2);
    // Isolate the additional rows from the original list's protection.
    restored.catalog.linked.as_mut().unwrap().lists[0]
        .ids
        .clear();
    assert!(restored.catalog.automatic(a.id));
    restored
        .catalog
        .private_lists
        .insert("rk-list-1".to_owned());
    assert!(!restored.catalog.automatic(a.id));
    assert!(desk.edit_additions(&add).is_err());
    add["revision"] =
        serde_json::from_slice::<Value>(&on_disk)?["catalog"]["additions"][0]["revision"].clone();
    add["source"] = json!(db.with_file_name("another.db"));
    assert!(desk.edit_additions(&add).is_err());
    add["source"] = json!(db);
    add["stamp"] = json!("stale");
    assert!(desk.edit_additions(&add).is_err());
    assert_eq!(on_disk, fs::read(desk.root.join("collection.json"))?);
    add["stamp"] = json!(stamp);
    let copy = json!({"epoch":1,"action":"duplicate","key":"rk-list-1","name":"Keep this order"});
    assert_eq!(desk.copy_playlist(&copy)?, json!({"copied":5,"skipped":1}));
    {
        let data = desk.data.lock();
        let b = data.catalog.native_ids["rb:2"].id;
        assert_eq!(
            data.catalog.playlists[0].ids,
            [b, a.id, a.id, b, a.id].map(|id| id.to_string())
        );
    }
    add["rows"] = json!([]);
    desk.edit_additions(&add)?;
    assert_eq!(desk.data.lock().catalog.added_tracks().count(), 0);
    assert_eq!(source, fs::read(db)?);
    Ok(())
}

#[test]
fn failed_private_source_copy_leaves_only_the_source_note_and_lock() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let source = fs::read(&db)?;
    let key = "rk-list-1";
    desk.library_request("privacy", &json!({"key":key,"private":true}))?;
    desk.library_request(
        "cues",
        &json!({"action":"note","list":key,"row":"rb:2#1","was":"","text":"Last repeat"}),
    )?;
    desk.flush_library()?;
    let book = desk.root.join("collection.json");
    let bytes = fs::read(&book)?;
    let snapshot = || {
        let data = desk.data.lock();
        let c = &data.catalog;
        (
            c.private_lists.clone(),
            c.private_from.clone(),
            c.unlocked_tracks.clone(),
            c.last_marked.clone(),
            c.last_paths.clone(),
            c.copies.clone(),
            c.shelf.clone(),
            c.list_notes.clone(),
            data.samples.clone(),
        )
    };
    let before = snapshot();
    let copy = json!({"epoch":1,"action":"duplicate","key":key,"name":"Local copy"});
    let blocked = desk.root.join("collection.tmp");
    fs::create_dir(&blocked)?;
    assert!(desk.copy_playlist(&copy).is_err());
    fs::remove_dir(blocked)?;
    assert!(desk.lib.list().is_empty());
    assert!(desk.data.lock().catalog.playlists.is_empty());
    assert_eq!(snapshot(), before);
    assert_eq!(fs::read(book)?, bytes);
    assert_eq!(fs::read(db)?, source);
    assert_eq!(desk.copy_playlist(&copy)?, json!({"copied":3,"skipped":1}));
    let data = desk.data.lock();
    let c = &data.catalog;
    let local = &c.playlists[0];
    assert!(c.is_private(&local.key));
    assert_eq!(c.shelf[&local.key].rows[2].note, "Last repeat");
    assert_eq!(c.shelf[&local.key].rows[0].note, "");
    assert!(c.list_notes.is_none());
    Ok(())
}

#[test]
fn source_is_deferred_and_copy_prepares_occurrences_as_one_change() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let bytes = fs::read(&db)?;
    assert!(desk.lib.list().is_empty());
    let packed = desk.native_index(1)?;
    let cursor = flate2::read::GzDecoder::new(packed.as_slice());
    let index: Value = serde_json::from_reader(cursor)?;
    assert_eq!(
        index["lists"][0]["ids"],
        json!(["rb:2", "rb:1", "rb:3", "rb:2"])
    );
    assert_eq!(index["items"]["rb:1"]["fields"]["Name"], "Tide");
    assert!(index.get("analysis").is_none());
    let mut v = json!({"epoch":1,"action":"duplicate","key":"rk-list-1","name":""});
    assert!(desk.copy_playlist(&v).is_err());
    assert!(desk.lib.list().is_empty());
    assert!(desk.data.lock().catalog.native_ids.is_empty());
    desk.data.lock().catalog.list(
        &json!({"action":"create","name":"Existing empty list"}),
        &desk.lib,
        None,
    )?;
    v["name"] = json!("Local copy");
    assert_eq!(desk.copy_playlist(&v)?, json!({"copied":3,"skipped":1}));
    assert_eq!(desk.lib.list().len(), 2);
    {
        let d = desk.data.lock();
        let lists = &d.catalog.playlists;
        assert_eq!(lists.len(), 2);
        assert_eq!(lists[0].name, "Local copy");
        assert_eq!(lists[1].name, "Existing empty list");
        let ids = &lists[0].ids;
        assert_ne!(ids[0], ids[1]);
        assert_eq!(ids[0], ids[2]);
        assert_eq!(ids[0], d.catalog.native_ids["rb:2"].id.to_string());
    }
    let old = fs::read(desk.root.join("collection.json"))?;
    assert!(desk.copy_playlist(&v).is_err());
    assert_eq!(desk.data.lock().catalog.playlists.len(), 2);
    assert_eq!(old, fs::read(desk.root.join("collection.json"))?);
    assert_eq!(fs::read(db)?, bytes);
    Ok(())
}

#[test]
fn double_click_reserves_one_free_deck_per_file_even_before_the_first_paint() -> Result<()> {
    let (_root, desk, _db) = profile()?;
    for d in &mut desk.mode.lock().session()?.live.lock().mix.board.decks {
        d.fader = 1.;
    }
    let a = json!({"epoch":1,"key":"rb:1","side":0,"before":0,"emptyOnly":true,"muteOnLoad":true});
    let b = json!({"epoch":1,"key":"rb:2","side":0,"before":0,"emptyOnly":true});
    let first = desk.reserve_native(&a)?;
    let second = desk.reserve_native(&b)?;
    assert_eq!((first.side, second.side), (0, 1));
    let mut specific = b.clone();
    specific["allowRoom"] = json!("one-deck-only");
    assert!(desk.reserve_native(&specific).is_err());
    let third = desk.reserve_native(&a)?;
    let fourth = desk.reserve_native(&b)?;
    assert_eq!((third.side, fourth.side), (2, 3));
    let extra = [&a, &b, &a, &b]
        .into_iter()
        .map(|v| desk.reserve_native(v).map(|r| (v, r)))
        .collect::<Result<Vec<_>>>()?;
    assert!(desk.reserve_native(&b).is_err());
    // Complete in reverse order. An older hash cannot choose a new deck.
    for (v, r) in extra.into_iter().rev() {
        desk.pick_native(v, r)?;
    }
    desk.pick_native(&b, fourth)?;
    desk.pick_native(&a, third)?;
    desk.pick_native(&b, second)?;
    desk.pick_native(&a, first)?;
    let ids = {
        let d = desk.data.lock();
        let a = d.catalog.native_ids["rb:1"].id;
        let b = d.catalog.native_ids["rb:2"].id;
        [a, b, a, b, a, b, a, b]
    };
    let end = std::time::Instant::now() + std::time::Duration::from_secs(4);
    loop {
        let board = desk.mode.lock().session()?.planned();
        assert!(board.decks.iter().all(|d| !d.playing && d.starts == 0));
        if board.decks.map(|d| d.id) == ids {
            assert_eq!(
                board.decks.map(|d| d.fader),
                [0., 1., 0., 1., 0., 1., 0., 1.]
            );
            break;
        }
        ensure!(
            std::time::Instant::now() < end,
            "A reserved deck didn't load"
        );
        thread::sleep(std::time::Duration::from_millis(2));
    }
    assert!(desk.reserve_native(&b).is_err());
    Ok(())
}

#[test]
fn delayed_pick_and_stale_epoch_cannot_start_an_unwanted_edit() -> Result<()> {
    let (_root, desk, _db) = profile()?;
    let start = desk.mode.lock().session()?.planned().decks[0];
    let a = json!({"epoch":1,"key":"rb:1","side":0,"before":start.rev,"muteOnLoad":true});
    let b = json!({"epoch":1,"key":"rb:2","side":0,"before":start.rev});
    let late = desk.reserve_native(&a)?;
    let next = desk.reserve_native(&b)?;
    assert_eq!(desk.pick_native(&a, late)?, Value::Null);
    assert_eq!(
        desk.mode.lock().session()?.planned().decks[0].rev,
        start.rev
    );
    let picked = desk.pick_native(&b, next)?;
    let b_id = desk.data.lock().catalog.native_ids["rb:2"].id;
    assert_eq!(picked, json!(b_id));
    // The session owns decoding. A successful pick only queues the change.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(4);
    let current = loop {
        let d = desk.mode.lock().session()?.planned().decks[0];
        assert!(!d.playing && d.starts == 0);
        if d.rev != start.rev {
            assert_eq!(d.id, b_id);
            if d.length != 0 {
                break d;
            }
        }
        assert!(std::time::Instant::now() < deadline, "Load never completed");
        thread::sleep(std::time::Duration::from_millis(2))
    };
    assert_eq!(current.id, b_id);
    assert!(!current.playing);
    assert_eq!(
        current.fader, start.fader,
        "a superseded pick must not mute the winner"
    );
    desk.read_native("refresh", &Value::Null)?;
    assert!(desk.resolve_native(&a).is_err());
    assert!(desk.reserve_native(&a).is_err());
    let after = desk.mode.lock().session()?.planned().decks[0];
    assert_eq!((after.id, after.playing), (b_id, false));
    Ok(())
}

#[test]
fn failed_refresh_keeps_last_good_library_and_revoked_edits_stay_unavailable() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let a = json!({"epoch":1,"key":"rb:1"});
    let b = json!({"epoch":1,"key":"rb:2"});
    let item: Entry = serde_json::from_value(desk.resolve_native(&a)?)?;
    let original = fs::read(&db)?;
    fs::write(&db, b"{")?;
    assert!(desk.read_native("refresh", &Value::Null).is_err());
    assert_eq!(desk.native.summary()["epoch"], 1);
    fs::write(&db, &original)?;
    desk.read_native("pause", &Value::Null)?;
    desk.read_native("connect", &Value::Null)?;
    assert_eq!(desk.native.summary()["epoch"], 1);
    desk.read_native("resume", &Value::Null)?;
    let moved = desk.root.join("alternate.wav");
    fs::rename(&item.path, &moved)?;
    assert!(desk.resolve_native(&a).is_err());
    assert!(desk.resolve_native(&b).is_ok());
    desk.read_native("refresh", &Value::Null)?;
    assert_eq!(desk.native.summary()["missing"], 2);
    assert!(!desk.data.lock().catalog.native_ids.contains_key("rb:1"));
    assert!(
        desk.resolve_native(&json!({"epoch":2,"key":"rb:1"}))
            .is_err()
    );
    Ok(())
}
#[test]
fn rejected_refresh_keeps_the_offline_cache_and_held_cue_protects_deck() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let path = desk.root.join("Rekordbox.index");
    let before = fs::read(&path)?;
    let mut newer: Value = serde_json::from_slice(&fs::read(&db)?)?;
    newer["items"]["rb:1"]["fields"]["Name"] = json!("Remastered");
    fs::write(db, serde_json::to_vec(&newer)?)?;
    // Deterministically fail the collection commit after a valid new read.
    fs::create_dir(desk.root.join("collection.tmp"))?;
    assert!(desk.read_native("refresh", &Value::Null).is_err());
    assert_eq!(desk.native.summary()["epoch"], 1);
    assert_eq!(fs::read(path)?, before);
    let pick = json!({"epoch":1,"key":"rb:2","side":0,"before":0});
    {
        let mode = desk.mode.lock();
        let s = mode.session()?;
        s.live.lock().mix.board.decks[0].holding = true;
    }
    assert!(desk.reserve_native(&pick).is_err());
    Ok(())
}

#[test]
fn private_confirmation_cannot_cross_room_or_edit_boundaries() -> Result<()> {
    let (_root, desk, _db) = profile()?;
    let a: Entry = serde_json::from_value(desk.resolve_native(&json!({"epoch":1,"key":"rb:1"}))?)?;
    let mut change = Change::new(0, Op::Select, 0.);
    change.id = a.id;
    change.marks = Some(a.marks);
    assert!(
        desk.control_in(
            change,
            Some(ShareOnce {
                invite: "previous room",
                id: a.id,
                show_title: false
            })
        )
        .is_err()
    );
    assert_ne!(desk.mode.lock().session()?.planned().decks[0].id, a.id);
    Ok(())
}

#[test]
fn cold_start_during_a_source_write_uses_last_good_index_and_retries() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let original = fs::read(&db)?;
    let old = fs::read(desk.root.join("Rekordbox.index"))?;
    let stamp = desk
        .data
        .lock()
        .catalog
        .linked
        .as_ref()
        .unwrap()
        .stamp
        .clone();
    desk.native.clear();
    fs::write(&db, b"{")?;
    desk.read_native("connect", &Value::Null)?;
    assert_eq!(desk.native.summary()["records"], 3);
    assert_eq!(desk.native.by_epoch(2)?.stamp, stamp);
    assert_eq!(old, fs::read(desk.root.join("Rekordbox.index"))?);
    let mut changed: Value = serde_json::from_slice(&original)?;
    changed["items"]["rb:1"]["fields"]["Name"] = json!("After the save");
    fs::write(&db, serde_json::to_vec(&changed)?)?;
    desk.read_native("connect", &Value::Null)?;
    assert_eq!(
        desk.native.by_epoch(3)?.index.items["rb:1"].fields["Name"],
        "After the save"
    );
    desk.read_native("pause", &Value::Null)?;
    desk.read_native("refresh", &Value::Null)?;
    assert!(desk.data.lock().catalog.source_paused);
    Ok(())
}

#[test]
fn switching_an_edit_keeps_old_playback_identity_out_of_the_browser() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let row: Entry =
        serde_json::from_value(desk.resolve_native(&json!({"epoch":1,"key":"rb:1"}))?)?;
    assert_eq!(desk.collection()["songs"].as_array().unwrap().len(), 1);
    let mut changed: Value = serde_json::from_slice(&fs::read(&db)?)?;
    changed["items"]["rb:1"]["fields"]["Location"] = json!(desk.root.join("b.wav"));
    fs::write(db, serde_json::to_vec(&changed)?)?;
    desk.read_native("refresh", &Value::Null)?;
    assert_eq!(desk.collection()["songs"], json!([]));
    assert!(
        desk.lib.lookup(row.id).is_ok(),
        "an older take still needs the original edit"
    );
    let new: Entry =
        serde_json::from_value(desk.resolve_native(&json!({"epoch":2,"key":"rb:1"}))?)?;
    assert_ne!(new.id, row.id);
    assert_eq!(desk.collection()["songs"].as_array().unwrap().len(), 1);
    assert_eq!(desk.collection()["songs"][0]["id"], json!(new.id));
    Ok(())
}

#[test]
fn moved_source_does_not_drop_local_playlist_entries() -> Result<()> {
    let (_root, desk, db) = profile()?;
    desk.copy_playlist(
        &json!({"epoch":1,"action":"duplicate","key":"rk-list-1","name":"Saved locally"}),
    )?;
    let mut changed: Value = serde_json::from_slice(&fs::read(&db)?)?;
    changed["items"] = json!({});
    changed["lists"] = json!([]);
    fs::write(db, serde_json::to_vec(&changed)?)?;
    desk.read_native("refresh", &Value::Null)?;
    let view = desk.collection();
    assert_eq!(view["songs"].as_array().unwrap().len(), 2);
    assert_eq!(
        view["catalog"]["playlists"][0]["ids"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    Ok(())
}

#[test]
fn startup_connect_waits_for_index_rebind() -> Result<()> {
    let (_root, desk, _) = profile()?;
    desk.native.clear();
    let guard = desk.native.resolving.lock();
    let worker = desk.clone();
    let job = std::thread::spawn(move || worker.import_source(&json!({"method":"rebind"})));
    let start = std::time::Instant::now();
    while !desk.importing.lock().active {
        assert!(start.elapsed().as_secs() < 5, "rebind never started");
        std::thread::yield_now();
    }
    let opener = desk.clone();
    let connect = std::thread::spawn(move || opener.import_source(&json!({"method":"connect"})));
    // Let connect reach the busy importer while publication is held.
    std::thread::sleep(std::time::Duration::from_millis(100));
    drop(guard);
    job.join().unwrap()?;
    connect.join().unwrap()?;
    assert!(desk.native.state.lock().is_some());
    assert!(!desk.importing.lock().active);
    Ok(())
}

#[test]
fn startup_finds_virtualdj_once_and_respects_remove_after_restart() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let dir = db.parent().unwrap().join("VirtualDJ");
    let startup = json!({"provider":"virtualdj","method":"detected"});
    assert!(desk.other_library(&startup)?.is_null());
    fs::create_dir(&dir)?;
    let xml = dir.join("database.xml");
    let song = db.parent().unwrap().parent().unwrap().join("a.wav");
    let body = format!(
        r#"<VirtualDJ_Database Version="8.5"><Song FilePath="{}"><Tags Title="Test"/><Scan Key="4A" Bpm="0.5"/></Song></VirtualDJ_Database>"#,
        quick_xml::escape::escape(song.to_string_lossy())
    );
    fs::write(&xml, &body)?;
    assert_eq!(desk.other_library(&startup)?["records"], 1);
    assert!(desk.other_library(&startup)?.is_null());
    desk.other_library(&json!({"provider":"virtualdj","method":"disconnect"}))?;
    let path = desk.root.clone();
    let app = desk.app_dir.clone();
    drop(desk);
    let desk = Desk::new(path, app, "auto-test".to_string())?;
    assert!(desk.other_library(&startup)?.is_null());
    assert_eq!(
        desk.other_library(&json!({"provider":"virtualdj","method":"file"}))?["records"],
        1
    );
    assert!(
        desk.data
            .lock()
            .catalog
            .collections
            .contains_key(&Kind::VirtualDj)
    );
    assert_eq!(fs::read_to_string(xml)?, body);
    Ok(())
}

#[test]
fn linked_xml_refreshes_only_on_change_and_keeps_last_good_index() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let folder = db.parent().unwrap().join("iTunes");
    fs::create_dir_all(&folder)?;
    let xml = folder.join("iTunes Music Library.xml");
    let track = db.parent().unwrap().parent().unwrap().join("a.wav");
    let body = format!(
        r#"<plist><dict><key>Tracks</key><dict><key>2</key><dict><key>Name</key><string>Test</string><key>Location</key><string>{}</string></dict></dict></dict></plist>"#,
        url::Url::from_file_path(&track).unwrap()
    );
    fs::write(&xml, &body)?;
    let startup = json!({"provider":"itunes","method":"detected"});
    let check = json!({"provider":"itunes","method":"check"});
    let first = desk.other_library(&startup)?;
    assert_eq!(first["records"], 1);
    assert_eq!(first["missing"], 0);
    assert!(desk.other_library(&check)?.is_null());
    fs::write(&xml, "<plist>")?;
    assert!(desk.other_library(&check).is_err());
    assert_eq!(
        desk.native.other_summary()["itunes"]["epoch"],
        first["epoch"]
    );
    let changed = body.replace("Test", "Second edition");
    fs::write(&xml, &changed)?;
    let second = desk.other_library(&check)?;
    assert_ne!(second["epoch"], first["epoch"]);
    assert_eq!(fs::read_to_string(xml)?, changed);
    let original = desk.resolve_native(&json!({"epoch":1,"key":"rb:1"}))?;
    let imported = desk.resolve_native(&json!({"epoch":second["epoch"],"key":"itunes:track:2"}))?;
    assert_eq!(original["id"], imported["id"]);
    desk.other_library(&json!({"provider":"itunes","method":"disconnect"}))?;
    assert!(desk.other_library(&startup)?.is_null());
    Ok(())
}

/// Serato writes each cue into the music file, so every one makes another file.
#[test]
fn a_cue_set_here_survives_a_cue_saved_in_serato() -> Result<()> {
    use exchange::serato::tests::{cue, encode_points, fixture, id3, wav};
    let (root, desk, _) = profile()?;
    fixture(&desk.root.join("Imports"));
    let song = desk.root.join("Imports/Discs/左.wav");
    let save = |at: u32| {
        let points = encode_points(&[("CUE", cue(0, at, "Serato"))]);
        fs::write(&song, wav(1024, &id3(4, &[("Serato Markers2", &points)])))
    };
    let library = |method| desk.other_library(&json!({"provider":"serato","method":method}));
    let open = |desk: &Desk| -> Result<Id> {
        let edition = desk.native.others.lock()[&Kind::Serato].clone();
        let mut rows = edition.index.items.iter();
        let row = rows.find(|(_, i)| i.fields.get("Location").map(Path::new) == Some(&*song));
        let row = desk.resolve_native(&json!({"key":row.unwrap().0,"epoch":edition.epoch}))?;
        field(&row, "id")
    };
    let cues = |id| -> Vec<u64> {
        let data = desk.data.lock();
        let notes = data.catalog.local.get(&id);
        notes.map_or(vec![], |n| n.cues.iter().map(|c| c.at).collect())
    };
    let mut listener = sounds::Listener::default();
    save(100)?;
    library("folder")?;
    let first = open(&desk)?;
    let mut old = first;
    desk.change(|data| data.catalog.local_cue(old, 4_800, Some(1), "Mine".into()))?;
    while listener.turn(&desk) {}
    for at in [250, 400] {
        save(at)?;
        library("refresh")?;
        let new = open(&desk)?;
        assert_ne!(new, old);
        // On the first load, also while music plays.
        assert_eq!(cues(new), [4_800]);
        {
            let data = desk.data.lock();
            assert!(!data.catalog.visible_edit(old) && data.catalog.visible_edit(new));
            let bound = data.catalog.collections[&Kind::Serato].ids.values();
            let item = bound
                .filter(|b| b.id == new)
                .find_map(|b| b.enriched.clone());
            let theirs = serde_json::to_string(&item.unwrap())?;
            assert!(theirs.contains("Serato"), "{theirs}");
        }
        old = new;
    }
    // The first file again, as from a backup.
    save(100)?;
    library("refresh")?;
    assert_eq!(open(&desk)?, first);
    assert_eq!(cues(first), [4_800]);
    let data = desk.data.lock();
    assert!(!data.catalog.visible_edit(old) && data.catalog.visible_edit(first));
    drop(root);
    Ok(())
}

#[test]
fn a_macs_leftover_files_are_not_tracks_and_leave_the_order_alone() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let a: Entry = serde_json::from_value(desk.resolve_native(&json!({"epoch":1,"key":"rb:1"}))?)?;
    let junk = desk.root.join("._a.wav");
    fs::write(&junk, b"\0\x05\x16\x07\0\x02\0\0")?;
    let mut doc: Value = serde_json::from_slice(&fs::read(&db)?)?;
    doc["items"]["rb:8"] =
        json!({"fields":{"Location":desk.root.join("._gone.wav"),"Name":"._gone"}});
    doc["items"]["rb:9"] = json!({"fields":{"Location":junk,"Name":"._a"}});
    doc["lists"][0]["ids"] = json!(["rb:9", "rb:2", "rb:9", "rb:1", "rb:3", "rb:2", "rb:8"]);
    fs::write(&db, serde_json::to_vec(&doc)?)?;
    let stamp = desk
        .data
        .lock()
        .catalog
        .linked
        .as_ref()
        .unwrap()
        .stamp
        .clone();
    // Placed beside the leftover rows by an earlier version.
    let row = |row: &str, nth: usize, after: bool| json!({"id":a.id,"near":{"row":row,"nth":nth,"after":after}});
    desk.edit_additions(&json!({"key":"rk-list-1","source":db,"stamp":stamp,"rows":[
        row("rb:9", 0, false), row("rb:9", 1, true), row("rb:2", 1, true), row("rb:8", 0, true)
    ]}))?;
    let before = desk.collection();
    let report = desk.read_native("refresh", &Value::Null)?;
    assert_eq!(
        (&report["items"], &report["missing"]),
        (&json!(3), &json!(1))
    );
    let packed = desk.native_index(desk.native.summary()["epoch"].as_u64().unwrap())?;
    let index: Value = serde_json::from_reader(flate2::read::GzDecoder::new(packed.as_slice()))?;
    assert_eq!(
        index["lists"][0]["ids"],
        json!(["rb:2", "rb:1", "rb:3", "rb:2"])
    );
    assert!(index["items"].get("rb:9").is_none() && index["items"].get("rb:8").is_none());
    check_saved_additions(
        &desk,
        &before["catalog"]["additions"][0]["rows"],
        json!([
            row("rb:2", 0, false),
            row("rb:2", 0, true),
            row("rb:2", 1, true),
            row("rb:2", 1, true)
        ]),
    )
}

/// A source refresh can move an anchor without changing which occurrence
/// a note belongs to, even for four consecutive copies of one track.
fn check_saved_additions(desk: &Desk, before: &Value, mut expected: Value) -> Result<()> {
    let rows = before.as_array().unwrap();
    assert_eq!(rows.len(), expected.as_array().unwrap().len());
    let mut keys = std::collections::HashSet::new();
    for (index, row) in rows.iter().enumerate() {
        let key = row["key"].as_str().unwrap();
        assert_eq!(key.len(), 16);
        assert!(
            key.bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        );
        assert!(keys.insert(key));
        expected[index]["key"] = row["key"].clone();
    }
    let saved: Value = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
    assert_eq!(saved["catalog"]["additions"][0]["rows"], expected);
    Ok(())
}

/// A damaged crate or list is shown empty. That says nothing about what the
/// DJ keeps private in it.
#[test]
fn a_private_playlist_that_cannot_be_read_still_hides_its_tracks() -> Result<()> {
    use exchange::serato::tests::fixture;
    for kind in [Kind::Serato, Kind::VirtualDj] {
        let (root, desk, _) = profile()?;
        let imports = desk.root.join("Imports");
        // The song, the file of its list, and that list without the song.
        let (song, file, without) = if kind == Kind::Serato {
            let source = fixture(&imports);
            let empty = fs::read(source.join("Subcrates/Zulu.crate"))?;
            (
                imports.join("Discs/左.wav"),
                source.join("Subcrates/Dawn%%Pool%%深い.crate"),
                empty,
            )
        } else {
            let dir = imports.join("VirtualDJ");
            fs::create_dir_all(dir.join("MyLists"))?;
            let song = dir.join("Song.wav");
            fs::copy(root.path().join("Data/a.wav"), &song)?;
            let path = song.to_string_lossy().replace('&', "&amp;");
            let size = song.metadata()?.len();
            fs::write(
                dir.join("database.xml"),
                format!(
                    r#"<VirtualDJ_Database Version="8.5"><Song FilePath="{path}" FileSize="{size}"><Tags Title="Test"/></Song></VirtualDJ_Database>"#
                ),
            )?;
            let file = dir.join("MyLists/Dubs.vdjfolder");
            fs::write(
                &file,
                format!(r#"<VirtualFolder><song path="{path}" size="{size}"/></VirtualFolder>"#),
            )?;
            (song, file, b"<VirtualFolder></VirtualFolder>".to_vec())
        };
        let library = |method: &str| desk.other_library(&json!({"provider":kind,"method":method}));
        let edition = || desk.native.others.lock()[&kind].clone();
        let whole = fs::read(&file)?;
        library(if kind == Kind::Serato {
            "folder"
        } else {
            "file"
        })?;
        let now = edition();
        let row = now
            .index
            .items
            .iter()
            .find(|(_, i)| i.fields.get("Location").map(Path::new) == Some(&*song));
        let row = row.unwrap().0.clone();
        let id: Id = field(
            &desk.resolve_native(&json!({"key":row,"epoch":now.epoch}))?,
            "id",
        )?;
        let list = now.index.lists.iter().find(|l| l.ids.contains(&row));
        let key = list.unwrap().key.clone();
        desk.library_request("privacy", &json!({"key":key,"private":true}))?;
        let private = || {
            let data = desk.data.lock();
            let private = data.catalog.protected(id);
            assert!(!private || !data.catalog.visible_edit(id));
            private
        };
        assert!(private());

        fs::write(&file, &whole[..whole.len() - 3])?;
        for _ in 0..2 {
            library("refresh")?;
            let now = edition();
            let list = now.index.lists.iter().find(|l| l.key == key).unwrap();
            assert!(list.name.ends_with("(could not be read)") && list.ids.is_empty());
            assert!(private(), "{kind:?}");
            desk.save()?;
        }
        // Another part is missing, and the list with it.
        fs::write(&file, &whole)?;
        library("refresh")?;
        fs::remove_file(&file)?;
        library("refresh")?;
        assert!(!private(), "deleted, {kind:?}");
        fs::write(&file, &whole)?;
        library("refresh")?;
        assert!(private());
        let read = edition();
        let mut partly = Index {
            items: read.index.items.clone(),
            ..Default::default()
        };
        partly.unread.part = true;
        let partly = Arc::new(Edition {
            reader: match read.reader.volume() {
                Some(volume) => Reader::Serato {
                    volume,
                    files: HashMap::new(),
                },
                None => Reader::Library(kind, HashMap::new()),
            },
            index: partly,
            epoch: 99,
            file: read.file.clone(),
            stamp: "partly".into(),
            references: Default::default(),
            missing: 0,
            packed: Default::default(),
            known: Default::default(),
            dropped: Default::default(),
        });
        desk.install_index(partly, false)?;
        assert!(private(), "a drive could not be read, {kind:?}");

        // Its drive is away for one refresh, then back before the next.
        library("refresh")?;
        let away = song.with_extension("away");
        fs::rename(&song, &away)?;
        library("refresh")?;
        fs::rename(&away, &song)?;
        assert!(private(), "{kind:?}");

        // A clean read that shows the song outside the list opens it.
        fs::write(&file, without)?;
        library("refresh")?;
        assert!(!private(), "{kind:?}");
    }
    Ok(())
}
