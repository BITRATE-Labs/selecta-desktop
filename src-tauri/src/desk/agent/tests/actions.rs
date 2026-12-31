use super::*;

fn load_for_assistant(desk: &Arc<Desk>, id: Id, side: usize) -> Result<u64> {
    let (loaded, _) = desk.agent_load(&json!({"id":id,"deck":side+1}))?;
    let until = Instant::now() + Duration::from_secs(8);
    loop {
        // The plan receives Ready before the audio thread applies the load.
        let d = desk.mode.lock().session()?.live.lock().mix.board.decks[side];
        if d.id == id && d.ready() && Some(d.rev) == loaded["rev"].as_u64() {
            return Ok(d.rev);
        }
        ensure!(Instant::now() < until, "Deck never became ready");
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn assistant_moves_require_the_exact_paused_edit_and_respect_the_desk() -> Result<()> {
    let (_root, desk) = desk("assistant");
    let id = *desk.lib.entries.read().keys().next().unwrap();
    let rev = load_for_assistant(&desk, id, 0)?;
    let change =
        json!({"side":0,"op":"seek","id":id,"rev":rev,"value":3000,"expected_playing":false});
    for (field, value) in [
        ("expected_playing", json!(true)),
        ("id", json!(Id::default())),
        ("op", json!("mic")),
        ("op", json!("select")),
        ("rev", json!(9999)),
        ("cmd", json!("playlist")),
    ] {
        let mut invalid = change.clone();
        invalid[field] = value;
        assert!(
            desk.assistant_moves(&json!({"actions":[change,invalid]}))
                .is_err()
        );
    }
    let pos = || desk.mode.lock().session().unwrap().planned().decks[0].pos;
    assert_ne!(pos(), 3000.);
    let answer = desk.assistant_moves(&json!({"actions":[change]}))?;
    assert_eq!(answer["ok"], true, "{answer}");
    assert_eq!(pos(), 3000.);
    for op in [
        "assistant_access",
        "assistant_step",
        "assistant_moves",
        "assistant_plan",
        "assistant_clock",
        "assistant_history",
        "assistant_settings",
        "assistant_setting",
    ] {
        assert!(named("selecta", &json!({"op":op}), Level::Full).is_err());
    }
    assert!(desk.dispatch(json!({"cmd":"selecta","op":"assistant_moves","member":"unknown","approved":true,"actions":[change]})).is_err());
    Ok(())
}

#[test]
fn assistant_clock_respects_stop_between_signed_requests_and_virtual_playback() -> Result<()> {
    let (_root, desk) = desk("assistant-clock");
    let id = *desk.lib.entries.read().keys().next().unwrap();
    let rev = load_for_assistant(&desk, id, 0)?;
    let play = json!({"op":"play","side":0,"id":id,"rev":rev,"value":0,"expected_playing":false});
    let cancel = || {
        desk.dispatch(
            json!({"cmd":"selecta","member":"offline","op":"assistant_clock","action":"cancel"}),
        )
    };
    let stopped = cancel()?;
    assert_eq!(stopped["state"], "cancelled");
    assert!(
        desk.assistant_moves(&json!({"actions":[play],"revision":0}))
            .is_err()
    );
    assert!(
        desk.dispatch(
            json!({"cmd":"selecta","op":"assistant_clock","action":"read","member":"offline"})
        )
        .is_err()
    );
    assert_eq!(
        desk.assistant_moves(&json!({"actions":[play],"revision":stopped["revision"]}))?["ok"],
        true
    );
    let now = || {
        desk.mode
            .lock()
            .session()
            .unwrap()
            .live
            .lock()
            .mix
            .board
            .decks[0]
    };
    let start = Instant::now();
    while !now().playing {
        ensure!(
            start.elapsed() < Duration::from_secs(2),
            "The test deck did not start"
        );
        thread::sleep(Duration::from_millis(5));
    }
    let channel = now();
    let clock = json!({"side":0,"id":id,"rev":rev,"starts":channel.starts});
    let plan = json!({"revision":stopped["revision"],"reference":clock,"steps":[
        {"deck":clock,"control":"mid","start":16000,"end":32000,"from":channel.mid,"to":0.73},
        {"deck":clock,"control":"low","start":17000,"end":35000,"from":channel.low,"to":0.55}
    ]});
    assert!(desk.dispatch(json!({"cmd":"selecta","op":"assistant_plan","member":"offline","approved":true,"steps":plan["steps"],"reference":clock,"revision":stopped["revision"]})).is_err());
    let installed = desk.assistant_plan(&plan)?;
    assert_eq!(installed["state"], "running");
    assert!(desk.assistant_plan(&plan).is_err());
    while now().pos < 36000. {
        ensure!(
            start.elapsed() < Duration::from_secs(4),
            "The virtual audio clock stopped"
        );
        thread::sleep(Duration::from_millis(5));
    }
    assert_eq!((now().mid, now().low), (0.73, 0.55));
    let pause = json!({"op":"pause","side":0,"id":id,"rev":rev,"value":0,"expected_playing":true});
    let revision = cancel()?["revision"].clone();
    // A command that already passed access and plan checks must still
    // lose to Stop at the point where it would enter the session queue.
    let pending: Change = serde_json::from_value(pause.clone())?;
    assert!(
        desk.agent_change(&pending, installed["revision"].as_u64())
            .is_err()
    );
    assert!(now().playing);
    assert!(
        desk.assistant_moves(&json!({"actions":[pause],"revision":installed["revision"]}))
            .is_err()
    );
    assert_eq!(
        desk.assistant_moves(&json!({"actions":[pause],"revision":revision}))?["ok"],
        true
    );
    Ok(())
}

#[test]
fn assistant_alignment_requires_the_reviewed_levels_and_both_current_decks() -> Result<()> {
    let (_root, desk) = desk("assistant-align");
    let ids: Vec<_> = desk.lib.entries.read().keys().copied().collect();
    let leader = load_for_assistant(&desk, ids[0], 0)?;
    let target = load_for_assistant(&desk, ids[1], 1)?;
    let planned = || desk.mode.lock().session().unwrap().planned();
    let decks = planned().decks;
    let levels = [decks[0].fader, decks[0].low, decks[1].fader, decks[1].low];
    let play =
        json!({"op":"play","side":0,"id":ids[0],"rev":leader,"value":0,"expected_playing":false});
    let align = json!({"op":"align_point","side":1,"id":ids[1],"rev":target,"value":54000,
        "expected_playing":false,"expected_mix":levels,
        "align":{"leader":0,"id":ids[0],"rev":leader,"at":48000}});
    assert!(desk.assistant_moves(&json!({"actions":[align]})).is_err());
    for (pos, level) in levels.iter().enumerate() {
        let mut stale = align.clone();
        stale["expected_mix"][pos] = json!(level + 0.1);
        assert!(
            desk.assistant_moves(&json!({"actions":[play, stale]}))
                .is_err()
        );
        assert!(!planned().decks[0].playing);
    }
    let mut late = align.clone();
    late["align"]["at"] = json!(0);
    assert!(
        desk.assistant_moves(&json!({"actions":[play,late]}))
            .is_err()
    );
    let result = desk.assistant_moves(&json!({"actions":[play,align]}))?;
    assert_eq!(result["ok"], true, "{result}");
    let decks = planned().decks;
    assert!(decks[0].playing && decks[1].playing);
    assert!((decks[1].pos - decks[0].pos - 6000.).abs() < 2.);
    Ok(())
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
        let (id, command) = claim_window_request(&desk);
        assert_eq!(command["route"], path);
        assert!(desk.agent.bridge(&json!({"claim":id})).is_err());
        desk.agent
            .bridge(&json!({"finish":id,"result":{"done":true}}))
            .unwrap();
        // The desk adds what the title bar shows. Nothing was asked yet here.
        let expected = if path == "visuals" {
            json!({"done":true,"status":null,"output":null,"actions":visuals::actions::listed()})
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

#[test]
fn assistant_moves_a_playing_deck_without_pausing_or_touching_the_others() -> Result<()> {
    let (_root, desk) = desk("assistant-realign");
    let ids: Vec<_> = desk.lib.entries.read().keys().copied().collect();
    // Two decks hold the same track, as in a double.
    let tracks = [ids[0], ids[1], ids[0]];
    let mut revs = vec![];
    for (side, id) in tracks.into_iter().enumerate() {
        revs.push(load_for_assistant(&desk, id, side)?);
    }
    let decks = || desk.mode.lock().session().unwrap().planned().decks;
    let on = |side: usize| json!({"side":side,"id":tracks[side],"rev":revs[side]});
    let with = |mut a: Value, b: Value| {
        a.as_object_mut()
            .unwrap()
            .extend(b.as_object().unwrap().clone());
        a
    };
    let play: Vec<_> = (0..3)
        .map(|i| {
            with(
                on(i),
                json!({"op":"play","value":0,"expected_playing":false}),
            )
        })
        .collect();
    assert_eq!(desk.assistant_moves(&json!({"actions":play}))?["ok"], true);
    let realign = |from: &[Deck], value: f64| {
        with(
            on(2),
            json!({"op":"align_point","value":value,"expected_playing":true,
                "expected_reference":true,"overview_snap":"playing",
                "align":{"leader":0,"id":tracks[0],"rev":revs[0],"at":from[0].pos}}),
        )
    };
    // Together, then apart on purpose. The fixtures last two seconds.
    for offset in [0., 12000., 9000.] {
        let from = decks();
        let change = realign(&from, from[0].pos + offset);
        // No level guard: a DJ may ride the faders while this happens.
        let result = desk.assistant_moves(&json!({"actions":[change]}))?;
        assert_eq!(result["ok"], true, "{result}");
        let to = decks();
        assert!((to[2].pos - to[0].pos - offset).abs() < 2., "{offset}");
        for i in 0..3 {
            assert!(to[i].playing);
            assert_eq!(to[i].starts, from[i].starts);
            assert_eq!((to[i].fader, to[i].low), (from[i].fader, from[i].low));
        }
        let apart = |d: &[Deck]| d[1].pos - d[0].pos;
        assert!((apart(&to) - apart(&from)).abs() < 2.);
    }
    let from = decks();
    let fine = realign(&from, from[0].pos);
    for (field, value) in [
        ("expected_playing", json!(false)),
        ("expected_reference", json!(false)),
        ("rev", json!(9999)),
        ("overview_snap", json!("paused")),
    ] {
        let mut wrong = fine.clone();
        wrong[field] = value;
        assert!(
            desk.assistant_moves(&json!({"actions":[wrong]})).is_err(),
            "{field}"
        );
    }
    // A loop on the moving deck wins over the request.
    let holding = with(on(2), json!({"op":"loop","value":0.25}));
    let (answer, _) = desk.agent_do(&json!({"actions":[holding]}))?;
    assert_eq!(answer["ok"], true, "{answer}");
    assert!(desk.assistant_moves(&json!({"actions":[fine]})).is_err());
    // Starting a paused deck still needs the reviewed levels.
    let pause = with(
        on(1),
        json!({"op":"pause","value":0,"expected_playing":true}),
    );
    assert_eq!(
        desk.assistant_moves(&json!({"actions":[pause]}))?["ok"],
        true
    );
    let now = decks();
    let start = with(
        on(1),
        json!({"op":"align_point","value":now[1].pos,"expected_playing":false,
            "overview_snap":"paused",
            "align":{"leader":0,"id":tracks[0],"rev":revs[0],"at":now[0].pos}}),
    );
    assert!(desk.assistant_moves(&json!({"actions":[start]})).is_err());
    let levels = [now[0].fader, now[0].low, now[1].fader, now[1].low];
    let start = with(start, json!({"expected_mix":levels}));
    assert_eq!(
        desk.assistant_moves(&json!({"actions":[start]}))?["ok"],
        true
    );
    assert!(decks()[1].playing);
    Ok(())
}

#[test]
fn a_batch_ejects_a_deck_whose_pause_is_still_on_its_way() -> Result<()> {
    let (_root, desk) = desk("assistant-eject");
    let id = *desk.lib.entries.read().keys().next().unwrap();
    let rev = load_for_assistant(&desk, id, 0)?;
    let act = |op: &str, playing: bool| json!({"side":0,"id":id,"rev":rev,"op":op,"value":0,"expected_playing":playing});
    let moves = |actions: Value| desk.assistant_moves(&json!({"actions":actions}));
    assert_eq!(moves(json!([act("play", false)]))?["ok"], true);
    // Moves that are accepted and still queue in front of the pause.
    {
        let mode = desk.mode.lock();
        let s = mode.session()?;
        let first = s.change(1, Op::Fader, 0.);
        for n in 0..1000 {
            s.request(Change {
                value: f64::from(n) / 1000.,
                ..first
            })?;
        }
    }
    let answer = moves(json!([act("pause", true), act("unload", false)]))?;
    assert_eq!(answer["ok"], true, "{answer}");
    assert_eq!(desk.mode.lock().session()?.planned().decks[0].length, 0);
    Ok(())
}

#[test]
fn assistant_clears_decks_in_one_batch_and_joins_a_synced_track_late() -> Result<()> {
    let (_root, desk) = desk("assistant-group");
    for e in desk.lib.entries.write().values_mut() {
        e.has_grid = true;
        e.marks.bpm = 174.;
    }
    let ids: Vec<_> = desk.lib.entries.read().keys().copied().collect();
    let tracks = [ids[0], ids[1], ids[0]];
    let mut revs = vec![];
    for (side, id) in tracks.into_iter().enumerate() {
        revs.push(load_for_assistant(&desk, id, side)?);
    }
    let decks = || desk.mode.lock().session().unwrap().planned().decks;
    let act = |side: usize, op: &str, playing: bool| json!({"side":side,"id":tracks[side],"rev":revs[side],"op":op,"value":0,"expected_playing":playing});
    let moves = |actions: Value| desk.assistant_moves(&json!({"actions":actions}));
    // Follow deck 1 from the very start of the file, as a short intro does.
    let mut sync = act(1, "sync", false);
    sync["value"] = json!(2);
    assert_eq!(moves(json!([sync]))?["ok"], true);
    assert_eq!(moves(json!([act(0, "play", false)]))?["ok"], true);
    let now = decks();
    assert!(now[1].sync && now[1].leader == 0 && !now[1].playing);
    let beat = 60. * 48000. / now[1].marks.bpm;
    let drop = 60000.;
    let at = now[0].pos + drop - 0.55 * beat;
    let mut join = act(1, "align_point", false);
    join["value"] = json!(drop);
    join["align"] = json!({"leader":0,"id":tracks[0],"rev":revs[0],"at":at});
    join["expected_mix"] = json!([now[0].fader, now[0].low, now[1].fader, now[1].low]);
    let answer = moves(json!([join]))?;
    assert_eq!(answer["ok"], true, "{answer}");
    let now = decks();
    assert!(now[1].playing);
    // The two drops are less than the snap apart, and it lost under two beats.
    assert!(((at - now[0].pos) - (drop - now[1].pos)).abs() <= 0.51 * beat);
    assert!((0. ..2. * beat).contains(&now[1].pos), "{}", now[1].pos);
    // A stale row stops the whole batch before any deck is touched.
    let clear = |playing: bool| {
        json!([
            act(0, "pause", playing),
            act(1, "pause", true),
            act(0, "unload", false),
            act(1, "unload", false),
            act(2, "unload", false)
        ])
    };
    assert!(moves(clear(false)).is_err());
    assert!(decks()[0].playing && decks().iter().take(3).all(|d| d.length > 0));
    let answer = moves(clear(true))?;
    assert_eq!(answer["ok"], true, "{answer}");
    assert!(decks().iter().take(3).all(|d| d.length == 0 && !d.playing));
    Ok(())
}
