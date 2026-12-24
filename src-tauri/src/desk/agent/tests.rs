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
        assert_eq!(row.agents, not_for_agents(op).is_none(), "{}", row.name);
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
fn desk(name: &str) -> (tempfile::TempDir, Arc<Desk>) {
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
    write!(
        s,
        "{method} {}{path} HTTP/1.1\r\nHost: {}\r\nContent-Length: {}\r\n\r\n{body}",
        u.path(),
        host.unwrap_or(&addr),
        body.len()
    )
    .unwrap();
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

    // About 50 requests a second, then 429.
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
    assert!(codes.contains(&429) && codes[0] == 200, "{codes:?}");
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

    // The UI snapshot carries the flash for a moment.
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
        assert_eq!(client.join().unwrap(), (200, json!({"done":true})));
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
