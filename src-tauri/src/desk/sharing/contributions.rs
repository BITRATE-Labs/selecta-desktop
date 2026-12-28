//! Only tracks deliberately submitted to a shared playlist get a shareable
//! label. Ordinary external references stay local to the owner.
use super::*;
use selecta_desk::sharing::{Contribution, PlaylistResult as Outcome, Track};
use selecta_room::playlists::{Edit, Labels};
use std::collections::HashSet;

pub(super) fn offer(desk: &Desk, id: Id) -> Result<Contribution> {
    let t = catalogue::song(desk, id).context("Choose unlocked tracks on this computer")?;
    Ok(Contribution {
        id,
        title: t.title,
        artist: t.artist,
        key: t.key,
        bpm: t.tagged.then_some(t.marks.bpm),
        seconds: t.seconds,
    })
}

fn label(t: Contribution, device: &str) -> HashMap<String, String> {
    let number = |v: Option<f64>, min, max| {
        v.filter(|n| (min..=max).contains(n))
            .map(|x| x.to_string())
            .unwrap_or_default()
    };
    [
        ("title".into(), catalogue::label(&t.title, 160)),
        ("artist".into(), catalogue::label(&t.artist, 160)),
        ("key".into(), catalogue::label(&t.key, 24)),
        ("bpm".into(), number(t.bpm, 30.0, 360.0)),
        ("seconds".into(), number(t.seconds, 0.0, 86_400.0)),
        ("from".into(), device.to_owned()),
    ]
    .into()
}

fn stamp(scope: &str) -> String {
    format!("submitted:{scope}")
}

pub(super) fn submitted(cat: &catalog::Catalog, scope: &str, id: &str, row: &str) -> bool {
    cat.playlist_references
        .get(id)
        .and_then(|l| l.get(&stamp(scope)))
        .is_some_and(|saved| saved == row)
}

pub(super) fn reference(
    desk: &Desk,
    suppliers: &HashMap<Id, Actor>,
    scope: &str,
    id: Id,
    row: &str,
) -> Option<Track> {
    let data = desk.data.lock();
    let cat = &data.catalog;
    let raw = id.to_string();
    if !submitted(cat, scope, &raw, row)
        || !cat.visible_edit(id)
        || desk.lib.entries.read().contains_key(&id)
    {
        return None;
    }
    let fields = cat.playlist_references.get(&raw)?;
    let supplier = suppliers
        .get(&id)
        .copied()
        .map(String::from)
        .unwrap_or_default();
    let text = |key, max| catalogue::label(fields.get(key).map_or("", String::as_str), max);
    let bpm = fields.get("bpm").and_then(|v| v.parse().ok());
    Some(Track {
        id,
        title: text("title", 160),
        artist: text("artist", 160),
        key: text("key", 24),
        marks: selecta_engine::Marks {
            bpm: bpm.unwrap_or(selecta_engine::Marks::default().bpm),
            ..Default::default()
        },
        tagged: bpm.is_some(),
        has_grid: false,
        seconds: fields.get("seconds").and_then(|v| v.parse().ok()),
        room_row: Some(row.to_owned()),
        supplier: Some(supplier),
    })
}

fn source_label(
    cat: &catalog::Catalog,
    raw: &str,
    incoming: HashMap<String, String>,
) -> Result<HashMap<String, String>> {
    let Some(old) = cat.playlist_references.get(raw) else {
        return Ok(incoming);
    };
    ensure!(
        old.get("from") == incoming.get("from"),
        "Another source already supplies this track"
    );
    Ok(old.clone())
}

fn remember_sources(cat: &mut catalog::Catalog, scope: &str, mut pending: Labels) -> Result<()> {
    let list = cat
        .playlists
        .iter()
        .find(|l| l.key == scope)
        .context("Playlist unavailable")?;
    for (id, row) in list.ids.iter().zip(&list.rows) {
        if let Some(mut label) = pending.remove(id) {
            label.insert(stamp(scope), row.clone());
            cat.playlist_references.insert(id.clone(), label);
        }
    }
    Ok(())
}

/// Validate and store the entire batch under the same lock used by local
/// edits. In particular, don't replace the list the guest saw earlier.
pub(super) fn append(
    desk: &Desk,
    scope: &str,
    peer: &mut Peer,
    ids: Vec<Id>,
    tracks: Vec<Contribution>,
) -> Result<Outcome> {
    ensure!(
        scope.starts_with("mine-") && (1..=128).contains(&ids.len()),
        "Choose a playlist and up to 128 tracks"
    );
    ensure!(
        tracks.is_empty()
            || (tracks.len() == ids.len() && tracks.iter().zip(&ids).all(|(t, id)| t.id == *id)),
        "Invalid track list"
    );
    let mut labels = Labels::new();
    if !tracks.is_empty() {
        let device = peer.device.as_ref().context("Wait for the DJ to connect")?;
        for t in tracks {
            labels.insert(t.id.to_string(), label(t, device));
        }
    }
    let mut items = vec![];
    let mut distinct = HashSet::new();
    for id in ids {
        if distinct.insert(id) {
            let path = catalogue::entry(desk, id).map(|row| row.path);
            ensure!(
                path.is_some() || labels.contains_key(&id.to_string()),
                "Track unavailable"
            );
            items.push((id, path));
        }
    }
    let mut offered = vec![];
    let changed = desk.change_playlists(|cat| {
        let list = cat
            .public_lists()
            .find(|l| l.key == scope)
            .context("Playlist unavailable")?;
        let mut seen: HashSet<_> = list.ids.iter().cloned().collect();
        let mut pending = Labels::new();
        let mut added = vec![];
        let entries = desk.lib.entries.read();
        for (id, path) in items {
            ensure!(cat.visible_edit(id), "Track unavailable");
            let raw = id.to_string();
            if let Some(path) = path {
                ensure!(
                    entries.get(&id).is_some_and(|e| e.path == path),
                    "Track unavailable"
                );
            } else {
                ensure!(!entries.contains_key(&id), "Track unavailable");
                let incoming = labels.remove(&raw).context("Choose a local track")?;
                let fields = source_label(cat, &raw, incoming)?;
                if !seen.contains(&raw) || fields.contains_key(&stamp(scope)) {
                    offered.push(id);
                    pending.insert(raw.clone(), fields);
                }
            }
            if seen.insert(raw.clone()) {
                added.push(raw);
            }
        }
        drop(entries);
        if added.is_empty() {
            return Ok(false);
        }
        ensure!(
            seen.len() <= 100_000 && list.ids.len() + added.len() <= 100_000,
            "Playlist full"
        );
        Edit::Insert {
            key: scope.into(),
            ids: added,
            anchor: None,
            allow_duplicates: false,
            labels: pending.clone(),
        }
        .apply(&mut cat.playlists, &[], &desk.lib, String::new())?;
        remember_sources(cat, scope, pending)?;
        Ok(true)
    })?;
    let previous = peer.accepted.len();
    peer.accepted.extend(offered);
    if changed || previous != peer.accepted.len() {
        desk.generation.fetch_add(1, Ordering::Release);
        desk.clear_previews();
        return Ok(Outcome::Saved);
    }
    Ok(Outcome::Duplicate)
}
