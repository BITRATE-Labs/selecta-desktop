use super::*;
use std::{
    collections::BTreeSet,
    io::{Read, Write},
};

#[test]
fn controls_cover_every_op_and_names_round_trip() {
    for (i, &op) in OPS.iter().enumerate() {
        // Declaration order with no gaps, so no variant is left out.
        assert_eq!(op as usize, i, "{op:?} out of order in OPS");
        let row = row(op);
        let parsed: Op = serde_json::from_value(json!(row.name))
            .unwrap_or_else(|_| panic!("{} is not an engine op", row.name));
        assert_eq!(parsed, op);
        assert_eq!(
            row.agents,
            not_for_agents(op, Level::Play).is_none(),
            "{}",
            row.name
        );
    }
    assert_eq!(OPS.last(), Some(&Op::RiderMax));
    let list = controls();
    assert_eq!(list["controls"].as_array().unwrap().len(), OPS.len());
}

#[test]
fn every_flash_target_is_a_control_on_the_desk() {
    let actions: Value =
        serde_json::from_str(include_str!("../../../../src/midi-actions.json")).unwrap();
    let sources = [
        include_str!("../../../../src/deck.tsx"),
        include_str!("../../../../src/deck-tools.tsx"),
        include_str!("../../../../src/mixer.tsx"),
        include_str!("../../../../src/color-picker.tsx"),
        include_str!("../../../../src/mark-call.tsx"),
        include_str!("../../../../src/pads.tsx"),
        include_str!("../../../../src/track-parts.tsx"),
    ]
    .concat();
    let mut names = BTreeSet::new();
    for &op in &OPS {
        for value in [-1., 0., 1., 2., 3., 4., 6., 9.] {
            for side in 0..DECKS {
                if let Some(t) = flash_target(op, side, value) {
                    names.insert(t);
                }
            }
        }
    }
    assert!(names.contains("a.fader") && names.contains("d.play") && names.contains("mix.cross"));
    for target in names {
        let (zone, name) = target.split_once('.').unwrap();
        let known = if zone == "mix" {
            &actions["mix"][name]
        } else {
            assert!(crate::midi::deck_side(zone).is_some(), "{target}");
            &actions["deck"][name]
        };
        assert!(known.is_string(), "{target} is not a MIDI Learn control");
        // The element that carries this data-midi id is in the source.
        let stem = name.trim_end_matches(|c: char| c.is_ascii_digit());
        let found = if let Some(fx) = name.strip_prefix("fx") {
            sources.contains("\"mix.fx\"")
                && ["off", "filter", "space", "dub", "crush", "pitch", "noise"].contains(&fx)
        } else {
            sources.contains(&format!("\".{stem}\"")) || sources.contains(&format!("\"{stem}\""))
        };
        assert!(found, "no element for {target}");
    }
}

// --- In-process desk ---------------------------------------------------

fn wav(path: &Path, period: u32) {
    let samples = 48000u32 * 2;
    let mut out = fs::File::create_new(path).unwrap();
    for piece in [
        &b"RIFF"[..],
        &(36 + samples * 2).to_le_bytes(),
        b"WAVEfmt ",
        &16u32.to_le_bytes(),
        &1u16.to_le_bytes(),
        &1u16.to_le_bytes(),
        &48000u32.to_le_bytes(),
        &96000u32.to_le_bytes(),
        &2u16.to_le_bytes(),
        &16u16.to_le_bytes(),
        b"data",
        &(samples * 2).to_le_bytes(),
    ] {
        out.write_all(piece).unwrap();
    }
    let pcm: Vec<u8> = (0..samples)
        .flat_map(|i| (((i % period) as i16 - 100) * 110).to_le_bytes())
        .collect();
    out.write_all(&pcm).unwrap();
}
pub(in crate::desk) fn desk(name: &str) -> (tempfile::TempDir, Arc<Desk>) {
    let work = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work");
    fs::create_dir_all(&work).unwrap();
    let root = tempfile::tempdir_in(work).unwrap();
    wav(&root.path().join("One.wav"), 200);
    wav(&root.path().join("Two.wav"), 150);
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        format!("agent-{name}"),
    )
    .unwrap();
    assert_eq!(desk.lib.import(root.path()).unwrap().0, 2);
    let deadline = Instant::now() + Duration::from_secs(5);
    while !desk.audio.status.lock().running {
        assert!(Instant::now() < deadline, "virtual audio did not start");
        thread::sleep(Duration::from_millis(5));
    }
    (root, desk)
}
fn level(desk: &Arc<Desk>, mut v: Value) -> Value {
    v["cmd"] = json!("agent");
    desk.dispatch(v).unwrap()
}
/// (status, JSON body) for one request. `host` overrides the Host header.
fn call(
    url: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
    host: Option<&str>,
) -> (u16, Value) {
    let u = url::Url::parse(url).unwrap();
    let addr = format!("127.0.0.1:{}", u.port().unwrap());
    let Ok(mut s) = TcpStream::connect(&addr) else {
        return (0, Value::Null);
    };
    s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    // In one piece: a busy computer can pause this thread between writes.
    let request = format!(
        "{method} {}{path} HTTP/1.1\r\nHost: {}\r\nContent-Length: {}\r\n\r\n{body}",
        u.path(),
        host.unwrap_or(&addr),
        body.len()
    );
    s.write_all(request.as_bytes()).unwrap();
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    let status = out.get(9..12).and_then(|c| c.parse().ok()).unwrap_or(0);
    let json = out
        .split_once("\r\n\r\n")
        .and_then(|(_, b)| serde_json::from_str(b).ok())
        .unwrap_or(Value::Null);
    (status, json)
}
fn token(url: &str) -> String {
    url::Url::parse(url)
        .unwrap()
        .path()
        .trim_matches('/')
        .to_owned()
}

#[test]
fn a_bucket_allows_fifty_requests_a_second() {
    let start = Instant::now();
    let mut bucket = Bucket::new(start);
    let mut taken = |ms| {
        let now = start + Duration::from_millis(ms);
        (0..200).filter(|_| bucket.take(now)).count()
    };
    assert_eq!(
        [0, 0, 100, 1100, 60_000].map(&mut taken),
        [50, 0, 5, 50, 50]
    );
}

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
        let from = Instant::now();
        let id = loop {
            if let Some(id) = desk.agent.pending_id() {
                break id;
            }
            assert!(from.elapsed() < Duration::from_secs(3));
            thread::sleep(POLL);
        };
        let command = desk.agent.bridge(&json!({"claim":id})).unwrap();
        assert_eq!(command["route"], path);
        assert!(desk.agent.bridge(&json!({"claim":id})).is_err());
        desk.agent
            .bridge(&json!({"finish":id,"result":{"done":true}}))
            .unwrap();
        // The desk adds what the title bar shows. Nothing was asked yet here.
        let expected = if path == "visuals" {
            json!({"done":true,"status":null})
        } else {
            json!({"done":true})
        };
        assert_eq!(client.join().unwrap(), (200, expected));
    }
    let client = thread::spawn(move || call(&url, "POST", "click", Some(json!({})), None));
    let from = Instant::now();
    while desk.agent.pending_id().is_none() {
        assert!(from.elapsed() < Duration::from_secs(3));
        thread::sleep(POLL);
    }
    let id = desk.agent.pending_id().unwrap();
    desk.agent.bridge(&json!({"claim":id})).unwrap();
    let request = json!({"agentRequest":id});
    desk.agent.check_action(&request).unwrap();
    level(&desk, json!({"level":"watch"}));
    assert!(desk.agent.check_action(&request).is_err());
    assert_ne!(client.join().unwrap().0, 200);
    assert!(desk.agent.pending_id().is_none());
}

#[test]
fn launch_access_is_explicit_and_refuses_anything_else() {
    let args = |s: &str| s.split_whitespace().map(String::from).collect::<Vec<_>>();
    assert_eq!(launch_access(&[]).unwrap(), None);
    assert_eq!(
        launch_access(&args("--lab C:/x fresh")).unwrap(),
        None,
        "other launches are untouched"
    );
    for (text, want) in [
        ("--agent-access off", Level::Off),
        ("--agent-access watch", Level::Watch),
        ("--agent-access play", Level::Play),
        ("--agent-access full", Level::Full),
        ("--agent-access host", Level::Full),
    ] {
        assert_eq!(launch_access(&args(text)).unwrap(), Some(want), "{text}");
    }
    for bad in [
        "--agent-access",
        "--agent-access edit",
        "--agent-access HOST",
        "--agent-access play --agent-public",
        "--agent-access full extra",
        "--agent-access host --invite selecta://join/ABCDEF",
        "--invite selecta://join/ABCDEF --agent-access host",
    ] {
        assert!(launch_access(&args(bad)).is_err(), "{bad}");
    }
}

#[test]
fn the_level_is_remembered_per_profile_and_starts_off() {
    // A fresh profile stays Off: nothing turns access on by itself.
    let (root, desk) = desk("remember");
    let data = root.path().join("Data");
    desk.agent_start(&[]).unwrap();
    assert_eq!(desk.agent.level(), Level::Off);
    assert!(!data.join(SAVED).exists());
    // A choice in the app is saved; Stop is saved as Watch; Off too.
    level(&desk, json!({"level": "full"}));
    assert_eq!(saved_level(&data), Level::Full);
    level(&desk, json!({"stop": true}));
    assert_eq!(saved_level(&data), Level::Watch);
    level(&desk, json!({"level": "off"}));
    assert_eq!(saved_level(&data), Level::Off);
    // The command line sets it and saves it, like the app.
    desk.agent_start(&["--agent-access".into(), "play".into()])
        .unwrap();
    assert_eq!(
        (desk.agent.level(), saved_level(&data)),
        (Level::Play, Level::Play)
    );
    // Raised from outside the window: the DJ is told on screen.
    let told = desk.take_warning();
    assert!(told.as_str().unwrap().contains("now Play"), "{told}");
    // A second launch hands its level to this window.
    let (root2, args) = (data.clone(), vec!["--agent-access".into(), "watch".into()]);
    let second = thread::spawn(move || handoff(&root2, &args, true));
    let from = Instant::now();
    while desk.agent.level() != Level::Watch {
        assert!(
            from.elapsed() < Duration::from_secs(4),
            "hand-off not taken"
        );
        desk.agent_handoff();
        thread::sleep(Duration::from_millis(20));
    }
    assert!(second.join().unwrap().unwrap(), "handed over");
    assert_eq!(saved_level(&data), Level::Watch);
    assert_eq!(desk.take_warning(), json!(""), "lowering needs no notice");
    assert!(!handoff(&data, &[], true).unwrap(), "no flag, no hand-off");
    assert!(
        !handoff(&data, &["--agent-access".into(), "play".into()], false).unwrap(),
        "nothing running: this launch opens the window"
    );
    level(&desk, json!({"level": "off"}));
    drop(desk);

    // An earlier build saved "host": restored as Full at start.
    let (root, desk) = self::desk("restore");
    let data = root.path().join("Data");
    fs::write(data.join(SAVED), "\"host\"").unwrap();
    desk.agent_start(&[]).unwrap();
    assert_eq!(desk.agent.level(), Level::Full);
    assert_eq!(level(&desk, json!({}))["level"], "full");
    level(&desk, json!({"level": "off"}));
}

/// Every route at every level: refused below its level, reached at it.
#[test]
fn every_route_is_gated_at_each_level() {
    use Level::*;
    let routes: [(&str, &str, Level, Value); 29] = [
        ("GET", "state", Watch, Value::Null),
        ("GET", "controls", Watch, Value::Null),
        ("GET", "library", Watch, Value::Null),
        ("GET", "events", Watch, Value::Null),
        ("GET", "room", Watch, Value::Null),
        ("GET", "ui", Watch, Value::Null),
        ("GET", "visuals", Watch, Value::Null),
        ("GET", "settings", Watch, Value::Null),
        ("GET", "track/x", Watch, Value::Null),
        ("GET", "playlists", Watch, Value::Null),
        ("GET", "dialog", Watch, Value::Null),
        ("POST", "wait", Watch, json!({})),
        ("POST", "access", Watch, json!({})),
        ("POST", "settings", Play, json!({})),
        ("POST", "do", Play, json!({})),
        ("POST", "load", Play, json!({})),
        ("POST", "click", Play, json!({})),
        ("POST", "act", Play, json!({})),
        ("POST", "scene", Play, json!({})),
        ("GET", "sharing", Full, Value::Null),
        ("POST", "sharing", Full, json!({})),
        ("POST", "room/host", Full, json!({})),
        ("POST", "room/settings", Full, json!({})),
        ("POST", "room/person", Full, json!({})),
        ("POST", "room/leave", Full, json!({"nothing": 1})),
        ("POST", "playlists", Full, json!({})),
        ("POST", "dialog", Full, json!({})),
        ("POST", "record", Full, json!({})),
        ("POST", "quit", Full, json!({})),
    ];
    for (method, path, need, _) in &routes {
        let post = *method == "POST";
        assert_eq!(route_level(method, path), Some((*need, post)), "{path}");
    }
    assert_eq!(route_level("POST", "room/close"), None);
    assert!(Off < Watch && Watch < Play && Play < Full);
    let (_root, desk) = desk("routes");
    let url = level(&desk, json!({"level": "watch"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    for have in [Watch, Play, Full] {
        level(&desk, json!({ "level": have }));
        for (method, path, need, body) in &routes {
            let body = (*method == "POST").then(|| body.clone());
            let (status, answer) = call(&url, method, path, body, None);
            if have < *need {
                assert_eq!(status, 403, "{have:?} {path}: {answer}");
                assert_eq!(answer["need"], json!(need), "{path}");
                assert!(
                    answer["error"]
                        .as_str()
                        .unwrap()
                        .contains(&format!("Choose {}", need.name())),
                    "{answer}"
                );
            } else {
                assert!(
                    answer["need"].is_null() && status != 0,
                    "{have:?} {path}: {status} {answer}"
                );
            }
        }
    }
    // Keys reach library shortcuts: refused before they reach the window.
    level(&desk, json!({"level": "play"}));
    for body in [
        json!({"action": "key", "value": "Delete"}),
        json!({"action": "key", "value": "Ctrl+V", "selector": "takes"}),
        json!({"action": "key", "value": "Delete", "level": "full"}),
    ] {
        let (status, answer) = call(&url, "POST", "act", Some(body), None);
        assert_eq!((status, answer["need"].clone()), (403, json!("full")));
    }
    // A room button needs Full, refused before it reaches the window. So does
    // leaving one, or finishing the DJ's recording, from a question.
    for path in ["click", "act"] {
        for selector in ["room.lead.accept", "host.review.go", "host.stop-decks.go"] {
            let press = Some(json!({"selector": selector}));
            let (status, body) = call(&url, "POST", path, press, None);
            assert_eq!((status, body["need"].clone()), (403, json!("full")));
        }
    }
    level(&desk, json!({"level": "off"}));
}

/// Dropping trusted friends needs confirm, as wiping trust is not undone.
#[test]
fn sharing_save_that_drops_friends_needs_confirm() {
    let (_root, desk) = desk("trust");
    let url = level(&desk, json!({"level": "full"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    let pal = json!({"device": "a".repeat(64), "name": "Pal", "trusted": true});
    let save = |body: Value| call(&url, "POST", "sharing", Some(body), None);
    let (status, body) = save(json!({ "friends": [pal] }));
    assert_eq!(status, 200, "{body}");
    // Fewer, swapped for another, or kept without trust.
    let other = json!({"device": "b".repeat(64), "name": "New", "trusted": true});
    let mut distrusted = pal.clone();
    distrusted["trusted"] = json!(false);
    for friends in [json!([]), json!([other]), json!([distrusted])] {
        let (status, body) = save(json!({ "friends": friends }));
        assert!(
            status != 200 && body["error"].as_str().unwrap().contains("confirm"),
            "{status} {body}"
        );
    }
    assert_eq!(save(json!({"friends": [pal, other]})).0, 200, "adding");
    let (status, body) = save(json!({"friends": [], "confirm": true}));
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["friends"], json!([]));
    level(&desk, json!({"level": "off"}));
}

#[test]
fn rooms_are_private_unless_named() {
    use room::{Wanted, wanted};
    assert_eq!(wanted(&json!({}), &[]).unwrap(), Wanted::default());
    let listed = format!("{:?}", wanted(&json!({"public": "Late set"}), &[]).unwrap());
    assert!(
        listed.contains("listing: Some(Some(\"Late set\"))"),
        "{listed}"
    );
    assert!(
        format!("{:?}", wanted(&json!({"public": false}), &[]).unwrap())
            .contains("listing: Some(None)")
    );
    for bad in [
        json!({"public": true}),
        json!({"public": ""}),
        json!({"public": " / "}),
        json!({"share_library": "yes"}),
        json!({"name": "Home"}),
        json!({"listing": "x"}),
        json!([]),
    ] {
        assert!(wanted(&bad, &[]).is_err(), "{bad}");
    }
    assert!(wanted(&json!({"name": "Home", "share_library": true}), &["name"]).is_ok());
}

#[test]
fn room_links_are_built_only_from_a_dj_code() {
    let l = room::links("ABCD-EFGH-JKMN-PQRS-TV23");
    assert_eq!(
        l["dj_link"],
        "https://selecta.basicbit.net/#ABCDEFGHJKMNPQRSTV23"
    );
    assert_eq!(l["desktop_link"], "selecta://join/ABCD-EFGH-JKMN-PQRS-TV23");
    let loopback = room::links("selecta2/127.0.0.1:5000/abc");
    assert!(loopback["dj_link"].is_null() && loopback["desktop_link"].is_null());
    assert_eq!(loopback["code"], "selecta2/127.0.0.1:5000/abc");
}

/// Leaving mid-set ends the home session's audio and clock for everyone:
/// refused unless forced, as the window asks before it leaves.
#[test]
fn leave_is_refused_mid_set() {
    use selecta_room::{
        Status,
        stage::{Person, View},
    };
    let me = Actor::Dj(0);
    let mut st = Status {
        role: me,
        group: Some(View::default()),
        ..Status::default()
    };
    let g = st.group.as_mut().unwrap();
    g.people = vec![
        Person {
            role: me,
            ..Person::default()
        },
        Person {
            role: Actor::Dj(1),
            ..Person::default()
        },
    ];
    g.timing.leader = Some(Actor::Dj(1));
    assert!(room::leave_guard(&st, false).is_ok());
    let playing = room::leave_guard(&st, true).unwrap_err().to_string();
    assert!(
        playing.starts_with("Refused") && playing.contains("force"),
        "{playing}"
    );
    st.group.as_mut().unwrap().timing.leader = Some(me);
    let leading = room::leave_guard(&st, false).unwrap_err().to_string();
    assert!(
        leading.starts_with("Refused") && leading.contains("lead"),
        "{leading}"
    );
    st.group.as_mut().unwrap().people.truncate(1);
    assert!(room::leave_guard(&st, false).is_ok());
    st.group = None;
    assert!(room::leave_guard(&st, true).is_ok());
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
        ("obs_control", json!({"action": "disconnect"})),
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

#[test]
fn secrets_and_raising_access_are_refused_at_every_level() {
    use Level::*;
    for level in [Watch, Play, Full] {
        for (cmd, v) in [
            ("soundcloud_connect", json!({})),
            ("selecta", json!({"op": "connect"})),
            ("selecta", json!({"op": "disconnect"})),
            ("beatport", json!({"op": "signin"})),
            ("beatport", json!({"op": "disconnect"})),
            (
                "usage_set",
                json!({"choice": {"enabled": true, "project_token": "x"}}),
            ),
            ("agent", json!({"level": "full"})),
            ("agent_bridge", json!({})),
            ("local_audio", json!({"name": "mic", "side": 0, "value": 1})),
            (
                "local_audio",
                json!({"name": "miccue", "side": 0, "value": 1}),
            ),
            (
                "audio",
                json!({"choice": {"microphone": "Studio mic"}, "confirm": true}),
            ),
            (
                "audio",
                json!({"choice": {"asio": {"mic": 0}}, "confirm": true}),
            ),
            ("sharing", json!({"action": "voice"})),
            ("voice_key", json!({"key": "F9", "anywhere": true})),
            ("control", json!({"change": {"op": "ready", "side": 0}})),
            ("qa_exit", json!({})),
        ] {
            let e = named(cmd, &v, level).unwrap_err().to_string();
            assert!(e.contains("is refused"), "{level:?} {cmd}: {e}");
        }
        for key in ["agent", "accounts", "usage_token"] {
            let e = settings::command(key, &json!(true), level, true, &Value::Null)
                .unwrap_err()
                .to_string();
            assert!(e.starts_with("Refused"), "{key}: {e}");
        }
    }
    // Turning a microphone off, and no other route around the refusal.
    let off = json!({"name": "mic", "side": 0, "value": 0});
    assert!(named("local_audio", &off, Full).is_ok());
    for choice in [
        json!({"main": "", "microphone": "Studio mic"}),
        json!({"asio": {"mic": 2}}),
    ] {
        let e = settings::command("audio_outputs", &choice, Full, true, &Value::Null)
            .unwrap_err()
            .to_string();
        assert!(e.starts_with("Refused") && e.contains("microphone"), "{e}");
    }
    // Account reads that hold no secret stay reachable at Full.
    assert!(named("selecta", &json!({"op": "status"}), Full).is_ok());
    // An agent lowers its own access, never raises it.
    let (_root, desk) = desk("access");
    let url = level(&desk, json!({"level": "play"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    let (status, body) = call(&url, "POST", "access", Some(json!({"level": "full"})), None);
    assert_eq!(status, 403, "{body}");
    assert!(body["error"].as_str().unwrap().contains("never raises"));
    let (status, body) = call(
        &url,
        "POST",
        "do",
        Some(json!({"actions": [{"cmd": "agent", "level": "full"}]})),
        None,
    );
    assert_eq!(status, 400, "{body}");
    assert_eq!(desk.agent.level(), Play);
    let (status, body) = call(
        &url,
        "POST",
        "access",
        Some(json!({"level": "watch"})),
        None,
    );
    assert_eq!(
        (status, body["level"].clone()),
        (200, json!("watch")),
        "{body}"
    );
    assert_eq!(desk.agent.level(), Watch);
    assert_eq!(saved_level(&desk.root), Watch, "remembered");
    let (status, _) = call(&url, "POST", "access", Some(json!({"level": "off"})), None);
    assert_eq!(status, 200);
    assert_eq!(desk.agent.level(), Off);
    assert_eq!(call(&url, "GET", "state", None, None).0, 0, "address ended");
}

#[test]
fn settings_are_typed_checked_and_gated_by_key() {
    use Level::*;
    let cmd = |k: &str, v: Value, l: Level| settings::command(k, &v, l, false, &json!(4));
    assert_eq!(
        cmd("sync", json!(true), Play).unwrap().unwrap(),
        json!({"cmd": "deck_setting", "setting": "sync", "on": true})
    );
    assert_eq!(
        cmd("seek_timeout_ms", json!(1500), Full).unwrap().unwrap()["value"],
        1500
    );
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
        ("seek_timeout_ms", json!(5001), Full, "0 to 5000"),
        ("seek_timeout_ms", json!(-1), Full, "0 to 5000"),
        // Live-set safety rails stay with the DJ below Full.
        ("seek_timeout_ms", json!(1500), Play, "needs Full"),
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
    let from = Instant::now();
    let id = loop {
        if let Some(id) = desk.agent.pending_id() {
            break id;
        }
        assert!(from.elapsed() < Duration::from_secs(3));
        thread::sleep(POLL);
    };
    let command = desk.agent.bridge(&json!({"claim": id})).unwrap();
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

/// docs/Agent-coverage.md is behaviour, not prose: a command marked
/// refused is refused at Full, one marked full passes at Full.
#[test]
fn the_coverage_doc_matches_what_full_allows() {
    let doc = include_str!("../../../../docs/Agent-coverage.md");
    let mut seen = 0;
    for line in doc.lines() {
        let Some(rest) = line.strip_prefix("| `") else {
            continue;
        };
        let Some((cmd, rest)) = rest.split_once("` | ") else {
            continue;
        };
        let reach = rest.split(' ').next().unwrap_or_default();
        // Confirmed, as a DJ who asked for it would send it.
        let result = named(cmd, &json!({"cmd": cmd, "confirm": true}), Level::Full);
        match reach {
            "refused" => assert!(result.is_err(), "{cmd} is marked refused"),
            "full" => assert!(result.is_ok(), "{cmd} is marked full: {result:?}"),
            _ => continue,
        }
        seen += 1;
    }
    assert!(seen > 100, "{seen} rows checked");
}
#[test]
fn an_agent_uses_paired_computers_but_never_pairs_one() {
    let ask = |v: Value| named("computers", &v, Level::Full);
    for action in ["offer", "join", "decide"] {
        assert!(ask(json!({"action": action, "accept": true, "confirm": true})).is_err());
    }
    for action in ["view", "saved", "browse", "copy", "stop"] {
        assert!(
            ask(json!({"action": action, "id": "a"})).is_ok(),
            "{action}"
        );
    }
    assert!(ask(json!({"action": "remove", "id": "a"})).is_err());
    assert!(ask(json!({"action": "remove", "id": "a", "confirm": true})).is_ok());
}
/// A private room hosted through the agent API between two isolated
/// profiles on a loopback clock: settings, sharing, links by level, owner
/// handover and leave. Build the clock first:
/// `cargo build -p selecta-room --bin selecta-clock`.
#[test]
#[ignore = "needs target/<profile>/selecta-clock.exe and a real loopback room"]
fn an_agent_hosts_a_private_room_end_to_end() {
    let exe = std::env::current_exe().unwrap();
    let clock = exe
        .ancestors()
        .map(|d| d.join("selecta-clock.exe"))
        .find(|p| p.is_file())
        .expect("build selecta-clock first");
    let (root, home) = desk("host");
    fs::copy(&clock, root.path().join("selecta-clock.exe")).unwrap();
    let (_travel_root, travel) = desk("travel");
    let url = level(&home, json!({"level": "full"}))["url"]
        .as_str()
        .unwrap()
        .to_owned();
    let get = || call(&url, "GET", "room", None, None).1;
    let post = |path: &str, body: Value| call(&url, "POST", path, Some(body), None);

    let (status, room) = post(
        "room/host",
        json!({"name": "Home", "share_library": true, "open_control": false, "requests": false}),
    );
    assert_eq!(status, 200, "{room}");
    assert_eq!(room["confirmed"], true, "{room}");
    assert_eq!(room["settings"]["open_control"], false);
    assert_eq!(room["settings"]["requests"], false);
    assert!(room["settings"]["listing"].is_null(), "private by default");
    assert_eq!(room["share_library"], true);
    let code = room["invite"]["code"].as_str().unwrap().to_owned();
    assert_eq!(
        post("room/host", json!({"name": "Again"})).0,
        400,
        "one room at a time"
    );

    travel
        .dispatch(
            json!({"cmd": "join", "invite": code, "name": "Travel", "attempt": 1, "profile": null}),
        )
        .unwrap();
    let from = Instant::now();
    let guest = loop {
        let room = get();
        if let Some(p) = room["people"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == "Travel" && p["live"] == true)
        {
            break p["role"].as_str().unwrap().to_owned();
        }
        assert!(from.elapsed() < Duration::from_secs(20), "{room}");
        thread::sleep(Duration::from_millis(50));
    };

    // The link is a credential: Watch sees the room, never the code.
    level(&home, json!({"level": "watch"}));
    let watched = get();
    assert_eq!(watched["people"].as_array().unwrap().len(), 2);
    assert!(watched.get("invite").is_none(), "{watched}");
    level(&home, json!({"level": "full"}));
    assert_eq!(get()["invite"]["code"], code);

    let (status, room) = post(
        "room/settings",
        json!({"open_control": true, "share_library": false}),
    );
    assert_eq!(status, 200, "{room}");
    assert_eq!(
        (
            room["confirmed"].clone(),
            room["settings"]["open_control"].clone(),
            room["share_library"].clone()
        ),
        (json!(true), json!(true), json!(false))
    );

    // A settings change by key while hosting, read back, and seen in events.
    let (status, body) = post("settings", json!({"sync": true, "speakers": 0.3}));
    assert_eq!(status, 200, "{body}");
    assert!(home.preferences.get().sync);
    assert_eq!(home.preferences.get().speakers, 0.3);
    let events = call(&url, "GET", "events", None, None).1.to_string();
    assert!(
        events.contains("\"manage\"") && events.contains("deck_setting"),
        "{events}"
    );

    for action in ["decks_on", "decks_off", "moderator", "member", "lead"] {
        let mut body = json!({"target": guest, "action": action});
        if action == "member" {
            let (status, refused) = post("room/person", body.clone());
            assert!(
                status == 400 && refused["error"].as_str().unwrap().contains("confirm"),
                "{refused}"
            );
            body["confirm"] = json!(true);
        }
        let (status, room) = post("room/person", body);
        assert_eq!(status, 200, "{action} {room}");
        assert_eq!(room["confirmed"], true, "{action} {room}");
    }

    for action in ["owner", "remove"] {
        let (status, refused) = post("room/person", json!({"target": guest, "action": action}));
        assert!(
            status == 400 && refused["error"].as_str().unwrap().contains("confirm"),
            "{action} {refused}"
        );
    }
    let (status, room) = post(
        "room/person",
        json!({"target": guest, "action": "owner", "confirm": true}),
    );
    assert_eq!(status, 200, "{room}");
    assert_eq!(room["confirmed"], true, "{room}");
    let owner = room["people"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["role"] == guest.as_str())
        .unwrap()["access"]
        .clone();
    assert_eq!(owner, "owner");

    // Record, load and eject while in the room.
    let (status, started) = post("record", json!({"action": "start"}));
    assert_eq!(status, 200, "{started}");
    let song = home.lib.list()[0].id;
    let (status, loaded) = post("load", json!({"id": song, "deck": 1}));
    assert_eq!(status, 200, "{loaded}");
    let ready = json!({"until": {"deck_ready": {"deck": 1}}, "timeout_ms": 15000});
    assert_eq!(post("wait", ready).1["met"], true);
    let eject = || json!({"actions": [{"op": "unload", "side": 0}]});
    post("do", json!({"actions": [{"op": "play", "side": 0}]}));
    let (status, playing) = post("do", eject());
    assert_eq!(status, 400, "a playing deck stays: {playing}");
    post("do", json!({"actions": [{"op": "pause", "side": 0}]}));
    // The guest rides a fader meanwhile: its events must not pass for the
    // clock's answer to the eject.
    // The ride ends with this side, also when a check here fails.
    let (riding, ride) = std::sync::mpsc::channel::<()>();
    thread::scope(|scope| {
        let riding = riding;
        scope.spawn(|| {
            let ride = ride;
            let mut moved = 0;
            while ride.try_recv() == Err(std::sync::mpsc::TryRecvError::Empty) {
                let d = travel.mode.lock().session().unwrap().planned().decks[1];
                let change = Change::new(1, Op::Fader, f64::from(moved % 100) / 100.).on(&d);
                travel
                    .dispatch(json!({"cmd": "control", "change": change}))
                    .unwrap();
                moved += 1;
                thread::sleep(Duration::from_millis(8));
            }
        });
        let outs: Vec<Value> = (0..40)
            .map(|n| {
                if n > 0 {
                    let (status, loaded) = post("load", json!({"id": song, "deck": 1}));
                    assert_eq!(status, 200, "{loaded}");
                }
                post("do", eject()).1
            })
            .collect();
        drop(riding);
        assert!(outs.iter().all(|out| out["ok"] == true), "{outs:?}");
    });
    let from = Instant::now();
    // The board that plays follows the accepted one by the room's lead.
    while !call(&url, "GET", "state", None, None).1["decks"][0]["track"].is_null() {
        assert!(from.elapsed() < Duration::from_secs(5), "the deck empties");
        thread::sleep(POLL);
    }
    while travel.agent_state().unwrap()["decks"][0]["ready"] == true {
        assert!(from.elapsed() < Duration::from_secs(5), "the guest sees it");
        thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(get()["online"], true);
    for desk in [&home, &travel] {
        let mode = desk.mode.lock();
        let reconnects = mode.session().unwrap().status.lock().reconnects;
        assert_eq!(reconnects, 0, "nobody was dropped");
    }
    let (status, refused) = post("quit", json!({}));
    assert!(status == 400 && refused["error"].as_str().unwrap().contains("in a room"));
    let (_, saved) = post("record", json!({"action": "stop", "confirm": true}));
    assert_eq!(saved["saved"], started["recording"], "{saved}");

    // Leading others is guarded; force leaves anyway.
    let before = get();
    if before["leader"] == before["role"] {
        assert_eq!(post("room/leave", json!({})).0, 403);
    }
    let (status, room) = post("room/leave", json!({"force": true}));
    assert_eq!(status, 200, "{room}");
    assert_eq!(
        (room["role"].clone(), room["in_room"].clone()),
        (json!("solo"), json!(false))
    );
    travel
        .dispatch(json!({"cmd": "offline", "endShared": true}))
        .ok();
    level(&home, json!({"level": "off"}));
}
