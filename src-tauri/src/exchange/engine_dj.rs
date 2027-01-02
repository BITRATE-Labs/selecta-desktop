//! Read Engine Library/Database2/m.db. Track paths are relative to Engine
//! Library, and both sibling playlists and their entries form linked lists.
use super::*;
use sqlite::Db;
use std::collections::HashSet;

#[cfg(test)]
mod tests;

fn audio_path(root: &Path, raw: &str) -> Option<PathBuf> {
    let path = Path::new(raw);
    if path.is_absolute() {
        return Some(path.to_owned());
    }
    let mut resolved = root.to_owned();
    for part in path.components() {
        match part {
            std::path::Component::Normal(name) => resolved.push(name),
            std::path::Component::CurDir => (),
            std::path::Component::ParentDir if resolved.pop() => (),
            _ => return None,
        }
    }
    Some(resolved)
}

fn metadata(root: &Path, mut fields: Fields, checked: &mut HashSet<PathBuf>) -> Exported {
    // Engine's key numbers alternate major and relative minor around the circle of fifths.
    const KEYS: [&str; 24] = [
        "C", "Am", "G", "Em", "D", "Bm", "A", "F#m", "E", "C#m", "B", "G#m", "F#", "D#m", "Db",
        "Bbm", "Ab", "Fm", "Eb", "Cm", "Bb", "Gm", "F", "Dm",
    ];
    if let Some(key) = fields
        .remove("Key")
        .and_then(|k| k.parse::<usize>().ok())
        .and_then(|k| KEYS.get(k))
    {
        fields.insert("Tonality".into(), key.to_string());
    }
    if let Some(bpm) = ["Analyzed", "Bpm"]
        .iter()
        .filter_map(|key| number(&fields, key))
        .find(|b| (30.0..=360.).contains(b))
    {
        fields.insert("AverageBpm".into(), bpm.to_string());
    }
    fields.remove("Analyzed");
    fields.remove("Bpm");
    let path = fields.remove("Path").and_then(|p| audio_path(root, &p));
    let mut item = Exported {
        fields,
        ..Default::default()
    };
    if item.fields.remove("Streaming").is_some() {
        item.fields.insert("Kind".into(), "Streaming".into());
        item.issue = "Engine DJ streaming track requires a local audio file".into();
    } else if let Some(path) = path.filter(|p| snapshot::safe_audio(p) && virtualdj::local_path(p))
    {
        let fields = &mut item.fields;
        fields.insert("Location".into(), path.to_string_lossy().into_owned());
        if let Some(name) = path.file_stem() {
            fields
                .entry("Name".into())
                .or_insert_with(|| name.to_string_lossy().into_owned());
        }
        match virtualdj::plain_file(&path, checked) {
            Err(_) => {
                item.issue = "Original file unavailable. Connect its drive and refresh.".into()
            }
            Ok(m) => {
                if number(fields, "Size").is_some_and(|n| n > 0.0 && n != m.len() as f64) {
                    item.issue = "File size differs from the Engine DJ library".into();
                } else {
                    fields.insert("Size".into(), m.len().to_string());
                }
            }
        }
    } else {
        item.issue = "Engine DJ entry needs a supported local audio file".into();
    }
    item
}

// Engine uses zero for the end of a chain. Walk backwards from there so
// duplicate predecessors, disconnected cycles and broken links fail closed.
type Chain<T> = HashMap<i64, (i64, T)>;
fn ordered<T>(mut chain: Chain<T>) -> Result<impl Iterator<Item = (i64, T)>> {
    let mut next = 0;
    let mut rows = Vec::with_capacity(chain.len());
    while let Some((id, value)) = chain.remove(&next) {
        next = id;
        rows.push((id, value));
    }
    ensure!(chain.is_empty(), "Broken Engine DJ playlist order");
    Ok(rows.into_iter().rev())
}

#[derive(Default)]
struct Tree {
    children: HashMap<i64, Chain<String>>,
    tracks: HashMap<i64, Chain<Option<i64>>>,
}

impl Tree {
    fn emit(
        &mut self,
        parent: i64,
        folder: &mut Vec<String>,
        index: &mut snapshot::Index,
    ) -> Result<()> {
        ensure!(
            folder.len() < 32,
            "Engine DJ playlists are too deeply nested"
        );
        for (id, name) in ordered(self.children.remove(&parent).unwrap_or_default())? {
            let mut ids = Vec::new();
            for (_, track) in ordered(self.tracks.remove(&id).unwrap_or_default())? {
                if let Some(track) = track {
                    ids.push(format!("engine:{track}"));
                } else {
                    index.skipped_refs += 1;
                }
            }
            index.lists.push(List {
                key: format!("engine:list:{id}"),
                name: name.clone(),
                folder: folder.clone(),
                ids,
                ..Default::default()
            });
            if self.children.contains_key(&id) {
                index.outline.push(Folder {
                    key: format!("engine:folder:{id}"),
                    name: name.clone(),
                    depth: folder.len(),
                    at: index.lists.len(),
                });
                folder.push(name);
                self.emit(id, folder, index)?;
                folder.pop();
            }
        }
        Ok(())
    }
}

pub fn read(
    path: &Path,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<snapshot::Index> {
    progress(0, 0)?;
    let root = path
        .ancestors()
        .nth(2)
        .context("Choose Engine Library/Database2/m.db")?;
    let db = Db::open(path)?;
    let mut index = snapshot::Index::default();
    db.columns("Information", &["uuid"])?;
    let mut uuid = String::new();
    db.rows("SELECT uuid FROM Information", |r| {
        ensure!(
            uuid.is_empty() && !r[0].is_empty(),
            "Invalid Engine DJ library identity"
        );
        uuid = r[0].to_ascii_lowercase();
        Ok(())
    })?;
    ensure!(!uuid.is_empty(), "Missing Engine DJ library identity");
    let columns = db.columns("Track", &["id", "path", "title"])?;
    let tags = [
        ("path", "Path"),
        ("title", "Name"),
        ("artist", "Artist"),
        ("album", "Album"),
        ("genre", "Genre"),
        ("comment", "Comments"),
        ("label", "Label"),
        ("composer", "Composer"),
        ("remixer", "Remixer"),
        ("key", "Key"),
        ("rating", "Rating"),
        ("length", "TotalTime"),
        ("year", "Year"),
        ("fileBytes", "Size"),
        ("bitrate", "BitRate"),
        ("bpm", "Bpm"),
        ("bpmAnalyzed", "Analyzed"),
        ("streamingSource", "Streaming"),
        ("originDatabaseUuid", "Origin"),
        ("originTrackId", "OriginId"),
    ];
    let mut query = String::from("SELECT id");
    let mut labels = Vec::new();
    for (column, label) in tags {
        if columns.contains(column) {
            query.push_str(&format!(",[{column}]"));
            labels.push(label);
        }
    }
    query.push_str(" FROM Track");
    let mut origins = HashMap::new();
    let mut checked = HashSet::new();
    db.rows(&query, |r| {
        let n = index.items.len();
        ensure!(n < 500_000, "Too many Engine DJ tracks");
        if n % 64 == 0 {
            progress(n, 0)?;
        }
        let id = r[0].parse::<i64>()?;
        let mut fields: Fields = labels
            .iter()
            .zip(&r[1..])
            .filter(|(_, s)| !s.is_empty())
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect();
        let origin = fields
            .remove("Origin")
            .unwrap_or_else(|| uuid.clone())
            .to_ascii_lowercase();
        let origin_id = fields
            .remove("OriginId")
            .map(|s| s.parse::<i64>())
            .transpose()?
            .filter(|n| *n != 0)
            .unwrap_or(id);
        ensure!(
            origins.insert((origin, origin_id), id).is_none(),
            "Duplicate Engine DJ origin"
        );
        ensure!(
            index
                .items
                .insert(format!("engine:{id}"), metadata(root, fields, &mut checked))
                .is_none(),
            "Duplicate Engine DJ track"
        );
        Ok(())
    })?;
    let mut tree = Tree::default();
    db.columns("Playlist", &["id", "title", "parentListId", "nextListId"])?;
    let mut lists = HashSet::new();
    db.rows(
        "SELECT id,title,ifnull(parentListId,0),ifnull(nextListId,0) FROM Playlist",
        |r| {
            let id = r[0].parse::<i64>()?;
            ensure!(
                lists.len() < 32_768 && id > 0 && lists.insert(id) && r[1].len() <= 1024,
                "Invalid Engine DJ playlist"
            );
            let siblings = tree.children.entry(r[2].parse()?).or_default();
            ensure!(
                siblings.insert(r[3].parse()?, (id, r[1].clone())).is_none(),
                "Ambiguous Engine DJ playlist order"
            );
            Ok(())
        },
    )?;
    db.columns(
        "PlaylistEntity",
        &["id", "listId", "trackId", "databaseUuid", "nextEntityId"],
    )?;
    let mut count = 0;
    db.rows(
        "SELECT id,listId,trackId,databaseUuid,ifnull(nextEntityId,0) FROM PlaylistEntity",
        |r| {
            if count % 512 == 0 {
                progress(index.items.len(), 0)?;
            }
            count += 1;
            ensure!(count <= 2_000_000, "Too many Engine DJ playlist entries");
            let list = r[1].parse::<i64>()?;
            if !lists.contains(&list) {
                index.skipped_refs += 1;
                return Ok(());
            }
            let id = r[0].parse::<i64>()?;
            let track = origins
                .get(&(r[3].to_ascii_lowercase(), r[2].parse()?))
                .copied();
            let entries = tree.tracks.entry(list).or_default();
            ensure!(
                id > 0 && entries.insert(r[4].parse()?, (id, track)).is_none(),
                "Ambiguous Engine DJ track order"
            );
            Ok(())
        },
    )?;
    tree.emit(0, &mut Vec::new(), &mut index)?;
    ensure!(
        tree.children.is_empty(),
        "Broken Engine DJ playlist hierarchy"
    );
    index.folders = index.outline.len();
    db.rows(
        "SELECT 1 FROM sqlite_master WHERE name='Smartlist' AND type='table'",
        |_| {
            db.columns("Smartlist", &["listUuid"])?;
            db.rows("SELECT count(*) FROM Smartlist", |r| {
                index.smart = r[0].parse()?;
                Ok(())
            })
        },
    )?;
    progress(index.items.len(), index.items.len())?;
    Ok(index)
}
