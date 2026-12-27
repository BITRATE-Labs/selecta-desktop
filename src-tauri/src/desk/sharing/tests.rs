use super::*;
use std::thread;
mod large;
mod linked;
mod visit;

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

/// Take a desk into a real room, with paced output.
pub(in crate::desk) fn enter(desk: &Arc<Desk>, name: &str, invite: &str) -> Result<()> {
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
    Ok(())
}
pub(in crate::desk) fn relay() -> Result<String> {
    let relay = selecta_room::stage::Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?;
    let invite = relay.bootstrap();
    thread::spawn(move || relay.run(Duration::from_secs(3)));
    Ok(invite)
}
/// One second of silence with a valid mono WAV header. Return the original
/// bytes so downloads can be compared to the entire file, including its header.
pub(super) fn silence(path: &std::path::Path) -> Result<(Entry, Vec<u8>)> {
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + RATE * 2).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wav.extend(RATE.to_le_bytes());
    wav.extend((RATE * 2).to_le_bytes());
    wav.extend(b"\x02\0\x10\0data");
    wav.extend((RATE * 2).to_le_bytes());
    wav.resize(44 + RATE as usize * 2, 0);
    fs::write(path, &wav)?;
    let entry = scan(path)?;
    Ok((entry, wav))
}

fn poll(desk: &Arc<Desk>) -> Result<Value> {
    desk.dispatch(json!({"cmd":"sharing","action":"poll"}))
}

#[test]
#[ignore = "real loopback room with paced output"]
fn two_desks_share_by_proof_then_revoke() -> Result<()> {
    let root = tempfile::tempdir()?;
    let visit = visit::Visit::open(root.path())?;
    visit.temporary_grant()?;
    let mut grant = visit.trust_guest()?;
    visit.ordered_playlists()?;
    visit.listen_download_and_load(&mut grant)?;
    visit.owner_keeps_analysis()?;
    let (unread, page) = visit.connect_unread()?;
    visit.unread_load(unread, &page)?;
    visit.unread_identity(unread, &page)?;
    let _outsider = visit.outsider_cannot_borrow_grant()?;
    visit.revoke()
}

#[test]
#[ignore = "real loopback rooms with paced output"]
fn a_row_kept_from_one_room_loads_in_the_next() -> Result<()> {
    let home = computers::tests::home(2);
    let owner = &home.desk;
    let open = || {
        Desk::new(
            home.root.path().join("friend"),
            home.root.path().to_owned(),
            "sharing".into(),
        )
    };
    let friend = open()?;
    let list = wire_key("rk-list-2");
    let share = |friend: &Arc<Desk>| -> Result<(Value, Value)> {
        enter(owner, "Owner", &relay()?)?;
        let invite = owner.mode.lock().session()?.status.lock().invite.clone();
        enter(friend, "Friend", &invite)?;
        let room = poll(owner)?["room"].clone();
        owner
            .dispatch(json!({"cmd":"sharing","action":"room_share","room":room,"enabled":true}))?;
        let started = Instant::now();
        let mut listed = false;
        loop {
            poll(owner)?;
            let seen = poll(friend)?;
            listed |= seen.to_string().contains(&list);
            if listed && seen["people"][0]["device"].is_string() {
                return Ok((seen["room"].clone(), seen["people"][0].clone()));
            }
            ensure!(started.elapsed().as_secs() < 10, "No proof or no list");
            thread::sleep(Duration::from_millis(25));
        }
    };
    let wait = |friend: &Arc<Desk>, what: &str, done: &dyn Fn(&Value) -> bool| -> Result<Value> {
        let started = Instant::now();
        loop {
            poll(owner)?;
            for event in poll(friend)?["events"].as_array().unwrap() {
                if done(event) {
                    return Ok(event.clone());
                }
            }
            ensure!(started.elapsed().as_secs() < 10, "Timed out at {what}");
            thread::sleep(Duration::from_millis(25));
        }
    };
    let rows = |friend: &Arc<Desk>, room: &Value, who: &Value| -> Result<Vec<Value>> {
        friend.dispatch(
            json!({"cmd":"sharing","action":"fetch","room":room,"owner":who["role"],"key":list}),
        )?;
        let page = wait(friend, "page", &|e| e["op"] == "page")?;
        Ok(page["tracks"].as_array().unwrap().clone())
    };
    // The friend drags a row nobody has opened into a playlist and leaves.
    let (room, who) = share(&friend)?;
    let row = rows(&friend, &room, &who)?.remove(0);
    let kept = row["id"].as_str().unwrap().to_owned();
    assert_ne!(kept, home.linked.to_string());
    let label = json!({"title":row["title"],"bpm":"174","from":who["device"]});
    friend.library_request(
        "playlist",
        &json!({"action":"create","name":"Kept","ids":[kept, kept],"labels":{&kept:label}}),
    )?;
    let ids = |desk: &Desk| desk.data.lock().catalog.playlists[0].ids.clone();
    assert_eq!(ids(&friend), [kept.clone(), kept.clone()]);
    owner.sharing.lock().unread.clear();
    drop(friend);

    // Another evening, another room: nobody has looked at the list yet.
    let friend = open()?;
    assert_eq!(ids(&friend), [kept.clone(), kept.clone()]);
    let (room, who) = share(&friend)?;
    assert_eq!(who["device"], label["from"]);
    assert!(owner.lib.lookup(home.linked).is_err());
    friend.dispatch(
        json!({"cmd":"sharing","action":"load","room":room,"owner":who["role"],"id":kept,"side":1}),
    )?;
    let file = home.linked.to_string();
    let opened = wait(&friend, "opened", &|e| e["op"] == "opened")?;
    assert_eq!(
        (&opened["id"], &opened["file"]),
        (&json!(kept), &json!(file))
    );
    let started = Instant::now();
    let deck = || friend.mode.lock().session().unwrap().planned().decks[1];
    while deck().id != home.linked || !deck().ready() {
        poll(owner)?;
        poll(&friend)?;
        ensure!(started.elapsed().as_secs() < 10, "Not loaded");
        thread::sleep(Duration::from_millis(25));
    }
    // The playlist has the file's own name now, with its details, until the
    // file itself is here.
    assert_eq!(ids(&friend), [file.clone(), file.clone()]);
    let labels = &friend.collection()["catalog"]["playlist_references"];
    assert_eq!(labels[&file], label);
    assert!(labels[&kept].is_null());
    // The same row also works by its old name, as in another playlist.
    friend.dispatch(
        json!({"cmd":"sharing","action":"preview","room":room,"owner":who["role"],"id":kept}),
    )?;
    wait(&friend, "sound", &|e| e["op"] == "sound")?;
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
    agree(
        "shared list",
        !desk.shared_tracks("all").contains(&id.to_string()),
    );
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
fn a_room_sees_linked_tracks_nobody_has_opened() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    let copy = linked::add_unread_playlist(&home)?;
    let other = linked::overlap(&home)?;
    let here = |list: &str| -> Vec<String> {
        let rows = desk.shared_tracks(list).into_iter();
        let there = rows.filter(|row| match Id::try_from(row.clone()) {
            Ok(id) => catalogue::song(desk, id).is_some(),
            Err(_) => desk.unread_track(row, Id::default()).is_some(),
        });
        there.collect()
    };
    // In its order, without the private, missing and streaming ones.
    assert_eq!(here("rk-list-3"), ["rb:5", "rb:1", "rb:1"]);
    let own = home.own.to_string();
    let all = here("all");
    assert_eq!(&all[..2], ["rb:5", "rb:1"], "by title");
    assert_eq!((all.len(), &all[3]), (4, &own));
    let shown = json!(desk.unread_track("rb:1", Id([7; 32])));
    assert_eq!(
        (&shown["title"], &shown["artist"], &shown["seconds"]),
        (&json!("linked"), &json!("Lake"), &json!(2.))
    );
    assert_eq!(
        (&shown["marks"]["bpm"], &shown["tagged"]),
        (&json!(174.), &json!(true))
    );
    let folder = home.root.path().file_name().unwrap().to_str().unwrap();
    assert!(!shown.to_string().contains(folder));
    let only = |list: &'static str| move |scope: &str| scope == list;
    assert!(desk.may_ask("rb:1", only("rk-list-3")) && desk.may_ask("rb:1", only("all")));
    assert!(!desk.may_ask("rb:1", only("rk-list-1")) && !desk.may_ask("rb:1", |_| false));
    for hidden in ["rb:2", "rb:3", "rb:4", "rb:9"] {
        assert!(!desk.may_ask(hidden, |_| true), "{hidden}");
        assert!(desk.read_for_room(hidden).is_err(), "{hidden}");
    }

    // Reading reveals that it is a copy of a track marked private meanwhile.
    lock(desk, home.own, true)?;
    assert!(desk.may_ask("rb:5", |_| true));
    let said = desk.original("rb:5").err().unwrap().to_string();
    assert_eq!(said, "That track is private", "for a paired computer too");
    let said = desk.read_for_room("rb:5").unwrap_err().to_string();
    assert_eq!(said, "That track is private");
    assert!(private_everywhere(desk, copy)?);
    // The others become tracks of this library, in the same places. The DJs
    // in the room need not read 18,000 rows again for that.
    let before = catalogue::revision(desk);
    assert_eq!(desk.read_for_room("rb:1")?, home.linked);
    assert_eq!(catalogue::revision(desk), before);
    assert_eq!(desk.read_for_room("rb:1")?, home.linked);
    let linked = home.linked.to_string();
    assert_eq!(here("rk-list-3"), [linked.clone(), linked.clone()]);
    assert!(!private_everywhere(desk, home.linked)?);
    assert_eq!(desk.read_for_room(&all[2])?, other);
    let mut now = here("all");
    now.sort();
    let mut both = [linked, other.to_string()];
    both.sort();
    assert_eq!(now, both);
    Ok(())
}

#[test]
fn a_track_that_may_be_a_private_copy_stays_here() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    let file = |name: &str| home.root.path().join(name);
    // Nothing has heard the private track yet, and its drive is away.
    lock(desk, home.own, true)?;
    fs::rename(file("own.wav"), file("away.wav"))?;
    assert!(desk.may_ask("rb:1", |_| true));
    assert!(desk.read_for_room("rb:1").is_err());
    assert!(desk.lib.lookup(home.linked).is_err());
    fs::rename(file("away.wav"), file("own.wav"))?;
    assert_eq!(desk.read_for_room("rb:1")?, home.linked);
    Ok(())
}

#[test]
#[ignore = "timing: run alone in release mode"]
fn eighteen_thousand_unread_tracks_stay_quick() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    large::populate(&home)?;
    large::measure_listing(desk)?;
    let guest = large::connect(&home)?;
    let (owner, linked) = large::measure_transfer(desk, &guest)?;
    large::measure_load(&home, &guest, owner, linked)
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
    assert_eq!(desk.offered().withheld, 2, "own.wav and secret.wav");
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

/// The sharing DJ's tree: own lists by hand, then each linked library with its
/// folders. `Encore` and `Warm up` are private.
fn library_with_folders() -> Result<(tempfile::TempDir, Arc<Desk>)> {
    let root = tempfile::tempdir()?;
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().into(),
        "shared-order".into(),
    )?;
    let list = |key: &str, name: &str, folder: &[&str]| json!({"key":key,"name":name,"folder":folder,"ids":[]});
    let link = |file: &str, lists: Value| {
        json!({"file":file,"stamp":"1","items":{},"missing":0,
            "skipped_refs":0,"lists":lists})
    };
    desk.data.lock().catalog = serde_json::from_value(json!({
        "playlists":[list("mine-z","Zebra",&[]),list("mine-w","Warm up",&[]),list("mine-a","Apple",&[])],
        "linked":link("a.xml",json!([
            list("xml-1","Peak",&["Sets","2026"]),
            list("xml-2","Openers",&["Sets","2026"]),
            list("xml-3","Late",&["Sets"]),
            list("xml-4","Encore",&["Before"]),
            list("xml-5","10 Loose",&[]),
            list("xml-6","2 Loose",&[])])),
        "collections":{
            "traktor":{"link":link("b.nml",json!([list("nml-1","Beta",&["Crates"])])),"ids":{},"volume":null},
            "serato":{"link":link("c.crate",json!([list("ser-1","Gamma",&[])])),"ids":{},"volume":null}},
        "private_lists":["mine-w","xml-4"]
    }))?;
    Ok((root, desk))
}

#[test]
fn another_dj_gets_the_lists_in_the_order_of_the_tree() -> Result<()> {
    let (_root, desk) = library_with_folders()?;
    let mut state = Sharing {
        room_share: true,
        ..Default::default()
    };
    state.refresh(&desk);
    let seen = |state: &Sharing| -> Vec<String> {
        let shown = |i: Item| i.folder.into_iter().chain([i.title]).collect::<Vec<_>>();
        let items = state.items(Actor::Dj(2));
        items.into_iter().map(|i| shown(i).join(" > ")).collect()
    };
    let expected = [
        "All tracks",
        "Zebra",
        "Apple",
        "Rekordbox > Sets > 2026 > Peak",
        "Rekordbox > Sets > 2026 > Openers",
        "Rekordbox > Sets > Late",
        "Rekordbox > 10 Loose",
        "Rekordbox > 2 Loose",
        "Serato > Gamma",
        "Traktor Pro > Crates > Beta",
    ];
    assert_eq!(seen(&state), expected);
    // Nothing tells that a private list, or the folder it is alone in, exists.
    let sent = serde_json::to_string(&state.items(Actor::Dj(2)))?;
    for hidden in ["Warm up", "Encore", "Before"] {
        assert!(!sent.contains(hidden));
    }
    // A live reorder arrives as made.
    desk.data.lock().catalog.playlists.swap(0, 2);
    desk.generation.fetch_add(1, Ordering::Release);
    state.refresh(&desk);
    assert_eq!(seen(&state)[1..3], ["Apple", "Zebra"]);
    // A list hidden from this DJ leaves no gap in the rest.
    state.policy.rules.push(Rule {
        scope: "xml-1".into(),
        audience: "room".into(),
        rights: Rights::default(),
    });
    assert_eq!(seen(&state)[3], expected[4]);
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

#[test]
fn a_long_index_pages_in_order_and_0_7_12_reads_both_ways() -> Result<()> {
    // What 0.7.12 has.
    #[derive(Serialize, Deserialize)]
    struct Old {
        key: String,
        title: String,
        #[serde(flatten)]
        rights: Rights,
    }
    let rights = Rights {
        browse: true,
        ..Default::default()
    };
    // The widest names there are, in the deepest folders.
    let mut left: Vec<Item> = (0..5000)
        .map(|n| Item {
            key: wire_key(&n.to_string()),
            title: format!("{:\"<113}{n}", ""),
            folder: vec!["\u{1F3B5}".repeat(120); if n % 9 == 0 { 16 } else { 2 }],
            rights: rights.clone(),
        })
        .collect();
    let mut read = vec![];
    while !left.is_empty() {
        let rest = first_page(&mut left)?;
        assert!(!left.is_empty() && left.len() <= 40 && left.iter().all(Item::valid));
        let message = serde_json::to_string(&Message::Index {
            revision: u64::MAX,
            offset: read.len(),
            lists: left,
            more: !rest.is_empty(),
        })?;
        assert!(message.len() <= 64 * 1024);
        let old: Value = serde_json::from_str(&message)?;
        let lists: Vec<Old> = serde_json::from_value(old["lists"].clone())?;
        assert!(lists.iter().all(|l| l.rights.browse));
        read.extend(lists.into_iter().map(|l| l.key));
        left = rest;
    }
    assert!((0..5000).all(|n| read[n] == wire_key(&n.to_string())));
    let sent = serde_json::to_string(&Old {
        key: "a".repeat(64),
        title: "Set".into(),
        rights,
    })?;
    let item: Item = serde_json::from_str(&sent)?;
    assert!(item.valid() && item.folder.is_empty());
    // Without folders the message is byte for byte what 0.7.12 sends.
    assert_eq!(serde_json::to_string(&item)?, sent);
    Ok(())
}

/// The saved file of a library as Selecta 0.7.12 leaves it.
fn as_0_7_12(root: &std::path::Path, change: &dyn Fn(&mut Value)) -> Result<()> {
    let book = root.join("collection.json");
    let mut saved: Value = serde_json::from_slice(&fs::read(&book)?)?;
    let catalog = saved["catalog"].as_object_mut().unwrap();
    for later in [
        "private_from",
        "unlocked_tracks",
        "marks_for_older",
        "versions_covered",
        "copies",
        "replaced",
        "apart",
    ] {
        catalog.remove(later);
    }
    change(&mut saved["catalog"]);
    Ok(fs::write(&book, serde_json::to_vec(&saved)?)?)
}

#[test]
fn a_track_unlocked_in_0_7_12_stays_unlocked() -> Result<()> {
    let home = computers::tests::home(2);
    let app = home.root.path().to_owned();
    let root = home.desk.root.clone();
    let music = app.join("Music");
    fs::create_dir(&music)?;
    let inside = music.join("Found.wav");
    let outside = app.join("own.wav");
    fs::copy(app.join("secret.wav"), &inside)?;
    retag(&inside)?;
    let add = |dir: &std::path::Path| home.desk.add_folder(&json!({"path":dir}));
    // Two versions of each file. The mark is on the first.
    let first = [scan(&inside)?.id, home.own];
    add(&music)?;
    let second = [retag(&inside)?, retag(&outside)?];
    add(&music)?;
    add(&app)?;
    drop(home.desk);
    as_0_7_12(&root, &|catalog| {
        catalog["private_tracks"] = json!(first);
        catalog["private_lists"] = json!([]);
        catalog["beatport"]["roots"] = json!([music]);
    })?;
    let open = || Desk::new(root.clone(), app.clone(), "auto-home".into());
    let private = |desk: &Desk| {
        let data = desk.data.lock();
        [first, second].map(|ids| ids.map(|id| data.catalog.protected(id)))
    };
    // The tray says nothing, so it leaves the question open.
    #[cfg(windows)]
    {
        let tray = Desk::open(root.clone(), app.clone(), "auto-home".into(), true)?;
        assert_eq!(private(&tray), [[true, true], [true, true]]);
        tray.save()?;
    }
    let desk = open()?;
    assert_eq!(private(&desk), [[true, true], [false, true]]);
    let told = desk.take_warning();
    let told = told.as_str().unwrap();
    assert!(told.contains("is private again"), "{told}");
    lock(&desk, second[1], false)?;
    // Once only, and a later version of the found file is open too.
    drop(desk);
    let desk = open()?;
    assert_eq!(desk.take_warning(), "");
    assert_eq!(private(&desk), [[true, false], [false, false]]);
    let third = retag(&inside)?;
    desk.add_folder(&json!({"path":music}))?;
    assert!(!private_everywhere(&desk, third)?);
    Ok(())
}

#[test]
fn going_back_to_0_7_12_opens_nothing() -> Result<()> {
    let home = computers::tests::home(2);
    let app = home.root.path().to_owned();
    let root = home.desk.root.clone();
    let mut desk = home.desk;
    lock(&desk, home.own, true)?;
    let path = app.join("own.wav");
    let new = retag(&path)?;
    desk.add_folder(&json!({"path":app}))?;
    let secret = scan(&app.join("secret.wav"))?.id;
    let all = [home.own, new, secret, home.linked];
    let private = |desk: &Desk| {
        let data = desk.data.lock();
        all.map(|id| data.catalog.protected(id))
    };
    // All that 0.7.12 looks at: marks and private playlists.
    let older = || -> Result<[bool; 4]> {
        let saved: Value = serde_json::from_slice(&fs::read(root.join("collection.json"))?)?;
        let catalog = &saved["catalog"];
        let has = |list: &Value, id: &Value| list.as_array().is_some_and(|l| l.contains(id));
        let lists = [&catalog["playlists"], &catalog["linked"]["lists"]];
        Ok(all.map(|id| {
            has(&catalog["private_tracks"], &json!(id))
                || lists
                    .iter()
                    .filter_map(|l| l.as_array())
                    .flatten()
                    .any(|l| {
                        has(&catalog["private_lists"], &l["key"]) && has(&l["ids"], &json!(id))
                    })
        }))
    };
    assert_eq!(private(&desk), [true, true, true, false]);
    assert_eq!(older()?, private(&desk));
    // Here it is still a cover and not a mark: one click opens the file.
    for _ in 0..2 {
        drop(desk);
        desk = Desk::new(root.clone(), app.clone(), "auto-home".into())?;
        assert_eq!(private(&desk), [true, true, true, false]);
        let marks = desk.data.lock().catalog.own_marks();
        assert_eq!(marks, [home.own.to_string()].into());
        desk.save()?;
    }
    lock(&desk, new, false)?;
    assert_eq!(private(&desk), [false, false, true, false]);
    assert_eq!(older()?, private(&desk));
    // 0.7.12 keeps the marks and forgets where they came from.
    lock(&desk, new, true)?;
    let newer = retag(&path)?;
    desk.add_folder(&json!({"path":app}))?;
    drop(desk);
    as_0_7_12(&root, &|_| ())?;
    let desk = Desk::new(root, app, "auto-home".into())?;
    assert!(private_everywhere(&desk, newer)?);
    assert_eq!(desk.take_warning(), "");
    Ok(())
}

#[test]
fn a_track_from_elsewhere_waits_in_a_playlist_and_is_never_shared_on() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    let playlist = |v: Value| desk.library_request("playlist", &v);
    let away = Id([9; 32]);
    let far = "pc:0a:rb:1";
    let label = json!({"title":"Lent","artist":"DJ","bpm":"174","seconds":"301","from":"device"});
    let rows = json!([[home.own, label], [away, label], [far, label]]);
    assert_eq!(
        playlist(json!({"action":"own","rows":rows}))?,
        json!([home.own, null, null])
    );
    // Its drive isn't connected, so the other DJ's copy is the one to load.
    let offline = |on: bool| {
        let unavailable = &mut desk.data.lock().catalog.beatport.unavailable;
        unavailable.clear();
        unavailable.extend(on.then_some(home.own));
    };
    offline(true);
    assert_eq!(
        playlist(json!({"action":"own","rows":rows}))?,
        json!([null, null, null])
    );
    offline(false);
    let made = playlist(
        json!({"action":"create","name":"Mixed","ids":[home.own, away, far],
        "labels":{away.to_string():label, far:label}}),
    )?;
    let key = made["created"].as_str().unwrap();
    let ids = || desk.data.lock().catalog.playlists[0].ids.clone();
    let [own, waits] = [home.own, away].map(|id| id.to_string());
    assert_eq!(ids(), [own.as_str(), &waits, far]);
    // Saved with its details, and only the DJ's own file is offered to others.
    let saved: Value = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
    assert_eq!(saved["catalog"]["playlist_references"][&waits], label);
    assert_eq!(desk.shared_tracks(key), [own.as_str()]);
    assert!(!catalogue::permitted(desk, away, |_| true));
    lock(desk, home.own, true)?;
    assert!(desk.shared_tracks(key).is_empty());
    // A copy from the other computer takes the place of its row.
    let linked = home.linked.to_string();
    desk.row_is(far, home.linked, "device")?;
    assert_eq!(ids(), [own.clone(), waits.clone(), linked.clone()]);
    // Its DJ has read the file behind the other row. It waits under that name,
    // whoever else claims to know better.
    let file = Id([8; 32]);
    desk.row_is(&waits, home.own, "another device")?;
    assert_eq!(ids(), [own.clone(), waits.clone(), linked.clone()]);
    desk.row_is(&waits, file, "device")?;
    assert_eq!(ids(), [own, file.to_string(), linked]);
    let labels = &desk.collection()["catalog"]["playlist_references"];
    assert_eq!(labels[file.to_string()], label);
    assert!(labels[&waits].is_null());
    Ok(())
}
