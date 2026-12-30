use super::*;
use std::sync::atomic::AtomicUsize;

#[test]
fn the_window_settings_document_stays_with_the_window() {
    for level in [Level::Watch, Level::Play, Level::Full] {
        for req in [
            json!({}),
            json!({"set":{"record.performance":true}}),
            json!({"shown":true}),
        ] {
            assert!(named("settings", &req, level).is_err());
        }
    }
}

#[test]
fn settings_are_typed_checked_and_gated_by_key() {
    use Level::*;
    let cmd = |k: &str, v: Value, l: Level| settings::command(k, &v, l, false, &json!(4));
    assert_eq!(
        cmd("sync", json!(true), Play).unwrap().unwrap(),
        json!({"cmd": "deck_setting", "setting": "sync", "on": true})
    );
    assert!(cmd("seek_timeout_ms", json!(1500), Full).unwrap().is_none());
    assert_eq!(
        cmd("analysis_bpm", json!({"min":null,"max":150}), Play)
            .unwrap()
            .unwrap(),
        json!({"cmd":"deck_setting","setting":"analysis_bpm","value":{"min":null,"max":150}})
    );
    assert!(cmd("analysis_bpm", json!({"min":200,"max":120}), Full).is_err());
    assert_eq!(
        cmd("speakers", json!(0.5), Full).unwrap().unwrap(),
        json!({"cmd": "speakers", "value": 0.5})
    );
    assert_eq!(
        cmd("updates", json!("notify"), Full).unwrap().unwrap()["policy"],
        "notify"
    );
    assert_eq!(
        cmd("stem_cache", json!(8), Full).unwrap().unwrap(),
        json!({"cmd": "stem_cache", "limit": 8})
    );
    assert_eq!(
        settings::command("audio_outputs", &json!({"main": ""}), Full, true, &json!(4))
            .unwrap()
            .unwrap()["cmd"],
        "audio"
    );
    assert!(
        cmd("view.zoom", json!(8), Play).unwrap().is_none(),
        "window keys pass on"
    );
    for (key, value, level, why) in [
        ("sync", json!(1), Play, "true or false"),
        // Live-set safety rails stay with the DJ below Full.
        ("confirm_close", json!(false), Play, "needs Full"),
        ("live_eject", json!(true), Play, "needs Full"),
        ("keep_in_tray", json!(true), Play, "needs Full"),
        ("tray_ask", json!(false), Play, "needs Full"),
        ("start_with_windows", json!(true), Play, "needs Full"),
        ("audio_outputs", json!({"main": ""}), Full, "confirm"),
        ("speakers", json!(0.5), Play, "needs Full"),
        ("speakers", json!(2), Full, "0 to 1"),
        ("updates", json!("daily"), Full, "auto, notify, off"),
        ("stem_cache", json!(3), Full, "1, 2, 4, 8, 16 or 0"),
        ("stem_cache", json!(2), Full, "confirm"),
        ("audio_outputs", json!("Speakers"), Full, "JSON object"),
        ("previews", json!("on"), Full, "true or false"),
    ] {
        let e = cmd(key, value.clone(), level).unwrap_err().to_string();
        assert!(e.contains(why), "{key} {value}: {e}");
    }
    assert!(settings::command("stem_cache", &json!(2), Full, true, &json!(4)).is_ok());

    let (_root, desk) = desk("settings");
    let url = level(&desk, json!({"level": "watch"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    let (status, read) = call(&url, "GET", "settings", None, None);
    assert_eq!(status, 200, "{read}");
    let rows = read["settings"].as_array().unwrap();
    for key in [
        "sync",
        "speakers",
        "stem_cache",
        "audio_outputs",
        "updates",
        "usage_analytics",
        "keep_in_tray",
        "tray_ask",
        "start_with_windows",
    ] {
        let r = rows.iter().find(|r| r["key"] == key).unwrap();
        assert!(
            r["type"].is_string() && r["section"].is_string() && !r["value"].is_null(),
            "{r}"
        );
    }
    assert!(read["refused"]["agent"].is_string());
    assert_eq!(
        call(&url, "POST", "settings", Some(json!({"sync": true})), None).0,
        403
    );
    level(&desk, json!({"level": "play"}));
    // One refusal and nothing changes.
    let (status, body) = call(
        &url,
        "POST",
        "settings",
        Some(json!({"sync": true, "speakers": 0.2})),
        None,
    );
    assert_eq!(status, 403, "{body}");
    assert!(!desk.preferences.get().sync);
    let (status, body) = call(
        &url,
        "POST",
        "settings",
        Some(json!({"sync": true, "smart_load": true, "tint": "#ff00aa"})),
        None,
    );
    assert_eq!(status, 200, "{body}");
    let row = |body: &Value, key: &str| {
        body["settings"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["key"] == key)
            .unwrap()["value"]
            .clone()
    };
    assert_eq!(
        (row(&body, "sync"), row(&body, "smart_load")),
        (json!(true), json!(true))
    );
    assert!(desk.preferences.get().sync);
    for value in [
        json!({"record.minimumBars":2}),
        json!({"record.review":false}),
    ] {
        let (status, body) = call(&url, "POST", "settings", Some(value), None);
        assert_eq!(status, 403, "{body}");
    }
    // The DJ's view of agent moves is not the agent's to hide at Play.
    let (status, body) = call(
        &url,
        "POST",
        "settings",
        Some(json!({"view.agentMoves": false})),
        None,
    );
    assert_eq!(status, 403, "{body}");
    let flashed = desk.agent.flashes().unwrap();
    assert!(
        flashed
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["target"] == "load-sync" && f["tint"] == "#ff00aa"),
        "{flashed}"
    );
    level(&desk, json!({"level": "full"}));
    let (status, body) = call(
        &url,
        "POST",
        "settings",
        Some(json!({"speakers": 0.25, "previews": false})),
        None,
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(row(&body, "speakers"), json!(0.25));
    assert_eq!(row(&body, "previews"), json!(false));
    assert_eq!(desk.preferences.get().speakers, 0.25);
    level(&desk, json!({"level": "off"}));
}

/// Recording, the OBS feed and quitting, solo.
#[test]
fn quitting_names_what_it_cuts_off_and_needs_confirm() {
    let (_root, desk) = desk("quit");
    let url = level(&desk, json!({"level": "full"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    let post = |path: &str, body: Value| call(&url, "POST", path, Some(body), None);
    let closed = Arc::new(AtomicUsize::new(0));
    assert_eq!(post("quit", json!({})).0, 400, "no window yet");
    let count = closed.clone();
    desk.on_quit(move || {
        count.fetch_add(1, Ordering::SeqCst);
    });

    // The feed goes on and off by key, and the address stays private.
    let (status, on) = post("settings", json!({"obs.output": true}));
    assert_eq!(
        (status, &on["settings"][0]["value"]),
        (200, &json!(true)),
        "{on}"
    );
    assert!(desk.obs.lock().is_some() && !on.to_string().contains("http"));
    let (status, off) = post("settings", json!({"obs.output": false}));
    assert!(status == 400 && off["error"].as_str().unwrap().contains("confirm"));
    assert!(desk.obs.lock().is_some());
    assert_eq!(
        post("settings", json!({"obs.output": false, "confirm": true})).0,
        200
    );
    assert!(desk.obs.lock().is_none());

    assert_eq!(
        post("record", json!({"action": "stop", "confirm": true})).0,
        400
    );
    let (status, started) = post("record", json!({"action": "start"}));
    assert_eq!(status, 200, "{started}");
    let (status, refused) = post("quit", json!({}));
    assert_eq!(status, 400);
    assert!(
        refused["error"].as_str().unwrap().contains("recording"),
        "{refused}"
    );
    let (status, refused) = post("record", json!({"action": "stop"}));
    assert!(status == 400 && refused["error"].as_str().unwrap().contains("confirm"));
    let (_, saved) = post("record", json!({"action": "stop", "confirm": true}));
    assert_eq!(saved["saved"], started["recording"], "{saved}");

    // Line inputs and an open microphone sound without a playing deck.
    let driver = desk.audio.drivers().unwrap().remove(0);
    let device = desk.audio.inspect(driver).unwrap();
    let patch = json!({
        "frames": device.preferred, "device": device, "master": 0, "phones": null, "booth": null,
        "channels": [null, 0, null, null, null, null, null, null], "mic": 8,
    });
    desk.audio.status.lock().choice.asio = Some(serde_json::from_value(patch).unwrap());
    desk.audio.local_control("input", 1, 1.).unwrap();
    desk.audio.local_control("mic", 0, 1.).unwrap();
    let (status, refused) = post("quit", json!({}));
    let why = refused["error"].as_str().unwrap_or_default();
    assert!(
        status == 400
            && why.contains("deck 2 is playing an outside input")
            && why.contains("microphone is on"),
        "{refused}"
    );
    desk.audio.local_control("input", 1, 0.).unwrap();
    desk.audio.local_control("mic", 0, 0.).unwrap();

    assert!(!desk.agent_quitting(), "a refusal never skips the question");
    // An automatic recording is saved on the way out and cuts nothing off.
    let auto = selecta_engine::take::Recorder::prepare_session(
        desk.take_dir("take-1000-aaaa").unwrap(),
        true,
        false,
        Actor::Solo,
        true,
    );
    if let Mode::Active(s) = &*desk.mode.lock() {
        s.live.lock().recorder = Some(auto.unwrap());
    }
    let (status, answer) = post("quit", json!({}));
    assert_eq!((status, &answer["cut_off"]), (200, &json!([])), "{answer}");
    let from = Instant::now();
    while closed.load(Ordering::SeqCst) == 0 {
        assert!(from.elapsed() < Duration::from_secs(5));
        thread::sleep(POLL);
    }
    assert!(
        desk.agent_quitting() && !desk.agent_quitting(),
        "asked once"
    );
    level(&desk, json!({"level": "off"}));
}

/// The app's own dialogs go through the window; going ahead needs confirm.
#[test]
fn dialogs_are_read_and_answered_through_the_window() {
    for keep in ["Cancel", "close", "No", "Keep mixing", "Stay in the room"] {
        assert!(session::dismisses(keep), "{keep}");
    }
    for go in [
        "Close Selecta",
        // Closes the window and stops the sound.
        "Keep in tray",
        "Yes",
        "OK",
        "Leave and review",
        "Open",
        "Note",
    ] {
        assert!(!session::dismisses(go), "{go}");
    }
    let (_root, desk) = desk("dialog");
    let url = level(&desk, json!({"level": "full"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    desk.agent.pending_id();
    let (status, refused) = call(&url, "POST", "dialog", Some(json!({"button": "Yes"})), None);
    assert!(status == 400 && refused["error"].as_str().unwrap().contains("confirm"));
    let client = thread::spawn(move || {
        let body = json!({"button": "Yes", "title": "Leave?", "confirm": true});
        call(&url, "POST", "dialog", Some(body), None)
    });
    let (id, command) = claim_window_request(&desk);
    assert_eq!(
        command,
        json!({"route": "dialog", "input":
            {"level": "full", "button": "Yes", "title": "Leave?", "confirm": true}})
    );
    desk.agent
        .bridge(&json!({"finish": id, "result": {"answered": "Yes"}}))
        .unwrap();
    assert_eq!(client.join().unwrap(), (200, json!({"answered": "Yes"})));
    level(&desk, json!({"level": "off"}));
}

/// `view.*` keys go to the window, which applies them like its own menus.
#[test]
fn window_settings_round_trip_through_the_bridge() {
    let (_root, desk) = desk("view");
    let url = level(&desk, json!({"level": "play"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    desk.agent.pending_id();
    let client = {
        let url = url.clone();
        thread::spawn(move || {
            call(
                &url,
                "POST",
                "settings",
                Some(json!({"view.zoom": 16})),
                None,
            )
        })
    };
    // Play the window: apply the change, then answer the read-back.
    let mut zoom = json!(8);
    let mut seen = vec![];
    while !client.is_finished() {
        if let Some(id) = desk.agent.pending_id()
            && let Ok(command) = desk.agent.bridge(&json!({"claim": id}))
        {
            assert_eq!(command["route"], "prefs");
            if let Some(v) = command["input"]["set"].get("view.zoom") {
                zoom = v.clone();
            }
            seen.push(command["input"].clone());
            let row =
                json!({"key": "view.zoom", "section": "view", "type": "choice", "value": zoom});
            desk.agent
                .bridge(&json!({"finish": id, "result": {"settings": [row]}}))
                .unwrap();
        }
        thread::sleep(POLL);
    }
    let (status, body) = client.join().unwrap();
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["settings"][0]["value"], 16, "{body}");
    assert_eq!(seen[0]["set"]["view.zoom"], 16);
    let (_, events) = call(&url, "GET", "events", None, None);
    assert!(
        events["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["cmd"] == "view" && e["what"] == "view.zoom" && e["who"] == "agent"),
        "{events}"
    );
    level(&desk, json!({"level": "off"}));
}

#[test]
fn events_report_setting_and_room_changes_and_who_made_them() {
    let (_root, desk) = desk("events");
    let url = level(&desk, json!({"level": "play"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    let before = desk.agent.revision();
    // The DJ changes a setting in the window...
    desk.dispatch(json!({"cmd": "deck_setting", "setting": "smart_load", "on": false}))
        .unwrap();
    // ...and an agent changes another.
    assert_eq!(
        call(&url, "POST", "settings", Some(json!({"lock": true})), None).0,
        200
    );
    assert!(desk.agent.revision() >= before + 2, "the window re-reads");
    let (_, read) = call(&url, "GET", "events", None, None);
    let events = read["events"].as_array().unwrap();
    let find = |who: &str, what: &str| {
        events
            .iter()
            .any(|e| e["cmd"] == "deck_setting" && e["who"] == who && e["what"] == what)
    };
    assert!(find("human", "smart_load"), "{read}");
    assert!(find("agent", "lock"), "{read}");
    // Reads are not changes; nothing private is copied.
    desk.dispatch(json!({"cmd": "updates"})).unwrap();
    desk.agent
        .note_command(&json!({"cmd": "join", "invite": "SECRET-CODE", "name": "x"}));
    let (_, read) = call(&url, "GET", "events", None, None);
    let text = read.to_string();
    assert!(!text.contains("SECRET-CODE"), "{text}");
    assert!(
        !read["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["cmd"] == "updates")
    );
    level(&desk, json!({"level": "off"}));
}
