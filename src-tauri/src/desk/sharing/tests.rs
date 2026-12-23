use super::*;
#[test]
fn grants_follow_verified_devices_and_never_a_display_name() {
    let mut p = Policy::default();
    let a = Actor::Dj(2);
    assert!(!p.rights("all", a, None).browse);
    p.friends.push(Friend {
        device: "a".repeat(64),
        name: "DJ".into(),
        trusted: true,
    });
    let key = "a".repeat(64);
    let r = p.rights("mine-1", a, Some(&key));
    assert!(r.browse && r.preview && r.dj && !r.download && !r.contribute);
    assert!(!p.rights("mine-1", a, Some(&"b".repeat(64))).browse);
    p.rules.push(Rule {
        scope: "mine-1".into(),
        audience: format!("device:{key}"),
        rights: Rights::default(),
    });
    assert!(!p.rights("mine-1", a, Some(&key)).browse);
    assert!(p.rights("all", a, Some(&key)).browse);
}
#[test]
fn session_grants_expire_and_an_invisible_rule_cannot_authorize_audio() {
    let mut p = Policy::default();
    p.rules.push(Rule {
        scope: "mine-1".into(),
        audience: "guest:dj-1".into(),
        rights: Rights {
            browse: true,
            dj: true,
            ..Default::default()
        },
    });
    assert!(p.rights("mine-1", Actor::Dj(1), None).dj);
    assert!(!p.rights("mine-1", Actor::Dj(2), None).dj);
    assert!(!p.persistent().rights("mine-1", Actor::Dj(1), None).dj);
    p.rules.last_mut().unwrap().rights.browse = false;
    assert!(p.validate().is_err());
}

#[test]
#[ignore = "real loopback room with paced output"]
fn two_desks_share_by_proof_then_revoke() -> Result<()> {
    use std::{net::Ipv4Addr, thread};
    let root = tempfile::tempdir()?;
    let relay = selecta_room::stage::Relay::bind(Ipv4Addr::LOCALHOST, 0)?;
    let home = relay.bootstrap();
    thread::spawn(move || relay.run(Duration::from_secs(3)));
    let join = |name: &str, invite: &str| -> Result<Arc<Desk>> {
        let desk = Desk::new(
            root.path().join(name),
            root.path().to_owned(),
            "sharing".into(),
        )?;
        let session = Session::room(desk.lib.clone(), invite, name, Faults::default())?;
        let live = Arc::downgrade(&session.live);
        *desk.mode.lock() = Mode::Active(session);
        thread::spawn(move || {
            let start = Instant::now();
            let mut block = [Output::default(); 240];
            let mut count = 0;
            while let Some(l) = live.upgrade() {
                l.lock().render(&mut block);
                count += 5;
                thread::sleep(Duration::from_millis(count).saturating_sub(start.elapsed()));
            }
        });
        let started = Instant::now();
        while !desk.mode.lock().session()?.status.lock().online {
            ensure!(started.elapsed().as_secs() < 15, "Join timed out");
            thread::sleep(Duration::from_millis(20));
        }
        Ok(desk)
    };
    let owner = join("Owner", &home)?;
    let invite = owner.mode.lock().session()?.status.lock().invite.clone();
    let guest = join("Guest", &invite)?;
    let path = root.path().join("signal.wav");
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + RATE * 2).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wav.extend(RATE.to_le_bytes());
    wav.extend((RATE * 2).to_le_bytes());
    wav.extend(b"\x02\0\x10\0data");
    wav.extend((RATE * 2).to_le_bytes());
    wav.resize(44 + RATE as usize * 2, 0);
    fs::write(&path, &wav)?;
    let entry = scan(&path)?;
    let id = entry.id;
    for n in 1..30 {
        let mut extra = entry.clone();
        extra.id = Id([n; 32]);
        extra.title = format!("Extra {n}");
        owner.lib.entries.write().insert(extra.id, extra);
    }
    owner.lib.entries.write().insert(id, entry);
    let poll = |desk: &Arc<Desk>| desk.dispatch(json!({"cmd":"sharing","action":"poll"}));
    let wait = |what: &str, condition: &dyn Fn(&Value, &Value) -> bool| -> Result<(Value, Value)> {
        let start = Instant::now();
        loop {
            let a = poll(&owner)?;
            let b = poll(&guest)?;
            if condition(&a, &b) {
                return Ok((a, b));
            }
            ensure!(start.elapsed().as_secs() < 8, "Timed out at {what}");
            thread::sleep(Duration::from_millis(25))
        }
    };
    let (a, b) = wait("proof", &|a, b| {
        a["people"][0]["device"].is_string() && b["people"][0]["device"].is_string()
    })?;
    let role = &b["people"][0]["role"];
    let ask = |action: &str| {
        guest.dispatch(json!({"cmd":"sharing","action":action,"room":b["room"],"owner":role,"id":id,"key":wire_key("all"),"side":0}))
    };
    let event = |op: &str| -> Result<Value> {
        let (_, r) = wait(op, &|_, b| {
            b["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["op"] == op)
        })?;
        Ok(r["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["op"] == op)
            .unwrap()
            .clone())
    };
    ask("preview")?;
    event("denied")?;

    let toggle = |enabled: bool| {
        owner.dispatch(
            json!({"cmd":"sharing","action":"room_share","room":a["room"],"enabled":enabled}),
        )
    };
    assert_eq!(toggle(true)?["roomShare"], true);
    let share = event("index")?;
    assert_eq!(share["lists"][0]["dj"], true);
    assert_eq!(share["lists"][0]["download"], false);
    assert_eq!(share["lists"][0]["contribute"], false);
    guest.mode.lock().session()?.send_library(
        serde_json::from_value(role.clone())?,
        json!({"op":"refresh"}),
    )?;
    assert_eq!(event("index")?["lists"][0]["preview"], true);
    assert_eq!(toggle(false)?["roomShare"], false);
    assert!(event("index")?["lists"].as_array().unwrap().is_empty());
    ask("preview")?;
    event("denied")?;

    let save = |policy: &Policy| {
        let settings = owner.dispatch(json!({"cmd":"sharing","action":"settings"}))?;
        owner.dispatch(json!({"cmd":"sharing","action":"save","policy":policy,"epoch":settings["settings"]["epoch"]}))
    };
    let mut grant = Policy::default();
    grant.friends.push(Friend {
        device: a["people"][0]["device"].as_str().unwrap().into(),
        name: "Guest".into(),
        trusted: true,
    });
    save(&grant)?;
    assert!(!event("index")?["lists"].as_array().unwrap().is_empty());
    ask("fetch")?;
    let first = event("page")?;
    assert_eq!(first["more"], true);
    let second = event("page")?;
    assert_eq!(second["more"], false);
    let pages = [first, second];
    let rows = pages
        .iter()
        .flat_map(|p| p["tracks"].as_array().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(rows.len(), 30);
    assert!(rows.iter().all(|t| t.get("path").is_none()));
    assert!(rows.iter().any(|t| t["id"] == json!(id)));
    ask("preview")?;
    assert_eq!(
        B64.decode(event("sound")?["data"].as_str().unwrap())?.len(),
        8000
    );
    ask("download")?;
    event("denied")?;
    grant.rules[0].rights.download = true;
    save(&grant)?;
    event("index")?;
    ask("download")?;
    assert_eq!(fs::read(event("saved")?["path"].as_str().unwrap())?, wav);
    ask("load")?;
    wait("loaded", &|_, _| {
        guest.mode.lock().session().unwrap().planned().decks[0].id == id
    })?;
    // A second DJ without a grant is not the trusted device.
    let outsider = join("Other", &invite)?;
    let start = Instant::now();
    loop {
        let r = poll(&outsider)?;
        let a = poll(&owner)?;
        poll(&guest)?;
        assert!(
            r["events"]
                .as_array()
                .unwrap()
                .iter()
                .all(|e| e["op"] != "index" || e["lists"].as_array().unwrap().is_empty())
        );
        if a["people"].as_array().is_some_and(|people| {
            people.len() == 2 && people.iter().all(|p| p["device"].is_string())
        }) {
            break;
        }
        ensure!(start.elapsed().as_secs() < 10, "Third DJ unavailable");
        thread::sleep(Duration::from_millis(25));
    }
    let outsider_room = outsider.mode.lock().session()?.library_generation();
    outsider.dispatch(
        json!({"cmd":"sharing","action":"preview","owner":role,"room":outsider_room,"id":id}),
    )?;
    wait("third DJ denied", &|_, _| {
        poll(&outsider).unwrap()["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["op"] == "denied")
    })?;
    save(&Policy::default())?;
    assert!(event("index")?["lists"].as_array().unwrap().is_empty());
    ask("preview")?;
    event("denied")?;
    Ok(())
}

#[test]
fn room_share_is_temporary_and_respects_explicit_denials() {
    let mut state = Sharing::default();
    let who = Actor::Dj(2);
    assert!(!state.rights(who, "all").browse);
    state.room_share = true;
    let r = state.rights(who, "mine-1");
    assert!(r.dj && r.preview && r.browse && !r.contribute && !r.download);
    state.policy.rules.push(Rule {
        scope: "mine-1".into(),
        audience: "room".into(),
        rights: Rights::default(),
    });
    assert!(!state.rights(who, "mine-1").browse);
    assert!(!state.policy.persistent().rights("all", who, None).browse);
    state.enter_room(17);
    assert!(!state.rights(who, "all").browse);
}
