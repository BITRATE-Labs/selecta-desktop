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

/// The crate order as Serato saves it.
fn order(names: &[&str]) -> Vec<u8> {
    let lines: String = names.iter().map(|n| format!("[crate]{n}\n")).collect();
    format!("[begin record]\n{lines}[end record]\n")
        .encode_utf16()
        .flat_map(u16::to_be_bytes)
        .collect()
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
                string(b"tcom", "Saved from practice"),
                string(b"tcmp", "Nacre Tide"),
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

pub(crate) fn id3(version: u8, items: &[(&str, &[u8])]) -> Vec<u8> {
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

pub(crate) fn encode_points(markers: &[(&str, Vec<u8>)]) -> Vec<u8> {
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

pub(crate) fn cue(slot: u8, ms: u32, name: &str) -> Vec<u8> {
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
pub(crate) fn wav(seed: i16, metadata: &[u8]) -> Vec<u8> {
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

pub(crate) fn fixture(root: &Path) -> PathBuf {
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
        order(&["Zulu", "Dawn", "Dawn%%Pool", "Dawn%%Pool%%深い", "Alpha"]),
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
    assert_eq!(row.fields["Comments"], "Saved from practice");
    assert_eq!(row.fields["Composer"], "Nacre Tide");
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

fn opening(root: &Path, tag: &[u8]) -> Exported {
    let file = root.join("One.crate");
    fs::write(&file, crate_file(&["Opening.wav"])).unwrap();
    fs::write(root.join("Opening.wav"), wav(500, tag)).unwrap();
    let import = prepare(&file, root, |_, _| Ok(())).unwrap();
    assert_eq!(import.audio.len(), 1);
    import.source.items[&import.source.lists[0].ids[0]].clone()
}

#[test]
fn one_bad_mark_never_costs_the_others_or_silences_audio() {
    let temp = scratch();
    let mut cut = encode_points(&[]);
    cut.truncate(2);
    // A length that runs past the end of the tag.
    cut.extend(
        STANDARD_NO_PAD
            .encode([&b"\x01\x01CUE\0"[..], &[0, 0, 9, 9, 0]].concat())
            .bytes(),
    );
    let mut black = cue(0, 0, "");
    black[7..10].fill(0);
    for (modern, kept, whole) in [
        (
            encode_points(&[("CUE", vec![0; 3]), ("CUE", cue(1, 130, "OK"))]),
            vec!["OK"],
            true,
        ),
        (
            encode_points(&[
                ("CUE", black),
                ("LOOP", saved_loop(0, 300, 300)),
                ("LOOP", saved_loop(1, 300, 600)),
            ]),
            vec!["Return"],
            false,
        ),
        (
            encode_points(&[
                ("CUE", cue(2, 130, "First")),
                ("CUE", cue(2, 540, "Second")),
            ]),
            vec!["First"],
            true,
        ),
        (cut, vec![], false),
        (vec![1, 1, b'?', 0, 1], vec![], false),
    ] {
        let tag = id3(
            3,
            &[
                ("Serato Markers2", &modern),
                ("Serato BeatGrid", &[1, 0, 0, 0, 0, 2]),
            ],
        );
        let item = opening(temp.path(), &tag);
        assert!(item.issue.is_empty());
        let names: Vec<_> = item.cues.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, kept);
        assert!(item.tempos.is_empty());
        assert_eq!(item.fields.contains_key("SeratoMarkers"), !whole);
    }
}

#[test]
fn cues_keep_their_colors() {
    use selecta_desk::catalog::{Ink, Symbol};
    let colored = |slot: u8, rgb: [u8; 3]| {
        let mut body = cue(slot, 100 + u32::from(slot), "");
        body[7..10].copy_from_slice(&rgb);
        ("CUE", body)
    };
    // The colors Serato gives pads 1 to 8.
    let modern = encode_points(&[
        colored(0, [0xcc, 0, 0]),
        colored(1, [0xcc, 0x88, 0]),
        colored(2, [0, 0, 0xcc]),
        colored(3, [0xcc, 0xcc, 0]),
        colored(4, [0, 0xcc, 0]),
        colored(5, [0xcc, 0, 0xcc]),
        colored(6, [0, 0xcc, 0xcc]),
        colored(7, [0x88, 0, 0xcc]),
        ("LOOP", saved_loop(0, 200, 400)),
    ]);
    let temp = scratch();
    let item = opening(temp.path(), &id3(4, &[("Serato Markers2", &modern)]));
    let art: Vec<_> = item.cues.iter().map(|c| c.art.unwrap()).collect();
    assert_eq!(
        art.iter().map(|a| a.ink).collect::<Vec<_>>(),
        [
            Ink::Red,
            Ink::Orange,
            Ink::Violet,
            Ink::Gold,
            Ink::Mint,
            Ink::Pink,
            Ink::Sky,
            Ink::Violet,
            Ink::Sky
        ]
    );
    assert_eq!(art[0].icon, Symbol::Mark);
    assert_eq!(art[8].icon, Symbol::Loop);
}

fn grid_of(marks: &[(f32, u32)], last: (f32, f32)) -> Vec<u8> {
    let mut body = vec![1, 0];
    body.extend((marks.len() as u32 + 1).to_be_bytes());
    for (at, beats) in marks {
        body.extend(at.to_be_bytes());
        body.extend(beats.to_be_bytes());
    }
    body.extend(last.0.to_be_bytes());
    body.extend(last.1.to_be_bytes());
    body.push(0x37);
    body
}

#[test]
fn a_changing_tempo_keeps_its_longest_steady_part() {
    let temp = scratch();
    // The test sound lasts one second.
    for (body, start, bpm) in [
        // A short start at 60, then 120 in two nearly equal parts.
        (grid_of(&[(0.0, 1), (0.25, 1)], (0.75, 120.5)), 0.25, 120.0),
        // The long part comes first.
        (grid_of(&[(0.125, 1)], (0.875, 170.0)), 0.125, 80.0),
        // One steady grid whose first mark sits before the audio.
        (grid_of(&[], (-0.25, 240.0)), 0.75, 240.0),
    ] {
        let item = opening(temp.path(), &id3(4, &[("Serato BeatGrid", &body)]));
        let number = |key: &str| item.tempos[0][key].parse::<f64>().unwrap();
        assert!((number("Inizio") - start).abs() < 0.001);
        assert!((number("Bpm") - bpm).abs() < 1.0, "{}", number("Bpm"));
    }
}

/// Serato's base64 form for FLAC and MP4: wrapped, without padding, with one
/// spare character after a whole group or stray bits in the last one.
fn wrapped(name: &str, body: &[u8]) -> Vec<u8> {
    let object = [
        b"application/octet-stream\0\0".as_slice(),
        name.as_bytes(),
        b"\0",
        body,
    ]
    .concat();
    let mut text = STANDARD_NO_PAD.encode(&object).into_bytes();
    match object.len() % 3 {
        0 => text.push(b'B'),
        _ => *text.last_mut().unwrap() += 1,
    }
    text.chunks(72).collect::<Vec<_>>().join(&b'\n')
}

fn attached(root: &Path, name: &str, file: &[u8]) -> Exported {
    fs::write(root.join("Timed.wav"), wav(500, &[])).unwrap();
    let entry = selecta_engine::scan(&root.join("Timed.wav")).unwrap();
    let path = root.join(name);
    fs::write(&path, file).unwrap();
    let mut item = Exported::default();
    markers::attach(&path, &entry, &mut item);
    item
}

fn timing(item: &Exported) {
    assert!(!item.fields.contains_key("SeratoMarkers"));
    assert_eq!(item.tempos[0]["Inizio"], "0.125");
    assert_eq!(item.tempos[0]["Bpm"], "174.25");
    let cues: Vec<_> = item
        .cues
        .iter()
        .map(|c| (c.name.as_str(), c.slot, c.at, c.end))
        .collect();
    assert_eq!(
        cues,
        [
            ("Drop", Some(2), 12_000, None),
            ("Return", None, 16_800, Some(34_320))
        ]
    );
}

#[test]
fn flac_marks_survive_a_spare_character_and_stray_bits() {
    let grid = wrapped("Serato BeatGrid", &beats());
    assert_eq!(grid.iter().filter(|b| **b != b'\n').count(), 77);
    let mut modern = encode_points(&[
        ("CUE", cue(2, 250, "Drop")),
        ("LOOP", saved_loop(0, 350, 715)),
    ]);
    while (42 + modern.len()).is_multiple_of(3) {
        modern.push(0);
    }
    let modern = wrapped("Serato Markers2", &modern);
    let mut body = vec![0; 4];
    body.extend(2u32.to_le_bytes());
    for (name, value) in [("SERATO_BEATGRID=", grid), ("SERATO_MARKERS_V2=", modern)] {
        body.extend((name.len() as u32 + value.len() as u32).to_le_bytes());
        body.extend(name.as_bytes());
        body.extend(value);
    }
    let head = (0x8400_0000 | body.len() as u32).to_be_bytes();
    let temp = scratch();
    timing(&attached(
        temp.path(),
        "Timed.flac",
        &[&b"fLaC"[..], &head, &body].concat(),
    ));
}

#[test]
fn mp4_marks_come_from_the_free_form_items() {
    let atom = |name: &[u8; 4], body: &[u8]| {
        [&(body.len() as u32 + 8).to_be_bytes()[..], name, body].concat()
    };
    let item = |mean: &str, name: &str, value: &[u8]| {
        let zero = [0; 4];
        atom(
            b"----",
            &[
                atom(b"mean", &[&zero, mean.as_bytes()].concat()),
                atom(b"name", &[&zero, name.as_bytes()].concat()),
                atom(b"data", &[&zero, &zero, value].concat()),
            ]
            .concat(),
        )
    };
    // The older list in its MP4 form: plain numbers, all ones when unset.
    let mut older = vec![2, 5, 0, 0, 0, 14];
    for i in 0..14 {
        let (start, end) = match i {
            2 => (250u32, u32::MAX),
            5 => (350, 715),
            _ => (u32::MAX, u32::MAX),
        };
        older.extend(start.to_be_bytes());
        older.extend(end.to_be_bytes());
        older.extend([0, 255, 255, 255, 255, 0, 0xcc, 0, 0]);
        older.extend([if i < 5 { 1 } else { 3 }, 0]);
    }
    older.extend([0, 255, 255, 255, 0]);
    assert_eq!(older.len(), 277);
    let modern = encode_points(&[("CUE", cue(2, 999, "Drop")), ("LOOP", saved_loop(0, 1, 2))]);
    let list = [
        item("com.apple.iTunes", "beatgrid", b"other"),
        item(
            "com.serato.dj",
            "beatgrid",
            &wrapped("Serato BeatGrid", &beats()),
        ),
        item(
            "com.serato.dj",
            "markers",
            &wrapped("Serato Markers_", &older),
        ),
        item(
            "com.serato.dj",
            "markersv2",
            &wrapped("Serato Markers2", &modern),
        ),
    ]
    .concat();
    let meta = [&[0; 4][..], &atom(b"hdlr", &[0; 24]), &atom(b"ilst", &list)].concat();
    let moov = atom(
        b"moov",
        &[
            atom(b"mvhd", &[0; 100]),
            atom(b"udta", &atom(b"meta", &meta)),
        ]
        .concat(),
    );
    let temp = scratch();
    let file = [atom(b"ftyp", b"M4A \0\0\0\0"), atom(b"mdat", &[1; 9]), moov].concat();
    timing(&attached(temp.path(), "Timed.m4a", &file));
    // A box that claims more than the file holds is refused.
    let cut = &file[..file.len() - 40];
    assert!(attached(temp.path(), "Cut.m4a", cut).cues.is_empty());
}

fn names(linked: &Linked) -> Vec<(String, String, usize)> {
    linked
        .lists
        .iter()
        .map(|l| (l.folder.join("/"), l.name.clone(), l.ids.len()))
        .collect()
}

fn row(folder: &str, name: &str, songs: usize) -> (String, String, usize) {
    (folder.into(), name.into(), songs)
}

#[test]
fn smart_crates_damaged_crates_and_tags_from_an_older_library() {
    let temp = scratch();
    let root = temp.path();
    let source = fixture(root);
    let smart = source.join("SmartCrates");
    fs::create_dir(&smart).unwrap();
    let mut rules = string(b"vrsn", "1.0/Serato ScratchLive Smart Crate");
    rules.extend(tlv(b"rart", &tlv(b"brut", &[1])));
    rules.extend(tlv(
        b"rurt",
        &[
            string(b"trft", "cond_con_str"),
            tlv(b"urkt", &7u32.to_be_bytes()),
            string(b"trpt", "Nacre"),
        ]
        .concat(),
    ));
    rules.extend(tlv(b"otrk", &string(b"ptrk", "Mix/左.wav")));
    fs::write(smart.join("Dawn≫≫Nacre.scrate"), rules).unwrap();
    fs::write(source.join("Subcrates/Torn.crate"), b"vrsn\0\0").unwrap();
    fs::write(
        source.join("neworder.pref"),
        order(&["Zulu", "Dawn", "Dawn≫≫Nacre", "Dawn%%Pool", "Alpha"]),
    )
    .unwrap();
    let mut bytes = string(b"vrsn", "2.0/Serato ScratchLive Database");
    bytes.extend(tlv(
        b"otrk",
        &[
            string(b"pfil", "Mix/左.wav"),
            string(b"trmx", "Vie"),
            string(b"ttyr", "2019"),
            string(b"tlen", "06:22.50"),
            tlv(b"tgen", &[0xd8, 0]),
            tlv(b"uadd", &1_580_992_490u32.to_be_bytes()),
            tlv(b"utpc", &7u32.to_be_bytes()),
            tlv(b"utkn", &3u32.to_be_bytes()),
            tlv(b"ulbl", &0x00ff_9999u32.to_be_bytes()),
        ]
        .concat(),
    ));
    fs::write(source.join("database V2"), bytes).unwrap();
    let browser = browse(&source, root, |_, _| Ok(())).unwrap();
    let linked = browser.source();
    assert_eq!(
        names(linked),
        [
            row("", "Zulu", 0),
            row("", "Dawn", 1),
            row("Dawn", "Nacre (smart crate)", 1),
            row("Dawn/Pool", "深い", 4),
            row("", "Alpha", 1),
            row("", "Torn (could not be read)", 0),
        ]
    );
    let song = &linked.items[&linked.lists[1].ids[0]].fields;
    for (key, value) in [
        ("Remixer", "Vie"),
        ("Year", "2019"),
        ("TotalTime", "382.5"),
        ("DateAdded", "2020-02-06"),
        ("PlayCount", "7"),
        ("TrackNumber", "3"),
        ("Colour", "Red"),
    ] {
        assert_eq!(song[key], value);
    }
    assert!(!song.contains_key("Genre"));
}

#[test]
fn an_older_history_lists_what_was_played() {
    let temp = scratch();
    let root = temp.path();
    let source = fixture(root);
    let sessions = source.join("History/Sessions");
    fs::create_dir_all(&sessions).unwrap();
    let field = |id: u32, value: &[u8]| {
        [
            &id.to_be_bytes()[..],
            &(value.len() as u32).to_be_bytes(),
            value,
        ]
        .concat()
    };
    let play = |number: u32, path: &str, played: u8| {
        let words: Vec<u8> = format!("{path}\0")
            .encode_utf16()
            .flat_map(u16::to_be_bytes)
            .collect();
        tlv(
            b"oent",
            &tlv(
                b"adat",
                &[
                    field(1, &number.to_be_bytes()),
                    field(2, &words),
                    field(28, &1_536_179_464u32.to_be_bytes()),
                    field(50, &[played]),
                ]
                .concat(),
            ),
        )
    };
    let mut bytes = string(b"vrsn", "1.0/Serato Scratch LIVE Review");
    bytes.extend(play(1, "/Mix/左.wav", 0));
    bytes.extend(play(2, r"Q:\Discs\左.wav", 1));
    bytes.extend(play(3, "/No crate.wav", 0));
    // The first song's record is written again once it has been played.
    bytes.extend(play(1, "/Mix/左.wav", 1));
    fs::write(sessions.join("12.session"), bytes).unwrap();
    fs::write(sessions.join("13.session"), b"torn").unwrap();
    let browser = browse(&source, root, |_, _| Ok(())).unwrap();
    let linked = browser.source();
    let last = linked.lists.last().unwrap();
    assert_eq!(
        names(linked).pop().unwrap(),
        row("History", "2018-09-05", 2)
    );
    assert_eq!(linked.items[&last.ids[0]].fields["Artist"], "Nacre");
    assert_eq!(last.ids[0], linked.lists[1].ids[0]);
    assert_eq!(linked.skipped_refs, 1);
    // The set that could not be read keeps the key it has when it can.
    let key = last.key.clone();
    fs::write(sessions.join("12.session"), b"torn").unwrap();
    let browser = browse(&source, root, |_, _| Ok(())).unwrap();
    assert!(browser.source().unread.covers(&key));
}

/// The tables and columns the reader needs, as Serato 5 declares them.
#[cfg(windows)]
const LIBRARY: &str = r#"
CREATE TABLE space (id INTEGER PRIMARY KEY, name TEXT NOT NULL, UNIQUE(name COLLATE NOCASE));
CREATE TABLE location (id INTEGER PRIMARY KEY, path TEXT, uuid BLOB);
CREATE TABLE connection (location_id INTEGER PRIMARY KEY NOT NULL, database_uri TEXT NOT NULL);
CREATE TABLE asset (id INTEGER PRIMARY KEY AUTOINCREMENT, location_id INTEGER NOT NULL, portable_id TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'audio', format TEXT NOT NULL DEFAULT 'wav', name TEXT NOT NULL DEFAULT '', artist TEXT NOT NULL DEFAULT '', comments TEXT NOT NULL DEFAULT '', remixer TEXT NOT NULL DEFAULT '', year TEXT NOT NULL DEFAULT '', key TEXT NOT NULL DEFAULT '', bpm REAL, length_ms INTEGER, time_added INTEGER NOT NULL DEFAULT 0, dj_play_count INTEGER, rating REAL, color INTEGER);
CREATE TABLE container (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER DEFAULT NULL, name TEXT NOT NULL, type INTEGER DEFAULT 1, list_order INTEGER NOT NULL, space_id INTEGER DEFAULT NULL, UNIQUE(parent_id, name COLLATE NOCASE, type));
CREATE TABLE space_asset (id INTEGER PRIMARY KEY, asset_id INTEGER NOT NULL, space_id INTEGER NOT NULL);
CREATE TABLE location_container (id INTEGER PRIMARY KEY, container_id INTEGER NOT NULL, location_id INTEGER NOT NULL);
CREATE TABLE container_asset (id INTEGER PRIMARY KEY AUTOINCREMENT, asset_id INTEGER NOT NULL, location_container_id INTEGER NOT NULL, space_asset_id INTEGER NOT NULL, list_order INTEGER NOT NULL);
CREATE TABLE smart_crate_rules (container_id INTEGER NOT NULL PRIMARY KEY, version INTEGER NOT NULL, rules TEXT NOT NULL);
CREATE TABLE history_session (id INTEGER PRIMARY KEY AUTOINCREMENT, start_time INTEGER NOT NULL, end_time INTEGER, name TEXT);
CREATE TABLE history_entry (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL, asset_id INTEGER DEFAULT -1, location_id INTEGER, portable_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', start_time INTEGER NOT NULL, played INTEGER NOT NULL DEFAULT 0);
INSERT INTO space VALUES (5,'Serato Library'),(8,'Spotify'),(13,'iTunes');
INSERT INTO location VALUES (1,'',NULL),(2,'',NULL);
INSERT INTO asset (id,location_id,portable_id,name,artist,comments,remixer,year,key,bpm,length_ms,time_added,dj_play_count,rating,color) VALUES
 (1,1,'Short.wav','Dawn','Nacre','Long intro','Vie','2021','A',174.25,301500,1700000000,12,0.8,16751001),
 (2,1,'Long.wav','Dawn','Nacre','','','','Db',174,NULL,0,4,NULL,16777215),
 (3,1,'Offline.wav','Watch','Vie','','','','Dm',175,NULL,0,1,NULL,NULL);
INSERT INTO asset (id,location_id,portable_id,type,format,name) VALUES
 (4,1,'Plug-Ins/x.component','plugin','','Echo'),
 (5,1,'Pop.wav','audio','wav','From iTunes'),
 (6,2,'streaming://spotify/4Bc7Bm','audio','streaming','Flor'),
 (7,2,'Set/Drive.wav','audio','wav','On the drive');
INSERT INTO space_asset VALUES (11,1,5),(22,2,5),(33,3,5),(44,4,5),(55,5,13),(66,6,8),(77,7,5);
INSERT INTO container (id,parent_id,name,type,list_order,space_id) VALUES
 (90,NULL,'root',0,0,NULL),(91,90,'Serato Library root',0,5,5),(92,90,'Spotify root',0,8,8),
 (10,91,'Zulu',1,1,5),(11,10,'Bright',1,1,5),(12,10,'Folder',1,2,5),(13,12,'Inside',1,1,5),
 (14,91,'After',1,2,5),(15,91,'Nacre',1,3,5),(20,92,'A Spotify playlist',18,1,8);
INSERT INTO location_container VALUES (1,11,1),(2,14,1),(3,14,2),(4,15,1),(5,20,2),(6,13,1);
INSERT INTO container_asset (location_container_id,space_asset_id,asset_id,list_order) VALUES
 (1,11,1,2),(1,22,2,1),(1,11,1,0),(1,33,3,3),(2,22,2,2),(3,77,7,1),(3,66,6,3),(4,11,1,1),(5,66,6,1),(6,22,2,1);
INSERT INTO smart_crate_rules VALUES (15,1,'{}');
INSERT INTO history_session (id,start_time,name) VALUES (1,1795000000,'11/18/26'),(2,1795250000,'Warehouse');
INSERT INTO history_entry (session_id,asset_id,location_id,portable_id,name,start_time,played) VALUES
 (1,2,1,'Long.wav','Dawn',1795000300,1),(1,-1,1,'Gone.wav','Removed since',1795000010,1),(1,3,1,'Offline.wav','Watch',1795000400,0),
 (2,1,1,'Short.wav','Dawn',1795250010,1);
"#;

#[cfg(windows)]
#[test]
fn the_current_database_brings_crates_smart_crates_and_history() {
    let temp = scratch();
    let root = temp.path();
    let source = root.join("Dawn % #é.sqlite");
    sqlite::synthetic(&source, LIBRARY);
    fs::write(root.join("Short.wav"), wav(900, &[])).unwrap();
    fs::write(root.join("Long.wav"), wav(1500, &[])).unwrap();
    let bytes = fs::read(&source).unwrap();
    let stamp = fingerprint(&source, root).unwrap();
    let import = prepare(&source, root, |_, _| Ok(())).unwrap();
    let linked = &import.source;
    assert_eq!(linked.stamp, stamp);
    assert_eq!(stamp, fingerprint(&source, root).unwrap());
    assert_eq!(fs::read(&source).unwrap(), bytes);
    assert_eq!(fs::read_dir(root).unwrap().count(), 3);
    assert_eq!(import.audio.len(), 2);
    assert_eq!(
        names(linked),
        [
            row("Zulu", "Bright", 4),
            row("Zulu/Folder", "Inside", 1),
            row("", "After", 3),
            row("", "Nacre (smart crate)", 1),
            row("History", "2026-11-21 Warehouse", 1),
            row("History", "2026-11-18", 2),
        ]
    );
    // No samples, iTunes songs or streaming playlists.
    assert_eq!(linked.items.len(), 6);
    let ids = &linked.lists[0].ids;
    assert_eq!(ids[0], ids[2]);
    assert_ne!(ids[0], ids[1]);
    assert_eq!(ids[0], hex::encode(Sha256::digest(wav(900, &[]))));
    let song = &linked.items[&ids[0]].fields;
    for (key, value) in [
        ("Name", "Dawn"),
        ("Artist", "Nacre"),
        ("Comments", "Long intro"),
        ("Remixer", "Vie"),
        ("Year", "2021"),
        ("Tonality", "A"),
        ("AverageBpm", "174.25"),
        ("TotalTime", "301.5"),
        ("DateAdded", "2023-11-14"),
        ("PlayCount", "12"),
        ("Rating", "4"),
        ("Colour", "Red"),
    ] {
        assert_eq!(song[key], value);
    }
    assert!(!linked.items[&ids[1]].fields.contains_key("Colour"));
    assert!(!linked.items[&ids[3]].issue.is_empty());
    let streamed = &linked.items[&linked.lists[2].ids[2]];
    assert!(streamed.issue.contains("Spotify"));
    assert_eq!(streamed.fields["Name"], "Flor");
    let played = &linked.lists[5].ids;
    assert_eq!(linked.items[&played[0]].fields["Name"], "Removed since");
    assert_eq!(played[1], ids[1]);
}

#[cfg(windows)]
#[test]
fn a_library_that_is_open_or_was_not_closed_is_read_from_a_copy() {
    let temp = scratch();
    let root = temp.path();
    let source = root.join("master.sqlite");
    let writer = sqlite::synthetic(
        &source,
        &format!(
            "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; {LIBRARY} \
             UPDATE container SET name='Renamed' WHERE id=14;"
        ),
    );
    let wal = root.join("master.sqlite-wal");
    let before = (fs::read(&source).unwrap(), fs::read(&wal).unwrap());
    let linked = browse(&source, root, |_, _| Ok(())).unwrap();
    assert_eq!(linked.source().lists[2].name, "Renamed");
    let stamp = fingerprint(&source, root).unwrap();
    assert_eq!(linked.source().stamp, stamp);
    assert_eq!(
        (fs::read(&source).unwrap(), fs::read(&wal).unwrap()),
        before
    );
    drop(writer);
    // Serato closed: the changes are in the database and an empty file may stay.
    fs::write(&wal, b"").unwrap();
    assert_ne!(fingerprint(&source, root).unwrap(), stamp);
    let linked = browse(&source, root, |_, _| Ok(())).unwrap();
    assert_eq!(linked.source().lists[2].name, "Renamed");
}

#[cfg(windows)]
#[test]
fn the_computers_own_database_gives_way_to_the_whole_library() {
    let temp = scratch();
    let root = temp.path();
    let own = root.join("root.sqlite");
    sqlite::synthetic(
        &own,
        "CREATE TABLE asset(id INTEGER,portable_id TEXT);
         CREATE TABLE container(id INTEGER,name TEXT,parent_id INTEGER);
         CREATE TABLE container_asset(container_id INTEGER,asset_id INTEGER,list_order INTEGER);
         INSERT INTO asset VALUES(1,'A.wav');
         INSERT INTO container VALUES(4,'Same',NULL),(9,'Same',NULL);
         INSERT INTO container_asset VALUES(4,1,1),(9,1,1);",
    );
    // Two crates may share a name.
    let linked = browse(&own, root, |_, _| Ok(())).unwrap();
    assert_eq!(names(linked.source()), vec![row("", "Same", 1); 2]);
    let old = fingerprint(&own, root).unwrap();
    sqlite::synthetic(&root.join("master.sqlite"), LIBRARY);
    assert_ne!(fingerprint(&own, root).unwrap(), old);
    let linked = browse(&own, root, |_, _| Ok(())).unwrap();
    assert_eq!(linked.source().file, own);
    assert_eq!(linked.source().lists.len(), 6);
}

#[cfg(windows)]
#[test]
fn broken_or_unknown_databases_fail_without_touching_them() {
    let temp = scratch();
    let root = temp.path();
    for (i, extra) in [
        "UPDATE container SET parent_id=11 WHERE id=10",
        "DROP TABLE container_asset",
        "ALTER TABLE asset RENAME COLUMN portable_id TO place",
    ]
    .iter()
    .enumerate()
    {
        let file = root.join(format!("invalid-{i}.sqlite"));
        sqlite::synthetic(&file, &format!("{LIBRARY}\n{extra};"));
        let original = fs::read(&file).unwrap();
        assert!(prepare(&file, root, |_, _| Ok(())).is_err());
        assert_eq!(fs::read(&file).unwrap(), original);
    }
}

#[cfg(windows)]
#[test]
fn songs_on_two_drives_come_from_both() {
    let temp = scratch();
    let (home, usb) = (temp.path().join("home"), temp.path().join("usb"));
    fs::create_dir_all(usb.join("Set")).unwrap();
    fs::create_dir(&home).unwrap();
    fs::write(home.join("Long.wav"), wav(1500, &[])).unwrap();
    fs::write(usb.join("Set/Drive.wav"), wav(2500, &[])).unwrap();
    // The home library sits inside the Music folder. Its paths do not.
    let library = home.join("Music/_Serato_/Library");
    fs::create_dir_all(&library).unwrap();
    let source = library.join("master.sqlite");
    // Serato mixes both kinds of slash.
    let address = |root: &Path| {
        format!(
            "{}/_Serato_/Library/location.sqlite",
            root.display().to_string().replace('\\', "/")
        )
    };
    sqlite::synthetic(
        &source,
        &format!(
            "{LIBRARY} INSERT INTO connection VALUES (1,'{}'),(2,'{}');",
            address(&home.join("Music")),
            address(&usb)
        ),
    );
    let drives = [home.clone(), usb.clone()];
    let read = || browse_all(&source, &home, true, &[], &drives, |_, _| Ok(())).unwrap();
    let browser = read();
    let linked = browser.source();
    let after = &linked.lists[2].ids;
    let path = |id: &String| Path::new(&linked.items[id].fields["Location"]).to_owned();
    assert_eq!(path(&after[0]), usb.join("Set/Drive.wav"));
    assert_eq!(path(&after[1]), home.join("Long.wav"));
    assert!(linked.items[&after[0]].issue.is_empty());
    // Unplugged, its songs stay in their crates.
    fs::rename(&usb, temp.path().join("away")).unwrap();
    let browser = read();
    let linked = browser.source();
    let row = &linked.items[&linked.lists[2].ids[0]];
    assert_eq!(row.fields["Name"], "On the drive");
    assert!(!row.issue.is_empty());
}

#[test]
fn an_older_crate_split_over_drives_is_joined() {
    let temp = scratch();
    let (home, usb) = (temp.path().join("home"), temp.path().join("usb"));
    fs::create_dir(&home).unwrap();
    fs::create_dir(&usb).unwrap();
    let source = fixture(&home);
    let other = usb.join("_Serato_");
    fs::create_dir_all(other.join("Subcrates")).unwrap();
    fs::write(usb.join("No crate.wav"), wav(77, &[])).unwrap();
    fs::write(
        other.join("Subcrates/Dawn.crate"),
        crate_file(&["No crate.wav"]),
    )
    .unwrap();
    let drives = [home.clone(), usb.clone()];
    let browser = browse_all(&source, &home, true, &[other], &drives, |_, _| Ok(())).unwrap();
    let linked = browser.source();
    let dawn = &linked.lists[1];
    assert_eq!((dawn.name.as_str(), dawn.ids.len()), ("Dawn", 2));
    // The same path on two drives is two songs.
    let found = &linked.items[&dawn.ids[1]];
    assert_eq!(
        Path::new(&found.fields["Location"]),
        usb.join("No crate.wav")
    );
    assert!(found.issue.is_empty());
    assert_eq!(linked.items.len(), 5);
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

/// A home library and a second one on a stand-in drive.
fn two_drives(root: &Path) -> (PathBuf, PathBuf, [PathBuf; 2]) {
    let drives = [root.join("home"), root.join("usb")];
    fs::create_dir(&drives[0]).unwrap();
    let source = fixture(&drives[0]);
    let other = drives[1].join("_Serato_");
    fs::create_dir_all(other.join("Subcrates")).unwrap();
    fs::write(drives[1].join("Usb.wav"), wav(77, &[])).unwrap();
    (source, other, drives)
}

#[test]
fn a_damaged_drive_never_hides_the_home_library() {
    let temp = scratch();
    let (source, other, drives) = two_drives(temp.path());
    let read = |source: &Path, others: &[PathBuf]| {
        browse_all(source, &drives[0], true, others, &drives, |_, _| Ok(()))
    };
    let alone = read(&source, &[]).unwrap();
    let alone = alone.source();
    let mut torn = string(b"vrsn", "2.0/Serato ScratchLive Database");
    torn.extend(tlv(b"otrk", &string(b"pfil", "Usb.wav")));
    torn.extend(b"otrk\0\0");
    fs::write(other.join("database V2"), &torn).unwrap();
    let both = [other.clone()];
    let browser = read(&source, &both).unwrap();
    let linked = browser.source();
    // Nothing of the half-read database is kept, and the drive is named.
    assert_eq!(linked.items.len(), alone.items.len());
    assert_eq!(linked.lists.len(), alone.lists.len() + 1);
    assert!(linked.unread.part && !alone.unread.part);
    let last = linked.lists.last().unwrap();
    assert_eq!(
        last.name,
        format!("Serato on {} (could not be read)", drives[1].display())
    );
    // Its good crates still come over.
    fs::write(other.join("Subcrates/Usb.crate"), crate_file(&["Usb.wav"])).unwrap();
    let browser = read(&source, &both).unwrap();
    assert_eq!(browser.source().lists.len(), alone.lists.len() + 2);
    // Cancel is not mistaken for damage.
    let mut long = string(b"vrsn", "2.0/Serato ScratchLive Database");
    for i in 0..600 {
        long.extend(tlv(b"otrk", &string(b"pfil", &format!("{i}.wav"))));
    }
    fs::write(other.join("database V2"), long).unwrap();
    let mut calls = 0;
    let mut stop_at = |stop: usize| {
        calls = 0;
        browse_all(&source, &drives[0], true, &both, &drives, |_, total| {
            calls += usize::from(total == 0);
            ensure!(calls != stop, "Stop");
            Ok(())
        })
        .is_err()
    };
    assert!((1..=8).all(&mut stop_at));
    // The chosen library's own damage still stops the import.
    fs::write(source.join("database V2"), &torn).unwrap();
    assert!(read(&source, &both).is_err());
}

#[test]
fn a_damaged_crate_stays_marked_when_another_drive_has_its_part() {
    let temp = scratch();
    let (source, other, drives) = two_drives(temp.path());
    fs::write(source.join("Subcrates/Night.crate"), b"torn").unwrap();
    fs::write(source.join("Subcrates/Late.crate"), b"torn").unwrap();
    for name in ["Night", "Late%%Later"] {
        fs::write(
            other.join(format!("Subcrates/{name}.crate")),
            crate_file(&["Usb.wav"]),
        )
        .unwrap();
    }
    let browser = browse_all(&source, &drives[0], true, &[other], &drives, |_, _| Ok(())).unwrap();
    let names = names(browser.source());
    for expected in [
        row("", "Night (could not be read)", 1),
        row("", "Late (could not be read)", 0),
        row("Late", "Later", 1),
    ] {
        assert!(names.contains(&expected), "{names:?}");
    }
    let linked = browser.source();
    for list in &linked.lists {
        let damaged = list.name.ends_with("(could not be read)");
        assert_eq!(linked.unread.covers(&list.key), damaged, "{}", list.name);
    }
}

#[test]
fn an_older_library_in_the_music_folder_counts_paths_from_its_drive() {
    let temp = scratch();
    let (_, other, drives) = two_drives(temp.path());
    let music = drives[0].join("Music");
    fs::create_dir(&music).unwrap();
    fs::rename(drives[0].join("_Serato_"), music.join("_Serato_")).unwrap();
    fs::write(other.join("Subcrates/Usb.crate"), crate_file(&["Usb.wav"])).unwrap();
    // The drive's folder was chosen, so home is the other part.
    let others = [music.join("_Serato_")];
    let browser = browse_all(&other, &drives[1], true, &others, &drives, |_, _| Ok(())).unwrap();
    let linked = browser.source();
    let playable = linked.items.values().filter(|i| i.issue.is_empty());
    assert!(playable.count() >= 3);
    // Without stand-ins it is the drive itself.
    #[cfg(windows)]
    assert_eq!(
        files::drive_of(
            Path::new(r"C:\Users\x\Music\_Serato_\Library\root.sqlite"),
            &[]
        ),
        Some(PathBuf::from("C:\\"))
    );
}

#[cfg(windows)]
#[test]
fn a_late_set_has_the_date_of_that_evening() {
    // 9 pm on Friday 20 November in New York, the tests' own time zone.
    assert_eq!(session_name(1_795_226_400, "11/20/26"), "2026-11-20");
}

#[test]
fn a_macs_leftover_files_are_left_out() {
    let staging = scratch();
    let root = staging.path();
    fs::write(root.join("a.wav"), wav(1024, &[])).unwrap();
    fs::write(root.join("._a.wav"), b"\0\x05\x16\x07\0\x02").unwrap();
    let file = root.join("Local.crate");
    fs::write(
        &file,
        crate_file(&["._a.wav", "a.wav", "Gone/._b.wav", "b.wav"]),
    )
    .unwrap();
    let mut source = browse(&file, root, |_, _| Ok(())).unwrap().split().0;
    let last = source.lists[0].ids[3].clone();
    let first = source.lists[0].ids[1].clone();
    super::super::leftovers::drop_from(&mut source.items, &mut source.lists);
    assert_eq!(source.lists[0].ids, [first, last]);
    assert_eq!(source.items.len(), 2);
}
