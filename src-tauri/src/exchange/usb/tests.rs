use super::*;

fn export(name: &str) -> (tempfile::TempDir, PathBuf) {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("PIONEER/rekordbox").join(name);
    fs::create_dir_all(db.parent().unwrap()).unwrap();
    fs::create_dir(root.path().join("Contents")).unwrap();
    fs::write(root.path().join("Contents/Tune.wav"), b"audio").unwrap();
    (root, db)
}

fn put(row: &mut [u8], at: usize, n: u32) {
    row[at..at + 4].copy_from_slice(&n.to_le_bytes());
}
fn short(s: &str) -> Vec<u8> {
    let mut data = vec![3 + 2 * s.len() as u8];
    data.extend(s.as_bytes());
    data
}
fn track(id: u32, path: &str) -> Vec<u8> {
    let mut row = vec![0; 136];
    put(&mut row, 56, 17425);
    put(&mut row, 68, 33);
    put(&mut row, 72, id);
    put(&mut row, 84, 210);
    put(&mut row, 8, 44100);
    row[82] = 24;
    row[88] = 1;
    for slot in 0..21 {
        let at = 94 + slot * 2;
        let offset = row.len() as u16;
        row[at..at + 2].copy_from_slice(&offset.to_le_bytes());
        row.extend(match slot {
            17 => vec![0x90, 6, 0, 0, 0xf3, 0x97], // 音
            20 => short(path),
            _ => short(""),
        });
    }
    row
}
fn tree(id: u32, parent: u32, folder: bool, name: &str) -> Vec<u8> {
    let mut row = vec![0; 20];
    put(&mut row, 0, parent);
    put(&mut row, 12, id);
    put(&mut row, 16, u32::from(folder));
    row.extend(short(name));
    row
}
fn entry(position: u32, id: u32) -> Vec<u8> {
    [position, id, 9]
        .into_iter()
        .flat_map(u32::to_le_bytes)
        .collect()
}
fn pdb() -> Vec<u8> {
    let mut artist = vec![0; 10];
    put(&mut artist, 4, 33);
    artist[9] = 10;
    artist.extend(short("DJ"));
    let tables = [
        (
            0,
            vec![track(41, "/Contents/Tune.wav"), track(42, "/../escape.wav")],
        ),
        (2, vec![artist]),
        (7, vec![tree(9, 8, false, "Set"), tree(8, 0, true, "Night")]),
        (
            8,
            vec![entry(4, 41), entry(2, 42), entry(1, 41), entry(3, 99)],
        ),
    ];
    let mut bytes = vec![0; 4096];
    put(&mut bytes, 4, 4096);
    put(&mut bytes, 8, tables.len() as u32);
    for (i, (kind, rows)) in tables.into_iter().enumerate() {
        let first = 1 + 2 * i as u32;
        let at = 28 + 16 * i;
        put(&mut bytes, at, kind);
        put(&mut bytes, at + 8, first);
        put(&mut bytes, at + 12, first + 1);
        let mut page = vec![0; 4096];
        put(&mut page, 4, first);
        put(&mut page, 8, kind);
        put(&mut page, 12, first + 1);
        page[27] = 0x64;
        bytes.extend_from_slice(&page);
        put(&mut page, 4, first + 1);
        // Last allocated slot is deleted. Its offset is deliberately invalid.
        put(
            &mut page,
            24,
            0x24000000 | (rows.len() as u32 + 1) | ((rows.len() as u32) << 13),
        );
        put(&mut page, 4092, (1 << rows.len()) - 1);
        let deleted = 4090 - rows.len() * 2;
        page[deleted..deleted + 2].fill(0xff);
        let mut offset = 0;
        for (slot, row) in rows.into_iter().enumerate() {
            let pos = 4090 - slot * 2;
            page[pos..pos + 2].copy_from_slice(&(offset as u16).to_le_bytes());
            page[40 + offset..40 + offset + row.len()].copy_from_slice(&row);
            offset += row.len();
        }
        bytes.extend(page);
    }
    bytes
}

#[test]
fn reads_live_rows_in_tree_and_playlist_order() {
    let (root, db) = export("export.pdb");
    fs::write(&db, pdb()).unwrap();
    let index = read(&db, |_, _| Ok(())).unwrap();
    assert_eq!(index.lists[0].folder, ["Night"]);
    assert_eq!(index.lists[0].ids, ["usb:41", "usb:42", "usb:41"]);
    assert_eq!(index.outline[0].at, 0);
    assert_eq!(index.skipped_refs, 1);
    let f = &index.items["usb:41"].fields;
    assert_eq!(f["Name"], "音");
    assert_eq!(f["Artist"], "DJ");
    assert_eq!(f["AverageBpm"], "174.25");
    assert_eq!(f["TotalTime"], "210");
    assert_eq!(f["SampleRate"], "44100");
    assert_eq!(f["BitsPerSample"], "24");
    assert_eq!(f["Colour"], "Pink");
    assert_eq!(
        Path::new(&f["Location"]),
        root.path().join("Contents/Tune.wav")
    );
    assert!(!index.items["usb:42"].fields.contains_key("Location"));
    assert!(!index.items["usb:42"].issue.is_empty());
    assert_eq!(fs::read(db).unwrap(), pdb());
}

#[test]
fn rejects_cyclic_pages_truncated_strings_and_cancels() {
    let (_root, db) = export("export.pdb");
    let mut bytes = pdb();
    put(&mut bytes, 4096 + 12, 1);
    fs::write(&db, &bytes).unwrap();
    assert!(read(&db, |_, _| Ok(())).is_err());
    let mut bytes = pdb();
    put(&mut bytes, 8192 + 40 + 134, 65535);
    fs::write(&db, bytes).unwrap();
    assert!(read(&db, |_, _| Ok(())).is_err());
    fs::write(&db, pdb()).unwrap();
    assert_eq!(
        read(&db, |_, _| bail!("cancel")).err().unwrap().to_string(),
        "cancel"
    );
}

#[test]
fn protected_onelibrary_reports_alternatives() {
    let (_root, db) = export("exportLibrary.db");
    fs::write(&db, [0xaa; 128]).unwrap();
    let err = read(&db, |_, _| Ok(())).err().unwrap().to_string();
    assert!(err.contains("export.pdb") && err.contains("XML"));
}

#[cfg(windows)]
#[test]
fn reads_plain_onelibrary_without_creating_sidecars() {
    let (_root, db) = export("exportLibrary.db");
    sqlite::synthetic(&db, "
        CREATE TABLE content(content_id INTEGER PRIMARY KEY, title, path, bpmx100, artist_id_artist, length, color_id);
        CREATE TABLE artist(artist_id INTEGER PRIMARY KEY, name);
        CREATE TABLE playlist(playlist_id, playlist_id_parent, attribute, sequenceNo, name);
        CREATE TABLE playlist_content(playlist_id, sequenceNo, content_id);
        INSERT INTO artist VALUES(1,'DJ');
        INSERT INTO content VALUES(4,'Title','/Contents/Tune.wav',17250,1,240000,8);
        INSERT INTO playlist VALUES(3,NULL,1,1,'Night'),(5,3,0,1,'Set');
        INSERT INTO playlist_content VALUES(5,1,4);
    ");
    let before = fs::read(&db).unwrap();
    let index = read(&db, |_, _| Ok(())).unwrap();
    assert_eq!(index.lists[0].folder, ["Night"]);
    assert_eq!(index.lists[0].ids, ["usb:4"]);
    let fields = &index.items["usb:4"].fields;
    assert_eq!(fields["AverageBpm"], "172.5");
    assert_eq!(fields["Colour"], "Purple");
    assert_eq!(fields["Artist"], "DJ");
    assert_eq!(fields["TotalTime"], "240");
    assert_eq!(fs::read(&db).unwrap(), before);
    assert_eq!(fs::read_dir(db.parent().unwrap()).unwrap().count(), 1);
}

#[test]
fn external_paths_never_grant_audio_access() {
    let (root, _) = export("export.pdb");
    let mut library = Library {
        root: root.path().to_owned(),
        ..Default::default()
    };
    for (i, raw) in [
        "//server/share/track.mp3",
        "C:/Contents/Tune.wav",
        "/Contents/../Contents/Tune.wav",
        "/Contents/Tune.wav:stream.wav",
        r"\Contents\Tune.wav",
        "/Contents/Tune.wav\0.mp3",
    ]
    .into_iter()
    .enumerate()
    {
        library.track(i as u32, raw, 0, Fields::new()).unwrap();
        let item = &library.index.items[&format!("usb:{i}")];
        assert!(!item.fields.contains_key("Location"));
        assert!(!item.issue.is_empty());
    }
}

#[test]
fn reads_second_offset_group_and_preserves_empty_folders() {
    let (_root, db) = export("export.pdb");
    let mut bytes = pdb();
    let page = &mut bytes[6 * 4096..7 * 4096];
    let extra = tree(10, 0, true, "Empty");
    page[240..240 + extra.len()].copy_from_slice(&extra);
    put(page, 24, 0x24000000 | 17 | (3 << 13));
    put(page, 4092 - 36, 1);
    page[4090 - 36..4092 - 36].copy_from_slice(&200u16.to_le_bytes());
    fs::write(&db, bytes).unwrap();
    let index = read(&db, |_, _| Ok(())).unwrap();
    assert_eq!(index.folders, 2);
    assert_eq!(index.outline[1].name, "Empty");
    assert_eq!(index.outline[1].at, 1);
}
