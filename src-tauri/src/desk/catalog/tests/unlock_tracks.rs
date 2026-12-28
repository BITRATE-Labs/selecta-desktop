use super::*;

fn load(desk: &Desk) -> Result<[Id; 4]> {
    let ids = [1, 2, 3, 4].map(|n| Id([n; 32]));
    let mut library = desk.lib.entries.write();
    for id in ids {
        let entry: Entry = serde_json::from_value(
            json!({"id":id, "path":format!("Generated/{}.wav",id.0[0]), "title":"Signal","artist":"Example","key":"","marks":Marks::default(),"tagged":true}),
        )?;
        library.insert(id, entry);
    }
    drop(library);
    let mut data = desk.data.lock();
    let c = &mut data.catalog;
    let [one, two, other, absent] = ids;
    c.private_tracks.extend(ids.iter().map(Id::to_string));
    let list = |name: &str, songs: Vec<Id>| List {
        key: name.into(),
        name: name.into(),
        ids: songs.iter().map(Id::to_string).collect(),
        ..Default::default()
    };
    c.playlists
        .push(list("mine-day", vec![one, one, two, other]));
    c.playlists.push(list("mine-rest", vec![other, absent]));
    c.private_lists.insert("mine-rest".into());
    desk.settle_privacy(&mut data);
    Ok(ids)
}
#[test]
fn unlock_tracks_only_in_the_confirmed_list_without_changing_other_locks() -> Result<()> {
    let root = tempfile::tempdir()?;
    let open = || {
        Desk::new(
            root.path().join("Data"),
            root.path().into(),
            "playlist-test".into(),
        )
    };
    let desk = open()?;
    let [a, b, c, d] = load(&desk)?;
    let unlock = |ids: Vec<Id>| {
        desk.library_request(
            "privacy",
            &json!({"key":"mine-day","private":false,"action":"unlock_tracks","ids":ids}),
        )
    };
    for invalid in [vec![], vec![a, a], vec![a, c], vec![a, d]] {
        assert!(unlock(invalid).is_err());
        assert!(desk.data.lock().catalog.protected(a));
    }
    unlock(vec![a, b])?;
    assert!(unlock(vec![a, b]).is_err());
    drop(desk);
    let desk = open()?;
    let data = desk.data.lock();
    assert_eq!(
        [a, b, c, d].map(|i| data.catalog.protected(i)),
        [false, false, true, true]
    );
    assert!(data.catalog.is_private("mine-rest"));
    assert_eq!(data.catalog.playlists[0].ids.len(), 4);
    Ok(())
}
#[test]
fn unlock_tracks_restores_marks_if_the_disk_refuses_the_change() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().into(),
        "playlist-test".into(),
    )?;
    let [a, b, _, _] = load(&desk)?;
    fs::create_dir(desk.root.join("collection.json"))?;
    assert!(
        desk.library_request(
            "privacy",
            &json!({"key":"mine-day","private":false,"action":"unlock_tracks","ids":[a,b]})
        )
        .is_err()
    );
    assert!(
        [a, b]
            .iter()
            .all(|id| desk.data.lock().catalog.protected(*id))
    );
    Ok(())
}
