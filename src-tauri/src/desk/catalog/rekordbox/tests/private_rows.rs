//! What a private row of a linked library says about its file.
use super::*;
use crate::desk::computers;
use std::slice::from_ref;

fn read(desk: &Desk) {
    let mut rows = PrivateRows::default();
    while rows.turn(desk) {}
}
fn catalog(desk: &Arc<Desk>) -> Value {
    desk.collection()["catalog"].clone()
}
/// The private playlists that could hold any file.
fn unread(desk: &Desk) -> Vec<String> {
    let data = desk.data.lock();
    data.catalog.unread_lists.iter().cloned().collect()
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
    assert_eq!(unread(desk), ["rk-list-1"]);
    assert!(catalog(desk)["private_from"].get(&id).is_none());
    let before = desk.lib.entries.read().len();
    read(desk);
    let now = catalog(desk);
    assert!(unread(desk).is_empty());
    assert!(now["private_from"][&id].is_string());
    assert_eq!(desk.lib.entries.read().len(), before);
    // Edited at its place, it may be another file.
    let path = home.root.path().join("secret.wav");
    let mut bytes = fs::read(&path)?;
    bytes.extend(b"LIST\x04\0\0\0INFO");
    fs::write(&path, bytes)?;
    refresh(desk, |_| ())?;
    assert_eq!(unread(desk), ["rk-list-1"]);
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
    assert_eq!(unread(desk), ["rk-list-2"]);
    read(desk);
    assert!(unread(desk).is_empty());
    // On a drive that isn't connected. Only the file of one of them is known.
    refresh(desk, |index| {
        for row in ["rb:1", "rb:2", "rb:3"] {
            index["items"][row]["issue"] = json!("Original file unavailable");
        }
        index["items"]["rb:3"]["fields"]["Location"] = json!("Q:\\Music\\cloud.wav");
    })?;
    let now = catalog(desk);
    assert!(now["private_from"][&linked].is_string());
    assert_eq!(unread(desk), ["rk-list-2"]);
    // Not even its address, as for a song of a drive that was never here.
    refresh(desk, |index| {
        let fields = index["items"]["rb:3"]["fields"].as_object_mut().unwrap();
        fields.remove("Location");
        fields.remove("Kind");
    })?;
    assert_eq!(unread(desk), ["rk-list-2"]);
    // It ends once the playlist has no such row any more.
    refresh(desk, |index| index["lists"][1]["ids"] = json!(["rb:1"]))?;
    assert!(unread(desk).is_empty());
    Ok(())
}

#[test]
fn a_closed_library_says_what_it_knew_about_its_playlists() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    let close = || {
        desk.native.clear();
        desk.native.others.lock().clear();
    };
    lock(desk, "rk-list-1", false)?;
    close();
    // Its row was never loaded, and nobody made the playlist private before.
    lock(desk, "rk-list-1", true)?;
    assert_eq!(unread(desk), ["rk-list-1"]);
    desk.library_request("xml", &json!({"method":"connect"}))?;
    read(desk);
    assert!(unread(desk).is_empty());
    close();
    // The other playlist has a row that was never loaded too.
    lock(desk, "rk-list-2", true)?;
    assert_eq!(unread(desk), ["rk-list-2"]);
    desk.library_request("xml", &json!({"method":"connect"}))?;
    read(desk);
    for key in ["rk-list-1", "rk-list-2"] {
        lock(desk, key, false)?;
    }
    assert_eq!(catalog(desk)["private_from"], Value::Null);
    close();
    // Files that were only read are still those of its rows.
    lock(desk, "rk-list-2", true)?;
    assert!(unread(desk).is_empty());
    for name in ["linked", "secret"] {
        let id = scan(&home.root.path().join(format!("{name}.wav")))?.id;
        assert!(catalog(desk)["private_from"][id.to_string()].is_string());
    }
    // What is saved says so too, and a link from an older app says nothing.
    let saved: Value = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
    let open = |saved: &Value| -> Result<_> {
        let mut c: Catalog = serde_json::from_value(saved["catalog"].clone())?;
        c.settle_privacy(&desk.lib.entries.read(), &[]);
        Ok(c.unread_lists.into_iter().collect::<Vec<_>>())
    };
    assert!(open(&saved)?.is_empty());
    let mut older = saved;
    let link = older["catalog"]["linked"].as_object_mut().unwrap();
    assert!(link.remove("known").is_some());
    assert_eq!(open(&older)?, ["rk-list-2"]);
    Ok(())
}

#[test]
fn a_row_that_moved_or_changed_before_its_file_went_away_could_be_any_file() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    read(desk);
    let epoch = desk.collection()["native"]["epoch"].clone();
    desk.resolve_native(&json!({"key":"rb:1","epoch":epoch}))?;
    // One file was only read, the other one is loaded.
    for (row, list, name) in [
        ("rb:2", "rk-list-1", "secret.wav"),
        ("rb:1", "rk-list-2", "linked.wav"),
    ] {
        lock(desk, "rk-list-1", false)?;
        refresh(desk, |index| index["lists"][1]["ids"] = json!(["rb:1"]))?;
        lock(desk, list, true)?;
        let (path, away) = (home.root.path().join(name), home.root.path().join("away"));
        fs::rename(&path, &away)?;
        refresh(desk, |_| ())?;
        assert!(unread(desk).is_empty(), "{row} is where it was");
        // On a drive that isn't connected, then on a network drive.
        for place in [Some(json!("Q:\\Music\\better.wav")), None] {
            refresh(desk, |index| {
                let item = &mut index["items"][row];
                item["issue"] = json!("No local audio file in Rekordbox");
                let fields = item["fields"].as_object_mut().unwrap();
                match place {
                    Some(place) => fields.insert("Location".into(), place),
                    None => fields.remove("Location"),
                };
            })?;
            assert_eq!(unread(desk), [list]);
        }
        refresh(desk, |index| {
            index["items"][row]["issue"] = json!("");
            index["items"][row]["fields"]["Location"] = json!(path);
        })?;
        assert!(unread(desk).is_empty());
        fs::rename(&away, &path)?;
        refresh(desk, |_| ())?;
        assert!(unread(desk).is_empty());
        if row == "rb:1" {
            let epoch = desk.collection()["native"]["epoch"].clone();
            desk.resolve_native(&json!({"key":row,"epoch":epoch}))?;
        }
        // Edited at its place, and gone before anything read it again.
        let mut bytes = fs::read(&path)?;
        bytes.extend(b"LIST\x04\0\0\0INFO");
        fs::write(&path, bytes)?;
        refresh(desk, |_| ())?;
        assert_eq!(unread(desk), [list]);
        fs::rename(&path, &away)?;
        refresh(desk, |_| ())?;
        assert_eq!(unread(desk), [list]);
        fs::rename(&away, &path)?;
        lock(desk, list, false)?;
    }
    Ok(())
}

#[test]
fn an_index_of_an_older_reader_does_not_tell_network_files_from_streaming() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    lock(desk, "rk-list-2", true)?;
    read(desk);
    assert!(unread(desk).is_empty());
    // It saved the same rows without saying who read them.
    let path = desk.root.join("Rekordbox.index");
    let saved = fs::read(&path)?;
    let start = saved.iter().position(|b| *b == b'{').unwrap();
    fs::write(&path, [&saved[..64], &saved[start..]].concat())?;
    desk.native.clear();
    desk.library_request("xml", &json!({"method":"connect"}))?;
    assert_eq!(unread(desk), ["rk-list-2"]);
    desk.native.clear();
    lock(desk, "rk-list-1", false)?;
    assert_eq!(unread(desk), ["rk-list-2"]);
    desk.library_request("xml", &json!({"method":"refresh"}))?;
    assert!(unread(desk).is_empty());
    Ok(())
}

#[test]
fn a_loaded_serato_track_is_known_while_its_file_is_missing() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    exchange::serato::tests::fixture(&desk.root.join("Imports"));
    let library = |method: &str| {
        let request = json!({"provider":"serato","method":method});
        desk.library_request("xml", &request)
    };
    library("folder")?;
    let edition = || desk.native.others.lock()[&Kind::Serato].clone();
    let list = |name: &str| {
        let edition = edition();
        let list = edition.index.lists.iter().find(|l| l.name == name);
        list.unwrap().clone()
    };
    let song = desk.root.join("Imports/Mix/左.wav");
    let id = scan(&song)?.id.to_string();
    let (row, epoch) = (list("Alpha").ids[0].clone(), edition().epoch);
    desk.resolve_native(&json!({"key":row,"epoch":epoch}))?;
    let wav = fs::read(&song)?;
    fs::remove_file(&song)?;
    library("refresh")?;
    let alpha = list("Alpha");
    assert!(alpha.ids[0].starts_with("serato:missing:"));
    lock(desk, "rk-list-1", false)?;
    lock(desk, &alpha.key, true)?;
    assert!(unread(desk).is_empty());
    assert!(catalog(desk)["private_from"][&id].is_string());
    // Edited while it was back, and gone before anything read it again.
    fs::write(&song, [&wav[..], b"LIST\x04\0\0\0INFO"].concat())?;
    library("refresh")?;
    assert_eq!(unread(desk), from_ref(&alpha.key));
    fs::remove_file(&song)?;
    library("refresh")?;
    assert_eq!(unread(desk), from_ref(&alpha.key));
    lock(desk, &alpha.key, false)?;
    // One that was never there.
    let deep = list("深い").key;
    lock(desk, &deep, true)?;
    assert_eq!(unread(desk), [deep]);
    Ok(())
}

#[test]
fn a_private_xml_playlist_with_missing_music_could_be_any_file() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    let away = home.root.path().join("away.wav");
    let secret = home.root.path().join("secret.wav");
    fs::rename(&secret, &away)?;
    let at = url::Url::from_file_path(&secret).unwrap().to_string();
    let at = at.replace("file:///", "file://localhost/");
    fs::write(
        desk.root.join("Imports/rekordbox.xml"),
        format!(
            r#"<DJ_PLAYLISTS><COLLECTION Entries="2">
        <TRACK TrackID="1" Name="Secret" Artist="Lake" Location="{at}"/>
        <TRACK TrackID="2" Name="Cloud" Artist="Lake" Location="file://localhost/soundcloud%3Atracks%3A7"/>
        </COLLECTION><PLAYLISTS><NODE Name="ROOT" Type="0">
        <NODE Type="1" Name="Dubs"><TRACK Key="1"/><TRACK Key="2"/></NODE>
        <NODE Type="1" Name="Stream"><TRACK Key="2"/></NODE>
        </NODE></PLAYLISTS></DJ_PLAYLISTS>"#
        ),
    )?;
    desk.library_request("xml", &json!({"method":"choose"}))?;
    let key = |n: usize| catalog(desk)["linked"]["lists"][n]["key"].clone();
    let (dubs, stream) = (key(0), key(1));
    lock(desk, stream.as_str().unwrap(), true)?;
    assert!(unread(desk).is_empty());
    lock(desk, dubs.as_str().unwrap(), true)?;
    assert_eq!(json!(unread(desk)), json!([dubs]));
    fs::rename(&away, &secret)?;
    desk.library_request("xml", &json!({"method":"refresh"}))?;
    assert!(unread(desk).is_empty());
    Ok(())
}

#[test]
fn a_private_playlist_of_another_computer_waits_for_its_files() -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    lock(desk, "rk-list-1", false)?;
    let list = |ids: Value| {
        let list = json!({"key":"mine-a","name":"A","folder":[],"ids":ids});
        let mut data = desk.data.lock();
        data.catalog.playlists = vec![serde_json::from_value(list).unwrap()];
        desk.settle_privacy(&mut data);
    };
    list(json!(["waiting:0011223344556677"]));
    assert!(unread(desk).is_empty());
    lock(desk, "mine-a", true)?;
    assert_eq!(unread(desk), ["mine-a"]);
    list(json!([home.own, "ref:beatport:12"]));
    assert!(unread(desk).is_empty());
    Ok(())
}

fn edit(song: &Path) -> Result<()> {
    let mut bytes = fs::read(song)?;
    bytes.extend(b"LIST\x04\0\0\0INFO");
    Ok(fs::write(song, bytes)?)
}
/// One song in one playlist, with the sizes that the database and the playlist
/// have for it. Traktor has it twice where they differ.
fn one_song(kind: Kind, imports: &Path, song: &Path, size: u64, listed: u64) -> Result<()> {
    let at = song.to_str().unwrap();
    let put = |file: &str, text: String| -> Result<()> {
        let file = imports.join(file);
        fs::create_dir_all(file.parent().unwrap())?;
        Ok(fs::write(file, text)?)
    };
    match kind {
        Kind::VirtualDj => {
            put(
                "VirtualDJ/database.xml",
                format!(
                    r#"<VirtualDJ_Database Version="8.5"><Song FilePath="{at}" FileSize="{size}"/></VirtualDJ_Database>"#
                ),
            )?;
            put(
                "VirtualDJ/MyLists/Dubs.vdjfolder",
                format!(r#"<VirtualFolder><song path="{at}" size="{listed}"/></VirtualFolder>"#),
            )
        }
        Kind::Engine => {
            let db = imports.join("Engine Library/Database2/m.db");
            fs::create_dir_all(db.parent().unwrap())?;
            let _ = fs::remove_file(&db);
            exchange::sqlite::synthetic(
                &db,
                &format!(
                    "CREATE TABLE Information(uuid TEXT);
                    INSERT INTO Information VALUES ('library');
                    CREATE TABLE Track(id INTEGER PRIMARY KEY, path TEXT, title TEXT, artist TEXT, fileBytes INTEGER);
                    INSERT INTO Track VALUES (1,'../song.wav','A','B',{size});
                    CREATE TABLE Playlist(id INTEGER PRIMARY KEY, title TEXT, parentListId INTEGER, nextListId INTEGER);
                    INSERT INTO Playlist VALUES (1,'Dubs',0,0);
                    CREATE TABLE PlaylistEntity(id INTEGER PRIMARY KEY, listId INTEGER, trackId INTEGER, databaseUuid TEXT, nextEntityId INTEGER);
                    INSERT INTO PlaylistEntity VALUES (1,1,1,'library',0);"
                ),
            );
            Ok(())
        }
        Kind::Traktor => {
            let (drive, path) = at.split_once('\\').unwrap();
            let path = path.replace('\\', "/:");
            let dir = path.strip_suffix("song.wav").unwrap();
            let entry = format!(
                r#"<ENTRY TITLE="A"><LOCATION VOLUME="{drive}" DIR="/:{dir}" FILE="song.wav"/></ENTRY>"#
            );
            let entries = entry.repeat(1 + usize::from(size != song.metadata()?.len()));
            put(
                "Native Instruments/Traktor 4.1.0/collection.nml",
                format!(
                    r#"<NML VERSION="19"><COLLECTION>{entries}</COLLECTION><PLAYLISTS><NODE NAME="$ROOT" TYPE="FOLDER"><SUBNODES><NODE TYPE="PLAYLIST" NAME="Dubs"><PLAYLIST TYPE="LIST"><ENTRY><PRIMARYKEY TYPE="TRACK" KEY="{drive}/:{path}"/></ENTRY></PLAYLIST></NODE></SUBNODES></NODE></PLAYLISTS></NML>"#
                ),
            )
        }
        Kind::Itunes => put(
            "iTunes/iTunes Music Library.xml",
            format!(
                "<plist><dict><key>Tracks</key><dict><key>2</key><dict><key>Track ID</key><integer>2</integer><key>Name</key><string>A</string><key>Location</key><string>{}</string></dict></dict><key>Playlists</key><array><dict><key>Name</key><string>Dubs</string><key>Playlist Persistent ID</key><string>AB</string><key>Playlist Items</key><array><dict><key>Track ID</key><integer>2</integer></dict></array></dict></array></dict></plist>",
                url::Url::from_file_path(song).unwrap()
            ),
        ),
        _ => unreachable!(),
    }
}

/// A private row that differs from its database goes by the file on disk.
fn differs_from_its_database(kind: Kind) -> Result<()> {
    for loaded in [false, true] {
        let home = computers::tests::home(2);
        let desk = &home.desk;
        lock(desk, "rk-list-1", false)?;
        let imports = desk.root.join("Imports");
        let song = imports.join("song.wav");
        fs::copy(home.root.path().join("secret.wav"), &song)?;
        edit(&song)?;
        let size = || song.metadata().unwrap().len();
        let was = size();
        let library = |method: &str| {
            let request = json!({"provider":kind,"method":method});
            desk.library_request("xml", &request)
        };
        one_song(kind, &imports, &song, was, was)?;
        library("file")?;
        let edition = || desk.native.others.lock()[&kind].clone();
        let (list, epoch) = (edition().index.lists[0].clone(), edition().epoch);
        lock(desk, &list.key, true)?;
        assert_eq!(unread(desk), from_ref(&list.key));
        if loaded {
            desk.resolve_native(&json!({"key":list.ids[0],"epoch":epoch}))?;
        } else {
            read(desk);
        }
        assert!(unread(desk).is_empty());
        let mut ids = vec![scan(&song)?.id.to_string()];

        // The database still has the file from before.
        edit(&song)?;
        one_song(kind, &imports, &song, was, was)?;
        library("refresh")?;
        let row = edition().index.items[&list.ids[0]].clone();
        assert!(!row.issue.is_empty() && row.fields.contains_key("Location"));
        assert_eq!(unread(desk), from_ref(&list.key), "loaded: {loaded}");
        let away = imports.join("away");
        fs::rename(&song, &away)?;
        library("refresh")?;
        assert_eq!(unread(desk), from_ref(&list.key), "loaded: {loaded}");
        fs::rename(&away, &song)?;
        library("refresh")?;
        read(desk);
        ids.push(scan(&song)?.id.to_string());
        let named = || {
            assert!(unread(desk).is_empty(), "loaded: {loaded}");
            let now = catalog(desk);
            for id in &ids {
                assert!(now["private_from"][id].is_string(), "loaded: {loaded}");
            }
        };
        named();
        library("refresh")?;
        named();

        // The database has the new size and the playlist doesn't.
        one_song(kind, &imports, &song, size(), was)?;
        library("refresh")?;
        read(desk);
        named();
        assert!(!desk.shared_tracks("all").contains(&list.ids[0]));
    }
    Ok(())
}

#[test]
fn a_private_virtualdj_row_of_another_size_goes_by_its_file() -> Result<()> {
    differs_from_its_database(Kind::VirtualDj)
}
#[test]
fn a_private_engine_row_of_another_size_goes_by_its_file() -> Result<()> {
    differs_from_its_database(Kind::Engine)
}
#[test]
fn a_private_traktor_row_that_is_there_twice_goes_by_its_file() -> Result<()> {
    differs_from_its_database(Kind::Traktor)
}

/// A file that is only in the cloud, or behind a link, can't be played. It is
/// still there, and may be another one than before.
#[cfg(windows)]
fn changes_and_leaves_for_the_cloud(kind: Kind) -> Result<()> {
    let home = computers::tests::home(2);
    let desk = &home.desk;
    lock(desk, "rk-list-1", false)?;
    let imports = desk.root.join("Imports");
    let library = |method: &str| {
        let request = json!({"provider":kind,"method":method});
        desk.library_request("xml", &request)
    };
    let song = if kind == Kind::Serato {
        exchange::serato::tests::fixture(&imports);
        library("folder")?;
        imports.join("Mix/左.wav")
    } else {
        let song = imports.join("song.wav");
        fs::copy(home.root.path().join("secret.wav"), &song)?;
        let size = song.metadata()?.len();
        one_song(kind, &imports, &song, size, size)?;
        library("file")?;
        song
    };
    let edition = desk.native.others.lock()[&kind].clone();
    let lists = &edition.index.lists;
    let list = lists.iter().find(|l| l.ids.len() == 1).unwrap();
    lock(desk, &list.key, true)?;
    desk.resolve_native(&json!({"key":list.ids[0],"epoch":edition.epoch}))?;
    let cloud = |on: &str| -> Result<()> {
        let mut attrib = std::process::Command::new("attrib");
        assert!(attrib.arg(on).arg(&song).status()?.success());
        library("refresh")?;
        Ok(())
    };
    cloud("+O")?;
    assert!(unread(desk).is_empty());
    cloud("-O")?;
    edit(&song)?;
    cloud("+O")?;
    assert_eq!(unread(desk), from_ref(&list.key));
    // It isn't fetched only to read it.
    read(desk);
    assert_eq!(unread(desk), from_ref(&list.key));
    cloud("-O")?;
    read(desk);
    assert!(unread(desk).is_empty());
    let id = scan(&song)?.id.to_string();
    assert!(catalog(desk)["private_from"][id].is_string());
    Ok(())
}
#[cfg(windows)]
#[test]
fn a_private_itunes_file_that_changed_in_the_cloud_could_be_any_file() -> Result<()> {
    changes_and_leaves_for_the_cloud(Kind::Itunes)
}
#[cfg(windows)]
#[test]
fn a_private_serato_file_that_changed_in_the_cloud_could_be_any_file() -> Result<()> {
    changes_and_leaves_for_the_cloud(Kind::Serato)
}
