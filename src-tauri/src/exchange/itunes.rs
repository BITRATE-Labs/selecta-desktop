//! Streaming property-list reader for Apple Music, iTunes and compatible exports.
use super::*;
use std::io::Read;

#[cfg(test)]
mod tests;

const MAX_XML: u64 = 512 * 1024 * 1024;

struct Plist<'a> {
    xml: Reader<BufReader<std::io::Take<fs::File>>>,
    buf: Vec<u8>,
    progress: &'a mut dyn FnMut(usize, usize) -> Result<()>,
    size: usize,
    next_check: usize,
    references: usize,
}

impl Plist<'_> {
    // quick-xml matches closing tag names. An empty token means the enclosing
    // container ended, distinct from EOF so truncated exports fail atomically.
    fn tag(&mut self) -> Result<String> {
        loop {
            let offset = self.xml.buffer_position() as usize;
            ensure!(offset <= MAX_XML as usize, "Library XML exceeds 512 MiB");
            if offset >= self.next_check {
                (self.progress)(offset, self.size)?;
                self.next_check = offset + 256 * 1024;
            }
            self.buf.clear();
            match self.xml.read_event_into(&mut self.buf)? {
                Event::Start(tag) => return Ok(tag.name().as_ref().into()),
                Event::End(_) => return Ok(String::new()),
                Event::Eof => return Ok("#eof".into()),
                Event::Text(s) if s.xml10_content().trim().is_empty() => (),
                Event::Decl(_) | Event::DocType(_) | Event::Comment(_) | Event::PI(_) => (),
                _ => bail!("Unexpected content in library XML"),
            }
        }
    }

    fn expect(&mut self, expected: &str) -> Result<()> {
        ensure!(self.tag()? == expected, "Invalid or incomplete library XML");
        Ok(())
    }

    fn text(&mut self) -> Result<String> {
        let mut value = String::new();
        loop {
            self.buf.clear();
            match self.xml.read_event_into(&mut self.buf)? {
                Event::Text(t) => value.push_str(&t.xml10_content()),
                Event::CData(t) => value.push_str(&t.xml10_content()),
                Event::GeneralRef(t) => {
                    let reference = format!("&{};", t.xml10_content());
                    value.push_str(&quick_xml::escape::unescape(&reference)?);
                }
                Event::Comment(_) => (),
                Event::End(_) => return Ok(value),
                _ => bail!("Invalid library XML value"),
            }
            ensure!(value.len() <= 1024 * 1024, "Library XML field is too large");
        }
    }

    fn key(&mut self) -> Result<Option<String>> {
        match self.tag()?.as_str() {
            "" => Ok(None),
            "key" => Ok(Some(self.text()?)),
            _ => bail!("Expected a library XML dictionary key"),
        }
    }

    fn skip(&mut self, tag: &str) -> Result<()> {
        ensure!(
            !matches!(tag, "" | "#eof" | "key"),
            "Missing library XML value"
        );
        self.xml
            .read_to_end_into(quick_xml::name::QName(tag), &mut self.buf)?;
        Ok(())
    }

    fn row(&mut self, mut items: Option<&mut Vec<String>>) -> Result<Fields> {
        let mut fields = Fields::new();
        while let Some(key) = self.key()? {
            let tag = self.tag()?;
            let value = match tag.as_str() {
                "array" if key == "Playlist Items" => {
                    let ids = items
                        .take()
                        .context("Unexpected or duplicate Playlist Items")?;
                    loop {
                        match self.tag()?.as_str() {
                            "" => break,
                            "dict" => {
                                self.references += 1;
                                ensure!(self.references <= 2_000_000, "Too many playlist entries");
                                ids.push(self.row(None)?.remove("Track ID").unwrap_or_default())
                            }
                            _ => bail!("Invalid playlist item"),
                        }
                    }
                    continue;
                }
                "string" | "integer" | "real" | "date" => self.text()?,
                "true" | "false" => {
                    self.expect("")?;
                    tag
                }
                _ => {
                    self.skip(&tag)?;
                    if key != "Smart Info" && key != "Smart Criteria" {
                        continue;
                    }
                    String::new()
                }
            };
            if matches!(
                key.as_str(),
                "Track ID"
                    | "Persistent ID"
                    | "Playlist ID"
                    | "Playlist Persistent ID"
                    | "Parent Persistent ID"
            ) {
                ensure!(
                    value.len() <= 96 && !value.contains(':'),
                    "Invalid library ID"
                );
            }
            ensure!(
                fields.insert(key, value).is_none(),
                "Duplicate library XML field"
            );
        }
        Ok(fields)
    }
}

fn track(mut source: Fields) -> Exported {
    let mut item = Exported::default();
    for key in [
        "Name",
        "Artist",
        "Album",
        "Genre",
        "Kind",
        "Composer",
        "Grouping",
        "Comments",
        "Size",
        "Year",
        "Rating",
        "Persistent ID",
        "Track ID",
    ] {
        if let Some(value) = source.remove(key) {
            item.fields.insert(key.into(), value);
        }
    }
    for (key, dest) in [
        ("BPM", "AverageBpm"),
        ("Key", "Tonality"),
        ("Play Count", "PlayCount"),
        ("Album Artist", "AlbumArtist"),
        ("Track Number", "TrackNumber"),
        ("Disc Number", "DiscNumber"),
        ("Bit Rate", "BitRate"),
        ("Sample Rate", "SampleRate"),
        ("Date Added", "DateAdded"),
    ] {
        if let Some(value) = source.remove(key) {
            item.fields.insert(dest.into(), value);
        }
    }
    if let Some(ms) = number(&source, "Total Time").filter(|ms| *ms > 0.) {
        item.fields
            .insert("TotalTime".into(), (ms / 1000.).to_string());
    }
    let location = get(&source, "Location");
    let path = local(location).unwrap_or_else(|_| PathBuf::from(location));
    if streaming(location) || (location.is_empty() && get(&source, "Apple Music") == "true") {
        item.fields.insert("Kind".into(), "Streaming".into());
    }
    if get(&source, "Protected") == "true" {
        item.issue = "This library marks the track as protected.".into();
    } else if snapshot::safe_audio(&path) {
        item.fields
            .insert("Location".into(), path.to_string_lossy().into_owned());
    } else {
        item.issue = "This entry needs a supported local audio file.".into();
    }
    item
}

#[derive(Default)]
struct Playlist {
    fields: Fields,
    ids: Vec<String>,
}

fn playlists(
    index: &mut snapshot::Index,
    prefix: &str,
    rows: Vec<Playlist>,
    ids: &HashMap<String, String>,
) -> Result<()> {
    let mut folders = HashMap::new();
    let mut keys = std::collections::HashSet::new();
    for (i, row) in rows.iter().enumerate() {
        let id = get(&row.fields, "Playlist Persistent ID");
        if get(&row.fields, "Folder") == "true" && !id.is_empty() {
            ensure!(
                folders.insert(id, i).is_none(),
                "Duplicate playlist folder ID"
            );
        }
    }
    let mut children = vec![Vec::new(); rows.len() + 1];
    let root = rows.len();
    for (i, row) in rows.iter().enumerate() {
        let parent = get(&row.fields, "Parent Persistent ID");
        children[folders.get(parent).copied().unwrap_or(root)].push(i);
    }
    // Parents can follow their children in the export. Walk siblings in file
    // order, including empty folders, after resolving all parent IDs.
    let mut stack = vec![(root, Vec::<String>::new())];
    let mut count = 0;
    while let Some((i, mut path)) = stack.pop() {
        if i != root {
            count += 1;
            let row = &rows[i];
            let fields = &row.fields;
            let name = get(fields, "Name").to_owned();
            ensure!(name.len() <= 1024, "Playlist name is too long");
            let id = ["Playlist Persistent ID", "Playlist ID"]
                .into_iter()
                .find_map(|key| fields.get(key).filter(|v| !v.is_empty()).cloned())
                .unwrap_or_else(|| format!("row-{i}"));
            let folder = get(fields, "Folder") == "true";
            let kind = if folder { "folder" } else { "list" };
            let key = format!("{prefix}:{kind}:{id}");
            ensure!(keys.insert(key.clone()), "Duplicate playlist ID");
            if folder {
                ensure!(path.len() < 64, "Playlist folders are nested too deeply");
                index.outline.push(Folder {
                    key,
                    name: name.clone(),
                    depth: path.len(),
                    at: index.lists.len(),
                });
                path.push(name);
            } else {
                if fields.contains_key("Smart Info") || fields.contains_key("Smart Criteria") {
                    index.smart += 1;
                }
                let mut list = List {
                    key,
                    name,
                    folder: path,
                    ids: Vec::with_capacity(row.ids.len()),
                    ..Default::default()
                };
                for raw in &row.ids {
                    if let Some(id) = ids.get(raw) {
                        list.ids.push(id.clone());
                    } else {
                        let id = format!("{prefix}:missing:{raw}");
                        index.items.entry(id.clone()).or_insert_with(|| Exported {
                            fields: Fields::from([("Name".into(), format!("Missing track {raw}"))]),
                            issue: "This playlist entry is absent from the exported library."
                                .into(),
                            ..Default::default()
                        });
                        list.ids.push(id);
                    }
                }
                index.lists.push(list);
                continue;
            }
        }
        stack.extend(children[i].iter().rev().map(|&child| (child, path.clone())));
    }
    ensure!(
        count == rows.len(),
        "Circular playlist folders in library XML"
    );
    index.folders = index.outline.len();
    Ok(())
}

pub fn read(
    path: &Path,
    prefix: &str,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<snapshot::Index> {
    let file = fs::File::open(path)?;
    let size = file.metadata()?.len();
    ensure!(size <= MAX_XML, "Library XML exceeds 512 MiB");
    let mut xml = Reader::from_reader(BufReader::new(file.take(MAX_XML + 1)));
    xml.config_mut().expand_empty_elements = true;
    let mut plist = Plist {
        xml,
        buf: Vec::new(),
        progress: &mut progress,
        size: size as usize,
        next_check: 0,
        references: 0,
    };
    plist.expect("plist")?;
    plist.expect("dict")?;
    let mut index = snapshot::Index::default();
    let mut ids = HashMap::new();
    let mut lists = Vec::new();
    let mut tracks_seen = false;
    let mut lists_seen = false;
    while let Some(key) = plist.key()? {
        match key.as_str() {
            "Tracks" => {
                ensure!(!tracks_seen, "Duplicate Tracks section");
                tracks_seen = true;
                plist.expect("dict")?;
                while let Some(raw) = plist.key()? {
                    ensure!(ids.len() < 500_000, "Too many library tracks");
                    plist.expect("dict")?;
                    let fields = plist.row(None)?;
                    ensure!(
                        (1..=96).contains(&raw.len())
                            && !raw.contains(':')
                            && fields.get("Track ID").is_none_or(|id| id == &raw),
                        "Inconsistent library track ID"
                    );
                    let id = match get(&fields, "Persistent ID") {
                        "" => format!("{prefix}:track:{raw}"),
                        stable => format!("{prefix}:{stable}"),
                    };
                    ensure!(
                        ids.insert(raw, id.clone()).is_none()
                            && index.items.insert(id, track(fields)).is_none(),
                        "Duplicate library track ID"
                    );
                }
            }
            "Playlists" => {
                ensure!(!lists_seen, "Duplicate Playlists section");
                lists_seen = true;
                plist.expect("array")?;
                loop {
                    match plist.tag()?.as_str() {
                        "" => break,
                        "dict" => {
                            ensure!(lists.len() < 32_768, "Too many playlists");
                            let mut list = Playlist::default();
                            list.fields = plist.row(Some(&mut list.ids))?;
                            lists.push(list);
                        }
                        _ => bail!("Invalid playlist in library XML"),
                    }
                }
            }
            _ => {
                let tag = plist.tag()?;
                plist.skip(&tag)?;
            }
        }
    }
    plist.expect("")?;
    plist.expect("#eof")?;
    ensure!(
        tracks_seen,
        "Choose an iTunes-compatible XML library export with Tracks"
    );
    playlists(&mut index, prefix, lists, &ids)?;
    progress(size as usize, size as usize)?;
    Ok(index)
}
