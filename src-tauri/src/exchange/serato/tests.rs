//! Original synthetic library cases for the read-only adapter.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD_NO_PAD};
use std::fs;
use tempfile::TempDir;

fn scratch() -> TempDir {
    tempfile::tempdir_in(std::env::current_dir().unwrap()).unwrap()
}

fn tlv(tag: &[u8; 4], value: &[u8]) -> Vec<u8> {
    [tag.as_slice(), &(value.len() as u32).to_be_bytes(), value].concat()
}

fn string(tag: &[u8; 4], value: &str) -> Vec<u8> {
    tlv(
        tag,
        &value
            .encode_utf16()
            .flat_map(u16::to_be_bytes)
            .collect::<Vec<_>>(),
    )
}

fn crate_file(paths: &[&str]) -> Vec<u8> {
    let mut bytes = string(b"vrsn", "1.0/Serato ScratchLive Crate");
    bytes.extend(tlv(b"skip", b"otrk\xff\xff\xff\xff"));
    for path in paths {
        bytes.extend(tlv(b"otrk", &string(b"ptrk", path)));
    }
    bytes
}

fn database() -> Vec<u8> {
    let mut bytes = string(b"vrsn", "2.0/Serato ScratchLive Database");
    for (path, bpm) in [
        ("Discs/左.wav", "174.5"),
        ("Mix/左.wav", "175"),
        ("No crate.wav", "NaN"),
    ] {
        bytes.extend(tlv(
            b"otrk",
            &[
                string(b"pfil", path),
                string(b"tsng", "Dawn"),
                string(b"tart", "Nacre"),
                string(b"talb", "Low tide"),
                string(b"tbpm", bpm),
                string(b"tkey", "Dm"),
                string(b"tcmt", "Saved from practice"),
                tlv(b"u001", &[0xff]),
            ]
            .concat(),
        ));
    }
    bytes
}

fn encoded(n: usize) -> [u8; 4] {
    [21, 14, 7, 0].map(|shift| ((n >> shift) & 127) as u8)
}

fn geob(label: &str, body: &[u8], version: u8) -> Vec<u8> {
    let data = [
        b"\0application/octet-stream\0\0".as_slice(),
        label.as_bytes(),
        b"\0",
        body,
    ]
    .concat();
    let size = if version == 3 {
        (data.len() as u32).to_be_bytes()
    } else {
        encoded(data.len())
    };
    [b"GEOB".as_slice(), &size, b"\0\0", &data].concat()
}

fn id3(version: u8, items: &[(&str, &[u8])]) -> Vec<u8> {
    let bytes = items
        .iter()
        .flat_map(|(label, body)| geob(label, body, version))
        .collect::<Vec<_>>();
    [
        b"ID3".as_slice(),
        &[version, 0, 0],
        &encoded(bytes.len()),
        &bytes,
    ]
    .concat()
}

fn encode_points(markers: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let mut bytes = vec![1, 1];
    for (kind, content) in markers {
        bytes.extend(kind.as_bytes());
        bytes.push(0);
        bytes.extend((content.len() as u32).to_be_bytes());
        bytes.extend(content);
    }
    bytes.push(0);
    let mut body = vec![1, 1];
    for part in STANDARD_NO_PAD.encode(&bytes).as_bytes().chunks(72) {
        body.extend(part);
        body.push(b'\n');
    }
    body.resize(body.len().max(470), 0);
    body
}

fn cue(slot: u8, ms: u32, name: &str) -> Vec<u8> {
    [
        &[0, slot][..],
        &ms.to_be_bytes(),
        &[0, 0xa1, 0x23, 0x20, 0, 0],
        name.as_bytes(),
        &[0],
    ]
    .concat()
}

fn saved_loop(slot: u8, from: u32, to: u32) -> Vec<u8> {
    [
        &[0, slot][..],
        &from.to_be_bytes(),
        &to.to_be_bytes(),
        &[0xff; 4],
        &[0, 6, 0, 255, 0, 1],
        b"Return\0",
    ]
    .concat()
}

fn beats() -> Vec<u8> {
    [
        &[1, 0, 0, 0, 0, 1][..],
        &0.125_f32.to_be_bytes(),
        &174.25_f32.to_be_bytes(),
        &[0x07],
    ]
    .concat()
}

// Minimal signed PCM, one second at 8 kHz. Neither decoder output rate nor
// requested cue positions match the file's source sample rate.
fn wav(seed: i16, metadata: &[u8]) -> Vec<u8> {
    let mut body =
        b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data".to_vec();
    body.extend(16000u32.to_le_bytes());
    for n in 0..8000 {
        let sample = if n % 50 < 25 { seed } else { -seed };
        body.extend(sample.to_le_bytes());
    }
    if !metadata.is_empty() {
        body.extend(b"ID3 ");
        body.extend((metadata.len() as u32).to_le_bytes());
        body.extend(metadata);
        if metadata.len() % 2 == 1 {
            body.push(0);
        }
    }
    [
        b"RIFF".as_slice(),
        &(body.len() as u32).to_le_bytes(),
        &body,
    ]
    .concat()
}

fn fixture(root: &Path) -> PathBuf {
    let source = root.join("_Serato_");
    let sub = source.join("Subcrates");
    fs::create_dir_all(&sub).unwrap();
    fs::create_dir(root.join("Discs")).unwrap();
    fs::create_dir(root.join("Mix")).unwrap();
    fs::write(root.join("Discs/左.wav"), wav(1024, &[])).unwrap();
    fs::write(root.join("Mix/左.wav"), wav(2024, &[])).unwrap();
    fs::write(root.join("No crate.wav"), wav(3024, &[])).unwrap();
    fs::write(source.join("database V2"), database()).unwrap();
    fs::write(
        source.join("neworder.pref"),
        "Zulu\r\nDawn\r\nDawn%%Pool\r\nDawn%%Pool%%深い\r\nAlpha\r\n",
    )
    .unwrap();
    fs::write(sub.join("Dawn.crate"), crate_file(&["Mix/左.wav"])).unwrap();
    fs::write(
        sub.join("Dawn%%Pool%%深い.crate"),
        crate_file(&[
            "Discs/左.wav",
            "Mix/左.wav",
            "Discs/左.wav",
            "Missing/左.wav",
        ]),
    )
    .unwrap();
    fs::write(sub.join("Zulu.crate"), crate_file(&[])).unwrap();
    fs::write(sub.join("Alpha.crate"), crate_file(&["Mix/左.wav"])).unwrap();
    source
}

#[test]
fn volume_paths_metadata_duplicates_and_parent_membership_survive() {
    let staging = scratch();
    let root = staging.path();
    let source = fixture(root);
    let expected = hex::encode(Sha256::digest(wav(1024, &[])));
    let second = hex::encode(Sha256::digest(wav(2024, &[])));
    let stamp = fingerprint(&source, root).unwrap();
    let mut events = Vec::new();
    let import = prepare(&source, root, |i, n| {
        events.push((i, n));
        Ok(())
    })
    .unwrap();
    assert_eq!(events.last(), Some(&(4, 4)));
    let linked = import.source;
    assert_eq!(linked.stamp, stamp);
    assert_eq!(fingerprint(&source, root).unwrap(), stamp);
    assert_eq!(import.audio.len(), 3);
    assert_eq!(linked.items.len(), 4);
    assert_eq!(linked.missing, 1);
    assert_eq!(
        linked
            .lists
            .iter()
            .map(|l| l.name.as_str())
            .collect::<Vec<_>>(),
        ["Zulu", "Dawn", "深い", "Alpha"]
    );
    assert!(linked.lists[0].ids.is_empty());
    assert_eq!(linked.lists[1].ids, std::slice::from_ref(&second));
    assert_eq!(linked.lists[2].folder, ["Dawn", "Pool"]);
    assert_eq!(
        &linked.lists[2].ids[..3],
        &[expected.clone(), second.clone(), expected.clone()]
    );
    let missing = &linked.lists[2].ids[3];
    assert!(missing.starts_with("serato:missing:"));
    assert!(!linked.items[missing].issue.is_empty());
    assert!(
        linked
            .lists
            .iter()
            .all(|l| l.key.starts_with("serato-list-"))
    );
    assert_eq!(
        linked
            .outline
            .iter()
            .map(|f| (f.name.as_str(), f.at, f.depth))
            .collect::<Vec<_>>(),
        [("Dawn", 2, 0), ("Pool", 2, 1)]
    );
    let mut e = import
        .audio
        .into_iter()
        .find(|e| e.id.to_string() == expected)
        .unwrap();
    let row = &linked.items[&expected];
    row.apply(&mut e);
    assert_eq!(e.title, "Dawn");
    assert_eq!(e.artist, "Nacre");
    assert_eq!(e.key, "Dm");
    assert_eq!(e.marks.bpm, 174.5);
    assert!(!e.has_grid);
    assert_eq!(row.fields["Album"], "Low tide");
    assert_eq!(linked.items[&second].fields["AverageBpm"], "175");
    let no_crate = hex::encode(Sha256::digest(wav(3024, &[])));
    assert!(!linked.items[&no_crate].fields.contains_key("AverageBpm"));
    assert_eq!(fs::read(source.join("database V2")).unwrap(), database());
    assert_eq!(fs::read(root.join("Discs/左.wav")).unwrap(), wav(1024, &[]));
}

#[test]
fn single_crate_no_sibling_reads_exact_content_changes_on_refresh() {
    let staging = scratch();
    let root = staging.path();
    let source = fixture(root);
    fs::write(source.join("database V2"), b"invalid").unwrap();
    let file = source.join("Subcrates/Dawn.crate");
    let before = prepare(&file, root, |_, _| Ok(())).unwrap();
    assert_eq!(before.audio.len(), 1);
    assert_eq!(before.source.lists.len(), 1);
    fs::write(root.join("Mix/左.wav"), wav(4000, &[])).unwrap();
    let after = prepare(&file, root, |_, _| Ok(())).unwrap();
    assert_ne!(before.audio[0].id, after.audio[0].id);
    assert_eq!(before.source.lists[0].key, after.source.lists[0].key);
    assert_eq!(before.source.lists[0].ids.len(), 1);
}

#[test]
fn unsafe_and_non_file_references_stay_visible_without_disclosing_them() {
    let staging = scratch();
    let root = staging.path();
    let file = root.join("Local.crate");
    let bad = [
        "../outside.wav",
        r"C:\private.wav",
        r"\\server\path.wav",
        "/root.wav",
        "hidden:stream.wav",
        "NUL.wav",
        "COM1.wav",
        "a//b.wav",
        "here/./file.wav",
        "Secret/../file.mp3",
        "file:///private.wav",
        "https://example.invalid/x.wav?token=secret",
        "nothing.m4p",
        "abc. /hidden.wav",
        "",
    ];
    fs::write(&file, crate_file(&bad)).unwrap();
    let import = prepare(&file, root, |_, _| Ok(())).unwrap();
    assert!(import.audio.is_empty());
    assert_eq!(import.source.missing, bad.len());
    assert_eq!(import.source.lists[0].ids.len(), bad.len());
    assert!(
        import
            .source
            .items
            .values()
            .all(|row| !row.fields.contains_key("Location"))
    );
    assert!(
        !serde_json::to_string(&import.source)
            .unwrap()
            .contains("token=secret")
    );
}

#[test]
fn truncated_records_ambiguous_paths_and_invalid_unicode_fail_atomically() {
    let staging = scratch();
    let root = staging.path();
    let file = root.join("Check.crate");
    let base = crate_file(&[]);
    let mut cut = crate_file(&["sample.wav"]);
    cut.pop();
    for bad in [
        vec![],
        cut,
        [&base[..], b"otrk\xff\xff\xff\xff"].concat(),
        [
            &base[..],
            &tlv(
                b"otrk",
                &[string(b"ptrk", "x.wav"), string(b"ptrk", "y.wav")].concat(),
            ),
        ]
        .concat(),
        [&base[..], &tlv(b"otrk", &tlv(b"ptrk", &[0xd8, 0]))].concat(),
        [&base[..], &tlv(b"otrk", &tlv(b"ptrk", &[0xd8]))].concat(),
        [&base[..], &tlv(b"otrk", &string(b"ptrk", "a\0b.wav"))].concat(),
    ] {
        fs::write(&file, bad).unwrap();
        assert!(prepare(&file, root, |_, _| Ok(())).is_err());
    }
}

#[test]
fn cancellation_in_audio_hash_and_library_changes_do_not_produce_a_partial_import() {
    let staging = scratch();
    let root = staging.path();
    let source = fixture(root);
    let mut calls = 0;
    let result = prepare(&source, root, |_, n| {
        if n > 0 {
            calls += 1;
        }
        ensure!(calls < 2, "stopped on purpose");
        Ok(())
    });
    assert_eq!(result.err().unwrap().to_string(), "stopped on purpose");
    let result = prepare(&source, root, |i, n| {
        if n > 0 && i == n {
            fs::write(source.join("Subcrates/New.crate"), crate_file(&[]))?;
        }
        Ok(())
    });
    assert!(result.err().unwrap().to_string().contains("changed"));
}

#[test]
fn id3_cue_loop_names_frame_conversion_and_grid_reach_engine_entries() {
    let temp = scratch();
    let root = temp.path();
    let file = root.join("Cue test.crate");
    fs::write(&file, crate_file(&["Origin.wav"])).unwrap();
    let modern = encode_points(&[
        ("COLOR", vec![0, 45, 22, 77]),
        ("CUE", cue(7, 800, "Late")),
        ("LOOP", saved_loop(2, 350, 715)),
        ("CUE", cue(2, 250, "Drop")),
        ("CUE", cue(5, 620, "entrée")),
        ("CUE", cue(4, 1000, "Outside")),
        ("LOOP", saved_loop(3, 600, 500)),
    ]);
    for version in [3, 4] {
        let tag = id3(
            version,
            &[("Serato Markers2", &modern), ("Serato BeatGrid", &beats())],
        );
        let original = wav(700, &tag);
        fs::write(root.join("Origin.wav"), &original).unwrap();
        let mut imported = prepare(&file, root, |_, _| Ok(())).unwrap();
        let mut entry = imported.audio.pop().unwrap();
        let item = &imported.source.items[&entry.id.to_string()];
        assert_eq!(item.cues.len(), 4);
        assert_eq!(item.cues[0].slot, Some(2));
        assert_eq!(item.cues[0].at, 12_000);
        assert_eq!(item.cues[1].name, "entrée");
        assert_eq!(item.cues[2].slot, Some(7));
        assert_eq!(item.cues[3].slot, None);
        assert_eq!(item.cues[3].at, 16_800);
        assert_eq!(item.cues[3].end, Some(34_320));
        assert_eq!(item.markers[0]["Color"], "#a12320");
        item.apply(&mut entry);
        assert_eq!(entry.marks.cue, 12_000.0);
        assert_eq!(entry.marks.drop, 12_000.0);
        assert_eq!(entry.marks.grid, 6000.0);
        assert_eq!(entry.marks.bpm, 174.25);
        assert!(entry.has_grid);
        assert_eq!(fs::read(root.join("Origin.wav")).unwrap(), original);
    }
}

#[test]
fn older_positions_override_modern_values_while_names_survive() {
    let temp = scratch();
    let root = temp.path();
    let file = root.join("Both.crate");
    fs::write(&file, crate_file(&["Intro.wav"])).unwrap();
    let mut old = vec![2, 5, 0, 0, 0, 14];
    for i in 0..14 {
        let mut block = [0x7f; 22];
        block[20] = if i < 5 { 1 } else { 3 };
        if i == 0 {
            block[..5].copy_from_slice(&[0, 0, 0, 2, 44]); // 300 ms
        }
        old.extend(block);
    }
    old.extend([0; 4]);
    let modern = encode_points(&[
        ("CUE", cue(0, 100, "Bass")),
        ("CUE", cue(1, 300, "Cleared in legacy")),
        ("CUE", cue(6, 900, "Last")),
    ]);
    let tag = id3(
        4,
        &[("Serato Markers_", &old), ("Serato Markers2", &modern)],
    );
    fs::write(root.join("Intro.wav"), wav(200, &tag)).unwrap();
    let import = prepare(&file, root, |_, _| Ok(())).unwrap();
    let item = &import.source.items[&import.source.lists[0].ids[0]];
    assert_eq!(item.cues.len(), 2);
    assert_eq!(item.cues[0].name, "Bass");
    assert_eq!(item.cues[0].at, 14_400);
    assert_eq!(item.cues[1].slot, Some(6));
    assert_eq!(item.cues[1].at, 43_200);
}

#[test]
fn malformed_marker_never_leaves_partial_cues_or_silences_audio() {
    let temp = scratch();
    let root = temp.path();
    let file = root.join("Broken tag.crate");
    fs::write(&file, crate_file(&["Opening.wav"])).unwrap();
    for modern in [
        encode_points(&[("CUE", cue(1, 130, "OK")), ("CUE", vec![0; 3])]),
        encode_points(&[
            ("CUE", cue(2, 130, "First")),
            ("CUE", cue(2, 540, "Second")),
        ]),
        vec![1, 1, b'?', 0, 1],
    ] {
        let tag = id3(
            3,
            &[
                ("Serato Markers2", &modern),
                ("Serato BeatGrid", &[1, 0, 0, 0, 0, 2]),
            ],
        );
        fs::write(root.join("Opening.wav"), wav(500, &tag)).unwrap();
        let import = prepare(&file, root, |_, _| Ok(())).unwrap();
        assert_eq!(import.audio.len(), 1);
        let item = &import.source.items[&import.source.lists[0].ids[0]];
        assert!(item.issue.is_empty());
        assert!(item.cues.is_empty());
        assert!(item.tempos.is_empty());
        assert!(item.fields.contains_key("SeratoMarkers"));
    }
}

#[cfg(windows)]
const SNAPSHOT: &str = r#"
CREATE TABLE asset (id INTEGER PRIMARY KEY, portable_id TEXT, title TEXT, artist TEXT, bpm REAL, key TEXT, play_count INTEGER, location_id INTEGER);
CREATE TABLE container (id INTEGER PRIMARY KEY, parent_id INTEGER, name TEXT, list_order INTEGER);
CREATE TABLE space_asset (id INTEGER PRIMARY KEY, asset_id INTEGER);
CREATE TABLE container_asset (container_id INTEGER, space_asset_id INTEGER, asset_id INTEGER, list_order INTEGER);
INSERT INTO asset VALUES(1,'Short.wav','Dawn','Nacre',174.25,'A',12,1),(2,'Long.wav','Dawn','Nacre',174,'Db',4,1),(3,'Offline.wav','Watch','Vie',175,'Dm',1,1);
INSERT INTO space_asset VALUES(11,1),(22,2),(33,3);
INSERT INTO container VALUES(5,NULL,'Zulu',1),(6,5,'Bright',1),(8,NULL,'After',2);
INSERT INTO container_asset VALUES (6,11,1,2),(6,22,2,1),(6,11,1,0),(6,33,3,3);
"#;

#[cfg(windows)]
#[test]
fn saved_snapshot_keeps_order_indirection_duplicate_occurrences_and_offline_rows() {
    let temp = scratch();
    let root = temp.path();
    let source = root.join("Dawn % #é.sqlite");
    sqlite::synthetic(&source, SNAPSHOT);
    fs::write(root.join("Short.wav"), wav(900, &[])).unwrap();
    fs::write(root.join("Long.wav"), wav(1500, &[])).unwrap();
    let bytes = fs::read(&source).unwrap();
    let stamp = fingerprint(&source, root).unwrap();
    let import = prepare(&source, root, |_, _| Ok(())).unwrap();
    assert_eq!(import.source.stamp, stamp);
    assert_eq!(stamp, fingerprint(&source, root).unwrap());
    assert_eq!(fs::read(&source).unwrap(), bytes);
    assert_eq!(fs::read_dir(root).unwrap().count(), 3);
    assert_eq!(import.audio.len(), 2);
    assert_eq!(import.source.missing, 1);
    let lists = &import.source.lists;
    assert_eq!(
        lists.iter().map(|l| l.name.as_str()).collect::<Vec<_>>(),
        ["Zulu", "Bright", "After"]
    );
    assert_eq!(lists[1].folder, ["Zulu"]);
    let ids = &lists[1].ids;
    assert_eq!(ids.len(), 4);
    assert_eq!(ids[0], ids[2]);
    assert_ne!(ids[0], ids[1]);
    assert_eq!(ids[0], hex::encode(Sha256::digest(wav(900, &[]))));
    assert_eq!(import.source.items[&ids[0]].fields["AverageBpm"], "174.25");
    assert_eq!(import.source.items[&ids[1]].fields["PlayCount"], "4");
    assert!(!import.source.items[&ids[3]].issue.is_empty());
}

#[cfg(windows)]
#[test]
fn location_container_mapping_preserves_track_number_and_never_uses_unrelated_ids() {
    let temp = scratch();
    let root = temp.path();
    let source = root.join("master.sqlite");
    sqlite::synthetic(
        &source,
        r#"
    CREATE TABLE asset(id INTEGER,portable_id TEXT);
    CREATE TABLE container(id INTEGER,name TEXT,parent_id INTEGER);
    CREATE TABLE location_container(id INTEGER,container_id INTEGER);
    CREATE TABLE container_asset(location_container_id INTEGER,asset_id INTEGER,list_order INTEGER);
    INSERT INTO asset VALUES (4001,'A.wav'),(4002,'B.wav');
    INSERT INTO container VALUES (114,'On air',NULL),(404,'Outro',NULL);
    INSERT INTO location_container VALUES(404,114),(114,404);
    INSERT INTO container_asset VALUES(404,4001,3),(404,4002,1),(114,4001,1);
    "#,
    );
    fs::write(root.join("A.wav"), wav(801, &[])).unwrap();
    fs::write(root.join("B.wav"), wav(820, &[])).unwrap();
    let import = prepare(&source, root, |_, _| Ok(())).unwrap();
    let lists = import.source.lists;
    assert_eq!(lists[0].name, "On air");
    assert_eq!(lists[0].ids.len(), 2);
    assert_eq!(lists[0].ids[1], lists[1].ids[0]);
    assert_eq!(lists[0].ids[0], hex::encode(Sha256::digest(wav(820, &[]))));
}

#[cfg(windows)]
#[test]
fn changing_or_ambiguous_snapshot_fails_without_touching_source() {
    let temp = scratch();
    let root = temp.path();
    for (i,extra) in [
        "UPDATE container SET parent_id=6 WHERE id=5",
        "UPDATE container_asset SET asset_id=1 WHERE space_asset_id=22",
        "UPDATE asset SET location_id=2 WHERE id=1",
        "DROP TABLE container; CREATE VIEW container AS SELECT id,artist AS name,NULL AS parent_id FROM asset",
        "DROP TABLE space_asset"
    ].iter().enumerate() {
        let file=root.join(format!("invalid-{i}.sqlite"));
        sqlite::synthetic(&file,&format!("{SNAPSHOT}\n{extra};"));
        let original=fs::read(&file).unwrap();
        assert!(prepare(&file,root,|_,_|Ok(())).is_err());
        assert_eq!(fs::read(&file).unwrap(),original);
    }
    let file = root.join("root.sqlite");
    sqlite::synthetic(&file, SNAPSHOT);
    fs::write(root.join("root.sqlite-wal"), b"pending").unwrap();
    assert!(
        prepare(&file, root, |_, _| Ok(()))
            .err()
            .unwrap()
            .to_string()
            .contains("journal")
    );
    assert_eq!(fs::read(root.join("root.sqlite-wal")).unwrap(), b"pending");
}

#[test]
fn browser_rechecks_selection_file_version_and_exact_hash() {
    let staging = scratch();
    let root = staging.path();
    let source = fixture(root);
    let browser = browse(&source, root, |_, _| Ok(())).unwrap();
    let view = browser.source();
    assert!(view.native);
    let list = &view.lists[2];
    assert_eq!(list.ids[0], list.ids[2]);
    assert_ne!(list.ids[0], list.ids[1]);
    let key = &list.ids[0];
    assert!(key.starts_with("serato:"));
    assert_eq!(view.items[key].fields["Artist"], "Nacre");
    assert_eq!(view.items[key].fields["Name"], "Dawn");
    assert!(browser.resolve(key, &|| false).is_err());
    assert!(browser.resolve(&list.ids[3], &|| true).is_err());
    assert!(browser.resolve("serato:forged", &|| true).is_err());
    let (entry, metadata) = browser.resolve(key, &|| true).unwrap();
    assert_eq!(
        entry.id.to_string(),
        hex::encode(Sha256::digest(wav(1024, &[])))
    );
    assert_eq!(entry.title, "Dawn");
    assert_eq!(entry.marks.bpm, 174.5);
    assert_eq!(metadata.fields["Album"], "Low tide");
    assert!(browser.resolve(&entry.id.to_string(), &|| true).is_err());
    let mut replaced = wav(3000, &[]);
    replaced.extend([0, 0]);
    fs::write(root.join("Discs/左.wav"), replaced).unwrap();
    assert!(browser.resolve(key, &|| true).is_err());
    assert_eq!(browser.source().lists[2].ids[0], *key);
}

#[test]
fn browser_defers_audio_open_and_enriches_cues_only_on_exact_resolution() {
    let staging = scratch();
    let root = staging.path();
    let source = root.join("Preview.crate");
    fs::write(&source, crate_file(&["Decoded.wav", "Broken.wav"])).unwrap();
    let modern = encode_points(&[("CUE", cue(5, 150, "Snare"))]);
    fs::write(
        root.join("Decoded.wav"),
        wav(500, &id3(4, &[("Serato Markers2", &modern)])),
    )
    .unwrap();
    fs::write(root.join("Broken.wav"), b"unreadable audio").unwrap();
    let browser = browse(&source, root, |_, _| Ok(())).unwrap();
    let view = browser.source();
    let good = &view.lists[0].ids[0];
    let unsupported = &view.lists[0].ids[1];
    assert_eq!(view.items[good].fields["Name"], "Decoded");
    assert!(view.items[good].cues.is_empty());
    assert!(view.items[unsupported].issue.is_empty());
    assert!(browser.resolve(unsupported, &|| true).is_err());
    let (entry, metadata) = browser.resolve(good, &|| true).unwrap();
    assert_eq!(metadata.cues[0].at, 7200);
    assert_eq!(entry.marks.cue, 7200.0);
    let prepared = prepare(&source, root, |_, _| Ok(())).unwrap();
    assert!(!prepared.source.native);
    assert_eq!(prepared.source.lists[0].ids[0], entry.id.to_string());
    assert!(prepared.source.lists[0].ids[1].starts_with("serato:missing:"));
    assert_eq!(prepared.source.missing, 1);
}
