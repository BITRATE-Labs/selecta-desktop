use super::*;

fn fixture(extra: &str) -> Result<(tempfile::TempDir, PathBuf)> {
    let temp = tempfile::tempdir()?;
    let db = temp.path().join("Engine Library/Database2/m.db");
    fs::create_dir_all(db.parent().unwrap())?;
    sqlite::synthetic(&db, &format!("
        CREATE TABLE Information(uuid TEXT);
        INSERT INTO Information VALUES ('library');
        CREATE TABLE Track(id INTEGER PRIMARY KEY, path TEXT, title TEXT, artist TEXT,
            bpm INTEGER, bpmAnalyzed REAL, key INTEGER, length INTEGER, streamingSource TEXT);
        INSERT INTO Track VALUES
            (1,'../Music/test.mp3','One','Artist',120,121.5,1,218,NULL),
            (2,'Music/other.wav','Two',NULL,174,0,NULL,NULL,''),
            (3,'../Music/cache.mp3','Stream',NULL,NULL,NULL,NULL,NULL,'provider'),
            (4,'//server/file.wav','Share',NULL,NULL,NULL,NULL,NULL,NULL);
        CREATE TABLE Playlist(id INTEGER PRIMARY KEY, title TEXT, parentListId INTEGER, nextListId INTEGER);
        CREATE TABLE PlaylistEntity(id INTEGER PRIMARY KEY, listId INTEGER, trackId INTEGER,
            databaseUuid TEXT, nextEntityId INTEGER);
        {extra}"));
    Ok((temp, db))
}

#[test]
fn reads_ordered_nested_lists_and_local_metadata() -> Result<()> {
    let (temp, db) = fixture(
        "
        INSERT INTO Playlist VALUES (2,'Child',9,0),(5,'Empty',0,0),(9,'Parent',0,5);
        INSERT INTO PlaylistEntity VALUES (5,2,1,'library',0),(6,2,99,'library',5),
            (7,2,2,'library',6),(8,9,1,'foreign',0),(9,9,2,'library',8);
        CREATE TABLE Smartlist(listUuid TEXT);
        INSERT INTO Smartlist VALUES ('smart');",
    )?;
    let original = fs::read(&db)?;
    let index = read(&db, |_, _| Ok(()))?;
    assert_eq!(fs::read(&db)?, original);
    assert_eq!(
        index
            .lists
            .iter()
            .map(|l| l.name.as_str())
            .collect::<Vec<_>>(),
        ["Parent", "Child", "Empty"]
    );
    assert_eq!(index.lists[0].ids, ["engine:2"]);
    assert_eq!(index.lists[1].folder, ["Parent"]);
    assert_eq!(index.lists[1].ids, ["engine:2", "engine:1"]);
    assert!(index.lists[2].ids.is_empty());
    assert_eq!(index.outline[0].at, 1);
    assert_eq!(index.skipped_refs, 2);
    assert_eq!(index.smart, 1);
    let fields = &index.items["engine:1"].fields;
    assert_eq!(fields["Name"], "One");
    assert_eq!(fields["Artist"], "Artist");
    assert_eq!(fields["Tonality"], "Am");
    assert_eq!(fields["AverageBpm"], "121.5");
    assert_eq!(fields["TotalTime"], "218");
    assert_eq!(
        Path::new(&fields["Location"]),
        temp.path().join("Music/test.mp3")
    );
    assert_eq!(index.items["engine:2"].fields["AverageBpm"], "174");
    for id in ["engine:3", "engine:4"] {
        assert!(!index.items[id].issue.is_empty());
        assert!(!index.items[id].fields.contains_key("Location"));
    }
    Ok(())
}

#[test]
fn matches_exported_origin_and_checks_sizes_without_opening_audio() -> Result<()> {
    let (temp, db) = fixture(
        "
        ALTER TABLE Track ADD COLUMN originDatabaseUuid TEXT;
        ALTER TABLE Track ADD COLUMN originTrackId INTEGER;
        ALTER TABLE Track ADD COLUMN fileBytes INTEGER;
        UPDATE Track SET originDatabaseUuid='Source',originTrackId=2,fileBytes=4 WHERE id=1;
        UPDATE Track SET fileBytes=99 WHERE id=2;
        INSERT INTO Playlist VALUES (1,'Export',0,0);
        INSERT INTO PlaylistEntity VALUES (1,1,2,'source',2),(2,1,2,'library',0);",
    )?;
    for dir in ["Music", "Engine Library/Music"] {
        fs::create_dir_all(temp.path().join(dir))?;
    }
    fs::write(temp.path().join("Music/test.mp3"), b"test")?;
    fs::write(temp.path().join("Engine Library/Music/other.wav"), b"test")?;
    let index = read(&db, |_, _| Ok(()))?;
    assert_eq!(index.lists[0].ids, ["engine:1", "engine:2"]);
    assert!(index.items["engine:1"].issue.is_empty());
    assert!(index.items["engine:2"].issue.contains("size"));
    Ok(())
}

#[test]
fn rejects_cycles_views_and_cancellation() -> Result<()> {
    for sql in [
        "INSERT INTO Playlist VALUES (1,'Cycle',1,0);",
        "INSERT INTO Playlist VALUES (1,'Cycle',0,1);",
        "INSERT INTO Playlist VALUES (1,'A',0,0); INSERT INTO PlaylistEntity VALUES (2,1,1,'library',2);",
        "ALTER TABLE Track RENAME TO Original; CREATE VIEW Track AS SELECT * FROM Original;",
    ] {
        let (_temp, db) = fixture(sql)?;
        assert!(read(&db, |_, _| Ok(())).is_err(), "{sql}");
    }
    let (_temp, db) = fixture("")?;
    assert!(read(&db, |_, _| bail!("cancelled")).is_err());
    Ok(())
}
