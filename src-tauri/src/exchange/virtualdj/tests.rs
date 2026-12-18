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
            <Tags Author="Hill &amp; Tide" Title="Same title" Key="Cm" Bpm="0.5" Album="Low cloud"
                  Year="2026" Genre="Breaks" Remix="Morning" Stars="3" Label="Glass" Grouping="Pair"
                  BeatportID="999999" Location="x" User1="not metadata for this app"/>
            <Infos SongLength="8" PlayCount="12" Bitrate="128"/>
            <Scan Bpm="0.4" Key="F"/>
            <Comment>Keep &amp; trim &#x2192; <![CDATA[< and >]]></Comment>
            <Poi Type="beatgrid" Pos="0.125"/>
            <Poi Type="cue" Name="Start" Num="1"/>
            <Poi Name="Drop" Num="8" Pos="1.12501"/>
            <Poi Type="loop" Pos="3" Size="4" Num="-1" Slot="3" Name="Break"/>
            <Poi Type="loop" Pos="5.25" Seconds="1.625" Size="16" Num="3"/>
            <Poi Type="action" Pos="1" Num="5" Action="never copy"/>
            <Poi Type="automix" Point="realStart" Pos="1"/>
          </Song>
          <Song FilePath="{}" FileSize="128044">
            <Tags Author="Silent Canal" Title="Same title"/>
            <Infos SongLength="8"/>
            <Scan Key="1A" Bpm="0.344828"/>
            <Poi Type="cue" Num="9" Pos="1.2" Name="Over eight"/>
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
    assert_eq!(f["Location"], a.to_string_lossy());
    let serialized = serde_json::to_string(item)?;
    for forbidden in ["BeatportID", "User1", "never copy", "automix"] {
        assert!(!serialized.contains(forbidden));
    }
    let c = &item.cues;
    assert_eq!(c.len(), 4);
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
    assert_eq!(other.cues[0].slot, None);
    assert_eq!(other.cues[0].at, 57_600);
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
    for key in &ids[2..4] {
        assert!(!index.items[key].issue.is_empty());
        assert!(!index.items[key].fields.contains_key("Location"));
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
        "<VirtualDJ_Database><Song/></VirtualDJ_Database>",
        "<VirtualDJ_Database><Song FilePath=\"a\"></VirtualDJ_Database>",
    ] {
        fs::write(&db, data)?;
        assert!(load(&db).is_err(), "{data}");
    }
    fs::write(&db, &original)?;
    let list = home.path().join("MyLists/Changing.vdjfolder");
    fs::create_dir_all(list.parent().unwrap())?;
    fs::write(&list, "<VirtualFolder>")?;
    assert!(load(&db).is_err());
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
fn alternate_anchor_tempo_is_a_display_rate_and_complex_loops_are_left_unbound() -> Result<()> {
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
    assert_eq!(row.cues.len(), 1);
    assert_eq!(row.cues[0].end, Some(192_000));
    assert_eq!(row.cues[0].slot, None);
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
    assert!(index.items[&ids[1]].tempos.is_empty());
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
