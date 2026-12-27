use super::sqlite::Db;
use super::*;

// SongPath can omit the drive letter. Medias.DriveLetter has appeared
// both as an ASCII code and as a zero-based drive index.
fn location(path: &str, drive: &str) -> Option<String> {
    let path = if path.starts_with(":\\") || path.starts_with(":/") {
        let letter = match drive.parse::<u8>().ok()? {
            n @ 65..=90 => n,
            n @ 0..=25 => b'A' + n,
            _ => return None,
        };
        format!("{}{path}", char::from(letter))
    } else {
        path.to_owned()
    };
    snapshot::safe_audio(Path::new(&path)).then_some(path)
}

struct Playlist {
    name: String,
    parent: i64,
    auto: bool,
    ids: Vec<String>,
}

fn append(
    index: &mut snapshot::Index,
    nodes: &mut BTreeMap<i64, Playlist>,
    children: &HashMap<i64, Vec<i64>>,
    parent: i64,
    folder: &mut Vec<String>,
) -> Result<()> {
    let Some(entries) = children.get(&parent) else {
        return Ok(());
    };
    ensure!(
        folder.len() <= 32,
        "MediaMonkey playlist nesting is too deep"
    );
    for id in entries {
        let node = nodes
            .remove(id)
            .context("Invalid MediaMonkey playlist tree")?;
        if node.auto {
            index.smart += 1;
        } else {
            index.lists.push(List {
                key: format!("mediamonkey:list:{id}"),
                name: node.name.clone(),
                folder: folder.clone(),
                ids: node.ids,
                ..Default::default()
            });
        }
        if children.contains_key(id) {
            index.outline.push(Folder {
                key: format!("mediamonkey:folder:{id}"),
                name: node.name.clone(),
                depth: folder.len(),
                at: index.lists.len(),
            });
            folder.push(node.name);
            append(index, nodes, children, *id, folder)?;
            folder.pop();
        }
    }
    Ok(())
}

pub fn read(
    path: &Path,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<snapshot::Index> {
    progress(0, 0)?;
    let db = Db::open(path)?;
    let mut index = snapshot::Index::default();
    // Check for physical tables. The queries require the core columns
    // case-insensitively, since field capitalization varies across versions.
    let columns = db.columns("Songs", &[])?;
    for table in ["Medias", "Playlists", "PlaylistSongs"] {
        db.columns(table, &[])?;
    }
    let tags = [
        ("Album", "Album"),
        ("AlbumArtist", "AlbumArtist"),
        ("TrackNumber", "TrackNumber"),
        ("Genre", "Genre"),
        ("Year", "Year"),
        ("BPM", "AverageBpm"),
        ("InitialKey", "Tonality"),
        ("SongLength", "TotalTime"),
        ("FileLength", "Size"),
        ("PlayCounter", "PlayCount"),
        ("Comment", "Comments"),
        ("Rating", "Rating"),
        ("Composer", "Composer"),
    ];
    let select = tags
        .iter()
        .map(|(src, _)| {
            if columns.iter().any(|c| c.eq_ignore_ascii_case(src)) {
                format!("s.{src}")
            } else {
                "NULL".into()
            }
        })
        .collect::<Vec<_>>()
        .join(",");
    db.rows(
        &format!(
            "SELECT s.ID,s.SongPath,m.DriveLetter,s.SongTitle,s.Artist,{select}
        FROM Songs s NOT INDEXED LEFT JOIN Medias m ON m.IDMedia=s.IDMedia"
        ),
        |row| {
            ensure!(index.items.len() < 500_000, "Too many MediaMonkey tracks");
            if index.items.len().is_multiple_of(256) {
                progress(0, 0)?;
            }
            let key = format!("mediamonkey:{}", row[0].parse::<i64>()?);
            let mut item = Exported::default();
            if let Some(path) = location(&row[1], &row[2]) {
                item.fields.insert("Location".into(), path);
            } else {
                item.issue = "MediaMonkey has no supported local path for this track.".into();
            }
            for (dest, v) in [("Name", &row[3]), ("Artist", &row[4])]
                .into_iter()
                .chain(tags.iter().map(|(_, dest)| *dest).zip(&row[5..]))
            {
                if v.is_empty() {
                    continue;
                }
                let value = match dest {
                    "TotalTime" => match v.parse::<u64>() {
                        Ok(n) if n > 0 => (n as f64 / 1000.).to_string(),
                        _ => continue,
                    },
                    "Rating" => match v.parse::<u8>() {
                        Ok(n) if n <= 100 => (n as f64 / 20.).to_string(),
                        _ => continue,
                    },
                    "Size" | "Year" | "AverageBpm" if !v.parse::<u64>().is_ok_and(|n| n > 0) => {
                        continue;
                    }
                    _ => v.clone(),
                };
                item.fields.insert(dest.into(), value);
            }
            ensure!(
                index.items.insert(key, item).is_none(),
                "Duplicate MediaMonkey song ID"
            );
            Ok(())
        },
    )?;
    let mut nodes = BTreeMap::new();
    db.rows("SELECT IDPlaylist,PlaylistName,coalesce(ParentPlaylist,0),coalesce(IsAutoPlaylist,0) FROM Playlists NOT INDEXED",|row|{
        ensure!(nodes.len()<32768,"Too many MediaMonkey playlists");
        if nodes.len().is_multiple_of(256){progress(0,0)?;}
        let id=row[0].parse::<i64>()?;
        let node=Playlist{name:row[1].clone(),parent:row[2].parse::<i64>()?.max(0),auto:row[3]!="0",ids:Vec::new()};
        ensure!(id>0 && nodes.insert(id,node).is_none(),"Invalid MediaMonkey playlist ID");
        Ok(())
    })?;
    let mut refs = 0usize;
    db.rows("SELECT IDPlaylist,IDSong FROM PlaylistSongs NOT INDEXED ORDER BY IDPlaylist,SongOrder,IDPlaylistSong",|row|{
        refs+=1;
        ensure!(refs<=2_000_000,"Too many MediaMonkey playlist entries");
        if refs.is_multiple_of(512){progress(0,0)?;}
        let Some(node)=nodes.get_mut(&row[0].parse::<i64>()?) else{index.skipped_refs+=1;return Ok(())};
        if node.auto{return Ok(())}
        let key=format!("mediamonkey:{}",row[1].parse::<i64>()?);
        if !index.items.contains_key(&key){
            ensure!(index.items.len()<500_000,"Too many MediaMonkey tracks");
            index.items.insert(key.clone(),Exported{issue:"Track missing from MediaMonkey.".into(),..Default::default()});
        }
        node.ids.push(key);
        Ok(())
    })?;
    let mut children = HashMap::<i64, Vec<i64>>::new();
    for (&id, node) in &nodes {
        let parent = if nodes.contains_key(&node.parent) {
            node.parent
        } else {
            0
        };
        children.entry(parent).or_default().push(id);
    }
    append(&mut index, &mut nodes, &children, 0, &mut Vec::new())?;
    ensure!(nodes.is_empty(), "Cyclic MediaMonkey playlist tree");
    index.folders = index.outline.len();
    Ok(index)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_mapping_never_guesses_remote_or_relative_paths() {
        assert_eq!(
            location(r":\audio.mp3", "2").as_deref(),
            Some(r"C:\audio.mp3")
        );
        for path in [
            r"\\host\audio.mp3",
            r"..\audio.mp3",
            "https://host/audio.mp3",
            r"C:\a\..\audio.mp3",
        ] {
            assert!(location(path, "67").is_none());
        }
        assert!(location(r":\audio.mp3", "-1").is_none());
    }

    #[test]
    fn drive_paths_nested_lists_and_unknown_tracks() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("MM5.DB");
        sqlite::synthetic(
            &path,
            r"
            CREATE TABLE Songs(ID INTEGER PRIMARY KEY,SongPath,IDMedia,SongTitle,Artist,BPM,InitialKey,SongLength);
            INSERT INTO Songs VALUES(1,':\Media\a.mp3',7,'One','Artist',172,'Ab',12500),(2,':\Missing.mp3',8,'Two',NULL,NULL,NULL,-1),(3,'D:\Music\b.mp3',NULL,'Three',NULL,NULL,NULL,NULL);
            CREATE TABLE Medias(IDMedia INTEGER PRIMARY KEY,DriveLetter);
            INSERT INTO Medias VALUES(7,67);
            CREATE TABLE Playlists(IDPlaylist,PlaylistName,ParentPlaylist,IsAutoPlaylist);
            INSERT INTO Playlists VALUES(4,'Set',5,0),(5,'Parent',0,0),(6,'Dynamic',0,1);
            CREATE TABLE PlaylistSongs(IDPlaylistSong,IDPlaylist,IDSong,SongOrder);
            INSERT INTO PlaylistSongs VALUES(1,4,1,2),(2,4,2,1),(3,4,1,0),(4,4,99,3),(5,6,3,0);
        ",
        );
        let original = fs::read(&path)?;
        let index = read(&path, |_, _| Ok(()))?;
        assert_eq!(fs::read(&path)?, original);
        assert_eq!(index.smart, 1);
        assert_eq!(index.folders, 1);
        assert_eq!(index.outline[0].name, "Parent");
        assert_eq!(index.outline[0].at, 1);
        assert_eq!(index.lists.len(), 2);
        let list = index.lists.iter().find(|l| l.name == "Set").unwrap();
        assert_eq!(list.folder, ["Parent"]);
        assert_eq!(
            list.ids,
            [
                "mediamonkey:1",
                "mediamonkey:2",
                "mediamonkey:1",
                "mediamonkey:99"
            ]
        );
        let one = &index.items["mediamonkey:1"].fields;
        assert_eq!(one["Location"], r"C:\Media\a.mp3");
        assert_eq!(one["TotalTime"], "12.5");
        assert_eq!(one["Tonality"], "Ab");
        assert_eq!(
            index.items["mediamonkey:3"].fields["Location"],
            r"D:\Music\b.mp3"
        );
        for key in ["mediamonkey:2", "mediamonkey:99"] {
            assert!(!index.items[key].issue.is_empty());
            assert!(!index.items[key].fields.contains_key("Location"));
        }
        Ok(())
    }
}
