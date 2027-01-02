use super::*;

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
fn only_a_batch_of_reports_counts_as_reading() {
    let reads = |actions: Value| only_reads(json!({"actions": actions}).to_string().as_bytes());
    assert!(reads(json!([{"cmd": "midi"}, {"cmd": "midi_ports"}])));
    assert!(!reads(json!([{"cmd": "midi"}, {"op": "play", "side": 0}])));
    assert!(!reads(json!([{"cmd": "midi_decks", "action": "reset"}])));
    assert!(!only_reads(b"{"));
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
    let routes: [(&str, &str, Level, Value); 30] = [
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
        ("POST", "visuals", Play, json!({})),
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
fn marker_confirmations_use_structure_instead_of_the_djs_words() {
    assert!(!deletes(
        "cues",
        &json!({"action":"note","text":"remove","was":"delete"})
    ));
    assert!(!deletes(
        "cues",
        &json!({"action":"put","puts":[{"now":{"name":"delete","note":"forget"}}]})
    ));
    for now in [
        Value::Null,
        json!({"hidden":true}),
        json!({"note":""}),
        json!({"name":""}),
    ] {
        let req = json!({"action":"put","puts":[{"was":{"note":"n","name":"a"},"now":now}]});
        assert!(named("cues", &req, Level::Full).is_err());
    }
    assert!(deletes("playlist", &json!({"action":"merge"})));
    assert!(deletes("playlist", &json!({"action":"delete_folder"})));
    assert!(deletes("cues", &json!({"action":"note","text":""})));
}

#[test]
fn secrets_and_raising_access_are_refused_at_every_level() {
    use Level::*;
    for level in [Watch, Play, Full] {
        for (cmd, v) in [
            (
                "discord_activity",
                json!({"preferences":{"enabled":true,"tracks":true},"confirm":true}),
            ),
            ("soundcloud_connect", json!({})),
            ("selecta", json!({"op": "connect"})),
            ("selecta", json!({"op": "sign_in"})),
            ("selecta", json!({"op": "open_page"})),
            ("selecta", json!({"op": "allow", "scopes": ["agent:chat"]})),
            ("selecta", json!({"op": "session"})),
            ("selecta", json!({"op": "account"})),
            ("selecta", json!({"op": "poll"})),
            ("selecta", json!({"op": "cancel_sign_in"})),
            ("selecta", json!({"op": "friend_request"})),
            ("selecta", json!({"op":"friends"})),
            ("selecta", json!({"op":"friend_viewers"})),
            ("selecta", json!({"op":"friend_grant"})),
            ("selecta", json!({"op":"profile"})),
            ("selecta", json!({"op":"release","file":"a"})),
            ("selecta_vault", json!({"op": "keep"})),
            ("selecta_send", json!({})),
            ("selecta", json!({"op": "disconnect"})),
            ("beatport", json!({"op": "signin"})),
            ("beatport", json!({"op": "disconnect"})),
            (
                "usage_set",
                json!({"choice": {"enabled": true, "project_token": "x"}}),
            ),
            (
                "selecta_analytics",
                json!({"action":"settings", "enabled":true}),
            ),
            (
                "selecta_analytics",
                json!({"action":"event", "row":{"event":"settings_changed"}}),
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
    assert!(named("selecta", &json!({"op": "friend_playlist_link"}), Full).is_err());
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
fn grants_and_broadcast_profiles_stay_with_the_dj_even_after_confirmation() {
    for level in [Level::Watch, Level::Play, Level::Full] {
        for action in [
            "offer",
            "join",
            "decide",
            "browser_offer",
            "browser_decide",
            "browser_view",
            "browser_stop",
            "browser_grant",
        ] {
            let request = json!({"cmd":"computers","action":action,"accept":true,"confirm":true});
            assert!(
                named("computers", &request, level).is_err(),
                "{action} at {level:?}"
            );
        }
        for action in ["status", "profiles", "save", "start", "stop", "remove"] {
            let request = json!({"cmd":"broadcast","op":action,"action":action,"confirm":true});
            assert!(
                named("broadcast", &request, level).is_err(),
                "{action} at {level:?}"
            );
        }
    }
    for cmd in ["selecta_apply", "selecta_download"] {
        let request = json!({"cmd":cmd});
        assert_eq!(named(cmd, &request, Level::Full).unwrap(), request);
        assert!(named(cmd, &request, Level::Play).is_err());
    }
}

#[test]
fn changing_tag_definitions_or_routing_requires_confirmation() {
    for (cmd, mut req) in [
        ("track_tags", json!({"definitions":[]})),
        ("midi_decks", json!({"action":"assign"})),
        ("midi_decks", json!({"action":"reset"})),
    ] {
        assert!(named(cmd, &req, Level::Full).is_err());
        req["confirm"] = json!(true);
        assert!(named(cmd, &req, Level::Full).is_ok());
        assert!(named(cmd, &req, Level::Play).is_err());
    }
    assert!(named("midi_decks", &json!({"action":"next"}), Level::Full).is_ok());
}
