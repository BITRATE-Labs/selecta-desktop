//! Rekordbox keeps the account's Beatport streaming playlists in its own
//! cache folder: `upl` lists the playlists, `plt<id>` holds one playlist's
//! rows. The format is undocumented. Read only the attributes used here,
//! cap every size, treat all text as untrusted and never write there.
use super::*;

/// Saved lists from this cache use their own key, so a profile that an
/// older version rewrites still knows where they came from.
pub const PREFIX: &str = "bp-rekordbox-";
const MAX_FILE: u64 = 16 << 20;
const MAX_LISTS: usize = 2000;
const MAX_ROWS: usize = 5000;

pub struct Playlist {
    pub id: String,
    pub name: String,
    pub listed: u32,
    /// None when Rekordbox has not cached the rows or they are unreadable.
    pub rows: Option<(Vec<TrackInfo>, u64)>,
}

fn clean(raw: &str, max: usize) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect()
}

/// "F Minor" -> "4A", the notation an account sync stores. Anything else
/// is kept as short plain text.
pub fn camelot(name: &str) -> String {
    let text = clean(name, 30);
    let lower = text.to_lowercase();
    let (note, scale) = lower.split_once(' ').unwrap_or((&lower, ""));
    let mut chars = note.chars();
    let base = match chars.next() {
        Some('c') => 0,
        Some('d') => 2,
        Some('e') => 4,
        Some('f') => 5,
        Some('g') => 7,
        Some('a') => 9,
        Some('b') => 11,
        _ => return text,
    };
    let pitch = match chars.as_str() {
        "" => base,
        "#" | "♯" => base + 1,
        "b" | "♭" => base + 11,
        _ => return text,
    } % 12;
    let (major, letter) = match scale {
        "major" => (pitch, 'B'),
        "minor" => ((pitch + 3) % 12, 'A'),
        _ => return text,
    };
    format!("{}{letter}", (major * 7 % 12 + 7) % 12 + 1)
}

fn read_capped(path: &Path) -> Result<Vec<u8>> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        meta.is_file() && meta.len() <= MAX_FILE,
        "Unexpected cache file"
    );
    Ok(fs::read(path)?)
}

// Direct children named `tag` of a `rekordbox` root. Everything else,
// including nested elements and unknown attributes, is skipped.
fn children(bytes: &[u8], tag: &str, max: usize) -> Result<Vec<Fields>> {
    let mut r = Reader::from_reader(bytes);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut out = vec![];
    let mut root = false;
    loop {
        let event = r.read_event_into(&mut buf)?;
        match event {
            Event::Start(ref e) | Event::Empty(ref e) => {
                let name = e.name();
                let name = name.as_ref();
                if depth == 0 {
                    ensure!(!root && name == "rekordbox", "Unknown cache file");
                    root = true;
                } else if depth == 1 && name == tag {
                    ensure!(out.len() < max, "Cache file is too large");
                    out.push(fields(e)?);
                }
                if matches!(event, Event::Start(_)) {
                    depth += 1;
                    ensure!(depth < 32, "Cache file is too deeply nested");
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            Event::DocType(_) => bail!("Unexpected document type"),
            Event::Eof => break,
            _ => (),
        }
        buf.clear();
    }
    // An empty or truncated `upl` must not read as "no playlists".
    ensure!(root && depth == 0, "Incomplete cache file");
    Ok(out)
}

fn track(m: &Fields) -> Option<TrackInfo> {
    let id = number_id(get(m, "track_id").trim())?.to_owned();
    let mut title = clean(get(m, "title"), 200);
    if title.is_empty() {
        return None;
    }
    let mix = clean(get(m, "mix_name"), 100);
    if !mix.is_empty() && !title.ends_with(&format!("({mix})")) {
        title.push_str(&format!(" ({mix})"));
    }
    let bpm = number(m, "bpm")
        .filter(|v| (30.0..=360.0).contains(v))
        .unwrap_or(0.);
    // Milliseconds. Rekordbox's own library stores the same rows in whole
    // seconds, rounded down.
    let seconds = number(m, "duration")
        .filter(|v| (1.0..=5_400_000.).contains(v))
        .unwrap_or_default()
        / 1000.;
    Some(TrackInfo {
        id,
        title,
        artist: clean(get(m, "artist"), 600),
        label: clean(get(m, "label"), 120),
        key: camelot(get(m, "key")),
        bpm,
        isrc: String::new(),
        release_date: clean(get(m, "release_date"), 32),
        genre: clean(get(m, "genre"), 100),
        seconds,
    })
}

fn rows(path: &Path) -> Result<(Vec<TrackInfo>, u64)> {
    let bytes = read_capped(path)?;
    let when = fs::metadata(path)?
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let items = children(&bytes, "Tracks", MAX_ROWS)?
        .iter()
        .filter_map(track)
        .collect();
    Ok((items, when))
}

/// An unreadable `upl` is an error: nothing should change. An unreadable
/// playlist file only leaves that playlist without fresh rows.
pub fn read(dir: &Path) -> Result<Vec<Playlist>> {
    let listed = children(&read_capped(&dir.join("upl"))?, "Playlist", MAX_LISTS)?;
    let mut seen = BTreeSet::new();
    let mut out = vec![];
    for m in &listed {
        let Some(id) = number_id(get(m, "playlist_id").trim()) else {
            continue;
        };
        if !seen.insert(id.to_owned()) {
            continue;
        }
        let name = clean(get(m, "title"), 160);
        out.push(Playlist {
            id: id.to_owned(),
            name: if name.is_empty() {
                "Untitled playlist".into()
            } else {
                name
            },
            listed: get(m, "track_count").trim().parse().unwrap_or(0),
            rows: rows(&dir.join(format!("plt{id}"))).ok(),
        });
    }
    Ok(out)
}

/// Change only lists this cache owns. A list saved through the account
/// replaces the cached copy of the same playlist. Cached lists go away only
/// when Rekordbox no longer lists the playlist at all.
pub fn apply(sets: &mut BTreeMap<String, SavedList>, lists: Vec<Playlist>) -> bool {
    let before = sets.clone();
    let mut keep = BTreeSet::new();
    for p in lists {
        let key = format!("{PREFIX}{}", p.id);
        let old = sets.get(&key);
        let (items, cached) = match p.rows {
            Some((items, when)) => (items, Some(when)),
            None => old.map_or((vec![], None), |o| (o.items.clone(), o.cached)),
        };
        sets.insert(
            key.clone(),
            SavedList {
                key: key.clone(),
                name: p.name,
                items,
                listed: Some(p.listed),
                cached,
                version: None,
            },
        );
        keep.insert(key);
    }
    sets.retain(|k, _| !k.starts_with(PREFIX) || keep.contains(k));
    reconcile(sets);
    *sets != before
}

/// One entry per playlist: drop a cached list when an account list is the
/// same playlist. Rekordbox's playlist IDs are not documented as account
/// IDs, so an equal ID counts only when the name or the track count agrees
/// too. A different ID counts when exactly one account list has the same
/// name and track count. Anything else stays as a separate list. A playlist
/// known by name only replaces nothing.
pub fn reconcile(sets: &mut BTreeMap<String, SavedList>) -> bool {
    let count = |l: &SavedList| l.listed.unwrap_or(l.items.len() as u32);
    if !sets.keys().any(|k| k.starts_with(PREFIX)) {
        return false;
    }
    // Multiple account lists can share a title and length. Only a unique
    // match can replace a cache entry with a different ID.
    let mut account = HashMap::new();
    for (key, list) in sets.iter() {
        if key.starts_with("bp-playlist-") && !list.is_unread() {
            *account
                .entry((list.name.to_lowercase(), count(list)))
                .or_insert(0usize) += 1;
        }
    }
    let drop: Vec<String> = sets
        .iter()
        .filter_map(|(k, cached)| {
            let id = k.strip_prefix(PREFIX)?;
            let name = cached.name.to_lowercase();
            let same_id = sets
                .get(&format!("bp-playlist-{id}"))
                .filter(|a| !a.is_unread())
                .is_some_and(|a| a.name.to_lowercase() == name || cached.listed == Some(count(a)));
            let by_name = cached
                .listed
                .is_some_and(|n| account.get(&(name, n)) == Some(&1));
            (same_id || by_name).then(|| k.clone())
        })
        .collect();
    for k in &drop {
        sets.remove(k);
    }
    !drop.is_empty()
}

/// Cheap change check so a periodic refresh does not parse unchanged files.
pub fn stamp(dir: &Path) -> Option<Vec<(String, String)>> {
    let mut out = vec![];
    for entry in fs::read_dir(dir).ok()?.flatten().take(20_000) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == "upl" || name.starts_with("plt") {
            out.push((name, crate::exchange::stamp(&entry.path()).ok()?));
        }
    }
    out.sort();
    Some(out)
}

#[cfg(test)]
mod tests;
