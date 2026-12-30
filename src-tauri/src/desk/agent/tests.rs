use super::*;
use std::{
    collections::BTreeSet,
    io::{Read, Write},
    net::TcpStream,
};

mod access;
mod actions;
mod library;
mod window;

fn claim_window_request(desk: &Desk) -> (u64, Value) {
    let from = Instant::now();
    loop {
        if let Some(id) = desk.agent.pending_id() {
            let command = desk.agent.bridge(&json!({"claim":id})).unwrap();
            return (id, command);
        }
        assert!(from.elapsed() < Duration::from_secs(3));
        thread::sleep(POLL);
    }
}

fn flash_names() -> BTreeSet<String> {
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
    names
}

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
    assert_eq!(OPS.last(), Some(&Op::RiderHold));
    let list = controls();
    assert_eq!(list["controls"].as_array().unwrap().len(), OPS.len());
}

#[test]
fn every_flash_target_is_a_control_on_the_desk() {
    let actions: Value =
        serde_json::from_str(include_str!("../../../../src/midi-actions.json")).unwrap();
    let sources = [
        include_str!("../../../../src/deck.tsx"),
        include_str!("../../../../src/deck-header.tsx"),
        include_str!("../../../../src/deck-tools.tsx"),
        include_str!("../../../../src/deck-transport.tsx"),
        include_str!("../../../../src/mixer.tsx"),
        include_str!("../../../../src/color-picker.tsx"),
        include_str!("../../../../src/mark-call.tsx"),
        include_str!("../../../../src/pads.tsx"),
        include_str!("../../../../src/track-parts.tsx"),
    ]
    .concat();
    let names = flash_names();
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

pub(in crate::desk) fn desk(name: &str) -> (tempfile::TempDir, Arc<Desk>) {
    let work = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work");
    fs::create_dir_all(&work).unwrap();
    let root = tempfile::tempdir_in(work).unwrap();
    fixtures::wav(&root.path().join("One.wav"), 200);
    fixtures::wav(&root.path().join("Two.wav"), 150);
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
#[test]
fn retired_pair_commands_and_library_field_are_gone() {
    let (_root, desk) = desk("retired-pairs");
    for cmd in ["link", "recall"] {
        let err = desk
            .dispatch(json!({"cmd":cmd,"pair":[0,2],"n":0}))
            .unwrap_err();
        assert_eq!(err.to_string(), "Unknown operation");
    }
    let library = desk.dispatch(json!({"cmd":"library"})).unwrap();
    assert!(library.get("links").is_none());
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
    for action in [
        "offer",
        "join",
        "decide",
        "browser_view",
        "browser_offer",
        "browser_decide",
        "browser_stop",
    ] {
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

fn hand_over(post: &dyn Fn(&str, Value) -> (u16, Value), guest: &str) {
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
        .find(|p| p["role"] == guest)
        .unwrap()["access"]
        .clone();
    assert_eq!(owner, "owner");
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

    hand_over(&post, &guest);

    // Record, load and eject while in the room.
    let (status, started) = post("record", json!({"action": "start"}));
    assert_eq!(status, 200, "{started}");
    let song = home.lib.list()[0].id;
    let (status, loaded) = post("load", json!({"id": song, "deck": 1}));
    assert_eq!(status, 200, "{loaded}");
    let ready = json!({"until": {"deck_ready": {"deck": 1}}, "timeout_ms": 15000});
    assert_eq!(post("wait", ready).1["met"], true);
    let eject = || json!({"actions": [{"op": "unload", "side": 0}]});
    // Unload all sends Pause and Eject at once. The clock takes them in order.
    post("do", json!({"actions": [{"op": "play", "side": 0}]}));
    let d = home.mode.lock().session().unwrap().planned().decks[0];
    assert!(d.playing);
    let pause = Change::new(0, Op::Pause, 0.).on(&d);
    let mut unload = Change::new(0, Op::Unload, 1.).on(&d);
    unload.replace_before = Some(d.rev);
    for change in [pause, unload] {
        home.dispatch(json!({"cmd": "control", "change": change}))
            .unwrap();
    }
    let from = Instant::now();
    while home.mode.lock().session().unwrap().planned().decks[0].rev == d.rev {
        assert!(from.elapsed() < Duration::from_secs(5), "the deck empties");
        thread::sleep(POLL);
    }
    let (status, loaded) = post("load", json!({"id": song, "deck": 1}));
    assert_eq!(status, 200, "{loaded}");
    let ready = json!({"until": {"deck_ready": {"deck": 1}}, "timeout_ms": 15000});
    assert_eq!(post("wait", ready).1["met"], true);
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
#[test]
fn an_agent_cannot_enable_the_stream_listener_link() {
    let request = json!({"action":"listener_link","confirm":true});
    for level in [Level::Watch, Level::Play, Level::Full] {
        assert!(named("visuals", &request, level).is_err());
    }
}
#[test]
fn an_agent_never_turns_the_webcam_on_or_takes_its_layer_live() {
    for level in [Level::Watch, Level::Play, Level::Full] {
        for action in ["open", "start", "status", "close", "settings"] {
            let ask = json!({"action": action, "on": true, "confirm": true});
            let refused = named("camera", &ask, level).unwrap_err().to_string();
            assert!(refused.contains("camera"), "{refused}");
        }
        let take = |content: &str| {
            json!({"action":"take","venue":"simple","fadeMs":0,"confirm":true,
                "layout":{"size":[1280,720],"zones":[{"id":"a","content":content}]}})
        };
        assert!(named("visuals", &take("webcam"), level).is_err());
        assert!(named("visuals", &take("spout"), level).is_err());
        assert!(named("stage", &json!({"spoutInput":"connect"}), level).is_err());
        if level == Level::Full {
            assert!(named("visuals", &take("show"), level).is_ok());
        }
    }
}
