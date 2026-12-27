use super::*;

fn until(what: &str, done: &dyn Fn() -> bool) -> Result<()> {
    let since = Instant::now();
    while !done() {
        ensure!(since.elapsed() < Duration::from_secs(30), "{what}");
        thread::sleep(Duration::from_millis(20));
    }
    Ok(())
}

#[test]
fn names_come_first_and_the_opened_playlist_is_read_next() -> Result<()> {
    let (_dir, desk) = fresh()?;
    let put = pages(&desk);
    let names = [401, 402, 403, 404];
    put(
        "playlists.json",
        json!({"count":4,"results":names.map(|id|json!({"id":id,"name":format!("Set {id}"),"track_count":1,"updated_date":"2026-12-01"}))}),
    )?;
    // The first one is long enough to be interrupted by an opened playlist.
    for page in 1..=9 {
        let file = if page == 1 {
            "playlist-401.json".to_owned()
        } else {
            format!("playlist-401-p{page}.json")
        };
        put(
            &file,
            json!({"count":9,"next":(page < 9).then_some("more"),"results":[row(500 + page)]}),
        )?;
    }
    for id in &names[1..] {
        put(
            &format!("playlist-{id}.json"),
            json!({"count":1,"results":[row(600 + id)]}),
        )?;
    }
    let sets = || desk.collection()["catalog"]["beatport"]["sets"].clone();
    let read = |id: u32| {
        sets()[format!("bp-playlist-{id}")]["items"]
            .as_array()
            .map(Vec::len)
    };
    let status = || desk.beatport_request(&json!({"op":"status"})).unwrap()["sync"].clone();
    desk.start_bp_sync()?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    until("names", &|| sets().get("bp-playlist-404").is_some())?;
    let view = sets();
    for id in names {
        let list = &view[format!("bp-playlist-{id}")];
        assert_eq!(list["name"], format!("Set {id}"));
        assert_eq!(list["items"], json!([]));
        assert!(list.get("listed").is_none(), "not read yet: {list}");
    }
    desk.beatport_request(&json!({"op":"read_first","track":"404"}))?;
    until("opened playlist", &|| read(404) == Some(1))?;
    assert_eq!((read(401), read(402)), (Some(0), Some(0)));
    assert_eq!(status()["running"], true);
    until("the rest", &|| status()["running"] == false)?;
    assert_eq!(names.map(read), [Some(9), Some(1), Some(1), Some(1)]);
    // Finished: opening one that is read costs nothing until it is asked for.
    let requests = status()["requests"].clone();
    thread::sleep(Duration::from_millis(300));
    assert_eq!(status()["requests"], requests);
    Ok(())
}

fn slow_lists(desk: &Desk) -> Result<()> {
    let put = pages(desk);
    let lists =
        [601, 602, 603, 604].map(|id| json!({"id":id,"name":format!("Set {id}"),"track_count":1}));
    put("playlists.json", json!({"count":4,"results":lists}))?;
    for id in [601, 602] {
        put(
            &format!("playlist-{id}.json"),
            json!({"count":1,"results":[row(id)]}),
        )?;
    }
    for page in 1..=20 {
        let part = if page == 1 {
            String::new()
        } else {
            format!("-p{page}")
        };
        put(
            &format!("playlist-603{part}.json"),
            json!({"count":20,"next":(page < 20).then_some("more"),"results":[row(700 + page)]}),
        )?;
    }
    put("playlist-604.json", json!({"test_busy":30}))?;
    Ok(())
}

#[test]
fn a_long_playlist_holds_up_nothing_the_dj_asks_for() -> Result<()> {
    let (_dir, desk) = fresh()?;
    slow_lists(&desk)?;
    let read = |id: u32| {
        desk.collection()["catalog"]["beatport"]["sets"][format!("bp-playlist-{id}")]["items"]
            .as_array()
            .map(Vec::len)
    };
    let status = || desk.beatport_request(&json!({"op":"status"})).unwrap()["sync"].clone();
    desk.start_bp_sync()?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    until("two read", &|| status()["done"] == 2)?;
    // Read, but not saved yet. Opening it shows its tracks at once.
    assert_eq!((read(601), read(602)), (Some(1), Some(0)));
    desk.beatport_request(&json!({"op":"read_first","track":"602"}))?;
    until("the opened playlist", &|| read(602) == Some(1))?;
    assert_eq!(read(603), Some(0), "the long one is still being read");
    // Nor does Sync playlist wait for it.
    let sync = || {
        desk.beatport_request(
            &json!({"op":"save_playlist","kind":"playlist","track":"601","name":"Set 601"}),
        )
    };
    sync()?;
    assert_eq!(read(603), Some(0), "the long one is still being read");
    // During a pause Beatport asked for, it says so instead of waiting.
    desk.beatport_request(&json!({"op":"read_first","track":"604"}))?;
    until("the pause", &|| status()["waiting"].is_number())?;
    let since = Instant::now();
    assert!(sync().unwrap_err().is::<store::Busy>());
    assert!(since.elapsed() < Duration::from_secs(5));
    desk.beatport_request(&json!({"op":"disconnect"}))?;
    Ok(())
}
#[test]
fn a_lost_connection_stops_the_sync_and_keeps_what_was_read() -> Result<()> {
    let (_dir, desk) = fresh()?;
    let put = pages(&desk);
    let lists =
        [92, 501, 502].map(|id| json!({"id":id,"name":format!("Set {id}"),"track_count":3}));
    put("playlists.json", json!({"count":3,"results":lists}))?;
    put("playlist-501.json", json!({"test_offline":true}))?;
    desk.start_bp_sync()?;
    desk.beatport_request(&json!({"op":"signin"}))?;
    let since = Instant::now();
    let sync = loop {
        let s = desk.beatport_request(&json!({"op":"status"}))?["sync"].clone();
        if s["stopped"].is_string() {
            break s;
        }
        ensure!(since.elapsed() < Duration::from_secs(30), "no stop: {s}");
        thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(sync["stopped"], "Can’t reach Beatport · retries in 15 min");
    // The listing, 92 and two tries. 502 was not asked for.
    assert_eq!(sync["requests"], 4, "{sync}");
    assert!(sync["synced"].is_null() && sync["problems"] == json!([]));
    let sets = desk.collection()["catalog"]["beatport"]["sets"].clone();
    assert_eq!(sets["bp-playlist-92"]["items"].as_array().unwrap().len(), 3);
    assert_eq!(sets["bp-playlist-502"]["items"], json!([]));
    Ok(())
}
