use super::sqlite::Db;
use super::*;

// Mixxx stores both positions and lengths in interleaved stereo samples,
// including for mono audio. The samplerate belongs to the source file.
fn cue(row: &[String], rate: f64) -> Option<Cue> {
    let kind = match row[2].as_str() {
        "1" => "cue",
        "2" => "load",
        "4" => "loop",
        "6" => "fade in",
        "7" => "fade out",
        _ => return None,
    };
    let position = row[3].parse::<f64>().ok()?;
    let convert = |samples: f64| {
        let seconds = samples / (rate * 2.);
        (0.0..=86400.)
            .contains(&seconds)
            .then(|| (seconds * HZ).round() as u64)
    };
    let at = convert(position)?;
    let end = if kind == "loop" {
        Some(convert(position + row[4].parse::<f64>().ok()?).filter(|n| *n > at)?)
    } else {
        None
    };
    Some(Cue {
        key: format!("mixxx-cue-{}", row[0].parse::<i64>().ok()?),
        name: row[6].clone(),
        at,
        end,
        slot: row[5]
            .parse::<usize>()
            .ok()
            .filter(|n| *n < 8 && matches!(kind, "cue" | "loop")),
        kind: kind.into(),
        art: None,
        ..Default::default()
    })
}

pub fn read(
    path: &Path,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<snapshot::Index> {
    progress(0, 0)?;
    let db = Db::open(path)?;
    let mut index = snapshot::Index::default();
    let columns = db.columns(
        "library",
        &[
            "id",
            "location",
            "title",
            "artist",
            "samplerate",
            "mixxx_deleted",
        ],
    )?;
    db.columns(
        "track_locations",
        &["id", "location", "fs_deleted", "filesize"],
    )?;
    db.columns(
        "cues",
        &[
            "id", "track_id", "type", "position", "length", "hotcue", "label",
        ],
    )?;
    db.columns("Playlists", &["id", "name", "position", "hidden"])?;
    db.columns(
        "PlaylistTracks",
        &["id", "playlist_id", "track_id", "position"],
    )?;
    db.columns("crates", &["id", "name"])?;
    db.columns("crate_tracks", &["crate_id", "track_id"])?;
    let tags = [
        ("title", "Name"),
        ("artist", "Artist"),
        ("album", "Album"),
        ("year", "Year"),
        ("genre", "Genre"),
        ("tracknumber", "TrackNumber"),
        ("comment", "Comments"),
        ("duration", "TotalTime"),
        ("bitrate", "BitRate"),
        ("bpm", "AverageBpm"),
        ("key", "Tonality"),
        ("rating", "Rating"),
        ("timesplayed", "PlayCount"),
        ("composer", "Composer"),
        ("grouping", "Grouping"),
        ("album_artist", "AlbumArtist"),
        ("samplerate", "SampleRate"),
        ("color", "Colour"),
    ];
    let select = tags
        .iter()
        .map(|(src, _)| {
            if columns.contains(*src) {
                format!("l.{src}")
            } else {
                "NULL".into()
            }
        })
        .collect::<Vec<_>>()
        .join(",");
    db.rows(
        &format!(
            "SELECT l.id,t.location,t.fs_deleted,t.filesize,{select}
        FROM library l NOT INDEXED LEFT JOIN track_locations t ON t.id=l.location
        WHERE coalesce(l.mixxx_deleted,0)=0"
        ),
        |row| {
            ensure!(index.items.len() < 500_000, "Too many Mixxx tracks");
            if index.items.len().is_multiple_of(256) {
                progress(0, 0)?;
            }
            let key = format!("mixxx:{}", row[0].parse::<i64>()?);
            let mut item = Exported::default();
            for ((_, dest), v) in tags.iter().zip(&row[4..]) {
                let value = match *dest {
                    "Colour" => color(v),
                    _ => (!v.is_empty()).then(|| v.clone()),
                };
                if let Some(value) = value {
                    item.fields.insert((*dest).into(), value);
                }
            }
            if row[3].parse::<u64>().is_ok_and(|n| n > 0) {
                item.fields.insert("Size".into(), row[3].clone());
            }
            if matches!(row[2].as_str(), "" | "0") && snapshot::safe_audio(Path::new(&row[1])) {
                item.fields.insert("Location".into(), row[1].clone());
            } else {
                item.issue = "Mixxx has no available local file for this track.".into();
            }
            ensure!(
                index.items.insert(key, item).is_none(),
                "Duplicate Mixxx track"
            );
            Ok(())
        },
    )?;
    let mut refs = 0usize;
    let mut tick = || {
        refs += 1;
        ensure!(refs <= 2_000_000, "Too many Mixxx references");
        if refs.is_multiple_of(512) {
            progress(0, 0)?;
        }
        Ok(())
    };
    db.rows(
        "SELECT id,track_id,type,position,length,hotcue,label FROM cues NOT INDEXED ORDER BY id",
        |row| {
            tick()?;
            if let Some(item) = index
                .items
                .get_mut(&format!("mixxx:{}", row[1].parse::<i64>()?))
                && let Some(rate) = number(&item.fields, "SampleRate").filter(|r| *r > 0.)
                && let Some(point) = cue(row, rate)
            {
                ensure!(item.cues.len() < 4096, "Too many Mixxx cues on a track");
                item.cues.push(point);
            }
            Ok(())
        },
    )?;
    // Crates are unordered sets. Track ID gives them a repeatable order.
    for (kind, lists, members) in [
        (
            "playlist",
            "SELECT id,name FROM Playlists NOT INDEXED WHERE hidden=0 ORDER BY position,id",
            "SELECT playlist_id,track_id FROM PlaylistTracks NOT INDEXED ORDER BY playlist_id,position,id",
        ),
        (
            "crate",
            "SELECT id,name FROM crates NOT INDEXED ORDER BY id",
            "SELECT crate_id,track_id FROM crate_tracks NOT INDEXED ORDER BY crate_id,track_id",
        ),
    ] {
        let mut offsets = HashMap::new();
        db.rows(lists, |row| {
            tick()?;
            ensure!(index.lists.len() < 32768, "Too many Mixxx playlists");
            let id = row[0].parse::<i64>()?;
            ensure!(
                offsets.insert(id, index.lists.len()).is_none(),
                "Duplicate Mixxx list"
            );
            index.lists.push(List {
                key: format!("mixxx:{kind}:{id}"),
                name: row[1].clone(),
                ..Default::default()
            });
            Ok(())
        })?;
        db.rows(members, |row| {
            tick()?;
            let Some(&offset) = offsets.get(&row[0].parse::<i64>()?) else {
                return Ok(());
            };
            let key = format!("mixxx:{}", row[1].parse::<i64>()?);
            if !index.items.contains_key(&key) {
                ensure!(index.items.len() < 500_000, "Too many Mixxx tracks");
                index.items.insert(
                    key.clone(),
                    Exported {
                        issue: "Track hidden or missing in Mixxx.".into(),
                        ..Default::default()
                    },
                );
            }
            index.lists[offset].ids.push(key);
            Ok(())
        })?;
    }
    Ok(index)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_loop_lengths_and_out_of_range_hotcues() {
        let mut row = ["1", "1", "4", "96000", "0", "9", ""].map(String::from);
        assert!(cue(&row, 48000.).is_none());
        row[2] = "1".into();
        let point = cue(&row, 48000.).unwrap();
        assert_eq!(point.at, HZ as u64);
        assert_eq!(point.slot, None);
    }

    #[test]
    fn saved_playlists_crates_and_stereo_cues() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("mixxxdb.sqlite");
        sqlite::synthetic(
            &path,
            r"
            CREATE TABLE library(id INTEGER PRIMARY KEY,location,title,artist,samplerate,bpm,duration,key,mixxx_deleted,color);
            INSERT INTO library VALUES(1,8,'Test','DJ',44100,174,22,'Am',0,16746547),(2,9,'Lost','DJ',48000,NULL,NULL,NULL,0,NULL),(3,10,'Hidden',NULL,NULL,NULL,NULL,NULL,1,NULL);
            CREATE TABLE track_locations(id INTEGER PRIMARY KEY,location,fs_deleted,filesize);
            INSERT INTO track_locations VALUES(8,'C:/Test.mp3',0,123),(9,'C:/Gone.mp3',1,321);
            CREATE TABLE cues(id,track_id,type,position,length,hotcue,label);
            INSERT INTO cues VALUES(1,1,2,88200,0,-1,'Start'),(2,1,4,176400,44100,3,'Loop'),(3,1,1,-1,0,0,'Invalid');
            CREATE TABLE Playlists(id,name,position,hidden);
            INSERT INTO Playlists VALUES(2,'Set',1,0),(3,'Auto DJ',0,1),(1,'Empty',0,0);
            CREATE TABLE PlaylistTracks(id,playlist_id,track_id,position);
            INSERT INTO PlaylistTracks VALUES(1,2,1,2),(2,2,2,1),(3,2,1,0),(4,2,99,3),(5,3,3,0);
            CREATE TABLE crates(id,name);
            INSERT INTO crates VALUES(1,'Crate');
            CREATE TABLE crate_tracks(crate_id,track_id);
            INSERT INTO crate_tracks VALUES(1,1);
        ",
        );
        let original = fs::read(&path)?;
        let index = read(&path, |_, _| Ok(()))?;
        assert_eq!(fs::read(&path)?, original);
        assert_eq!(index.lists.len(), 3);
        assert_eq!(index.lists[0].name, "Empty");
        assert_eq!(
            index.lists[1].ids,
            ["mixxx:1", "mixxx:2", "mixxx:1", "mixxx:99"]
        );
        assert_eq!(index.lists[2].ids, ["mixxx:1"]);
        assert!(!index.items.contains_key("mixxx:3"));
        for key in ["mixxx:2", "mixxx:99"] {
            assert!(!index.items[key].issue.is_empty());
            assert!(!index.items[key].fields.contains_key("Location"));
        }
        let track = &index.items["mixxx:1"];
        assert_eq!(track.fields["Location"], "C:/Test.mp3");
        assert_eq!(track.fields["AverageBpm"], "174");
        assert_eq!(track.fields["Colour"], "0xFF8833");
        assert!(!index.items["mixxx:2"].fields.contains_key("Colour"));
        assert_eq!(track.cues.len(), 2);
        assert_eq!(track.cues[0].at, HZ as u64);
        assert_eq!(track.cues[1].end, Some((2.5 * HZ) as u64));
        assert_eq!(track.cues[1].slot, Some(3));
        Ok(())
    }
}
