use super::*;

const KEY: &str = "mine-room";

fn rule(organize: bool) -> Policy {
    Policy {
        rules: vec![Rule {
            scope: KEY.into(),
            audience: "here".into(),
            rights: Rights {
                browse: true,
                preview: true,
                dj: true,
                contribute: true,
                organize,
                ..Default::default()
            },
        }],
        friends: vec![],
    }
}

#[test]
fn room_only_write_permissions_expire_and_never_apply_to_imports() -> Result<()> {
    let mut p = rule(true);
    p.validate()?;
    let r = p.rights(KEY, Actor::Dj(1), None);
    assert!(r.contribute && r.organize && !r.download);
    assert!(!p.persistent().rights(KEY, Actor::Dj(1), None).browse);
    let r: Rights = serde_json::from_value(
        json!({"browse":true,"preview":false,"dj":true,"download":false,"contribute":true}),
    )?;
    assert!(!r.organize);
    p.rules[0].rights.contribute = false;
    p.rules[0].scope = "all".into();
    assert!(p.validate().is_err());
    p.rules[0].scope = "xml-test".into();
    assert!(p.validate().is_err());
    Ok(())
}

impl Visit<'_> {
    fn current_index(&self) -> Result<Value> {
        let revision = self.owner.sharing.lock().revision;
        let wanted = |e: &Value| e["op"] == "index" && e["revision"] == revision;
        let (_, response) = wait(
            &self.owner,
            &self.guest,
            "updated sharing index",
            &|_, b| b["events"].as_array().unwrap().iter().any(wanted),
        )?;
        Ok(response["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| wanted(e))
            .unwrap()
            .clone())
    }

    fn shared_list(&self) -> Result<(Value, Vec<Value>)> {
        self.guest.mode.lock().session()?.send_library(
            serde_json::from_value(self.role.clone())?,
            json!({"op":"refresh"}),
        )?;
        let index = self.current_index()?;
        assert_eq!(index["lists"][0]["key"], wire_key(KEY));
        self.guest.dispatch(json!({"cmd":"sharing","action":"fetch","room":self.guest_room,"owner":self.role,"key":wire_key(KEY)}))?;
        Ok((
            index["revision"].clone(),
            self.event("page")?["tracks"].as_array().unwrap().clone(),
        ))
    }

    fn submit(&self, number: u32, revision: &Value, change: Value, share: bool) -> Result<Value> {
        self.guest.dispatch(json!({"cmd":"sharing","action":"edit","room":self.guest_room,"owner":self.role,"key":wire_key(KEY),"request":number,"revision":revision,"change":change,"sharePlayback":share}))
    }

    fn result(&self, number: u32, result: &str) -> Result<()> {
        let event = self.event("edited")?;
        assert_eq!(event["request"], number);
        assert_eq!(event["result"], result, "request {number}");
        Ok(())
    }
}

fn row(song: &Value) -> Value {
    json!({"id":song["id"],"row":song["room_row"]})
}

#[test]
#[ignore = "real loopback room with paced output"]
fn coedit_a_shared_playlist() -> Result<()> {
    let root = tempfile::tempdir()?;
    let v = Visit::open(root.path())?;
    append_while_owner_edits(&v)?;
    let (now, moved) = organize_duplicate(&v)?;
    restore_after_local_insert(&v, &now, &moved)?;
    verify_revoked_edits(&v, &moved)
}

fn list_ids(v: &Visit<'_>) -> Vec<String> {
    v.owner.data.lock().catalog.playlists[0].ids.clone()
}

fn append_while_owner_edits(v: &Visit<'_>) -> Result<()> {
    let [a, b, c, d] = [1, 2, 3, 4].map(|n| Id([n; 32]));
    v.owner.data.lock().catalog.playlists = serde_json::from_value(json!([
        {"key":KEY,"name":"Set","folder":[],"ids":[a,b,a]}
    ]))?;
    v.owner.generation.fetch_add(1, Ordering::Release);
    v.save(&rule(false))?;
    assert_eq!(v.current_index()?["lists"][0]["organize"], false);
    let (rev, rows) = v.shared_list()?;
    assert_eq!(rows.len(), 3);
    assert_ne!(row(&rows[0]), row(&rows[2]));
    v.submit(
        1,
        &rev,
        json!({"action":"remove","rows":[row(&rows[2])]}),
        false,
    )?;
    v.result(1, "denied")?;

    // The owner adds another track before receiving this DJ's addition.
    v.submit(2, &rev, json!({"action":"append","ids":[d,d]}), false)?;
    v.owner
        .library_request("playlist", &json!({"action":"insert","key":KEY,"ids":[c]}))?;
    v.result(2, "saved")?;
    assert_eq!(json!(list_ids(v)), json!([a, b, a, c, d]));
    Ok(())
}

fn organize_duplicate(v: &Visit<'_>) -> Result<(Value, Vec<Value>)> {
    let [a, b, c, d] = [1, 2, 3, 4].map(|n| Id([n; 32]));
    v.save(&rule(true))?;
    assert_eq!(v.current_index()?["lists"][0]["organize"], true);
    let (rev, rows) = v.shared_list()?;
    v.submit(
        3,
        &rev,
        json!({"action":"move","row":row(&rows[2]),"anchor":row(&rows[3]),"after":true}),
        false,
    )?;
    v.result(3, "saved")?;
    assert_eq!(json!(list_ids(v)), json!([a, b, c, a, d]));
    v.submit(
        4,
        &rev,
        json!({"action":"remove","rows":[row(&rows[2])]}),
        false,
    )?;
    v.result(4, "stale")?;
    let (now, moved) = v.shared_list()?;
    assert_eq!(row(&moved[3]), row(&rows[2]));
    assert_eq!(row(&moved[0]), row(&rows[0]));
    Ok((now, moved))
}

fn restore_after_local_insert(v: &Visit<'_>, now: &Value, moved: &[Value]) -> Result<()> {
    let [a, b, c, d] = [1, 2, 3, 4].map(|n| Id([n; 32]));
    v.submit(
        5,
        now,
        json!({"action":"remove","rows":[row(&moved[3]),row(&moved[1])]}),
        false,
    )?;
    v.result(5, "saved")?;
    assert_eq!(json!(list_ids(v)), json!([a, c, d]));
    v.owner.library_request(
        "playlist",
        &json!({"action":"insert","key":KEY,"ids":[v.id]}),
    )?;
    v.submit(6, now, json!({"action":"undo","removal":5}), false)?;
    v.result(6, "saved")?;
    assert_eq!(json!(list_ids(v)), json!([a, b, c, a, d, v.id]));
    Ok(())
}

fn verify_revoked_edits(v: &Visit<'_>, moved: &[Value]) -> Result<()> {
    let [a, b, c, d] = [1, 2, 3, 4].map(|n| Id([n; 32]));
    let (rev, rows) = v.shared_list()?;
    assert_eq!(row(&rows[3]), row(&moved[3]));
    v.save(&rule(false))?;
    v.submit(
        7,
        &rev,
        json!({"action":"remove","rows":[row(&rows[0])]}),
        false,
    )?;
    v.result(7, "denied")?;
    assert_eq!(json!(list_ids(v)), json!([a, b, c, a, d, v.id]));
    let file: Value = serde_json::from_slice(&fs::read(v.owner.root.join("collection.json"))?)?;
    assert_eq!(file["catalog"]["playlists"][0]["ids"], json!(list_ids(v)));
    Ok(())
}

#[test]
#[ignore = "real loopback room with paced output"]
fn coedit_a_guest_file_without_granting_downloads() -> Result<()> {
    let root = tempfile::tempdir()?;
    let v = Visit::open(root.path())?;
    v.owner.data.lock().catalog.playlists = serde_json::from_value(json!([
        {"key":KEY,"name":"Set","folder":[],"ids":[]}
    ]))?;
    v.owner.generation.fetch_add(1, Ordering::Release);
    v.save(&rule(true))?;
    let rev = v.current_index()?["revision"].clone();
    let mut local = crate::desk::catalog::tests::drums(&root.path().join("rhythm.wav"));
    local.title = "Rhythm".into();
    let id = local.id;
    v.guest.lib.entries.write().insert(id, local);
    v.guest.generation.fetch_add(1, Ordering::Release);
    v.submit(8, &rev, json!({"action":"append","ids":[id]}), true)?;
    v.result(8, "saved")?;
    verify_playback_grant(&v, id)?;
    verify_reopened_playlist(v, id)
}

fn verify_playback_grant(v: &Visit<'_>, id: Id) -> Result<()> {
    let (_, rows) = v.shared_list()?;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["title"], "Rhythm");
    assert!(!rows[0].to_string().contains(&v.device));
    let supplier = &rows[0]["supplier"];
    assert_eq!(supplier, &poll(&v.owner)?["people"][0]["role"]);
    let refresh = v
        .owner
        .dispatch(json!({"cmd":"sharing","action":"poll","refresh":true}))?;
    assert!(
        refresh["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["op"] == "suppliers" && e["files"][id.to_string()] == *supplier)
    );
    let ask = |action: &str| {
        v.owner.dispatch(json!({"cmd":"sharing","action":action,"room":v.owner_room,"owner":supplier,"id":id,"side":0}))
    };
    ask("download")?;
    let event = |op: &str| {
        wait(&v.owner, &v.guest, op, &|a, _| {
            a["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["op"] == op)
        })
    };
    event("refused")?;
    ask("load")?;
    wait(&v.owner, &v.guest, "guest track plays", &|_, _| {
        let board = v.owner.mode.lock().session().unwrap().planned();
        board.decks[0].id == id && board.decks[0].ready()
    })?;
    v.guest
        .dispatch(json!({"cmd":"sharing","room":v.guest_room,"action":"stop_contributions"}))?;
    v.event("index")?;
    let (_, rows) = v.shared_list()?;
    assert_eq!(rows[0]["id"], json!(id));
    assert_eq!(rows[0]["supplier"], "");
    ask("preview")?;
    event("refused")?;
    Ok(())
}

fn verify_reopened_playlist(v: Visit<'_>, id: Id) -> Result<()> {
    let root = v.owner.root.clone();
    let invite = relay()?;
    let device = v.device.clone();
    drop(v);
    let reopened = Desk::new(
        root.clone(),
        root.parent().unwrap().into(),
        "sharing".into(),
    )?;
    assert_eq!(
        reopened.data.lock().catalog.playlists[0].ids,
        [id.to_string()]
    );
    enter(&reopened, "Owner", &invite)?;
    let snapshot = reopened.dispatch(json!({"cmd":"sharing","action":"settings"}))?;
    assert!(!snapshot["settings"]["rules"].to_string().contains("here"));
    assert_eq!(
        reopened.data.lock().catalog.playlist_references[&id.to_string()]["from"],
        device
    );
    Ok(())
}

#[test]
#[ignore = "real loopback room with paced output"]
fn coedit_a_track_survives_a_disconnect_and_uses_the_next_permitted_copy() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (v, local, original) = share_for_reconnection(root.path())?;
    let id = local.id;
    let owner = v.owner;
    let previous = v.guest.root.clone();
    drop(v.guest);
    let start = Instant::now();
    while !poll(&owner)?["people"].as_array().unwrap().is_empty() {
        ensure!(
            start.elapsed() < Duration::from_secs(15),
            "Guest didn't disconnect"
        );
        thread::sleep(Duration::from_millis(40));
    }
    assert!(!owner.sharing.lock().suppliers.contains_key(&id));
    let saved = || owner.data.lock().catalog.playlists[0].clone();
    let kept = saved();
    assert_eq!(kept.ids, [v.id.to_string(), id.to_string()]);
    assert_eq!(json!(kept.rows[1]), original[1]["room_row"]);
    // Neither a matching name nor rejoining alone grants playback.
    let (rejoin, supplier) = rejoin_and_withdraw(&owner, previous, &v.invite, local.clone())?;
    assert!(!poll(&rejoin)?["people"].as_array().unwrap().is_empty());
    let other = join(root.path(), "Other", &v.invite)?;
    other.lib.entries.write().insert(id, local);
    let room = poll(&other)?["room"].clone();
    other.dispatch(json!({"cmd":"sharing","action":"room_share","room":room,"enabled":true}))?;
    wait(&owner, &other, "alternate copy", &|_, _| {
        owner.sharing.lock().suppliers.contains_key(&id)
    })?;
    assert_ne!(owner.sharing.lock().suppliers[&id], supplier);
    assert_eq!(saved(), kept);
    Ok(())
}

fn share_for_reconnection(root: &Path) -> Result<(Visit<'_>, Entry, Vec<Value>)> {
    let v = Visit::open(root)?;
    v.owner.data.lock().catalog.playlists = serde_json::from_value(json!([
        {"key":KEY,"name":"Set","folder":[],"ids":[v.id]}
    ]))?;
    v.owner.generation.fetch_add(1, Ordering::Release);
    v.save(&rule(true))?;
    let rev = v.current_index()?["revision"].clone();
    let local = crate::desk::catalog::tests::drums(&root.join("test.wav"));
    let id = local.id;
    v.guest.lib.entries.write().insert(id, local.clone());
    v.guest.generation.fetch_add(1, Ordering::Release);
    v.submit(1, &rev, json!({"action":"append","ids":[id]}), true)?;
    v.result(1, "saved")?;
    let original = v.shared_list()?.1;
    assert_eq!(original.len(), 2);
    assert!(v.owner.sharing.lock().suppliers.contains_key(&id));
    Ok((v, local, original))
}

fn rejoin_and_withdraw(
    owner: &Arc<Desk>,
    previous: PathBuf,
    invite: &str,
    local: Entry,
) -> Result<(Arc<Desk>, Actor)> {
    let id = local.id;
    let root = previous.parent().unwrap().to_owned();
    let rejoin = Desk::new(previous, root, "sharing".into())?;
    rejoin.lib.entries.write().insert(id, local.clone());
    enter(&rejoin, "Guest", invite)?;
    let (a, b) = wait(owner, &rejoin, "rejoin", &|a, b| {
        a["people"][0]["device"].is_string() && b["people"][0]["device"].is_string()
    })?;
    assert!(!owner.sharing.lock().suppliers.contains_key(&id));
    rejoin
        .dispatch(json!({"cmd":"sharing","action":"room_share","room":b["room"],"enabled":true}))?;
    wait(owner, &rejoin, "matching shared file", &|_, _| {
        owner.sharing.lock().suppliers.contains_key(&id)
    })?;
    let supplier = owner.sharing.lock().suppliers[&id];
    owner.dispatch(
        json!({"cmd":"sharing","action":"load","room":a["room"],"owner":supplier,"id":id,"side":2}),
    )?;
    wait(owner, &rejoin, "reconnected track loads", &|_, _| {
        let board = owner.mode.lock().session().unwrap().planned();
        board.decks[2].id == id && board.decks[2].ready()
    })?;
    rejoin.dispatch(
        json!({"cmd":"sharing","action":"room_share","room":b["room"],"enabled":false}),
    )?;
    wait(owner, &rejoin, "withdrawn file", &|_, _| {
        !owner.sharing.lock().suppliers.contains_key(&id)
    })?;
    Ok((rejoin, supplier))
}

#[test]
#[ignore = "real loopback room with paced output"]
fn rejected_commands_leave_other_playlist_replies_for_the_next_poll() -> Result<()> {
    let root = tempfile::tempdir()?;
    let v = Visit::open(root.path())?;
    let guest = poll(&v.owner)?["people"][0]["role"].clone();
    {
        let mode = v.owner.mode.lock();
        let s = mode.session()?;
        let reply = Message::Edited {
            request: 81,
            result: selecta_desk::sharing::PlaylistResult::Saved,
        };
        s.send_library(
            serde_json::from_value(guest.clone())?,
            serde_json::to_value(reply)?,
        )?;
        // This follows the reply on the same connection, with an independent inbox.
        s.voice_request(&json!({"room":v.owner_room,"to":guest,"signal":{"kind":"hello"}}))?;
    }
    let start = Instant::now();
    loop {
        let voice = v
            .guest
            .dispatch(json!({"cmd":"sharing","action":"voice"}))?;
        if voice["signals"][0][1]["kind"] == "hello" {
            break;
        }
        ensure!(
            start.elapsed() < Duration::from_secs(8),
            "Waiting for the reply"
        );
        thread::sleep(Duration::from_millis(10));
    }
    for action in ["room_share", "fetch"] {
        assert!(
            v.guest
                .dispatch(json!({"cmd":"sharing","action":action,"room":0,"owner":v.role}))
                .is_err()
        );
    }
    let count = |response: &Value| {
        response["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["op"] == "edited" && e["request"] == 81 && e["result"] == "saved")
            .count()
    };
    assert_eq!(count(&poll(&v.guest)?), 1);
    assert_eq!(count(&poll(&v.guest)?), 0);
    Ok(())
}
