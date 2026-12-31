use super::*;

#[test]
fn playlist_drop_saves_compact_collection_with_order_and_metadata() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "playlist-test".into(),
    )?;
    let count = 4096u32;
    {
        let mut entries = desk.lib.entries.write();
        for n in 0..count {
            let mut id = Id::default();
            id.0[..4].copy_from_slice(&n.to_le_bytes());
            entries.insert(
                id,
                Entry {
                    id,
                    path: format!("Generated/{n}.wav").into(),
                    title: format!("Reflection {n:04}"),
                    artist: "Lumière".into(),
                    key: "Am".into(),
                    marks: Marks::default(),
                    tagged: true,
                    has_grid: true,
                    meta: [("genre".into(), "Liquid".into())].into(),
                },
            );
        }
    }
    let songs = desk.lib.list();
    let first = songs[1].id;
    let next = songs[0].id;
    let before = desk.generation.load(Ordering::Acquire);
    let create_start = std::time::Instant::now();
    let created = desk.library_request(
        "playlist",
        &json!({"action":"create","name":"Friday","id":first}),
    )?;
    let added = desk.small_answer(before).expect("new playlist");
    eprintln!(
        "Playlist create for {count} songs took {:?}, {} response bytes",
        create_start.elapsed(),
        added.to_string().len()
    );
    assert_eq!(added["lists"][0]["created"], true);
    assert_eq!(added["lists"][0]["key"], created["created"]);
    assert_eq!(added["lists"][0]["ids"], json!([first]));
    assert_eq!(added["lists"][0]["rows"].as_array().unwrap().len(), 1);
    assert!(added.to_string().len() < 512);
    let start = std::time::Instant::now();
    desk.library_request(
        "playlist",
        &json!({"action":"place","key":created["created"],"id":next}),
    )?;
    let elapsed = start.elapsed();
    let version = desk.generation.load(Ordering::Acquire);
    let delta = desk.small_answer(version - 1).unwrap();
    assert_eq!(delta["lists"][0]["created"], false);
    assert_eq!(delta["lists"][0]["ids"], json!([first, next]));
    assert_eq!(delta["lists"][0]["key"], created["created"]);
    // Two steps behind, the list comes once and is still a new one.
    let both = desk.small_answer(version - 2).unwrap();
    assert_eq!(both["lists"].as_array().unwrap().len(), 1);
    assert_eq!(both["lists"][0]["created"], true);
    assert_eq!(both["lists"][0]["ids"], json!([first, next]));
    // The window has this version already. Only the account's part is sent.
    let known = desk.known_collection(version).unwrap();
    assert!(known["account"].is_object() && known.to_string().len() < 512);
    assert!(desk.known_collection(version - 1).is_none());
    desk.data
        .lock()
        .catalog
        .private_lists
        .insert(created["created"].as_str().unwrap().into());
    assert!(desk.small_answer(version - 1).is_none());
    let bytes = fs::read(desk.root.join("collection.json"))?;
    eprintln!(
        "Playlist drop for {count} songs took {elapsed:?}, {} bytes",
        bytes.len()
    );
    let saved: Data = serde_json::from_slice(&bytes)?;
    assert_eq!(
        saved.catalog.playlists[0].ids,
        [first.to_string(), next.to_string()]
    );
    assert_eq!(saved.entries.len(), count as usize);
    assert_eq!(
        saved.entries.iter().map(|e| e.id).collect::<Vec<_>>(),
        songs.iter().map(|s| s.id).collect::<Vec<_>>()
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes)?,
        serde_json::to_value(&saved)?
    );
    assert_eq!(saved.entries[0].meta["genre"], "Liquid");
    assert!(bytes.len() < serde_json::to_vec_pretty(&saved)?.len());
    Ok(())
}

#[test]
fn empty_playlists_arrive_alone_unless_they_are_private() -> Result<()> {
    let (_root, desk) = crate::desk::agent::tests::desk("new-list");
    for private in [false, true] {
        let before = desk.generation.load(Ordering::Acquire);
        let made = desk.library_request(
            "playlist",
            &json!({"action":"create", "name":format!("List {before}"), "private":private}),
        )?;
        let delta = desk.small_answer(before);
        if private {
            assert!(delta.is_none());
        } else {
            let added = delta.expect("new empty playlist");
            assert_eq!(added["lists"][0]["key"], made["created"]);
            assert_eq!(added["lists"][0]["ids"], json!([]));
            assert_eq!(added["lists"][0]["rows"], json!([]));
        }
    }
    Ok(())
}

#[test]
fn local_playlist_edits_return_only_changed_rows_unless_undo_restores_notes() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "playlist-test".into(),
    )?;
    let id = Id([3; 32]);
    desk.lib.entries.write().insert(
        id,
        Entry {
            id,
            path: "Generated/track.wav".into(),
            title: "Track".into(),
            artist: String::new(),
            key: String::new(),
            marks: Marks::default(),
            tagged: false,
            has_grid: false,
            meta: Default::default(),
        },
    );
    let created =
        desk.library_request("playlist", &json!({"action":"create","name":"Set","id":id}))?;
    let key = &created["created"];
    let version = || desk.generation.load(Ordering::Acquire);
    let before = version();
    desk.library_request(
        "playlist",
        &json!({
            "action":"insert","key":key,"ids":[id],"labels":{},"allow_duplicates":true
        }),
    )?;
    let inserted = desk.small_answer(before).expect("local insert");
    let placement = &inserted["lists"][0];
    assert_eq!(placement["ids"], json!([id, id]));
    let keys = &placement["rows"];
    assert_ne!(keys[0], keys[1]);
    desk.library_request(
        "cues",
        &json!({
            "action":"note","list":key,"row":keys[1],"text":"Second play","was":""
        }),
    )?;
    let saved = version();
    desk.library_request(
        "playlist",
        &json!({
            "action":"remove_rows","key":key,"rows":[[1,id]],"keys":keys
        }),
    )?;
    assert!(desk.small_answer(before).is_none());
    let removed = desk.small_answer(saved).expect("remove");
    assert_eq!(removed["lists"][0]["rows"], json!([keys[0]]));
    assert!(removed["lists"][0].get("notes").is_none());
    let edited = version();
    let notes = json!({(keys[1].as_str().unwrap()):"Second play"});
    desk.library_request(
        "playlist",
        &json!({
            "action":"restore","key":key,"rows":[1],"keys":keys,"before":[id,id],"notes":notes
        }),
    )?;
    assert!(desk.small_answer(edited).is_none());
    let restored = desk.collection();
    assert_eq!(restored["catalog"]["playlists"][0]["rows"], *keys);
    assert_eq!(
        restored["catalog"]["shelf"][key.as_str().unwrap()]["rows"][1]["note"],
        "Second play"
    );
    let prior = version();
    desk.library_request(
        "playlist",
        &json!({"action":"rename","key":key,"name":"Later"}),
    )?;
    assert_eq!(
        desk.small_answer(prior).expect("rename")["lists"][0]["name"],
        "Later"
    );
    Ok(())
}

#[test]
fn private_crates_block_the_same_edit_from_any_view_and_survive_restart() {
    let x = Id([1; 32]);
    let y = Id([2; 32]);
    let mut c: Catalog = serde_json::from_str("{}").unwrap();
    let library = Library::default();
    for (key, tracks) in [
        ("mine-one", vec![x.to_string()]),
        ("mine-two", vec![y.to_string(), x.to_string()]),
    ] {
        c.playlists.push(List {
            key: key.to_string(),
            name: key.to_string(),
            ids: tracks,
            ..Default::default()
        });
    }
    assert!(c.automatic(x));
    c.privacy(&json!({"key":"mine-one","private":true}), &library, &[])
        .unwrap();
    let mut c: Catalog = serde_json::from_str(&serde_json::to_string(&c).unwrap()).unwrap();
    assert!(!c.automatic(x) && c.protected(x) && c.automatic(y));
    c.playlists[0].ids.push(y.to_string());
    assert!(!c.automatic(y));
    c.private_tracks.insert(x.to_string());
    c.privacy(&json!({"key":"mine-one","private":false}), &library, &[])
        .unwrap();
    assert!(!c.automatic(x) && c.automatic(y));
    c.previews_off = true;
    assert!(!c.automatic(y) && !c.protected(y));
}

#[test]
fn tidal_export_keeps_repeats_and_drops_share_parameters() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "playlist-test".into(),
    )?;
    let xml = root.path().join("example.xml");
    fs::write(
        &xml,
        r#"<DJ_PLAYLISTS><COLLECTION Entries="2">
        <TRACK TrackID="1" Name="Example" Artist="Test" Location="file://localhost/tidal%3Atrack%3A459"/>
        <TRACK TrackID="2" Name="Example" Artist="Test" Location="https://tidal.com/browse/album/9801/track/459?ref=discard"/>
        </COLLECTION><PLAYLISTS><NODE Name="ROOT" Type="0">
        <NODE Type="1" Name="Test playlist"><TRACK Key="1"/><TRACK Key="2"/></NODE>
        </NODE></PLAYLISTS></DJ_PLAYLISTS>"#,
    )?;
    let plan = desk.preview_playlist(xml.clone())?;
    assert_eq!(plan["lists"][0]["references"], 2);
    accept(&desk, &plan, 0)?;
    let key = "ref:tidal:459";
    let data = desk.data.lock();
    assert_eq!(data.catalog.playlists[0].ids, [key, key]);
    assert_eq!(data.catalog.playlist_references[key]["title"], "Example");
    assert!(desk.lib.list().is_empty());
    let review = crate::exchange::prepare(&xml, |_, _| Ok(()))?;
    assert!(review.audio.is_empty());
    for wrong in [
        "tidal:album:6",
        "tidal:track:0",
        "https://tidal.com.bad/track/1",
        "https://tidal.com/track/42/audio",
        "tidal:track:../../5",
    ] {
        assert_eq!(crate::exchange::tidal_track(wrong), None);
    }
    Ok(())
}

#[test]
fn spotify_export_keeps_case_order_and_labels_without_reading_a_stream() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "playlist-test".into(),
    )?;
    let xml = root.path().join("example.xml");
    let code = "AbCdEfGhIjKlMnOpQrStUv";
    let key = format!("ref:spotify:{code}");
    fs::write(
        &xml,
        format!(
            r#"<DJ_PLAYLISTS><COLLECTION Entries="1">
        <TRACK TrackID="1" Name="Example" Artist="Test" Location="file://localhost/spotify:track:{code}"/>
        </COLLECTION><PLAYLISTS><NODE Name="ROOT" Type="0">
        <NODE Type="1" Name="Sample list"><TRACK Key="1"/><TRACK Key="1"/></NODE>
        </NODE></PLAYLISTS></DJ_PLAYLISTS>"#
        ),
    )?;
    let plan = desk.preview_playlist(xml)?;
    assert_eq!(plan["lists"][0]["missing"], 0);
    assert_eq!(plan["lists"][0]["references"], 2);
    accept(&desk, &plan, 0)?;
    let data = desk.data.lock();
    assert_eq!(data.catalog.playlists[0].ids, [key.as_str(), key.as_str()]);
    assert_eq!(data.catalog.playlist_references[&key]["artist"], "Test");
    assert!(desk.lib.list().is_empty());
    assert_eq!(
        crate::exchange::spotify_track(&format!(
            "https://open.spotify.com/track/{code}?si=example"
        )),
        Some(code)
    );
    for wrong in [
        "spotify:track:bad",
        "spotify:album:AbCdEfGhIjKlMnOpQrStUv",
        "https://example.invalid/track/AbCdEfGhIjKlMnOpQrStUv",
    ] {
        assert!(crate::exchange::spotify_track(wrong).is_none());
    }
    Ok(())
}

#[test]
fn single_playlist_review_keeps_order_refs_and_imports_only_the_selection() -> Result<()> {
    let root = tempfile::tempdir()?;
    let audio = root.path().join("Sea Æ.wav");
    original(&audio);
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "playlist-test".into(),
    )?;
    desk.lib.import(root.path())?;
    let id = desk.lib.list()[0].id.to_string();
    let xml = root.path().join("Colour.xml");
    fs::write(
        &xml,
        format!(
            r#"<DJ_PLAYLISTS><COLLECTION Entries="3">
    <TRACK TrackID="1" Location="{}"/>
    <TRACK TrackID="2" Name="Spark" Artist="Mundo" Location="file://localhost/soundcloud:tracks:2336775251"/>
    <TRACK TrackID="3" Location="file://localhost//v4/catalog/tracks/17994844/"/>
    </COLLECTION><PLAYLISTS><NODE Name="ROOT" Type="0">
    <NODE Type="1" Name="Other"><TRACK Key="99"/></NODE>
    <NODE Type="1" Name="Colour"><TRACK Key="2"/><TRACK Key="1"/><TRACK Key="3"/><TRACK Key="1"/></NODE>
    </NODE></PLAYLISTS></DJ_PLAYLISTS>"#,
            url::Url::from_file_path(&audio).unwrap()
        ),
    )?;
    let plan = desk.preview_playlist(xml.clone())?;
    assert_eq!(plan["lists"][0]["missing"], 1);
    assert_eq!(plan["lists"][1]["local"], 2);
    assert_eq!(plan["lists"][1]["references"], 2);
    assert!(desk.data.lock().catalog.playlists.is_empty());
    assert!(accept(&desk, &plan, 0).is_err());
    let plan = desk.preview_playlist(xml.clone())?;
    let saved = accept(&desk, &plan, 1)?;
    assert!(accept(&desk, &plan, 1).is_err());
    let again = accept(&desk, &desk.preview_playlist(xml)?, 1)?;
    assert_eq!(saved["key"], again["key"]);
    {
        let data = desk.data.lock();
        let c = &data.catalog;
        assert_eq!(c.playlists.len(), 1);
        assert!(c.private_lists.contains(&c.playlists[0].key));
        assert_eq!(
            c.playlists[0].ids,
            [
                "ref:soundcloud:2336775251",
                &id,
                "ref:beatport:17994844",
                &id
            ]
        );
        assert_eq!(
            c.playlist_references["ref:soundcloud:2336775251"]["title"],
            "Spark"
        );
    }
    review_m3u(&desk, root.path(), &audio)
}

fn accept(desk: &Arc<Desk>, plan: &Value, index: usize) -> Result<Value> {
    desk.accept_playlist(&json!({"ticket":plan["ticket"],"index":index}))
}

fn review_m3u(desk: &Arc<Desk>, root: &Path, audio: &Path) -> Result<()> {
    let m = root.join("Colour.m3u8");
    fs::write(
        &m,
        format!(
            "\u{feff}#EXTM3U\n#EXTINF:199,Sea\n{}\nSea Æ.wav\n",
            audio.display()
        ),
    )?;
    let plan = desk.preview_playlist(m.clone())?;
    assert_eq!(plan["lists"][0]["local"], 2);
    assert!(accept(desk, &plan, 1).is_err());
    let saved = accept(desk, &desk.preview_playlist(m.clone())?, 0)?;
    assert_eq!(saved["name"], "Colour (2)");
    fs::write(&m, "https://example.invalid/a.mp3\n../missing.mp3\n")?;
    let bad = desk.preview_playlist(m)?;
    assert_eq!(bad["lists"][0]["missing"], 2);
    assert!(accept(desk, &bad, 0).is_err());
    assert_eq!(desk.data.lock().catalog.playlists.len(), 2);
    Ok(())
}

#[test]
fn link_reference_respects_each_playlists_privacy_and_exact_row() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("my copy.wav");
    original(&path);
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "link-test".into(),
    )?;
    let id = "ref:soundcloud:1733835861";
    let row = List {
        key: "mine-1".into(),
        name: "Colour".into(),
        ids: vec![id.into(), id.into()],
        folder: vec![],
        ..Default::default()
    };
    {
        let mut data = desk.data.lock();
        data.catalog.playlists = vec![
            row.clone(),
            List {
                key: "mine-2".into(),
                ..row
            },
        ];
        data.catalog
            .playlist_references
            .insert(id.into(), Default::default());
        // Keeping a playlist on Selecta doesn't lock it here.
        data.catalog.selecta_links = serde_json::from_value(json!({
            "mine-1":{"source":"set","revision":0}
        }))?;
    }
    let link = |at| desk.link_reference_file("mine-1", id, at, &path, None);
    assert!(link(2).is_err());
    let local = link(1)?;
    {
        let data = desk.data.lock();
        assert!(!data.catalog.private_lists.contains("mine-1"));
        assert!(!data.catalog.protected(local));
        assert_eq!(data.catalog.playlists[0].ids[0], id);
        assert_eq!(data.catalog.playlists[1].ids, [id, id]);
    }
    desk.data
        .lock()
        .catalog
        .private_lists
        .insert("mine-1".into());
    assert!(link(2).is_err());
    assert!(link(1).is_err());
    let data = desk.data.lock();
    assert_eq!(
        data.catalog.playlists[0].ids,
        [id, local.to_string().as_str()]
    );
    assert_eq!(data.catalog.playlists[1].ids, [id, id]);
    assert!(data.catalog.protected(local));
    assert_eq!(desk.lib.list().len(), 1);
    drop(data);
    let existing = |expected| desk.link_reference_file("mine-1", id, 0, &path, Some(expected));
    assert!(existing(Id::default()).is_err());
    assert_eq!(desk.data.lock().catalog.playlists[0].ids[0], id);
    assert_eq!(existing(local)?, local);
    assert_eq!(desk.lib.list().len(), 1);
    assert_eq!(desk.data.lock().catalog.playlists[1].ids, [id, id]);
    Ok(())
}

#[test]
fn portable_playlist_round_trip_uses_exact_files_and_preserves_private_edits() -> Result<()> {
    let root = tempfile::tempdir()?;
    let src = Desk::new(
        root.path().join("Home"),
        root.path().to_owned(),
        "package-home".into(),
    )?;
    let dest = Desk::new(
        root.path().join("Away"),
        root.path().to_owned(),
        "package-away".into(),
    )?;
    let path = root.path().join("Source.wav");
    original(&path);
    let mut entry = scan(&path)?;
    let id = entry.id;
    entry.marks.grid = 1_234.;
    entry.marks.bpm = 174.;
    entry.has_grid = true;
    entry.tagged = true;
    entry.title = "Carry me".into();
    src.lib.entries.write().insert(id, entry);
    let ids = vec![
        id.to_string(),
        "ref:soundcloud:45".into(),
        id.to_string(),
        "ref:beatport:33".into(),
    ];
    src.data.lock().catalog.playlists.push(List {
        key: "mine-1".into(),
        name: "Travel".into(),
        folder: vec![],
        ids: ids.clone(),
        ..Default::default()
    });
    let small = root.path().join("List.selecta");
    let full = root.path().join("Full.selecta");
    src.export_package("mine-1", false, false, &small)?;
    let report = src.export_package("mine-1", true, true, &full)?;
    assert_eq!(report["files"], 1);
    assert_eq!(report["references"], 2);
    let preview = dest.preview_playlist(small.clone())?;
    assert_eq!(preview["package"]["offline"], 2);
    assert!(dest.lib.list().is_empty());
    let saved = accept(&dest, &preview, 0)?;
    assert_eq!(
        dest.data.lock().catalog.playlist_references[&id.to_string()]["title"],
        "Carry me"
    );
    let preview = dest.preview_playlist(full.clone())?;
    assert_eq!(preview["package"]["files"], 1);
    assert_eq!(preview["lists"][0]["local"], 2);
    assert!(dest.lib.list().is_empty());
    let added = accept(&dest, &preview, 0)?;
    assert_eq!(added["key"], saved["key"]);
    verify_installed_copy(&dest, id, &full, &ids)?;
    let stale = dest.preview_playlist(full.clone())?;
    fs::copy(small, full)?;
    assert!(accept(&dest, &stale, 0).is_err());
    assert_eq!(dest.data.lock().catalog.playlists.len(), 1);
    Ok(())
}

fn verify_installed_copy(dest: &Arc<Desk>, id: Id, full: &Path, ids: &[String]) -> Result<()> {
    let copy = dest.lib.lookup(id)?;
    assert!(copy.path.starts_with(&dest.root));
    assert_eq!(scan(&copy.path)?.id, id);
    assert_eq!(copy.marks.grid, 1234.);
    assert_eq!(copy.marks.bpm, 174.);
    dest.lib.entries.write().get_mut(&id).unwrap().marks.grid = 2345.;
    assert!(accept(dest, &dest.preview_playlist(full.to_owned())?, 0)?["existing"] == true);
    assert_eq!(dest.lib.lookup(id)?.marks.grid, 2345.);
    assert_eq!(dest.lib.lookup(id)?.path, copy.path);
    assert_eq!(dest.lib.list().len(), 1);
    {
        let data = dest.data.lock();
        assert_eq!(data.catalog.playlists.len(), 1);
        assert_eq!(data.catalog.playlists[0].ids, ids);
        assert!(data.catalog.protected(id));
    }
    Ok(())
}
