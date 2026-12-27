use super::*;

#[test]
fn levels_gate_requests_and_off_or_stop_rotate_the_address() {
    let (root, desk) = desk("gate");
    assert!(desk.agent.flashes().is_none());
    let watch = level(&desk, json!({"level": "watch"}));
    let url = watch["url"].as_str().unwrap().to_owned();
    let (status, state) = call(&url, "GET", "state", None, None);
    assert_eq!(status, 200);
    let count = desk.mode.lock().session().unwrap().planned().decks.len();
    assert_eq!(state["decks"].as_array().unwrap().len(), count);
    assert_eq!(state["decks"][count - 1]["deck"], count);
    let (status, body) = call(&url, "POST", "do", Some(json!({"actions": []})), None);
    assert_eq!(status, 403);
    assert!(
        body["error"].as_str().unwrap().contains("Choose Play"),
        "{body}"
    );
    assert_eq!(call(&url, "GET", "state", None, Some("localhost")).0, 404);
    let wrong = url.replace(&token(&url), &"0".repeat(32));
    assert_eq!(call(&wrong, "GET", "state", None, None).0, 404);
    assert!(
        desk.dispatch(json!({"cmd": "agent", "level": "edit"}))
            .is_err()
    );
    // Below Full the library stays read-only.

    level(&desk, json!({"level": "play"}));
    let (status, body) = call(
        &url,
        "POST",
        "do",
        Some(json!({"actions": [{"cmd": "cues"}]})),
        None,
    );
    assert_eq!(status, 400);
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("\"cues\" is refused"),
        "{body}"
    );
    let (status, body) = call(
        &url,
        "POST",
        "do",
        Some(json!({"actions": [{"op": "grid", "side": 0}]})),
        None,
    );
    assert_eq!(status, 400);
    assert!(
        body["error"].as_str().unwrap().contains("beatgrid"),
        "{body}"
    );
    let many = vec![json!({"op": "fader", "side": 0, "value": 1}); ACTIONS + 1];
    assert_eq!(
        call(&url, "POST", "do", Some(json!({"actions": many})), None).0,
        429
    );
    let (status, list) = call(&url, "GET", "controls", None, None);
    assert_eq!(status, 200);
    assert_eq!(list["controls"].as_array().unwrap().len(), OPS.len());

    // Stop: back to Watch on a new address; the old one is refused.
    let stopped = level(&desk, json!({"stop": true}));
    assert_eq!(stopped["level"], "watch");
    let url2 = stopped["url"].as_str().unwrap().to_owned();
    assert_ne!(token(&url2), token(&url));
    assert_eq!(call(&url, "GET", "state", None, None).0, 404);
    assert_eq!(call(&url2, "GET", "state", None, None).0, 200);

    // Off: no listener, and the saved token is new.
    let off = level(&desk, json!({"level": "off"}));
    assert!(off["url"].is_null());
    assert_eq!(call(&url2, "GET", "state", None, None).0, 0);
    let saved: (u16, String) =
        serde_json::from_slice(&fs::read(root.path().join("Data/agent-local.json")).unwrap())
            .unwrap();
    assert_ne!(saved.1, token(&url2));
    let url3 = level(&desk, json!({"level": "watch"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(token(&url3), saved.1);

    // About 50 requests a second, then 429. The limit's clock stands still,
    // so these count as one instant however long they take.
    if let Some(link) = &desk.agent.inner.lock().link {
        *link.shared.bucket.lock() = Bucket::new(Instant::now() + Duration::from_secs(3600));
    }
    let codes: Vec<u16> = (0..6)
        .map(|_| {
            let url = url3.clone();
            thread::spawn(move || {
                (0..20)
                    .map(|_| call(&url, "GET", "controls", None, None).0)
                    .collect::<Vec<_>>()
            })
        })
        .collect::<Vec<_>>()
        .into_iter()
        .flat_map(|t| t.join().unwrap())
        .collect();
    let count = |code| codes.iter().filter(|&&c| c == code).count();
    assert_eq!((count(200), count(429)), (50, 70), "{codes:?}");
    level(&desk, json!({"level": "off"}));
}

#[test]
fn an_agent_loads_mixes_and_plays_through_the_control_path() {
    let (_root, desk) = desk("play");
    let url = level(&desk, json!({"level": "play"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    let get = |path: &str| call(&url, "GET", path, None, None);
    let post = |path: &str, body: Value| call(&url, "POST", path, Some(body), None);

    let (status, lib) = get("library?q=&limit=10");
    assert_eq!(status, 200);
    let tracks = lib["tracks"].as_array().unwrap().clone();
    assert_eq!(tracks.len(), 2);
    assert!(tracks.iter().all(|t| t.get("path").is_none()));
    let one = tracks[0]["id"].as_str().unwrap().to_owned();
    let two = tracks[1]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        get(&format!(
            "library?q={}",
            tracks[1]["title"].as_str().unwrap()
        ))
        .1["tracks"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // Free decks are chosen in order; the caller waits for Ready.
    let (status, a) = post("load", json!({"id": one}));
    assert_eq!((status, a["deck"].clone()), (200, json!(1)), "{a}");
    let (_, b) = post("load", json!({"id": two}));
    assert_eq!(b["deck"], 2, "{b}");
    for deck in [1, 2] {
        let (_, w) = post(
            "wait",
            json!({"until": {"deck_ready": {"deck": deck}}, "timeout_ms": 10000}),
        );
        assert_eq!(w["met"], true, "{w}");
    }
    // Loading the same track again is a new load, and the copy it replaces
    // does not count as ready.
    let (_, again) = post("load", json!({"id": one, "deck": 1}));
    assert!(again["rev"].as_u64() > a["rev"].as_u64(), "{a} {again}");
    let (_, w) = post(
        "wait",
        json!({"until": {"deck_ready": {"deck": 1}}, "timeout_ms": 10000}),
    );
    assert_eq!(w["met"], true, "{w}");
    let (_, late) = post(
        "wait",
        json!({"until": {"frame": u64::MAX / 2}, "timeout_ms": 100}),
    );
    assert_eq!(late["met"], false);
    assert_eq!(
        post("wait", json!({"until": {"frame": 1}, "timeout_ms": 60001})).0,
        400
    );

    // Faders and EQ read back from the planned board.
    let (status, done) = post(
        "do",
        json!({"tint": "#3366ff", "actions": [
            {"op": "fader", "side": 0, "value": 0.25},
            {"op": "low", "side": 1, "value": 0.5},
            {"op": "high", "side": 1, "value": 7},
        ]}),
    );
    assert_eq!(status, 200, "{done}");
    assert_eq!(done["results"][0]["value"], 0.25);
    assert_eq!(done["results"][1]["value"], 0.5);
    assert_eq!(done["results"][2]["value"], 2.0, "clamped");
    let state = get("state").1;
    assert_eq!(state["decks"][0]["mixer"]["fader"], 0.25);
    assert_eq!(
        state["decks"][1]["mixer"]["low"], 0.5,
        "{}",
        state["decks"][1]["mixer"]
    );
    assert_eq!(state["decks"][0]["track"]["id"], one);

    // A refused batch does nothing at all.
    let (status, _) = post(
        "do",
        json!({"actions": [
            {"op": "fader", "side": 0, "value": 0.9},
            {"op": "beat_jump", "side": 0, "value": 0.5},
        ]}),
    );
    assert_eq!(status, 400);
    assert_eq!(get("state").1["decks"][0]["mixer"]["fader"], 0.25);

    // Start, move, stop.
    let (_, started) = post("do", json!({"actions": [{"op": "play", "side": 0}]}));
    assert_eq!(started["results"][0]["value"]["playing"], true, "{started}");
    let (_, moved) = post(
        "wait",
        json!({"until": {"deck_at": {"deck": 1, "pos": 0.2}}, "timeout_ms": 5000}),
    );
    assert_eq!(moved["met"], true, "{moved}");
    let (_, stopped) = post("do", json!({"actions": [{"op": "pause", "side": 0}]}));
    assert_eq!(stopped["results"][0]["value"]["playing"], false);
    assert_eq!(get("state").1["decks"][0]["playing"], false);

    // A human change always lands and is told apart from the agent's.
    let d = desk.mode.lock().session().unwrap().planned().decks[1];
    desk.dispatch(json!({"cmd": "control", "via": "mouse", "change": {"op": "fader", "side": 1, "value": 0.7, "id": d.id, "rev": d.rev}}))
        .unwrap();
    let (_, events) = get("events?after=0&wait_ms=1000");
    let list = events["events"].as_array().unwrap();
    assert!(
        list.iter()
            .any(|e| e["who"] == "agent" && e["op"] == "fader" && e["deck"] == 1)
    );
    assert!(
        list.iter()
            .any(|e| e["who"] == "mouse" && e["op"] == "fader" && e["deck"] == 2)
    );
    let last = events["last"].as_u64().unwrap();
    let (_, none) = get(&format!("events?after={last}&wait_ms=50"));
    assert!(none["events"].as_array().unwrap().is_empty());

    // The UI snapshot carries the flash for a moment. Set the moment: the
    // requests above can take longer than a flash lasts.
    let flashed = |at: Instant| {
        for f in desk.agent.flashes.lock().iter_mut() {
            f.at = at;
        }
    };
    flashed(Instant::now() + Duration::from_secs(3600));
    let snap = desk.dispatch(json!({"cmd": "snapshot"})).unwrap();
    assert_eq!(snap["agent_enabled"], true);
    let flashes = snap["agent_flash"].as_array().unwrap();
    assert!(
        flashes
            .iter()
            .any(|f| f["target"] == "a.fader" && f["tint"] == "#3366ff"),
        "{flashes:?}"
    );
    assert!(flashes.iter().any(|f| f["target"] == "a.load"));
    flashed(Instant::now().checked_sub(FLASH * 2).unwrap());
    let snap = desk.dispatch(json!({"cmd": "snapshot"})).unwrap();
    assert!(snap["agent_flash"].is_null(), "{}", snap["agent_flash"]);

    let (status, track) = get(&format!("track/{one}?analysis=1"));
    assert_eq!(status, 200, "{track}");
    assert_eq!(track["id"], one);
    assert!(track["cues"]["hot"].is_array() && track.get("path").is_none());
    assert!(track["analysis"].is_object());
    assert_eq!(get("track/nothex").0, 400);
    level(&desk, json!({"level": "off"}));
}

#[test]
fn polling_state_never_drains_the_ui_levels() {
    let (_root, desk) = desk("levels");
    level(&desk, json!({"level": "watch"}));
    {
        let mode = desk.mode.lock();
        mode.session().unwrap().live.lock().mix.levels.master = 0.77;
    }
    for _ in 0..20 {
        desk.agent_state().unwrap();
    }
    let snap = desk.dispatch(json!({"cmd": "snapshot"})).unwrap();
    let master = snap["view"]["levels"]["master"].as_f64().unwrap();
    assert!(
        master >= 0.77 - 1e-6,
        "the agent took the UI's peak: {master}"
    );
    level(&desk, json!({"level": "off"}));
}

#[test]
fn app_actions_require_play_are_claimed_once_and_expire_on_stop() {
    let (_dir, desk) = desk("bridge");
    let url = level(&desk, json!({"level":"watch"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    for path in ["scene", "click"] {
        assert_eq!(call(&url, "POST", path, Some(json!({})), None).0, 403);
    }
    level(&desk, json!({"level":"play"}));
    desk.agent.pending_id();
    for path in ["scene", "click", "ui", "visuals"] {
        let url = url.clone();
        let client = thread::spawn(move || {
            call(
                &url,
                if path == "ui" || path == "visuals" {
                    "GET"
                } else {
                    "POST"
                },
                path,
                Some(json!({"name":"prism"})),
                None,
            )
        });
        let (id, command) = claim_window_request(&desk);
        assert_eq!(command["route"], path);
        assert!(desk.agent.bridge(&json!({"claim":id})).is_err());
        desk.agent
            .bridge(&json!({"finish":id,"result":{"done":true}}))
            .unwrap();
        // The desk adds what the title bar shows. Nothing was asked yet here.
        let expected = if path == "visuals" {
            json!({"done":true,"status":null,"output":null})
        } else {
            json!({"done":true})
        };
        assert_eq!(client.join().unwrap(), (200, expected));
    }
    let client = thread::spawn(move || call(&url, "POST", "click", Some(json!({})), None));
    let (id, _) = claim_window_request(&desk);
    let request = json!({"agentRequest":id});
    desk.agent.check_action(&request).unwrap();
    level(&desk, json!({"level":"watch"}));
    assert!(desk.agent.check_action(&request).is_err());
    assert_ne!(client.join().unwrap().0, 200);
    assert!(desk.agent.pending_id().is_none());
}
