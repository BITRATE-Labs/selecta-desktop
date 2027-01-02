//! Original synthetic fixtures. Nothing in this suite reads a DJ profile.
use super::*;

fn audio(file: &Path, step: u32) -> Result<()> {
    // Eight seconds of generated mono PCM, 8 kHz, independent of any decoder.
    let size = 8_000u32 * 8 * 2;
    let mut data = Vec::new();
    data.extend(b"RIFF");
    data.extend((36 + size).to_le_bytes());
    data.extend(b"WAVEfmt ");
    data.extend(16u32.to_le_bytes());
    data.extend([1, 0, 1, 0]);
    data.extend(8_000u32.to_le_bytes());
    data.extend(16_000u32.to_le_bytes());
    data.extend([2, 0, 16, 0]);
    data.extend(b"data");
    data.extend(size.to_le_bytes());
    for t in 0..size / 2 {
        data.extend((((t * step) % 8000) as i16 - 4000).to_le_bytes());
    }
    fs::write(file, data)?;
    Ok(())
}

fn escaped(file: &Path) -> String {
    quick_xml::escape::escape(file.to_string_lossy()).into_owned()
}

fn library() -> Result<(tempfile::TempDir, PathBuf, PathBuf, PathBuf)> {
    let home = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR"))?;
    let a = home.path().join("Copper & Rain.wav");
    let b = home.path().join("Polaris ★.wav");
    audio(&a, 251)?;
    audio(&b, 364)?;
    let db = home.path().join("database.xml");
    fs::write(
        &db,
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
        <VirtualDJ_Database Version="8.5">
          <Song FilePath="{}" FileSize="128044">
            <Tags Author="Hill &amp; Tide" Title="Same title" Key="Cm" Bpm="0.4" Album="Low cloud"
                  Year="2026" Genre="Breaks" Remix="Morning" Stars="3" Label="Glass" Grouping="Pair"
                  BeatportID="999999" Location="x" User1="not metadata for this app"/>
            <Infos SongLength="8" PlayCount="12" Bitrate="128" UserColor="4294901760"/>
            <Scan Bpm="0.5" Key="F"/>
            <Comment>Keep &amp; trim &#x2192; <![CDATA[< and >]]></Comment>
            <Poi Type="beatgrid" Pos="0.125"/>
            <Poi Type="cue" Name="Start" Num="1" Color="4294901760"/>
            <Poi Name="Drop" Num="8" Pos="1.12501"/>
            <Poi Type="loop" Pos="3" Size="4" Num="-1" Slot="3" Name="Break" Color="4278190080"/>
            <Poi Type="loop" Pos="5.25" Seconds="1.625" Size="16" Num="3"/>
            <Poi Type="action" Pos="1" Num="5" Action="never copy"/>
            <Poi Type="automix" Point="realStart" Pos="1"/>
          </Song>
          <Song FilePath="{}" FileSize="128044">
            <Tags Author="Silent Canal" Title="Same title"/>
            <Infos SongLength="8"/>
            <Scan Key="1A" Bpm="0.344828"/>
            <Poi Type="cue" Num="9" Pos="1.2" Name="Over eight"/>
            <Poi Num="16" Pos="2"/><Poi Num="17" Pos="3"/>
          </Song>
        </VirtualDJ_Database>"#,
            escaped(&a),
            escaped(&b)
        ),
    )?;
    Ok((home, db, a, b))
}

fn load(db: &Path) -> Result<Index> {
    read(db, |_, _| Ok(()))
}

#[test]
fn database_to_engine_keeps_seconds_pads_tags_and_edit_identity() -> Result<()> {
    let (_home, db, a, b) = library()?;
    let before = [fs::read(&db)?, fs::read(&a)?, fs::read(&b)?];
    let index = load(&db)?;
    assert_eq!(index.schema, 1);
    assert_eq!(index.items.len(), 2);
    let item = &index.items[&id(&a.to_string_lossy())];
    assert_eq!(item.issue, "");
    let f = &item.fields;
    assert_eq!(f["Name"], "Same title");
    assert_eq!(f["Artist"], "Hill & Tide");
    assert_eq!(f["Tonality"], "Cm");
    assert_eq!(f["Mix"], "Morning");
    assert_eq!(f["Comments"], "Keep & trim → < and >");
    assert_eq!(f["TotalTime"], "8");
    assert_eq!(f["Size"], "128044");
    assert_eq!(f["AverageBpm"], "120");
    assert_eq!(f["PlayCount"], "12");
    assert_eq!(f["BitRate"], "128");
    assert_eq!(f["Colour"], "0xFF0000");
    assert_eq!(f["Location"], a.to_string_lossy());
    let serialized = serde_json::to_string(item)?;
    for forbidden in ["BeatportID", "User1", "never copy", "automix"] {
        assert!(!serialized.contains(forbidden));
    }
    let c = &item.cues;
    assert_eq!(c.len(), 4);
    assert_eq!(
        serde_json::to_value(c[0].art)?,
        serde_json::json!({"ink":"#ff0000","icon":"mark"})
    );
    assert!(c[1].art.is_none());
    assert_eq!(
        serde_json::to_value(c[2].art)?,
        serde_json::json!({"ink":"#000000","icon":"loop"})
    );
    assert_eq!((c[0].at, c[0].slot), (0, Some(0)));
    assert_eq!((c[1].at, c[1].slot), (54_000, Some(7)));
    assert_eq!(
        (c[2].at, c[2].end, c[2].slot),
        (144_000, Some(240_000), None)
    );
    assert_eq!(
        (c[3].at, c[3].end, c[3].slot),
        (252_000, Some(330_000), Some(2))
    );
    let mut e = Entry {
        id: Default::default(),
        path: a.clone(),
        title: "Plain".into(),
        artist: String::new(),
        key: String::new(),
        marks: Default::default(),
        tagged: false,
        has_grid: false,
        meta: Fields::from([("TotalTime".into(), "8".into())]),
    };
    item.apply(&mut e);
    assert_eq!(
        (e.marks.grid, e.marks.cue, e.marks.drop),
        (6_000., 0., 54_000.)
    );
    assert!(e.tagged && e.has_grid);
    assert_eq!(e.marks.bpm, 120.);
    let other = &index.items[&id(&b.to_string_lossy())];
    assert!(other.issue.is_empty());
    assert_eq!(other.fields["Tonality"], "1A");
    assert!((number(&other.fields, "AverageBpm").unwrap() - 174.).abs() < 0.001);
    assert_eq!(other.cues[0].slot, Some(8));
    assert_eq!(other.cues[0].at, 57_600);
    assert_eq!((other.cues[1].slot, other.cues[2].slot), (Some(15), None));
    assert_eq!(before, [fs::read(&db)?, fs::read(&a)?, fs::read(&b)?]);
    Ok(())
}

#[test]
fn sorted_list_keeps_repeats_missing_edits_and_nested_folders() -> Result<()> {
    let (home, db, a, b) = library()?;
    let dir = home.path().join("MyLists/Club/Friday");
    fs::create_dir_all(&dir)?;
    let list = dir.join("Doubles.vdjfolder");
    let missing = home.path().join("Other edit.wav");
    audio(&missing, 149)?;
    let data = format!(
        r#"<VirtualFolder ordered="yes" noDuplicates="no">
        <song path="{a}" size="128044" idx="1"/>
        <song path="{b}" idx="4"/>
        <song path="{b}" idx="0"/>
        <song path="{x}" title="Same title" artist="Outside" idx="2" bpm="129"/>
        <song path="{a}" size="222" idx="3" title="Wrong size"/>
        </VirtualFolder>"#,
        a = escaped(&a),
        b = escaped(&b),
        x = escaped(&missing)
    );
    fs::write(&list, &data)?;
    fs::write(dir.join("Empty.xml"), "<VirtualFolder/>")?;
    fs::write(
        dir.join("Rules.vdjfolder"),
        "<FilterFolder filter=\"do nothing\"/>",
    )?;
    let before = fingerprint(&db)?;
    let index = load(&db)?;
    assert_eq!(index.smart, 1);
    assert_eq!(index.folders, 2);
    assert_eq!(index.outline[0].at, 0);
    assert_eq!(index.outline[1].depth, 1);
    assert_eq!(index.lists.len(), 2);
    let first = &index.lists[0];
    assert!(first.key.starts_with("vdj-list-"));
    assert_eq!(first.name, "Doubles");
    assert_eq!(first.folder, ["Club", "Friday"]);
    let ids = &first.ids;
    assert_eq!(ids.len(), 5);
    assert_eq!(ids[0], id(&b.to_string_lossy()));
    assert_eq!(ids[1], id(&a.to_string_lossy()));
    assert_eq!(ids[0], ids[4]);
    // Neither can be played, but a private list has to say which file it means.
    for (key, path) in ids[2..4].iter().zip([&missing, &a]) {
        assert!(!index.items[key].issue.is_empty());
        assert_eq!(Path::new(&index.items[key].fields["Location"]), path);
    }
    assert_eq!(index.items[&ids[2]].fields["Artist"], "Outside");
    assert_eq!(index.items[&ids[2]].fields["AverageBpm"], "129");
    assert_ne!(ids[1], ids[3]);
    assert_eq!(index.items.len(), 4);
    assert!(index.lists[1].ids.is_empty());
    assert_eq!(fs::read_to_string(&list)?, data);
    assert_eq!(fingerprint(&db)?, before);
    fs::write(&list, data.replace("idx=\"1\"", "idx=\"0\"  "))?;
    assert_ne!(fingerprint(&db)?, before);
    let edited = load(&db)?;
    assert_eq!(edited.lists[0].key, first.key);
    assert_eq!(edited.lists[0].ids[0], ids[1]);
    Ok(())
}

#[test]
fn partial_indices_and_unordered_lists_preserve_written_order() -> Result<()> {
    let (home, db, a, b) = library()?;
    let dir = home.path().join("My Lists");
    fs::create_dir_all(&dir)?;
    let a_path = escaped(&a);
    let b_path = escaped(&b);
    for (name, flag, idx) in [("Mixed", "yes", ""), ("Loose", "no", "idx=\"0\"")] {
        fs::write(
            dir.join(format!("{name}.xml")),
            format!(
                r#"<VirtualFolder ordered="{flag}"><song path="{a_path}" idx="1"/><song path="{b_path}" {idx}/><song/></VirtualFolder>"#
            ),
        )?;
    }
    let index = load(&db)?;
    assert_eq!(index.skipped_refs, 2);
    assert_eq!(index.lists.len(), 2);
    for list in &index.lists {
        assert_eq!(
            list.ids,
            [id(&a.to_string_lossy()), id(&b.to_string_lossy())]
        );
    }
    Ok(())
}

#[test]
fn legacy_lists_use_local_database_only_and_do_not_duplicate_modern_exports() -> Result<()> {
    let (home, db, a, b) = library()?;
    let legacy = home.path().join("Playlists");
    fs::create_dir_all(&legacy)?;
    fs::write(
        legacy.join("Sunday.m3u8"),
        format!(
            "\u{feff}#EXTM3U\r\n#EXTVDJ: ignored\r\n../Copper & Rain.wav\r\n{}\r\n../Copper & Rain.wav\r\nhttps://example.invalid/no.mp3\r\n",
            b.display()
        ),
    )?;
    let index = load(&db)?;
    let ids = &index.lists[0].ids;
    assert_eq!(ids[0], id(&a.to_string_lossy()));
    assert_eq!(ids[1], id(&b.to_string_lossy()));
    assert_eq!(ids[2], ids[0]);
    assert!(!index.items[&ids[3]].issue.is_empty());
    let modern = home.path().join("MyLists");
    fs::create_dir_all(&modern)?;
    fs::write(modern.join("Monday.vdjfolder"), "<VirtualFolder/>")?;
    let index = load(&db)?;
    assert_eq!(index.lists.len(), 1);
    assert_eq!(index.lists[0].name, "Monday");
    Ok(())
}

#[test]
fn refuse_truncated_wrong_root_or_hostile_xml_and_changed_snapshots() -> Result<()> {
    let (home, db, _a, _b) = library()?;
    let original = fs::read(&db)?;
    for data in [
        "<VirtualDJ_Database><Song FilePath=\"a\"/>",
        "<!DOCTYPE VirtualDJ_Database><VirtualDJ_Database/>",
        "<VirtualDJ_Database/><VirtualDJ_Database/>",
        "<VirtualDJ_Database/><other/>",
        "<VirtualDJ_Database/>trailing",
        "<VirtualFolder/>",
        "<VirtualDJ_Database Version=\"7.0\"/>",
        "<VirtualDJ_Database><Song FilePath=\"a\"></VirtualDJ_Database>",
    ] {
        fs::write(&db, data)?;
        assert!(load(&db).is_err(), "{data}");
    }
    fs::write(&db, &original)?;
    let list = home.path().join("MyLists/Changing.vdjfolder");
    fs::create_dir_all(list.parent().unwrap())?;
    fs::write(&list, "<VirtualFolder/>")?;
    let result = read(&db, |i, n| {
        if i == 2 && n == 2 {
            fs::write(&list, "<VirtualFolder ordered=\"yes\"/>")?;
        }
        Ok(())
    });
    assert!(result.err().unwrap().to_string().contains("during import"));
    let result = read(&db, |_, _| bail!("cancelled"));
    assert_eq!(result.err().unwrap().to_string(), "cancelled");
    assert_eq!(fs::read(db)?, original);
    Ok(())
}

#[test]
fn changed_files_missing_drives_duplicate_locations_and_remote_paths_are_unavailable() -> Result<()>
{
    let (home, db, a, b) = library()?;
    fs::write(&a, b"short")?;
    fs::rename(&b, home.path().join("Moved.wav"))?;
    let mut source = fs::read_to_string(&db)?;
    for unsafe_name in [
        r"\\not-an-endpoint\music\bad.mp3",
        "http://example.invalid/title.mp3",
        "relative.wav",
        "C:\\media\\x:stream.wav",
        "C:\\NUL.wav",
        "C:\\music\\..\\tune.mp3",
        "netsearch://unavailable",
        "C:\\music\\run.exe",
    ] {
        source = source.replace(
            "</VirtualDJ_Database>",
            &format!(r#"<Song FilePath="{unsafe_name}"/></VirtualDJ_Database>"#),
        );
    }
    fs::write(&db, &source)?;
    let index = load(&db)?;
    assert_eq!(index.items.len(), 10);
    assert!(index.items.values().all(|r| !r.issue.is_empty()));
    assert!(
        index.items[&id(&a.to_string_lossy())]
            .issue
            .contains("size")
    );
    assert!(
        index.items[&id(&b.to_string_lossy())]
            .issue
            .contains("unavailable")
    );
    for (key, item) in &index.items {
        if key != &id(&a.to_string_lossy()) && key != &id(&b.to_string_lossy()) {
            assert!(!item.fields.contains_key("Location"));
        }
    }
    let extra = format!(r#"<Song FilePath="{}"/></VirtualDJ_Database>"#, escaped(&a));
    fs::write(&db, source.replace("</VirtualDJ_Database>", &extra))?;
    assert!(
        load(&db)?.items[&id(&a.to_string_lossy())]
            .issue
            .contains("Multiple")
    );
    Ok(())
}

#[test]
fn malformed_marks_never_become_zero_cues_or_infinite_tempos() -> Result<()> {
    let (_home, db, a, _) = library()?;
    fs::write(
        &db,
        format!(
            r#"<VirtualDJ_Database><Song FilePath="{}">
        <Tags Bpm="NaN"/><Scan Bpm="0"/><Infos SongLength="8"/>
        <Poi Type="cue" Pos="NaN" Num="1"/><Poi Type="cue" Num="1" Pos="-5"/>
        <Poi Type="cue" Pos="8" Num="1"/><Poi Pos="bad" Num="2"/>
        <Poi Type="loop" Size="8" Pos="2"/>
        <Poi Type="loop" Seconds="-1" Pos="2"/>
        <Poi Type="loop" Seconds="1000" Pos="2"/>
        <Poi Type="beatgrid" Pos="bad"/>
        <Poi Type="cue" Num="-1" Pos="0.001"/>
        </Song></VirtualDJ_Database>"#,
            escaped(&a)
        ),
    )?;
    let index = load(&db)?;
    let row = &index.items[&id(&a.to_string_lossy())];
    assert_eq!(row.cues.len(), 1);
    assert_eq!(row.cues[0].slot, None);
    assert_eq!(row.cues[0].at, 48);
    assert!(row.tempos.is_empty());
    assert!(!row.fields.contains_key("AverageBpm"));
    Ok(())
}

#[test]
fn alternate_anchor_tempo_is_a_display_rate_and_loops_follow_the_tempo_where_they_sit() -> Result<()>
{
    let (_home, db, a, _) = library()?;
    fs::write(
        &db,
        format!(
            r#"<VirtualDJ_Database><Song FilePath="{}">
        <Tags Bpm="0.5"/><Poi Type="beatgrid" Pos="-0.25" Bpm="150"/>
        <Poi Type="beatgrid" Pos="3.2" Bpm="160"/>
        <Poi Type="loop" Pos="1" Size="4"/>
        <Poi Type="loop" Pos="2" Seconds="2" Slot="1"/>
        </Song></VirtualDJ_Database>"#,
            escaped(&a)
        ),
    )?;
    let index = load(&db)?;
    let row = &index.items[&id(&a.to_string_lossy())];
    assert_eq!(row.tempos.len(), 2);
    assert_eq!(row.fields["AverageBpm"], "150");
    assert_eq!(row.tempos[0]["Inizio"], "1.35");
    assert_eq!(row.markers.len(), 4);
    assert_eq!(row.cues.len(), 2);
    assert_eq!(row.cues[0].end, Some(124_800));
    assert_eq!(row.cues[1].end, Some(192_000));
    assert_eq!(row.cues[1].slot, None);
    Ok(())
}

#[test]
fn scan_phase_and_optional_filesize_bind_only_matches_after_cache_roundtrip() -> Result<()> {
    let (home, db, a, b) = library()?;
    let list = home.path().join("MyLists/Sunday.vdjfolder");
    fs::create_dir_all(list.parent().unwrap())?;
    fs::write(
        &db,
        format!(
            r#"<VirtualDJ_Database Version="8.5">
        <Song FilePath="{}"><Scan Phase="0.75" Bpm="0.4"/></Song>
        <Song FilePath="{}"><Scan Phase="1.25" Bpm="0.5" BeatGrid="varying"/></Song>
    </VirtualDJ_Database>"#,
            escaped(&a),
            escaped(&b)
        ),
    )?;
    let mut lookup = escaped(&a);
    if cfg!(windows) {
        lookup = lookup.replace('\\', "/").replace("Copper", "cOPPER");
    }
    fs::write(
        &list,
        format!(
            r#"<VirtualFolder>
        <song path="{lookup}" size="128044"/>
        <song path="{}" size="128044"/>
    </VirtualFolder>"#,
            escaped(&b)
        ),
    )?;
    let data = serde_json::to_vec(&load(&db)?)?;
    let index: Index = serde_json::from_slice(&data)?;
    assert_eq!(index.items.len(), 2);
    let ids = &index.lists[0].ids;
    let first = &index.items[&ids[0]];
    assert_eq!(first.fields["Size"], "128044");
    assert_eq!(first.tempos[0]["Inizio"], "0.75");
    assert_eq!(first.tempos[0]["Bpm"], "150");
    assert!(first.issue.is_empty());
    assert_eq!(index.items[&ids[1]].tempos[0]["Inizio"], "1.25");
    Ok(())
}

#[test]
fn large_import_supports_mid_database_cancellation_and_repeatable_ids() -> Result<()> {
    let (home, db, _, _) = library()?;
    let mut source = String::from("<VirtualDJ_Database>");
    for n in 0..320 {
        let file = home.path().join(format!("set-{n}.wav"));
        source.push_str(&format!(
            r#"<Song FilePath="{}">
            <Tags Title="Night {n}"/><Poi Num="3" Pos="0.5"/>
        </Song>"#,
            escaped(&file)
        ));
    }
    source.push_str("</VirtualDJ_Database>");
    fs::write(&db, &source)?;
    let mut calls = 0;
    let stopped = read(&db, |_, _| {
        calls += 1;
        ensure!(calls < 4, "Stopped");
        Ok(())
    });
    assert_eq!(stopped.err().unwrap().to_string(), "Stopped");
    let first = load(&db)?;
    assert_eq!(first.items.len(), 320);
    fs::write(&db, source.replace("Night", "Morning"))?;
    let second = load(&db)?;
    assert_eq!(first.items.len(), second.items.len());
    for (key, track) in &first.items {
        assert_ne!(track.fields["Name"], second.items[key].fields["Name"]);
        assert_eq!(track.cues, second.items[key].cues);
        assert!(key.starts_with("vdj:") && key.len() < 120);
    }
    Ok(())
}

fn one(attrs: &str, body: &str) -> Result<Exported> {
    let (_home, db, a, _) = library()?;
    fs::write(
        &db,
        format!(
            r#"<VirtualDJ_Database><Song FilePath="{}" {attrs}>{body}</Song></VirtualDJ_Database>"#,
            escaped(&a)
        ),
    )?;
    let index = load(&db)?;
    Ok(index.items.into_values().next().unwrap())
}

#[test]
fn the_scanned_tempo_and_first_beat_win_over_older_copies() -> Result<()> {
    let row = one(
        "",
        r#"<Tags Bpm="0.443787"/><Scan Bpm="0.78125" Phase="0.5"/>
        <Poi Type="beatgrid" Pos="0.125"/>"#,
    )?;
    assert_eq!(row.fields["AverageBpm"], "76.8");
    assert_eq!(row.tempos.len(), 1);
    assert_eq!(row.tempos[0]["Inizio"], "0.5");
    Ok(())
}

#[test]
fn a_negative_phase_and_a_negative_grid_mark_name_the_same_downbeat() -> Result<()> {
    let legacy = one(
        "",
        r#"<Scan Bpm="0.5"/><Poi Type="beatgrid" Pos="-0.125"/>"#,
    )?;
    let current = one(
        "",
        r#"<Scan Bpm="0.5" Phase="-0.125"/><Poi Type="beatgrid" Pos="0.5"/>"#,
    )?;
    assert_eq!(current.tempos, legacy.tempos);
    assert_eq!(current.tempos[0]["Inizio"], "1.875");
    Ok(())
}

#[test]
fn changing_tempo_keeps_a_steady_grid_and_every_loop() -> Result<()> {
    let row = one(
        "",
        r#"<Infos SongLength="8"/>
        <Scan Bpm="0.5" Rigid="0.48" Phase="1"
          BeatGrid="9729[0:4,0.5][2:2][3:4,0.4,1/4][4.6:0,0.5]"/>
        <Poi Type="loop" Pos="0" Size="4" Slot="1"/>
        <Poi Type="loop" Pos="2" Size="4" Num="2"/>
        <Poi Type="loop" Pos="3" Size="4" Name="Late"/>"#,
    )?;
    assert_eq!(row.tempos.len(), 1);
    assert_eq!(row.tempos[0]["Bpm"], "125");
    let ends: Vec<_> = row.cues.iter().map(|c| c.end.unwrap()).collect();
    // The second loop runs two beats at each tempo.
    assert_eq!(ends, [96_000, 182_400, 220_800]);
    Ok(())
}

#[test]
fn dates_added_and_last_played_come_over() -> Result<()> {
    let row = one(
        "",
        r#"<Infos FirstSeen="1709164800" LastPlay="1767225599"/>"#,
    )?;
    assert_eq!(row.fields["DateAdded"], "2024-02-28");
    assert_eq!(row.fields["LastPlayed"], "2025-12-31");
    let row = one("", r#"<Infos FirstSeen="0" LastPlay="soon"/>"#)?;
    assert!(!row.fields.contains_key("DateAdded") && !row.fields.contains_key("LastPlayed"));
    Ok(())
}

fn saved(file: &Path, songs: &[(&Path, u32)]) -> Result<()> {
    fs::create_dir_all(file.parent().unwrap())?;
    let rows: String = songs
        .iter()
        .map(|(p, i)| format!(r#"<song path="{}" size="128044" idx="{i}"/>"#, escaped(p)))
        .collect();
    fs::write(file, format!("<VirtualFolder>{rows}</VirtualFolder>"))?;
    Ok(())
}

#[test]
fn sidebar_order_and_folder_names_match_virtualdj() -> Result<()> {
    let (home, db, a, b) = library()?;
    let my = home.path().join("MyLists");
    saved(&my.join("Alpha.vdjfolder"), &[(&a, 0)])?;
    saved(&my.join("Zed.vdjfolder"), &[(&b, 0)])?;
    saved(&my.join("New.vdjfolder"), &[(&b, 0)])?;
    // A plain folder is an empty list beside its children.
    fs::write(my.join("Sets.vdjfolder"), "<VirtualFolder />")?;
    saved(&my.join("Sets.subfolders/Early.vdjfolder"), &[(&a, 0)])?;
    saved(&my.join("Sets.subfolders/Late.vdjfolder"), &[(&b, 0)])?;
    fs::write(my.join("Sets.subfolders/order"), "Late\nEarly\n")?;
    fs::write(my.join("order"), "Zed\nSets\nGone\nAlpha\n")?;
    let before = fingerprint(&db)?;
    let index = load(&db)?;
    let names: Vec<_> = index
        .lists
        .iter()
        .map(|l| format!("{}/{}", l.folder.join("/"), l.name))
        .collect();
    assert_eq!(names, ["/Zed", "Sets/Late", "Sets/Early", "/Alpha", "/New"]);
    assert_eq!(index.outline.len(), 1);
    assert_eq!(
        (index.outline[0].name.as_str(), index.outline[0].at),
        ("Sets", 1)
    );
    fs::write(my.join("order"), "Alpha\nZed\nSets\nGone")?;
    assert_ne!(fingerprint(&db)?, before);
    Ok(())
}

#[test]
fn damaged_lists_and_songs_do_not_hide_the_rest() -> Result<()> {
    let (home, db, a, _) = library()?;
    let my = home.path().join("MyLists");
    saved(&my.join("Good.vdjfolder"), &[(&a, 0)])?;
    fs::write(my.join("Broken.vdjfolder"), "<VirtualFolder>")?;
    fs::write(my.join("Empty file.vdjfolder"), "")?;
    fs::write(my.join("Live.vdjfolder"), "<FavoriteFolder path=\"x\"/>")?;
    let text = fs::read_to_string(&db)?;
    fs::write(
        &db,
        text.replace("</VirtualDJ_Database>", "<Song/></VirtualDJ_Database>"),
    )?;
    let index = load(&db)?;
    let names: Vec<_> = index.lists.iter().map(|l| l.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "Broken (could not be read)",
            "Empty file (could not be read)",
            "Good"
        ]
    );
    assert_eq!(index.lists[2].ids.len(), 1);
    assert_eq!(
        (index.items.len(), index.smart, index.skipped_refs),
        (2, 1, 1)
    );
    Ok(())
}

#[test]
fn older_folders_are_read_without_stale_or_converted_copies() -> Result<()> {
    let (home, db, a, b) = library()?;
    let folders = home.path().join("Folders");
    saved(&folders.join("Weddings/Dinner.vdjfolder"), &[(&a, 0)])?;
    saved(&folders.join("OnlineMusic/Charts.vdjfolder"), &[(&a, 0)])?;
    fs::create_dir_all(folders.join("Filters"))?;
    fs::write(folders.join("Filters/Genres.vdjfolder"), "<FilterFolder/>")?;
    let legacy = home.path().join("Playlists");
    fs::create_dir_all(&legacy)?;
    // An old playlist in the Windows character set.
    let old = home.path().join("Caf\u{e9}.wav");
    fs::rename(&b, &old)?;
    let text = fs::read_to_string(&db)?.replace(&escaped(&b), &escaped(&old));
    fs::write(&db, text)?;
    fs::write(legacy.join("Dinner.m3u"), b"../Caf\xe9.wav\r\n")?;
    let index = load(&db)?;
    let names: Vec<_> = index.lists.iter().map(|l| (&*l.folder, &*l.name)).collect();
    assert_eq!(
        names,
        [
            (&["Weddings".to_owned()][..], "Dinner"),
            (&[][..], "Dinner")
        ]
    );
    assert_eq!(index.smart, 1);
    assert_eq!(index.lists[1].ids, [id(&old.to_string_lossy())]);
    // Once converted, the new copy is the one that counts.
    let my = home.path().join("MyLists");
    fs::create_dir_all(&my)?;
    let index = load(&db)?;
    assert_eq!(index.lists.len(), 1);
    saved(
        &my.join("Weddings.subfolders/Dinner.vdjfolder"),
        &[(&old, 0)],
    )?;
    let index = load(&db)?;
    assert_eq!(index.lists.len(), 1);
    assert_eq!(index.lists[0].ids, [id(&old.to_string_lossy())]);
    Ok(())
}

#[test]
fn a_moved_file_is_found_by_its_name_and_size() -> Result<()> {
    let (home, db, a, b) = library()?;
    let list = home.path().join("MyLists/Moved.vdjfolder");
    let old = home.path().join("Old place");
    let name = a.file_name().unwrap();
    saved(&list, &[(&old.join(name), 0), (&b, 1)])?;
    let index = load(&db)?;
    assert_eq!(
        index.lists[0].ids,
        [id(&a.to_string_lossy()), id(&b.to_string_lossy())]
    );
    // Two songs with that name and size leave no safe answer.
    let twin = home.path().join("Twin");
    fs::create_dir(&twin)?;
    audio(&twin.join(name), 9)?;
    let text = fs::read_to_string(&db)?;
    let song = format!(
        r#"<Song FilePath="{}"/></VirtualDJ_Database>"#,
        escaped(&twin.join(name))
    );
    fs::write(&db, text.replace("</VirtualDJ_Database>", &song))?;
    let index = load(&db)?;
    assert!(!index.items[&index.lists[0].ids[0]].issue.is_empty());
    Ok(())
}

#[test]
fn each_drive_adds_its_songs_and_its_part_of_a_list() -> Result<()> {
    let (home, db, a, b) = library()?;
    let drive = home.path().join("Drive/VirtualDJ");
    let c = home.path().join("Drive/Second drive.wav");
    fs::create_dir_all(&drive)?;
    audio(&c, 77)?;
    let other = drive.join("database.xml");
    fs::write(
        &other,
        format!(
            r#"<VirtualDJ_Database><Song FilePath="{}" FileSize="128044"><Poi Num="2" Pos="1"/></Song>
            <Song FilePath="{}"><Tags Title="Older copy"/></Song></VirtualDJ_Database>"#,
            escaped(&c),
            escaped(&a)
        ),
    )?;
    let part = "MyLists/Sets.subfolders/Friday.vdjfolder";
    saved(&home.path().join(part), &[(&a, 0), (&b, 2)])?;
    saved(&drive.join(part), &[(&c, 1)])?;
    saved(&drive.join("MyLists/Only here.vdjfolder"), &[(&c, 0)])?;
    let alone = load(&db)?;
    assert_eq!((alone.items.len(), alone.lists.len()), (2, 1));
    let all = [other.clone()];
    let index = read_all(&db, &all, |_, _| Ok(()))?;
    assert_eq!(index.items.len(), 3);
    assert!(index.items.values().all(|i| i.issue.is_empty()));
    assert_eq!(
        index.items[&id(&a.to_string_lossy())].fields["Name"],
        "Same title"
    );
    assert_eq!(index.lists.len(), 2);
    let friday = index.lists.iter().find(|l| l.name == "Friday").unwrap();
    assert_eq!(friday.ids, [&a, &c, &b].map(|p| id(&p.to_string_lossy())));
    // The list keeps its identity when the drive is unplugged.
    assert_eq!(friday.key, alone.lists[0].key);
    // Home can hold only lists.
    fs::rename(&db, home.path().join("unused.xml"))?;
    let index = read_all(&other, &[db], |_, _| Ok(()))?;
    assert_eq!((index.items.len(), index.lists.len()), (3, 2));
    Ok(())
}

#[test]
fn a_new_drive_letter_is_followed_only_to_a_real_file() -> Result<()> {
    let (home, _, a, _) = library()?;
    let root = home.path();
    let folder = root.join("Sets");
    fs::create_dir(&folder)?;
    fs::rename(&a, folder.join("a.wav"))?;
    let found = folder.join("a.wav").to_string_lossy().into_owned();
    for old in ["Q:\\Sets\\a.wav", "Q:/Sets/a.wav"] {
        assert_eq!(relocate(old, root).as_ref(), Some(&found));
    }
    for other in [
        "Q:\\Sets\\b.wav",
        "Q:a",
        "",
        "é",
        "netsearch://dz1",
        "Q:\\..\\a.wav",
    ] {
        assert_eq!(relocate(other, root), None);
    }
    // A file that is still where VirtualDJ says stays there.
    assert_eq!(relocate(&found, root), None);
    Ok(())
}

#[test]
fn each_home_keeps_its_own_kind_of_list_folder() -> Result<()> {
    let (home, db, a, b) = library()?;
    let drive = home.path().join("Drive/VirtualDJ");
    let other = [drive.join("database.xml")];
    let names = |others: &[PathBuf]| -> Result<Vec<_>> {
        let index = read_all(&db, others, |_, _| Ok(()))?;
        let mut names: Vec<_> = index
            .lists
            .into_iter()
            .map(|l| (l.name, l.ids.len(), l.key))
            .collect();
        names.sort();
        Ok(names)
    };
    // A newer VirtualDJ on the drive, even with no lists of its own yet.
    fs::create_dir_all(drive.join("MyLists"))?;
    let old = home.path().join("Playlists");
    fs::create_dir(&old)?;
    fs::write(old.join("Older.m3u"), a.to_string_lossy().as_bytes())?;
    let alone = names(&[])?;
    assert_eq!((alone.len(), alone[0].0.as_str()), (1, "Older"));
    assert_eq!(names(&other)?, alone);
    saved(&drive.join("MyLists/Night.vdjfolder"), &[(&b, 1)])?;
    saved(&drive.join("MyLists/Usb.vdjfolder"), &[(&b, 0)])?;
    assert_eq!(names(&other)?.len(), 3);
    // Home's lists in the older folder join the parts in the newer one.
    saved(&home.path().join("My Lists/Night.vdjfolder"), &[(&a, 0)])?;
    let alone = names(&[])?;
    let both = names(&other)?;
    assert_eq!((alone.len(), both.len()), (1, 2));
    assert_eq!((both[0].0.as_str(), both[0].1), ("Night", 2));
    assert_eq!(both[0].2, alone[0].2);
    // A converted copy on one drive does not replace another drive's list.
    fs::remove_dir_all(home.path().join("My Lists"))?;
    saved(&home.path().join("Folders/Night.vdjfolder"), &[(&a, 0)])?;
    let both = names(&other)?;
    assert_eq!(both.iter().filter(|l| l.0 == "Night").count(), 2);
    Ok(())
}

#[test]
fn a_damaged_drive_never_hides_the_chosen_library() -> Result<()> {
    let (home, db, a, _) = library()?;
    saved(&home.path().join("MyLists/Night.vdjfolder"), &[(&a, 0)])?;
    let drive = home.path().join("Drive/VirtualDJ");
    fs::create_dir_all(&drive)?;
    let other = drive.join("database.xml");
    let good = fs::read_to_string(&db)?;
    let all = [other.clone()];
    let check = |lists: usize| -> Result<()> {
        let index = read_all(&db, &all, |_, _| Ok(()))?;
        assert!(index.unread.part);
        // Nothing from the half-read file is kept.
        assert_eq!((index.items.len(), index.skipped_refs), (2, 0));
        assert!(index.items.values().all(|i| i.issue.is_empty()));
        assert_eq!(index.lists.len(), lists);
        assert_eq!(index.lists[0].ids, [id(&a.to_string_lossy())]);
        let last = index.lists.last().unwrap();
        assert!(last.name.starts_with("VirtualDJ on "), "{}", last.name);
        assert!(last.name.ends_with(" (could not be read)"));
        Ok(())
    };
    // Pulled out while saving.
    fs::write(
        &other,
        r#"<VirtualDJ_Database><Song FilePath="Q:\x.wav"/><Song/><Song Fi"#,
    )?;
    check(2)?;
    // Too large.
    fs::File::create(&other)?.set_len(MAX_DATABASE + 1)?;
    check(2)?;
    // Good songs beside a list folder that cannot be read.
    fs::write(&other, "<VirtualDJ_Database/>")?;
    let list = drive.join("MyLists/Huge.vdjfolder");
    saved(&list, &[])?;
    fs::OpenOptions::new()
        .write(true)
        .open(&list)?
        .set_len(MAX_LIST + 1)?;
    check(2)?;
    fs::remove_file(&list)?;
    // Cancel is not mistaken for damage.
    fs::write(&other, &good)?;
    let mut calls = 0;
    let stopped = read_all(&db, &all, |_, _| {
        calls += 1;
        ensure!(calls != 2, "Stop");
        Ok(())
    });
    assert!(stopped.is_err());
    // The chosen library's own damage still stops the import.
    fs::write(&db, "<VirtualDJ_Database>")?;
    assert!(read_all(&db, &all, |_, _| Ok(())).is_err());
    Ok(())
}

#[test]
fn a_macs_leftover_files_are_left_out() -> Result<()> {
    let (home, db, a, b) = library()?;
    let junk = home.path().join("._Copper & Rain.wav");
    fs::write(&junk, b"\0\x05\x16\x07\0\x02")?;
    let xml = fs::read_to_string(&db)?.replace(
        "</VirtualDJ_Database>",
        &format!(
            "<Song FilePath=\"{}\" FileSize=\"6\"/></VirtualDJ_Database>",
            escaped(&junk)
        ),
    );
    fs::write(&db, xml)?;
    let dir = home.path().join("My Lists");
    fs::create_dir_all(&dir)?;
    // The second one is in the list only.
    let songs = [&b, &junk, &a, &home.path().join("._Other.wav"), &b]
        .map(|p| format!("<song path=\"{}\"/>", escaped(p)));
    let list = format!(
        "<VirtualFolder ordered=\"yes\">{}</VirtualFolder>",
        songs.concat()
    );
    fs::write(dir.join("Mixed.xml"), list)?;
    let mut index = load(&db)?;
    let before = index.items.len();
    leftovers::drop_from(&mut index.items, &mut index.lists);
    assert_eq!(index.items.len(), before - 2);
    let ids = [&b, &a, &b].map(|p| id(&p.to_string_lossy()));
    assert_eq!(index.lists[0].ids, ids);
    assert_eq!(index.skipped_refs, 0);
    Ok(())
}

#[test]
fn dated_history_preserves_plays_separate_from_lists_and_never_opens_foreign_audio() -> Result<()> {
    let (home, db, a, b) = library()?;
    let modern = home.path().join("MyLists");
    fs::create_dir_all(&modern)?;
    saved(&modern.join("Warm.xml"), &[(&b, 0)])?;
    saved(&modern.join("After.xml"), &[(&a, 0)])?;
    fs::write(modern.join("order"), "Warm.xml\nAfter.xml")?;
    let dir = home.path().join("History").join("Calendar");
    fs::create_dir_all(&dir)?;
    let before = fingerprint(&db)?;
    let file = dir.join("2024-03-01.m3u");
    let body = format!(
        "#EXTM3U\r\n#EXTVDJ:<time>19:21</time><filesize>128044</filesize>\r\n{}\
        \r\n#EXTVDJ:<filesize>128044</filesize>\r\n../moved/Copper & Rain.wav\
        \r\n#EXTVDJ:<filesize>128044</filesize><artist>Lost &amp; Found</artist><title>Unset</title>\
        \r\nhttps://example.invalid/Copper & Rain.wav\r\n../../Copper & Rain.wav\
        \r\n#EXTVDJ:<filesize>20000</filesize>\r\n{}\r\n",
        b.display(),
        a.display()
    );
    fs::write(&file, body.as_bytes())?;
    let index = load(&db)?;
    assert_ne!(before, fingerprint(&db)?);
    assert_eq!(index.lists.len(), 3);
    assert_eq!(index.lists[0].name, "Warm");
    let list = &index.lists[2];
    assert_eq!(list.name, "2024-03-01");
    assert_eq!(list.folder, ["VirtualDJ history", "Calendar"]);
    assert_eq!(list.ids.len(), 5);
    assert_eq!(list.ids[0], id(&b.to_string_lossy()));
    assert_eq!(list.ids[1], id(&a.to_string_lossy()));
    assert_eq!(list.ids[1], list.ids[3]);
    let missing = &index.items[&list.ids[2]];
    assert!(!missing.issue.is_empty());
    assert_eq!(missing.fields["Artist"], "Lost & Found");
    assert_eq!(missing.fields["Name"], "Unset");
    assert!(!index.items[&list.ids[4]].issue.is_empty());
    assert_eq!(fs::read_to_string(file)?, body);
    assert_eq!(load(&db)?.lists[2].key, list.key);
    Ok(())
}

#[test]
fn legacy_windows_playlists_preserve_non_ascii_punctuation() -> Result<()> {
    let (home, db, a, _) = library()?;
    let song = home.path().join("A DJ’s Theme.wav");
    fs::rename(&a, &song)?;
    fs::write(
        &db,
        fs::read_to_string(&db)?.replace(&escaped(&a), &escaped(&song)),
    )?;
    let dir = home.path().join("Playlists");
    fs::create_dir_all(&dir)?;
    fs::write(dir.join("Test.m3u"), b"../A DJ\x92s Theme.wav\r\n")?;
    let index = load(&db)?;
    assert_eq!(index.lists[0].ids, [id(&song.to_string_lossy())]);
    Ok(())
}
