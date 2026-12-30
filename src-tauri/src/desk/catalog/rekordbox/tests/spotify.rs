use super::super::spotify::name_tracks;
use super::*;
use crate::exchange::spotify::Credit;
use std::time::Duration;

#[test]
fn hidden_spotify_rows_get_names_that_survive_a_refresh() -> Result<()> {
    let (_root, desk, db) = profile()?;
    let mut index: Value = serde_json::from_slice(&fs::read(&db)?)?;
    for (n, id) in ["A", "B", "C"].iter().enumerate() {
        let key = format!("rb:9{n}");
        index["items"][&key] = json!({"fields":{"Name":format!("Rekordbox track 9{n}"),
            "SpotifyID":id.repeat(22),"TotalTime":"211"},"issue":"No local audio file in Rekordbox"});
        index["lists"][0]["ids"]
            .as_array_mut()
            .unwrap()
            .push(json!(key));
    }
    index["items"]["rb:92"]["fields"]["Artist"] = json!("Reed");
    fs::write(&db, serde_json::to_vec(&index)?)?;
    desk.read_native("refresh", &Value::Null)?;
    let epoch = desk.native.editions()[0].epoch;

    let mut asked = vec![];
    let mut offline = true;
    let look_up = |id: &str| -> Result<Option<Credit>> {
        ensure!(!std::mem::take(&mut offline), "offline");
        asked.push(id.to_owned());
        Ok(id
            .starts_with('A')
            .then(|| serde_json::from_value(json!({"title":"Glass - VIP","artist":"Lake"})))
            .transpose()?)
    };
    name_tracks(
        &Arc::downgrade(&desk),
        look_up,
        Duration::ZERO,
        Duration::ZERO,
    );
    asked.sort();
    assert_eq!(asked, ["A".repeat(22), "B".repeat(22)]);

    let check = || {
        let edition = desk.native.editions()[0].clone();
        let field = |key: &str, name: &str| edition.index.items[key].fields.get(name).cloned();
        assert_eq!(field("rb:90", "Name").as_deref(), Some("Glass - VIP"));
        assert_eq!(field("rb:90", "Artist").as_deref(), Some("Lake"));
        assert_eq!(
            field("rb:91", "Name").as_deref(),
            Some("Rekordbox track 91")
        );
        assert_eq!(
            field("rb:92", "Name").as_deref(),
            Some("Rekordbox track 92")
        );
        assert_eq!(edition.index.lists[0].ids.len(), 7);
        edition.epoch
    };
    let named = check();
    assert!(named > epoch);
    desk.read_native("refresh", &Value::Null)?;
    assert!(check() > named);
    Ok(())
}
