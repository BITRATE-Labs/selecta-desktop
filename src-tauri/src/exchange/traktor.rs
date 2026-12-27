//! Traktor collection.nml. Only collection entries can grant file access.
//! Playlist keys are joins against the catalog, never paths to open.
use super::*;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

mod song;
#[cfg(test)]
mod tests;

fn id(kind: &str, value: &str) -> String {
    format!(
        "traktor:{kind}:{}",
        hex::encode(Sha256::digest(value.as_bytes()))
    )
}

fn track_id(key: &str) -> String {
    if key.as_bytes().get(1) == Some(&b':') {
        id("track", &key.to_ascii_lowercase())
    } else {
        id("track", key)
    }
}

enum Element {
    Nml,
    Collection,
    Track,
    Marker,
    Playlists,
    Folder(bool),
    Children,
    ListNode(String),
    List,
    Reference(Option<String>),
    Ignore,
}

pub fn read(
    path: &Path,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<snapshot::Index> {
    use Element::*;
    progress(0, 0)?;
    ensure!(
        virtualdj::local_path(path),
        "Choose a local Traktor collection"
    );
    let mut checked = HashSet::new();
    virtualdj::plain_file(path, &mut checked)?;
    let before = stamp(path)?;
    let file = fs::File::open(path)?;
    ensure!(
        file.metadata()?.len() <= 512 * 1024 * 1024,
        "Traktor collection is too large"
    );
    let mut reader = Reader::from_reader(BufReader::new(file));
    let mut buf = Vec::new();
    let mut stack = Vec::new();
    let mut folders = Vec::<String>::new();
    let mut keys = HashSet::new();
    let mut index = snapshot::Index::default();
    let mut track = song::Track::default();
    let mut rooted = false;
    let mut collection = false;
    let mut expected = None;
    let mut count = 0usize;
    let mut events = 0usize;
    loop {
        events += 1;
        if events.is_multiple_of(1024) {
            progress(count, expected.unwrap_or_default())?;
        }
        let event = reader.read_event_into(&mut buf)?;
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                ensure!(stack.len() < 128, "Traktor collection is too deeply nested");
                let name = tag.name();
                let element = match (stack.last(), name.as_ref().as_bytes()) {
                    (None, b"NML") if !rooted => {
                        rooted = true;
                        Nml
                    }
                    (None, _) => bail!("Choose a Traktor collection.nml"),
                    (Some(Nml), b"COLLECTION") => {
                        ensure!(!collection, "Duplicate Traktor collection");
                        collection = true;
                        expected = fields(tag)?
                            .get("ENTRIES")
                            .map(|n| n.parse::<usize>())
                            .transpose()?;
                        Collection
                    }
                    (Some(Collection), b"ENTRY") => {
                        track = song::Track::new(fields(tag)?);
                        Track
                    }
                    (Some(Track), b"CUE_V2") => {
                        track.child(b"CUE_V2", fields(tag)?)?;
                        Marker
                    }
                    (Some(Marker), b"GRID") => {
                        track.grid(&fields(tag)?);
                        Ignore
                    }
                    (Some(Track), child) => {
                        track.child(child, fields(tag)?)?;
                        Ignore
                    }
                    (Some(Nml), b"PLAYLISTS") => Playlists,
                    (Some(Folder(_)), b"SUBNODES") => Children,
                    (Some(Playlists | Children), b"NODE") => {
                        let attrs = fields(tag)?;
                        let name = get(&attrs, "NAME").to_owned();
                        match get(&attrs, "TYPE") {
                            "FOLDER" => {
                                let visible =
                                    name != "$ROOT" || !matches!(stack.last(), Some(Playlists));
                                if visible {
                                    let depth = folders.len();
                                    folders.push(name.clone());
                                    index.outline.push(super::Folder {
                                        name,
                                        depth,
                                        at: index.lists.len(),
                                        key: id(
                                            "folder",
                                            &format!(
                                                "{}:{}",
                                                index.outline.len(),
                                                folders.join("/")
                                            ),
                                        ),
                                    });
                                }
                                Folder(visible)
                            }
                            "PLAYLIST" => ListNode(name),
                            "SMARTLIST" => {
                                index.smart += 1;
                                Ignore
                            }
                            _ => Ignore,
                        }
                    }
                    (Some(ListNode(name)), b"PLAYLIST") => {
                        let attrs = fields(tag)?;
                        let mut key = id("list", get(&attrs, "UUID"));
                        if get(&attrs, "UUID").is_empty() || !keys.insert(key.clone()) {
                            key = id("list-row", &format!("{}:{name}", index.lists.len()));
                        }
                        index.lists.push(super::List {
                            key,
                            name: name.clone(),
                            folder: folders.clone(),
                            ids: Vec::new(),
                            ..Default::default()
                        });
                        List
                    }
                    (Some(List), b"ENTRY") => Reference(None),
                    (Some(Reference(_)), b"PRIMARYKEY") => {
                        let attrs = fields(tag)?;
                        let key = get(&attrs, "KEY");
                        if matches!(get(&attrs, "TYPE"), "TRACK" | "")
                            && !key.is_empty()
                            && let Some(Reference(value)) = stack.last_mut()
                        {
                            ensure!(value.is_none(), "Ambiguous Traktor playlist reference");
                            *value = Some(track_id(key));
                        }
                        Ignore
                    }
                    _ => Ignore,
                };
                stack.push(element);
            }
            Event::DocType(_) => bail!("Unsupported Traktor document type"),
            Event::Eof => break,
            _ => (),
        }
        if empty || matches!(event, Event::End(_)) {
            match stack.pop().context("Unexpected Traktor closing tag")? {
                Track => {
                    let (key, row) = std::mem::take(&mut track).finish(count, &mut checked);
                    index
                        .items
                        .entry(key)
                        .and_modify(|row| {
                            row.issue = "Duplicate Traktor location. Check this track.".into();
                        })
                        .or_insert(row);
                    count += 1;
                }
                Folder(true) => {
                    folders.pop();
                }
                Reference(Some(key)) => index
                    .lists
                    .last_mut()
                    .context("Missing Traktor playlist")?
                    .ids
                    .push(key),
                Reference(None) => index.skipped_refs += 1,
                _ => (),
            }
        }
        buf.clear();
    }
    ensure!(
        collection && stack.is_empty() && expected.is_none_or(|n| n == count),
        "Incomplete Traktor collection"
    );
    for list in &mut index.lists {
        let len = list.ids.len();
        list.ids.retain(|key| index.items.contains_key(key));
        index.skipped_refs += len - list.ids.len();
    }
    index.folders = index.outline.len();
    progress(count, count)?;
    ensure!(
        stamp(path)? == before,
        "Traktor saved changes during import. Refresh again."
    );
    Ok(index)
}
