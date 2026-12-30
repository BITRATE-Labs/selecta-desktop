use super::*;
mod mock;
mod output;
mod server;
mod studio;
use mock::*;
use server::*;
use studio::Studio;
use tungstenite::protocol::CloseFrame;

#[test]
fn only_unmuted_computer_audio_can_hear_voice_chat() -> Result<()> {
    let input = |name: &str, kind: &str, id: &str| json!({"inputName": name, "inputKind": kind, "inputUuid": id});
    let mut obs = Mock {
        inputs: vec![
            input("Desktop Audio", "wasapi_output_capture", "a"),
            input("Desktop Audio 2", "wasapi_output_capture", "muted"),
            input("Discord", "wasapi_process_output_capture", "other app"),
            input("Unset", "wasapi_process_output_capture", "no app"),
            input("DJ app", "wasapi_process_output_capture", "this app"),
            input("Mic", "wasapi_input_capture", "c"),
            input("Selecta", "ffmpeg_source", "d"),
        ],
        ..Default::default()
    };
    for (id, window) in [
        (
            "other app",
            "Selecta - Discord:Chrome_WidgetWin_1:Discord.exe",
        ),
        ("no app", ""),
        ("this app", "Selecta:Tauri Window:Selecta.exe"),
    ] {
        obs.settings.insert(id.into(), json!({"window": window}));
    }
    assert_eq!(captures(&mut obs)?, ["Desktop Audio", "DJ app"]);
    assert!(obs.writes.is_empty());
    Ok(())
}
#[test]
fn adding_to_an_empty_obs_and_again_changes_nothing_twice() -> Result<()> {
    let mut obs = Mock::default();
    assert_eq!(add(&mut obs, "orbit")?["scene"], "Selecta · Orbit");
    let made = obs.set("Selecta Stage - Orbit");
    assert_eq!(made["url"], stage_url(BASE, 1, false));
    assert_eq!(
        (&made["width"], &made["height"]),
        (&json!(1280), &json!(720))
    );
    assert_eq!(obs.set(SOUND)["input"], HEARD);
    add(&mut obs, "orbit")?;
    assert!(obs.writes.is_empty(), "{:?}", obs.writes);
    // The other picture shares the sound.
    add(&mut obs, "simple")?;
    assert_eq!((obs.inputs.len(), obs.scenes.len()), (3, 2));
    let v = json!({"venue":"orbit","width":1920,"fps":60});
    setup(&mut obs, &v, HEARD, BASE)?;
    let made = obs.set("Selecta Stage - Orbit");
    assert_eq!((&made["height"], &made["fps"]), (&json!(1080), &json!(60)));
    assert_eq!(made["fps_custom"], true);
    for wrong in [json!({"width":1920,"fps":240}), json!({"width":7,"fps":60})] {
        obs.writes.clear();
        let mut v = wrong;
        v["venue"] = json!("orbit");
        assert!(setup(&mut obs, &v, HEARD, BASE).is_err());
        assert!(obs.writes.is_empty());
    }
    Ok(())
}
#[test]
fn repair_sets_its_own_sources_right_whatever_they_had_even_live() -> Result<()> {
    for had in [
        json!({"url":format!("{BASE}?layout=old-set"),"width":300,"height":300,"fps":12}),
        json!({"url":"https://example.com/","is_local_file":true}),
        json!({}),
    ] {
        let mut obs = Mock {
            live: true,
            ..Mock::default()
        };
        let mine = |id: &str| json!({"note":id});
        obs.scenes
            .push(json!({"sceneName":"Selecta · Orbit","sceneUuid":"home"}));
        obs.scenes
            .push(json!({"sceneName":"Mine","sceneUuid":"mine"}));
        obs.has("Selecta Stage - Orbit", "browser_source", "picture", had);
        obs.has(
            SOUND,
            "ffmpeg_source",
            "sound",
            json!({"input":"C:/old.wav","is_local_file":true,"looping":true}),
        );
        obs.has("Chat", "browser_source", "chat", mine("chat"));
        obs.has("Webcam", "dshow_input", "webcam", mine("webcam"));
        for source in ["chat", "picture", "sound", "webcam"] {
            obs.put("home", source);
        }
        let items = obs.items.clone();
        add(&mut obs, "orbit")?;
        // No new source, and no word about places, filters or order.
        assert_eq!(obs.writes, ["SetInputSettings", "SetInputSettings"]);
        assert_eq!(obs.items, items);
        let now = &obs.settings["picture"];
        assert_eq!(now["url"], stage_url(BASE, 1, false));
        assert_eq!(
            (&now["width"], &now["is_local_file"]),
            (&json!(1280), &json!(false))
        );
        assert_eq!(obs.settings["sound"]["input"], HEARD);
        assert_eq!(obs.settings["sound"]["looping"], true);
        assert_eq!(obs.settings["chat"], mine("chat"));
        assert_eq!(obs.settings["webcam"], mine("webcam"));
    }
    Ok(())
}
#[test]
fn a_source_the_dj_moved_stays_there_and_a_renamed_one_is_the_djs() -> Result<()> {
    // Into a group inside Selecta's scene.
    let mut obs = Mock::default();
    add(&mut obs, "orbit")?;
    obs.items.retain(|(_, i)| i["sourceUuid"] != "source-1");
    obs.put("scene-0", "group");
    obs.put("group", "source-1");
    add(&mut obs, "orbit")?;
    assert!(obs.writes.is_empty(), "{:?}", obs.writes);
    // Into a scene of the DJ's own.
    obs.items.retain(|(_, i)| i["sourceUuid"] != "source-1");
    obs.put("mine", "source-1");
    add(&mut obs, "orbit")?;
    assert_eq!(obs.writes, ["CreateSceneItem", "SetSceneItemTransform"]);
    assert!(
        obs.items
            .iter()
            .any(|(s, i)| s == "mine" && i["sourceUuid"] == "source-1")
    );
    // Renamed: left alone, and Selecta has its own again.
    obs.inputs[1]["inputName"] = json!("My visuals");
    obs.settings.get_mut("source-1").unwrap()["url"] = json!("https://example.com/");
    add(&mut obs, "orbit")?;
    assert_eq!(obs.writes, ["CreateInput", "SetSceneItemTransform"]);
    assert_eq!(obs.settings["source-1"]["url"], "https://example.com/");
    // The renamed sound is still the same sound. Two would double it.
    obs.inputs[0]["inputName"] = json!("My sound");
    let before = obs.settings["source-0"].clone();
    add(&mut obs, "orbit")?;
    assert!(obs.writes.is_empty(), "{:?}", obs.writes);
    assert_eq!(obs.settings["source-0"], before);
    Ok(())
}
#[test]
fn the_names_from_0_8_0_become_the_new_ones_in_place() -> Result<()> {
    for kept in ["simple", "orbit"] {
        let mut obs = Mock::default();
        let scene = if kept == "simple" {
            BEFORE[0].1
        } else {
            MADE[1].0
        };
        let older = format!("{BASE}?live=simple&build=0.8.0");
        obs.scenes
            .push(json!({"sceneName":scene,"sceneUuid":"home"}));
        obs.has(
            BEFORE[1].1,
            "browser_source",
            "picture",
            json!({"url":older}),
        );
        obs.has(
            BEFORE[2].1,
            "ffmpeg_source",
            "sound",
            json!({"input":HEARD}),
        );
        obs.put("home", "picture");
        obs.put("home", "sound");
        // Known by the old names until the DJ adds again.
        let known = list_sources(&mut obs, BASE)?;
        assert_eq!((known[0].1.venue, known[0].1.fixed), (Some(0), false));
        refresh_stage(&mut obs, BASE, false)?;
        assert_eq!(obs.settings["picture"]["url"], stage_url(BASE, 0, false));
        add(&mut obs, kept)?;
        assert_eq!(obs.id(SOUND), "sound");
        add(&mut obs, "simple")?;
        assert_eq!(obs.id("Selecta Stage"), "picture");
        assert!(obs.scenes.iter().any(|s| s["sceneName"] == "Selecta"));
        let old = |r: &&Value| r["sceneName"] == BEFORE[0].1 || r["inputName"] == BEFORE[2].1;
        assert_eq!(obs.inputs.iter().chain(&obs.scenes).find(old), None);
        add(&mut obs, "simple")?;
        assert!(obs.writes.is_empty(), "{:?}", obs.writes);
    }
    Ok(())
}
#[test]
fn the_picture_alone_moves_to_spout_from_the_names_of_0_8_0() -> Result<()> {
    let mut obs = Mock::default();
    let row = json!({"sceneName":BEFORE[0].1,"sceneUuid":"home"});
    obs.scenes.push(row);
    let heard = json!({"input":HEARD});
    obs.has(BEFORE[2].1, "ffmpeg_source", "sound", heard.clone());
    obs.put("home", "sound");
    let ask = json!({"venue":"simple","way":"spout","pictureOnly":true});
    setup(&mut obs, &ask, "", BASE)?;
    assert_eq!((obs.id(SOUND), &obs.settings["sound"]), ("sound", &heard));
    assert_eq!(obs.scenes[0]["sceneName"], "Selecta");
    // Repair sets it right again, and never one the DJ made.
    let id = obs.id(super::output::SENT[0]).to_owned();
    let other = json!({"spoutsenders":"Another","compositemode":4});
    obs.settings.insert(id.clone(), other.clone());
    obs.has("Mine", super::output::SPOUT, "mine", other.clone());
    let ask = json!({"venue":"simple","way":"spout"});
    setup(&mut obs, &ask, HEARD, BASE)?;
    assert_eq!(obs.settings[&id], super::output::settings(0, false));
    assert_eq!(obs.settings["mine"], other);
    Ok(())
}
#[test]
fn a_name_that_something_else_has_stops_before_any_change() {
    for (name, kind) in [
        ("Selecta Stage - Orbit", "image_source"),
        ("Selecta · Orbit", "image_source"),
    ] {
        let mut obs = Mock::default();
        obs.has(name, kind, "other", json!({}));
        let why = add(&mut obs, "orbit").unwrap_err().to_string();
        assert!(why.contains(name), "{why}");
        assert!(obs.writes.is_empty());
    }
    // Also when Selecta's own would have to take that name from an old one.
    for grouped in [false, true] {
        let mut obs = Mock::default();
        let old = json!({"url":format!("{BASE}?layout=old-set")});
        obs.has(BEFORE[1].1, "browser_source", "picture", old);
        match grouped {
            false => obs.has("Selecta Stage", "image_source", "other", json!({})),
            true => obs.groups.push("Selecta Stage"),
        }
        let why = add(&mut obs, "simple").unwrap_err().to_string();
        assert!(why.contains("“Selecta Stage”"), "{why}");
        assert!(obs.writes.is_empty(), "{:?}", obs.writes);
    }
}
#[test]
fn a_media_source_with_the_djs_own_file_is_never_selectas() -> Result<()> {
    let mut obs = Mock::default();
    let film = json!({"local_file":"C:/film.mp4","is_local_file":true});
    obs.has("Selecta", "ffmpeg_source", "film", film.clone());
    add(&mut obs, "orbit")?;
    assert_eq!(obs.id("Selecta"), "film");
    assert_eq!(obs.settings["film"], film);
    assert_eq!(obs.set(SOUND)["input"], HEARD);
    // Its name is the scene's.
    obs = Mock::default();
    obs.has("Selecta", "ffmpeg_source", "film", film.clone());
    let why = add(&mut obs, "simple").unwrap_err().to_string();
    assert!(why.contains("“Selecta”"), "{why}");
    assert!(obs.writes.is_empty());
    Ok(())
}
#[test]
fn the_sound_alone_adds_no_picture() -> Result<()> {
    let mut obs = Mock::default();
    obs.has(
        "Desktop Audio",
        "wasapi_output_capture",
        "desktop",
        json!({}),
    );
    assert_eq!(add_sound(&mut obs)?["doubles"], json!(["Desktop Audio"]));
    assert_eq!(obs.writes, ["CreateScene", "CreateInput"]);
    obs.items.clear();
    add_sound(&mut obs)?;
    assert_eq!(obs.writes, ["CreateSceneItem"]);
    Ok(())
}
#[test]
fn an_older_picture_is_brought_up_to_date_only_when_idle() -> Result<()> {
    let mut obs = Mock::default();
    add(&mut obs, "orbit")?;
    let id = obs.id("Selecta Stage - Orbit").to_owned();
    let older = json!(format!("{BASE}?live=orbit&build=0.8.0"));
    obs.settings.get_mut(&id).unwrap()["url"] = older.clone();
    obs.writes.clear();
    obs.live = true;
    assert!(refresh_stage(&mut obs, BASE, false).is_err());
    assert!(obs.writes.is_empty());
    obs.live = false;
    refresh_stage(&mut obs, BASE, false)?;
    refresh_stage(&mut obs, BASE, false)?;
    assert_eq!(obs.writes, ["SetInputSettings"]);
    assert_eq!(obs.settings[&id]["url"], stage_url(BASE, 1, false));
    // Only the DJ's own press changes anything else.
    let fixed = json!(format!("{BASE}?layout=old-set"));
    obs.settings.get_mut(&id).unwrap()["url"] = fixed;
    refresh_stage(&mut obs, BASE, false)?;
    assert_eq!(obs.writes.len(), 1);
    Ok(())
}
#[test]
fn port_recovery_leaves_other_profiles_local_files_and_parked_sources_alone() -> Result<()> {
    let old = BASE.replace(":5555/", ":5558/");
    let sound = HEARD.replace(":5556/", ":5559/");
    let mut obs = Mock::default();
    obs.has("My page", "browser_source", "custom", json!({"url":old}));
    obs.has("My audio", "ffmpeg_source", "music", json!({"input":sound}));
    obs.has(MADE[0].1, "browser_source", "page", json!({}));
    obs.has(SOUND, "ffmpeg_source", "audio", json!({}));
    for settings in [
        json!({"url":old,"shutdown":true}),
        json!({"url":old,"is_local_file":true}),
        json!({"url":old.replace("127.0.0.1", "localhost")}),
        json!({"url":old.replace("aaaa", "bbbb")}),
        json!({"url":old.replace("5558", "5558@example.invalid")}),
        json!({"url":format!("{old}other")}),
        json!({"url":format!("{BASE}?live=simple&build=0.8.0&custom=1")}),
    ] {
        obs.settings.insert("page".into(), settings);
        refresh_stage(&mut obs, BASE, false)?;
    }
    for settings in [
        json!({"input":sound,"is_local_file":true}),
        json!({"input":sound.replace("bbbb", "cccc")}),
        json!({"input":format!("{sound}.bak")}),
        json!({"input":format!("{sound}?custom=1")}),
    ] {
        obs.settings.insert("audio".into(), settings);
        refresh_sound(&mut obs, HEARD)?;
    }
    assert!(obs.writes.is_empty());
    Ok(())
}
#[test]
fn stream_reports_time_bitrate_and_a_drop_warning_that_clears() -> Result<()> {
    let start = Instant::now();
    let at = |s: u64| start + Duration::from_secs(s);
    let mut w = Watch::default();
    assert_eq!(
        w.update(start, &json!({"outputActive":false}))?["state"],
        "idle"
    );
    // Found already running: OBS supplies the time and drops so far.
    assert_eq!(
        w.update(start, &stream(1_000_000, 5, 1800))?,
        json!({"state":"live","seconds":60,"kbps":null,"dropped":5})
    );
    // 437,500 bytes a second is 3,500 kbit/s. One lost frame in 60 is over 1%.
    w.update(at(1), &stream(1_437_500, 5, 1830))?;
    assert_eq!(
        w.update(at(2), &stream(1_875_000, 6, 1860))?,
        json!({"state":"dropping","seconds":62,"kbps":3500,"dropped":6})
    );
    for s in 3..=13 {
        w.update(at(s), &stream(1_000_000 + 437_500 * s, 6, 1800 + 30 * s))?;
    }
    let clear = w.update(at(14), &stream(7_125_000, 6, 2220))?;
    assert_eq!(clear["state"], "live");
    assert_eq!(clear["dropped"], 6);
    // Below 1% stays quiet, but is still counted.
    let few = w.update(at(15), &stream(7_562_500, 8, 2250))?;
    assert_eq!(
        (&few["state"], &few["dropped"]),
        (&json!("live"), &json!(8))
    );
    // No bytes for two seconds while OBS still says it is live.
    w.update(at(16), &stream(7_562_500, 8, 2280))?;
    assert_eq!(
        w.update(at(17), &stream(7_562_500, 8, 2310))?["state"],
        "stalled"
    );
    Ok(())
}
#[test]
fn reconnect_keeps_the_totals_and_a_stop_stays_reported_until_live_again() -> Result<()> {
    let start = Instant::now();
    let at = |s: u64| start + Duration::from_secs(s);
    let mut w = Watch::default();
    w.update(start, &stream(9_000_000, 5, 1800))?;
    let mut retry = stream(9_000_000, 5, 1800);
    retry["outputReconnecting"] = json!(true);
    assert_eq!(w.update(at(4), &retry)?["state"], "reconnecting");
    // OBS starts its counters again on the new connection.
    assert_eq!(
        w.update(at(8), &stream(100_000, 2, 30))?,
        json!({"state":"live","seconds":68,"kbps":null,"dropped":7})
    );
    let off = json!({"outputActive":false});
    assert_eq!(
        w.update(at(10), &off)?,
        json!({"state":"stopped","seconds":70,"kbps":null,"dropped":7})
    );
    assert_eq!(w.update(at(60), &off)?["seconds"], 70);
    let again = w.update(at(61), &stream(0, 0, 0))?;
    assert_eq!(
        (&again["state"], &again["dropped"]),
        (&json!("live"), &json!(0))
    );
    // A stream delay sends nothing at first. That is not a fault.
    w.update(at(63), &stream(0, 0, 60))?;
    assert_eq!(w.update(at(65), &stream(0, 0, 120))?["state"], "live");
    assert!(w.update(at(66), &json!({})).is_err());
    Ok(())
}
#[test]
fn obs_connects_with_its_own_settings_and_nothing_is_kept() {
    let mut e = Evening::new();
    e.settings(true, "demo");
    assert_eq!(seen(&e.now()), ("waiting", false, true));
    // Open, and still loading its scenes.
    e.world.lock().busy = true;
    e.open_obs();
    assert_eq!(seen(&e.now()), ("waiting", false, true));
    e.world.lock().busy = false;
    let on = e.now();
    assert_eq!(seen(&on), ("connected", false, true));
    assert_eq!(on["collection"], "Rehearsal");
    assert_eq!(e.world.lock().tries, 1);
    // OBS and Selecta close and open again.
    e.close_obs();
    assert_eq!(seen(&e.now()), ("waiting", false, true));
    e.open_obs();
    assert_eq!(seen(&e.now()), ("connected", false, true));
    e.reopen_selecta();
    assert_eq!(seen(&e.now()), ("connected", false, true));
    for file in fs::read_dir(&e.desk.root).unwrap().flatten() {
        // The desk holds its own lock file.
        if file.path() != e.file()
            && let Ok(data) = fs::read(file.path())
        {
            assert!(!data.windows(4).any(|w| w == b"demo"), "{file:?}");
        }
    }
}
#[test]
fn a_changed_password_or_port_is_read_again() {
    let mut e = Evening::new();
    e.settings(true, "demo");
    e.open_obs();
    assert_eq!(seen(&e.now()), ("connected", false, true));
    e.close_obs();
    e.world.lock().password = "changed";
    e.port = Evening::new().port;
    e.settings(true, "changed");
    e.open_obs();
    e.now();
    assert_eq!(seen(&e.now()), ("connected", false, true));
    assert_eq!(e.world.lock().tries, 2);
}
#[test]
fn a_refused_password_is_tried_once_and_asked_for() {
    let mut e = Evening::new();
    e.settings(true, "demo");
    // Started with another one on the command line.
    e.world.lock().password = "another";
    e.open_obs();
    for _ in 0..3 {
        assert_eq!(seen(&e.now()), ("password", false, true));
    }
    assert_eq!(e.world.lock().tries, 1);
    assert_eq!(seen(&e.connect("wrong")), ("password", false, true));
    assert_eq!(seen(&e.connect("another")), ("connected", true, true));
    e.close_obs();
    assert_eq!(seen(&e.now()), ("waiting", true, true));
    e.open_obs();
    assert_eq!(seen(&e.now()), ("connected", true, true));
    // The next OBS has its own password again.
    e.close_obs();
    e.now();
    e.world.lock().password = "demo";
    e.open_obs();
    assert_eq!(seen(&e.now()), ("password", false, true));
    assert_eq!(seen(&e.now()), ("connected", false, true));
}
#[test]
fn a_portable_obs_is_asked_for_and_kept_until_selecta_closes() {
    let mut e = Evening::new();
    assert_eq!(seen(&e.now()), ("missing", false, true));
    let connect = json!({"action":"connect","port":e.port,"password":"demo"});
    let closed = e.desk.obs_control(&connect).unwrap_err().to_string();
    assert_eq!(closed, format!("No OBS on port {}", e.port));
    assert_eq!(seen(&e.now()), ("missing", false, true));
    e.open_obs();
    assert_eq!(seen(&e.connect("wrong")), ("password", false, true));
    assert_eq!(seen(&e.connect("demo")), ("connected", true, true));
    e.close_obs();
    let waiting = e.now();
    assert_eq!(seen(&waiting), ("waiting", true, true));
    assert_eq!(waiting["port"], e.port);
    e.act(json!({"action":"forget"}));
    assert_eq!(seen(&e.now()), ("missing", false, true));
    e.open_obs();
    assert_eq!(seen(&e.connect("demo")), ("connected", true, true));
    e.reopen_selecta();
    assert_eq!(seen(&e.now()), ("missing", false, true));
}
#[test]
fn a_server_that_is_off_in_obs_is_its_own_state() {
    let mut e = Evening::new();
    e.settings(false, "demo");
    assert_eq!(seen(&e.now()), ("disabled", false, true));
    e.settings(true, "demo");
    e.open_obs();
    assert_eq!(seen(&e.now()), ("connected", false, true));
}
#[test]
fn obs_without_a_password_connects() {
    let mut e = Evening::new();
    e.world.lock().password = "";
    e.settings(true, "left over");
    e.open_obs();
    assert_eq!(seen(&e.now()), ("connected", false, true));
}
#[test]
fn another_program_on_the_port_is_only_waiting() {
    use std::io::Write;
    let mut e = Evening::new();
    e.settings(true, "demo");
    for answer in [
        &b""[..],
        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n",
    ] {
        let other = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, e.port)).unwrap();
        let task = std::thread::spawn(move || {
            let (mut socket, _) = other.accept().unwrap();
            socket.write_all(answer).unwrap();
            socket
        });
        let start = Instant::now();
        assert_eq!(seen(&e.now()), ("waiting", false, true));
        assert!(start.elapsed() < Duration::from_secs(5));
        drop(task.join().unwrap());
    }
    e.open_obs();
    assert_eq!(seen(&e.now()), ("connected", false, true));
}
#[test]
fn settings_that_cannot_be_read_never_show_their_text_or_lock_the_dj_out() {
    let mut e = Evening::new();
    e.open_obs();
    for damaged in [
        r#"{"server_port":"demo"}"#,
        r#"{"server_password":"demo"#,
        "",
    ] {
        fs::write(e.file(), damaged).unwrap();
        let now = e.now();
        assert_eq!(seen(&now), ("waiting", false, false));
        assert!(!now.to_string().contains("demo"), "{now}");
    }
    // Typed instead, also after OBS closes and opens.
    assert_eq!(seen(&e.connect("demo")), ("connected", true, true));
    e.close_obs();
    assert_eq!(seen(&e.now()), ("waiting", true, true));
    e.open_obs();
    assert_eq!(seen(&e.now()), ("connected", true, true));
    // Whole again.
    e.act(json!({"action":"forget"}));
    e.close_obs();
    e.settings(true, "demo");
    e.now();
    e.open_obs();
    assert_eq!(seen(&e.now()), ("connected", false, true));
}
#[test]
fn a_password_changed_or_dropped_while_connected_is_followed() {
    let mut e = Evening::new();
    e.settings(true, "demo");
    e.open_obs();
    assert_eq!(seen(&e.now()), ("connected", false, true));
    // OBS restarts its server faster than Selecta looks.
    e.world.lock().password = "changed";
    e.open_obs();
    e.now();
    assert_eq!(seen(&e.now()), ("password", false, true));
    e.settings(true, "changed");
    assert_eq!(seen(&e.now()), ("connected", false, true));
    // An OBS with another password asks for none any more.
    e.world.lock().password = "another";
    e.open_obs();
    e.now();
    assert_eq!(seen(&e.now()), ("password", false, true));
    e.world.lock().password = "";
    e.open_obs();
    assert_eq!(seen(&e.connect("")), ("connected", true, true));
}
#[test]
fn the_title_bar_follows_obs_and_the_page_through_a_whole_night() -> Result<()> {
    use visuals_status::{Kind, State};
    let dir = tempfile::tempdir()?;
    let (_desk, link) = stage::for_test(dir.path());
    let base = url::Url::parse(link.addr())?;
    let ours = format!("{base}?live=orbit&build=1");
    let world = World::with_stage(&base, &ours);
    let (mut port, mut peer) = open_obs(&world);
    let mut control = Control::default();
    let mut poll = polls(&link, &base);
    assert_eq!(poll(&mut control, port, 1, true).state, State::Ready);
    let on = "paints=60&visible=1&active=1&streaming=0&recording=0";
    let mut tab = Tab::open(&base);
    assert_eq!(poll(&mut control, port, 1, true).state, State::Ready);
    tab.report(on);
    assert_eq!(poll(&mut control, port, 1, true).state, State::InObs);
    assert!(control.socket.is_some());
    world.lock().stream = stream(1000, 0, 30);
    assert_eq!(poll(&mut control, port, 1, true).state, State::OnAir);

    // Nothing is called a fault in the first seconds.
    poll(&mut control, port, 20, true);

    // Another scene, and back.
    {
        let mut w = world.lock();
        w.program = "camera";
        w.sources[0].2 = false;
    }
    tab.report("paints=0&visible=0&active=0&streaming=1&recording=0");
    let away = poll(&mut control, port, 3, true);
    assert_eq!((away.state, away.kind), (State::Ready, None));
    assert_eq!(away.text, "Another scene is live in OBS.");
    {
        let mut w = world.lock();
        w.program = "stage";
        w.sources[0].2 = true;
    }
    tab.report(on);
    assert_eq!(poll(&mut control, port, 1, true).state, State::OnAir);

    // Hidden inside a group in a scene inside the live scene.
    world.lock().hide_in_group();
    tab.report("paints=0&visible=0&active=0&streaming=1&recording=0");
    let hidden = poll(&mut control, port, 7, true);
    assert_eq!((hidden.kind, hidden.serious), (Some(Kind::Hidden), false));
    world.lock().sources[0].2 = true;
    tab.report(on);
    assert_eq!(poll(&mut control, port, 3, true).state, State::OnAir);

    // The page freezes. A refresh in OBS brings a new one.
    std::thread::sleep(Duration::from_millis(5));
    let frozen = poll(&mut control, port, 20, false);
    assert_eq!((frozen.kind, frozen.serious), (Some(Kind::Frozen), true));
    drop(tab);
    while link.pages().0.iter().any(|p| p.obs) {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(poll(&mut control, port, 1, true).kind, Some(Kind::NoPage));
    tab = Tab::open(&base);
    tab.report(on);
    assert_eq!(poll(&mut control, port, 3, true).state, State::OnAir);

    // OBS answers nothing while it changes collection.
    world.lock().busy = true;
    assert_eq!(poll(&mut control, port, 10, true).state, State::OnAir);
    // It can't go on repeating that. The page has not said where it is.
    control.found.as_mut().unwrap().0 -= ANSWER;
    tab.report("paints=60");
    let refusing = poll(&mut control, port, 3, true);
    assert_eq!(refusing.state, State::Ready, "{refusing:?}");
    world.lock().busy = false;
    tab.report(on);
    assert_eq!(poll(&mut control, port, 1, true).state, State::OnAir);

    // The source has a look of its own, and draws it well.
    world.lock().sources[0].1 = format!("{base}?layout=old-set");
    control.listed = None;
    let fixed = poll(&mut control, port, 6, true);
    assert_eq!((fixed.kind, fixed.serious), (Some(Kind::OldLook), true));
    assert_eq!(fixed.action, Some("Press Repair"));
    assert_eq!(control.added(), ["orbit"]);

    // The source still has an address from before.
    drop(tab);
    world.lock().sources[0].1 = format!("http://127.0.0.1:1234/{}/?live=orbit", "ab".repeat(16));
    wait_for_pages_to_close(&link);
    let address = poll(&mut control, port, 6, true);
    assert_eq!((address.kind, address.serious), (Some(Kind::Address), true));

    // Deleted in OBS.
    world.lock().sources.remove(0);
    let deleted = poll(&mut control, port, 3, true);
    assert_eq!(deleted.state, State::Ready);
    assert_eq!(deleted.text, "Not in OBS yet. Press Add to OBS.");
    assert_eq!(control.added(), [""; 0]);
    world.lock().sources.push(("orbit", ours, true));
    tab = Tab::open(&base);
    tab.report(on);
    assert_eq!(poll(&mut control, port, 3, true).state, State::OnAir);

    // OBS goes away mid-stream, and comes back by itself.
    world.lock().closed = true;
    peer.join().unwrap();
    drop(tab);
    wait_for_pages_to_close(&link);
    let lost = poll(&mut control, 1, 6, true);
    assert_eq!((lost.kind, lost.serious), (Some(Kind::Lost), true));
    (port, peer) = open_obs(&world);
    tab = Tab::open(&base);
    tab.report(on);
    assert_eq!(poll(&mut control, port, 3, true).state, State::OnAir);

    // The stream stops, then OBS closes. That is a normal end.
    world.lock().stream = json!({"outputActive":false});
    assert_eq!(poll(&mut control, port, 1, true).state, State::InObs);
    world.lock().closed = true;
    peer.join().unwrap();
    drop(tab);
    wait_for_pages_to_close(&link);
    let closed = poll(&mut control, 1, 30, true);
    assert_eq!(closed.state, State::Ready);
    assert_eq!(closed.text, "OBS is closed or not connected.");
    Ok(())
}
#[test]
fn a_busy_obs_repeats_its_last_answer_and_keeps_its_connection() -> Result<()> {
    let named = json!({"currentSceneCollectionName":"Rehearsal"});
    let (port, peer) = fake_obs(vec![
        stream(1000, 0, 30),
        Value::Null,
        named,
        Value::Null,
        stream(2000, 0, 60),
    ]);
    let mut control = Control {
        socket: Some(Connection::connect(port, b"demo")?),
        ..Default::default()
    };
    let live = control.stream();
    assert_eq!(live["state"], "live");
    assert_eq!(control.stream(), live);
    // The OBS page asks for the collection on the same connection.
    assert_eq!(control.collection().as_deref(), Some("Rehearsal"));
    assert_eq!(control.collection().as_deref(), Some("Rehearsal"));
    assert_eq!(control.stream()["state"], "live");
    peer.join().unwrap();
    assert_eq!(control.collection(), None);
    assert!(control.socket.is_none());
    Ok(())
}
#[test]
fn a_lost_connection_is_retried_while_live_if_the_password_is_saved() -> Result<()> {
    let (port, peer) = fake_obs(vec![stream(1000, 0, 30)]);
    let mut control = Control {
        socket: Some(Connection::connect(port, b"demo")?),
        ..Default::default()
    };
    control.stream();
    peer.join().unwrap();
    let (port, peer) = fake_obs(vec![stream(2000, 0, 60), json!({"outputActive":false})]);
    let saved = || Ok(Some(((port, Zeroizing::new("demo".into())), true)));
    control.apart = "waiting";
    let lost = control.stream();
    assert_eq!(
        (&lost["state"], &lost["retrying"]),
        (&json!("lost"), &json!(true))
    );
    control.dial(saved);
    assert_eq!(control.stream()["state"], "live");
    assert_eq!(control.stream()["state"], "stopped");
    peer.join().unwrap();
    assert_eq!(control.stream()["state"], "stopped");
    // Tries are five seconds apart.
    control.watch.started = Some(Instant::now());
    control.dial(|| Ok(None));
    assert_eq!(control.stream()["retrying"], false);
    control.dial(|| panic!("too soon"));
    Ok(())
}
#[test]
fn losing_obs_while_live_is_reported() -> Result<()> {
    assert_eq!(Control::default().stream(), Value::Null);
    let (port, peer) = fake_obs(vec![stream(1000, 0, 30)]);
    let mut control = Control {
        socket: Some(Connection::connect(port, b"demo")?),
        ..Default::default()
    };
    assert_eq!(control.stream()["state"], "live");
    peer.join().unwrap();
    assert_eq!(control.stream()["state"], "lost");
    assert!(control.socket.is_none());
    assert_eq!(control.stream()["state"], "lost");
    // Back again after the stream ended.
    let (port, peer) = fake_obs(vec![json!({"outputActive":false})]);
    control.socket = Some(Connection::connect(port, b"demo")?);
    assert_eq!(control.stream()["state"], "stopped");
    peer.join().unwrap();
    assert_eq!(control.stream()["state"], "stopped");
    Ok(())
}
#[test]
fn authenticates_without_plaintext_and_discards_server_error_comments() -> Result<()> {
    let server = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let port = server.local_addr()?.port();
    let peer = std::thread::spawn(move || {
        let stream = server.accept().unwrap().0;
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut socket = tungstenite::accept(stream).unwrap();
        socket
            .send(Message::text(
                json!({"op":0,"d":{"authentication":{"salt":"salt","challenge":"challenge"}}})
                    .to_string(),
            ))
            .unwrap();
        let text = socket.read().unwrap().into_text().unwrap();
        assert!(!text.contains("demo-password"));
        let identify: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            identify["d"]["authentication"],
            "LlA/OSfmr7ABNcGjiQyfWI3i35igAuHzBiTXCrgP05k="
        );
        assert_eq!(identify["d"]["eventSubscriptions"], 0);
        socket
            .send(Message::text(r#"{"op":2,"d":{"negotiatedRpcVersion":1}}"#))
            .unwrap();
        let request: Value =
            serde_json::from_str(&socket.read().unwrap().into_text().unwrap()).unwrap();
        socket.send(Message::text(json!({"op":7,"d":{"requestId":request["d"]["requestId"],"requestType":"GetSceneCollectionList","requestStatus":{"result":false,"code":600,"comment":"demo-password http://127.0.0.1/private"}}}).to_string())).unwrap();
    });
    let mut client = Connection::connect(port, b"demo-password")?;
    let error = collection(&mut client).unwrap_err().to_string();
    peer.join().unwrap();
    assert!(error.contains("600"));
    assert!(!error.contains("demo-password") && !error.contains("http"));
    Ok(())
}
