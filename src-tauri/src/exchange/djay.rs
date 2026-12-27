//! Algoriddim djay Pro's saved MediaLibrary.db and Export as CSV playlists.
use super::*;
mod csv;
#[cfg(test)]
mod tests;
mod tsaf;

pub fn read(
    path: &Path,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<snapshot::Index> {
    progress(0, 0)?;
    if path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("csv"))
    {
        return csv::read(path, progress);
    }
    let db = sqlite::Db::open(path)?;
    db.columns("database2", &["collection", "key", "data"])?;
    let mut index = snapshot::Index::default();
    let mut playlists = BTreeMap::new();
    let mut occurrences = HashMap::new();
    let mut count = 0usize;
    // Keep blobs out of SQLite's text conversion. A playlist can exceed the
    // regular 64 KiB field limit, so bound the hex representation separately.
    const RECORDS:&str="SELECT collection,key,hex(data) FROM database2 NOT INDEXED
        WHERE collection IN ('mediaItemTitleIDs','localMediaItemLocations','mediaItemAnalyzedData',
        'mediaItemPlaylists','mediaItemPlaylistItems','mediaItemUserData','globalMediaItemLocations')";
    db.rows_with_limit(RECORDS, 8 * 1024 * 1024, |row| {
        count += 1;
        ensure!(count <= 3_000_000, "Too many djay records");
        if count.is_multiple_of(256) {
            progress(0, 0)?;
        }
        let key = &row[1];
        ensure!(
            !key.is_empty() && key.len() <= 256,
            "Invalid djay record ID"
        );
        let blob = hex::decode(&row[2])?;
        let Ok(obj) = tsaf::parse(&blob) else {
            index.skipped_refs += 1;
            return Ok(());
        };
        let collection = row[0].as_str();
        match collection {
            "mediaItemPlaylists" => {
                let mut list = Playlist {
                    name: obj.field("name").text().unwrap_or(key).to_owned(),
                    kind: obj.field("type").number().unwrap_or(0.) as u8,
                    ids: Vec::new(),
                };

                let field = if list.kind == 1 || key == ROOT {
                    "childUUIDs"
                } else {
                    "itemUUIDs"
                };
                for entry in obj.field(field).entries() {
                    if let Some(s) = entry.text().filter(|s| s.len() <= 256) {
                        list.ids.push(s.to_owned());
                    } else {
                        index.skipped_refs += 1;
                    }
                }
                playlists.insert(key.clone(), list);
            }
            "mediaItemPlaylistItems" => {
                if let Some(track) = obj.field("mediaItemUUID").text().filter(|s| s.len() <= 256) {
                    occurrences.insert(key.clone(), format!("djay:{track}"));
                }
            }
            _ => {
                let song = index.items.entry(format!("djay:{key}")).or_default();
                match collection {
                    "mediaItemTitleIDs" => {
                        for (field, label) in [
                            ("title", "Name"),
                            ("artist", "Artist"),
                            ("album", "Album"),
                            ("isrc", "ISRC"),
                        ] {
                            if let Some(value) = obj.field(field).text() {
                                song.fields.insert(label.into(), value.into());
                            }
                        }
                        if let Some(seconds) = obj.field("duration").number().filter(|s| *s > 0.) {
                            song.fields.insert("TotalTime".into(), seconds.to_string());
                        }
                    }
                    "localMediaItemLocations" => {
                        if let Some(path) = obj
                            .field("sourceURIs")
                            .entries()
                            .iter()
                            .filter_map(tsaf::Value::text)
                            .find_map(location)
                        {
                            song.fields.insert("Location".into(), path);
                        }
                    }
                    "mediaItemAnalyzedData" => {
                        if let Some(bpm) = obj
                            .field("bpm")
                            .number()
                            .filter(|b| (30.0..=360.).contains(b))
                        {
                            song.fields
                                .entry("AverageBpm".into())
                                .or_insert_with(|| bpm.to_string());
                        }
                    }
                    "mediaItemUserData" => user_data(song, &obj),
                    _ => (),
                }
            }
        }
        Ok(())
    })?;
    ensure!(
        !index.items.is_empty() || !playlists.is_empty(),
        "No readable djay records. Try Export as CSV in djay."
    );
    for song in index.items.values_mut() {
        check_location(song);
    }
    let mut pending = Vec::new();
    if playlists.contains_key(ROOT) {
        pending.push((ROOT.to_owned(), std::rc::Rc::new(Vec::new())));
    }
    while let Some((key, folder)) = pending.pop().or_else(|| {
        playlists
            .first_key_value()
            .map(|(k, _)| (k.clone(), std::rc::Rc::new(Vec::new())))
    }) {
        let Some(list) = playlists.remove(&key) else {
            index.skipped_refs += 1;
            continue;
        };
        progress(0, 0)?;
        if key == ROOT || list.kind == 1 {
            let mut folder = folder;
            if key != ROOT {
                ensure!(
                    folder.len() < 32 && list.name.len() <= 1024,
                    "Oversized djay folder tree"
                );
                index.outline.push(Folder {
                    key: format!("djay:folder:{key}"),
                    name: list.name.clone(),
                    depth: folder.len(),
                    at: index.lists.len(),
                });
                index.folders += 1;
                std::rc::Rc::make_mut(&mut folder).push(list.name);
            }
            pending.extend(list.ids.into_iter().rev().map(|id| (id, folder.clone())));
        } else if list.kind == 2 {
            index.smart += 1;
        } else {
            let mut ids = Vec::new();
            for item in list.ids {
                if let Some(id) = occurrences
                    .get(&item)
                    .filter(|id| index.items.contains_key(*id))
                {
                    ids.push(id.clone());
                } else {
                    index.skipped_refs += 1;
                }
            }
            index.lists.push(List {
                key: format!("djay:list:{key}"),
                name: list.name,
                folder: (*folder).clone(),
                ids,
                ..Default::default()
            });
        }
    }
    Ok(index)
}

const ROOT: &str = "mediaItemPlaylist-root";
#[derive(Default)]
struct Playlist {
    name: String,
    kind: u8,
    ids: Vec<String>,
}

fn user_data(song: &mut Exported, obj: &tsaf::Value<'_>) {
    if let Some(bpm) = obj
        .field("manualBPM")
        .number()
        .filter(|b| (30.0..=360.).contains(b))
    {
        song.fields.insert("AverageBpm".into(), bpm.to_string());
    }
    for (array, start) in [("cuePoints", "time"), ("loopRegions", "startTime")] {
        for cue in obj.field(array).entries().iter().take(128) {
            let Some(at) = cue.field(start).number() else {
                continue;
            };
            let mut fields = Fields::from([
                ("Start".into(), at.to_string()),
                ("Type".into(), "0".into()),
            ]);
            if let Some(end) = cue.field("endTime").number().filter(|n| *n > at) {
                fields.insert("Type".into(), "4".into());
                fields.insert("End".into(), end.to_string());
            } else if array == "loopRegions" {
                continue;
            }
            if let Some(n) = cue
                .field("number")
                .number()
                .filter(|n| (1.0..=8.).contains(n))
            {
                fields.insert("Num".into(), (n - 1.).to_string());
            }
            if let Some(name) = cue.field("comment").text() {
                fields.insert("Name".into(), name.into());
            }
            if let Some(cue) = point(&fields) {
                song.cues.push(cue);
                song.markers.push(fields);
            }
        }
    }
}

fn location(uri: &str) -> Option<String> {
    // djay for Windows can encode the separators after the drive letter.
    let path = if Path::new(uri).is_absolute() {
        PathBuf::from(uri)
    } else {
        local(&uri.replace("%5C", "/").replace("%5c", "/")).ok()?
    };
    snapshot::safe_audio(&path).then(|| path.to_string_lossy().into_owned())
}

fn check_location(song: &mut Exported) {
    if !song.fields.contains_key("Location") {
        song.issue =
            "No supported local file in djay. Streaming and cloud references are unavailable."
                .into();
    }
}
