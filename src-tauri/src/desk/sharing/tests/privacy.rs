//! Shared checks for retagging files and keeping copies private across the desk.
use super::*;

/// Edit a file's tags: new bytes and a new hash for the same recording.
pub(super) fn retag(path: &std::path::Path) -> Result<Id> {
    use std::io::Write;
    let mut file = fs::OpenOptions::new().append(true).open(path)?;
    file.write_all(b"LIST\x04\0\0\0INFO")?;
    drop(file);
    Ok(scan(path)?.id)
}
/// Everything that asks whether a track is private gives the same answer.
pub(super) fn private_everywhere(desk: &Arc<Desk>, id: Id) -> Result<bool> {
    let private = desk.data.lock().catalog.protected(id);
    let agree = |what: &str, answer: bool| assert_eq!(answer, private, "{what}");
    agree("deck load", Platform::private(&**desk, id));
    agree("room preview", !desk.data.lock().catalog.automatic(id));
    agree(
        "shared list",
        !desk.shared_tracks("all").contains(&id.to_string()),
    );
    agree("shared title", catalogue::song(desk, id).is_none());
    agree(
        "friend's request",
        !catalogue::permitted(desk, id, |_| true),
    );
    if let Ok(e) = desk.lib.lookup(id)
        && e.path.is_file()
    {
        agree("own copy of a friend's track", !desk.may_own_copy(&e));
    }
    agree("friend's preview", audio::preview(desk, id).is_err());
    agree("friend's download", audio::read(desk, id, 0).is_err());
    let open = desk.dispatch(json!({"cmd":"sample_open","id":id}))?;
    agree("sampler", open["private"] == true);
    agree("paired computer", desk.original(&id.to_string()).is_err());
    let view = desk.collection();
    let catalog = &view["catalog"];
    let marked = catalog["private_tracks"].as_array().unwrap();
    let listed = catalog["playlists"].as_array().unwrap().iter().any(|l| {
        let locked = catalog["private_lists"].as_array().unwrap();
        locked.contains(&l["key"]) && l["ids"].as_array().unwrap().contains(&json!(id))
    });
    agree(
        "library view",
        listed
            || marked.contains(&json!(id))
            || catalog["private_from"].get(id.to_string()).is_some(),
    );
    Ok(private)
}
pub(super) fn lock(desk: &Desk, id: Id, private: bool) -> Result<Value> {
    desk.library_request("privacy", &json!({"id":id,"private":private}))
}
