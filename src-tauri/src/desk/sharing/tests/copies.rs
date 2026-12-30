//! The requesting deck never browses the other DJ's lists.
use super::*;

fn exchange(owner: &Arc<Desk>, guest: &Arc<Desk>, until: impl Fn(&Value) -> bool) -> Result<Value> {
    let start = Instant::now();
    loop {
        poll(owner)?;
        for event in poll(guest)?["events"].as_array().unwrap() {
            if until(event) {
                return Ok(event.clone());
            }
        }
        ensure!(
            start.elapsed().as_secs() < 10,
            "No reply from the sharing desk"
        );
        thread::sleep(Duration::from_millis(25));
    }
}

fn find_shared_list(owner: &Arc<Desk>, guest: &Arc<Desk>) -> Result<Value> {
    exchange(owner, guest, |event| {
        event["op"] == "index"
            && event["lists"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["dj"] == true)
    })
}

fn wait_for_load(owner: &Arc<Desk>, guest: &Arc<Desk>, id: Id) -> Result<()> {
    let begin = Instant::now();
    while guest.mode.lock().session()?.planned().decks[0].id != id {
        poll(owner)?;
        poll(guest)?;
        ensure!(begin.elapsed().as_secs() < 10, "Deck did not load");
        thread::sleep(Duration::from_millis(25));
    }
    Ok(())
}

fn revoke_library(owner: &Arc<Desk>, guest: &Arc<Desk>) -> Result<()> {
    let local = poll(owner)?["room"].clone();
    owner.dispatch(json!({"cmd":"sharing","action":"room_share","room":local,"enabled":false}))?;
    exchange(owner, guest, |e| {
        e["op"] == "index" && e["lists"] == json!([])
    })?;
    Ok(())
}

#[test]
#[ignore = "real loopback room with paced output"]
fn load_a_shared_store_match_without_opening_the_other_library() -> Result<()> {
    let home = computers::tests::home(3);
    let owner = &home.desk;
    owner
        .data
        .lock()
        .catalog
        .beatport
        .files
        .insert(home.own, "51".into());
    let guest = large::connect(&home)?;
    let index = find_shared_list(owner, &guest)?;
    let who = &index["owner"];
    let room = poll(&guest)?["room"].clone();
    let request = || {
        guest.dispatch(json!({
            "cmd":"sharing","action":"copies","owner":who,"room":room
        }))
    };
    let load = |id: &Value, side: usize| {
        guest.dispatch(json!({
            "cmd":"sharing","action":"load","owner":who,"room":room,"id":id,"side":side
        }))
    };
    let check_copy = |id: &Value, local: Id| -> Result<()> {
        load(id, 0)?;
        wait_for_load(owner, &guest, local)
    };
    request()?;
    let offered = exchange(owner, &guest, |event| event["op"] == "copies")?;
    let rows = offered["page"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    let linked = rows.iter().find(|r| r["number"] == 0).unwrap();
    assert_eq!(linked["recording"]["title"], "linked");
    assert_ne!(linked["id"], json!(home.linked));
    assert!(owner.lib.lookup(home.linked).is_err());
    assert!(
        rows.iter()
            .all(|r| r["recording"].get("Location").is_none())
    );
    assert_eq!(rows[0]["number"], 51);
    assert_eq!(rows[0]["id"], json!(home.own));
    check_copy(&rows[0]["id"], home.own)?;
    check_copy(&linked["id"], home.linked)?;
    revoke_library(owner, &guest)?;
    request()?;
    let empty = exchange(owner, &guest, |e| e["op"] == "copies")?;
    assert_eq!(empty["page"]["rows"], json!([]));
    load(&rows[0]["id"], 1)?;
    exchange(owner, &guest, |e| e["op"] == "refused")?;
    assert_ne!(guest.mode.lock().session()?.planned().decks[1].id, home.own);
    Ok(())
}
