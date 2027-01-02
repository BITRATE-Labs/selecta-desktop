//! What a private row of a linked library says about its file.
use super::*;
use crate::desk::computers;

fn read(desk: &Desk) {
    let mut rows = PrivateRows::default();
    while rows.turn(desk) {}
}
fn catalog(desk: &Arc<Desk>) -> Value {
    desk.collection()["catalog"].clone()
}
fn refresh(desk: &Arc<Desk>, edit: impl FnOnce(&mut Value)) -> Result<()> {
    let db = desk.root.join("Imports/master.db");
    let mut index: Value = serde_json::from_slice(&fs::read(&db)?)?;
    edit(&mut index);
    fs::write(&db, serde_json::to_vec(&index)?)?;
    desk.library_request("xml", &json!({"method":"refresh"}))?;
    Ok(())
}
fn lock(desk: &Arc<Desk>, key: &str, private: bool) -> Result<Value> {
    desk.library_request("privacy", &json!({"key":key,"private":private}))
}

#[test]
fn a_private_row_that_was_never_loaded_names_its_file() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    let id = scan(&home.root.path().join("secret.wav"))?.id.to_string();
    assert_eq!(catalog(desk)["unread_rows"], json!(["rb:2"]));
    assert!(catalog(desk)["private_from"].get(&id).is_none());
    // Saved by an app that didn't look, and its library isn't open.
    {
        let mut data = desk.data.lock();
        data.catalog.unread_rows = None;
        data.catalog.settle_privacy(&desk.lib.entries.read(), &[]);
    }
    assert_eq!(catalog(desk)["unread_rows"], json!(["rb:2"]));
    let before = desk.lib.entries.read().len();
    read(desk);
    let now = catalog(desk);
    assert_eq!(now["unread_rows"], json!([]));
    assert!(now["private_from"][&id].is_string());
    assert_eq!(desk.lib.entries.read().len(), before);
    // Edited at its place, it may be another file.
    let path = home.root.path().join("secret.wav");
    let mut bytes = fs::read(&path)?;
    bytes.extend(b"LIST\x04\0\0\0INFO");
    fs::write(&path, bytes)?;
    refresh(desk, |_| ())?;
    assert_eq!(catalog(desk)["unread_rows"], json!(["rb:2"]));
    read(desk);
    let now = catalog(desk);
    for id in [id, scan(&path)?.id.to_string()] {
        assert!(now["private_from"][id].is_string());
    }
    lock(desk, "rk-list-1", false)?;
    assert_eq!(catalog(desk)["private_from"], Value::Null);
    Ok(())
}

#[test]
fn a_row_whose_file_moved_or_is_gone_keeps_the_last_one_private() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    lock(desk, "rk-list-1", false)?;
    let epoch = desk.collection()["native"]["epoch"].clone();
    desk.resolve_native(&json!({"key":"rb:1","epoch":epoch}))?;
    let linked = home.linked.to_string();
    let moved = home.root.path().join("moved.wav");
    fs::rename(home.root.path().join("linked.wav"), &moved)?;
    refresh(desk, |index| {
        index["items"]["rb:1"]["fields"]["Location"] = json!(moved);
    })?;
    lock(desk, "rk-list-2", true)?;
    let now = catalog(desk);
    assert!(now["private_from"][&linked].is_string());
    assert_eq!(now["unread_rows"], json!(["rb:1", "rb:2"]));
    read(desk);
    assert_eq!(catalog(desk)["unread_rows"], json!([]));
    // On a drive that isn't connected. Only the file of one of them is known.
    refresh(desk, |index| {
        for row in ["rb:1", "rb:2", "rb:3"] {
            index["items"][row]["issue"] = json!("Original file unavailable");
        }
        index["items"]["rb:3"]["fields"]["Location"] = json!("Q:\\Music\\cloud.wav");
    })?;
    let now = catalog(desk);
    assert!(now["private_from"][&linked].is_string());
    assert_eq!(now["unread_rows"], json!(["rb:3"]));
    // Nobody will ever know which file it was, while its playlist is private.
    refresh(desk, |index| {
        index["items"].as_object_mut().unwrap().remove("rb:3");
        index["lists"][1]["ids"] = json!(["rb:1"]);
    })?;
    assert_eq!(catalog(desk)["unread_rows"], json!(["rb:3"]));
    lock(desk, "rk-list-2", false)?;
    assert_eq!(catalog(desk)["unread_rows"], json!([]));
    Ok(())
}
