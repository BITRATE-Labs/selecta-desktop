use super::*;

#[test]
fn marker_notes_do_not_escape_in_the_raw_library_reply() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = Desk::open(
        dir.path().join("Data"),
        dir.path().into(),
        "auto-markers".into(),
        true,
    )?;
    let id = Id([5; 32]);
    let content = "private fixture";
    {
        let mut data = desk.data.lock();
        let notes = data.catalog.notes.entry(id.to_string()).or_default();
        notes.track = content.into();
        notes.on.entry("cue".into()).or_default().text = content.into();
        data.catalog
            .shelf
            .entry("list".into())
            .or_default()
            .rows
            .push(selecta_desk::lists::Row {
                key: "row".into(),
                note: content.into(),
                ..Default::default()
            });
    }
    assert!(desk.collection().to_string().contains(content));
    let answer = desk.agent_act(json!({"cmd":"library"}))?;
    assert!(answer["catalog"]["local"].is_object());
    assert!(!answer.to_string().contains(content));
    Ok(())
}

#[test]
fn full_reaches_app_commands_and_deletions_need_confirm() {
    use Level::*;
    // Below Full: refused with the level to choose.
    let e = named("playlist", &json!({"action": "create"}), Play)
        .unwrap_err()
        .to_string();
    assert!(e.contains("needs Full"), "{e}");
    // At Full: passed through as the app sends it.
    assert_eq!(
        named(
            "playlist",
            &json!({"cmd": "playlist", "action": "create"}),
            Full
        )
        .unwrap(),
        json!({"cmd": "playlist", "action": "create"})
    );
    for (cmd, v) in [
        ("playlist", json!({"action": "delete", "key": "a"})),
        ("playlist", json!({"action": "remove_rows"})),
        ("stem_cache", json!({"clear": true})),
        (
            "manage",
            json!({"change": {"action": "remove", "target": "dj-2"}}),
        ),
        ("unbind", json!({})),
        ("recordings", json!({"action": "trash", "key": "x"})),
        ("beatport", json!({"op": "music_remove", "index": 0})),
        ("beatport", json!({"op": "unlink", "track": "1"})),
    ] {
        let e = named(cmd, &v, Full).unwrap_err().to_string();
        assert!(e.contains("confirm"), "{cmd} {v}: {e}");
        let mut confirmed = v.clone();
        confirmed["confirm"] = json!(true);
        let out = named(cmd, &confirmed, Full).unwrap();
        assert!(out.get("confirm").is_none(), "{out}");
    }
    // Ends or replaces something in use: confirm too.
    for (cmd, v) in [
        ("stop", json!({})),
        ("disarm_recording", json!({})),
        ("obs", json!({"enable": false})),
        ("obs_control", json!({"action": "forget"})),
        ("devices", json!({"enable": false})),
        ("midi_patch", json!({"patch": {}})),
        ("audio", json!({"choice": {}})),
        ("review", json!({"key": "x"})),
        ("retry", json!({})),
        ("stem_cache", json!({"limit": 1})),
        (
            "playlist",
            json!({"action": "replace", "key": "mine-0", "ids": []}),
        ),
        ("playlist", json!({"action": "additions", "rows": []})),
        ("updates", json!({"action": "restart"})),
        ("sharing", json!({"action": "save"})),
        (
            "manage",
            json!({"change": {"action": "propose", "target": "dj-2"}}),
        ),
        (
            "manage",
            json!({"change": {"action": "revoke", "target": "dj-2"}}),
        ),
        (
            "manage",
            json!({"change": {"action": "transfer", "target": "dj-2"}}),
        ),
        ("join", json!({})),
    ] {
        let e = named(cmd, &v, Full).unwrap_err().to_string();
        assert!(e.contains("confirm"), "{cmd} {v}: {e}");
        let mut confirmed = v.clone();
        confirmed["confirm"] = json!(true);
        assert!(named(cmd, &confirmed, Full).is_ok(), "{cmd} {v}");
    }
    assert!(
        named(
            "updates",
            &json!({"action":"restart","endSession":{},"confirm":true}),
            Full
        )
        .is_err()
    );
    for keep in [
        json!({"cmd": "obs", "enable": true}),
        json!({"cmd": "obs"}),
        json!({"cmd": "devices", "enable": true}),
    ] {
        let cmd = keep["cmd"].as_str().unwrap();
        assert!(named(cmd, &keep, Full).is_ok(), "{keep}");
    }
    // Leaving and closing go through POST /room/leave and its checks,
    // even with confirm.
    for (cmd, v) in [
        ("offline", json!({"endShared": true, "confirm": true})),
        (
            "manage",
            json!({"change": {"action": "close_room", "generation": 1}, "confirm": true}),
        ),
    ] {
        let e = named(cmd, &v, Full).unwrap_err().to_string();
        assert!(e.contains("room/leave"), "{cmd}: {e}");
    }
    // Window-only commands: native dialogs and what the screen draws.
    for (cmd, v) in [
        ("playlist_pick", json!({})),
        ("recordings", json!({"action": "choose"})),
        ("playlist_pick", json!({"confirm": true})),
        ("snapshot", json!({"navigation": true})),
        ("shown", json!({})),
        ("buffer_hints", json!({})),
    ] {
        let e = named(cmd, &v, Full).unwrap_err().to_string();
        assert!(e.contains("is refused"), "{cmd}: {e}");
    }
    for keep in [
        json!({"action": "create", "title": "Remove later"}),
        json!({"clear": false}),
        json!({"limit": 8}),
    ] {
        assert!(!deletes("playlist", &keep), "{keep}");
    }
    // Engine ops: handoff and grids at Full, system ops never.
    assert!(not_for_agents(Op::Grid, Play).is_some());
    assert!(not_for_agents(Op::Grid, Full).is_none());
    assert!(not_for_agents(Op::Claim, Full).is_none());
    assert!(not_for_agents(Op::Ready, Full).is_some());
}

/// A playlist file read by path, then edited, while the desk is running.
#[test]
fn playlists_are_imported_and_edited_live() {
    let (root, desk) = desk("lists");
    let url = level(&desk, json!({"level": "full"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    let post = |body: Value| call(&url, "POST", "playlists", Some(body), None);
    let file = |name: &str, text: &str| {
        let path = root.path().join(name);
        fs::write(&path, text).unwrap();
        path
    };
    let before = desk.generation.load(Ordering::Relaxed);
    let set = file("Friday.m3u8", "#EXTM3U\nOne.wav\nTwo.wav\n");
    let (status, list) = post(json!({"action": "import", "path": set}));
    assert_eq!(status, 200, "{list}");
    assert_eq!(
        (&list["name"], &list["private"]),
        (&json!("Friday"), &json!(true))
    );
    assert_eq!(list["rows"][0]["title"], "One");
    // The window re-reads the library when this number moves.
    assert!(desk.generation.load(Ordering::Relaxed) > before);
    let key = list["key"].clone();
    let id = |i: usize| list["rows"][i]["id"].clone();
    let (one, two) = (id(0), id(1));
    let order = |body: &Value| -> Vec<Value> {
        body["rows"]
            .as_array()
            .unwrap_or_else(|| panic!("{body}"))
            .iter()
            .map(|r| r["id"].clone())
            .collect()
    };

    for (body, why) in [
        (
            json!({"action": "import", "path": "Friday.m3u8"}),
            "full path",
        ),
        (
            json!({"action": "import", "path": r"\\server\share\a.m3u8"}),
            "full path",
        ),
        (
            json!({"action": "import", "path": root.path().join("no.m3u8")}),
            "Nothing at",
        ),
        (
            json!({"action": "import", "path": file("Bad.m3u8", "Three.wav\n")}),
            "1 tracks",
        ),
        (
            json!({"action": "add", "key": key, "ids": [one]}),
            "Duplicate",
        ),
        (
            json!({"action": "add", "key": key, "ids": [one], "position": 9}),
            "1 to 3",
        ),
        (
            json!({"action": "add", "key": "nope", "ids": [one]}),
            "No playlist",
        ),
        (
            json!({"action": "move", "key": key, "id": two, "from": 1, "to": 2}),
            "changed",
        ),
        (
            json!({"action": "remove", "key": key, "rows": [{"position": 1, "id": one}]}),
            "confirm",
        ),
        (
            json!({"action": "remove", "key": key, "confirm": true, "rows": [{"position": 1, "id": two}]}),
            "changed",
        ),
        (json!({"action": "delete", "key": key}), "confirm"),
        (
            json!({"action": "rename", "key": key, "name": "x", "extra": 1}),
            "Unknown field",
        ),
        (json!({"action": "shuffle"}), "action is"),
    ] {
        let (status, answer) = post(body.clone());
        assert!(
            status == 400 && answer["error"].as_str().unwrap().contains(why),
            "{body}: {answer}"
        );
    }
    let read = |key: &Value| {
        call(
            &url,
            "GET",
            &format!("playlists?key={}", key.as_str().unwrap()),
            None,
            None,
        )
        .1
    };
    assert_eq!(
        order(&read(&key)),
        [one.clone(), two.clone()],
        "refusals change nothing"
    );

    let (_, moved) = post(json!({"action": "move", "key": key, "id": two, "from": 2, "to": 1}));
    assert_eq!(order(&moved), [two.clone(), one.clone()]);
    let (_, added) = post(json!({
        "action": "add", "key": key, "ids": [one], "position": 1, "allow_duplicates": true
    }));
    assert_eq!(order(&added), [one.clone(), two.clone(), one.clone()]);
    let (_, removed) = post(json!({
        "action": "remove", "key": key, "confirm": true,
        "rows": [{"position": 3, "id": one}, {"position": 1, "id": one}]
    }));
    assert_eq!(order(&removed), std::slice::from_ref(&two));
    let (_, named) = post(json!({"action": "rename", "key": key, "name": "Clear skies"}));
    assert_eq!(named["name"], "Clear skies");
    let (status, made) = post(json!({"action": "create", "name": "Warm up", "ids": [one]}));
    assert_eq!((status, order(&made)), (200, vec![one.clone()]), "{made}");
    assert_eq!(
        post(json!({"action": "delete", "key": key, "confirm": true})).0,
        200
    );
    let (_, all) = call(&url, "GET", "playlists", None, None);
    assert_eq!(all["playlists"].as_array().unwrap().len(), 1, "{all}");
    level(&desk, json!({"level": "off"}));
}
