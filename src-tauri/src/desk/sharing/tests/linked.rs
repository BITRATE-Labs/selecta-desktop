//! Fixtures for overlapping linked libraries with unread and unavailable rows.
use super::*;
use computers::tests::Home;

pub(super) fn add_unread_playlist(home: &Home) -> Result<Id> {
    let desk = &home.desk;
    let file = |name: &str| home.root.path().join(name);
    fs::copy(file("own.wav"), file("copy.wav"))?;
    let copy = retag(&file("copy.wav"))?;
    let imports = desk.root.join("Imports");
    let db = imports.join("master.db");
    let mut index: Value = serde_json::from_slice(&fs::read(&db)?)?;
    let items = &mut index["items"];
    items["rb:1"]["fields"]["TotalTime"] = json!("2");
    for (key, name) in [("rb:4", "gone.wav"), ("rb:5", "copy.wav")] {
        items[key] = json!({"fields":{"Location":file(name),"Name":name}});
    }
    index["lists"]
        .as_array_mut()
        .unwrap()
        .push(json!({"key":"rk-list-3","name":"Set","folder":[],
            "ids":["rb:5","rb:4","rb:1","rb:2","rb:3","rb:1"]}));
    fs::write(&db, serde_json::to_vec(&index)?)?;
    desk.library_request("xml", &json!({"method":"refresh"}))?;

    Ok(copy)
}

pub(super) fn overlap(home: &Home) -> Result<Id> {
    let desk = &home.desk;
    let imports = desk.root.join("Imports");
    let file = |name: &str| home.root.path().join(name);
    // Another linked library with one file of its own and one they share.
    fs::copy(file("linked.wav"), file("other.wav"))?;
    let other = retag(&file("other.wav"))?;
    let song = |name: &str| {
        let path = file(name);
        let path = path.to_string_lossy();
        format!(r#"<Song FilePath="{path}"><Tags Title="{name}"/></Song>"#)
    };
    fs::create_dir(imports.join("VirtualDJ"))?;
    fs::write(
        imports.join("VirtualDJ/database.xml"),
        format!(
            r#"<VirtualDJ_Database Version="8.5">{}{}</VirtualDJ_Database>"#,
            song("other.wav"),
            song("linked.wav")
        ),
    )?;
    desk.library_request("xml", &json!({"provider":"virtualdj","method":"file"}))?;

    Ok(other)
}
