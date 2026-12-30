use super::*;
use selecta_desk::{
    lists::Row,
    written::{Part, When},
};

fn host(dir: &Path) -> Result<Arc<Desk>> {
    let desk = Desk::open(dir.join("Data"), dir.into(), "auto-playlists".into(), true)?;
    let mut data = desk.data.lock();
    data.catalog.playlists = vec![List {
        key: "mine-0000000000000010".into(),
        name: "Mix".into(),
        ids: vec![
            "ref:beatport:4".into(),
            "ref:beatport:5".into(),
            "ref:beatport:4".into(),
        ],
        ..Default::default()
    }];
    desk.store_collection(&mut data)?;
    drop(data);
    Ok(desk)
}

#[test]
fn substituting_an_occurrence_checks_the_row_and_preserves_its_note() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = host(dir.path())?;
    let [a, b] = [Id([7; 32]), Id([8; 32])];
    for id in [a, b] {
        let entry: Entry =
            serde_json::from_value(json!({"id":id,"path":"Track.wav","title":"Test",
            "artist":"","key":"","marks":Marks::default(),"tagged":true}))?;
        desk.lib.entries.write().insert(id, entry);
    }
    let send = |v: Value| desk.library_request("playlist", &v);
    let key = desk.data.lock().catalog.playlists[0].key.clone();
    send(json!({"action":"replace","key":key,"ids":[a,a]}))?;
    let before = desk.data.lock().catalog.playlists[0].clone();
    desk.library_request(
        "cues",
        &json!({"action":"note","list":key,"row":before.rows[1],"was":"","text":"Long intro"}),
    )?;
    let mut edit = json!({"action":"substitute","key":key,"index":1,"id":a,"row":before.rows[0],"replacement":b});
    assert!(send(edit.clone()).is_err());
    assert_eq!(desk.data.lock().catalog.playlists[0], before);
    edit["row"] = json!(before.rows[1]);
    send(edit.clone())?;
    assert!(send(edit).is_err());
    let after = desk.data.lock().catalog.playlists[0].clone();
    assert_eq!(after.ids, [a.to_string(), b.to_string()]);
    assert_eq!(after.rows[0], before.rows[0]);
    assert_ne!(after.rows[1], before.rows[1]);
    let reverse = json!({"action":"substitute","key":key,"index":1,"id":b,"row":after.rows[1],"replacement":a});
    assert!(send(reverse.clone()).is_err());
    let mut undo = reverse;
    undo["allow_duplicates"] = json!(true);
    send(undo)?;
    let data = desk.data.lock();
    assert_eq!(data.catalog.playlists[0], before);
    assert_eq!(data.catalog.shelf[&key].rows[1].note, "Long intro");
    Ok(())
}

#[test]
fn playlist_commands_copy_linked_notes_by_occurrence_without_editing_the_source() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = host(dir.path())?;
    let id = Id([2; 32]);
    let entry: Entry = serde_json::from_value(json!({"id":id,"path":"Test.wav","title":"Test",
        "artist":"","key":"","marks":Marks::default(),"tagged":true}))?;
    desk.lib.entries.write().insert(id, entry);
    let list = List {
        key: "rk-list-1".into(),
        name: "Source".into(),
        ids: vec![id.to_string(); 2],
        ..Default::default()
    };
    desk.data.lock().catalog.linked = Some(Linked {
        lists: vec![list.clone()],
        ..Default::default()
    });
    let note = |i: usize, t: &str| {
        desk.library_request(
            "cues",
            &json!({"action":"note","list":list.key,
        "row":format!("{id}#{i}"), "text":t, "was":""}),
        )
    };
    assert!(note(2, "No third row").is_err());
    note(1, "Ending")?;
    let send = |v: Value| desk.library_request("playlist", &v);
    send(json!({"action":"duplicate","key":list.key,"name":"Own"}))?;
    note(1, "Edit after the copy")?;
    let own = desk.data.lock().catalog.playlists[0].clone();
    assert_eq!(
        desk.data.lock().catalog.linked.as_ref().unwrap().lists[0],
        list
    );
    assert_eq!(
        desk.data.lock().catalog.shelf[&own.key].rows[1].note,
        "Ending"
    );
    send(json!({"action":"place","key":own.key,"id":id,"from":0}))?;
    let delta = desk
        .playlist_delta(desk.generation.load(Ordering::Acquire) - 1)
        .unwrap();
    assert_eq!(
        delta["placement"]["rows"],
        json!([own.rows[1], own.rows[0]])
    );
    assert!(!delta.to_string().contains("Ending"));
    Ok(())
}

#[test]
fn playlist_commands_keep_both_notes_and_undo_the_right_repeat() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = host(dir.path())?;
    let list = desk.data.lock().catalog.playlists[0].clone();
    let key = &list.key;
    let note = |row: usize, text: &str| {
        desk.library_request(
            "cues",
            &json!({"action":"note","list":key,"row":list.rows[row],"was":"","text":text}),
        )
    };
    note(0, "Intro")?;
    note(2, "Hold")?;
    note(2, "Build")?;
    let send = |v: Value| desk.library_request("playlist", &v);
    send(json!({"action":"remove_at","key":key,"id":list.ids[2],"index":2}))?;
    assert_eq!(desk.data.lock().catalog.shelf[key].rows.len(), 2);
    send(
        json!({"action":"restore","key":key,"before":list.ids,"keys":list.rows,"rows":[2],
        "notes":{list.rows[0].clone():"stale",list.rows[2].clone():"Build\nHold"}}),
    )?;
    send(json!({"action":"duplicate","key":key,"name":"Copy"}))?;
    let data = desk.data.lock();
    for l in &data.catalog.playlists {
        assert_eq!(l.ids, list.ids);
        let rows = &data.catalog.shelf[&l.key].rows;
        assert_eq!(rows[0].note, "Intro");
        assert_eq!(rows[2].note, "Build\nHold");
    }
    assert_eq!(data.catalog.playlists.len(), 2);
    assert!(data.catalog.notes.is_empty());
    Ok(())
}

#[test]
fn playlist_commands_roll_back_failed_saves_and_merge_locked_copies() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = host(dir.path())?;
    let list = desk.data.lock().catalog.playlists[0].clone();
    let key = &list.key;
    let send = |v: Value| desk.library_request("playlist", &v);
    let blocked = desk.root.join("collection.tmp");
    fs::create_dir(&blocked)?;
    assert!(send(json!({"action":"delete","key":key})).is_err());
    assert_eq!(
        desk.data.lock().catalog.playlists,
        std::slice::from_ref(&list)
    );
    assert!(!desk.data.lock().catalog.is_private(key));
    assert!(
        desk.library_request("privacy", &json!({"key":key,"private":true}))
            .is_err()
    );
    assert!(!desk.data.lock().catalog.is_private(key));
    fs::remove_dir(blocked)?;
    let folder = send(json!({"action":"folder_new","name":"Set"}))?["created"].clone();
    send(json!({"action":"folder_move","key":key,"group":folder}))?;
    send(json!({"action":"folder_name","key":folder,"name":"Evening"}))?;
    send(json!({"action":"duplicate","key":key,"name":"Other"}))?;
    let other = desk.data.lock().catalog.playlists[0].key.clone();
    desk.library_request("privacy", &json!({"key":other,"private":true}))?;
    desk.library_request(
        "cues",
        &json!({"action":"note","list":other,"row":list.rows[2],"was":"","text":"Outro"}),
    )?;
    send(json!({"action":"merge","key":key,"from":other}))?;
    send(json!({"action":"folder_delete","key":folder}))?;
    let data = desk.data.lock();
    let c = &data.catalog;
    assert_eq!(c.playlists.len(), 1);
    assert_eq!(c.playlists[0].group, folder.as_str().unwrap());
    assert!(c.shelf[folder.as_str().unwrap()].gone && c.shelf[&other].gone);
    assert!(c.is_private(key));
    assert_eq!(c.shelf[key].rows[2].note, "Outro");
    Ok(())
}

#[test]
fn merging_after_a_retag_matches_each_recording_once_per_occurrence() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = host(dir.path())?;
    let same = Id([20; 32]).to_string();
    let other = "mine-0000000000000011";
    let (list, copies) = {
        let mut data = desk.data.lock();
        let c = &mut data.catalog;
        c.playlists[0].ids[0].clone_from(&same);
        c.playlists[0].ids[2].clone_from(&same);
        c.playlists.push(List {
            key: other.into(),
            name: "Second".into(),
            ids: vec![same.clone(); 3],
            ..Default::default()
        });
        c.settle()?;
        (c.playlists[0].clone(), c.playlists[1].rows.clone())
    };
    desk.library_request(
        "cues",
        &json!({"action":"note","list":other,"row":copies[1],"text":"Repeat","was":""}),
    )?;
    desk.library_request(
        "playlist",
        &json!({"action":"merge","key":list.key,"from":other}),
    )?;
    let data = desk.data.lock();
    let c = &data.catalog;
    assert_eq!(
        c.playlists[0].ids.iter().filter(|id| **id == same).count(),
        3
    );
    assert_eq!(
        c.shelf[&list.key]
            .rows
            .iter()
            .find(|r| r.key == list.rows[2])
            .unwrap()
            .note,
        "Repeat"
    );
    Ok(())
}

#[test]
fn a_file_already_retagged_elsewhere_keeps_its_note_after_an_old_editor_saves() -> Result<()> {
    let key = "mine-a";
    let mut c = Catalog::default();
    let mut list = List {
        key: key.into(),
        name: "Mix".into(),
        ids: vec!["original".into()],
        ..Default::default()
    };
    list.number_rows();
    c.playlists.push(list);
    c.settle()?;
    let row = c.playlists[0].rows[0].clone();
    let saved = c.shelf.get_mut(key).unwrap();
    saved.rows[0].note = "Opening".into();
    c.playlists[0].ids[0] = "retagged".into();
    saved.bind(&c.playlists[0]);
    let mut opened: Catalog = serde_json::from_value(json!(c))?;
    opened.start_writer();
    opened.playlists[0].rows.clear();
    opened.playlists[0].ids.insert(0, "added".into());
    opened.settle()?;
    assert!(opened.replaced.is_empty());
    assert_eq!(opened.playlists[0].rows[1], row);
    assert_eq!(opened.shelf[key].rows[1].note, "Opening");
    let position = opened.writer.position();
    opened.playlists[0].ids[1] = "copied".into();
    opened.settle()?;
    assert_eq!(opened.writer.position(), position);
    opened.playlists[0].rows.clear();
    opened.settle()?;
    assert_eq!(opened.shelf[key].rows[1].note, "Opening");
    Ok(())
}

#[test]
fn queue_and_linked_sources_stay_out_of_the_playlist_tree() -> Result<()> {
    let mut c = Catalog::default();
    let folder = Shelf {
        folder: true,
        name: "Folder".into(),
        ..Default::default()
    };
    c.shelf.insert("f".into(), folder.clone());
    let overlay = Shelf {
        name: "Overlay".into(),
        ..Default::default()
    };
    c.shelf.insert("source:list".into(), overlay.clone());
    for key in ["mine-queue", "mine-a", "mine-b"] {
        c.playlists.push(List {
            key: key.into(),
            ids: vec!["track".into()],
            ..Default::default()
        });
    }
    c.settle_at(90)?;
    assert!(!c.shelf.contains_key("mine-queue"));
    assert_eq!(c.shelf["source:list"], overlay);
    assert_eq!(c.shelf["f"], folder);
    assert_eq!(
        c.shelf[TREE].keys().collect::<Vec<_>>(),
        ["mine-a", "mine-b"]
    );
    assert!(!c.shelf[TREE].when.last.contains_key(&Part::Order));
    c.playlists.swap(1, 2);
    c.settle_at(3)?;
    let sort = c.shelf[TREE].when.last[&Part::Order].clone();
    c.playlists.remove(1);
    c.settle_at(4)?;
    assert_eq!(c.shelf[TREE].when.last[&Part::Order], sort);
    assert!(c.shelf["mine-b"].gone);
    let again = c.writer.position();
    c.settle()?;
    assert_eq!(c.writer.position(), again);
    Ok(())
}

#[test]
fn failed_first_save_reverts_repairs_by_key_even_if_the_order_changed() -> Result<()> {
    let mut c = Catalog::default();
    for key in ["mine-a", "mine-b"] {
        c.playlists.push(List {
            key: key.into(),
            ids: vec!["a".into(), "b".into()],
            rows: if key == "mine-a" {
                vec!["old".into()]
            } else {
                vec![]
            },
            ..Default::default()
        });
    }
    let pending = c.settle()?;
    c.playlists.reverse();
    c.writer.restart();
    pending.put_back(&mut c);
    assert!(c.shelf.is_empty() && c.eras.is_empty());
    assert!(c.playlists[0].rows.is_empty());
    assert_eq!(c.playlists[1].rows, ["old"]);
    Ok(())
}
#[test]
fn removal_and_failed_save_keep_the_right_repeated_rows() -> Result<()> {
    let mut c = Catalog::default();
    let id = Id([1; 32]).to_string();
    let key = "mine-a";
    c.playlists.push(List {
        key: key.into(),
        name: "Mix".into(),
        ids: vec![id.clone(); 3],
        ..Default::default()
    });
    c.settle()?;
    assert_eq!(c.playlists[0].rows.len(), 3);
    let keys = c.playlists[0].rows.clone();
    let saved = c.shelf.get_mut(key).unwrap();
    for (i, row) in saved.rows.iter_mut().enumerate() {
        row.note = format!("Text {i}");
    }
    let before = c.shelf.clone();
    let live = c.playlists.clone();
    let remove = json!({"action":"remove_rows","key":key,"rows":[[0,id],[1,id]]});
    c.list(&remove, &Library::default(), None)?;
    let pending = c.settle()?;
    assert_eq!(c.shelf[key].rows[0].note, "Text 2");
    assert!(!c.shelf[key].when.last.contains_key(&Part::Order));
    pending.put_back(&mut c);
    c.playlists = live;
    assert_eq!(c.shelf, before);
    c.list(&remove, &Library::default(), None)?;
    c.settle()?;
    let replacement = Id([2; 32]);
    c.replaced.insert(Id([1; 32]), replacement);
    c.playlists[0].ids[0] = replacement.to_string();
    c.playlists[0].rows.clear();
    c.settle()?;
    assert_eq!(c.playlists[0].rows, [keys[2].clone()]);
    assert_eq!(c.shelf[key].rows[0].note, "Text 2");
    c.playlists.clear();
    c.settle()?;
    let removed = &c.shelf[key];
    assert!(removed.gone && removed.rows.is_empty() && removed.name.is_empty());
    assert!(removed.when.covers(&before[key].when));
    Ok(())
}

#[test]
fn an_old_collection_needs_no_conversion() -> Result<()> {
    let mut data = Data::default();
    let old = json!({"key":"a","name":"List","folder":[],"ids":["x","x"]});
    data.catalog
        .playlists
        .push(serde_json::from_value(old.clone())?);
    let before = json!(data);
    let mut next: Data = serde_json::from_value(before.clone())?;
    next.catalog.start_writer();
    next.catalog
        .notes
        .insert("empty".into(), shared::Notes::default());
    next.catalog.settle()?;
    let mut after = json!(next);
    let catalog = after["catalog"].as_object_mut().unwrap();
    let keys = catalog["playlists"][0]
        .as_object_mut()
        .unwrap()
        .remove("rows")
        .unwrap();
    assert_eq!(keys.as_array().unwrap().len(), 2);
    assert_ne!(keys[0], keys[1]);
    let shelf = catalog.remove("shelf").unwrap();
    assert_eq!(shelf["a"]["rows"][0]["key"], keys[0]);
    assert_eq!(shelf["a"]["rows"][0]["dot"][0], 1);
    assert_eq!(shelf[TREE]["rows"][0]["key"], "a");
    catalog.remove("eras");
    assert_eq!(after, before);
    let cat = &before["catalog"];
    assert_eq!(cat["playlists"][0], old);
    for field in ["notes", "heard", "eras", "shelf", "writer"] {
        assert!(cat.get(field).is_none());
    }
    Ok(())
}

#[test]
fn reopen_keeps_two_occurrences_notes_and_a_removed_marker() -> Result<()> {
    let mut data = Data::default();
    let id = Id([1; 32]);
    let catalog = &mut data.catalog;
    let mut cue = Cue {
        key: "pad".into(),
        name: "Intro".into(),
        slot: Some(3),
        memory: true,
        at: 24,
        end: Some(100),
        ..Default::default()
    };
    catalog.local.entry(id).or_default().cues.push(cue.clone());
    data.samples[0] = Some(cuts::Saved {
        marker: Some(cue.key.clone()),
        name: "Range".into(),
        cut: SampleCut {
            start: 20,
            end: 50,
            source: id,
        },
    });
    let notes = catalog.notes.entry(id.to_string()).or_default();
    notes.track = "Track note".into();
    cue.key = "imported".into();
    notes.on.insert(
        cue.key.clone(),
        shared::Note {
            text: "Marker note".into(),
            hover: true,
            cue: Some(cue),
        },
    );
    notes.when.insert(
        "removed".into(),
        When {
            here: 600,
            was: Some((24, Some(100), Some(3))),
            ..Default::default()
        },
    );
    let mut saved = Shelf {
        name: "List".into(),
        ..Default::default()
    };
    saved.when.here = 500;
    for (i, name) in ["First", "Second"].into_iter().enumerate() {
        saved.rows.push(Row {
            key: i.to_string(),
            dot: (i as u64 + 1, "abc".into()),
            note: name.into(),
            near: None,
        });
    }
    catalog.playlists.push(List {
        key: "a".into(),
        name: "List".into(),
        ids: vec![id.to_string(); 2],
        rows: saved.rows.iter().map(|r| r.key.clone()).collect(),
        ..Default::default()
    });
    saved.bind(&catalog.playlists[0]);
    catalog.shelf.insert("a".into(), saved);
    let mut tree = Shelf::default();
    tree.rows.push(Row {
        key: "a".into(),
        ..Default::default()
    });
    catalog.shelf.insert(TREE.into(), tree);
    catalog.eras.push(("start".into(), 340));
    catalog.heard.insert("peer".into(), (900, "other".into()));
    let bytes = json!(data);
    let mut reopened: Data = serde_json::from_value(bytes.clone())?;
    reopened.catalog.start_writer();
    reopened.catalog.settle()?;
    assert_eq!(json!(reopened), bytes);
    assert_eq!(reopened.catalog.writer.position(), 600);
    reopened.follow();
    let pad = reopened.samples[0].as_ref().unwrap();
    assert_eq!(
        (pad.cut.start, pad.cut.end, pad.name.as_str()),
        (24, 100, "Intro")
    );
    Ok(())
}

#[test]
fn failed_save_puts_back_only_the_shelf_it_changed() -> Result<()> {
    let mut catalog = Catalog::default();
    catalog.playlists.push(List {
        key: "a".into(),
        name: "Now".into(),
        group: "f".into(),
        ..Default::default()
    });
    catalog.shelf.insert(
        "a".into(),
        Shelf {
            name: "Before".into(),
            ..Default::default()
        },
    );
    catalog.private_lists.insert("a".into());
    let prior = catalog.shelf.clone();
    let pending = catalog.settle()?;
    let saved = &catalog.shelf["a"];
    assert!(saved.private);
    assert_eq!(saved.name, "Now");
    assert_eq!(saved.group, "f");
    assert_eq!(saved.when.last.len(), 3);
    let earlier = saved.when.last[&Part::Name].clone();
    assert_eq!(saved.when.last[&Part::Folder], earlier);
    assert_eq!(saved.when.last[&Part::Private], earlier);
    catalog.writer.restart();
    pending.put_back(&mut catalog);
    assert_eq!(catalog.shelf, prior);
    assert!(catalog.eras.is_empty());
    let pending = catalog.settle()?;
    let notes = catalog.notes.entry("track".into()).or_default();
    let when = notes.when.entry("cue".into()).or_default();
    catalog
        .writer
        .change(when, "track", [Part::Place], 1, &mut catalog.eras)?;
    let concurrent = when.clone();
    catalog.writer.restart();
    pending.put_back(&mut catalog);
    assert_eq!(catalog.shelf, prior);
    assert_eq!(catalog.notes["track"].when["cue"], concurrent);
    assert_eq!(catalog.eras.len(), 1);
    Ok(())
}
