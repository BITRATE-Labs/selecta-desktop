use super::*;

const LIBRARY: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Playlists</key><array>
<dict><key>Name</key><string>Set</string><key>Playlist ID</key><integer>6</integer>
<key>Parent Persistent ID</key><string>AAA</string>
<key>Smart Info</key><data>AA==</data>
<key>Playlist Items</key><array>
<dict><key>Track ID</key><integer>2</integer></dict>
<dict><key>Track ID</key><integer>19</integer></dict>
<dict><key>Track ID</key><integer>2</integer></dict>
<dict><key>Track ID</key><integer>8</integer></dict>
</array></dict>
<dict><key>Folder</key><true/><key>Playlist Persistent ID</key><string>AAA</string>
<key>Name</key><string>Crates</string></dict>
</array>
<key>Tracks</key><dict>
<key>2</key><dict><key>Persistent ID</key><string>FACE</string>
<key>Name</key><string>A &amp; B &#x21;</string>
<key>Artist</key><string><![CDATA[Artist <live>]]></string>
<key>Total Time</key><integer>123456</integer><key>BPM</key><integer>174</integer>
<key>Location</key><string>LOCAL_URI</string></dict>
<key>8</key><dict><key>Name</key><string>Cloud</string>
<key>Location</key><string>https://example.com/song.mp3</string></dict>
</dict></dict></plist>"#;

fn fixture(xml: &str) -> Result<tempfile::NamedTempFile> {
    let file = tempfile::NamedTempFile::new()?;
    fs::write(file.path(), xml)?;
    Ok(file)
}

#[test]
fn preserves_order_duplicates_missing_rows_folders_and_metadata() -> Result<()> {
    let path = std::env::temp_dir().join("A + B.mp3");
    let uri = Url::from_file_path(&path)
        .unwrap()
        .to_string()
        .replace("file:///", "file://localhost/");
    let file = fixture(&LIBRARY.replace("LOCAL_URI", &uri))?;
    for prefix in ["itunes", "musicbee"] {
        let index = read(file.path(), prefix, |_, _| Ok(()))?;
        let list = &index.lists[0];
        assert!(list.key.starts_with(&format!("{prefix}:")));
        assert_eq!(list.folder, ["Crates"]);
        assert_eq!(index.outline[0].at, 0);
        assert!(index.outline[0].key.starts_with(&format!("{prefix}:")));
        assert_eq!(index.folders, 1);
        assert_eq!(index.smart, 1);
        assert_eq!(list.ids.len(), 4);
        assert_eq!(list.ids[0], list.ids[2]);
        assert!(list.ids[0].starts_with(&format!("{prefix}:")));
        assert_eq!(index.items.len(), 3);
        let track = &index.items[&list.ids[0]];
        assert_eq!(track.issue, "");
        assert_eq!(track.fields["Name"], "A & B !");
        assert_eq!(track.fields["Artist"], "Artist <live>");
        assert_eq!(track.fields["AverageBpm"], "174");
        assert_eq!(track.fields["TotalTime"], "123.456");
        assert_eq!(Path::new(&track.fields["Location"]), path);
        for i in [1, 3] {
            let row = &index.items[&list.ids[i]];
            assert!(!row.issue.is_empty());
            assert!(!row.fields.contains_key("Location"));
        }
    }
    Ok(())
}

#[test]
fn rejects_incomplete_wrong_or_ambiguous_exports_and_honors_cancel() -> Result<()> {
    for xml in [
        "<plist><dict></dict></plist>",
        &LIBRARY[..LIBRARY.len() - 8],
        &LIBRARY.replace("<key>8</key>", "<key>2</key>"),
        &format!("{LIBRARY}<plist/>"),
    ] {
        let file = fixture(xml)?;
        assert!(read(file.path(), "itunes", |_, _| Ok(())).is_err());
    }
    let file = fixture(LIBRARY)?;
    assert!(read(file.path(), "itunes", |_, _| bail!("cancel")).is_err());
    Ok(())
}

#[test]
fn musicbee_plain_paths_protection_and_nested_empty_folders() -> Result<()> {
    let path = std::env::temp_dir().join("A + B.mp3");
    let xml = format!(
        r#"<plist><dict>
        <key>Major Version</key><integer>1</integer>
        <key>Tracks</key><dict>
            <key>7</key><dict><key>Track ID</key><integer>7</integer>
                <key>Location</key><string>{0}</string></dict>
            <key>8</key><dict><key>Location</key><string>{0}</string>
                <key>Protected</key><true/></dict>
        </dict><key>Playlists</key><array>
            <dict><key>Name</key><string>First</string><key>Playlist Items</key><array/></dict>
            <dict><key>Name</key><string>Empty</string><key>Folder</key><true/>
                <key>Parent Persistent ID</key><string>ROOT</string></dict>
            <dict><key>Name</key><string>Root</string><key>Folder</key><true/>
                <key>Playlist Persistent ID</key><string>ROOT</string></dict>
        </array></dict></plist>"#,
        quick_xml::escape::escape(path.to_string_lossy())
    );
    let file = fixture(&xml)?;
    let index = read(file.path(), "musicbee", |_, _| Ok(()))?;
    assert_eq!(
        index.items["musicbee:track:7"].fields["Location"],
        path.to_string_lossy()
    );
    assert!(!index.items["musicbee:track:8"].issue.is_empty());
    assert_eq!(index.lists[0].name, "First");
    assert_eq!(index.outline[0].name, "Root");
    assert_eq!(index.outline[1].name, "Empty");
    assert_eq!(index.outline[1].depth, 1);
    assert_eq!(index.outline[1].at, 1);
    let cyclic = fixture(&xml.replace(
        "<key>Playlist Persistent ID</key>",
        "<key>Parent Persistent ID</key><string>ROOT</string><key>Playlist Persistent ID</key>",
    ))?;
    assert!(read(cyclic.path(), "musicbee", |_, _| Ok(())).is_err());
    Ok(())
}

#[test]
fn a_song_that_is_only_streamed_has_no_file() -> Result<()> {
    let song = |fields: &str| -> Result<String> {
        let xml = format!(
            "<plist><dict><key>Tracks</key><dict><key>1</key><dict>\
            <key>Kind</key><string>AAC audio file</string>{fields}\
            </dict></dict></dict></plist>"
        );
        let index = read(fixture(&xml)?.path(), "itunes", |_, _| Ok(()))?;
        let item = &index.items["itunes:track:1"];
        assert!(!item.issue.is_empty() && !item.fields.contains_key("Location"));
        Ok(item.fields["Kind"].clone())
    };
    let remote = "<key>Track Type</key><string>Remote</string>";
    let apple = format!("{remote}<key>Apple Music</key><true/>");
    let radio = "<key>Location</key><string>https://example.com/live</string>";
    for streamed in [&apple, radio] {
        assert_eq!(song(streamed)?, "Streaming");
    }
    // Bought or uploaded: a file that another computer may have.
    assert_eq!(song(remote)?, "AAC audio file");
    Ok(())
}
