//! Listing limits, privacy and playlists as seen by the other computer.
use super::*;

use super::browse::{add_lists, add_page};
fn ask(reader: &mut Reader, request: Value) -> Value {
    let (reply, bytes) = reader.reply(request);
    let mut reply = json!(reply);
    reply["bytes"] = json!(bytes.len());
    reply
}

/// The tray keeps the library's place without answering paired computers.
#[cfg(windows)]
#[test]
fn the_tray_serves_no_paired_computer() -> Result<()> {
    let root = tempfile::tempdir()?;
    let window = desk(root.path(), "home");
    window.keep_computer("Travel", &[7; 32], true)?;
    drop(window);
    let folder = root.path().join("home");
    // No test name: a named desk never serves anyway.
    let tray = Desk::open(folder, root.path().into(), String::new(), true)?;
    assert_eq!(read_book(&tray.root)?.len(), 1);
    assert!(tray.computers.serving.lock().is_empty());
    assert_eq!(Arc::weak_count(&tray), 0);
    Ok(())
}
#[test]
fn reading_for_another_computer_adds_nothing_and_withholds_private_tracks() -> Result<()> {
    let home = home(2);
    let desk = &home.desk;
    let saved = fs::read(desk.root.join("collection.json"))?;
    let mut reader = Reader::new(Arc::downgrade(desk), "");
    // An open review, a load or a join holds the mode. None may block this.
    let session = desk.mode.lock();
    let list = ask(&mut reader, json!({"op":"list","offset":0,"later":1}));
    let rows = list["rows"].as_array().unwrap();
    let titles: Vec<_> = rows.iter().map(|r| r["title"].as_str().unwrap()).collect();
    assert_eq!(titles, ["Cloud", "linked", "Tide"]);
    assert_eq!((&list["total"], &list["withheld"]), (&json!(3), &json!(1)));
    assert_eq!(rows[0]["unavailable"], "Streaming track");
    assert!(rows[1].get("id").is_none() && rows[1].get("unavailable").is_none());

    let track = ask(&mut reader, json!({"op":"track","key":"rb:1"}));
    assert_eq!(track["id"], json!(home.linked));
    assert_eq!(track["marks"]["bpm"], 174.);
    assert_eq!(track["marks"]["grid"], 24000.);
    assert_eq!(track["notes"]["cues"][0]["at"], 9000);
    drop(session);
    assert_eq!(desk.lib.list().len(), 1);
    assert_eq!(saved, fs::read(desk.root.join("collection.json"))?);
    // Neither replies nor errors name a file on this computer.
    let folder = home.root.path().file_name().unwrap().to_str().unwrap();
    for reply in [&list, &track] {
        assert!(!reply.to_string().contains(folder));
    }

    let block = |offset: u64, id: &Value| json!({"op":"block","transfer":id,"offset":offset});
    let id = &track["transfer"];
    assert_eq!(ask(&mut reader, block(0, id))["bytes"], json!(192044));
    let own = home.root.path().join("own.wav");
    for bad in [
        block(1, id),
        block(BLOCK as u64, id),
        block(0, &json!("0")),
        json!({"op":"block","transfer":own,"offset":0}),
        json!({"op":"track","key":own}),
        json!({"op":"track","key":"rb:2"}),
        json!({"op":"track","key":"rb:3"}),
        json!({"op":"added later"}),
        json!([]),
    ] {
        let reply = ask(&mut reader, bad);
        assert_eq!(
            (&reply["op"], &reply["bytes"]),
            (&json!("error"), &json!(0))
        );
        assert!(!reply["message"].as_str().unwrap().is_empty());
        assert!(!reply.to_string().contains(folder));
    }
    // A transfer id belongs to one connection and follows later changes.
    let mut other = Reader::new(Arc::downgrade(desk), "");
    assert_eq!(ask(&mut other, block(0, id))["op"], "error");
    let own = ask(&mut reader, json!({"op":"track","key":home.own}));
    desk.library_request("privacy", &json!({"id":home.own,"private":true}))?;
    assert_eq!(ask(&mut reader, block(0, &own["transfer"]))["op"], "error");
    assert_eq!(
        ask(&mut reader, json!({"op":"track","key":home.own}))["op"],
        "error"
    );
    reader
        .transfers
        .values_mut()
        .for_each(|t| t.used -= TRANSFER);
    assert_eq!(ask(&mut reader, block(0, id))["op"], "error");
    Ok(())
}

/// The other computer's playlists: folder, title and the titles in it.
pub(super) fn shelf(listing: &Listing) -> Vec<(String, String, Vec<&str>)> {
    let title = |n: &u32| listing.rows[*n as usize].title.as_str();
    let show = |l: &SharedList| {
        let tracks = l.tracks.iter().map(title).collect();
        (l.folder.join("/"), l.title.clone(), tracks)
    };
    listing.lists.iter().map(show).collect()
}
pub(super) fn own_list(desk: &Desk, key: &str, name: &str, ids: &[Id]) {
    let list = serde_json::from_value(json!({"key":key,"name":name,"folder":[],"ids":ids}));
    let mut data = desk.data.lock();
    data.catalog.playlists.push(list.unwrap());
}
#[test]
fn playlists_come_with_folders_and_order_but_nothing_private() -> Result<()> {
    let home = home(2);
    let desk = &home.desk;
    let path = home.root.path().join("hidden.wav");
    let hidden = recording(&path, 5, 2);
    desk.lib.entries.write().insert(hidden, scan(&path)?);
    desk.library_request("privacy", &json!({"id":hidden,"private":true}))?;
    own_list(desk, "mine-1", "Warm up", &[hidden, home.own]);
    own_list(desk, "mine-2", "My secrets", &[home.own]);
    let read = || {
        let Offered {
            rows,
            lists,
            withheld,
        } = desk.offered();
        Listing {
            rows,
            lists,
            withheld,
            saved: 0,
        }
    };
    let private =
        |key: &str, on: bool| desk.library_request("privacy", &json!({"key":key,"private":on}));
    let late = |tracks| ("Rekordbox/Sets/2026".into(), "Late".into(), tracks);
    let own = |name: &str, tracks| (String::new(), name.into(), tracks);
    assert_eq!(
        shelf(&read()),
        [
            own("Warm up", vec!["Tide"]),
            own("My secrets", vec!["Tide"]),
            late(vec!["linked", "Cloud", "linked"])
        ]
    );
    // A private playlist is gone, and so are its tracks from the others. One
    // with nothing left to offer is gone too.
    private("mine-2", true)?;
    let listing = read();
    assert_eq!(shelf(&listing), [late(vec!["linked", "Cloud", "linked"])]);
    let sent = json!(listing).to_string();
    for name in ["secret", "Dubs", "hidden", "rk-list", "mine-"] {
        assert!(!sent.contains(name), "{name}");
    }
    private("mine-2", false)?;
    // A row that was loaded there keeps its place, and so does an addition.
    let epoch = desk.collection()["native"]["epoch"].clone();
    desk.resolve_native(&json!({"key":"rb:1","epoch":epoch}))?;
    let link = desk.collection()["catalog"]["linked"].clone();
    desk.library_request(
        "playlist",
        &json!({"action":"additions","key":"rk-list-2","source":link["file"],
            "stamp":link["stamp"],"rows":[{"id":home.own,"near":{"row":"rb:3","nth":0,"after":true}}]}),
    )?;
    desk.library_request(
        "playlist",
        &json!({"action":"reorder","key":"mine-2","anchor":"mine-1","after":false}),
    )?;
    let listing = read();
    assert_eq!(
        shelf(&listing),
        [
            own("My secrets", vec!["Tide"]),
            own("Warm up", vec!["Tide"]),
            late(vec!["linked", "Cloud", "Tide", "linked"])
        ]
    );

    // Over the wire, in pages.
    let mut reader = Reader::new(Arc::downgrade(desk), "");
    ask(&mut reader, json!({"op":"list","offset":0}));
    // The crates of another library come too.
    crate::exchange::serato::tests::fixture(&desk.root.join("Imports"));
    desk.library_request("xml", &json!({"provider":"serato","method":"folder"}))?;
    let listing = read();
    let crates = shelf(&listing);
    let deep = |l: &&(String, String, Vec<_>)| l.0 == "Serato/Dawn/Pool" && l.1 == "深い";
    assert_eq!(crates.iter().find(deep).unwrap().2.len(), 4);
    let page = ask(&mut reader, json!({"op":"lists","offset":1}));
    assert_eq!(
        (&page["total"], &page["lists"][0]["title"]),
        (&json!(3), &json!("Warm up"))
    );
    assert_eq!(page["lists"].as_array().unwrap().len(), 2);
    assert_eq!(
        ask(&mut reader, json!({"op":"lists","offset":4}))["op"],
        "error"
    );
    let big = SharedList {
        tracks: vec![0; PAGE_BYTES / 8],
        ..Default::default()
    };
    reader.offered.lists = vec![big; 3];
    let page = ask(&mut reader, json!({"op":"lists","offset":1}));
    assert_eq!(page["lists"].as_array().unwrap().len(), 1);
    let add = |list: SharedList, total| add_lists(&mut vec![], &mut 0, vec![list], total, 1);
    let list = |tracks| SharedList {
        tracks,
        ..Default::default()
    };
    assert!(add(list(vec![0]), 1).is_ok());
    assert!(add(list(vec![1]), 1).is_err());
    assert!(add(list(vec![]), 0).is_err() && add(list(vec![]), usize::MAX).is_err());
    Ok(())
}

/// Copy a list as the window does, for `rowOf` in elsewhere.ts.
pub(super) fn copy_list(desk: &Desk, id: &str, listing: &Listing, list: usize) -> Result<()> {
    let from = format!("pc:{id}");
    let tracks = listing.lists[list].tracks.iter();
    let rows: Vec<_> = tracks
        .map(|n| {
            let Listed {
                key, title, bpm, ..
            } = &listing.rows[*n as usize];
            let file = Id::try_from(key.clone()).is_ok();
            let row = if file {
                key.clone()
            } else {
                format!("{from}:{key}")
            };
            let bpm = bpm.map(|bpm| bpm.to_string()).unwrap_or_default();
            (row, json!({"title":title,"bpm":bpm,"from":from}))
        })
        .collect();
    let own = desk.library_request("playlist", &json!({"action":"own","rows":rows}))?;
    let own: Vec<Option<String>> = serde_json::from_value(own)?;
    let ids: Vec<_> = rows
        .iter()
        .zip(own)
        .map(|((row, _), own)| own.unwrap_or(row.clone()))
        .collect();
    let labels: HashMap<_, _> = rows.into_iter().collect();
    let name = format!("Copy {}", rand::random::<u32>());
    desk.library_request(
        "playlist",
        &json!({"action":"create","name":name,"ids":ids,"labels":labels}),
    )?;
    Ok(())
}
#[test]
fn a_copied_playlist_waits_for_its_tracks() -> Result<()> {
    let home = home(2);
    let travel = desk(home.root.path(), "travel");
    let there = travel.keep_computer("Home", &[7; 32], false)?;
    let Offered { rows, lists, .. } = home.desk.offered();
    let mut listing = Listing {
        rows,
        lists,
        ..Default::default()
    };
    travel.keep_listing(&there.id, &mut listing)?;
    let copy = || copy_list(&travel, &there.id, &listing, 0);
    let ids = |n: usize| travel.data.lock().catalog.playlists[n].ids.clone();
    copy()?;
    let waiting = |key: &str| format!("pc:{}:{key}", there.id);
    let [linked, cloud] = ["rb:1", "rb:3"].map(waiting);
    assert_eq!(ids(0), [linked.clone(), cloud.clone(), linked.clone()]);
    let label = &travel.collection()["catalog"]["playlist_references"][&linked];
    assert_eq!(
        (&label["title"], &label["bpm"]),
        (&json!("linked"), &json!("174"))
    );
    assert!(travel.lib.list().is_empty());

    // Its track arrives with the first load. The other row still waits.
    let entry = scan(&home.root.path().join("linked.wav"))?;
    travel.lib.entries.write().insert(entry.id, entry);
    travel.keep_track(&there.id, "rb:1", home.linked);
    let here = home.linked.to_string();
    assert_eq!(ids(0), [here.clone(), cloud.clone(), here.clone()]);
    // Another copy has what is here from the start.
    copy()?;
    assert_eq!(ids(0), [here.clone(), cloud, here]);
    // It is saved, and nobody else gets a row that isn't here.
    let saved: Value = serde_json::from_slice(&fs::read(travel.root.join("collection.json"))?)?;
    assert_eq!(saved["catalog"]["playlists"][0]["ids"], json!(ids(0)));
    // A track from here can go beside a row that waits.
    let mine = travel.root.join("mine.wav");
    let mine = (recording(&mine, 33, 2), scan(&mine)?);
    travel.lib.entries.write().insert(mine.0, mine.1);
    let key = &travel.data.lock().catalog.playlists[0].key.clone();
    let beside = json!({"index":1,"id":ids(0)[1],"after":true});
    travel.library_request(
        "playlist",
        &json!({"action":"place","key":key,"id":mine.0,"anchor":beside}),
    )?;
    assert_eq!(ids(0)[2], mine.0.to_string());
    Ok(())
}

#[test]
fn a_private_file_stays_private_after_its_tags_change() -> Result<()> {
    let home = home(2);
    let desk = &home.desk;
    let load = || {
        let epoch = desk.collection()["native"]["epoch"].clone();
        desk.resolve_native(&json!({"key":"rb:1","epoch":epoch}))
    };
    load()?;
    let private =
        |id: Id, on: bool| desk.library_request("privacy", &json!({"id":id,"private":on}));
    private(home.linked, true)?;
    let mut reader = Reader::new(Arc::downgrade(desk), "");
    let mut check = |shown: bool| {
        let list = ask(&mut reader, json!({"op":"list","offset":0}));
        let rows = list["rows"].as_array().unwrap();
        assert_eq!(rows.iter().any(|r| r["title"] == "linked"), shown);
        assert_eq!(list["withheld"], if shown { 1 } else { 2 });
        let track = ask(&mut reader, json!({"op":"track","key":"rb:1"}));
        assert_eq!(track["op"], if shown { "track" } else { "error" });
        list
    };
    check(false);
    // Another tag chunk: new bytes and a new hash for the same recording.
    let path = home.root.path().join("linked.wav");
    let mut file = fs::OpenOptions::new().append(true).open(&path)?;
    file.write_all(b"LIST\x04\0\0\0INFO")?;
    drop(file);
    let id = scan(&path)?.id;
    assert_ne!(id, home.linked);
    check(false);
    desk.library_request("xml", &json!({"method":"refresh"}))?;
    check(false);
    // Loading the new version at home doesn't share it either.
    load()?;
    check(false);
    assert_eq!(
        ask(
            &mut Reader::new(Arc::downgrade(desk), ""),
            json!({"op":"track","key":id})
        )["op"],
        "error"
    );
    // The owner can still lift the mark from the row the library shows.
    private(id, false)?;
    let mut reader = Reader::new(Arc::downgrade(desk), "");
    assert_eq!(
        ask(&mut reader, json!({"op":"track","key":id}))["op"],
        "track"
    );
    Ok(())
}

#[test]
fn another_computers_list_has_limits() -> Result<()> {
    let page = |n: usize| -> Vec<Listed> {
        (0..n)
            .map(|_| Listed {
                key: "rb:1".into(),
                title: "\u{7}T".repeat(1000),
                bpm: Some(-1.),
                ..Default::default()
            })
            .collect()
    };
    let (mut rows, mut size) = (vec![], 0);
    add_page(&mut rows, &mut size, page(PAGE), PAGE + 1)?;
    assert_eq!((rows[0].title.len(), rows[0].bpm), (160, None));
    assert_eq!(size, PAGE * 164);
    // More rows than it announced, too long a page, too long a list.
    assert!(add_page(&mut rows, &mut size, page(2), PAGE + 1).is_err());
    assert!(add_page(&mut vec![], &mut 0, page(PAGE + 1), MAX_ROWS).is_err());
    assert!(add_page(&mut vec![], &mut 0, page(1), usize::MAX).is_err());
    assert!(add_page(&mut vec![], &mut (MAX_LIST - 10), page(1), 1).is_err());
    Ok(())
}
