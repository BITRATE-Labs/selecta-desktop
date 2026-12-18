//! Read a playlist XML export or a local library snapshot without write-back.
//! Only hashes of prepared, playable audio can become room deck identities.
pub(crate) mod beatport;
pub mod serato;
pub mod snapshot;
pub mod virtualdj;
use anyhow::{Context, Result, bail, ensure};
use quick_xml::{
    Reader, XmlVersion,
    events::{BytesStart, Event},
};
use selecta_engine::{Entry, HZ, beat, scan};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};
use url::Url;

pub type Fields = BTreeMap<String, String>;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Cue {
    pub key: String,
    pub name: String,
    pub at: u64,
    pub end: Option<u64>,
    pub slot: Option<usize>,
    pub kind: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Exported {
    pub fields: Fields,
    pub tempos: Vec<Fields>,
    pub cues: Vec<Cue>,
    // Retain the source attributes as well as the playable interpretation.
    pub markers: Vec<Fields>,
    pub issue: String,
}

pub use selecta_room::playlists::List;

/// A folder occurs before list `at`. Multiple folders can occupy the same
/// boundary, including an empty folder at the end of the collection.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Folder {
    key: String,
    name: String,
    depth: usize,
    at: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Linked {
    #[serde(default)]
    pub native: bool,
    pub file: PathBuf,
    pub stamp: String,
    pub items: HashMap<String, Exported>,
    pub lists: Vec<List>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub outline: Vec<Folder>,
    pub missing: usize,
    pub skipped_refs: usize,
}

#[derive(Default)]
struct Document {
    songs: Vec<Exported>,
    lists: Vec<(List, bool)>,
    outline: Vec<Folder>,
}

fn fields(node: &BytesStart<'_>) -> Result<Fields> {
    let mut map = Fields::new();
    for a in node.attributes() {
        let a = a?;
        map.insert(
            a.key.as_ref().to_owned(),
            a.normalized_value(XmlVersion::Implicit1_0)?.into_owned(),
        );
    }
    Ok(map)
}
fn get<'a>(m: &'a Fields, k: &str) -> &'a str {
    m.get(k).map_or("", String::as_str)
}
fn number(m: &Fields, key: &str) -> Option<f64> {
    get(m, key).parse::<f64>().ok().filter(|v| v.is_finite())
}
fn frame(m: &Fields, key: &str) -> Option<u64> {
    number(m, key)
        .filter(|x| (0.0..=86400.).contains(x))
        .map(|x| (x * HZ).round() as u64)
}
fn point(m: &Fields) -> Option<Cue> {
    let at = frame(m, "Start")?;
    let kind = match get(m, "Type") {
        "0" => "cue",
        "1" => "fade in",
        "2" => "fade out",
        "3" => "load",
        "4" => "loop",
        _ => return None,
    };
    let end = if kind == "loop" {
        Some(frame(m, "End").filter(|n| *n > at)?)
    } else {
        None
    };
    let index = get(m, "Num").parse::<i32>().unwrap_or(-1);
    let slot = (0..8).contains(&index).then_some(index as usize);
    let key = if index >= 0 {
        format!("hot-{index}")
    } else {
        format!("memory-{kind}-{at}-{}", end.unwrap_or(0))
    };
    Some(Cue {
        key,
        name: get(m, "Name").trim().to_string(),
        at,
        end,
        slot,
        kind: kind.into(),
    })
}

fn read_document(data: impl BufRead) -> Result<Document> {
    let mut r = Reader::from_reader(data);
    let mut buf = Vec::new();
    let mut elements = Vec::<Vec<u8>>::new();
    let mut nodes = Vec::<(String, Option<usize>)>::new();
    let mut doc = Document::default();
    let mut root = false;
    let mut collection = false;
    let mut expected = None;
    loop {
        let event = r.read_event_into(&mut buf)?;
        let empty = matches!(event, Event::Empty(_));
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let tag_name = tag.name();
                let name = tag_name.as_ref().as_bytes();
                let parent = elements.last().map(Vec::as_slice).unwrap_or_default();
                ensure!(elements.len() < 128, "Library is too deeply nested");
                if parent.is_empty() {
                    ensure!(
                        !root && name == b"DJ_PLAYLISTS",
                        "Choose a Rekordbox collection XML export"
                    );
                    root = true;
                }
                match (parent, name) {
                    (b"DJ_PLAYLISTS", b"COLLECTION") => {
                        ensure!(!collection, "Duplicate collection");
                        collection = true;
                        expected = get(&fields(tag)?, "Entries").parse::<usize>().ok();
                    }
                    (b"COLLECTION", b"TRACK") => {
                        doc.songs.push(Exported {
                            fields: fields(tag)?,
                            ..Default::default()
                        });
                    }
                    (b"TRACK", b"TEMPO" | b"POSITION_MARK")
                        if elements
                            .get(elements.len().saturating_sub(2))
                            .is_some_and(|n| n == b"COLLECTION") =>
                    {
                        let song = doc
                            .songs
                            .last_mut()
                            .context("Track data outside collection")?;
                        let attrs = fields(tag)?;
                        if name == b"TEMPO" {
                            song.tempos.push(attrs)
                        } else {
                            if let Some(cue) = point(&attrs) {
                                song.cues.push(cue)
                            }
                            song.markers.push(attrs);
                        }
                    }
                    (b"PLAYLISTS" | b"NODE", b"NODE") => {
                        let attrs = fields(tag)?;
                        let title = get(&attrs, "Name").trim().to_owned();
                        let list = if get(&attrs, "Type") == "1" {
                            let i = doc.lists.len();
                            let folder = nodes
                                .iter()
                                .filter(|(t, idx)| idx.is_none() && t != "ROOT" && !t.is_empty())
                                .map(|(t, _)| t.clone())
                                .collect::<Vec<_>>();
                            let mut identity = folder.clone();
                            identity.push(title.clone());
                            let key = format!("xml:{}", serde_json::to_string(&identity)?);
                            doc.lists.push((
                                List {
                                    key,
                                    name: title.clone(),
                                    folder,
                                    ids: Vec::new(),
                                },
                                get(&attrs, "KeyType") == "1",
                            ));
                            Some(i)
                        } else {
                            if title != "ROOT" && !title.is_empty() {
                                let depth = nodes
                                    .iter()
                                    .filter(|(t, i)| i.is_none() && t != "ROOT" && !t.is_empty())
                                    .count();
                                doc.outline.push(Folder {
                                    key: format!("xml-folder-{}", doc.outline.len()),
                                    name: title.clone(),
                                    depth,
                                    at: doc.lists.len(),
                                });
                            }
                            None
                        };
                        if !empty {
                            nodes.push((title, list))
                        }
                    }
                    (b"NODE", b"TRACK") => {
                        if let Some((_, Some(i))) = nodes.last() {
                            doc.lists[*i]
                                .0
                                .ids
                                .push(get(&fields(tag)?, "Key").to_owned());
                        }
                    }
                    _ => (),
                }
                if !empty {
                    elements.push(name.to_vec())
                }
            }
            Event::End(tag) => {
                ensure!(
                    elements.pop().as_deref() == Some(tag.name().as_ref().as_bytes()),
                    "Incomplete XML"
                );
                if tag.name().as_ref() == "NODE" {
                    nodes.pop();
                }
            }
            Event::DocType(_) => bail!("Choose a plain XML library without a document type"),
            Event::Eof => break,
            _ => (),
        }
        buf.clear();
    }
    ensure!(
        root && collection && elements.is_empty(),
        "Export is incomplete. Finish exporting and refresh"
    );
    ensure!(
        expected.is_none_or(|n| n == doc.songs.len()),
        "Track count does not match. Finish exporting and refresh"
    );
    Ok(doc)
}

fn local(uri: &str) -> Result<PathBuf> {
    let u = Url::parse(uri).context("Invalid file location")?;
    ensure!(
        u.scheme() == "file"
            && u.host_str().is_none_or(|s| s == "localhost")
            && u.query().is_none()
            && u.fragment().is_none(),
        "Only local audio files are supported"
    );
    let p = u
        .to_file_path()
        .map_err(|_| anyhow::anyhow!("Invalid local file location"))?;
    ensure!(
        p.is_absolute() && !p.to_string_lossy().starts_with(r"\\"),
        "Choose a local drive"
    );
    ensure!(selecta_engine::music_file(&p), "Unsupported format");
    Ok(p)
}

pub fn stamp(file: &Path) -> Result<String> {
    let data = file
        .metadata()
        .context("Export is unavailable. Relink it or use the last import")?;
    let time = data
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    Ok(format!("{}-{time}", data.len()))
}

pub struct Prepared {
    pub source: Linked,
    pub audio: Vec<Entry>,
}
impl Exported {
    pub fn apply(&self, e: &mut Entry) {
        let a = &self.fields;
        for (key, value) in [
            ("Name", &mut e.title),
            ("Artist", &mut e.artist),
            ("Tonality", &mut e.key),
        ] {
            if !get(a, key).trim().is_empty() {
                *value = get(a, key).trim().to_string()
            }
        }
        let first = self.tempos.first();
        let bpm = first
            .and_then(|m| number(m, "Bpm"))
            .or_else(|| number(a, "AverageBpm"))
            .filter(|n| (30.0..=360.).contains(n));
        if let Some(bpm) = bpm {
            e.marks.bpm = bpm;
            e.tagged = true;
        }
        let limit = number(&e.meta, "TotalTime").map_or(f64::INFINITY, |v| v * HZ);
        if let Some(g) = first
            && let Some(at) = frame(g, "Inizio")
        {
            let step = beat(e.marks.bpm);
            let prior = number(g, "Battito").unwrap_or(1.).clamp(1., 4.) - 1.;
            let mut grid = at as f64 - prior * step;
            if grid < 0. {
                grid += 4. * step
            }
            if grid < limit {
                e.marks.grid = grid.round();
                e.has_grid = true;
            }
        }
        let valid = |p: &&Cue| (p.at as f64) < limit;
        if let Some(c) = self
            .cues
            .iter()
            .filter(valid)
            .find(|c| c.kind == "load")
            .or_else(|| {
                self.cues
                    .iter()
                    .filter(valid)
                    .find(|c| c.kind == "cue" && c.slot.is_none())
            })
            .or_else(|| self.cues.iter().filter(valid).find(|c| c.kind == "cue"))
        {
            e.marks.cue = c.at as f64;
        }
        if let Some(c) = self
            .cues
            .iter()
            .filter(valid)
            .find(|c| c.name.eq_ignore_ascii_case("drop"))
        {
            e.marks.drop = c.at as f64;
        }
    }
}

pub fn prepare(
    file: &Path,
    mut progress: impl FnMut(usize, usize) -> Result<()>,
) -> Result<Prepared> {
    let before = stamp(file)?;
    let doc = read_document(BufReader::new(fs::File::open(file)?))?;
    let mut source = Linked {
        file: file.to_owned(),
        stamp: before,
        outline: doc.outline,
        ..Default::default()
    };
    let mut audio = Vec::new();
    let mut by_id = HashMap::new();
    let mut by_uri = HashMap::new();
    let total = doc.songs.len();
    for (i, mut track) in doc.songs.into_iter().enumerate() {
        progress(i, total)?;
        let track_id = get(&track.fields, "TrackID").to_string();
        let location = get(&track.fields, "Location").to_owned();
        // Only the parsed locator can grant an XML row a provider identity.
        track.fields.retain(|key, _| !key.starts_with("Beatport"));
        if let Some(id) = beatport::links::from_xml(&location) {
            track.fields.remove("Location");
            track.fields.insert("BeatportID".into(), id);
        }
        let id = match local(&location).and_then(|path| {
            ensure!(path.is_file(), "File not found");
            scan(&path)
        }) {
            Ok(e) => {
                let key = e.id.to_string();
                audio.push(e);
                key
            }
            Err(error) => {
                source.missing += 1;
                track.issue = error.to_string();
                format!("unavailable-{i}-{track_id}")
            }
        };
        if !track_id.is_empty() {
            by_id.insert(track_id, id.clone());
        }
        by_uri.insert(location, id.clone());
        // A second playlist row pointing at the same bytes shares the deck identity.
        source
            .items
            .entry(id)
            .and_modify(|existing| {
                for c in &track.cues {
                    if !existing.cues.iter().any(|old| old.key == c.key) {
                        existing.cues.push(c.clone());
                    }
                }
            })
            .or_insert(track);
    }
    let mut repeats = HashMap::<String, usize>::new();
    for (mut list, location) in doc.lists {
        let index = if location { &by_uri } else { &by_id };
        let n = repeats.entry(list.key.clone()).or_default();
        *n += 1;
        if *n > 1 {
            list.key.push_str(&format!("-{n}"))
        }
        list.ids = list
            .ids
            .into_iter()
            .filter_map(|k| {
                if let Some(id) = index.get(&k) {
                    Some(id.clone())
                } else {
                    source.skipped_refs += 1;
                    None
                }
            })
            .collect();
        source.lists.push(list);
    }
    progress(total, total)?;
    ensure!(
        source.stamp == stamp(file)?,
        "Export changed while reading. Refresh again"
    );
    Ok(Prepared { source, audio })
}

#[derive(Default, Serialize)]
pub struct Discovery {
    pub database: bool,
    pub personal: bool,
    pub files: Vec<PathBuf>,
    pub installed: bool,
}

pub fn discover(app: &Path, profile: &Path, lab: bool) -> Discovery {
    let mut roots = vec![app.join("Imports"), profile.join("Imports")];
    let mut installed = false;
    if !lab && !profile.join(".isolated").exists() {
        if let Some(user) = std::env::var_os("USERPROFILE") {
            for area in ["Music", "Documents"] {
                let dir = Path::new(&user).join(area);
                roots.push(dir.join("rekordbox"));
                roots.push(dir);
            }
        }
        installed = ["APPDATA", "LOCALAPPDATA", "ProgramFiles"]
            .iter()
            .filter_map(std::env::var_os)
            .any(|path| {
                [
                    "Pioneer/rekordbox",
                    "Pioneer/rekordbox 6",
                    "rekordbox",
                    "AlphaTheta/rekordbox",
                ]
                .iter()
                .any(|dir| Path::new(&path).join(dir).is_dir())
            });
    }
    let mut files = Vec::new();
    for root in roots {
        for name in ["rekordbox.xml", "rekordbox collection.xml"] {
            let f = root.join(name);
            if f.is_file() && !files.contains(&f) {
                files.push(f);
            }
        }
    }
    let database = !lab && !profile.join(".isolated").exists() && snapshot::standard().is_some();
    Discovery {
        files,
        installed,
        database,
        personal: false,
    }
}
