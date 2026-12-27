use super::*;
use links::*;
#[test]
fn store_links_are_typed_and_discard_tracking_parameters() {
    for raw in [
        "7319911",
        "/v4/catalog/tracks/7319911/",
        "https://www.beatport.com/de/track/song/7319911?share=test#z",
        "beatport:tracks:7319911",
        "https://api.beatport.com/v4/catalog/tracks/7319911/",
    ] {
        let link = Link::parse(raw).unwrap();
        assert_eq!(link.id, "7319911");
        assert_eq!(link.kind, "track");
        assert!(!link.url.contains(['?', '#']));
    }
    for invalid in [
        "0",
        "00012",
        "-4",
        "/v4/catalog/tracks/12?x",
        "https://www.beatport.com.bad/track/x/123",
        "https://user@beatport.com/track/title/5",
        "https://beatport.com/track/x/5/other",
        "https://beatport.com/track/x/5&bad",
        "file:///C:/music.mp3",
        "tidal:tracks:123",
        "ftp://beatport.com/track/song/1",
        "/v4/catalog/tracks/12345678901/",
    ] {
        assert_eq!(Link::parse(invalid), None, "{invalid}");
    }
    assert_eq!(from_xml("https://www.beatport.com/release/track/111"), None);
    assert_eq!(
        Link::parse("https://www.beatport.com/library/playlists/154")
            .unwrap()
            .kind,
        "playlist"
    );
    // A public playlist page is read from the catalog, not as the account's.
    let public = Link::parse("https://www.beatport.com/playlist/deep-cuts/4321").unwrap();
    assert_eq!(
        (public.kind, public.url.as_str()),
        (
            "curated",
            "https://www.beatport.com/playlist/deep-cuts/4321"
        )
    );
    assert!(filename(Path::new("01 - Identical.wav")).is_none());
    assert!(filename(Path::new("2026-12-01.wav")).is_none());
    assert_eq!(filename(Path::new("[346761] Grey.flac")), Some("346761"));
    assert_eq!(filename(Path::new("346761_Grey.flac")), Some("346761"));
}
fn test_item(provider: bool) -> Exported {
    let mut row = Exported::default();
    for (k, v) in [
        ("Artist", "River"),
        ("TotalTime", "128"),
        ("Name", "Bright"),
        ("Mix", "Extended"),
    ] {
        row.fields.insert(k.into(), v.into());
    }
    if provider {
        row.fields.insert("BeatportID".into(), "123456".into());
        row.issue = "no local audio".into();
    } else {
        row.fields
            .insert("Location".into(), "C:\\Music\\123456_Bright.flac".into());
        row.fields.insert("Name".into(), "Bright (Extended)".into());
        row.fields.remove("Mix");
    }
    row
}
#[test]
fn occurrences_rebind_to_one_file_and_keep_local_mark_priority() {
    let mut track = test_item(false);
    let mut remote = test_item(true);
    track.cues = vec![Cue {
        at: 200,
        key: "mine".into(),
        slot: Some(2),
        ..Default::default()
    }];
    remote.cues = vec![Cue {
        at: 202,
        key: "else".into(),
        slot: Some(2),
        ..Default::default()
    }];
    let mut items = HashMap::from([
        ("a".into(), track),
        ("b".into(), remote.clone()),
        ("c".into(), remote),
    ]);
    let mut lists = vec![List {
        ids: vec!["b".into(), "a".into(), "c".into(), "b".into()],
        name: "List".into(),
        folder: vec![],
        key: "t".into(),
        ..Default::default()
    }];
    project(&mut items, &mut lists, &Choices::default(), &[], true);
    assert_eq!(lists[0].ids, ["a", "a", "a", "a"]);
    assert_eq!(items.len(), 1);
    let row = &items["a"];
    assert_eq!(row.fields["BeatportState"], "matched");
    assert_eq!(row.cues.len(), 2);
    assert_eq!(row.cues[0].slot, Some(2));
    assert_eq!(row.cues[1].slot, None);
}
#[test]
fn conflicting_credits_never_auto_link_even_on_one_label() {
    let mut original = test_item(true);
    let mut file = test_item(false);
    for row in [&mut original, &mut file] {
        row.fields.insert("Album".into(), "Night Shift".into());
        row.fields.insert("Label".into(), "Fiction".into());
        row.fields.insert("ISRC".into(), "AA0002688800".into());
    }
    for name in ["River Island", "Ver", "Lake"] {
        file.fields.insert("Artist".into(), name.into());
        assert!(!compatible(&original.fields, &file.fields), "{name}");
        let mut items = HashMap::from([("a".into(), file.clone()), ("b".into(), original.clone())]);
        let mut lists = vec![List {
            ids: vec!["b".into(), "a".into(), "b".into()],
            name: "Same name".into(),
            folder: vec![],
            key: "compilation".into(),
            ..Default::default()
        }];
        project(&mut items, &mut lists, &Choices::default(), &[], true);
        assert_eq!(lists[0].ids, ["b", "a", "b"]);
        assert_eq!(items["b"].fields["BeatportState"], "review");
    }
    file.fields.insert("Artist".into(), "RIVER".into());
    file.fields.insert("ISRC".into(), "aa-000-26-88800".into());
    assert!(compatible(&original.fields, &file.fields));
    file.fields.remove("Artist");
    assert!(compatible(&original.fields, &file.fields));
    file.fields.remove("ISRC");
    assert!(!compatible(&original.fields, &file.fields));
}
#[test]
fn a_short_streaming_credit_needs_an_exact_name_number_and_release() {
    let mut source = test_item(true).fields;
    let mut local = test_item(false).fields;
    local.insert("Artist".into(), "Lake, River".into());
    assert!(!compatible(&source, &local));
    for row in [&mut source, &mut local] {
        row.insert("Album".into(), "Bright EP".into());
        row.insert("Label".into(), "Fiction".into());
    }
    assert!(compatible(&source, &local));
    assert!(!compatible(&local, &source));
    for (key, value) in [
        ("Artist", "River Island, Lake"),
        ("Artist", "Lake"),
        ("BeatportTag", "998877"),
        ("Location", "C:\\Music\\123457_Bright.flac"),
        ("Label", "Other Label"),
        ("Album", "Other EP"),
        ("Name", "Bright (Radio)"),
        ("TotalTime", "131"),
    ] {
        let mut changed = local.clone();
        changed.insert(key.into(), value.into());
        assert!(!compatible(&source, &changed), "{key} {value}");
    }
    source.insert("Artist".into(), "RIVER; Lake".into());
    local.remove("Album");
    assert!(compatible(&source, &local));
}
#[test]
fn same_name_is_insufficient_and_ambiguous_sources_wait() {
    for (key, text) in [
        ("TotalTime", "131"),
        ("Name", "Bright (Radio)"),
        ("Artist", "Hill"),
        ("Location", "C:\\new\\123457_Bright.flac"),
        ("Location", "C:\\new\\Bright.flac"),
    ] {
        let mut row = test_item(false);
        row.fields.insert(key.into(), text.into());
        let mut items = HashMap::from([("a".into(), row), ("b".into(), test_item(true))]);
        project(&mut items, &mut [], &Choices::default(), &[], true);
        assert!(!items["b"].issue.is_empty());
    }
    let mut other = test_item(false);
    other
        .fields
        .insert("Location".into(), "C:\\copy\\123456_other.flac".into());
    let mut items = HashMap::from([
        ("a".into(), test_item(false)),
        ("b".into(), test_item(true)),
        ("c".into(), other),
    ]);
    project(&mut items, &mut [], &Choices::default(), &[], true);
    assert_eq!(items["b"].fields["BeatportState"], "review");
    let mut saved = Choices::default();
    saved.pinned.insert("123456".into(), None);
    project(&mut items, &mut [], &saved, &[], true);
    assert_eq!(items["b"].fields["BeatportState"], "separate");
}

#[test]
#[ignore = "Optional, temporary query-only reader output and aggregate totals only"]
fn local_beatport_inventory() -> Result<()> {
    let root = PathBuf::from(
        std::env::var_os("SELECTA_DESKTOP_CATALOG_SAMPLE")
            .context("Use the check_copy launcher")?,
    );
    let bytes = fs::read(root.join("library.json"))?;
    let mut index = snapshot::index_from(&bytes, |_, _| Ok(()))?;
    let before = index.lists.iter().map(|l| l.ids.len()).sum::<usize>();
    let slots: Vec<Vec<_>> = index
        .lists
        .iter()
        .map(|list| {
            list.ids
                .iter()
                .enumerate()
                .filter_map(|(i, k)| {
                    index
                        .items
                        .get(k)?
                        .fields
                        .contains_key("BeatportID")
                        .then_some(i)
                })
                .collect()
        })
        .collect();
    let n = index
        .items
        .values()
        .filter(|item| item.fields.contains_key("BeatportID"))
        .count();
    let ids = index
        .items
        .values()
        .filter_map(|item| item.fields.get("BeatportID"))
        .collect::<HashSet<_>>()
        .len();
    let all_sources = index
        .items
        .values()
        .filter(|item| !item.issue.is_empty())
        .count();
    project(
        &mut index.items,
        &mut index.lists,
        &Choices::default(),
        &[],
        true,
    );
    let mut counts = BTreeMap::new();
    let mut found = BTreeSet::new();
    let mut ready = Vec::new();
    for item in index.items.values() {
        if let Some(id) = item.fields.get("BeatportID") {
            if found.insert(id) {
                *counts
                    .entry(get(&item.fields, "BeatportState"))
                    .or_insert(0) += 1;
            }
            if item.issue.is_empty() {
                ready.push(item)
            }
        }
    }
    assert_eq!(found.len(), ids);
    let original_slots: usize = slots.iter().map(Vec::len).sum();
    let original_sets = slots.iter().filter(|s| !s.is_empty()).count();
    let mut prepared = 0;
    for (list, positions) in index.lists.iter().zip(&slots) {
        for pos in positions {
            let row = &index.items[&list.ids[*pos]];
            assert!(row.fields.contains_key("BeatportID"));
            if row.issue.is_empty() {
                prepared += 1
            }
        }
    }
    let mut playlist_slots = 0;
    let mut ready_slots = 0;
    let mut sets = 0;
    for list in &index.lists {
        let mut matches = 0;
        for k in &list.ids {
            let item = index.items.get(k).context("Missing row")?;
            if item.fields.contains_key("BeatportID") {
                matches += 1;
                if item.issue.is_empty() {
                    ready_slots += 1
                }
            }
        }
        if matches > 0 {
            sets += 1
        }
        playlist_slots += matches;
    }
    assert_eq!(
        index.lists.iter().map(|l| l.ids.len()).sum::<usize>(),
        before
    );
    ready.sort_by_key(|r| get(&r.fields, "BeatportID"));
    let mut sample = 0;
    let mut verified = 0;
    for item in ready.iter().step_by((ready.len() / 40).max(1)).take(40) {
        let path = Path::new(get(&item.fields, "Location"));
        sample += 1;
        if let Ok(entry) = scan(path)
            && check(item, &entry).is_ok()
        {
            verified += 1;
        }
    }
    // Send the exact projected library into the same frontend lookup used
    // at launch. No snapshot is written out or exposed on the command line.
    let report = if std::env::var_os("SELECTA_DESKTOP_CATALOG_OPTIONS").is_some() {
        use std::process::{Command, Stdio};
        let test = Path::new(env!("CARGO_MANIFEST_DIR")).join("../Tests/beatport-coverage.mjs");
        let mut process = Command::new("node")
            .arg(test)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let write = (|| -> Result<()> {
            use std::io::{BufWriter, Write};
            let mut pipe = BufWriter::new(process.stdin.take().context("No input pipe")?);
            serde_json::to_writer(&mut pipe, &index)?;
            pipe.flush()?;
            Ok(())
        })();
        let result = process.wait_with_output()?;
        write?;
        ensure!(result.status.success(), "Could not count possible copies");
        let report: BTreeMap<String, u64> = serde_json::from_slice(&result.stdout)?;
        ensure!(
            report.get("catalog") == Some(&(ids as u64))
                && report.keys().all(|s| matches!(
                    s.as_str(),
                    "catalog"
                        | "missing"
                        | "options"
                        | "one"
                        | "several"
                        | "differentNumber"
                        | "occurrences"
                        | "playlists"
                        | "isrc"
                        | "sameDetails"
                        | "sameNumber"
                )),
            "Invalid local counts"
        );
        Some(report)
    } else {
        None
    };
    println!(
        "BEATPORT_SUMMARY {}",
        serde_json::json!({
            "provider_slots":original_slots,"provider_sets":original_sets,"matched_slots":prepared,
            "suggestions":report,"records":n,"other_unavailable":all_sources-n,"ids":ids,"states":counts,"sets":sets,"playlist_entries":playlist_slots,
            "playable_entries":ready_slots,"all_entries":before,"sample":sample,"checked":verified
        })
    );
    Ok(())
}
