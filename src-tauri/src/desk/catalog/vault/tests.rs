mod full;
mod queue;
mod website;
use super::*;
use crate::services::{
    NEXT,
    fake::{Fake, song},
};

fn desk(fake: &Fake) -> (tempfile::TempDir, Arc<Desk>) {
    let root = tempfile::tempdir().unwrap();
    NEXT.set(Some(fake.services()));
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "vault-test".into(),
    )
    .unwrap();
    (root, desk)
}
fn add(desk: &Desk, path: &Path, seconds: u32, seed: u32) -> Id {
    song(path, seconds, seed);
    let row = scan(path).unwrap();
    let id = row.id;
    desk.lib.entries.write().insert(id, row);
    id
}
fn ask(desk: &Arc<Desk>, mut v: Value) -> Value {
    v["cmd"] = json!("selecta_vault");
    desk.dispatch(v).unwrap()
}
fn steps(v: &Value) -> Vec<&str> {
    v["transfers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["step"].as_str().unwrap())
        .collect()
}
fn until(what: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !what() {
        assert!(Instant::now() < end, "nothing happened");
        thread::sleep(Duration::from_millis(5));
    }
}

fn hold(desk: &Arc<Desk>, paused: bool) {
    let member = desk.services.selecta_member().unwrap();
    ask(
        desk,
        json!({"op":"hold_sync","member":member,"paused":paused}),
    );
}
fn resume(desk: &Arc<Desk>) -> Value {
    let member = desk.services.selecta_member().unwrap();
    hold(desk, false);
    ask(desk, json!({"op":"continue_sync","member":member}))
}

#[test]
fn sync_pause_yields_a_transfer_without_losing_its_queue() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let first = add(&one, &home.path().join("First.wav"), 1, 101);
    let long = add(&one, &home.path().join("Long.wav"), 12, 102);
    let last = add(&one, &home.path().join("Last.wav"), 1, 103);
    let playing = |on: bool| {
        let mode = one.mode.lock();
        let mut live = mode.session().unwrap().live.lock();
        let deck = &mut live.mix.board.decks[0];
        deck.length = if on { usize::MAX >> 16 } else { 0 };
        deck.playing = on;
    };
    playing(true);
    let working = one.clone();
    let job = thread::spawn(move || {
        ask(
            &working,
            json!({"op":"keep","sync":true,"ids":[first,long,last]}),
        )
    });
    until(|| {
        ask(&one, json!({"op":"status"}))["transfers"][1]["done"]
            .as_u64()
            .is_some_and(|n| n > 0)
    });
    hold(&one, true);
    until(|| job.is_finished());
    let yielded = job.join().unwrap();
    assert_eq!(steps(&yielded), ["done", "waiting", "waiting"]);
    assert_eq!(yielded["running"], false);
    assert_eq!(yielded["held"], true);
    assert_eq!(yielded["transfers"][1]["done"], 0);
    assert!(one.account_work.try_write().is_some());
    assert_eq!(fake.held.lock().entries.len(), 1);
    playing(false);
    let finished = resume(&one);
    assert_eq!(steps(&finished), ["done"; 3]);
    assert_eq!(finished["held"], false);
    assert_eq!(fake.held.lock().entries.len(), 3);

    // An explicit load is still allowed. Another paused download keeps
    // its partial file and its position when a foreground load joins.
    let (_away, two) = desk(&fake);
    let shelf = ask(&two, json!({"op":"list"}));
    let key = |id: Id| {
        shelf["folders"][0]["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == json!(id))
            .unwrap()["entry"]
            .clone()
    };
    let entries = [key(long), key(last), key(first)];
    fake.held.lock().slow = 30;
    let working = two.clone();
    let job =
        thread::spawn(move || ask(&working, json!({"op":"get","sync":true,"entries":entries})));
    until(|| {
        ask(&two, json!({"op":"status"}))["transfers"][0]["done"]
            .as_u64()
            .is_some_and(|n| n > 0)
    });
    hold(&two, true);
    until(|| job.is_finished());
    let yielded = job.join().unwrap();
    assert_eq!(steps(&yielded), ["waiting"; 3]);
    let retained = two.vault.lock().list[0].partial.bytes();
    assert!(retained > 0);
    fake.held.lock().slow = 0;
    let owner = two.services.selecta_member().unwrap();
    ask(
        &two,
        json!({"op":"fetch","member":owner,"id":last,"entry":key(last)}),
    );
    assert!(two.has(last) && !two.has(first) && !two.has(long));
    assert_eq!(two.vault.lock().list[1].partial.bytes(), retained);
    assert_eq!(steps(&resume(&two)), ["done"; 3]);
    assert!(two.has(first) && two.has(long));
}

#[test]
fn sync_pause_releases_offline_retries_and_respects_stop_and_sign_out() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let id = add(&one, &home.path().join("Audio.wav"), 1, 107);
    let owner = one.services.selecta_member().unwrap();
    let plan = json!({"op":"plan","member":owner,"edit":{"uploads":[id],"paused":true}});
    let saved = ask(&one, plan);
    fake.held.lock().down = true;
    let working = one.clone();
    let job = thread::spawn(move || ask(&working, json!({"op":"keep","sync":true,"ids":[id]})));
    until(|| {
        ask(&one, json!({"op":"status"}))["transfers"][0]["note"]
            .as_str()
            .is_some_and(|n| n.contains("Can’t reach Selecta"))
    });
    hold(&one, true);
    until(|| job.is_finished());
    assert_eq!(steps(&job.join().unwrap()), ["waiting"]);
    assert!(one.account_work.try_write().is_some());
    ask(&one, json!({"op":"stop"}));
    fake.held.lock().down = false;
    assert_eq!(steps(&resume(&one)), ["stopped"]);
    assert_eq!(ask(&one, json!({"op":"plan","member":owner})), saved);
    assert!(fake.held.lock().entries.is_empty());
    fake.held.lock().shared = vec!["folder-own"];
    let failed = ask(&one, json!({"op":"keep","sync":true,"ids":[id]}));
    assert_eq!(steps(&failed), ["failed"]);
    fake.held.lock().shared.clear();
    hold(&one, true);
    assert_eq!(steps(&resume(&one)), ["failed"]);
    assert!(one.account_work.try_write().is_some());
    hold(&one, true);
    let queued = ask(&one, json!({"op":"keep","sync":true,"ids":[id]}));
    assert_eq!(steps(&queued), ["waiting"]);
    one.dispatch(json!({"cmd":"selecta","op":"disconnect"}))
        .unwrap();
    assert!(!one.vault.lock().sync_paused);
    assert!(one.vault.lock().list.is_empty());
    assert!(
        one.dispatch(json!({"cmd":"selecta_vault","op":"continue_sync","member":owner}))
            .is_err()
    );
    assert!(fake.held.lock().entries.is_empty());
}

#[test]
fn vault_transfers_preserve_the_recording_reserve_even_for_an_idle_deck() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let id = add(&one, &home.path().join("fixture.wav"), 1, 1);
    let path = one.root.join("Selecta");
    one.recordings.place(&path, 1 << 30);
    let upload = ask(&one, json!({"op":"keep","ids":[id]}));
    assert_eq!(steps(&upload), ["failed"]);
    assert!(
        upload["transfers"][0]["note"]
            .as_str()
            .unwrap()
            .contains("recording")
    );
    assert!(fake.held.lock().log.is_empty());
    one.recordings.place(&path, 4u64 << 30);
    assert_eq!(steps(&ask(&one, json!({"op":"retry"}))), ["done"]);
    let (_other, two) = desk(&fake);
    let listing = ask(&two, json!({"op":"list"}));
    let entry = &listing["folders"][0]["entries"][0]["entry"];
    two.recordings.place(&two.root.join("Selecta"), 1 << 30);
    let download = ask(&two, json!({"op":"get","entries":[entry]}));
    assert_eq!(steps(&download), ["failed"]);
    assert!(!two.has(id));
}

#[test]
fn friend_sharing_rechecks_exact_entries_and_inherited_locks_before_each_page() -> Result<()> {
    let fake = Fake::start();
    let (home, desk) = desk(&fake);
    let a = add(&desk, &home.path().join("example.wav"), 1, 12);
    let b = add(&desk, &home.path().join("second.wav"), 1, 13);
    let owner = desk.services.selecta_member().unwrap();
    let request = |tracks: Value| json!({"member":owner, "args":{"tracks":tracks}});
    ask(&desk, json!({"op":"keep","ids":[a]}));
    ask(&desk, json!({"op":"keep","ids":[b],"alone":true}));
    let list = ask(&desk, json!({"op":"list"}));
    let copy = |n: usize, id: Id| json!({"fileSha":id, "entryId":list["folders"][n]["entries"][0]["entry"]});
    let normal = request(json!([copy(0, a)]));
    desk.check_friend_page(&normal)?;
    let rejected = |row: Value| assert!(desk.check_friend_page(&request(json!([row]))).is_err());
    rejected(copy(0, b));
    rejected(copy(1, b));
    assert!(
        desk.check_friend_page(&request(json!(vec![copy(0, a); 49])))
            .is_err()
    );
    let mut switched = normal.clone();
    switched["member"] = json!("other");
    assert!(desk.check_friend_page(&switched).is_err());
    desk.data
        .lock()
        .catalog
        .private_from
        .insert(a.to_string(), b.to_string());
    rejected(copy(0, a));
    desk.check_friend_page(&request(json!([])))?;
    desk.data.lock().catalog.private_from.clear();
    desk.lib.entries.write().remove(&a);
    rejected(copy(0, a));
    Ok(())
}

#[test]
fn vault_sync_is_opt_in_account_scoped_and_survives_restart() -> Result<()> {
    let fake = Fake::start();
    let (home, desk) = desk(&fake);
    let member = desk.services.selecta_member().unwrap();
    let id = add(&desk, &home.path().join("fixture.wav"), 1, 4);
    let read = || json!({"op":"plan","member":member});
    let empty = ask(&desk, read());
    assert_eq!(empty["whole"], false);
    let mut write = read();
    write["edit"] = json!({"whole":true,"uploads":[id,id],"downloads":["entry"],"playlists":["mine-3","mine-2","mine-2"]});
    let saved = ask(&desk, write.clone());
    assert_eq!(saved["uploads"], json!([id]));
    assert_eq!(saved["playlists"], json!(["mine-2", "mine-3"]));
    assert_eq!(saved["downloads"], json!(["entry"]));
    assert_eq!(saved["whole"], true);
    write["edit"] = json!({"paused":true});
    ask(&desk, write.clone());
    assert!(
        desk.dispatch(json!({"cmd":"selecta_vault","op":"plan","edit":{"whole":true}}))
            .is_err()
    );
    assert!(
        desk.dispatch(
            json!({"cmd":"selecta_vault","op":"plan","member":"different","edit":{"paused":false}})
        )
        .is_err()
    );
    assert!(desk.dispatch(json!({"cmd":"selecta_vault","op":"plan","member":member,"edit":{"whole":false,"uploads":["bad"]}})).is_err());
    drop(desk);
    NEXT.set(Some(fake.services()));
    let desk = Desk::new(
        home.path().join("Data"),
        home.path().to_owned(),
        "vault-test".into(),
    )?;
    let resumed = ask(&desk, read());
    assert_eq!(resumed["paused"], true);
    assert_eq!(resumed["whole"], true);
    assert_eq!(resumed["uploads"], json!([id]));
    write["edit"] = json!({"whole":false,"paused":false,"uploaded":[id],"downloaded":["entry"],"unfollow":["mine-2","mine-3"]});
    assert_eq!(ask(&desk, write), empty);
    assert!(
        fake.held.lock().log.is_empty(),
        "changing the sync plan alone never transfers a file"
    );
    Ok(())
}

#[test]
fn vault_queue_coalesces_repeats_even_across_selections() {
    let fake = Fake::start();
    let (home, desk) = desk(&fake);
    let id = add(&desk, &home.path().join("fixture.wav"), 1, 2);
    desk.vault.lock().running = true;
    for _ in 0..2 {
        ask(&desk, json!({"op":"keep","ids":[id,id]}));
    }
    assert_eq!(steps(&ask(&desk, json!({"op":"status"}))), ["waiting"]);
    assert!(fake.held.lock().log.is_empty());
}

#[test]
fn a_playlist_goes_up_without_its_private_track_and_arrives_with_cues() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let a = add(&one, &home.path().join("Ana - Rain.wav"), 3, 1);
    let b = add(&one, &home.path().join("Ben - Fog.wav"), 1, 2);
    let c = add(&one, &home.path().join("Own - Demo.wav"), 1, 3);
    one.data.lock().catalog.private_tracks.insert(c.to_string());
    // Opening the panel or looking at a selection sends nothing.
    let ids = json!([a, b, a, c, Id([9; 32])]);
    let review = ask(&one, json!({"op":"review","ids":ids}));
    assert_eq!(review["ready"].as_array().unwrap().len(), 2);
    let reasons: Vec<_> = review["skipped"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["reason"].as_str().unwrap())
        .collect();
    assert_eq!(reasons, ["private", "missing"]);
    assert!(
        fake.held
            .lock()
            .log
            .iter()
            .all(|(path, ..)| path == "/api/vault/list")
    );
    let state = ask(&one, json!({"op":"keep","ids":[a, b, c]}));
    assert_eq!(steps(&state), ["done", "done"]);
    assert_eq!(state["running"], false);
    let view = one.collection();
    let marks = view["catalog"]["selecta_vault"].as_array().unwrap();
    assert!(marks.len() == 2 && !marks.contains(&json!(c)));
    // The marks were saved with the library.
    let saved: Value =
        serde_json::from_slice(&fs::read(one.root.join("collection.json")).unwrap()).unwrap();
    assert_eq!(saved["catalog"]["selecta_vault"], json!(marks));
    // A playlist can name them there from now on.
    let known = saved["catalog"]["selecta_files"].as_object().unwrap();
    assert!(known.len() == 2 && known.contains_key(&a.to_string()));
    // Again: nothing is sent twice. The private one goes only by itself.
    let review = ask(&one, json!({"op":"review","ids":[a, b]}));
    assert_eq!(review["ready"], json!([]));
    assert!(
        one.vault_request(&json!({"op":"keep","ids":[a, c],"alone":true}))
            .is_err()
    );
    assert_eq!(
        steps(&ask(&one, json!({"op":"keep","ids":[c],"alone":true}))),
        ["done"]
    );
    assert_eq!(fake.held.lock().entries.len(), 3);
    // Sharing the folder of everything else can't share the private track.
    let folders: Vec<_> = (fake.held.lock().log.iter())
        .filter(|(_, _, body)| body["operation"] == "ensureFolder")
        .map(|(_, _, body)| body["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(folders, ["Selecta", "Selecta", "Selecta private"]);

    fake.held.lock().detail = json!({
        "grids":[{"contributorId":"other","markers":[
            {"positionMs":10,"bpm":174,"beatsPerBar":4,"isDownbeat":false},
            {"positionMs":250,"bpm":174,"beatsPerBar":4,"isDownbeat":true}]}],
        "cueSets":[{"contributorId":"me","items":[
            {"kind":"hotcue","positionMs":500,"slot":2,"label":"Drop"},
            {"kind":"loop","positionMs":1000,"endMs":1500},
            {"kind":"hotcue","positionMs":700,"slot":2}]}],
    });
    let (_travel, two) = desk(&fake);
    let shelf = ask(&two, json!({"op":"list"}));
    assert_eq!(shelf["folders"][0]["name"], "Selecta");
    assert_eq!(shelf["folders"][2]["owner"], "Ana");
    let mut rows = shelf["folders"][0]["entries"].as_array().unwrap().iter();
    let entry = rows.find(|row| row["id"] == json!(a)).unwrap();
    assert_eq!(entry["here"], false);
    let state = ask(&two, json!({"op":"get","entries":[entry["entry"]]}));
    assert_eq!(steps(&state), ["done"]);
    let row = two.lib.lookup(a).unwrap();
    assert_eq!(
        fs::read(&row.path).unwrap(),
        fs::read(home.path().join("Ana - Rain.wav")).unwrap()
    );
    assert_eq!((row.artist.as_str(), row.title.as_str()), ("Ana", "Rain"));
    assert_eq!(
        (row.marks.bpm, row.marks.grid, row.has_grid),
        (174., 12000., true)
    );
    let data = two.data.lock();
    // It wasn't private there, and a private one stays private.
    assert!(!data.catalog.protected(a));
    let notes = &data.catalog.local[&a];
    assert_eq!(notes.cues.len(), 2);
    assert_eq!((notes.cues[0].slot, notes.cues[0].at), (Some(2), 24000));
    assert_eq!(notes.cues[1].end, Some(72000));
    assert!(notes.keeps(shared::Field::Grid));
    drop(data);
    let hidden = &shelf["folders"][1]["entries"][0];
    let owner = two.services.selecta_member().unwrap();
    let mut pick =
        json!({"cmd":"selecta_vault","op":"fetch","member":owner,"id":a,"entry":hidden["entry"]});
    assert!(two.dispatch(pick.clone()).is_err());
    pick["id"] = json!(c);
    let local = two.dispatch(pick).unwrap();
    assert_eq!(local, json!({"id":c,"private":true}));
    assert!(two.data.lock().catalog.protected(c));
    // Another member's cues are left alone.
    let other = json!({"grid":null,"cues":null});
    assert!(adopt(&mut row.clone(), &other).cues.is_empty());

    // Signing out forgets whose vault this was.
    two.dispatch(json!({"cmd":"selecta","op":"disconnect"}))
        .unwrap();
    assert!(two.collection()["catalog"].get("selecta_vault").is_none());
}
#[test]
fn locking_a_track_during_a_vault_upload_prevents_publication() {
    for part in [None, Some(1 << 20)] {
        let fake = Fake::start();
        let (home, one) = desk(&fake);
        let id = add(&one, &home.path().join("Audio.wav"), 12, 1);
        {
            let mut held = fake.held.lock();
            (held.slow, held.part) = (24, part);
        }
        let working = one.clone();
        let job = thread::spawn(move || ask(&working, json!({"op":"keep","ids":[id]})));
        until(|| {
            ask(&one, json!({"op":"status"}))["transfers"][0]["done"]
                .as_u64()
                .is_some_and(|n| n > 0)
        });
        one.library_request("privacy", &json!({"id":id,"private":true}))
            .unwrap();
        let state = job.join().unwrap();
        assert_eq!(steps(&state), ["failed"]);
        assert_eq!(state["transfers"][0]["note"], STAYS);
        assert!(fake.held.lock().entries.is_empty());
        assert!(fake.held.lock().objects.is_empty());
    }
}

#[test]
fn vault_keeps_moving_during_playback_and_in_a_room_even_after_a_stop() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let a = add(&one, &home.path().join("One.wav"), 12, 1);
    let b = add(&one, &home.path().join("Two.wav"), 1, 2);
    ask(&one, json!({"op":"review","ids":[a]}));
    fake.held.lock().slow = 40;
    let play = |on: bool| {
        let mode = one.mode.lock();
        let mut live = mode.session().unwrap().live.lock();
        let deck = &mut live.mix.board.decks[0];
        deck.length = if on { usize::MAX >> 16 } else { 0 };
        deck.playing = on;
    };
    play(true);
    let working = one.clone();
    let job = thread::spawn(move || ask(&working, json!({"op":"keep","ids":[a, b]})));
    let status = || ask(&one, json!({"op":"status"}));
    until(|| {
        status()["transfers"][0]["done"]
            .as_u64()
            .is_some_and(|n| n > 0)
    });
    assert_eq!(status()["background"], true);
    let first = status()["transfers"][0]["done"].as_u64().unwrap();
    until(|| status()["transfers"][0]["done"].as_u64().unwrap() > first);
    assert!(fake.held.lock().entries.is_empty());
    let room = |role| {
        let mode = one.mode.lock();
        mode.session().unwrap().status.lock().role = role;
    };
    room(Actor::Host);
    assert!(!one.quiet());
    // Stop mid-file. Neither the room nor the playing deck has to stop.
    ask(&one, json!({"op":"stop"}));
    let state = job.join().unwrap();
    assert_eq!(steps(&state), ["stopped", "stopped"]);
    assert!(fake.held.lock().objects.is_empty());
    fake.held.lock().slow = 0;
    let state = ask(&one, json!({"op":"retry"}));
    assert_eq!(steps(&state), ["done", "done"]);
    assert_eq!(state["background"], false);
    assert_eq!(fake.held.lock().objects.len(), 2);
    play(false);
    assert!(!one.quiet());
    room(Actor::Solo);
}
#[test]
fn a_track_whose_file_is_gone_comes_back_and_keeps_its_own_details() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let path = home.path().join("Ana - Rain.wav");
    let a = add(&one, &path, 1, 1);
    ask(&one, json!({"op":"keep","ids":[a]}));
    if let Some(row) = one.lib.entries.write().get_mut(&a) {
        row.title = "My name for it".into();
        row.marks.bpm = 171.;
    }
    fs::rename(&path, home.path().join("unplugged")).unwrap();
    let shelf = ask(&one, json!({"op":"list"}));
    let entry = &shelf["folders"][0]["entries"][0];
    assert_eq!(entry["here"], false);
    let get = json!({"op":"get","entries":[entry["entry"]]});
    assert_eq!(steps(&ask(&one, get.clone())), ["done"]);
    let row = one.lib.lookup(a).unwrap();
    assert!(row.path.is_file() && row.path != path);
    assert_eq!(
        (row.title.as_str(), row.marks.bpm),
        ("My name for it", 171.)
    );
    // It was not private before, and getting it back doesn't change that.
    let data = one.data.lock();
    assert!(!data.catalog.protected(a) && !data.catalog.local.contains_key(&a));
    drop(data);
    let state = ask(&one, get);
    assert_eq!(state["transfers"][0]["note"], "Already on this computer");
}
#[test]
fn a_lost_connection_holds_the_queue_until_it_is_back() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let ids: Vec<_> = (0..2)
        .map(|n| add(&one, &home.path().join(format!("{n}.wav")), 1, n))
        .collect();
    fake.held.lock().down = true;
    let working = one.clone();
    let job = thread::spawn(move || ask(&working, json!({"op":"keep","ids":ids})));
    let status = || ask(&one, json!({"op":"status"}));
    until(|| {
        status()["transfers"][0]["note"]
            .as_str()
            .is_some_and(|n| n.contains("Can’t reach Selecta"))
    });
    assert_eq!(steps(&status()), ["working"; 2]);
    fake.held.lock().down = false;
    let state = job.join().unwrap();
    assert_eq!(steps(&state), ["done", "done"]);
    assert_eq!(state["transfers"][0]["note"], "");
}
#[test]
fn one_dropped_connection_does_not_fail_a_file() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let id = add(&one, &home.path().join("Long.wav"), 20, 1);
    fake.held.lock().cut = Some(1_000_000);
    let state = ask(&one, json!({"op":"keep","ids":[id]}));
    assert_eq!(steps(&state), ["done"], "{state}");
    let (_away, two) = desk(&fake);
    let shelf = ask(&two, json!({"op":"list"}));
    let entry = &shelf["folders"][0]["entries"][0]["entry"];
    fake.held.lock().cut = Some(1_000_000);
    let state = ask(&two, json!({"op":"get","entries":[entry]}));
    assert_eq!(steps(&state), ["done"], "{state}");
}
#[test]
fn a_shared_folder_is_refused_once_for_the_whole_queue() {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let ids: Vec<_> = (0..9)
        .map(|n| add(&one, &home.path().join(format!("{n}.wav")), 1, n))
        .collect();
    fake.held.lock().shared = vec!["folder-own"];
    let state = ask(&one, json!({"op":"keep","ids":ids}));
    assert_eq!(steps(&state), ["failed"; 9]);
    let starts = |fake: &Fake| {
        let held = fake.held.lock();
        let starts = held.log.iter().filter(|r| r.2["operation"] == "start");
        starts.count()
    };
    // Only those that were already on their way.
    assert!((1..=WORKERS).contains(&starts(&fake)));
    fake.held.lock().shared.clear();
    assert_eq!(steps(&ask(&one, json!({"op":"retry"}))), ["done"; 9]);
}

#[test]
fn an_unfinished_transfer_cannot_switch_to_another_account() {
    let fake = Fake::start();
    let (home, desk) = desk(&fake);
    let id = add(&desk, &home.path().join("Tone.wav"), 1, 17);
    let wrong =
        desk.dispatch(json!({"cmd":"selecta_vault","op":"keep","ids":[id],"member":"other"}));
    assert!(wrong.is_err());
    assert!(fake.held.lock().log.is_empty());
    let guard = desk.account_work.read();
    let switch = desk.dispatch(json!({"cmd":"selecta","op":"sign_in"}));
    assert!(switch.unwrap_err().to_string().contains("finishing"));
    drop(guard);
    let state = ask(&desk, json!({"op":"keep","ids":[id,id]}));
    assert_eq!(steps(&state), ["done"]);
    assert!(
        desk.collection()["catalog"]["selecta_files"]
            .get(id.to_string())
            .is_some()
    );
    desk.dispatch(json!({"cmd":"selecta","op":"disconnect"}))
        .unwrap();
    let catalog = &desk.collection()["catalog"];
    assert!(catalog.get("selecta_vault").is_none());
    assert!(catalog.get("selecta_files").is_none());
    assert!(desk.vault.lock().shelf.is_empty());
    assert!(desk.vault.lock().list.is_empty());
    assert!(desk.lib.lookup(id).is_ok());
}

#[test]
fn an_update_waits_only_for_an_upload_that_would_be_lost() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = Desk::open(
        root.path().join("Data"),
        root.path().into(),
        "auto-vault-guard".into(),
        true,
    )?;
    let update = crate::updates::Restart::Idle;
    for alone in [false, true] {
        {
            let mut q = desk.vault.lock();
            q.list.clear();
            let id = Id([7; 32]);
            q.add("Tone.wav".into(), 1, What::Keep { id, alone }, false);
        }
        assert!(desk.check_profile_switch().is_err());
        assert_eq!(desk.restart_mode(Some(&update)).is_err(), alone);
        desk.vault.lock().stop();
        desk.restart_mode(Some(&update)).map(drop)?;
    }
    Ok(())
}

#[test]
fn a_failed_save_at_sign_out_cannot_reveal_file_ids_to_the_next_member() -> Result<()> {
    let fake = Fake::start();
    let root = tempfile::tempdir()?;
    let data = root.path().join("Data");
    let open = |member: &str| {
        NEXT.set(Some(fake.member(member)));
        Desk::open(data.clone(), root.path().into(), "vault-test".into(), true)
    };
    let original = open("me")?;
    let id = add(&original, &root.path().join("Tone.wav"), 1, 23);
    assert_eq!(
        steps(&ask(&original, json!({"op":"keep","ids":[id]}))),
        ["done"]
    );
    let file = id.to_string();
    let catalog = &original.collection()["catalog"];
    assert!(catalog["selecta_files"][&file].is_string());
    assert_eq!(catalog["selecta_vault"], json!([id]));
    assert!(catalog["selecta_owner"].is_null());

    // Block the library save. The old file must still be safe to open under
    // a different local sign-in, even if the app closes before a retry.
    let blocked = data.join("collection.tmp");
    fs::create_dir(&blocked)?;
    original.dispatch(json!({"cmd":"selecta","op":"disconnect"}))?;
    {
        let data = original.data.lock();
        assert!(data.catalog.selecta_files.is_empty());
        assert!(data.catalog.selecta_vault.is_empty());
    }
    drop(original);
    fs::remove_dir(&blocked)?;
    let saved: Value = serde_json::from_slice(&fs::read(data.join("collection.json"))?)?;
    assert!(saved["catalog"]["selecta_files"][&file].is_string());

    let other = open("other")?;
    let opened = &other.collection()["catalog"];
    assert!(opened["selecta_files"].is_null() && opened["selecta_vault"].is_null());
    assert!(other.lib.lookup(id).is_ok());
    let second = add(&other, &root.path().join("New.wav"), 1, 24);
    other.dispatch(
        json!({"cmd":"selecta_apply", "name":"New", "source":"other","revision":1,
        "ids":[second],"rows":[["new",second]],"files":{(second.to_string()):"next"}}),
    )?;
    let updated = &other.collection()["catalog"];
    assert_eq!(
        updated["selecta_files"],
        json!({(second.to_string()):"next"})
    );
    assert!(updated["selecta_vault"].is_null());
    assert!(updated["selecta_owner"].is_null());
    Ok(())
}

/// Reasons named beside a queue, in its order.
fn left_out(v: &Value) -> Vec<(&str, &str)> {
    (v["skipped"].as_array().unwrap().iter())
        .map(|s| {
            (
                s["reason"].as_str().unwrap(),
                s["note"].as_str().unwrap_or(""),
            )
        })
        .collect()
}
#[test]
fn a_long_recording_stays_out_of_sync_until_somebody_chooses_it() -> Result<()> {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let member = one.services.selecta_member().unwrap();
    let [set, mix, short] =
        [1, 2, 3].map(|n| add(&one, &home.path().join(format!("{n}.wav")), 1, n));
    let private = add(&one, &home.path().join("4.wav"), 1, 4);
    one.data
        .lock()
        .catalog
        .private_tracks
        .insert(private.to_string());
    for (id, seconds) in [(set, "1200.5"), (mix, "7200"), (short, "1200")] {
        let mut entries = one.lib.entries.write();
        let row = entries.get_mut(&id).unwrap();
        row.meta.insert("TotalTime".into(), seconds.into());
    }
    // Saved by a version that didn't have this choice.
    let old = json!({(member.clone()):{"whole":true,"paused":false,"uploads":[mix],
        "downloads":[],"playlists":[]}});
    fs::create_dir_all(one.root.join("Selecta"))?;
    fs::write(one.root.join("Selecta/VaultSync.json"), old.to_string())?;
    let plan = json!({"op":"plan","member":member});
    assert_eq!(ask(&one, plan.clone())["long"], false);
    let review = |sync: bool| {
        let v = ask(&one, json!({"op":"review","sync":sync,"ids":[set]}));
        v["skipped"].as_array().unwrap().len()
    };
    assert_eq!((review(false), review(true)), (0, 1));
    // One was picked by hand before.
    let ids = [set, mix, short, private];
    let state = ask(&one, json!({"op":"keep","sync":true,"ids":ids}));
    assert_eq!(steps(&state), ["done"; 2]);
    assert_eq!(state["transfers"][0]["key"], json!(mix));
    assert_eq!(left_out(&state), [("long", "")]);
    let mut on = plan;
    on["edit"] = json!({"long":true});
    assert_eq!(ask(&one, on)["long"], true);
    let state = ask(&one, json!({"op":"keep","sync":true,"ids":ids}));
    assert_eq!(steps(&state), ["done"]);
    assert_eq!(left_out(&state), []);
    Ok(())
}
#[test]
fn sync_does_not_send_a_refused_file_again_and_again() -> Result<()> {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    let [good, gone] = [1, 2].map(|n| add(&one, &home.path().join(format!("{n}.wav")), 1, n));
    // No WAV file at all, whatever its name says.
    let path = home.path().join("odd.wav");
    fs::write(&path, [7; 4000])?;
    let odd = Id(<sha2::Sha256 as sha2::Digest>::digest([7; 4000]).into());
    let row = Entry {
        id: odd,
        path,
        ..one.lib.lookup(good)?
    };
    one.lib.entries.write().insert(odd, row);
    fake.held.lock().taken_down = Some(gone.to_string());
    let sync = json!({"op":"keep","sync":true,"ids":[odd, gone, good]});
    assert_eq!(
        steps(&ask(&one, sync.clone())),
        ["failed", "failed", "done"]
    );
    let state = ask(&one, sync.clone());
    assert_eq!(steps(&state), [] as [&str; 0]);
    assert_eq!(
        left_out(&state),
        [
            ("refused", "Selecta can add WAV, AIFF, FLAC and MP3 files"),
            ("refused", "Selecta can’t store this recording.")
        ]
    );
    // The window saves a person's own choice, then syncs. It goes once.
    let member = one.services.selecta_member().unwrap();
    ask(
        &one,
        json!({"op":"plan","member":member,"edit":{"uploads":[odd]}}),
    );
    let again = json!({"op":"keep","sync":true,"ids":[odd]});
    assert_eq!(steps(&ask(&one, again.clone())), ["failed"]);
    assert_eq!(steps(&ask(&one, again)), [] as [&str; 0]);
    // A person's own choice always goes, and Try again forgets.
    assert_eq!(
        steps(&ask(&one, json!({"op":"keep","ids":[odd]}))),
        ["failed"]
    );
    fake.held.lock().taken_down = None;
    ask(&one, json!({"op":"retry"}));
    assert_eq!(
        steps(&ask(&one, json!({"op":"keep","sync":true,"ids":[gone]}))),
        ["done"]
    );
    // A drive that is away says nothing about its files.
    fs::rename(home.path().join("odd.wav"), home.path().join("away"))?;
    let state = ask(&one, json!({"op":"keep","sync":true,"ids":[odd]}));
    assert_eq!(left_out(&state), [("missing", "")]);
    Ok(())
}

#[test]
fn stop_pause_and_a_restart_keep_the_parts_that_arrived() -> Result<()> {
    let fake = Fake::start();
    let (home, one) = desk(&fake);
    // Seven parts.
    let id = add(&one, &home.path().join("Set.wav"), 34, 31);
    fake.held.lock().part = Some(1 << 20);
    let keep = json!({"op":"keep","sync":true,"ids":[id]});
    let parts = || fake.held.lock().objects.len();
    // End it in the middle of the next part.
    let interrupt = |desk: &Arc<Desk>, request: &Value, end: &dyn Fn()| {
        let before = parts();
        fake.held.lock().slow = 8;
        let (working, request) = (desk.clone(), request.clone());
        let job = thread::spawn(move || ask(&working, request));
        until(|| parts() > before);
        end();
        let state = job.join().unwrap();
        fake.held.lock().slow = 0;
        assert!((before + 1..7).contains(&parts()));
        steps(&state)[0].to_owned()
    };
    let stop = || drop(ask(&one, json!({"op":"stop"})));
    assert_eq!(interrupt(&one, &keep, &stop), "stopped");
    let pause = || hold(&one, true);
    assert_eq!(interrupt(&one, &json!({"op":"retry"}), &pause), "waiting");
    // Another copy of the app, with the same library.
    let (_new, two) = desk(&fake);
    let row = one.lib.lookup(id)?;
    two.lib.entries.write().insert(id, row);
    assert_eq!(steps(&ask(&two, keep.clone())), ["done"]);
    let held = fake.held.lock();
    let posts = held.log.iter().filter(|r| r.0 == "/api/storage/upload");
    // Two were cut off, and each part arrived once.
    assert!(posts.count() <= 7 + 2 && held.objects.len() == 7);
    assert!(!held.log.iter().any(|r| r.2["operation"] == "discard"));
    let file = held.entries[0]["fileId"].clone();
    drop(held);
    // The answer named the website's file. Nobody had to list the Vault.
    let catalog = &two.collection()["catalog"];
    assert_eq!(catalog["selecta_files"][id.to_string()], file);
    assert!(
        !fake
            .held
            .lock()
            .log
            .iter()
            .any(|r| r.0 == "/api/vault/list")
    );
    Ok(())
}
