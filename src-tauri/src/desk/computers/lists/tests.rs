use super::*;
use selecta_room::playlists::List;
use std::sync::Barrier;

const LIST: &str = "mine-0000000000000001";
fn host(root: &Path, name: &str) -> Result<Arc<Desk>> {
    let d = Desk::open(root.join(name), root.into(), format!("auto-{name}"), true)?;
    let mut data = d.data.lock();
    data.catalog.playlists.push(List {
        key: LIST.into(),
        name: "Mix".into(),
        ids: vec![
            "ref:beatport:1".into(),
            "ref:beatport:1".into(),
            "ref:soundcloud:2".into(),
        ],
        ..Default::default()
    });
    d.store_collection(&mut data)?;
    drop(data);
    Ok(d)
}

fn two_desks() -> Result<(tempfile::TempDir, Arc<Desk>, Arc<Desk>)> {
    let dir = tempfile::tempdir()?;
    let a = host(dir.path(), "A")?;
    let b = host(dir.path(), "B")?;
    Ok((dir, a, b))
}

fn send(from: &Desk, to: &Desk) -> Result<bool> {
    let items = page(from, &from.data.lock(), 0);
    let _files = to.files.lock();
    take(to, &mut to.data.lock(), "Other", items)
}

fn entry(desk: &Desk, id: Id) -> Result<()> {
    let value = json!({"id":id,"path":"A private folder/Test.wav","title":"Mix","artist":"One",
        "key":"C","marks":Marks::default(),"tagged":true});
    desk.lib
        .entries
        .write()
        .insert(id, serde_json::from_value(value)?);
    Ok(())
}

fn check_rebound_layer(catalog: &Catalog, row: Value, add: &Value) {
    let snapshot = json!(catalog);
    assert_eq!(snapshot["additions"][0]["source"], "Another.xml");
    assert_eq!(snapshot["additions"][0]["rows"][0]["key"], row);
    assert_eq!(
        snapshot["additions"][0]["rows"][0]["near"],
        add["rows"][0]["near"]
    );
    assert!(
        snapshot["shelf"]["rekordbox:rk-list-1"]["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["note"] == "Second")
    );
}

#[test]
fn linked_rows_wait_for_their_source_and_follow_their_recording() -> Result<()> {
    use crate::exchange::Linked;
    let (_dir, a, b) = two_desks()?;
    let original = List {
        key: "rk-list-1".into(),
        name: "Archive".into(),
        ids: vec!["rb:1".into(); 2],
        ..Default::default()
    };
    let link = |name: &str| Linked {
        file: name.into(),
        stamp: "now".into(),
        lists: vec![original.clone()],
        ..Default::default()
    };
    let id = Id([13; 32]);
    entry(&a, id)?;
    a.data.lock().catalog.linked = Some(link("Source.xml"));
    let mut add = json!({"action":"additions","key":original.key,"source":"Source.xml","stamp":"now",
        "rows":[{"id":id,"near":{"row":"rb:1","nth":1,"after":false}}]});
    a.library_request("playlist", &add)?;
    let data = a.collection();
    let row = data["catalog"]["additions"][0]["rows"][0]["key"].clone();
    for (key, text) in [(row.clone(), "Overlay"), (json!("rb:1#1"), "Second")] {
        a.library_request(
            "cues",
            &json!({"action":"note","list":original.key,"row":key,"was":"","text":text}),
        )?;
    }
    let items = page(&a, &a.data.lock(), 0);
    let wire = serde_json::to_string(&items)?;
    assert!(!wire.contains("Source.xml") && !wire.contains("private folder"));
    let mut data_b = b.data.lock();
    take(&b, &mut data_b, "Other", items)?;
    assert_eq!(counts(&b, &data_b).0, 1);
    assert!(json!(data_b.catalog).get("additions").is_none());
    data_b.catalog.linked = Some(link("Another.xml"));
    data_b.catalog.settle()?;
    check_rebound_layer(&data_b.catalog, row, &add);
    entry(&b, id)?;
    assert!(follow(&b, &mut data_b)?);
    assert!(!follow(&b, &mut data_b)?);
    drop(data_b);
    add["revision"] = data["catalog"]["additions"][0]["revision"].clone();
    add["rows"] = json!([]);
    a.library_request("playlist", &add)?;
    send(&a, &b)?;
    let data_b = b.data.lock();
    let c = &data_b.catalog;
    assert!(json!(c).get("additions").is_none());
    assert_eq!(c.linked.as_ref().unwrap().lists[0], original);
    let rows = &c.shelf["rekordbox:rk-list-1"].rows;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].note, "Second");
    Ok(())
}

fn check_browser(b: &Desk, second: &str) -> Result<()> {
    let mut listing = Listing {
        lists: vec![
            SharedList {
                key: sharing::wire_key(second),
                ..Default::default()
            },
            SharedList {
                key: sharing::wire_key("rk-list-1"),
                ..Default::default()
            },
        ],
        ..Default::default()
    };
    b.library_request("privacy", &json!({"key":second,"private":false}))?;
    assert!(
        b.offered()
            .rows
            .iter()
            .all(|r| !r.key.starts_with("waiting:") && r.title != "Unresolved")
    );
    omit_local(b, &mut listing);
    assert_eq!(listing.lists.len(), 1);
    assert_eq!(listing.lists[0].key, sharing::wire_key("rk-list-1"));
    Ok(())
}

#[test]
fn waiting_tracks_keep_exact_ids_and_locally_replaced_files_win() -> Result<()> {
    let (_dir, a, b) = two_desks()?;
    let id = Id([7; 32]);
    entry(&a, id)?;
    let waiting = "pc:other:rb:2";
    let second = "mine-0000000000000002";
    {
        let mut data = a.data.lock();
        data.catalog.playlists.push(List {
            key: second.into(),
            name: "Private".into(),
            ids: vec![id.to_string(), waiting.into()],
            ..Default::default()
        });
        data.catalog.private_lists.insert(second.into());
        data.catalog.playlist_references.insert(
            waiting.into(),
            HashMap::from([
                ("title".into(), "Unresolved".into()),
                ("from".into(), "pc:other".into()),
            ]),
        );
        data.catalog.settle()?;
    }
    let items = page(&a, &a.data.lock(), 0);
    let raw = serde_json::to_string(&items)?;
    assert!(!raw.contains("pc:other") && !raw.contains("private folder"));
    let mut data = b.data.lock();
    take(&b, &mut data, "Other", items)?;
    let keys = data.catalog.shelf[second]
        .keys()
        .map(String::from)
        .collect::<Vec<_>>();
    assert_eq!(counts(&b, &data), (2, vec![]));
    assert_eq!(
        data.catalog.playlist_references[&id.to_string()]["from"],
        "pc:*"
    );
    assert!(data.catalog.is_private(second));
    entry(&b, id)?;
    assert!(follow(&b, &mut data)?);
    assert_eq!(counts(&b, &data), (1, vec![]));
    assert_eq!(data.catalog.shelf[second].keys().collect::<Vec<_>>(), keys);
    drop(data);
    check_browser(&b, second)?;
    let before = a.data.lock().catalog.writer.position();
    let original = Id([8; 32]);
    a.row_is(waiting, original, "pc:other")?;
    let updated = page(&a, &a.data.lock(), before);
    assert_eq!(updated.len(), 1);
    assert_eq!(updated[0].rows[1].track, original.to_string());
    let mut data = b.data.lock();
    let replacement = Id([9; 32]);
    let mut saved = json!(data.catalog);
    saved["replaced"] = json!({original.to_string(): replacement});
    data.catalog = serde_json::from_value(saved)?;
    data.catalog.start_writer();
    entry(&b, original)?;
    entry(&b, replacement)?;
    assert!(take(&b, &mut data, "Other", updated)?);
    let local = data
        .catalog
        .playlists
        .iter()
        .find(|l| l.key == second)
        .unwrap();
    assert_eq!(local.rows, keys);
    assert_eq!(local.ids[1], replacement.to_string());
    assert_eq!(counts(&b, &data).0, 0);
    Ok(())
}

#[test]
fn long_lists_do_not_block_a_later_valid_playlist() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let a = host(dir.path(), "A")?;
    let mut data = a.data.lock();
    data.catalog.playlists.push(List {
        key: "mine-0000000000000002".into(),
        name: "Long".into(),
        ids: vec!["ref:beatport:1".into(); LEGACY_ROWS + 1],
        ..Default::default()
    });
    data.catalog.playlists.push(List {
        key: "mine-0000000000000003".into(),
        name: "Next".into(),
        ..Default::default()
    });
    data.catalog.settle()?;
    assert!(counts(&a, &data).1.is_empty());
    assert!(
        sent(&a, &data.catalog, "mine-0000000000000002", true)
            .and_then(|l| l.encode(true))
            .is_some()
    );
    let items = page(&a, &data, 0);
    assert!(!items.iter().any(|l| l.name == "Long"));
    assert!(items.iter().any(|l| l.name == "Next"));
    assert!(validate(&items).is_ok());
    drop(data);
    let b = host(dir.path(), "B")?;
    for _ in 0..3 {
        send(&a, &b)?;
        b.data.lock().catalog.settle()?;
        send(&b, &a)?;
    }
    assert!(!send(&a, &b)?);
    assert!(!send(&b, &a)?);
    assert_eq!(b.data.lock().catalog.playlists.len(), 2);
    Ok(())
}

fn exchange_together(a: &Arc<Desk>, b: &Arc<Desk>) -> Result<()> {
    let gate = Arc::new(Barrier::new(2));
    let exchange = |from: Arc<Desk>, to: Arc<Desk>| {
        let gate = gate.clone();
        std::thread::spawn(move || -> Result<()> {
            let bytes = serde_json::to_vec(&page(&from, &from.data.lock(), 0))?;
            gate.wait();
            let _files = to.files.lock();
            take(
                &to,
                &mut to.data.lock(),
                "Other",
                serde_json::from_slice(&bytes)?,
            )?;
            Ok(())
        })
    };
    let first = exchange(a.clone(), b.clone());
    let second = exchange(b.clone(), a.clone());
    first.join().unwrap()?;
    second.join().unwrap()?;
    Ok(())
}

#[test]
fn simultaneous_playlist_pages_keep_disconnected_notes_and_locks() -> Result<()> {
    let (_dir, a, b) = two_desks()?;
    send(&a, &b)?;
    send(&b, &a)?;
    let list = a.data.lock().catalog.playlists[0].clone();
    for (d, note) in [(&a, "First"), (&b, "Second")] {
        d.library_request(
            "cues",
            &json!({"action":"note","list":LIST,"row":list.rows[1],"was":"","text":note}),
        )?;
    }
    a.library_request(
        "playlist",
        &json!({"action":"remove_at","key":LIST,"id":list.ids[0],"index":0}),
    )?;
    b.library_request("privacy", &json!({"key":LIST,"private":true}))?;
    exchange_together(&a, &b)?;
    for _ in 0..3 {
        send(&a, &b)?;
        send(&b, &a)?;
    }
    assert!(!send(&a, &b)?);
    assert!(!send(&b, &a)?);
    for host in [a, b] {
        let data = host.data.lock();
        let c = &data.catalog;
        assert!(c.is_private(LIST));
        assert_eq!(c.playlists[0].rows, list.rows[1..]);
        let note = &c.shelf[LIST].rows[0].note;
        assert_eq!(
            note.lines().collect::<HashSet<_>>(),
            HashSet::from(["First", "Second"])
        );
        assert_eq!(note.lines().count(), 2);
        assert!(page(&host, &data, c.writer.position()).is_empty());
    }
    Ok(())
}

#[test]
fn undo_after_an_exchange_restores_only_the_removed_occurrence_and_its_note() -> Result<()> {
    let (_dir, a, b) = two_desks()?;
    let list = a.data.lock().catalog.playlists[0].clone();
    a.library_request(
        "cues",
        &json!({"action":"note","list":LIST,"row":list.rows[1],"text":"Repeat","was":""}),
    )?;
    send(&a, &b)?;
    send(&b, &a)?;
    a.library_request(
        "playlist",
        &json!({"action":"remove_rows","key":LIST,"keys":list.rows,"rows":[[1,list.ids[1]]]}),
    )?;
    send(&a, &b)?;
    b.library_request(
        "cues",
        &json!({"action":"note","list":LIST,"row":list.rows[0],"text":"Kept","was":""}),
    )?;
    a.library_request(
        "playlist",
        &json!({"action":"restore","key":LIST,"keys":list.rows,
        "before":list.ids,"rows":[1],"notes":{list.rows[1].clone():"Repeat"}}),
    )?;
    send(&b, &a)?;
    send(&a, &b)?;
    assert!(!send(&b, &a)?);
    for d in [a, b] {
        let data = d.data.lock();
        assert_eq!(data.catalog.playlists[0].rows, list.rows);
        assert_eq!(data.catalog.shelf[LIST].rows[0].note, "Kept");
        assert_eq!(data.catalog.shelf[LIST].rows[1].note, "Repeat");
    }
    Ok(())
}

#[test]
fn unreachable_playlist_rows_do_not_hold_up_the_rest_or_spin() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = host(dir.path(), "first")?;
    // The owner has already removed this computer. No dial is possible.
    desk.computers.removed.lock().insert("away".into());
    let rows = ["pc:away:rb:1", "pc:away:rb:1", "pc:away:rb:2"];
    desk.data.lock().catalog.playlists[0].ids = rows.map(String::from).to_vec();
    let mut skipped = HashSet::new();
    for count in [1, 2] {
        assert!(pending(&desk, &skipped));
        assert!(resolve(&desk, &mut skipped)?);
        assert_eq!(skipped.len(), count);
    }
    assert!(!pending(&desk, &skipped));
    assert!(!resolve(&desk, &mut skipped)?);
    assert_eq!(desk.data.lock().catalog.playlists[0].ids, rows);
    Ok(())
}

#[test]
fn reject_the_whole_page_before_mutating_even_the_first_list() -> Result<()> {
    let (_dir, a, b) = two_desks()?;
    a.library_request(
        "playlist",
        &json!({"action":"rename","key":LIST,"name":"Different"}),
    )?;
    let mut sent = page(&a, &a.data.lock(), 0);
    assert!(sent.len() >= 2);
    let prior = b.data.lock().catalog.shelf.clone();
    let bad = sent.last_mut().unwrap();
    bad.rows.push(bad.rows[0].clone());
    assert!(take(&b, &mut b.data.lock(), "Other", sent).is_err());
    assert_eq!(b.data.lock().catalog.shelf, prior);
    Ok(())
}
