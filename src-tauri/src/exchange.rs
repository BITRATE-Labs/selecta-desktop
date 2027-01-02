//! Read a playlist XML export or a local library snapshot without write-back.
//! Only hashes of prepared, playable audio can become room deck identities.
pub(crate) mod beatport;
pub(crate) mod leftovers;
mod names;
pub mod serato;
pub mod snapshot;
pub(crate) mod spotify;
pub mod virtualdj;
use anyhow::{Context, Result, bail, ensure};
use quick_xml::{
    Reader, XmlVersion,
    events::{BytesStart, Event},
};
use selecta_engine::{Entry, HZ, beat, scan};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};
use url::Url;

pub type Fields = BTreeMap<String, String>;

/// Rekordbox's track colours, by their number less one.
const COLORS: [&str; 8] = [
    "Pink", "Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple",
];
/// A colour saved as one number, as a Rekordbox XML export writes it.
fn color(value: &str) -> Option<String> {
    let rgb = value.parse::<u32>().ok().filter(|n| *n > 0)?;
    Some(format!("0x{:06X}", rgb & 0xff_ffff))
}

pub use selecta_desk::catalog::Cue;
use selecta_desk::catalog::{CueStyle, Ink, Symbol};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Exported {
    pub fields: Fields,
    pub tempos: Vec<Fields>,
    pub cues: Vec<Cue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cue_grid: Option<Box<snapshot::beatgrid::Timing>>,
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
    #[serde(skip)]
    pub unread: Unread,
    /// Playlists whose every row had a known file when the library was last
    /// open, each with the rows that were only read. They aren't in its list.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub known: BTreeMap<String, BTreeSet<String>>,
}

/// What this reading of a library could not see. A song missing from a list
/// may then still be in it.
#[derive(Clone, Debug, Default)]
pub struct Unread {
    /// Keys of damaged lists.
    pub lists: HashSet<String>,
    /// A whole part, such as another drive's lists.
    pub part: bool,
}
impl Unread {
    pub fn covers(&self, list: &str) -> bool {
        self.part || self.lists.contains(list)
    }
}

#[derive(Default)]
pub(crate) struct Document {
    pub(crate) songs: Vec<Exported>,
    pub(crate) lists: Vec<(List, bool)>,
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
/// The look of a cue whose colour a Rekordbox XML export carries. The export
/// also writes Rekordbox's own green or orange on a cue without a colour.
fn tint(m: &Fields, looped: bool) -> Option<CueStyle> {
    let [r, g, b] = ["Red", "Green", "Blue"].map(|k| get(m, k).parse::<u8>().ok());
    let rgb = u32::from_be_bytes([0, r?, g?, b?]);
    let own = if looped { 0xff8c00 } else { 0x28e214 };
    if [own, 0x3ceb50, 0].contains(&rgb) {
        return None;
    }
    let ink = Ink::Custom(format!("#{rgb:06x}").try_into().ok()?);
    let icon = if looped { Symbol::Loop } else { Symbol::Mark };
    Some(CueStyle::new(ink, icon))
}
pub(crate) fn point(m: &Fields) -> Option<Cue> {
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
        art: tint(m, end.is_some()),
        ..Default::default()
    })
}

pub(crate) fn read_document(data: impl BufRead) -> Result<Document> {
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
                                    ..Default::default()
                                },
                                get(&attrs, "KeyType") == "1",
                            ));
                            Some(i)
                        } else {
                            if title != "ROOT" && !title.is_empty() {
                                let mut path: Vec<_> = nodes
                                    .iter()
                                    .filter(|(t, i)| i.is_none() && t != "ROOT" && !t.is_empty())
                                    .map(|(t, _)| t)
                                    .collect();
                                path.push(&title);
                                // Named by its path, so an open one stays open
                                // when the next export has more folders.
                                let key = format!("xml-folder-{}", serde_json::to_string(&path)?);
                                let same = doc.outline.iter();
                                let nth = same.filter(|f| f.key.starts_with(&key)).count();
                                doc.outline.push(Folder {
                                    key: format!("{key}{nth}"),
                                    name: title.clone(),
                                    depth: path.len() - 1,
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

pub(crate) fn local(uri: &str) -> Result<PathBuf> {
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

/// The date on this computer's clock at a Unix time, with the offset in force
/// back then. DJ apps show dates this way.
pub(crate) fn local_day(seconds: i64) -> Option<String> {
    let at = u64::try_from(seconds).ok()?;
    if !(1..=253_402_300_799).contains(&at) {
        return None;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            Foundation::{FILETIME, SYSTEMTIME},
            System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTimeEx},
        };
        let ticks = (at + 11_644_473_600) * 10_000_000;
        let file = FILETIME {
            dwLowDateTime: ticks as u32,
            dwHighDateTime: (ticks >> 32) as u32,
        };
        #[cfg(not(test))]
        let zone = std::ptr::null();
        #[cfg(test)]
        let zone = &new_york();
        let (mut utc, mut local) = (SYSTEMTIME::default(), SYSTEMTIME::default());
        // SAFETY: every pointer is to a live local. A null zone is the
        // computer's own.
        let done = unsafe {
            FileTimeToSystemTime(&file, &mut utc) != 0
                && SystemTimeToTzSpecificLocalTimeEx(zone, &utc, &mut local) != 0
        };
        if done {
            return Some(format!(
                "{:04}-{:02}-{:02}",
                local.wYear, local.wMonth, local.wDay
            ));
        }
    }
    Some(selecta_room::logs::day(at))
}

/// Tests run in one time zone wherever the computer is.
#[cfg(all(test, windows))]
fn new_york() -> windows_sys::Win32::System::Time::DYNAMIC_TIME_ZONE_INFORMATION {
    use windows_sys::Win32::System::Time::DYNAMIC_TIME_ZONE_INFORMATION;
    let mut zone = DYNAMIC_TIME_ZONE_INFORMATION::default();
    for (to, from) in zone
        .TimeZoneKeyName
        .iter_mut()
        .zip("Eastern Standard Time".encode_utf16())
    {
        *to = from;
    }
    zone
}

#[cfg(windows)]
#[test]
fn dates_follow_the_clock_on_the_wall() {
    for (at, day) in [
        // 02:00 UTC on 21 November is 9 pm the evening before.
        (1_795_226_400, "2026-11-20"),
        // In winter the day turns at 05:00 UTC, in summer at 04:00.
        (1_795_237_199, "2026-11-20"),
        (1_795_237_200, "2026-11-21"),
        (1_783_828_799, "2026-07-11"),
        (1_783_828_800, "2026-07-12"),
    ] {
        assert_eq!(local_day(at).as_deref(), Some(day));
    }
    assert_eq!(local_day(0), None);
    assert_eq!(local_day(-5), None);
}

pub struct Prepared {
    pub source: Linked,
    pub audio: Vec<Entry>,
}
#[derive(Debug, Default, Serialize, PartialEq)]
pub(crate) struct ImportedTiming {
    pub bpm: Option<f64>,
    pub grid: Option<f64>,
    pub cue: Option<u64>,
    pub drop: Option<u64>,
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
        let limit = number(&e.meta, "TotalTime").map_or(f64::INFINITY, |v| v * HZ);
        let timing = self.timing(e.marks.bpm, limit);
        if let Some(bpm) = timing.bpm {
            e.marks.bpm = bpm;
            e.tagged = true;
        }
        if let Some(grid) = timing.grid {
            e.marks.grid = grid;
            e.has_grid = true;
        }
        if let Some(at) = timing.cue {
            e.marks.cue = at as f64;
        }
        if let Some(at) = timing.drop {
            e.marks.drop = at as f64;
        }
    }

    // Use the same conversion when showing what a linked program supplied.
    // An absent position is different from an explicit first beat at zero.
    pub(crate) fn timing(&self, fallback: f64, limit: f64) -> ImportedTiming {
        let a = &self.fields;
        let first = self.tempos.first();
        let bpm = first
            .and_then(|m| number(m, "Bpm"))
            .or_else(|| number(a, "AverageBpm"))
            .filter(|n| (30.0..=360.).contains(n));
        let mut timing = ImportedTiming {
            bpm,
            ..Default::default()
        };
        if let Some(g) = first
            && let Some(at) = frame(g, "Inizio")
        {
            let step = beat(bpm.unwrap_or(fallback));
            let prior = number(g, "Battito").unwrap_or(1.).clamp(1., 4.) - 1.;
            let mut grid = at as f64 - prior * step;
            if grid < 0. {
                grid += 4. * step
            }
            if grid < limit {
                timing.grid = Some(grid.round());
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
                    .find(|c| c.kind == "cue" && c.is_memory())
            })
            .or_else(|| self.cues.iter().filter(valid).find(|c| c.kind == "cue"))
        {
            timing.cue = Some(c.at);
        }
        if let Some(c) = self
            .cues
            .iter()
            .filter(valid)
            .find(|c| c.name.eq_ignore_ascii_case("drop"))
        {
            timing.drop = Some(c.at);
        }
        timing
    }
}

pub(crate) fn tidal_track(location: &str) -> Option<&str> {
    let raw = location
        .strip_prefix("file://localhost/")
        .unwrap_or(location);
    let code = raw
        .strip_prefix("tidal:track:")
        .or_else(|| raw.strip_prefix("tidal:tracks:"))
        .or_else(|| raw.strip_prefix("tidal%3Atrack%3A"))
        .or_else(|| raw.strip_prefix("tidal%3atrack%3a"))
        .or_else(|| {
            let path = [
                "https://tidal.com/",
                "https://listen.tidal.com/",
                "https://www.tidal.com/",
            ]
            .into_iter()
            .find_map(|prefix| raw.strip_prefix(prefix))?;
            let path = path.strip_prefix("browse/").unwrap_or(path);
            let path = if let Some(album) = path.strip_prefix("album/") {
                let (number, track) = album.split_once('/')?;
                if number.is_empty()
                    || number.len() > 19
                    || number.starts_with('0')
                    || !number.bytes().all(|b| b.is_ascii_digit())
                {
                    return None;
                }
                track
            } else {
                path
            };
            Some(
                path.strip_prefix("track/")?
                    .split(['?', '#'])
                    .next()?
                    .trim_end_matches('/'),
            )
        })?;
    selecta_room::playlists::provider_reference(&format!("ref:tidal:{code}")).then_some(code)
}

pub(crate) fn spotify_track(location: &str) -> Option<&str> {
    let raw = location
        .strip_prefix("file://localhost/")
        .unwrap_or(location);
    let code = raw
        .strip_prefix("spotify:track:")
        .or_else(|| raw.strip_prefix("spotify:tracks:"))
        .or_else(|| raw.strip_prefix("spotify%3Atrack%3A"))
        .or_else(|| raw.strip_prefix("spotify%3atrack%3a"))
        .or_else(|| {
            raw.strip_prefix("https://open.spotify.com/track/")
                .map(|tail| {
                    tail.split(['?', '#'])
                        .next()
                        .unwrap_or_default()
                        .trim_end_matches('/')
                })
        })?;
    (code.len() == 22 && code.bytes().all(|byte| byte.is_ascii_alphanumeric())).then_some(code)
}

/// Whether this names a track of a streaming service, and no file.
pub(crate) fn streaming(address: &str) -> bool {
    let address = address
        .strip_prefix("file://localhost/")
        .unwrap_or(address)
        .replace("%3A", ":")
        .replace("%3a", ":");
    address.split_once(':').is_some_and(|(service, _)| {
        // One letter is a drive.
        service.len() > 1 && service != "file" && service.bytes().all(|c| c.is_ascii_alphanumeric())
    })
}

// Only the parsed locator can grant an XML row a provider identity.
fn audio_for_row(fields: &mut Fields, location: &str) -> Result<Entry> {
    fields.retain(|key, _| !key.starts_with("Beatport") && key != "SpotifyID" && key != "TIDALID");
    if let Some(id) = beatport::links::from_xml(location) {
        fields.remove("Location");
        fields.insert("BeatportID".into(), id);
    } else if let Some(code) = spotify_track(location) {
        fields.remove("Location");
        fields.insert("SpotifyID".into(), code.to_string());
        anyhow::bail!("Spotify link · No local audio");
    } else if let Some(code) = tidal_track(location) {
        fields.remove("Location");
        fields.insert("TIDALID".into(), code.to_string());
        anyhow::bail!("TIDAL link · No local audio");
    }
    let path = local(location)?;
    ensure!(path.is_file(), "File not found");
    scan(&path)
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
        let id = match audio_for_row(&mut track.fields, &location) {
            Ok(entry) => {
                let key = entry.id.to_string();
                audio.push(entry);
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
    /// Rekordbox's waveform colour, under Selecta's name for it.
    pub waveform: Option<&'static str>,
}

/// The value for Blue is unknown, so it counts as the default.
fn wave_colour(settings: &str) -> &'static str {
    if settings.contains(r#"name="ColorTypeV600" val="1""#) {
        "rgb"
    } else {
        "3band"
    }
}
#[test]
fn an_xml_export_brings_cue_colors_but_not_rekordboxs_own() {
    let look = |kind: &str, num: &str, rgb: &str| {
        let xml = format!(
            r#"<DJ_PLAYLISTS><COLLECTION><TRACK><POSITION_MARK Type="{kind}" Num="{num}" Start="1" End="2" {rgb}/></TRACK></COLLECTION></DJ_PLAYLISTS>"#
        );
        let doc = read_document(xml.as_bytes()).unwrap();
        serde_json::json!(doc.songs[0].cues[0].art)
    };
    let red = r#"Red="230" Green="40" Blue="40""#;
    let green = r#"Red="40" Green="226" Blue="20""#;
    let orange = r#"Red="255" Green="140" Blue="0""#;
    let art = |ink: &str, icon: &str| serde_json::json!({"ink":ink,"icon":icon});
    assert_eq!(look("0", "0", red), art("#e62828", "mark"));
    assert_eq!(look("4", "1", green), art("#28e214", "loop"));
    for (kind, num, rgb) in [
        ("0", "0", green),
        ("4", "1", orange),
        ("0", "-1", ""),
        ("0", "0", r#"Red="300" Green="0" Blue="0""#),
    ] {
        assert!(look(kind, num, rgb).is_null());
    }
}
#[test]
fn only_the_address_of_a_service_has_no_file() {
    for address in [
        "soundcloud:tracks:7",
        "file://localhost/soundcloud%3Atracks%3A7",
        "netsearch://dz12",
        "streaming://tidal/12",
        "https://example.com/12",
    ] {
        assert!(streaming(address), "{address}");
    }
    for address in [
        r"D:\Music\a.wav",
        r"\\Server\Music\a.wav",
        "file://localhost/D:/Music/a%3Ab.wav",
        "file:///Volumes/Music/a.wav",
        "",
    ] {
        assert!(!streaming(address), "{address}");
    }
}
#[test]
fn rekordbox_rgb_is_read_and_the_older_colour_value_is_not() {
    let old = r#"<VALUE name="ColorType" val="1"/>"#;
    let new = r#"<VALUE name="ColorTypeV600" val="1"/>"#;
    assert_eq!(wave_colour(old), "3band");
    assert_eq!(wave_colour(&format!("{old}\n  {new}")), "rgb");
    assert_eq!(wave_colour(&new.replace("\"1\"", "\"12\"")), "3band");
}

fn installed_rekordbox() -> bool {
    ["APPDATA", "LOCALAPPDATA", "ProgramFiles"]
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
        })
}

fn rekordbox_exports(roots: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for root in roots {
        for name in ["rekordbox.xml", "rekordbox collection.xml"] {
            let f = root.join(name);
            if f.is_file() && !files.contains(&f) {
                files.push(f);
            }
        }
    }
    files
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
        installed = installed_rekordbox();
    }
    let files = rekordbox_exports(roots);
    // Offered only when the program that reads it is here.
    let database = !lab
        && !profile.join(".isolated").exists()
        && app.join("LibraryReader.exe").is_file()
        && snapshot::standard().is_some();
    Discovery {
        files,
        installed,
        waveform: (!lab && !profile.join(".isolated").exists())
            .then(snapshot::settings)
            .flatten()
            .map(|text| wave_colour(&text)),
        database,
        personal: false,
    }
}

pub mod djay;
pub mod engine_dj;
pub mod itunes;
pub mod mediamonkey;
pub mod mixxx;
pub mod sqlite;
pub mod traktor;
pub mod usb;
