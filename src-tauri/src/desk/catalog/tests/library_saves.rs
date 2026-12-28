use super::*;

fn save_catalog(mut data: Data) -> Result<Value> {
    data.catalog.start_writer();
    data.catalog.settle()?;
    data.follow();
    Ok(json!(data))
}

#[test]
fn personal_tags_survive_reopen_and_roll_back_when_a_save_fails() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = reopen(&dir)?;
    let id = Id([1; 32]).to_string();
    let edit = json!({"cmd":"track_tags","revision":0,"definitions":[{"id":"style","name":"Jungle","color":"#43efe2"}],"tracks":[{"key":id}],"add":["style"]});
    assert_eq!(desk.dispatch(edit.clone())?, 1);
    assert!(desk.dispatch(edit).is_err());
    drop(desk);
    let desk = reopen(&dir)?;
    let before = desk.collection()["catalog"]["track_tags"].clone();
    assert_eq!(before["assigned"][&id], json!(["style"]));
    fs::create_dir(dir.path().join("Data").join("collection.tmp"))?;
    assert!(
        desk.dispatch(json!({"cmd":"track_tags","revision":1,"definitions":[]}))
            .is_err()
    );
    assert_eq!(desk.collection()["catalog"]["track_tags"], before);
    Ok(())
}

fn check_row_keys(list: &mut Value) -> Result<()> {
    let Some(rows) = list.as_object_mut().context("Missing list")?.remove("rows") else {
        return Ok(());
    };
    let keys = rows.as_array().context("Invalid row keys")?;
    ensure!(
        keys.len() == list["ids"].as_array().context("Missing tracks")?.len(),
        "Wrong row count"
    );
    let mut unique = HashSet::new();
    for key in keys {
        let key = key.as_str().context("Invalid row key")?;
        ensure!(
            key.len() == 16 && key.bytes().all(|b| b.is_ascii_hexdigit()) && unique.insert(key),
            "Invalid or duplicate row key"
        );
    }
    Ok(())
}

fn check_existing_fields(old: &Value, now: &Value) -> Result<()> {
    for key in ["local", "linked"] {
        ensure!(
            old["catalog"][key] == now["catalog"][key],
            "Changed catalog field {key}"
        );
    }
    for key in ["samples", "links"] {
        ensure!(
            old[key].is_null() || old[key] == now[key],
            "Changed field {key}"
        );
    }
    let mut playlists = now["catalog"]["playlists"].clone();
    for list in playlists.as_array_mut().context("Missing playlists")? {
        check_row_keys(list)?;
    }
    ensure!(
        old["catalog"]["playlists"] == playlists,
        "Changed a playlist or its order"
    );
    for key in ["notes", "heard"] {
        ensure!(
            now["catalog"].get(key).is_none(),
            "Unexpected new field {key}"
        );
    }
    Ok(())
}

// The saved representation of each HashSet can arrive in any order.
// Leave every ordered sequence, especially playlists and cues, intact.
fn ordered(mut value: Value) -> Value {
    for path in [
        "/catalog/apart",
        "/catalog/beatport/review",
        "/catalog/beatport/unavailable",
    ] {
        if let Some(items) = value.pointer_mut(path).and_then(Value::as_array_mut) {
            items.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
        }
    }
    value
}

#[test]
#[ignore = "Pass read-only copies of older collections in SELECTA_MARKER_COPIES"]
fn older_collections_round_trip_without_changing_marker_or_list_data() -> Result<()> {
    let files = std::env::var_os("SELECTA_MARKER_COPIES").context("Missing collection copies")?;
    for file in std::env::split_paths(&files) {
        let bytes = fs::read(file).map_err(|_| anyhow!("Cannot read copy"))?;
        let old: Value = serde_json::from_slice(&bytes).map_err(|_| anyhow!("Invalid copy"))?;
        let data: Data =
            serde_json::from_slice(&bytes).map_err(|_| anyhow!("Cannot open older library"))?;
        let now = save_catalog(data)?;
        check_existing_fields(&old, &now)?;
        let reopened: Data = serde_json::from_value(now.clone())
            .map_err(|_| anyhow!("Cannot reopen saved collection"))?;
        ensure!(
            ordered(save_catalog(reopened)?) == ordered(now),
            "The second save differs"
        );
    }
    Ok(())
}

// Each case starts from a profile saved twice: "Older" is in the good copy,
// "Older" and "Newer" are in the current file.
fn twice_saved() -> Result<(tempfile::TempDir, PathBuf)> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("Data");
    let desk = reopen(&dir)?;
    for name in ["Older", "Newer"] {
        desk.library_request("playlist", &json!({"action":"create","name":name}))?;
    }
    Ok((dir, root))
}
fn reopen(dir: &tempfile::TempDir) -> Result<Arc<Desk>> {
    let base = dir.path().to_owned();
    // A background worker can hold the previous desk, and its lock, a moment longer.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        match Desk::new(base.join("Data"), base.clone(), "auto-saves".into()) {
            Err(e) if e.to_string().contains("in use") && std::time::Instant::now() < deadline => {
                thread::sleep(std::time::Duration::from_millis(5));
            }
            result => return result,
        }
    }
}
fn names(desk: &Desk) -> Vec<String> {
    let data = desk.data.lock();
    let mut names: Vec<_> = data.catalog.playlists.iter().map(|l| &l.name).collect();
    names.sort();
    names.into_iter().cloned().collect()
}
fn files(root: &std::path::Path) -> Result<Vec<String>> {
    let mut found = vec![];
    for f in fs::read_dir(root)? {
        let name = f?.file_name().to_string_lossy().into_owned();
        if name.starts_with("collection.") && name != "collection.lock" {
            found.push(name);
        }
    }
    found.sort();
    Ok(found)
}

#[test]
fn a_new_profile_starts_empty_and_each_save_keeps_the_previous_contents() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("Data");
    let desk = reopen(&dir)?;
    assert!(names(&desk).is_empty() && files(&root)?.is_empty());
    assert_eq!(desk.take_warning(), "");
    let mut previous = None;
    for name in ["A", "B", "C"] {
        desk.library_request("playlist", &json!({"action":"create","name":name}))?;
        assert_eq!(fs::read(root.join("collection.good.json")).ok(), previous);
        previous = Some(fs::read(root.join("collection.json"))?);
    }
    assert_eq!(files(&root)?, ["collection.good.json", "collection.json"]);
    // Damage behind the app's back must not reach the good copy.
    let good = fs::read(root.join("collection.good.json"))?;
    fs::write(root.join("collection.json"), b"{\"entries\":[")?;
    desk.library_request("playlist", &json!({"action":"create","name":"D"}))?;
    assert_eq!(fs::read(root.join("collection.good.json"))?, good);
    drop(desk);
    let desk = reopen(&dir)?;
    assert_eq!(names(&desk), ["A", "B", "C", "D"]);
    assert_eq!(desk.take_warning(), "");
    Ok(())
}

#[test]
fn a_damaged_or_missing_library_opens_from_the_good_copy() -> Result<()> {
    let whole = {
        let (_dir, root) = twice_saved()?;
        fs::read(root.join("collection.json"))?
    };
    let half = whole[..whole.len() / 2].to_vec();
    let zeros = vec![0; whole.len()];
    for damage in [Some(half), Some(vec![]), Some(zeros), None] {
        let (dir, root) = twice_saved()?;
        let main = root.join("collection.json");
        let good = fs::read(root.join("collection.good.json"))?;
        match &damage {
            Some(bytes) => fs::write(&main, bytes)?,
            None => fs::remove_file(&main)?,
        }
        let desk = reopen(&dir)?;
        assert_eq!(names(&desk), ["Older"]);
        let warning = desk.take_warning().as_str().unwrap().to_owned();
        assert!(warning.contains("last good copy"), "{warning}");
        assert_eq!(fs::read(&main)?, good);
        assert_eq!(fs::read(root.join("collection.good.json"))?, good);
        let kept = root.join("collection.damaged-1.json");
        assert_eq!(fs::read(&kept).ok(), damage);
        assert_eq!(
            warning.contains("collection.damaged-1.json"),
            damage.is_some()
        );
        drop(desk);
        // The repaired profile opens normally. A second accident keeps both files.
        assert_eq!(reopen(&dir)?.take_warning(), "");
        fs::write(&main, b"again")?;
        reopen(&dir)?;
        assert_eq!(fs::read(&kept).ok(), damage.or(Some(b"again".into())));
    }
    Ok(())
}

#[test]
fn an_unusable_library_is_refused_without_changing_any_file() -> Result<()> {
    let newer = br#"{"entries":{"format":2},"links":[],"favorites":{}}"#.as_slice();
    // (current file, good copy, expected words). None leaves the good copy alone.
    for (main, copy, words) in [
        (b"{".as_slice(), Some(b"".as_slice()), "damaged"),
        (newer, None, "newer version"),
        (b"{", Some(newer), "newer version"),
    ] {
        let (dir, root) = twice_saved()?;
        fs::write(root.join("collection.json"), main)?;
        if let Some(copy) = copy {
            fs::write(root.join("collection.good.json"), copy)?;
        }
        let good = fs::read(root.join("collection.good.json"))?;
        let error = format!("{:#}", reopen(&dir).err().context("Opened")?);
        assert!(error.contains(words), "{error}");
        assert_eq!(files(&root)?, ["collection.good.json", "collection.json"]);
        assert_eq!(fs::read(root.join("collection.json"))?, main);
        assert_eq!(fs::read(root.join("collection.good.json"))?, good);
    }
    // Damaged with no copy at all, and only a damaged copy left.
    for name in ["collection.json", "collection.good.json"] {
        assert_lone_damaged_file_unchanged(name)?;
    }
    Ok(())
}

fn assert_lone_damaged_file_unchanged(name: &str) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("Data");
    fs::create_dir(&root)?;
    fs::write(root.join(name), b"{")?;
    assert!(reopen(&dir).is_err());
    assert_eq!(files(&root)?, [name]);
    assert_eq!(fs::read(root.join(name))?, b"{");
    Ok(())
}

#[test]
fn controller_input_never_waits_for_a_library_save() -> Result<()> {
    let desk = flx_decks(480_000)?;
    let live = desk.mode.lock().session()?.live.clone();
    let clip = live.lock().mix.clips[0].clone().unwrap();
    let id = clip.id;
    desk.lib.remember(clip);
    desk.lib.entries.write().insert(
        id,
        Entry {
            id,
            path: "Generated/slow.wav".into(),
            title: "Slow disk".into(),
            artist: String::new(),
            key: String::new(),
            marks: live.lock().mix.board.decks[0].marks,
            tagged: true,
            has_grid: true,
            meta: Default::default(),
        },
    );
    let marks = |cue: f64| {
        let mut marks = live.lock().mix.board.decks[0].marks;
        marks.cue = cue;
        json!({"side":0,"id":id,"rev":1,"marks":marks})
    };
    type Save = (&'static str, Value, fn(&Desk, &Value) -> Result<()>);
    let saves: [Save; 3] = [
        ("a grid edit", marks(4_800.), |d, v| d.edit(v)),
        (
            "a sampler pad",
            json!({"index":2,"name":"Horn","cut":{"source":id,"start":0,"end":4800}}),
            |d, v| d.sample_command("sample_edit", v).map(drop),
        ),
        (
            "a new playlist",
            json!({"action":"create","name":"Slow"}),
            |d, v| d.library_request("playlist", v).map(drop),
        ),
    ];
    for (n, (what, request, save)) in saves.into_iter().enumerate() {
        desk.flush_library()?;
        let disk = desk.disk.lock();
        let worker = desk.clone();
        let saving = thread::spawn(move || save(&worker, &request));
        // The edit shows only once its save has let go of the library.
        promptly(&desk, what, move |d| {
            loop {
                let done = match n {
                    0 => d.lib.lookup(id)?.marks.cue == 4_800. && d.data.try_lock().is_some(),
                    1 => d.data.lock().samples[2].is_some(),
                    _ => !d.data.lock().catalog.playlists.is_empty(),
                };
                if done {
                    return Ok(());
                }
                thread::sleep(std::time::Duration::from_millis(1));
            }
        });
        assert!(!saving.is_finished());
        // Hot cue pad, mark cue and memory cue, as the MIDI thread runs them.
        promptly(&desk, what, move |d| {
            let note = n as u8;
            d.midi
                .test_message(d, "lab-flx", vec![[0x97, note, 127], [0x97, note, 0]])?;
            d.midi
                .test_message(d, "lab-flx", vec![[0x90, 73, 127], [0x90, 73, 0]])?;
            d.remember_beat(0, id, 1)
        });
        drop(disk);
        saving.join().unwrap()?;
    }
    desk.flush_library()?;
    let saved: Data = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
    let mut slots: Vec<_> = saved.catalog.local[&id]
        .cues
        .iter()
        .map(|c| c.slot)
        .collect();
    slots.sort();
    assert_eq!(slots, [None, Some(0), Some(1), Some(2)]);
    assert_eq!(saved.entries[0].marks.cue, 240_000.);
    assert!(saved.samples[2].is_some());
    assert_eq!(saved.catalog.playlists[0].name, "Slow");
    Ok(())
}

#[test]
fn a_failed_controller_save_warns_and_is_tried_again() -> Result<()> {
    let desk = flx_decks(480_000)?;
    let id = Id([42; 32]);
    let blocker = desk.root.join("collection.tmp");
    fs::create_dir(&blocker)?;
    desk.take_warning();
    desk.remember_beat(0, id, 1)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        let warning = desk.take_warning();
        if warning.as_str().unwrap().contains("save your library") {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "No warning");
        thread::sleep(std::time::Duration::from_millis(1));
    }
    assert!(!desk.root.join("collection.json").exists());
    fs::remove_dir(blocker)?;
    // Closing the app takes this path.
    desk.flush_library()?;
    let saved: Data = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
    assert_eq!(saved.catalog.local[&id].cues.len(), 1);
    Ok(())
}

#[test]
fn a_failed_restore_leaves_the_damaged_file_and_says_the_copy_is_safe() -> Result<()> {
    let (dir, root) = twice_saved()?;
    fs::write(root.join("collection.json"), b"{")?;
    let good = fs::read(root.join("collection.good.json"))?;
    // Stands in for a full disk.
    fs::create_dir(root.join("collection.tmp"))?;
    let error = format!("{:#}", reopen(&dir).err().context("Opened")?);
    assert!(error.contains("last good copy is safe"), "{error}");
    assert_eq!(fs::read(root.join("collection.json"))?, b"{");
    assert_eq!(fs::read(root.join("collection.good.json"))?, good);
    fs::remove_dir(root.join("collection.tmp"))?;
    let warning = reopen(&dir)?.take_warning();
    assert!(
        warning
            .as_str()
            .unwrap()
            .contains("collection.damaged-1.json")
    );
    Ok(())
}

#[cfg(windows)]
#[test]
fn a_blocked_save_keeps_the_older_good_copy() -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let (dir, root) = twice_saved()?;
    let desk = reopen(&dir)?;
    let before =
        ["collection.good.json", "collection.json"].map(|n| fs::read(root.join(n)).unwrap());
    assert_ne!(before[0], before[1]);
    // Read and write sharing without delete, as a backup tool may hold it.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(3)
        .open(root.join("collection.json"))?;
    let edit = json!({"action":"create","name":"Blocked"});
    assert!(desk.library_request("playlist", &edit).is_err());
    drop(held);
    assert_eq!(files(&root)?, ["collection.good.json", "collection.json"]);
    let after =
        ["collection.good.json", "collection.json"].map(|n| fs::read(root.join(n)).unwrap());
    assert_eq!(before, after);
    Ok(())
}
