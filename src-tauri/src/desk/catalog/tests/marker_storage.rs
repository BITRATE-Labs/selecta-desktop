use super::*;

struct Library {
    dir: tempfile::TempDir,
    deck: Deck,
}

impl Library {
    fn new() -> Result<(Self, Arc<Desk>)> {
        let dir = tempfile::tempdir()?;
        let entry = drums(&dir.path().join("source.wav"));
        let deck = Deck {
            id: entry.id,
            length: (30 * RATE) as usize,
            pos: 240000.,
            marks: entry.marks,
            rev: 1,
            ..Default::default()
        };
        let full = Self { dir, deck };
        let desk = full.open()?;
        desk.lib.entries.write().insert(entry.id, entry);
        desk.save()?;
        Ok((full, desk))
    }

    // Library-only host. No devices or background save thread.
    fn open(&self) -> Result<Arc<Desk>> {
        let base = self.dir.path();
        let desk = Desk::open(base.join("Data"), base.into(), "auto-markers".into(), true)?;
        desk.mode.lock().session()?.live.lock().mix.board.decks[0] = self.deck;
        Ok(desk)
    }

    fn reopen(&self, desk: Arc<Desk>) -> Result<Arc<Desk>> {
        desk.flush_library()?;
        drop(desk);
        self.open()
    }

    fn put(&self, desk: &Desk, puts: Value) -> Result<Value> {
        let d = self.deck;
        desk.library_request(
            "cues",
            &json!({"side":0,"id":d.id,"rev":d.rev,"action":"put","puts":puts}),
        )
    }

    fn file(&self) -> Result<Vec<u8>> {
        Ok(fs::read(self.dir.path().join("Data/collection.json"))?)
    }
}

const FIRST: &str = "mine-0000000000000001";

#[test]
fn overview_marker_saves_at_the_clicked_frame_and_rejects_old_writers() -> Result<()> {
    let (library, desk) = Library::new()?;
    let d = library.deck;
    let at = 257123;
    let state = json!({"at":at,"end":null,"memory":true,"pad":null,"name":"",
        "art":null,"hidden":false,"note":"","hover":false});
    let reply = library.put(&desk, json!([{"key":FIRST,"was":null,"now":state}]))?;
    assert_eq!(reply[0]["now"], state);
    assert_ne!(at as f64, d.pos);
    let saved = || json!(desk.data.lock().catalog);
    let before = saved();
    let req = |action: &str| {
        json!({"side":0,"id":d.id,"rev":d.rev,"action":action,
        "key":FIRST,"at":123,"name":"Changed"})
    };
    for action in ["store", "rename", "hide", "restore", "style", "remove"] {
        let error = desk.library_request("cues", &req(action)).unwrap_err();
        assert_eq!(error.to_string(), "Unknown cue action", "{action}");
    }
    assert_eq!(saved(), before);
    let saved = library.reopen(desk)?;
    let data = saved.data.lock();
    let cue = &data.catalog.local[&d.id].cues[0];
    assert_eq!((cue.at, cue.slot), (at, None));
    assert!(cue.is_memory());
    assert_eq!(
        data.catalog.notes[&d.id.to_string()].when[FIRST].last.len(),
        4
    );
    Ok(())
}

#[test]
fn desktop_calls_one_beat_but_edits_the_original_import() -> Result<()> {
    let desk = flx_decks(720_000)?;
    let d = desk.prepared(0)?;
    let at = 480_000;
    let cue = Cue {
        key: "linked".into(),
        kind: "cue".into(),
        at: at + 2208,
        ..Default::default()
    };
    {
        let mut data = desk.data.lock();
        let cat = &mut data.catalog;
        let source = exchange::Exported {
            cues: vec![cue.clone()],
            ..Default::default()
        };
        cat.linked = Some(Linked {
            items: [(d.id.to_string(), source)].into(),
            ..Default::default()
        });
        cat.local
            .entry(d.id)
            .or_default()
            .pinned
            .insert(shared::Field::Grid);
    }
    desk.dispatch(json!({
        "cmd":"record_phrases", "side":0, "id":d.id, "rev":d.rev,
        "markers":[{"at":at,"kind":"drop","origin":"detected"}],
        "primary":at,"lines":[at],"sections":[at],"memory_beats":[[cue.at,at]]
    }))?;
    let mut req = json!({"side":0,"id":d.id,"rev":d.rev,"action":"go","key":cue.key});
    desk.library_request("cues", &req)?;
    let deck = wait_for_midi(&desk, 2).decks[0];
    assert_eq!((deck.pos, deck.marks.cue), (at as f64, at as f64));
    desk.remember_beat(0, d.id, d.rev)?;
    assert!(desk.data.lock().catalog.local[&d.id].cues.is_empty());
    assert!(desk.adjacent_cue(0, true, false).is_err());

    let was =
        shared::State::read(&cue.key, &Edits::default(), &Default::default(), Some(&cue)).unwrap();
    let now = shared::State {
        hidden: true,
        ..was.clone()
    };
    req["action"] = json!("put");
    req["puts"] = json!([{"key":cue.key, "was":was, "now":now}]);
    desk.library_request("cues", &req)?;
    let data = desk.data.lock();
    assert!(data.catalog.visible_cues(d.id).next().is_none());
    assert_eq!(data.catalog.imported_cues(d.id), vec![cue]);
    Ok(())
}

#[test]
fn desktop_go_checks_the_loaded_revision_and_leaves_the_marker_unchanged() -> Result<()> {
    let desk = flx_decks(48000)?;
    let d = desk.prepared(0)?;
    let req = json!({"side":0,"id":d.id,"rev":d.rev,"action":"put","puts":[{
        "key":FIRST,"was":null,"now":{"at":12345,"end":null,"memory":true,
        "pad":null,"name":"Entry","art":null,"hidden":false,"note":"","hover":false}
    }]});
    desk.library_request("cues", &req)?;
    let before = json!(desk.data.lock().catalog.local);
    let mut go = json!({"side":0,"id":d.id,"rev":d.rev + 1,"action":"go","key":FIRST});
    assert!(desk.library_request("cues", &go).is_err());
    go["rev"] = json!(d.rev);
    desk.library_request("cues", &go)?;
    let deck = wait_for_midi(&desk, 2).decks[0];
    assert_eq!((deck.pos, deck.marks.cue), (12345., 12345.));
    assert!(!deck.playing);
    assert_eq!(json!(desk.data.lock().catalog.local), before);
    Ok(())
}

/// The library keeps the saved start of a track through every edit made while
/// a called memory cue is the deck's Cue.
#[test]
fn a_called_cue_stays_on_its_deck() -> Result<()> {
    let desk = flx_decks(48000)?;
    let d = desk.prepared(0)?;
    let saved = Marks {
        cue: 2000.,
        ..d.marks
    };
    let entry = Entry {
        id: d.id,
        marks: saved,
        ..drums(&desk.root.join("source.wav"))
    };
    desk.lib.entries.write().insert(d.id, entry);
    for side in 0..4 {
        let mode = desk.mode.lock();
        mode.session()?.live.lock().mix.board.decks[side].marks = saved;
    }
    let row = || desk.lib.lookup(d.id).unwrap().marks;
    shared::add_cue(
        &mut desk.data.lock().catalog.local,
        d.id,
        12345,
        None,
        String::new(),
    )?;
    desk.adjacent_cue(0, false, false)?;
    assert_eq!(wait_for_midi(&desk, 2).decks[0].marks.cue, 12345.);
    assert_eq!(row(), saved);

    // The editor sends the marks of the track.
    let mut edit = json!({"side":0,"id":d.id,"rev":d.rev,"gridSet":true,
        "marks":{"bpm":170.,"grid":400.,"cue":2000.,"drop":0.}});
    desk.edit(&edit)?;
    let now = wait_for_midi(&desk, 3).decks[0];
    assert_eq!((now.pos, now.marks.cue), (12345., 12345.));
    assert_eq!((now.marks.grid, row().grid, row().cue), (400., 400., 2000.));

    // So does a grid that was still being measured.
    let measured = json!({"bpm":171.,"grid":410.,"cue":2000.,"drop":0.});
    desk.edit(&json!({"side":0,"id":d.id,"rev":d.rev,"automatic":true,
        "from":edit["marks"],"marks":measured,"gridSet":true}))?;
    let now = wait_for_midi(&desk, 4).decks[0];
    assert_eq!((now.pos, now.marks.cue), (12345., 12345.));
    assert_eq!((now.marks.bpm, row().bpm, row().cue), (171., 171., 2000.));

    let press = |note: u8| {
        let hit = vec![[0x90, note, 127], [0x90, note, 0]];
        desk.midi.test_message(&desk, "lab-flx", hit)
    };
    press(66)?;
    let now = wait_for_midi(&desk, 5).decks[0];
    assert_eq!((now.marks.cue, now.marks.drop), (12345., 12345.));
    assert_eq!((row().cue, row().drop), (2000., 12345.));

    // The saved start stays a stop of the arrows, and is Cue again.
    desk.adjacent_cue(0, false, false)?;
    let now = wait_for_midi(&desk, 7).decks[0];
    assert_eq!((now.pos, now.marks.cue), (2000., 2000.));
    desk.adjacent_cue(0, true, false)?;
    assert_eq!(wait_for_midi(&desk, 9).decks[0].marks.cue, 12345.);

    // Only a DJ who sets the start here saves it.
    press(73)?;
    assert_eq!(wait_for_midi(&desk, 10).decks[0].marks.cue, 12345.);
    assert_eq!(row().cue, 12345.);
    edit["cueSet"] = json!(true);
    desk.edit(&edit)?;
    let now = wait_for_midi(&desk, 11).decks[0];
    assert_eq!((now.marks.cue, row().cue), (2000., 2000.));
    Ok(())
}

/// A friend's track is in no library, and still keeps the start it came with.
#[test]
fn a_called_cue_on_a_friends_track_leaves_its_start() -> Result<()> {
    let desk = flx_decks(48000)?;
    let id = Id([9; 32]);
    let file = Clip::new(Id([43; 32]), vec![[0.; 2]; 48000]);
    let saved = Marks {
        cue: 2000.,
        ..desk.prepared(0)?.marks
    };
    let entry = Entry {
        id: file.id,
        marks: saved,
        ..drums(&desk.root.join("source.wav"))
    };
    desk.lib.offer_borrowed(0, entry, Arc::new(file), id)?;
    {
        let clip = desk.lib.load(id)?;
        let mode = desk.mode.lock();
        let mut live = mode.session()?.live.lock();
        live.mix.clips[0] = Some(clip);
        let d = &mut live.mix.board.decks[0];
        (d.id, d.marks) = (id, saved);
    }
    shared::add_cue(
        &mut desk.data.lock().catalog.local,
        id,
        12345,
        None,
        String::new(),
    )?;
    desk.adjacent_cue(0, false, false)?;
    assert_eq!(wait_for_midi(&desk, 2).decks[0].marks.cue, 12345.);

    // A mark from the controller reaches the deck. There is no row to save.
    let hit = vec![[0x90, 66, 127], [0x90, 66, 0]];
    let _ = desk.midi.test_message(&desk, "lab-flx", hit);
    let now = wait_for_midi(&desk, 3).decks[0];
    assert_eq!((now.marks.cue, now.marks.drop), (12345., 12345.));
    assert!(desk.lib.lookup(id).is_err());

    desk.adjacent_cue(0, false, false)?;
    let now = wait_for_midi(&desk, 5).decks[0];
    assert_eq!((now.pos, now.marks.cue), (2000., 2000.));
    Ok(())
}

/// Another DJ brought this track from a library this desk does not have.
#[test]
fn a_mark_on_the_track_of_another_dj_reaches_the_deck() -> Result<()> {
    let desk = flx_decks(48000)?;
    let d = desk.prepared(0)?;
    assert!(desk.lib.loadable(d.id).is_err());
    for (note, seq) in [(66, 1), (73, 2)] {
        let hit = vec![[0x90, note, 127], [0x90, note, 0]];
        // There is no row to save.
        let _ = desk.midi.test_message(&desk, "lab-flx", hit);
        let now = wait_for_midi(&desk, seq).decks[0].marks;
        let cue = if seq == 1 { d.marks.cue } else { d.pos };
        assert_eq!((now.drop, now.cue), (d.pos, cue));
    }
    Ok(())
}

fn press_during_failed_write(desk: &Arc<Desk>, d: Deck) -> Result<()> {
    let blocking_path = desk.root.join("collection.tmp");
    fs::create_dir(&blocking_path)?;
    let disk = desk.disk.lock();
    // Hold the entry list until the writer owns the catalog. The pad must land
    // after the snapshot, and before the real disk write below fails.
    let entries = desk.lib.entries.write();
    let worker = desk.clone();
    let saving = thread::spawn(move || worker.flush_library());
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while desk.unsaved.load(Ordering::Acquire) || !desk.data.is_locked() {
        ensure!(std::time::Instant::now() < deadline, "Save did not begin");
        thread::yield_now();
    }
    drop(entries);
    promptly(desk, "a put", move |desk| {
        assert!(desk.hot_pad(0, &d, 3, false)?.is_none());
        Ok(())
    });
    drop(disk);
    assert!(saving.join().unwrap().is_err());
    fs::remove_dir(blocking_path)?;
    Ok(())
}

fn assert_both(data: &Data, id: Id) {
    let edits = &data.catalog.local[&id];
    let notes = &data.catalog.notes[&id.to_string()];
    assert_eq!(edits.cues.len(), 2);
    let memory = edits.cues.iter().find(|cue| cue.key == FIRST).unwrap();
    assert!(memory.is_memory() && memory.slot.is_none());
    assert_eq!(memory.name, "Entry");
    let hot = edits.cues.iter().find(|cue| cue.slot == Some(3)).unwrap();
    assert_eq!((memory.at, hot.at), (240000, 240000));
    assert_eq!(notes.on[FIRST].text, "Marker text");
    assert!(notes.on[FIRST].hover);
    assert_eq!(notes.when.len(), 2);
    assert!(notes.when.contains_key(&hot.key));
    assert_eq!(notes.when[FIRST].last.len(), 4);
}

#[test]
fn marker_edits_survive_a_failed_save_during_a_pad_press() -> Result<()> {
    let (library, desk) = Library::new()?;
    let before = library.file()?;
    let state = json!({"end":null,"memory":true,"pad":null,"name":"Entry","art":null,
        "hidden":false,"note":"Marker text","hover":true});
    let edit = |desk: &Desk, was: Value, now: Value| {
        library.put(desk, json!([{"key":FIRST, "was":was, "now":now}]))
    };
    let id = library.deck.id;
    let reply = edit(&desk, Value::Null, state)?;
    let original = reply[0]["now"].clone();
    assert_eq!(original["at"], 240000);
    press_during_failed_write(&desk, library.deck)?;
    assert!(desk.unsaved.load(Ordering::Acquire));
    assert_eq!(library.file()?, before);
    assert_both(&desk.data.lock(), id);
    let desk = library.reopen(desk)?;
    assert_both(&desk.data.lock(), id);
    let saved: Data = serde_json::from_slice(&library.file()?)?;
    assert_both(&saved, id);
    let notes = &saved.catalog.notes[&id.to_string()];
    let mut renamed = original.clone();
    renamed["name"] = json!("Intro");
    edit(&desk, original, renamed.clone())?;
    {
        let data = desk.data.lock();
        let when = &data.catalog.notes[&id.to_string()].when[FIRST];
        assert_ne!(when.last[&Part::Name], notes.when[FIRST].last[&Part::Name]);
        assert_eq!(when.last[&Part::Note], notes.when[FIRST].last[&Part::Note]);
    }
    edit(&desk, renamed.clone(), Value::Null)?;
    assert_eq!(
        desk.data.lock().catalog.notes[&id.to_string()].when[FIRST].was,
        Some((240000, None, None))
    );
    edit(&desk, Value::Null, renamed)?;
    assert!(
        desk.data.lock().catalog.notes[&id.to_string()].when[FIRST]
            .was
            .is_none()
    );
    Ok(())
}

const LIST: &str = "mine-0000000000000010";
const TRACK_NOTE: &str = "Leave some room\nNext line";
const ROW_NOTES: [&str; 2] = ["First pass", "Second pass"];

fn imported_cues() -> Vec<Cue> {
    [("linked-a", 120000), ("linked-b", 192000)]
        .into_iter()
        .map(|(key, at)| Cue {
            key: key.into(),
            name: key.into(),
            at,
            slot: Some(0),
            kind: "cue".into(),
            ..Default::default()
        })
        .collect()
}

fn put_markers(library: &Library, desk: &Desk) -> Result<Vec<shared::Put>> {
    let mut puts = Vec::new();
    for (n, (at, end, pad, memory, name)) in [
        (120000, Some(168000), Some(0), true, "Both"),
        (120000, None, Some(1), false, "Hot"),
        (252000, None, None, true, "Memory"),
        (336000, Some(348000), None, false, "Place"),
    ]
    .into_iter()
    .enumerate()
    {
        let key = format!("mine-{:016x}", n + 1);
        let now = json!({"at":at,"end":end,"memory":memory,"pad":pad,"name":name,
            "art":{"ink":"mint","icon":if n == 3 {"note"} else {"mark"},"side":"left"},
            "hidden":false,"note":format!("{name} note"),"hover":n%2 == 0});
        puts.push(json!({"key":key,"was":null,"now":now}));
    }
    for cue in imported_cues() {
        let was = shared::State::read(&cue.key, &Edits::default(), &Default::default(), Some(&cue))
            .unwrap();
        let mut now = was.clone();
        now.art = Some(CueStyle {
            weight: Some(LineWeight::Top),
            ..CueStyle::new(Ink::Sky, Symbol::Vocal)
        });
        now.hidden = cue.key == "linked-b";
        now.note = "Imported note".into();
        puts.push(json!({"key":cue.key,"was":was,"now":now}));
    }
    Ok(serde_json::from_value(library.put(desk, json!(puts))?)?)
}

fn fill_lists(desk: &Desk, id: Id) -> Result<List> {
    let source = exchange::Exported {
        cues: imported_cues(),
        ..Default::default()
    };
    {
        let mut data = desk.data.lock();
        data.catalog.linked = Some(Linked {
            items: [(id.to_string(), source)].into(),
            file: desk.root.join("import.xml"),
            ..Default::default()
        });
        data.catalog.playlists.push(List {
            key: LIST.into(),
            name: "Twice".into(),
            ids: vec![id.to_string(); 2],
            ..Default::default()
        });
    }
    desk.save()?;
    let list = desk.data.lock().catalog.playlists[0].clone();
    assert_eq!(list.rows.len(), 2);
    assert_ne!(list.rows[0], list.rows[1]);
    for (row, text) in list.rows.iter().zip(ROW_NOTES) {
        desk.library_request(
            "cues",
            &json!({"action":"note","list":LIST,"row":row,"was":"","text":text}),
        )?;
    }
    desk.library_request(
        "cues",
        &json!({"action":"note","id":id,"was":"","text":TRACK_NOTE}),
    )?;
    Ok(list)
}

fn move_phrase(desk: &Desk, deck: Deck, at: u64) -> Result<()> {
    let moved = json!({
        "original":{"at":480000,"kind":"drop"},
        "replacement":{"at":at,"kind":"drop","origin":"manual","bass_at":at+6000}
    });
    desk.library_request(
        "cues",
        &json!({"cmd":"cues","side":0,"id":deck.id,"rev":deck.rev,"action":"phrases",
            "phrases":[moved],"primary_drop":at,"phrase_anchor":at}),
    )?;
    Ok(())
}

fn assign_all_pads(desk: &Desk, id: Id) -> Result<()> {
    for n in 0..16 {
        let start = 120000 + n * 3000;
        let cut = SampleCut {
            source: id,
            start,
            end: start + 48000,
        };
        let name = if n == 0 {
            "Both".into()
        } else {
            format!("Cut {n}")
        };
        let marker = (n == 0).then_some(FIRST);
        desk.sample_command(
            "sample_edit",
            &json!({"index":n,"cut":cut,"name":name,"marker":marker}),
        )?;
    }
    Ok(())
}

fn edit_markers(puts: &[shared::Put]) -> Vec<shared::Put> {
    puts.iter()
        .map(|p| {
            let mut changed = p.now.clone().unwrap();
            changed.note.push_str("\nCheck");
            changed.hover = !changed.hover;
            changed.art = Some(CueStyle::new(Ink::Pink, Symbol::Star));
            if p.key.starts_with("mine-") {
                changed.at = changed.at.map(|at| at + 1200);
                changed.end = changed.end.map(|end| end + 2400);
                changed.pad = changed.pad.map(|slot| 1 - slot);
                changed.name.push_str(" edit");
            } else {
                changed.hidden = !changed.hidden;
            }
            shared::Put {
                key: p.key.clone(),
                was: p.now.clone(),
                now: Some(changed),
            }
        })
        .collect()
}

fn assert_markers(desk: &Desk, id: Id, states: &[shared::Put]) {
    let data = desk.data.lock();
    let c = &data.catalog;
    let notes = &c.notes[&id.to_string()];
    let local = &c.local[&id];
    assert_eq!(local.cues.len(), 3);
    assert_eq!(notes.places.len(), 1);
    assert_eq!(notes.on.len(), states.len());
    assert_eq!(c.imported(id).count(), 2);
    for put in states {
        let cue = c.imported(id).find(|cue| cue.key == put.key);
        assert_eq!(shared::State::read(&put.key, local, notes, cue), put.now);
    }
    assert!(data.samples.iter().all(Option::is_some));
    let pad = data.samples[0].as_ref().unwrap();
    let both = states[0].now.as_ref().unwrap();
    assert_eq!(pad.marker.as_deref(), Some(FIRST));
    assert_eq!(Some(u64::from(pad.cut.start)), both.at);
    assert_eq!(Some(u64::from(pad.cut.end)), both.end);
    assert_eq!(pad.name, both.name);
}

fn revise_notes(desk: &Desk, id: Id, list: &List, undo: bool) -> Result<()> {
    let (was, text) = if undo {
        ("Revised", TRACK_NOTE)
    } else {
        (TRACK_NOTE, "Revised")
    };
    desk.library_request(
        "cues",
        &json!({"action":"note","id":id,"was":was,"text":text}),
    )?;
    for (row, original) in list.rows.iter().zip(ROW_NOTES) {
        let (was, text) = if undo {
            ("Revised", original)
        } else {
            (original, "Revised")
        };
        desk.library_request(
            "cues",
            &json!({
                "action":"note","list":LIST,"row":row,"was":was,"text":text
            }),
        )?;
    }
    Ok(())
}

fn restore_repeat(desk: &Desk, list: &List) -> Result<()> {
    let key = &list.key;
    desk.library_request(
        "playlist",
        &json!({"action":"remove_at","key":key,"id":list.ids[1],"index":1}),
    )?;
    {
        let data = desk.data.lock();
        let rows = &data.catalog.shelf[key].rows;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].key, list.rows[0]);
        assert_eq!(rows[0].note, ROW_NOTES[0]);
    }
    desk.library_request(
        "playlist",
        &json!({"action":"restore","key":key,"before":list.ids,"keys":list.rows,
            "rows":[1],"notes":{list.rows[1].clone():ROW_NOTES[1]}}),
    )?;
    Ok(())
}

fn assert_details(desk: &Desk, id: Id, list: &List, edited: bool) {
    let data = desk.data.lock();
    let c = &data.catalog;
    let at = if edited { 510000 } else { 498000 };
    let local = &c.local[&id];
    let moved = &local.phrases.as_ref().unwrap()[0];
    assert_eq!(moved.original.unwrap().at, 480000);
    assert_eq!(moved.replacement.unwrap().at, at);
    assert_eq!(moved.replacement.unwrap().bass_at, Some(at + 6000));
    assert_eq!(local.primary_drop, Some(at));
    assert_eq!(local.phrase_anchor, Some(at));
    let track = if edited { "Revised" } else { TRACK_NOTE };
    assert_eq!(c.notes[&id.to_string()].track, track);
    assert_eq!(c.playlists[0], *list);
    let rows = &c.shelf[&list.key].rows;
    assert_eq!(rows.len(), 2);
    for (n, row) in rows.iter().enumerate() {
        assert_eq!(row.key, list.rows[n]);
        assert_eq!(row.note, if edited { "Revised" } else { ROW_NOTES[n] });
    }
}

// An undo is a new edit for sync. Only the writer clocks and per-field
// versions can differ. Compare all other fields, including row and cue order.
fn without_versions(mut disk: Value) -> Value {
    let strip_clock = |when: &mut Value| {
        for field in ["seen", "here", "last"] {
            when.as_object_mut().unwrap().remove(field);
        }
    };
    let catalog = disk["catalog"].as_object_mut().unwrap();
    catalog.remove("eras");
    for notes in catalog["notes"].as_object_mut().unwrap().values_mut() {
        for version in notes["when"].as_object_mut().unwrap().values_mut() {
            strip_clock(version);
        }
    }
    for shelf in catalog["shelf"].as_object_mut().unwrap().values_mut() {
        strip_clock(&mut shelf["when"]);
        if let Some(rows) = shelf["rows"].as_array_mut() {
            for row in rows {
                row.as_object_mut().unwrap().remove("dot");
            }
        }
    }
    disk
}

fn verify_first_save(
    library: &Library,
    desk: Arc<Desk>,
    list: &List,
    original: &[shared::Put],
) -> Result<(Arc<Desk>, Value)> {
    let id = library.deck.id;
    move_phrase(&desk, library.deck, 498000)?;
    assign_all_pads(&desk, id)?;
    desk.flush_library()?;
    let start: Value = serde_json::from_slice(&library.file()?)?;
    let desk = library.reopen(desk)?;
    assert_markers(&desk, id, original);
    assert_details(&desk, id, list, false);
    desk.save()?;
    assert_eq!(serde_json::from_slice::<Value>(&library.file()?)?, start);
    Ok((desk, start))
}

fn edit_then_undo(
    library: &Library,
    desk: Arc<Desk>,
    list: &List,
    original: &[shared::Put],
) -> Result<Arc<Desk>> {
    let id = library.deck.id;
    let edited = edit_markers(original);
    let reply = library.put(&desk, json!(edited))?;
    move_phrase(&desk, library.deck, 510000)?;
    revise_notes(&desk, id, list, false)?;
    let desk = library.reopen(desk)?;
    assert_markers(&desk, id, &edited);
    assert_details(&desk, id, list, true);

    let mut undo: Vec<shared::Put> = serde_json::from_value(reply)?;
    for p in &mut undo {
        std::mem::swap(&mut p.was, &mut p.now);
    }
    undo.reverse();
    library.put(&desk, json!(undo))?;
    move_phrase(&desk, library.deck, 498000)?;
    revise_notes(&desk, id, list, true)?;
    restore_repeat(&desk, list)?;
    library.reopen(desk)
}

#[test]
fn a_full_library_reopens_after_editing_and_undoing_every_marker_and_note() -> Result<()> {
    let (library, desk) = Library::new()?;
    let id = library.deck.id;
    let list = fill_lists(&desk, id)?;
    let original = put_markers(&library, &desk)?;
    let (desk, start) = verify_first_save(&library, desk, &list, &original)?;
    let desk = edit_then_undo(&library, desk, &list, &original)?;
    assert_markers(&desk, id, &original);
    assert_details(&desk, id, &list, false);
    let after: Value = serde_json::from_slice(&library.file()?)?;
    assert_ne!(start["catalog"]["eras"], after["catalog"]["eras"]);
    assert_eq!(without_versions(after), without_versions(start));
    Ok(())
}
