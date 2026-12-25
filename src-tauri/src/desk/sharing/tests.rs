use super::*;
#[test]
fn grants_follow_verified_devices_and_never_a_display_name() {
    let mut p = Policy::default();
    let a = Actor::Dj(2);
    assert!(!p.rights("all", a, None).browse);
    p.friends.push(Friend {
        device: "a".repeat(64),
        name: "DJ".into(),
        trusted: true,
    });
    let key = "a".repeat(64);
    let r = p.rights("mine-1", a, Some(&key));
    assert!(r.browse && r.preview && r.dj && !r.download && !r.contribute);
    assert!(!p.rights("mine-1", a, Some(&"b".repeat(64))).browse);
    p.rules.push(Rule {
        scope: "mine-1".into(),
        audience: format!("device:{key}"),
        rights: Rights::default(),
    });
    assert!(!p.rights("mine-1", a, Some(&key)).browse);
    assert!(p.rights("all", a, Some(&key)).browse);
}
#[test]
fn session_grants_expire_and_an_invisible_rule_cannot_authorize_audio() {
    let mut p = Policy::default();
    p.rules.push(Rule {
        scope: "mine-1".into(),
        audience: "guest:dj-1".into(),
        rights: Rights {
            browse: true,
            dj: true,
            ..Default::default()
        },
    });
    assert!(p.rights("mine-1", Actor::Dj(1), None).dj);
    assert!(!p.rights("mine-1", Actor::Dj(2), None).dj);
    assert!(!p.persistent().rights("mine-1", Actor::Dj(1), None).dj);
    p.rules.last_mut().unwrap().rights.browse = false;
    assert!(p.validate().is_err());
}

#[test]
#[ignore = "real loopback room with paced output"]
fn two_desks_share_by_proof_then_revoke() -> Result<()> {
    use std::{net::Ipv4Addr, thread};
    let root = tempfile::tempdir()?;
    let relay = selecta_room::stage::Relay::bind(Ipv4Addr::LOCALHOST, 0)?;
    let home = relay.bootstrap();
    thread::spawn(move || relay.run(Duration::from_secs(3)));
    let join = |name: &str, invite: &str| -> Result<Arc<Desk>> {
        let desk = Desk::new(
            root.path().join(name),
            root.path().to_owned(),
            "sharing".into(),
        )?;
        let session = Session::room(desk.lib.clone(), invite, name, Faults::default())?;
        let live = Arc::downgrade(&session.live);
        *desk.mode.lock() = Mode::Active(session);
        thread::spawn(move || {
            let start = Instant::now();
            let mut block = [Output::default(); 240];
            let mut count = 0;
            while let Some(l) = live.upgrade() {
                l.lock().render(&mut block);
                count += 5;
                thread::sleep(Duration::from_millis(count).saturating_sub(start.elapsed()));
            }
        });
        let started = Instant::now();
        while !desk.mode.lock().session()?.status.lock().online {
            ensure!(started.elapsed().as_secs() < 15, "Join timed out");
            thread::sleep(Duration::from_millis(20));
        }
        Ok(desk)
    };
    let owner = join("Owner", &home)?;
    let invite = owner.mode.lock().session()?.status.lock().invite.clone();
    let guest = join("Guest", &invite)?;
    let path = root.path().join("signal.wav");
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + RATE * 2).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wav.extend(RATE.to_le_bytes());
    wav.extend((RATE * 2).to_le_bytes());
    wav.extend(b"\x02\0\x10\0data");
    wav.extend((RATE * 2).to_le_bytes());
    wav.resize(44 + RATE as usize * 2, 0);
    fs::write(&path, &wav)?;
    let entry = scan(&path)?;
    let id = entry.id;
    for n in 1..30 {
        let mut extra = entry.clone();
        extra.id = Id([n; 32]);
        extra.title = format!("Extra {n}");
        owner.lib.entries.write().insert(extra.id, extra);
    }
    owner.lib.entries.write().insert(id, entry);
    let poll = |desk: &Arc<Desk>| desk.dispatch(json!({"cmd":"sharing","action":"poll"}));
    let wait = |what: &str, condition: &dyn Fn(&Value, &Value) -> bool| -> Result<(Value, Value)> {
        let start = Instant::now();
        loop {
            let a = poll(&owner)?;
            let b = poll(&guest)?;
            if condition(&a, &b) {
                return Ok((a, b));
            }
            ensure!(start.elapsed().as_secs() < 8, "Timed out at {what}");
            thread::sleep(Duration::from_millis(25))
        }
    };
    let (a, b) = wait("proof", &|a, b| {
        a["people"][0]["device"].is_string() && b["people"][0]["device"].is_string()
    })?;
    let role = &b["people"][0]["role"];
    let ask = |action: &str| {
        guest.dispatch(json!({"cmd":"sharing","action":action,"room":b["room"],"owner":role,"id":id,"key":wire_key("all"),"side":0}))
    };
    let event = |op: &str| -> Result<Value> {
        let (_, r) = wait(op, &|_, b| {
            b["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["op"] == op)
        })?;
        Ok(r["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["op"] == op)
            .unwrap()
            .clone())
    };
    ask("preview")?;
    event("denied")?;

    let toggle = |enabled: bool| {
        owner.dispatch(
            json!({"cmd":"sharing","action":"room_share","room":a["room"],"enabled":enabled}),
        )
    };
    assert_eq!(toggle(true)?["roomShare"], true);
    let share = event("index")?;
    assert_eq!(share["lists"][0]["dj"], true);
    assert_eq!(share["lists"][0]["download"], false);
    assert_eq!(share["lists"][0]["contribute"], false);
    guest.mode.lock().session()?.send_library(
        serde_json::from_value(role.clone())?,
        json!({"op":"refresh"}),
    )?;
    assert_eq!(event("index")?["lists"][0]["preview"], true);
    assert_eq!(toggle(false)?["roomShare"], false);
    assert!(event("index")?["lists"].as_array().unwrap().is_empty());
    ask("preview")?;
    event("denied")?;

    let save = |policy: &Policy| {
        let settings = owner.dispatch(json!({"cmd":"sharing","action":"settings"}))?;
        owner.dispatch(json!({"cmd":"sharing","action":"save","policy":policy,"epoch":settings["settings"]["epoch"]}))
    };
    let mut grant = Policy::default();
    grant.friends.push(Friend {
        device: a["people"][0]["device"].as_str().unwrap().into(),
        name: "Guest".into(),
        trusted: true,
    });
    save(&grant)?;
    assert!(!event("index")?["lists"].as_array().unwrap().is_empty());
    ask("fetch")?;
    let first = event("page")?;
    assert_eq!(first["more"], true);
    let second = event("page")?;
    assert_eq!(second["more"], false);
    let pages = [first, second];
    let rows = pages
        .iter()
        .flat_map(|p| p["tracks"].as_array().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(rows.len(), 30);
    assert!(rows.iter().all(|t| t.get("path").is_none()));
    assert!(rows.iter().any(|t| t["id"] == json!(id)));
    ask("preview")?;
    assert_eq!(
        B64.decode(event("sound")?["data"].as_str().unwrap())?.len(),
        8000
    );
    ask("download")?;
    event("denied")?;
    grant.rules[0].rights.download = true;
    save(&grant)?;
    event("index")?;
    ask("download")?;
    assert_eq!(fs::read(event("saved")?["path"].as_str().unwrap())?, wav);
    ask("load")?;
    wait("loaded", &|_, _| {
        guest.mode.lock().session().unwrap().planned().decks[0].id == id
    })?;
    // A second DJ without a grant is not the trusted device.
    let outsider = join("Other", &invite)?;
    let start = Instant::now();
    loop {
        let r = poll(&outsider)?;
        let a = poll(&owner)?;
        poll(&guest)?;
        assert!(
            r["events"]
                .as_array()
                .unwrap()
                .iter()
                .all(|e| e["op"] != "index" || e["lists"].as_array().unwrap().is_empty())
        );
        if a["people"].as_array().is_some_and(|people| {
            people.len() == 2 && people.iter().all(|p| p["device"].is_string())
        }) {
            break;
        }
        ensure!(start.elapsed().as_secs() < 10, "Third DJ unavailable");
        thread::sleep(Duration::from_millis(25));
    }
    let outsider_room = outsider.mode.lock().session()?.library_generation();
    outsider.dispatch(
        json!({"cmd":"sharing","action":"preview","owner":role,"room":outsider_room,"id":id}),
    )?;
    wait("third DJ denied", &|_, _| {
        poll(&outsider).unwrap()["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["op"] == "denied")
    })?;
    save(&Policy::default())?;
    assert!(event("index")?["lists"].as_array().unwrap().is_empty());
    ask("preview")?;
    event("denied")?;
    Ok(())
}

#[test]
fn room_share_is_temporary_and_respects_explicit_denials() {
    let mut state = Sharing::default();
    let who = Actor::Dj(2);
    assert!(!state.rights(who, "all").browse);
    state.room_share = true;
    let r = state.rights(who, "mine-1");
    assert!(r.dj && r.preview && r.browse && !r.contribute && !r.download);
    state.policy.rules.push(Rule {
        scope: "mine-1".into(),
        audience: "room".into(),
        rights: Rights::default(),
    });
    assert!(!state.rights(who, "mine-1").browse);
    assert!(!state.policy.persistent().rights("all", who, None).browse);
    state.enter_room(17);
    assert!(!state.rights(who, "all").browse);
}

/// Edit a file's tags: new bytes and a new hash for the same recording.
fn retag(path: &std::path::Path) -> Result<Id> {
    use std::io::Write;
    let mut file = fs::OpenOptions::new().append(true).open(path)?;
    file.write_all(b"LIST\x04\0\0\0INFO")?;
    drop(file);
    Ok(scan(path)?.id)
}
/// Everything that asks whether a track is private gives the same answer.
fn private_everywhere(desk: &Arc<Desk>, id: Id) -> Result<bool> {
    let private = desk.data.lock().catalog.protected(id);
    let agree = |what: &str, answer: bool| assert_eq!(answer, private, "{what}");
    agree("deck load", Platform::private(&**desk, id));
    agree("room preview", !desk.data.lock().catalog.automatic(id));
    agree("shared list", !catalogue::tracks(desk, "all").contains(&id));
    agree("shared title", catalogue::song(desk, id).is_none());
    agree(
        "friend's request",
        !catalogue::permitted(desk, id, |_| true),
    );
    if let Ok(e) = desk.lib.lookup(id)
        && e.path.is_file()
    {
        agree("own copy of a friend's track", !desk.may_own_copy(&e));
    }
    agree("friend's preview", audio::preview(desk, id).is_err());
    agree("friend's download", audio::read(desk, id, 0).is_err());
    let open = desk.dispatch(json!({"cmd":"sample_open","id":id}))?;
    agree("sampler", open["private"] == true);
    agree("paired computer", desk.original(&id.to_string()).is_err());
    let view = desk.collection();
    let catalog = &view["catalog"];
    let marked = catalog["private_tracks"].as_array().unwrap();
    let listed = catalog["playlists"].as_array().unwrap().iter().any(|l| {
        let locked = catalog["private_lists"].as_array().unwrap();
        locked.contains(&l["key"]) && l["ids"].as_array().unwrap().contains(&json!(id))
    });
    agree(
        "library view",
        listed
            || marked.contains(&json!(id))
            || catalog["private_from"].get(id.to_string()).is_some(),
    );
    Ok(private)
}
fn lock(desk: &Desk, id: Id, private: bool) -> Result<Value> {
    desk.library_request("privacy", &json!({"id":id,"private":private}))
}

#[test]
fn a_tag_edit_never_shares_a_private_file_with_a_room() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    assert!(!private_everywhere(desk, home.own)?);
    lock(desk, home.own, true)?;
    assert!(private_everywhere(desk, home.own)?);
    let path = home.root.path().join("own.wav");
    let new = retag(&path)?;
    assert_ne!(new, home.own);
    // Import the folder again. It also holds a file that only a private
    // linked playlist names, which was never loaded here.
    desk.add_folder(&json!({"path":home.root.path()}))?;
    let secret = scan(&home.root.path().join("secret.wav"))?.id;
    assert!(private_everywhere(desk, new)?);
    assert!(private_everywhere(desk, home.own)?);
    assert!(private_everywhere(desk, secret)?);
    assert!(!private_everywhere(desk, home.linked)?);
    assert_eq!(desk.offered().1, 2, "own.wav and secret.wav");
    // It stays so after a restart, without the linked library open.
    let saved: Data = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
    assert!(saved.catalog.protected(new) && saved.catalog.protected(secret));

    // One click on the row the library shows unlocks the file.
    lock(desk, new, false)?;
    assert!(!private_everywhere(desk, new)?);
    // Marking it again covers the next version too.
    lock(desk, new, true)?;
    let newer = retag(&path)?;
    desk.add_folder(&json!({"path":home.root.path()}))?;
    assert!(private_everywhere(desk, newer)?);
    Ok(())
}

#[test]
fn a_private_playlist_covers_later_versions_until_it_is_unlocked() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    let list = desk.library_request(
        "playlist",
        &json!({"action":"create","name":"Dubs","ids":[home.own]}),
    )?;
    let key = &list["created"];
    let lock_list = |on: bool| desk.library_request("privacy", &json!({"key":key,"private":on}));
    lock_list(true)?;
    assert!(private_everywhere(desk, home.own)?);
    let new = retag(&home.root.path().join("own.wav"))?;
    desk.add_folder(&json!({"path":home.root.path()}))?;
    assert!(private_everywhere(desk, new)?);
    lock_list(false)?;
    assert!(!private_everywhere(desk, new)?);
    // Unlock only the new version. That holds through later saves.
    lock_list(true)?;
    assert!(private_everywhere(desk, new)?);
    lock(desk, new, false)?;
    desk.save()?;
    assert!(!private_everywhere(desk, new)?);
    assert!(private_everywhere(desk, home.own)?);
    // Locking it again wins.
    lock(desk, new, true)?;
    assert!(private_everywhere(desk, new)?);
    Ok(())
}

#[test]
fn a_linked_track_stays_private_after_it_moves_and_its_tags_change() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    let load = || -> Result<Entry> {
        let epoch = desk.collection()["native"]["epoch"].clone();
        let row = desk.resolve_native(&json!({"key":"rb:1","epoch":epoch}))?;
        Ok(serde_json::from_value(row)?)
    };
    load()?;
    lock(desk, home.linked, true)?;
    // Moved in Rekordbox and tagged since. Only the row is still the same.
    let moved = home.root.path().join("moved.wav");
    fs::rename(home.root.path().join("linked.wav"), &moved)?;
    let new = retag(&moved)?;
    let db = desk.root.join("Imports/master.db");
    let mut index: Value = serde_json::from_slice(&fs::read(&db)?)?;
    index["items"]["rb:1"]["fields"]["Location"] = json!(moved);
    fs::write(&db, serde_json::to_vec(&index)?)?;
    desk.library_request("xml", &json!({"method":"refresh"}))?;
    // The refresh forgot which track the row held. The mark didn't.
    assert!(desk.collection()["catalog"]["private_from"]["rb:1"].is_string());
    assert!(desk.original("rb:1").is_err());
    assert_eq!(load()?.id, new);
    assert!(private_everywhere(desk, new)?);
    lock(desk, new, false)?;
    assert!(!private_everywhere(desk, new)?);
    assert!(desk.original("rb:1").is_ok());
    Ok(())
}

#[test]
fn a_copy_in_another_folder_never_opens_the_first_file() -> Result<()> {
    // Locked before or after the copy arrives, one folder at a time or both.
    for case in 0..4 {
        let home = computers::tests::home(2);
        let desk = &home.desk;
        let dirs = ["a", "b"].map(|d| home.root.path().join("Music").join(d));
        dirs.iter().try_for_each(fs::create_dir_all)?;
        let first = dirs[0].join("x.wav");
        let second = dirs[1].join("x.wav");
        fs::copy(home.root.path().join("own.wav"), &first)?;
        fs::remove_file(home.root.path().join("own.wav"))?;
        let import = |dir: &std::path::Path| desk.add_folder(&json!({"path":dir,"nested":true}));
        if case < 2 {
            import(&dirs[0])?;
            if case == 0 {
                lock(desk, home.own, true)?;
            }
        }
        fs::copy(&first, &second)?;
        if case == 2 {
            import(home.root.path().join("Music").as_path())?;
        } else {
            import(&dirs[1])?;
            if case == 3 {
                import(&dirs[0])?;
            }
        }
        lock(desk, home.own, true)?;
        let edits = [retag(&first)?, {
            retag(&second)?;
            retag(&second)?;
            retag(&second)?
        }];
        import(&dirs[0])?;
        import(&dirs[1])?;
        for id in edits {
            assert!(private_everywhere(desk, id)?, "case {case}");
        }
        // The paths are for this rule only, and survive a restart.
        assert!(desk.collection()["catalog"].get("copies").is_none());
        let saved: Data = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
        assert!(edits.iter().all(|&id| saved.catalog.protected(id)));
        // Unlocking one edit opens that file only.
        lock(desk, edits[0], false)?;
        assert!(!private_everywhere(desk, edits[0])?);
        assert!(desk.data.lock().catalog.protected(home.own));
        assert!(private_everywhere(desk, edits[1])?);
        let next = retag(&first)?;
        import(&dirs[0])?;
        assert!(!private_everywhere(desk, next)?);
        // The same tags as the private copy make the same private file.
        assert_eq!(retag(&first)?, edits[1]);
        import(&dirs[0])?;
        assert!(private_everywhere(desk, edits[1])?);
    }
    Ok(())
}

#[test]
fn a_track_moved_in_rekordbox_while_closed_stays_private() -> Result<()> {
    let home = computers::tests::home(2);
    let mut desk = home.desk;
    let root = desk.root.clone();
    let app = home.root.path();
    let edit = |change: &dyn Fn(&mut Value)| -> Result<()> {
        let db = root.join("Imports/master.db");
        let mut index: Value = serde_json::from_slice(&fs::read(&db)?)?;
        change(&mut index);
        Ok(fs::write(&db, serde_json::to_vec(&index)?)?)
    };
    // rb:1 is in the private playlist, loaded here and in a music folder.
    edit(&|index| index["lists"][0]["ids"] = json!(["rb:2", "rb:1"]))?;
    desk.library_request("xml", &json!({"method":"refresh"}))?;
    let epoch = desk.collection()["native"]["epoch"].clone();
    desk.resolve_native(&json!({"key":"rb:1","epoch":epoch}))?;
    desk.add_folder(&json!({"path":app}))?;
    assert!(private_everywhere(&desk, home.linked)?);
    // Removing a track lock it never had must not open it later.
    lock(&desk, home.linked, false)?;
    assert!(private_everywhere(&desk, home.linked)?);

    let restart = |desk: Arc<Desk>| -> Result<Arc<Desk>> {
        drop(desk);
        let desk = Desk::new(root.clone(), app.to_owned(), "auto-home".into())?;
        desk.library_request("xml", &json!({"method":"connect"}))?;
        Ok(desk)
    };
    drop(desk);
    let moved = app.join("moved.wav");
    fs::copy(app.join("linked.wav"), &moved)?;
    edit(&|index| index["items"]["rb:1"]["fields"]["Location"] = json!(moved))?;
    desk = Desk::new(root.clone(), app.to_owned(), "auto-home".into())?;
    desk.library_request("xml", &json!({"method":"connect"}))?;
    assert!(private_everywhere(&desk, home.linked)?);
    // Again, with nothing but the saved cause, and for an edit of the old file.
    desk = restart(desk)?;
    assert!(private_everywhere(&desk, home.linked)?);
    let new = retag(&app.join("linked.wav"))?;
    desk.add_folder(&json!({"path":app}))?;
    assert!(private_everywhere(&desk, new)?);

    // Out of the playlist, it is open. So it is without the playlist.
    let list = json!({"key":"rk-list-1","name":"Dubs","folder":[],"ids":["rb:2","rb:1"]});
    for gone in [
        json!([{"key":"rk-list-1","name":"Dubs","folder":[],"ids":["rb:2"]}]),
        json!([]),
    ] {
        edit(&|index| index["lists"] = json!([list]))?;
        desk = restart(desk)?;
        assert!(private_everywhere(&desk, new)?);
        edit(&|index| index["lists"] = gone.clone())?;
        desk = restart(desk)?;
        assert!(!private_everywhere(&desk, new)?);
        assert!(!desk.data.lock().catalog.protected(home.linked));
    }
    Ok(())
}

#[test]
fn a_newer_mark_beats_an_older_unlock_of_the_same_file() -> Result<()> {
    for route in ["new list", "add to list", "lock list", "import"] {
        let home = computers::tests::home(2);
        let desk = &home.desk;
        let path = home.root.path().join("own.wav");
        let import =
            |private: bool| desk.add_folder(&json!({"path":home.root.path(),"private":private}));
        let create = |name: &str, ids: &[Id]| -> Result<Value> {
            let list = desk.library_request(
                "playlist",
                &json!({"action":"create","name":name,"ids":ids}),
            )?;
            Ok(list["created"].clone())
        };
        let lock_list =
            |key: &Value| desk.library_request("privacy", &json!({"key":key,"private":true}));
        lock_list(&create("One", &[home.own])?)?;
        let v2 = retag(&path)?;
        import(false)?;
        lock(desk, v2, false)?;
        desk.save()?;
        assert!(!private_everywhere(desk, v2)?);
        assert!(desk.data.lock().catalog.protected(home.own));

        let v3 = retag(&path)?;
        import(route == "import")?;
        match route {
            "new list" | "lock list" => {
                let key = create("Two", &[v3])?;
                assert!(!private_everywhere(desk, v3)?);
                lock_list(&key)?;
            }
            "add to list" => {
                let key = create("Two", &[])?;
                lock_list(&key)?;
                desk.library_request("playlist", &json!({"action":"insert","key":key,"ids":[v3]}))?;
            }
            _ => (),
        }
        assert!(private_everywhere(desk, v3)?, "{route}");
        let v4 = retag(&path)?;
        import(false)?;
        assert!(private_everywhere(desk, v4)?, "{route}");
    }
    Ok(())
}

#[test]
fn stage_hides_a_retagged_private_track() -> Result<()> {
    use crate::desk::stage::Source as _;
    let home = computers::tests::home(2);
    let desk = &home.desk;
    lock(desk, home.own, true)?;
    let new = retag(&home.root.path().join("own.wav"))?;
    desk.add_folder(&json!({"path":home.root.path()}))?;
    let entry = desk.lib.lookup(new)?;
    desk.control(Change::select(0, new, entry.marks, 0))?;
    let until = Instant::now() + Duration::from_secs(10);
    let mut stage = json!({});
    while stage["decks"][0]["id"] != json!(new) {
        ensure!(Instant::now() < until, "The deck never loaded");
        std::thread::sleep(Duration::from_millis(5));
        desk.state(&mut stage);
    }
    assert_eq!(stage["decks"][0]["private"], true);
    lock(desk, new, false)?;
    // `state` keeps the last picture while the engine is busy.
    let until = Instant::now() + Duration::from_secs(10);
    while stage["decks"][0]["private"] != false {
        ensure!(Instant::now() < until, "The unlock never showed");
        std::thread::sleep(Duration::from_millis(5));
        desk.state(&mut stage);
    }
    Ok(())
}
