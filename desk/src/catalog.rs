//! The local catalogue's own rules, shared by both hosts: cue notes laid
//! over a track (manual fields, saved and hot cues, styles), where the deck
//! jumps for a cue, cue suggestions, beat jump sizes and admitting scanned
//! files. The host keeps the catalogue and saves it; imported cues (from a
//! linked library) arrive as a plain list.
use crate::field;
use anyhow::{Context, Result, bail, ensure};
use selecta_engine::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    sync::Arc,
};

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Cue {
    pub key: String,
    pub name: String,
    pub at: u64,
    pub end: Option<u64>,
    pub slot: Option<usize>,
    pub kind: String,
}

#[derive(Clone, Copy, Ord, PartialOrd, Eq, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Field {
    Title,
    Artist,
    Key,
    Grid,
    Phrases,
    Cue,
    Drop,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Ink {
    Red,
    Orange,
    Gold,
    Mint,
    Sky,
    Violet,
    Pink,
    Light,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Symbol {
    Mark,
    Drop,
    Drums,
    Vocal,
    Loop,
    Leave,
    Star,
    Rise,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct CueStyle {
    pub ink: Ink,
    pub icon: Symbol,
}
#[derive(Default, Serialize, Deserialize)]
pub struct Notes {
    // Older profiles only recorded that an edit was made. In this case
    // keep their complete row until we can distinguish the original fields.
    pub manual: bool,
    #[serde(default)]
    pub pinned: BTreeSet<Field>,
    pub cues: Vec<Cue>,
    pub hidden: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub styles: HashMap<String, CueStyle>,
}
impl Notes {
    pub fn remember(&mut self, before: &Entry, after: &Entry) {
        if self.manual && self.pinned.is_empty() {
            return;
        }
        for (key, changed) in [
            (Field::Title, before.title != after.title),
            (Field::Artist, before.artist != after.artist),
            (Field::Key, before.key != after.key),
            // The downbeat and tempo form one straight grid.
            (
                Field::Grid,
                !before.tagged
                    || before.marks.bpm != after.marks.bpm
                    || before.marks.grid != after.marks.grid,
            ),
            (
                Field::Phrases,
                before.marks.bar_offset != after.marks.bar_offset
                    || before.marks.phrase_offset != after.marks.phrase_offset,
            ),
            (Field::Cue, before.marks.cue != after.marks.cue),
            (Field::Drop, before.marks.drop != after.marks.drop),
        ] {
            if changed {
                self.pinned.insert(key);
            }
        }
        self.manual = !self.pinned.is_empty();
    }
    pub fn keeps(&self, field: Field) -> bool {
        self.manual && (self.pinned.is_empty() || self.pinned.contains(&field))
    }
    pub fn apply(&self, old: &Entry, refreshed: &mut Entry) {
        let keep = |field| self.keeps(field);
        if keep(Field::Title) {
            refreshed.title.clone_from(&old.title);
        }
        if keep(Field::Artist) {
            refreshed.artist.clone_from(&old.artist);
        }
        if keep(Field::Key) {
            refreshed.key.clone_from(&old.key);
        }
        if keep(Field::Grid) {
            refreshed.tagged = old.tagged;
            refreshed.has_grid = old.has_grid;
            refreshed.marks.bpm = old.marks.bpm;
            refreshed.marks.grid = old.marks.grid;
        }
        if keep(Field::Phrases) {
            refreshed.marks.bar_offset = old.marks.bar_offset;
            refreshed.marks.phrase_offset = old.marks.phrase_offset;
        }
        if keep(Field::Cue) {
            refreshed.marks.cue = old.marks.cue;
        }
        if keep(Field::Drop) {
            refreshed.marks.drop = old.marks.drop;
        }
    }
}
/// Each track's notes, by edit.
pub type Local = HashMap<Id, Notes>;

/// The same track can be on two decks with different saved or recalled
/// grids. Only borrow grid provenance from the row if it still matches.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum CueBasis {
    Detected,
    Grid,
    Phrases,
}
pub fn cue_basis(
    marks: Marks,
    entry: &Entry,
    notes: Option<&Notes>,
    linked_grid: bool,
) -> CueBasis {
    let same = entry.marks.bpm == marks.bpm && entry.marks.grid == marks.grid;
    if marks.bar_offset != 0
        || marks.phrase_offset != 0
        || (same
            && entry.marks.bar_offset == marks.bar_offset
            && entry.marks.phrase_offset == marks.phrase_offset
            && notes.is_some_and(|n| n.keeps(Field::Phrases)))
    {
        CueBasis::Phrases
    } else if marks.grid != 0.
        || (same && (entry.has_grid || linked_grid || notes.is_some_and(|n| n.keeps(Field::Grid))))
    {
        CueBasis::Grid
    } else {
        CueBasis::Detected
    }
}
/// Persist only the grid accepted at load time. An edited row, even on the
/// other deck, always wins. True when the row took the measured grid.
pub fn adopt(
    draft: Option<&rhythm::Analysis>,
    deck: Marks,
    marks: Marks,
    e: &mut Entry,
    notes: Option<&Notes>,
    linked: bool,
) -> bool {
    if let Some(a) = draft
        && a.recommended
        && deck == marks
        && marks == a.grid_for(Marks::default())
        && !notes.is_some_and(|n| n.manual)
        && !linked
        && !e.tagged
        && e.marks == Marks::default()
    {
        e.marks = marks;
        e.tagged = true;
        e.has_grid = true;
        e.meta.insert("SelectaGridSource".into(), "selecta".into());
        return true;
    }
    false
}
/// What `analysis` answers for a loaded edit: the measurement and the cue
/// suggestions on its grid, or the detected ones.
pub fn suggestions(
    clip: &Clip,
    marks: Marks,
    basis: CueBasis,
    draft: Option<Arc<rhythm::Analysis>>,
) -> Value {
    let cues = if basis != CueBasis::Detected {
        rhythm::cues_for_grid(
            &clip.peaks,
            Clip::peak_stride(clip.data.len()),
            clip.data.len(),
            marks,
            basis == CueBasis::Phrases,
        )
        .unwrap_or_default()
    } else {
        draft.as_ref().map_or_else(Vec::new, |a| a.cues.clone())
    };
    json!({"analysis":draft,"suggestions":cues, "onGrid":basis!=CueBasis::Detected})
}

pub fn nearest_memory_beat(d: &Deck) -> u64 {
    // Keep the cue on a real beat even where the closest grid line lies
    // just before the start or beyond the end of this edit.
    let last = d.length.saturating_sub(1) as f64;
    let mut at = d.marks.snap(d.pos.clamp(0., last));
    if at.round() < 0. {
        at += beat(d.marks.bpm);
    } else if at.round() > last {
        at -= beat(d.marks.bpm);
    }
    at.round().clamp(0., last) as u64
}

pub fn select_point(i: usize, d: &Deck, point: &Cue) -> Result<Change> {
    ensure!(
        point.at < d.length as u64
            && point
                .end
                .is_none_or(|f| f > point.at && f <= d.length as u64),
        "Cue is outside this exact edit"
    );
    let mut change = Change::new(
        i,
        if point.end.is_some() {
            Op::CueLoop
        } else {
            Op::Seek
        },
        point.at as f64,
    )
    .on(d);
    change.loop_end = point.end;
    Ok(change)
}

/// The cue on a pad: the track's own first, then an imported one not hidden.
pub fn point<'a>(
    local: &'a Local,
    mut imported: impl Iterator<Item = &'a Cue>,
    id: Id,
    slot: usize,
) -> Option<&'a Cue> {
    let notes = local.get(&id);
    if let Some(c) = notes.and_then(|n| n.cues.iter().find(|c| c.slot == Some(slot))) {
        return Some(c);
    }
    imported.find(|c| c.slot == Some(slot) && !notes.is_some_and(|n| n.hidden.contains(&c.key)))
}
pub fn add_cue(
    local: &mut Local,
    id: Id,
    at: u64,
    slot: Option<usize>,
    name: String,
) -> Result<()> {
    ensure!(slot.is_none_or(|p| p < 16), "Unknown pad");
    let notes = local.entry(id).or_default();
    ensure!(
        !notes.cues.iter().any(|c| if let Some(i) = slot {
            c.slot == Some(i)
        } else {
            c.slot.is_none() && c.at == at
        }),
        "Cue already exists"
    );
    notes.cues.push(Cue {
        key: format!("mine-{:016x}", rand::random::<u64>()),
        name: name.trim().chars().take(128).collect(),
        at,
        end: None,
        slot,
        kind: "cue".into(),
    });
    notes.cues.sort_by_key(|c| c.at);
    Ok(())
}
/// `external`: the key belongs to an imported cue.
pub fn style_cue(
    local: &mut Local,
    external: bool,
    id: Id,
    key: &str,
    style: Option<CueStyle>,
) -> Result<()> {
    let notes = local.entry(id).or_default();
    ensure!(
        external || notes.cues.iter().any(|c| c.key == key),
        "Cue not found"
    );
    if let Some(art) = style {
        notes.styles.insert(key.into(), art);
    } else {
        notes.styles.remove(key);
    }
    Ok(())
}
/// `external`: the key belongs to an imported cue.
pub fn change_cue(
    local: &mut Local,
    external: bool,
    id: Id,
    key: &str,
    action: &str,
    name: &str,
) -> Result<()> {
    let notes = local.entry(id).or_default();
    match action {
        "hide" if external => {
            notes.hidden.insert(key.to_string());
        }
        "restore" if external => {
            notes.hidden.remove(key);
        }
        "remove" if !external => {
            ensure!(notes.cues.iter().any(|p| p.key == key), "Cue not found");
            notes.cues.retain(|c| c.key != key);
            notes.styles.remove(key);
        }
        "rename" if !external => {
            notes
                .cues
                .iter_mut()
                .find(|c| c.key == key)
                .context("Cue not found")?
                .name = name.trim().chars().take(128).collect();
        }
        _ => bail!("Imported cues can only be hidden or restored"),
    }
    Ok(())
}

/// A hot cue pad: jump to its cue (Some), or save one at the playhead
/// (None; the host saves the catalogue).
pub fn hot_pad(
    local: &mut Local,
    imported: &[Cue],
    i: usize,
    d: &Deck,
    pad: usize,
    shift: bool,
) -> Result<Option<Change>> {
    if let Some(p) = point(local, imported.iter(), d.id, pad) {
        return Ok(Some(select_point(i, d, p)?));
    }
    ensure!(!shift, "No cue saved here");
    ensure!(
        d.pos.round() < d.length as f64,
        "Choose a point inside the track"
    );
    add_cue(
        local,
        d.id,
        d.pos.round() as u64,
        Some(pad),
        format!("Hot cue {}", pad + 1),
    )?;
    Ok(None)
}
/// A memory cue on the nearest beat. False when this beat already has one:
/// a repeated press keeps the cue, including its name and color.
pub fn memory_cue(local: &mut Local, d: &Deck) -> Result<bool> {
    let at = nearest_memory_beat(d);
    if local
        .get(&d.id)
        .is_some_and(|notes| notes.cues.iter().any(|c| c.slot.is_none() && c.at == at))
    {
        return Ok(false);
    }
    add_cue(local, d.id, at, None, String::new())?;
    Ok(true)
}
/// The next or previous cue (or hot cue) from the playhead on a prepared deck.
pub fn adjacent<'a>(
    local: &'a Local,
    imported: impl Iterator<Item = &'a Cue>,
    i: usize,
    d: &Deck,
    forward: bool,
    hot_only: bool,
) -> Result<Change> {
    let notes = local.get(&d.id);
    let valid = |at: f64| {
        at >= 0.
            && at < d.length as f64
            && if forward {
                at > d.pos + 1.
            } else {
                at < d.pos - 1.
            }
    };
    let cue = imported
        .filter(|c| {
            !notes.is_some_and(|n| {
                n.hidden.contains(&c.key)
                    || (c.slot.is_some() && n.cues.iter().any(|other| other.slot == c.slot))
            })
        })
        .chain(notes.into_iter().flat_map(|n| n.cues.iter()))
        .filter(|c| hot_only == c.slot.is_some() && valid(c.at as f64))
        .min_by_key(|c| c.at.abs_diff(d.pos.round() as u64));
    let legacy = [
        Some(d.marks.cue),
        (d.marks.drop > 0.).then_some(d.marks.drop),
    ]
    .into_iter()
    .flatten()
    .filter(|at| !hot_only && valid(*at))
    .min_by(|a, b| (a - d.pos).abs().total_cmp(&(b - d.pos).abs()));
    Ok(match (cue, legacy) {
        (Some(point), Some(at)) if (point.at as f64 - d.pos).abs() > (at - d.pos).abs() => {
            Change::new(i, Op::Seek, at).on(d)
        }
        (Some(point), _) => select_point(i, d, point)?,
        (None, Some(at)) => Change::new(i, Op::Seek, at).on(d),
        (None, None) if hot_only => bail!("No further hot cue in that direction"),
        _ => bail!("No further memory cue in that direction"),
    })
}
/// A `cues` request other than "memory" on a prepared deck: Some(change)
/// to go to a cue, None when the notes changed (the host saves them).
pub fn cue_edit(
    local: &mut Local,
    imported: &[Cue],
    i: usize,
    d: &Deck,
    v: &Value,
) -> Result<Option<Change>> {
    let key = v["key"].as_str().unwrap_or_default();
    let name = v["name"].as_str().unwrap_or_default();
    let action = v["action"].as_str().unwrap_or_default();
    let external = imported.iter().any(|c| c.key == key);
    match action {
        "go" => {
            let p = local
                .get(&d.id)
                .and_then(|n| n.cues.iter().find(|c| c.key == key))
                .or_else(|| imported.iter().find(|c| c.key == key))
                .context("Cue not found")?;
            return Ok(Some(select_point(i, d, p)?));
        }
        "store" => {
            let at = if v.get("at").is_some() {
                field::<u64>(v, "at")?
            } else {
                d.pos.round() as u64
            };
            ensure!(at < d.length as u64, "Choose a point inside the track");
            let slot = if v["slot"].is_null() {
                None
            } else {
                Some(field(v, "slot")?)
            };
            add_cue(local, d.id, at, slot, name.to_owned())?
        }
        "style" => style_cue(local, external, d.id, key, field(v, "style")?)?,
        _ => change_cue(local, external, d.id, key, action, name)?,
    }
    Ok(None)
}

/// A `pads` request: beat jump sizes for both pages, from `current`.
pub fn jumps(v: &Value, current: [[i16; 8]; 2]) -> Result<[[i16; 8]; 2]> {
    let jumps = field::<[i16; 8]>(v, "jumps")?;
    ensure!(
        jumps.iter().all(|x| (-512..=512).contains(x) && *x != 0),
        "Use non-zero jumps from -512 to 512 beats"
    );
    let other: Option<[i16; 8]> = v.get("jumps2").map(|_| field(v, "jumps2")).transpose()?;
    ensure!(
        other.is_none_or(|j| j.iter().all(|x| (-512..=512).contains(x) && *x != 0)),
        "Check the second page of jumps"
    );
    Ok(match v["page"].as_u64().unwrap_or(0) {
        0 => [jumps, other.unwrap_or(current[1])],
        1 => [current[0], jumps],
        _ => bail!("Unknown jump page"),
    })
}

/// A scanned file joins the library. The exact file is re-linked if its
/// edit is already known, keeping edits and marks. True if it is new.
pub fn admit(entries: &mut HashMap<Id, Entry>, entry: Entry) -> bool {
    match entries.entry(entry.id) {
        std::collections::hash_map::Entry::Occupied(mut prev) => {
            prev.get_mut().path = entry.path;
            false
        }
        std::collections::hash_map::Entry::Vacant(slot) => {
            slot.insert(entry);
            true
        }
    }
}
