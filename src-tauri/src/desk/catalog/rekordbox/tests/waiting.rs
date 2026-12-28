use super::*;

const KEY: &str = "mine-0000000000000012";

fn waiting(desk: &Desk, id: Id) -> Result<List> {
    let mut data = desk.data.lock();
    let c = &mut data.catalog;
    c.playlists.push(List {
        key: KEY.into(),
        name: "Set".into(),
        ids: vec![id.to_string(); 2],
        ..Default::default()
    });
    c.private_lists.insert(KEY.into());
    c.playlist_references.insert(
        id.to_string(),
        HashMap::from([
            ("title".into(), "Tide".into()),
            ("artist".into(), "Lake".into()),
            ("from".into(), "pc:*".into()),
        ]),
    );
    c.settle()?;
    let list = c.playlists.last().unwrap().clone();
    desk.save_soon();
    Ok(list)
}

fn idle(listener: &mut sounds::Listener, desk: &Desk) {
    for _ in 0..16 {
        if !listener.turn(desk) {
            return;
        }
    }
    panic!("waiting rows kept the worker busy");
}

#[test]
fn a_synced_playlist_finds_the_exact_unopened_file_while_idle() -> Result<()> {
    let (root, desk, db) = profile()?;
    // Three rows have identical tags. Two are byte-for-byte copies.
    let id = scan(&desk.root.join("a.wav"))?.id;
    let wrong = scan(&desk.root.join("b.wav"))?.id;
    assert_ne!(id, wrong);
    let copy = desk.root.join("copy.wav");
    fs::copy(desk.root.join("a.wav"), &copy)?;
    let mut source: Value = serde_json::from_slice(&fs::read(&db)?)?;
    source["items"]["rb:4"] = source["items"]["rb:1"].clone();
    source["items"]["rb:4"]["fields"]["Location"] = json!(copy);
    fs::write(db, serde_json::to_vec(&source)?)?;
    let list = waiting(&desk, id)?;
    desk.flush_library()?;
    let dir = desk.root.clone();
    drop(desk);

    let desk = Desk::new(dir, root.path().to_owned(), "auto-test".to_string())?;
    let mut listener = sounds::Listener::default();
    idle(&mut listener, &desk);
    desk.read_native("connect", &Value::Null)?;
    assert!(desk.data.lock().catalog.native_ids.is_empty());
    idle(&mut listener, &desk);
    assert!(
        desk.lib.lookup(id).is_ok(),
        "synced row still has no local audio"
    );
    assert!(desk.lib.lookup(wrong).is_err());
    assert_eq!(
        desk.mode.lock().session()?.planned().decks[0].id,
        Id::default()
    );
    desk.flush_library()?;
    let data = desk.data.lock();
    let c = &data.catalog;
    assert_eq!(c.playlists.last(), Some(&list));
    assert!(c.protected(id));
    assert!(!c.playlist_references.contains_key(&id.to_string()));
    assert_eq!(c.native_ids.len(), 1);
    assert_eq!(c.native_ids.values().next().unwrap().id, id);
    Ok(())
}

#[test]
fn a_later_sync_waits_for_idle_and_for_the_right_file() -> Result<()> {
    let (_root, desk, _db) = profile()?;
    let mut listener = sounds::Listener::default();
    idle(&mut listener, &desk);
    let path = desk.root.join("a.wav");
    let id = scan(&path)?.id;
    waiting(&desk, id)?;
    desk.native.pending.lock()[0] = Some(1);
    idle(&mut listener, &desk);
    assert!(desk.lib.list().is_empty());
    desk.native.pending.lock()[0] = None;

    let away = path.with_extension("away");
    fs::rename(&path, &away)?;
    idle(&mut listener, &desk);
    assert!(desk.lib.list().is_empty());
    assert!(
        desk.data
            .lock()
            .catalog
            .playlist_references
            .contains_key(&id.to_string())
    );
    // An unrelated library edit must not retry the same two paths.
    fs::rename(away, path)?;
    desk.generation.fetch_add(1, Ordering::Release);
    idle(&mut listener, &desk);
    assert!(desk.lib.list().is_empty());
    desk.read_native("refresh", &Value::Null)?;
    idle(&mut listener, &desk);
    assert_eq!(desk.lib.list().len(), 1);
    assert_eq!(desk.data.lock().catalog.native_ids["rb:1"].id, id);
    Ok(())
}

#[test]
fn the_same_preload_stamp_is_not_a_match_for_different_bytes() -> Result<()> {
    let (_root, desk, _db) = profile()?;
    let path = desk.root.join("a.wav");
    let old = desk.preload_native(1, "rb:1", &|| true)?;
    let modified = path.metadata()?.modified()?;
    let stamp = exchange::stamp(&path)?;
    fs::copy(desk.root.join("b.wav"), &path)?;
    fs::OpenOptions::new()
        .write(true)
        .open(&path)?
        .set_modified(modified)?;
    assert_eq!(stamp, exchange::stamp(&path)?);
    assert_ne!(old.id, scan(&path)?.id);
    waiting(&desk, old.id)?;
    idle(&mut sounds::Listener::default(), &desk);
    assert!(desk.lib.list().is_empty());
    assert!(desk.data.lock().catalog.native_ids.is_empty());
    Ok(())
}

#[test]
fn obsolete_or_non_computer_references_never_import_a_file() -> Result<()> {
    let (_root, desk, _db) = profile()?;
    let id = scan(&desk.root.join("a.wav"))?.id;
    waiting(&desk, id)?;
    let generation = desk.generation.load(Ordering::Acquire);
    desk.data.lock().catalog.playlists.clear();
    desk.save_soon();
    assert!(desk.recover_linked(1, "rb:1", id, generation).is_err());
    let mut listener = sounds::Listener::default();
    idle(&mut listener, &desk);
    assert!(desk.lib.list().is_empty());
    waiting(&desk, id)?;
    {
        let mut data = desk.data.lock();
        let label = data
            .catalog
            .playlist_references
            .get_mut(&id.to_string())
            .unwrap();
        label.insert("from".into(), "room".into());
    }
    idle(&mut listener, &desk);
    assert!(desk.lib.list().is_empty());
    Ok(())
}

#[test]
fn an_offline_edit_uses_the_verified_copy_only_after_a_successful_save() -> Result<()> {
    let (_root, desk, _db) = profile()?;
    let path = desk.root.join("a.wav");
    let mut offline = scan(&path)?;
    let id = offline.id;
    offline.title = "Tide".into();
    offline.path = desk.root.join("away.wav");
    desk.lib.entries.write().insert(id, offline.clone());
    waiting(&desk, id)?;
    desk.flush_library()?;
    {
        let mut data = desk.data.lock();
        data.catalog.beatport.unavailable.insert(id);
        data.catalog.playlist_references.clear();
    }
    let generation = desk.generation.load(Ordering::Acquire);
    let blocked = desk.root.join("collection.tmp");
    fs::create_dir(&blocked)?;
    assert!(desk.recover_linked(1, "rb:1", id, generation).is_err());
    fs::remove_dir(&blocked)?;
    assert_eq!(desk.lib.lookup(id)?.path, offline.path);
    assert!(desk.data.lock().catalog.beatport.unavailable.contains(&id));
    assert!(desk.data.lock().catalog.native_ids.is_empty());
    idle(&mut sounds::Listener::default(), &desk);
    assert_eq!(desk.lib.lookup(id)?.path, path);
    assert!(!desk.data.lock().catalog.beatport.unavailable.contains(&id));
    assert!(desk.data.lock().catalog.protected(id));
    Ok(())
}
