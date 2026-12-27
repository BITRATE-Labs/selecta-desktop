use super::*;
// Hand-made and invented. Attribute order, extra attributes and child
// elements follow what Rekordbox writes; values do not come from a real cache.
const UPL: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<rekordbox>
  <Playlist playlist_id="9100001" track_count="3" artwork_url="" duration="600000" title="Night  Shapes" release_date="2026-09-13T10:00:00+00:00" future="x">
    <ArtistItem item_id="0" name="" artwork_url=""/>
    <LabelItem item_id="0" name="" artwork_url=""/>
  </Playlist>
  <Playlist playlist_id="9100002" track_count="5" title="Half Cached"/>
  <Playlist playlist_id="9100003" track_count="12" title="Never Opened"/>
  <Playlist playlist_id="0042" track_count="1" title="Bad id"/>
  <Playlist playlist_id="9100001" track_count="3" title="Duplicate"/>
  <Unknown playlist_id="9100009"/>
</rekordbox>"#;
const PLT1: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<rekordbox>
  <Tracks track_id="7700001" album="Glass" artist="Turn Seven, Side Garden" diskNo="0" duration="292693" title="Copper Rain" key="F Minor" bpm="155" mix_name="Original Mix" label="Lab Tone" remixer="" allowStreaming="1">
    <ArtistItem item_id="1" name="Turn Seven" artwork_url=""/>
    <Genre genre_id="13" name="Test" path="" category="0"/>
    <LabelItem item_id="2" name="Lab Tone" artwork_url=""/>
  </Tracks>
  <Tracks track_id="7700002" artist="River" duration="145600" title="Slow Dial (Dub)" key="Ab Major" bpm="150" mix_name="Dub" label=""/>
  <Tracks track_id="not-a-number" artist="River" duration="1000" title="Skipped" key="C Major" bpm="120"/>
  <Tracks track_id="7700003" artist="Glass&#9;Dial" duration="0" title="  Plain  " key="?" bpm="9999" mix_name=""/>
</rekordbox>"#;
const PLT2: &str = r#"<rekordbox><Tracks track_id="7700004" title="One of five" duration="200000" bpm="128" key="D# Minor"/></rekordbox>"#;

fn folder(files: &[(&str, &str)]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    for (name, text) in files {
        fs::write(dir.path().join(name), text).unwrap();
    }
    dir
}
fn saved(key: &str, items: usize) -> SavedList {
    SavedList {
        key: key.into(),
        name: "Account copy".into(),
        items: (0..items)
            .map(|i| TrackInfo {
                id: (8800000 + i).to_string(),
                title: "Saved".into(),
                artist: String::new(),
                label: String::new(),
                key: String::new(),
                bpm: 0.,
                isrc: String::new(),
                release_date: String::new(),
                genre: String::new(),
                seconds: 0.,
            })
            .collect(),
        listed: None,
        cached: None,
        version: None,
    }
}
fn named(key: &str, name: &str, items: usize, listed: Option<u32>) -> SavedList {
    SavedList {
        name: name.into(),
        listed,
        ..saved(key, items)
    }
}

// Rekordbox's IDs are checked against the account's list, not assumed.
#[test]
fn cached_copy_goes_only_when_the_account_list_is_the_same_playlist() {
    let mut sets = BTreeMap::new();
    for l in [
        // Same ID and name: the same playlist, even with more tracks now.
        named("bp-playlist-11", "Warm Up", 9, Some(9)),
        named("bp-rekordbox-11", "warm up", 0, Some(7)),
        // Same ID, other name, same count: renamed since Rekordbox cached it.
        named("bp-playlist-12", "Peak", 4, Some(4)),
        named("bp-rekordbox-12", "Peak time", 4, Some(4)),
        // Same ID but nothing else agrees: IDs do not correspond, keep both.
        named("bp-playlist-13", "Closing", 30, Some(30)),
        named("bp-rekordbox-13", "Ambient", 0, Some(2)),
        // Another ID, one account list with this name and count: the same.
        named("bp-playlist-500", "Digging", 5, Some(5)),
        named("bp-rekordbox-14", "Digging", 0, Some(5)),
        // Two account lists match by name and count: ambiguous, keep it.
        named("bp-playlist-501", "Twin", 2, Some(2)),
        named("bp-playlist-502", "Twin", 2, Some(2)),
        named("bp-rekordbox-15", "Twin", 0, Some(2)),
        // Only in Rekordbox.
        named("bp-rekordbox-16", "Cache only", 3, Some(3)),
    ] {
        sets.insert(l.key.clone(), l);
    }
    assert!(reconcile(&mut sets));
    let cached: Vec<_> = sets
        .keys()
        .filter(|k| k.starts_with(PREFIX))
        .map(String::as_str)
        .collect();
    assert_eq!(
        cached,
        ["bp-rekordbox-13", "bp-rekordbox-15", "bp-rekordbox-16"]
    );
    assert!(!reconcile(&mut sets));
}

#[test]
fn reads_listed_playlists_rows_and_what_is_not_cached() {
    let dir = folder(&[
        ("upl", UPL),
        ("plt9100001", PLT1),
        ("plt9100002", PLT2),
        ("rcr", "<rekordbox/>"),
    ]);
    let lists = read(dir.path()).unwrap();
    let ids: Vec<_> = lists.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(ids, ["9100001", "9100002", "9100003"]);
    assert_eq!(lists[0].name, "Night Shapes");
    let (rows, when) = lists[0].rows.as_ref().unwrap();
    assert!(*when > 0);
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].title, "Copper Rain (Original Mix)");
    assert_eq!(rows[0].artist, "Turn Seven, Side Garden");
    assert_eq!(rows[0].label, "Lab Tone");
    assert_eq!(rows[1].title, "Slow Dial (Dub)");
    // Control characters and runs of spaces never reach the library.
    assert_eq!(rows[2].artist, "Glass Dial");
    assert_eq!(rows[2].title, "Plain");
    assert_eq!(
        (rows[2].seconds, rows[2].bpm, rows[2].key.as_str()),
        (0., 0., "?")
    );
    // Stale: Rekordbox lists five tracks but cached one.
    assert_eq!(lists[1].listed, 5);
    assert_eq!(lists[1].rows.as_ref().unwrap().0.len(), 1);
    assert!(lists[2].rows.is_none());
}

// Pinned against the same tracks in Rekordbox's library database, read by
// the app's library reader: `duration` is milliseconds where the database
// keeps whole seconds rounded down, `bpm` is the same whole number, and the
// key text names the same key as the database's classic notation.
#[test]
fn units_match_the_rekordbox_library() {
    let dir = folder(&[("upl", UPL), ("plt9100001", PLT1), ("plt9100002", PLT2)]);
    let lists = read(dir.path()).unwrap();
    let rows = &lists[0].rows.as_ref().unwrap().0;
    assert_eq!(rows[0].seconds, 292.693);
    assert_eq!(rows[0].seconds.floor(), 292.);
    assert_eq!(rows[1].seconds, 145.6);
    assert_eq!((rows[0].bpm, rows[1].bpm), (155., 150.));
    assert_eq!((rows[0].key.as_str(), rows[1].key.as_str()), ("4A", "4B"));
    assert_eq!(lists[1].rows.as_ref().unwrap().0[0].key, "2A");
    for (name, wheel) in [
        ("C Major", "8B"),
        ("A Minor", "8A"),
        ("F Minor", "4A"),
        ("Ab Minor", "1A"),
        ("G# Minor", "1A"),
        ("Eb Minor", "2A"),
        ("D Minor", "7A"),
        ("E Minor", "9A"),
        ("Gb Minor", "11A"),
        ("F# Minor", "11A"),
        ("Db Minor", "12A"),
        ("F Major", "7B"),
        ("Gb Major", "2B"),
        ("B Major", "1B"),
        ("Bb Major", "6B"),
        ("E Major", "12B"),
        ("e minor", "9A"),
        ("H Minor", "H Minor"),
        ("", ""),
    ] {
        assert_eq!(camelot(name), wheel, "{name}");
    }
}

#[test]
fn malformed_files_never_change_anything_or_panic() {
    for bad in [
        "",
        "<rekordbox><Playlist playlist_id=\"1\"",
        "<other><Playlist playlist_id=\"9100001\" title=\"x\"/></other>",
        "<!DOCTYPE x [<!ENTITY a \"b\">]><rekordbox/>",
        "\u{feff}\u{0}\u{1}garbage",
        "<rekordbox><Playlist playlist_id=\"9100001\" title=\"&undefined;\"/></rekordbox>",
    ] {
        let dir = folder(&[("upl", bad)]);
        assert!(read(dir.path()).is_err(), "{bad:?}");
    }
    assert!(read(Path::new("Z:/no/such/folder")).is_err());
    // A broken playlist file only loses its own rows.
    let many = format!(
        "<rekordbox>{}</rekordbox>",
        "<Tracks track_id=\"7700001\" title=\"x\"/>".repeat(MAX_ROWS + 1)
    );
    let dir = folder(&[
        ("upl", UPL),
        ("plt9100001", "<rekordbox><Tracks"),
        ("plt9100002", &many),
    ]);
    let lists = read(dir.path()).unwrap();
    assert_eq!(lists.len(), 3);
    assert!(lists.iter().all(|p| p.rows.is_none()));
    // A folder in place of a playlist file is not read.
    let dir = folder(&[("upl", UPL)]);
    fs::create_dir(dir.path().join("plt9100001")).unwrap();
    assert!(read(dir.path()).unwrap()[0].rows.is_none());
}

#[test]
fn account_copy_wins_and_only_unlisted_cache_lists_are_removed() {
    let dir = folder(&[("upl", UPL), ("plt9100001", PLT1), ("plt9100002", PLT2)]);
    let mut sets = BTreeMap::new();
    let account = named("bp-playlist-9100002", "half cached", 4, None);
    sets.insert("bp-playlist-9100002".into(), account.clone());
    sets.insert("bp-playlist-5".into(), saved("bp-playlist-5", 1));
    sets.insert(
        "bp-rekordbox-9100002".into(),
        saved("bp-rekordbox-9100002", 1),
    );
    sets.insert(
        "bp-rekordbox-9100077".into(),
        saved("bp-rekordbox-9100077", 2),
    );
    assert!(apply(&mut sets, read(dir.path()).unwrap()));
    let keys: Vec<_> = sets.keys().map(String::as_str).collect();
    // No duplicate of the account copy; an unlisted cached list is gone;
    // the account lists stay as they were.
    assert_eq!(
        keys,
        [
            "bp-playlist-5",
            "bp-playlist-9100002",
            "bp-rekordbox-9100001",
            "bp-rekordbox-9100003"
        ]
    );
    assert_eq!(sets["bp-playlist-9100002"], account);
    let first = &sets["bp-rekordbox-9100001"];
    assert_eq!((first.items.len(), first.listed), (3, Some(3)));
    assert!(first.cached.is_some());
    let empty = &sets["bp-rekordbox-9100003"];
    assert_eq!(
        (empty.items.len(), empty.listed, empty.cached),
        (0, Some(12), None)
    );
    // Unchanged files change nothing.
    assert!(!apply(&mut sets, read(dir.path()).unwrap()));
    // Rows that disappear while the playlist is still listed are kept.
    fs::remove_file(dir.path().join("plt9100001")).unwrap();
    assert!(!apply(&mut sets, read(dir.path()).unwrap()));
    assert_eq!(sets["bp-rekordbox-9100001"].items.len(), 3);
    // Once Rekordbox stops listing it, the cached copy goes.
    fs::write(dir.path().join("upl"), "<rekordbox></rekordbox>").unwrap();
    assert!(apply(&mut sets, read(dir.path()).unwrap()));
    assert_eq!(sets.len(), 2);
    // An older version of the app loads these lists, and loses nothing
    // but the two notes if it saves them again.
    let mut sets = BTreeMap::new();
    apply(
        &mut sets,
        read(folder(&[("upl", UPL), ("plt9100001", PLT1)]).path()).unwrap(),
    );
    let text = serde_json::to_string(&sets).unwrap();
    #[derive(Deserialize)]
    struct Old {
        key: String,
        items: Vec<TrackInfo>,
    }
    let old: BTreeMap<String, Old> = serde_json::from_str(&text).unwrap();
    assert_eq!(old["bp-rekordbox-9100001"].items.len(), 3);
    assert_eq!(old["bp-rekordbox-9100001"].key, "bp-rekordbox-9100001");
    let plain: BTreeMap<String, SavedList> =
        serde_json::from_str(r#"{"bp-playlist-1":{"key":"bp-playlist-1","name":"n","items":[]}}"#)
            .unwrap();
    assert_eq!(plain["bp-playlist-1"].listed, None);
}

/// Processor time this thread has used. Unlike a clock on the wall it stands
/// still while other programs have the processor or the disk is slow.
#[cfg(windows)]
fn cpu_time() -> std::time::Duration {
    use windows_sys::Win32::{
        Foundation::FILETIME,
        System::Threading::{GetCurrentThread, GetThreadTimes},
    };
    let [mut created, mut ended, mut kernel, mut user] = [FILETIME::default(); 4];
    // SAFETY: the pseudo handle is this thread and all four outputs are valid.
    let ok = unsafe {
        GetThreadTimes(
            GetCurrentThread(),
            &mut created,
            &mut ended,
            &mut kernel,
            &mut user,
        )
    };
    assert_ne!(ok, 0);
    let ticks = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
    std::time::Duration::from_nanos((ticks(kernel) + ticks(user)) * 100)
}

// About 150 playlists and 11,000 rows, the size of a large account.
#[cfg(windows)]
#[test]
fn large_cache_reads_quickly() {
    let dir = tempfile::tempdir().unwrap();
    let mut upl = String::from("<rekordbox>");
    let mut rows = 0;
    for p in 0..152u32 {
        let count = 40 + p % 110;
        upl += &format!(
            r#"<Playlist playlist_id="{}" track_count="{count}" title="Generated {p}"/>"#,
            9200000 + p
        );
        if p % 7 == 3 {
            continue;
        }
        let mut plt = String::from("<rekordbox>");
        for t in 0..count {
            plt += &format!(
                r#"<Tracks track_id="{}" artist="Lab {t}" duration="{}" title="Tone {t}" key="F Minor" bpm="140" mix_name="Original Mix" label="Lab"><ArtistItem item_id="1" name="Lab"/></Tracks>"#,
                7000000 + (p * 37 + t) % 6000,
                180000 + t * 10
            );
            rows += 1;
        }
        fs::write(
            dir.path().join(format!("plt{}", 9200000 + p)),
            plt + "</rekordbox>",
        )
        .unwrap();
    }
    fs::write(dir.path().join("upl"), upl + "</rekordbox>").unwrap();
    let started = cpu_time();
    let lists = read(dir.path()).unwrap();
    let read_time = cpu_time() - started;
    let mut sets = BTreeMap::new();
    assert!(apply(&mut sets, lists));
    let bytes = serde_json::to_vec(&sets).unwrap();
    let total = cpu_time() - started;
    let parsed: usize = sets.values().map(|s| s.items.len()).sum();
    assert_eq!((sets.len(), parsed), (152, rows));
    println!(
        "Rekordbox Beatport cache: {} lists, {rows} rows, processor time: read {read_time:?}, read+apply+serialize {total:?}, {} KB",
        sets.len(),
        bytes.len() / 1024
    );
    assert!(total < std::time::Duration::from_secs(3));
}

// Read-only pass over this computer's real cache. Prints counts only.
#[test]
#[ignore = "Optional, reads Rekordbox's cache on this computer and prints totals only"]
fn local_rekordbox_cache_totals() {
    let dir = crate::exchange::snapshot::beatport_cache().expect("No Rekordbox Beatport cache");
    let started = std::time::Instant::now();
    let lists = read(&dir).unwrap();
    let elapsed = started.elapsed();
    let cached: Vec<_> = lists
        .iter()
        .filter_map(|p| p.rows.as_ref().map(|r| (p, r)))
        .collect();
    let files = fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("plt"))
        .count();
    println!(
        "listed {}, cached {}, plt files {files}, unreadable {}, rows {}, stale {}, never cached {}, in {elapsed:?}",
        lists.len(),
        cached.len(),
        lists
            .iter()
            .filter(|p| p.rows.is_none() && dir.join(format!("plt{}", p.id)).is_file())
            .count(),
        cached.iter().map(|(_, r)| r.0.len()).sum::<usize>(),
        cached
            .iter()
            .filter(|(p, r)| r.0.len() != p.listed as usize)
            .count(),
        lists.len() - cached.len(),
    );
}

#[test]
fn only_one_read_account_list_can_replace_a_cache_key_by_title_and_length() {
    let mut sets = BTreeMap::new();
    let mut add = |key: &str, name: &str, listed: Option<u32>| {
        let mut list = SavedList::unread(key, name.into());
        list.key = key.into();
        list.listed = listed;
        sets.insert(key.to_owned(), list);
    };
    add("bp-playlist-1", "Set", Some(3));
    add("bp-playlist-2", "SET", Some(3));
    add("bp-playlist-3", "Set", Some(4));
    add("bp-playlist-4", "Set", None);
    add("bp-rekordbox-9", "Set", Some(3));
    add("bp-rekordbox-8", "SET", Some(4));
    add("bp-rekordbox-1", "Earlier title", Some(3));
    add("bp-rekordbox-2", "Set", Some(8));
    add("bp-rekordbox-3", "Another", Some(7));
    add("bp-rekordbox-4", "Set", Some(5));
    assert!(reconcile(&mut sets));
    let remaining = sets
        .keys()
        .filter_map(|k| k.strip_prefix(PREFIX))
        .collect::<Vec<_>>();
    assert_eq!(remaining, ["3", "4", "9"]);
    assert!(!reconcile(&mut sets));
}
