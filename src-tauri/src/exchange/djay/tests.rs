use super::*;

#[test]
fn csv_preserves_order_quotes_repeats_and_offline_entries() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("Late set.csv");
    let local = "\"A, \"\"Mix\"\"\",One,LP,3:05,172,8A,file:///D:%5Csets%5CA%20Mix.mp3\r\n";
    fs::write(
        &path,
        format!(
            "\u{feff}Title,Artist,Album,Time,BPM,Key,URL\r\n{local}B,Two,,4:00,140,2B,spotify:track:123\r\n{local}"
        ),
    )?;
    let index = read(&path, |_, _| Ok(()))?;
    let list = &index.lists[0];
    assert_eq!(list.name, "Late set");
    assert_eq!(list.ids.len(), 3);
    assert_eq!(list.ids[0], list.ids[2]);
    let song = &index.items[&list.ids[0]];
    assert_eq!(song.fields["Name"], "A, \"Mix\"");
    assert_eq!(song.fields["TotalTime"], "185");
    assert_eq!(song.fields["Location"], r"D:\sets\A Mix.mp3");
    assert!(!index.items[&list.ids[1]].issue.is_empty());
    assert!(read(&path, |_, _| bail!("cancelled")).is_err());
    fs::write(&path, "Title,Artist,URL\n\"unterminated")?;
    assert!(read(&path, |_, _| Ok(())).is_err());
    Ok(())
}

fn record(class: &str, body: &[u8]) -> String {
    let mut data = b"TSAF\x03\0\x03\0".to_vec();
    data.resize(20, 0);
    data.extend_from_slice(b"\x2b\x08");
    data.extend_from_slice(class.as_bytes());
    data.push(0);
    data.extend_from_slice(body);
    data.push(0);
    hex::encode(data)
}

#[test]
fn native_reads_playlist_occurrences_and_local_uris_without_writes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("MediaLibrary.db");
    let mut sql = "CREATE TABLE database2(collection TEXT,key TEXT,data BLOB);".to_owned();
    for (collection,key,blob) in [
        ("mediaItemTitleIDs","a",record("ADCMediaItemTitleID",b"\x08First\0\x08title\0")),
        ("localMediaItemLocations","a",record("ADCMediaItemLocation",b"\x08file:///D:/one.mp3\0\x08sourceURIs\0")),
        ("mediaItemPlaylistItems","x",record("ADCMediaItemPlaylistItem",b"\x08a\0\x08mediaItemUUID\0")),
        ("mediaItemPlaylists",ROOT,record("ADCMediaItemPlaylist",b"\x0b\x02\0\0\0\x08f\0\x08s\0\x08childUUIDs\0\x2d\x08type\0")),
        ("mediaItemPlaylists","f",record("ADCMediaItemPlaylist",b"\x0b\x01\0\0\0\x08p\0\x08childUUIDs\0\x08Gigs\0\x08name\0\x2d\x08type\0")),
        ("mediaItemPlaylists","s",record("ADCMediaItemPlaylist",b"\x0f\x02\x08type\0")),
        // 20 header bytes, class tag + string with terminator, then aligned array count.
        ("mediaItemPlaylists","p",record("ADCMediaItemPlaylist",b"\x0b\x03\0\0\0\x08x\0\x08missing\0\x05\x01\x08itemUUIDs\0\x08Night\0\x08name\0\x2e\x08type\0")),
    ] {
        sql.push_str(&format!("INSERT INTO database2 VALUES ('{collection}','{key}',X'{blob}');"));
    }
    sqlite::synthetic(&path, &sql);
    let before = fs::read(&path)?;
    let index = read(&path, |_, _| Ok(()))?;
    assert_eq!(index.lists[0].ids, ["djay:a", "djay:a"]);
    assert_eq!(index.lists[0].name, "Night");
    assert_eq!(index.lists[0].folder, ["Gigs"]);
    assert_eq!(index.outline[0].name, "Gigs");
    assert_eq!(index.smart, 1);
    assert_eq!(index.skipped_refs, 1);
    assert_eq!(index.items["djay:a"].fields["Location"], r"D:\one.mp3");
    assert_eq!(index.items["djay:a"].fields["Name"], "First");
    assert_eq!(fs::read(&path)?, before);
    Ok(())
}

#[test]
fn rejects_bad_archives_and_nonlocal_paths() {
    for body in [
        &b"\x0b\xff\xff\xff\xff"[..],
        b"\x05\xfe",
        b"\x30\x00",
        b"\x21\x08broken\0\x02",
    ] {
        let data = hex::decode(record("ADCMediaItemPlaylist", body)).unwrap();
        assert!(tsaf::parse(&data).is_err());
    }
    for uri in [
        "file://server/share/track.mp3",
        r"\\server\share\track.mp3",
        "https://example.org/track.mp3",
        "track.mp3",
        "file:///C:/test.exe",
    ] {
        assert!(location(uri).is_none(), "{uri}");
    }
}

#[test]
fn reads_numbered_cues_and_saved_loops() -> Result<()> {
    let data=hex::decode(record("ADCMediaItemUserData", b"\x2b\x08ADCCuePoint\0\x0f\x0a\x08time\0\x2d\x08number\0\x08Drop\0\x08comment\0\0\x08cuePoints\0\x2b\x08ADCLoopRegion\0\x0f\x14\x08startTime\0\x0f\x18\x08endTime\0\0\x08loopRegions\0"))?;
    let mut song = Exported::default();
    user_data(&mut song, &tsaf::parse(&data)?);
    assert_eq!(song.cues.len(), 2);
    assert_eq!(song.cues[0].name, "Drop");
    assert_eq!(song.cues[0].slot, Some(0));
    assert_eq!(song.cues[0].at, (10. * HZ) as u64);
    assert_eq!(song.cues[1].end, Some((24. * HZ) as u64));
    Ok(())
}
