mod playlist_sync;
use super::super::tests::{folder_check_playback, original};
use super::*;
use std::time::{Duration, Instant};
fn fresh() -> Result<(tempfile::TempDir, Arc<Desk>)> {
    let dir = tempfile::tempdir_in(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("work"),
    )?;
    let root = dir.path().join("Lab");
    fs::create_dir_all(root.join("Imports"))?;
    let folder = root.join("Fixtures/Beatport");
    fs::create_dir_all(&folder)?;
    let doc = json!({"schema":1,"folders":0,"skipped_refs":0,"items":{
        "rb:1":{"fields":{"Name":"Bright","BeatportID":"100001","Artist":"River","TotalTime":"2"},"issue":"No local file"},
        "rb:2":{"fields":{"Name":"Bright","BeatportID":"100002","Artist":"River","TotalTime":"2"},"issue":"No local file"},
        "rb:3":{"fields":{"Name":"Bright","Artist":"River"},"issue":"Different provider"}
    },"lists":[{"key":"rk-list-1","name":"Overlap","folder":[],"ids":["rb:1","rb:2","rb:1","rb:3"]}]});
    fs::write(root.join("Imports/master.db"), serde_json::to_vec(&doc)?)?;
    let mut tracks = vec![];
    for n in 100001..=100008 {
        let info = json!({"name":"Bright","artists":[{"name":"River"}],"mix_name":"Original Mix","length_ms":if n==100006{40000}else{2000},"id":if n==100003{100001}else{n},"bpm":174,"key":{"camelot_number":1,"camelot_letter":"A"}});
        tracks.push(info.clone());
        let mut data = json!({"stream_quality":"generated-wav","location":"https://media.beatport.com/a?opaque=not-recorded"});
        match n {
            100002 => data["test_delay"] = json!(true),
            100004 => data["location"] = json!("http://invalid.example/test"),
            100005 => data["location"] = json!(null),
            100007 => data["test_status"] = json!(403),
            100008 => data["size_bytes"] = json!(1),
            _ => (),
        }
        fs::write(
            folder.join(format!("track-{n}.json")),
            serde_json::to_vec(&info)?,
        )?;
        fs::write(
            folder.join(format!("download-{n}.json")),
            serde_json::to_vec(&data)?,
        )?;
        original(&folder.join(format!("{n}.wav")));
    }
    fs::write(
        folder.join("playlist-92.json"),
        serde_json::to_vec(&json!({"count":3,"results":[tracks[0],tracks[1],tracks[0]]}))?,
    )?;
    let desk = Desk::new(root, dir.path().to_owned(), "beatport-one".into())?;
    desk.read_native("connect", &Value::Null)?;
    Ok((dir, desk))
}
fn wait(desk: &Arc<Desk>) -> Result<Value> {
    let start = Instant::now();
    loop {
        let status = desk.beatport_request(&json!({"op":"status"}))?;
        if status["task"]["active"] == false {
            return Ok(status["task"].clone());
        }
        ensure!(
            start.elapsed() < Duration::from_secs(20),
            "Timed out waiting for Beatport"
        );
        thread::sleep(Duration::from_millis(12));
    }
}
#[test]
fn native_account_keeps_order_downloads_once_and_never_triggers_a_deck() -> Result<()> {
    let (dir, desk) = fresh()?;
    let save = json!({"op":"save_playlist","track":"92","kind":"playlist","name":"Rim"});
    assert!(desk.beatport_request(&save).is_err());
    desk.beatport_request(&json!({"op":"signin","remember":true}))?;
    let count = desk.beatport_request(&save)?;
    assert_eq!(count["count"], 3);
    let task = json!({"op":"download","tracks":["100001","100001"],"quality":"lossless"});
    assert_eq!(desk.beatport_request(&task)?["added"], 1);
    let done = wait(&desk)?;
    assert_eq!(done["complete"], 1, "{done}");
    let view = desk.collection();
    let hash = view["songs"][0]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        view["catalog"]["linked"]["lists"][0]["ids"],
        json!([hash, hash])
    );
    assert_eq!(view["catalog"]["private_tracks"][0], hash);
    assert_eq!(view["native"]["missing"], 2);
    assert!(
        desk.resolve_native(&json!({"epoch":1,"key":"rb:1"}))
            .is_err()
    );
    assert_eq!(
        desk.mode.lock().session()?.planned().decks[0].id,
        Id::default()
    );
    desk.beatport_request(&task)?;
    assert_eq!(wait(&desk)?["skipped"], 1);
    desk.beatport_request(&json!({"op":"disconnect"}))?;
    assert!(desk.beatport_request(&task).is_err());
    let root = desk.root.clone();
    let data = fs::read_to_string(root.join("collection.json"))?;
    assert!(!data.contains("not-recorded") && !data.contains("generated-test-only"));
    assert!(!root.join("Beatport.signin").exists());
    drop(desk);
    let again = Desk::new(root, dir.path().to_owned(), "beatport-review".into())?;
    again.read_native("connect", &Value::Null)?;
    let view = again.collection();
    assert_eq!(
        view["catalog"]["linked"]["lists"][0]["ids"],
        json!([hash, hash])
    );
    assert_eq!(
        view["catalog"]["beatport"]["sets"]["bp-playlist-92"]["items"][2]["id"],
        "100001"
    );
    assert_eq!(again.bp_account()["signed"], false);
    Ok(())
}
#[test]
fn rekordbox_cache_lists_follow_rekordbox_without_sign_in() -> Result<()> {
    let (dir, desk) = fresh()?;
    let cache = desk.root.join("Imports/rekordbox-beatport");
    fs::create_dir_all(&cache)?;
    let upl = |ids: &[u32]| {
        let rows: String = ids
            .iter()
            .map(|id| {
                format!(r#"<Playlist playlist_id="{id}" track_count="3" title="Cached {id}"/>"#)
            })
            .collect();
        fs::write(cache.join("upl"), format!("<rekordbox>{rows}</rekordbox>"))
    };
    upl(&[92, 93])?;
    fs::write(
        cache.join("plt92"),
        r#"<rekordbox><Tracks track_id="100001" title="Bright" artist="River" duration="2000" bpm="174" key="Ab Minor"/></rekordbox>"#,
    )?;
    let connect = || desk.import_source(&json!({"method":"connect"}));
    let sets = |desk: &Desk| desk.collection()["catalog"]["beatport"]["sets"].clone();
    assert_eq!(desk.bp_account()["signed"], false);
    connect()?;
    let view = sets(&desk);
    assert_eq!(view["bp-rekordbox-92"]["items"][0]["key"], "1A");
    assert_eq!(view["bp-rekordbox-92"]["listed"], 3);
    assert!(view["bp-rekordbox-92"]["cached"].as_u64().is_some());
    assert_eq!(view["bp-rekordbox-93"]["items"], json!([]));
    assert!(view["bp-rekordbox-93"].get("cached").is_none());
    // Paused sources are left alone.
    desk.data.lock().catalog.source_paused = true;
    upl(&[92])?;
    connect()?;
    assert!(sets(&desk).get("bp-rekordbox-93").is_some());
    desk.data.lock().catalog.source_paused = false;
    connect()?;
    assert!(sets(&desk).get("bp-rekordbox-93").is_none());
    // Saving the playlist through the account replaces the cached copy.
    desk.beatport_request(&json!({"op":"signin"}))?;
    let save = json!({"op":"save_playlist","track":"92","kind":"playlist","name":"Rim"});
    desk.beatport_request(&save)?;
    connect()?;
    let view = sets(&desk);
    assert!(view.get("bp-rekordbox-92").is_none());
    assert_eq!(view["bp-playlist-92"]["items"].as_array().unwrap().len(), 3);
    desk.beatport_request(&json!({"op":"forget_playlist","track":"92","kind":"playlist"}))?;
    connect()?;
    assert!(sets(&desk).get("bp-rekordbox-92").is_some());
    // Saved with the profile, and Rekordbox's folder is never written.
    let names = || -> Result<Vec<_>> {
        Ok(fs::read_dir(&cache)?
            .map(|e| e.map(|e| e.file_name()))
            .collect::<Result<_, _>>()?)
    };
    let before = names()?;
    let root = desk.root.clone();
    drop(desk);
    let again = Desk::new(root, dir.path().to_owned(), "beatport-review".into())?;
    assert_eq!(sets(&again)["bp-rekordbox-92"]["items"][0]["id"], "100001");
    assert_eq!(names()?, before);
    Ok(())
}
fn pages(desk: &Desk) -> impl Fn(&str, Value) -> std::io::Result<()> + use<> {
    let folder = desk.root.join("Fixtures/Beatport");
    move |name, v| fs::write(folder.join(name), serde_json::to_vec(&v).unwrap())
}

fn row(n: u32) -> Value {
    json!({"id":n,"name":"Bright","artists":[{"name":"River"}],"length_ms":2000})
}

#[test]
fn account_playlists_sync_in_the_background_incrementally() -> Result<()> {
    let (_dir, desk) = fresh()?;
    let put = pages(&desk);
    let list = |id: u32, name: &str, count: u32, updated: &str| json!({"id":id,"name":name,"track_count":count,"updated_date":updated});
    let listing = |ids: &[Value]| {
        let (a, b) = ids.split_at(2);
        put(
            "playlists.json",
            json!({"count":ids.len(),"next":"page 2","results":a}),
        )?;
        put(
            "playlists-p2.json",
            json!({"count":ids.len(),"next":null,"results":b}),
        )
    };
    let first = [
        list(92, "Rim", 3, "2026-12-01"),
        list(301, "Busy one", 3, "2026-12-01"),
        list(302, "Cached too", 2, "2026-12-01"),
        list(303, "Gone missing", 1, "2026-12-01"),
    ];
    listing(&first)?;
    // A 429 with Retry-After once, then rows with one malformed entry.
    put(
        "playlist-301.json",
        json!({"test_busy":1,"count":3,"results":[{"position":1,"track":row(100001)},{"position":2,"track":{"name":""}},{"position":3,"track":row(100002)}]}),
    )?;
    put(
        "playlist-302.json",
        json!({"count":2,"results":[row(100001),row(100002)]}),
    )?;
    // 303 has no tracks page: one problem, the others continue.
    let cache = desk.root.join("Imports/rekordbox-beatport");
    fs::create_dir_all(&cache)?;
    fs::write(
        cache.join("upl"),
        r#"<rekordbox><Playlist playlist_id="302" track_count="2" title="Cached too"/><Playlist playlist_id="777" track_count="4" title="Cache only"/></rekordbox>"#,
    )?;
    desk.import_source(&json!({"method":"connect"}))?;
    let sets = || desk.collection()["catalog"]["beatport"]["sets"].clone();
    assert!(sets().get("bp-rekordbox-302").is_some());
    desk.start_bp_sync()?;
    let status = || desk.beatport_request(&json!({"op":"status"})).unwrap()["sync"].clone();
    let finished = |after: Option<u64>| -> Result<Value> {
        let since = Instant::now();
        loop {
            let s = status();
            if s["running"] == false
                && s["synced"].as_u64().is_some()
                && s["synced"].as_u64() != after
            {
                return Ok(s);
            }
            ensure!(
                since.elapsed() < Duration::from_secs(30),
                "sync timed out: {s}"
            );
            thread::sleep(Duration::from_millis(50));
        }
    };
    desk.beatport_request(&json!({"op":"signin"}))?;
    let started = Instant::now();
    let s = finished(None)?;
    assert!(
        started.elapsed() >= Duration::from_secs(1),
        "Retry-After honoured"
    );
    assert_eq!(
        (s["done"].as_u64(), s["total"].as_u64()),
        (Some(4), Some(4))
    );
    // 2 listing pages, 4 playlists and one retry after the 429.
    assert_eq!(s["requests"], 7, "{s}");
    assert_eq!(s["skipped"], 1);
    let problems: Vec<_> = s["problems"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(problems, ["Busy one", "Gone missing"]);
    let view = sets();
    assert_eq!(
        view["bp-playlist-301"]["items"].as_array().unwrap().len(),
        2
    );
    assert_eq!(view["bp-playlist-301"]["listed"], 3);
    assert_eq!(view["bp-playlist-92"]["items"].as_array().unwrap().len(), 3);
    assert_eq!(view["bp-playlist-303"]["items"], json!([]), "a name only");
    // One entry per playlist: the cached copy of 302 went, 777 stays.
    assert!(view.get("bp-rekordbox-302").is_none());
    assert!(view.get("bp-rekordbox-777").is_some());
    // Next sync: 301 was deleted, 302 changed, 92 is unchanged.
    listing(&[
        list(92, "Rim", 3, "2026-12-01"),
        list(302, "Cached too", 3, "2026-12-02"),
        list(303, "Gone missing", 1, "2026-12-01"),
        list(304, "New", 1, "2026-12-02"),
    ])?;
    put(
        "playlist-302.json",
        json!({"count":3,"results":[row(100001),row(100002),row(100001)]}),
    )?;
    put("playlist-304.json", json!([row(100002)]))?;
    let synced = s["synced"].as_u64();
    thread::sleep(Duration::from_millis(1100));
    desk.beatport_request(&json!({"op":"sync_now"}))?;
    let s = finished(synced)?;
    // 2 listing pages, 302, 303 (still failing) and 304. Not 92.
    assert_eq!(s["requests"], 5, "{s}");
    let view = sets();
    assert!(view.get("bp-playlist-301").is_none());
    assert_eq!(
        view["bp-playlist-302"]["items"].as_array().unwrap().len(),
        3
    );
    assert_eq!(
        view["bp-playlist-304"]["items"].as_array().unwrap().len(),
        1
    );
    // Disconnect stops the sync; the saved lists stay.
    desk.beatport_request(&json!({"op":"sync_now"}))?;
    desk.beatport_request(&json!({"op":"disconnect"}))?;
    thread::sleep(Duration::from_millis(400));
    assert_eq!(status()["running"], false);
    assert!(sets().get("bp-playlist-92").is_some());
    // Counts only in Diagnostics.
    let diagnostic = desk.beatport_diagnostic().to_string();
    assert!(!diagnostic.contains("Gone missing") && !diagnostic.contains("Bright"));
    Ok(())
}
#[test]
fn connection_check_reports_shapes_without_values() -> Result<()> {
    let (_dir, desk) = fresh()?;
    let folder = desk.root.join("Fixtures/Beatport");
    fs::write(
        folder.join("playlists.json"),
        serde_json::to_vec(
            &json!({"items":[{"id":92,"title":"Secret list name","tracks_count":3,"Owner Email":"dj@example.invalid"}],"page":1,"per_page":50}),
        )?,
    )?;
    assert!(desk.beatport_request(&json!({"op":"check"})).is_err());
    desk.beatport_request(&json!({"op":"signin"}))?;
    let report = desk.beatport_request(&json!({"op":"check"}))?;
    let text = report.to_string();
    for secret in [
        "Secret list name",
        "dj@example.invalid",
        "Bright",
        "River",
        "generated-test-only",
    ] {
        assert!(!text.contains(secret), "{secret} in {text}");
    }
    let steps = report["steps"].as_array().unwrap();
    assert_eq!(steps[0]["ok"], true);
    assert_eq!(steps[1]["status"], 200);
    assert_eq!(steps[1]["shape"]["items"]["(first)"]["title"], "string");
    assert_eq!(steps[1]["shape"]["items"]["(first)"]["(other keys)"], 1);
    assert_eq!(steps[1]["paging"], json!(["page", "per_page"]));
    assert_eq!(steps[1]["parsed_rows"], 1);
    let missing = steps[1]["missing"].to_string();
    assert!(
        missing.contains("page count") && missing.contains("playlist updated"),
        "{missing}"
    );
    assert_eq!(steps[2]["rows"], 3);
    assert!(steps[2]["missing"].to_string().contains("entry position"));
    assert!(desk.beatport_diagnostic()["check"]["steps"].is_array());
    Ok(())
}
#[test]
fn download_reads_the_current_index_even_if_the_window_still_shows_missing() -> Result<()> {
    let (_dir, desk) = fresh()?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    let request = json!({"op":"download","tracks":["100001","100002"]});
    desk.importing.lock().active = true;
    assert!(desk.beatport_request(&request).is_err());
    desk.importing.lock().active = false;
    let db = desk.root.join("Imports/master.db");
    let mut doc: Value = serde_json::from_slice(&fs::read(&db)?)?;
    let original_bytes = fs::read(&db)?;
    for (i, title) in [(1, "Bright"), (2, "Bright (Remake)")] {
        let file = desk.root.join(format!("10000{i}_Bright.wav"));
        original(&file);
        doc["items"][format!("rb:local{i}")] =
            json!({"fields":{"Name":title,"Artist":"River","TotalTime":"2","Location":file}});
    }
    fs::write(&db, serde_json::to_vec(&doc)?)?;
    desk.read_native("refresh", &Value::Null)?;
    desk.beatport_request(&request)?;
    let result = wait(&desk)?;
    assert_eq!(result["skipped"], 1, "{result}");
    assert_eq!(result["complete"], 0);
    assert_eq!(result["errors"][0]["id"], "100002");
    assert!(!desk.root.join("Music/Beatport").exists());
    // A new edition must also invalidate the cached matches.
    fs::write(db, original_bytes)?;
    desk.read_native("refresh", &Value::Null)?;
    desk.beatport_request(&json!({"op":"download","tracks":["100001"]}))?;
    assert_eq!(wait(&desk)?["complete"], 1);
    Ok(())
}
#[test]
fn a_track_for_a_deck_passes_the_queue_and_is_saved_before_the_rest() -> Result<()> {
    let (_dir, desk) = fresh()?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    let status = || desk.beatport_request(&json!({"op":"status"}));
    // The slow file holds the queue while the others wait.
    desk.beatport_request(&json!({"op":"download","tracks":["100002","100003","100001"]}))?;
    desk.beatport_request(&json!({"op":"download","tracks":["100001"],"deck":true}))?;
    let since = Instant::now();
    loop {
        let now = status()?;
        let waiting = now["waiting"].as_array().unwrap();
        if now["task"]["current"] != "100001" && !waiting.contains(&json!("100001")) {
            break;
        }
        assert!(
            now["task"]["errors"].as_array().unwrap().is_empty(),
            "{now}"
        );
        ensure!(since.elapsed() < Duration::from_secs(20), "Timed out");
        thread::sleep(Duration::from_millis(2));
    }
    // Saved when its turn ends, not with the rest of the queue.
    let files = &desk.data.lock().catalog.beatport.files;
    assert!(files.values().any(|id| id == "100001"));
    Ok(())
}
#[test]
fn a_deck_gets_an_arrived_track_while_the_next_one_downloads() -> Result<()> {
    let (_dir, desk) = fresh()?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    let status = || desk.beatport_request(&json!({"op":"status"}));
    desk.beatport_request(&json!({"op":"download","tracks":["100001","100002"]}))?;
    let since = Instant::now();
    while status()?["task"]["current"] != "100002" {
        ensure!(since.elapsed() < Duration::from_secs(20), "Timed out");
        thread::sleep(Duration::from_millis(2));
    }
    // It has its file, but the library waits for the whole queue.
    let saved = || {
        let files = &desk.data.lock().catalog.beatport.files;
        files.values().any(|id| id == "100001")
    };
    assert!(!saved());
    assert_eq!(status()?["task"]["unsaved"], json!(["100001"]));
    desk.beatport_request(&json!({"op":"download","tracks":["100001"],"deck":true}))?;
    assert!(saved());
    assert_eq!(status()?["task"]["unsaved"], json!([]));
    let done = wait(&desk)?;
    assert_eq!((&done["complete"], &done["total"]), (&json!(2), &json!(2)));
    Ok(())
}
#[test]
fn decks_get_their_tracks_in_the_order_they_asked() -> Result<()> {
    let (_dir, desk) = fresh()?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    // The refused first track pauses the queue, so its order can be read.
    desk.beatport_request(&json!({"op":"download","tracks":["100007","100001","100002"]}))?;
    wait(&desk)?;
    for id in ["100002", "100003", "100001", "100002"] {
        desk.beatport_request(&json!({"op":"download","tracks":[id],"deck":true}))?;
    }
    desk.beatport_request(&json!({"op":"download","tracks":["100008"]}))?;
    assert_eq!(
        desk.beatport_request(&json!({"op":"status"}))?["waiting"],
        json!(["100002", "100003", "100001", "100008"])
    );
    Ok(())
}
#[test]
fn manual_unlink_wins_over_a_queued_download_until_rematched() -> Result<()> {
    let (_dir, desk) = fresh()?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    desk.beatport_request(&json!({"op":"unlink","track":"100001"}))?;
    let request = json!({"op":"download","tracks":["100001"]});
    desk.beatport_request(&request)?;
    let result = wait(&desk)?;
    assert_eq!(result["complete"], 0);
    assert!(
        result["errors"][0]["message"]
            .as_str()
            .unwrap()
            .contains("unlinked")
    );
    assert!(!desk.root.join("Music/Beatport").exists());
    desk.beatport_request(&json!({"op":"auto","track":"100001"}))?;
    desk.beatport_request(&request)?;
    assert_eq!(wait(&desk)?["complete"], 1);
    Ok(())
}
#[test]
fn paused_downloads_keep_their_order_recheck_files_and_forget_on_disconnect() -> Result<()> {
    let (_dir, desk) = fresh()?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    let status = || desk.beatport_request(&json!({"op":"status"}));
    let resume = json!({"op":"resume"});
    assert!(desk.beatport_request(&resume).is_err());
    let denied = json!({"op":"download","tracks":["100007","100001","100001","100002"]});
    desk.beatport_request(&denied)?;
    let halted = wait(&desk)?;
    assert_eq!(halted["errors"][0]["id"], "100007");
    assert_eq!(status()?["waiting"], json!(["100001", "100002"]));
    let added = desk.beatport_request(&json!({"op":"download","tracks":["100002","100003"]}))?;
    assert_eq!(added, json!({"added":1,"paused":true}));
    assert_eq!(status()?["waiting"], json!(["100001", "100002", "100003"]));
    assert!(!desk.root.join("Music/Beatport").is_dir());
    desk.beatport_request(&json!({"op":"unlink","track":"100001"}))?;
    desk.beatport_request(&resume)?;
    let since = Instant::now();
    while status()?["task"]["bytes"] == 0 {
        ensure!(
            since.elapsed() < Duration::from_secs(4),
            "Expected a file transfer"
        );
        thread::sleep(Duration::from_millis(5));
    }
    desk.beatport_request(&json!({"op":"pause"}))?;
    let paused = wait(&desk)?;
    assert_eq!(paused["errors"][1]["id"], "100001");
    assert_eq!(paused["complete"], 0);
    assert_eq!(status()?["waiting"], json!(["100002", "100003"]));
    assert_eq!(fs::read_dir(desk.root.join("Music/Beatport"))?.count(), 0);
    desk.beatport_request(&resume)?;
    let done = wait(&desk)?;
    assert_eq!(done["complete"], 1);
    assert_eq!(done["errors"][2]["id"], "100003");
    assert_eq!(done["total"], 4);
    assert_eq!(status()?["waiting"], json!([]));
    desk.beatport_request(&denied)?;
    wait(&desk)?;
    desk.beatport_request(&json!({"op":"disconnect"}))?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    assert_eq!(status()?["waiting"], json!([]));
    assert!(desk.beatport_request(&resume).is_err());
    assert_eq!(desk.lib.list().len(), 1);
    Ok(())
}
#[test]
fn reversed_and_partial_downloads_never_enter_the_collection() -> Result<()> {
    let (_dir, desk) = fresh()?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    for n in 100003..=100008 {
        desk.beatport_request(&json!({"op":"download","tracks":[n.to_string()]}))?;
        let done = wait(&desk)?;
        assert_eq!(done["complete"], 0, "{n}");
        assert_eq!(done["errors"].as_array().unwrap().len(), 1, "{n}");
        assert!(!done.to_string().contains("not-recorded"));
    }
    desk.beatport_request(&json!({"op":"download","tracks":["100002"]}))?;
    thread::sleep(Duration::from_millis(75));
    desk.beatport_request(&json!({"op":"disconnect"}))?;
    let stats = wait(&desk)?;
    assert_eq!(stats["complete"], 0);
    assert!(desk.lib.list().is_empty());
    assert_eq!(fs::read_dir(desk.root.join("Music/Beatport"))?.count(), 0);
    Ok(())
}
#[test]
fn browser_purchases_are_opt_in_local_stable_and_cancel_on_close() -> Result<()> {
    let (dir, desk) = fresh()?;
    let root = desk.root.clone();
    let folder = root.join("Purchases");
    fs::create_dir_all(folder.join("child"))?;
    let configure =
        |enabled| desk.beatport_request(&json!({"op":"purchases_folder","enabled":enabled}));
    let open = || desk.beatport_request(&json!({"op":"purchases_open"}));
    let close = |ticket| desk.beatport_request(&json!({"op":"purchases_close","ticket":ticket}));
    let tick = |ticket| desk.check_purchases(ticket, Duration::ZERO);
    assert!(open().is_err());
    let file = folder.join("100002_River - Bright.wav");
    let temporary = folder.join("100002_River - Bright.wav.crdownload");
    original(&temporary);
    original(&folder.join("child/100001_River - Bright.wav"));
    original(&folder.join("20260101_holiday.wav"));
    original(&folder.join(".100001_River - Bright.wav"));
    original(&folder.join("not-a-purchase.wav"));
    fs::write(folder.join("100001_Interrupted.wav"), b"incomplete")?;
    configure(true)?;
    let first = open()?.as_u64().unwrap();
    let before = tick(first)?;
    assert_eq!(before["added"], 0);
    assert_eq!(before["unreadable"], 1);
    assert!(desk.lib.list().is_empty());
    fs::rename(&temporary, &file)?;
    let pending = desk.check_purchases(first, Duration::from_secs(2))?;
    assert_eq!(pending["added"], 0);
    assert_eq!(pending["pending"], true);
    close(first)?;
    assert_eq!(tick(first)?["paused"], true);
    let current = open()?.as_u64().unwrap();
    close(first)?; // late cleanup from an old panel must leave this one intact
    let pause =
        |paused| desk.dispatch(json!({"cmd":"analysis","action":"pause_work","paused":paused}));
    pause(true)?;
    assert_eq!(tick(current)?["paused"], true);
    assert!(desk.lib.list().is_empty());
    folder_check_playback(&desk, true)?;
    pause(false)?;
    assert_eq!(tick(current)?["paused"], true);
    folder_check_playback(&desk, false)?;
    assert_eq!(tick(current)?["added"], 1);
    assert_eq!(tick(current)?["added"], 0);
    let edit = scan(&file)?.id;
    assert_eq!(desk.lib.list().len(), 1);
    assert!(desk.data.lock().catalog.protected(edit));
    assert_eq!(desk.lib.lookup(edit)?.artist, "River");
    assert_eq!(desk.data.lock().catalog.beatport.files[&edit], "100002");
    assert_eq!(
        desk.mode.lock().session()?.planned().decks[0].id,
        Id::default()
    );
    assert!(desk.bp_account()["signed"] == false);
    drop(desk);
    let again = Desk::new(root, dir.path().to_owned(), "beatport-review".into())?;
    let ticket = again.open_purchases()?.as_u64().unwrap();
    assert_eq!(again.check_purchases(ticket, Duration::ZERO)?["added"], 0);
    again.set_purchases(false)?;
    assert_eq!(
        again.check_purchases(ticket, Duration::ZERO)?["paused"],
        true
    );
    assert!(again.open_purchases().is_err());
    assert_eq!(scan(&file)?.id, edit);
    assert_eq!(again.lib.lookup(edit)?.path, file);
    Ok(())
}

#[test]
fn a_panel_that_looks_during_the_folder_save_keeps_watching() -> Result<()> {
    let (_dir, desk) = fresh()?;
    fs::create_dir_all(desk.root.join("Purchases"))?;
    let disk = desk.disk.lock();
    let ticket = std::thread::scope(|s| {
        let save = s.spawn(|| desk.set_purchases(true));
        // The folder shows as soon as the save starts to wait for the disk.
        let ticket = loop {
            if let Ok(ticket) = desk.open_purchases() {
                break ticket.as_u64().unwrap();
            }
            std::thread::yield_now();
        };
        drop(disk);
        save.join().unwrap().map(|_| ticket)
    })?;
    let checked = desk.check_purchases(ticket, Duration::ZERO)?;
    assert!(checked["paused"].is_null(), "{checked}");
    // Turning it off still ends the ticket.
    desk.set_purchases(false)?;
    assert_eq!(
        desk.check_purchases(ticket, Duration::ZERO)?["paused"],
        true
    );
    Ok(())
}

#[cfg(windows)]
#[test]
fn purchases_skip_active_writers_and_recheck_a_repaired_file_in_place() -> Result<()> {
    let (_dir, desk) = fresh()?;
    let folder = desk.root.join("Purchases");
    fs::create_dir_all(&folder)?;
    let writers: Vec<_> = (0..24)
        .map(|n| fs::File::create_new(folder.join(format!("100001_{n:02}.wav"))))
        .collect::<std::io::Result<_>>()?;
    let last = folder.join("100002_River - Bright.wav");
    original(&last);
    desk.set_purchases(true)?;
    let ticket = desk.open_purchases()?.as_u64().unwrap();
    let tick = || desk.check_purchases(ticket, Duration::ZERO);
    let first = tick()?;
    assert_eq!(first["pending"], true);
    assert_eq!(first["added"], 0);
    assert_eq!(first["unreadable"], 0);
    assert_eq!(tick()?["added"], 1);
    let edit = scan(&last)?.id;
    assert!(desk.data.lock().catalog.protected(edit));
    drop(writers);
    for _ in 0..2 {
        tick()?;
    }
    let seen = tick()?;
    assert_eq!(seen["unreadable"], 24);
    assert_eq!(seen["pending"], false);
    // Simulate a browser that closed its handle before the file was complete,
    // then wrote the rest in place, without creating a directory entry.
    let repaired = folder.join("100001_00.wav");
    let mut bytes = fs::read(&last)?;
    bytes[220] ^= 4;
    fs::write(&repaired, &bytes)?;
    assert_eq!(tick()?["added"], 1);
    assert_eq!(tick()?["unreadable"], 23);
    assert_eq!(desk.lib.list().len(), 2);
    let repaired_id = scan(&repaired)?.id;
    let data = desk.data.lock();
    assert_eq!(data.catalog.beatport.files[&repaired_id], "100001");
    assert_eq!(data.catalog.beatport.files[&edit], "100002");
    Ok(())
}

#[test]
fn queued_request_skips_purchase_without_a_provider_playlist() -> Result<()> {
    let (_dir, desk) = fresh()?;
    let folder = desk.root.join("Downloads");
    fs::create_dir_all(&folder)?;
    let path = folder.join("100008_River - Bright.wav");
    original(&path);
    assert_eq!(
        desk.beatport_request(&json!({"op":"scan_folder"}))?["count"],
        1
    );
    desk.beatport_request(&json!({"op":"signin"}))?;
    let job = json!({"op":"download","tracks":["100008"]});
    desk.beatport_request(&job)?;
    let result = wait(&desk)?;
    assert_eq!(result["skipped"], 1, "{result}");
    assert_eq!(result["errors"], json!([]));
    let mut raw = fs::read(&path)?;
    raw[200] ^= 1;
    fs::write(&path, raw)?;
    desk.beatport_request(&job)?;
    let result = wait(&desk)?;
    assert_eq!(result["errors"][0]["id"], "100008");
    assert!(
        result["errors"][0]["message"]
            .as_str()
            .unwrap()
            .contains("changed")
    );
    assert!(!desk.root.join("Music/Beatport").exists());
    Ok(())
}

#[test]
fn audition_rechecks_edit_and_output_then_expires_without_a_link() -> Result<()> {
    let (_dir, desk) = fresh()?;
    let path = desk.root.join("Imports/copy.wav");
    original(&path);
    let before = desk.collection();
    let propose = || desk.beatport_request(&json!({"op":"preview","track":"100002"}));
    let preview = propose()?;
    let ticket = &preview["ticket"];
    let separate = preview["separate"].as_bool().unwrap();
    assert!(
        separate,
        "the virtual headphone pair must be ready at startup"
    );
    let listen =
        json!({"op":"preview_play","track":"100002","ticket":ticket,"at":1,"separate":separate});
    let mut bad = listen.clone();
    bad["separate"] = json!(!separate);
    assert!(desk.beatport_request(&bad).is_err());
    bad = listen.clone();
    bad["track"] = json!("100003");
    assert!(desk.beatport_request(&bad).is_err());
    let mut raw = fs::read(&path)?;
    raw[101] ^= 1;
    fs::write(&path, raw)?;
    assert!(desk.beatport_request(&listen).is_err());
    let next = propose()?;
    let second = &next["ticket"];
    let current =
        json!({"op":"preview_play","track":"100002","ticket":second,"at":1400,"separate":separate});
    assert_eq!(desk.beatport_request(&current)?, 96000);
    desk.beatport_request(&json!({"op":"preview_close","ticket":ticket}))?;
    assert_eq!(
        desk.beatport.preview.lock().as_ref().unwrap().ticket,
        second.as_u64().unwrap()
    );
    assert!(desk.beatport_request(&listen).is_err());
    desk.beatport_request(&json!({"op":"preview_stop","ticket":second}))?;
    assert!(
        desk.beatport_request(&json!({"op":"preview_position","ticket":second}))?
            .is_null()
    );
    assert_eq!(desk.beatport_request(&current)?, 96000);
    desk.beatport_request(&json!({"op":"preview_close","ticket":second}))?;
    assert!(desk.beatport_request(&current).is_err());
    assert!(desk.beatport.preview.lock().is_none());
    assert_eq!(desk.collection()["songs"], before["songs"]);
    assert_eq!(
        desk.mode.lock().session()?.planned().decks[0].id,
        Id::default()
    );
    Ok(())
}

#[test]
fn user_review_is_specific_to_one_id_and_the_reviewed_bytes() -> Result<()> {
    let (_dir, desk) = fresh()?;
    let p = desk.root.join("Imports/copy.wav");
    original(&p);
    let candidate = desk.beatport_request(&json!({"op":"preview","track":"100002"}))?;
    let ticket = &candidate["ticket"];
    assert!(
        desk.beatport_request(&json!({"op":"link","ticket":ticket,"track":"100001"}))
            .is_err()
    );
    let mut raw = fs::read(&p)?;
    raw[200] ^= 1;
    fs::write(&p, &raw)?;
    let link = json!({"op":"link","ticket":ticket,"track":"100002"});
    assert!(desk.beatport_request(&link).is_err());
    let candidate = desk.beatport_request(&json!({"op":"preview","track":"100002"}))?;
    desk.beatport_request(&json!({"op":"link","ticket":candidate["ticket"],"track":"100002"}))?;
    let hash = scan(&p)?.id;
    assert_eq!(
        desk.collection()["catalog"]["linked"]["lists"][0]["ids"],
        json!([hash])
    );
    desk.beatport_request(&json!({"op":"unlink","track":"100002"}))?;
    assert_eq!(
        desk.collection()["catalog"]["linked"]["lists"][0]["ids"],
        json!([])
    );
    assert_eq!(desk.lib.lookup(hash)?.path, p);
    assert_eq!(fs::read(p)?, raw);
    Ok(())
}

#[test]
fn refreshed_provider_row_does_not_adopt_replaced_audio() -> Result<()> {
    let (_dir, desk) = fresh()?;
    let p = desk.root.join("Imports/copy.wav");
    original(&p);
    let raw = fs::read(&p)?;
    let candidate = desk.beatport_request(&json!({"op":"preview","track":"100002"}))?;
    desk.beatport_request(&json!({"op":"link","track":"100002","ticket":candidate["ticket"]}))?;
    let hash = scan(&p)?.id;
    let mut changed = raw.clone();
    changed[130] ^= 1;
    changed.extend_from_slice(&[0, 0, 0, 0]);
    fs::write(&p, changed)?;
    desk.read_native("rebind", &Value::Null)?;
    let view = desk.collection();
    assert_eq!(view["catalog"]["linked"]["lists"][0]["ids"], json!([]));
    assert_eq!(view["catalog"]["beatport"]["pinned"]["100002"], json!(hash));
    assert_eq!(view["native"]["missing"], 3);
    fs::write(&p, raw)?;
    desk.read_native("rebind", &Value::Null)?;
    assert_eq!(
        desk.collection()["catalog"]["linked"]["lists"][0]["ids"],
        json!([hash])
    );
    Ok(())
}
