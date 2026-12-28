//! Match a provider reference with a file the DJ can actually open. Never use
//! the catalogue ID as the engine identity. Both imports use the same rules.
pub(crate) mod cache;
pub(crate) mod links;
pub(crate) mod matching;
#[cfg(test)]
mod tests;
pub(super) mod timing;
use super::*;
use links::{filename, number_id};
use selecta_engine::Id;
use std::collections::{BTreeSet, HashSet};

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Choices {
    // A saved None means "keep this row separate", even on the next refresh.
    pub pinned: BTreeMap<String, Option<Id>>,
    // Downloads are local audio entries. Keep provenance out of the room.
    pub files: HashMap<Id, String>,
    // Used only for copies we have already identified. A changed stamp
    // must not promote the new bytes under an old edit's identity.
    pub stamps: HashMap<Id, String>,
    pub sets: BTreeMap<String, SavedList>,
    pub folder: Option<PathBuf>,
    pub purchases: Option<PathBuf>,
    // Existing one-time imports never opt a folder into recursive indexing.
    pub roots: Vec<PathBuf>,
    /// Older setups added watched folders on the understanding that new
    /// files were locked. Preserve that until the DJ changes the policy.
    pub private_imports: Option<bool>,
    pub original_only: bool,
    pub unavailable: HashSet<Id>,
    pub automatic: BTreeMap<String, matching::Pick>,
    // Keep prior exact identities through a conflict. Removing a match
    // alone would allow the basic filename fallback to undo the decision.
    pub review: HashSet<String>,
    // When the account's playlists were last read in full (Unix seconds).
    pub synced: Option<u64>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct SavedList {
    pub key: String,
    pub name: String,
    pub items: Vec<TrackInfo>,
    // Only for lists read from Rekordbox's cache: the playlist's own track
    // count and when Rekordbox last wrote its rows (Unix seconds).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listed: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached: Option<u64>,
    // Only for lists read through the account: the playlist's update date
    // and track count when it was read. A sync skips it while they match.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}
impl SavedList {
    /// An account playlist known by name only. A read one always has `listed`.
    pub fn unread(id: &str, name: String) -> Self {
        Self {
            key: format!("bp-playlist-{id}"),
            name,
            items: vec![],
            listed: None,
            cached: None,
            version: None,
        }
    }
    pub fn is_unread(&self) -> bool {
        self.key.starts_with("bp-playlist-") && self.items.is_empty() && self.listed.is_none()
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct TrackInfo {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub label: String,
    pub key: String,
    pub bpm: f64,
    pub isrc: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub release_date: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub genre: String,
    pub seconds: f64,
}

fn words(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}
fn title(m: &Fields) -> String {
    recording_name(get(m, "Name"), get(m, "Mix"))
}
fn recording_name(name: &str, version: &str) -> String {
    let mut t = words(name);
    let mix = words(version);
    if !mix.is_empty() && !t.ends_with(&mix) {
        t.push_str(&mix)
    }
    if let Some(s) = t.strip_suffix("originalmix") {
        return s.to_owned();
    }
    t
}
fn equal(a: &Fields, b: &Fields, key: &str) -> bool {
    let v = words(get(a, key));
    !v.is_empty() && v == words(get(b, key))
}
fn duration(a: &Fields, b: &Fields) -> bool {
    number(a, "TotalTime")
        .zip(number(b, "TotalTime"))
        .is_some_and(|(x, y)| x > 0. && y > 0. && (x - y).abs() <= 2.)
}
fn credits(raw: &str) -> BTreeSet<String> {
    raw.split([',', ';'])
        .map(words)
        .filter(|s| !s.is_empty())
        .collect()
}
fn primary_credit(a: &Fields, b: &Fields, artist: &str, local: &BTreeSet<String>) -> bool {
    // A streaming row in the linked collection can hold only the primary
    // artist while the file lists every performer. Require the same release
    // and an independent number on the file before accepting this asymmetry.
    let Some(id) = number_id(get(a, "BeatportID")) else {
        return false;
    };
    let name = filename(Path::new(get(b, "Location")));
    let tag = number_id(get(b, "BeatportTag"));
    local.len() > 1
        && local.contains(artist)
        && (name == Some(id) || tag == Some(id))
        && name.is_none_or(|v| v == id)
        && tag.is_none_or(|v| v == id)
        && equal(a, b, "Album")
        && (get(a, "Label").is_empty() || get(b, "Label").is_empty() || equal(a, b, "Label"))
}
pub fn compatible(a: &Fields, b: &Fields) -> bool {
    if !duration(a, b) {
        return false;
    }
    if !get(a, "ISRC").is_empty() && !get(b, "ISRC").is_empty() && !equal(a, b, "ISRC") {
        return false;
    }
    let name = title(a);
    if name.is_empty() || name != title(b) {
        return false;
    }
    let artists = credits(get(a, "Artist"));
    let local = credits(get(b, "Artist"));
    if artists.is_empty() || local.is_empty() {
        return words(get(a, "ISRC")).len() == 12 && equal(a, b, "ISRC");
    }
    artists == local
        || (artists.len() == 1 && primary_credit(a, b, artists.first().unwrap(), &local))
}

// Check embedded metadata before the download is renamed or any catalog
// fields are applied. An untagged file still has the temporary filename.
/// Selecta asked for this track by its number. Names may be spelt another way.
pub fn check_download_tags(info: &TrackInfo, row: &Entry) -> Result<()> {
    ensure!(
        row.meta
            .get("BeatportTag")
            .is_none_or(|tag| *tag == info.id || row.meta.contains_key("BeatportTagFrame")),
        "The downloaded file belongs to another Beatport ID."
    );
    Ok(())
}

pub fn file_id(e: &Entry) -> Option<String> {
    let tag = number_id(get(&e.meta, "BeatportTag"));
    let prefix = filename(&e.path);
    if tag.is_some() && prefix.is_some() && tag != prefix {
        return None;
    }
    tag.or(prefix).map(String::from)
}
// An untagged store file often starts with its numeric ID. Strip it from
// the display fallback only, keeping real title and artist tags intact.
pub fn name_from_file(e: &mut Entry, id: &str) {
    let Some(stem) = e.path.file_stem().and_then(|s| s.to_str()) else {
        return;
    };
    let fallback = stem.split_once(" - ").unwrap_or(("", stem));
    let Some(rest) = stem.trim_start_matches('[').strip_prefix(id) else {
        return;
    };
    let trim = rest.trim_start_matches([']', '_', ' ', '-']);
    if trim.is_empty() || trim == rest {
        return;
    }
    let (artist, name) = trim.split_once(" - ").unwrap_or(("", trim));
    if e.title == fallback.1 && !name.is_empty() {
        e.title = name.to_owned()
    }
    if e.artist == fallback.0 {
        e.artist = artist.to_owned()
    }
}
pub fn local_fields(e: &Entry) -> Fields {
    // Strip a possible store prefix only in the matching projection. Ordinary
    // folders can have numeric names that have nothing to do with Beatport.
    let mut projected;
    let e = if let Some(id) = file_id(e) {
        projected = e.clone();
        name_from_file(&mut projected, &id);
        &projected
    } else {
        e
    };
    let mut fields = e.meta.clone();
    fields.insert("Name".into(), e.title.clone());
    fields.insert("Artist".into(), e.artist.clone());
    fields.insert("Tonality".into(), e.key.clone());
    fields.insert("Location".into(), e.path.to_string_lossy().into_owned());
    if e.tagged {
        fields.insert("AverageBpm".into(), e.marks.bpm.to_string());
    }
    fields
}
fn path_key(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}

pub fn expected(item: &Exported) -> Result<Option<Id>> {
    item.fields
        .get("BeatportEdit")
        .map(|s| Id::try_from(s.clone()).context("Choose the local Beatport file again."))
        .transpose()
}
pub fn check(item: &Exported, row: &Entry) -> Result<()> {
    if let Some(id) = expected(item)? {
        ensure!(
            id == row.id,
            "The Beatport file has changed. Choose its replacement in Library > Beatport."
        );
    } else if get(&item.fields, "BeatportState") == "matched" {
        let expected = get(&item.fields, "BeatportID");
        ensure!(
            file_id(row).as_deref() == Some(expected) && duration(&item.fields, &row.meta),
            "The local file no longer matches. Review it in Library > Beatport."
        );
        let size = get(&item.fields, "Size");
        ensure!(
            size.is_empty() || size == "0" || size == get(&row.meta, "Size"),
            "The file size changed. Review this copy in Library > Beatport."
        );
    }
    Ok(())
}

// Preserve only the raw row keys needed to resolve optional beat data on
// demand. Several provider occurrences may point to one exact local file.
pub type GridSources = HashMap<String, Vec<(String, i64)>>;

// All choices are computed from the raw snapshot. Do not mutate the saved
// provider index. A refreshed folder or an unlinked file must be reversible.
pub fn project(
    items: &mut HashMap<String, Exported>,
    lists: &mut [List],
    choices: &Choices,
    local: &[Entry],
    native: bool,
) -> GridSources {
    let mut grids = GridSources::new();
    let mut remote: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut candidates: HashMap<String, BTreeMap<String, String>> = HashMap::new();
    let mut original: HashMap<String, String> = HashMap::new();
    let mut edits: HashMap<String, Id> = HashMap::new();
    let mut extra = HashSet::new();
    let mut selected = HashSet::new();

    for (key, row) in items.iter() {
        let path = get(&row.fields, "Location");
        if !row.issue.is_empty() {
            if path.is_empty()
                && let Some(id) = number_id(get(&row.fields, "BeatportID"))
            {
                remote.entry(id.to_owned()).or_default().push(key.clone());
            }
            continue;
        }
        let disk = if native {
            PathBuf::from(path)
        } else if let Ok(p) = super::local(path) {
            p
        } else {
            continue;
        };
        let pathkey = path_key(&disk.to_string_lossy());
        original
            .entry(pathkey.clone())
            .and_modify(|k| {
                if key < k {
                    *k = key.clone()
                }
            })
            .or_insert_with(|| key.clone());
        if let Some(id) = filename(&disk) {
            candidates
                .entry(id.into())
                .or_default()
                .entry(pathkey)
                .and_modify(|k| {
                    if key < k {
                        *k = key.clone()
                    }
                })
                .or_insert_with(|| key.clone());
        }
        if !native && let Ok(hash) = Id::try_from(key.clone()) {
            edits.insert(key.clone(), hash);
        }
    }
    if remote.is_empty() {
        return grids;
    }
    let pinned: HashMap<Id, &str> = choices
        .pinned
        .iter()
        .filter_map(|(id, hash)| hash.map(|h| (h, id.as_str())))
        .collect();
    let automatic = choices
        .automatic
        .iter()
        .filter(|(id, _)| !choices.pinned.contains_key(*id))
        .map(|(id, pick)| (pick.edit, id.as_str()))
        .collect::<HashMap<_, _>>();
    let mut chosen = HashMap::new();
    for e in local {
        if choices.unavailable.contains(&e.id) {
            continue;
        }
        let Some(id) = pinned
            .get(&e.id)
            .or_else(|| automatic.get(&e.id))
            .copied()
            .map(str::to_owned)
            .or_else(|| choices.files.get(&e.id).cloned())
            .or_else(|| file_id(e))
        else {
            continue;
        };
        if !remote.contains_key(&id) || !snapshot::safe_audio(&e.path) {
            continue;
        }
        let pk = path_key(&e.path.to_string_lossy());
        let is_pinned = pinned.contains_key(&e.id);
        let preferred = automatic.get(&e.id).is_some_and(|wanted| *wanted == id);
        if is_pinned || preferred {
            let Ok(current) = super::stamp(&e.path) else {
                continue;
            };
            if choices
                .stamps
                .get(&e.id)
                .is_some_and(|prior| *prior != current)
                && !scan(&e.path).is_ok_and(|row| row.id == e.id)
            {
                continue;
            }
        }
        let key = if let Some(key) = original.get(&pk) {
            key.clone()
        } else {
            if !e.path.is_file() {
                continue;
            }
            let key = if native {
                format!("rb:bp-{}", e.id)
            } else {
                e.id.to_string()
            };
            if !items.contains_key(&key) {
                let fields = local_fields(e);
                items.insert(
                    key.clone(),
                    Exported {
                        fields,
                        ..Default::default()
                    },
                );
                extra.insert(key.clone());
            }
            key
        };
        if is_pinned || preferred {
            chosen.insert(id.clone(), key.clone());
        }
        if preferred
            && let Some(pick) = choices.automatic.get(&id)
            && pick.edit == e.id
            && pick.anchor != e.id
            && pick.reason == "audio"
            && let Some(artist) = &pick.credit
            && let Some(row) = items.get_mut(&key)
            && get(&row.fields, "Artist").trim().is_empty()
        {
            row.fields.insert("Artist".into(), artist.clone());
        }
        edits.insert(key.clone(), e.id);
        candidates.entry(id).or_default().insert(pk, key);
    }

    let mut mapping = HashMap::new();
    for (id, mut keys) in remote {
        keys.sort();
        let options = candidates.get(&id);
        let mut reason = "missing";
        let target = match choices.pinned.get(&id) {
            Some(None) => {
                reason = "separate";
                None
            }
            Some(Some(_)) => {
                reason = "offline";
                chosen.get(&id).cloned()
            }
            None if choices.review.contains(&id) => {
                reason = "review";
                None
            }
            None if choices.automatic.contains_key(&id) => {
                reason = if chosen.contains_key(&id) {
                    "review"
                } else {
                    "offline"
                };
                chosen
                    .get(&id)
                    .filter(|k| {
                        keys.iter()
                            .all(|r| compatible(&items[r].fields, &items[*k].fields))
                    })
                    .cloned()
            }
            None if options.is_some() => {
                reason = "review";
                options
                    .filter(|c| c.len() == 1)
                    .and_then(|c| c.values().next())
                    .filter(|k| {
                        let m = &items[*k].fields;
                        keys.iter().all(|r| compatible(&items[r].fields, m))
                            && edits.get(*k).is_none_or(|e| !pinned.contains_key(e))
                    })
                    .cloned()
            }
            None => None,
        };
        let Some(key) = target.filter(|k| selected.insert(k.clone())) else {
            for k in keys {
                let row = items.get_mut(&k).unwrap();
                row.fields.insert("BeatportState".into(), reason.into());
                row.issue = match reason {
                    "review" => "Choose a local copy in Beatport",
                    "offline" => "File changed or offline. Reconnect its drive or choose another.",
                    "separate" => "Local copy unlinked",
                    _ => "No local file",
                }
                .into();
            }
            continue;
        };
        let mut file = items.remove(&key).unwrap();
        let automatic = choices
            .automatic
            .get(&id)
            .filter(|_| !choices.pinned.contains_key(&id));
        let shift = timing::offset(automatic, edits.get(&key));
        let mut seen: BTreeSet<_> = file.cues.iter().map(|c| (c.at, c.end, c.slot)).collect();
        for k in keys {
            let alias = items.remove(&k).unwrap();
            let agrees = compatible(&alias.fields, &file.fields);
            if native && agrees {
                grids
                    .entry(key.clone())
                    .or_default()
                    .push((k.clone(), shift));
            }
            mapping.insert(k, key.clone());
            if agrees {
                // Local grids and occupied pads take precedence. Rebase each
                // incoming mark before checking for duplicate positions.
                timing::grid(&mut file, &alias, shift);
                for mut c in alias.cues.into_iter().filter_map(|c| timing::cue(c, shift)) {
                    if seen.insert((c.at, c.end, c.slot)) {
                        if c.slot.is_some() && file.cues.iter().any(|v| v.slot == c.slot) {
                            c.slot = None;
                        }
                        file.cues.push(c);
                    }
                }
            }
        }
        file.fields.insert("BeatportID".into(), id.clone());
        file.fields.insert(
            "BeatportState".into(),
            if choices.pinned.contains_key(&id) {
                "linked"
            } else {
                "matched"
            }
            .into(),
        );
        if let Some(pick) = automatic {
            file.fields
                .insert("LocalMatch".into(), pick.reason.to_string());
        }
        if let Some(edit) = edits.get(&key) {
            file.fields.insert("BeatportEdit".into(), edit.to_string());
        }
        extra.remove(&key);
        items.insert(key, file);
    }
    for key in extra {
        items.remove(&key);
    }
    for list in lists {
        for key in &mut list.ids {
            if let Some(target) = mapping.get(key) {
                key.clone_from(target)
            }
        }
    }
    grids
}
