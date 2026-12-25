//! The local catalogue's own rules, shared by both hosts: cue notes laid
//! over a track (manual fields, saved and hot cues, styles), where the deck
//! jumps for a cue, cue suggestions, beat jump sizes and admitting scanned
//! files. The host keeps the catalogue and saves it; imported cues (from a
//! linked library) arrive as a plain list.
use crate::field;
use anyhow::{Context, Result, bail, ensure};
use selecta_engine::phrases::{self, PhraseOverride};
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
    /// The look an imported cue arrived with. The DJ's own choice wins.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub art: Option<CueStyle>,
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
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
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
    // Missing means the device may still have legacy edits to import.
    // An explicit empty list is a durable reset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phrases: Option<Vec<PhraseOverride>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_drop: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phrase_anchor: Option<u64>,
}
impl Notes {
    /// Add what an older version of the same recording had and this one
    /// doesn't. True if cues or phrases already here kept the older ones out.
    pub fn inherit(&mut self, older: &Notes, old: &Entry, new: &mut Entry) -> bool {
        let fields: BTreeSet<_> = [
            Field::Title,
            Field::Artist,
            Field::Key,
            Field::Grid,
            Field::Phrases,
            Field::Cue,
            Field::Drop,
        ]
        .into_iter()
        .filter(|f| older.keeps(*f) && !self.keeps(*f))
        .collect();
        if !fields.is_empty() {
            let part = Notes {
                manual: true,
                pinned: fields,
                ..Default::default()
            };
            part.apply(old, new);
            self.manual = true;
            self.pinned.extend(part.pinned);
        }
        let mut stayed = false;
        if self.cues.is_empty() {
            self.cues.clone_from(&older.cues);
            self.hidden.extend(older.hidden.iter().cloned());
            for (key, style) in &older.styles {
                self.styles.entry(key.clone()).or_insert(*style);
            }
        } else {
            stayed |= !older.cues.is_empty() && older.cues != self.cues;
        }
        if self.phrases.is_none() {
            self.phrases.clone_from(&older.phrases);
            self.primary_drop = older.primary_drop;
            self.phrase_anchor = older.phrase_anchor;
        } else {
            stayed |= older.phrases.as_ref().is_some_and(|p| !p.is_empty())
                && older.phrases != self.phrases;
        }
        stayed
    }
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

pub struct TrackEdit {
    pub id: Id,
    pub marks: Marks,
    pub phrases: Option<Vec<PhraseOverride>>,
    primary: Option<u64>,
    phrases_only: bool,
    anchor: Option<Option<u64>>,
}

impl TrackEdit {
    pub fn parse(v: &Value, d: &Deck) -> Result<Self> {
        let phrases_only = v["cmd"] == "cues";
        let mut marks: Marks = if phrases_only {
            d.marks
        } else {
            field(v, "marks")?
        };
        let mut primary = None;
        let phrases = if phrases_only || v.get("phrases").is_some() {
            let edits: Vec<PhraseOverride> = field(v, "phrases")?;
            for edit in &edits {
                edit.validate(d.length as u64)?;
            }
            primary = if v.get("primary_drop").is_some() {
                field(v, "primary_drop")?
            } else if edits.is_empty() {
                None
            } else {
                let chosen = (marks.drop > 0.).then_some(marks.drop.round() as u64);
                moved_drop(&edits, chosen).or(chosen)
            };
            marks.drop = primary.unwrap_or(0) as f64;
            Some(edits)
        } else {
            None
        };
        let anchor = if v.get("phrase_anchor").is_some() {
            let at: Option<u64> = field(v, "phrase_anchor")?;
            validate_anchor(at, phrases.as_deref().unwrap_or_default())?;
            Some(at)
        } else {
            None
        };
        marks.validate(d.length)?;
        Ok(Self {
            id: d.id,
            marks,
            phrases,
            primary,
            phrases_only,
            anchor,
        })
    }
    pub fn apply(self, e: &mut Entry, notes: &mut Notes, v: &Value) {
        if self.phrases_only {
            // A cue correction must not adopt a recalled grid or tag an unmeasured file.
            e.marks.drop = self.marks.drop;
        } else {
            let before = e.clone();
            crate::edited(e, self.marks, v);
            notes.remember(&before, e);
        }
        if let Some(edits) = self.phrases {
            notes.phrase_anchor = self
                .anchor
                .unwrap_or(notes.phrase_anchor)
                .filter(|at| validate_anchor(Some(*at), &edits).is_ok());
            notes.phrases = Some(edits);
            notes.primary_drop = self.primary;
        }
    }
}

fn moved_drop(edits: &[PhraseOverride], chosen: Option<u64>) -> Option<u64> {
    let at = chosen?;
    edits
        .iter()
        .find(|edit| {
            edit.original
                .is_some_and(|a| a.at == at && a.kind.is_none_or(|k| k == phrases::Kind::Drop))
        })
        .and_then(|edit| edit.replacement)
        .filter(|m| m.kind == phrases::Kind::Drop)
        .map(|m| m.at)
}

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
/// Snapshot only the visible hints and decisions, then release catalogue
/// locks before running either grid's detector or resolver.
#[derive(Default)]
pub struct PhraseInputs {
    anchor: Option<u64>,
    labels: Vec<(u64, String)>,
    edits: Option<Vec<PhraseOverride>>,
    primary: Option<u64>,
}
impl PhraseInputs {
    pub fn new<'a>(notes: Option<&'a Notes>, imported: impl Iterator<Item = &'a Cue>) -> Self {
        let local = notes.into_iter().flat_map(|n| n.cues.iter());
        let visible = imported.filter(|c| {
            !notes.is_some_and(|n| {
                n.hidden.contains(&c.key)
                    || (c.slot.is_some() && n.cues.iter().any(|q| q.slot == c.slot))
            })
        });
        Self {
            labels: visible
                .chain(local)
                .filter(|c| !c.name.is_empty())
                .map(|c| (c.at, c.name.clone()))
                .collect(),
            anchor: notes.and_then(|n| n.phrase_anchor),
            edits: notes.and_then(|n| n.phrases.clone()),
            primary: notes.and_then(|n| n.primary_drop),
        }
    }
}

pub fn supplies_phrases(status: &selecta_room::Status, side: usize, id: Id) -> bool {
    status.role == Actor::Solo
        || status
            .group
            .as_ref()
            .and_then(|group| group.decks.get(side)?.as_ref())
            .is_some_and(|deck| deck.card.id == id && deck.cue_source == Some(status.role))
}

fn validate_anchor(anchor: Option<u64>, edits: &[PhraseOverride]) -> Result<()> {
    if let Some(at) = anchor {
        ensure!(
            edits
                .iter()
                .any(|e| e.replacement.is_some_and(|p| p.at == at)),
            "Choose an existing phrase marker"
        );
    }
    Ok(())
}

// Use a private copy for scoring bar boundaries and filling gaps. The deck's
// actual downbeat, transport, cue points and tempo never move.
fn anchored_grid(marks: Marks, at: u64) -> Marks {
    Marks {
        grid: at as f64,
        bar_offset: 0,
        phrase_offset: 0,
        ..marks
    }
}

pub fn preview_phrases(clip: &Clip, request: &Value, mut inputs: PhraseInputs) -> Result<Value> {
    let marks: Marks = field(request, "marks")?;
    marks.validate(clip.frames())?;
    let edits: Vec<PhraseOverride> = field(request, "phrases")?;
    for edit in &edits {
        edit.validate(clip.frames() as u64)?;
    }
    inputs.anchor = field(request, "phrase_anchor")?;
    validate_anchor(inputs.anchor, &edits)?;
    inputs.primary = field(request, "primary_drop")?;
    inputs.edits = Some(edits);
    let basis = if marks.bar_offset != 0 || marks.phrase_offset != 0 {
        CueBasis::Phrases
    } else {
        CueBasis::Grid
    };
    Ok(analysis(clip, marks, basis, None, inputs))
}

pub fn analysis(
    clip: &Clip,
    marks: Marks,
    basis: CueBasis,
    draft: Option<Arc<rhythm::Analysis>>,
    inputs: PhraseInputs,
) -> Value {
    let anchor = inputs.anchor.filter(|at| *at < clip.frames() as u64);
    let scoring = match anchor {
        Some(at) => anchored_grid(marks, at),
        None if basis == CueBasis::Grid => marks.for_phrase_analysis(),
        None => marks,
    };
    let cues = if anchor.is_some() || basis != CueBasis::Detected {
        rhythm::cues_for_grid(
            &clip.peaks,
            Clip::peak_stride(clip.data.len()),
            clip.data.len(),
            scoring,
            anchor.is_some() || basis == CueBasis::Phrases,
        )
        .unwrap_or_default()
    } else {
        draft.as_ref().map_or_else(Vec::new, |a| a.cues.clone())
    };
    let labels = inputs
        .labels
        .iter()
        .map(|(at, name)| (*at, name.as_str()))
        .collect::<Vec<_>>();
    let edits = inputs.edits.as_deref().unwrap_or_default();
    let resolve = |mut grid: Marks, has_grid, detections: &[rhythm::Suggestion]| {
        // After migration the scalar is only a choice among resolved drops.
        // Never reintroduce a moved or dismissed drop as an extra hint.
        if inputs.edits.is_some() {
            grid.drop = 0.;
        }
        phrases::resolve_with_review(
            &grid,
            has_grid,
            clip.frames() as u64,
            detections,
            &labels,
            edits,
        )
    };
    let (markers, review) = resolve(
        scoring,
        anchor.is_some()
            || basis != CueBasis::Detected
            || draft.as_ref().is_some_and(|a| a.recommended),
        &cues,
    );
    let chosen = inputs
        .primary
        .or_else(|| (marks.drop > 0.).then_some(marks.drop.round() as u64));
    let primary = phrases::primary_drop(&markers, moved_drop(edits, chosen).or(chosen));
    let mut measured = json!(draft);
    if let Some(a) = draft {
        if let Some(shift) = clip.mp3_grid_shift_ms(marks, &a) {
            measured["mp3_grid_shift_ms"] = json!(shift);
        }
        let (preview, _) = resolve(a.grid_for(marks), true, &a.cues);
        measured["phrases"] = json!(preview);
        measured.as_object_mut().unwrap().remove("cues");
    }
    json!({"analysis":measured,"phrases":markers,"primary_drop":primary,
           "phrase_review":review,"onGrid":basis!=CueBasis::Detected})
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
        art: None,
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

#[cfg(test)]
mod phrase_tests {
    use super::*;

    #[test]
    fn opening_memory_cue_uses_the_partial_first_downbeat() {
        let mut deck = Deck {
            length: 9_732_414,
            marks: Marks {
                bpm: 174.,
                grid: 66_167.,
                ..Default::default()
            },
            ..Default::default()
        };
        assert_eq!(nearest_memory_beat(&deck), 0);
        deck.marks.grid -= 500.;
        assert!(nearest_memory_beat(&deck) > 15_000);
    }

    #[test]
    fn untouched_and_reset_notes_remain_distinct_across_reopen() {
        let old = json!({"manual":false,"cues":[],"hidden":[]});
        let mut notes: Notes = serde_json::from_value(old).unwrap();
        assert!(json!(&notes).get("phrases").is_none());
        notes.phrases = Some(vec![]);
        let again: Notes = serde_json::from_value(json!(notes)).unwrap();
        assert_eq!(again.phrases, Some(vec![]));
    }

    #[test]
    fn phrase_anchor_is_independent_of_deck_timing_and_must_exist() {
        let marks = Marks {
            grid: 111.,
            bar_offset: 1,
            phrase_offset: 3,
            ..Default::default()
        };
        let anchor = 64 * beat(marks.bpm) as u64 + 321;
        let scoring = anchored_grid(marks, anchor);
        assert_eq!(marks.grid, 111.);
        assert_eq!(scoring.bpm, marks.bpm);
        let rows = phrases::resolve(&scoring, anchor * 3, &[], &[], &[]);
        assert_eq!(rows[0].at, 321);
        assert_eq!(rows[1].at, anchor);
        assert_eq!(rows[2].at, anchor * 2 - 321);
        let d = Deck {
            length: (anchor * 3) as usize,
            ..Default::default()
        };
        let mut v = json!({"cmd":"edit","marks":marks,"phrase_anchor":anchor,"phrases":[{"replacement":{"at":anchor,"kind":"drop","origin":"manual"}}]});
        let edit = TrackEdit::parse(&v, &d).unwrap();
        assert_eq!(edit.anchor, Some(Some(anchor)));
        assert_eq!(edit.marks, marks);
        v["phrase_anchor"] = json!(anchor + 1);
        assert!(TrackEdit::parse(&v, &d).is_err());
        v["phrase_anchor"] = Value::Null;
        assert_eq!(TrackEdit::parse(&v, &d).unwrap().anchor, Some(None));
    }

    #[test]
    fn anchor_preview_matches_reopened_notes_before_and_after_drop() {
        let marks = Marks {
            bpm: 180.,
            grid: 500.,
            ..Default::default()
        };
        let step = beat(marks.bpm) as usize;
        let length = 150 * step;
        let anchor = 70 * step + 500;
        let id = Id::default();
        let bins = length.div_ceil(Clip::peak_stride(length));
        let clip = Clip::with_peaks(id, vec![[0.; 2]; length], vec![[0; 4]; bins]).unwrap();
        let request = json!({"cmd":"edit","marks":marks,"phrase_anchor":anchor,"primary_drop":anchor,
          "phrases":[{"replacement":{"at":anchor,"kind":"drop","origin":"manual","bass_at":anchor+step*8}}]});
        let preview = preview_phrases(&clip, &request, PhraseInputs::default()).unwrap();
        let deck = Deck {
            id,
            length,
            marks,
            ..Default::default()
        };
        let mut entry = Entry {
            id,
            path: Default::default(),
            title: String::new(),
            artist: String::new(),
            key: String::new(),
            marks,
            tagged: true,
            has_grid: true,
            meta: Default::default(),
        };
        let mut notes = Notes::default();
        TrackEdit::parse(&request, &deck)
            .unwrap()
            .apply(&mut entry, &mut notes, &request);
        let reopened: Notes = serde_json::from_value(json!(notes)).unwrap();
        let actual = analysis(
            &clip,
            entry.marks,
            CueBasis::Grid,
            None,
            PhraseInputs::new(Some(&reopened), std::iter::empty()),
        );
        assert_eq!(actual["phrases"], preview["phrases"]);
        assert_eq!(actual["phrases"][0]["at"], anchor - 64 * step);
        assert_eq!(actual["phrases"][1]["bass_at"], anchor + 8 * step);
        assert_eq!(actual["phrases"][2]["at"], anchor + 64 * step);
        assert_eq!(entry.marks.grid, marks.grid);
        assert_eq!(actual["primary_drop"], anchor);
    }

    #[test]
    fn invalid_phrase_batch_is_rejected_before_dispatch() {
        let d = Deck {
            length: 100,
            ..Default::default()
        };
        let mut request = json!({"cmd":"cues","action":"phrases","primary_drop":0,"phrases":[
            {"original":{"at":10},"replacement":{"kind":"drop","at":0,"bass_at":12,"origin":"manual"}}
        ]});
        assert_eq!(TrackEdit::parse(&request, &d).unwrap().primary, Some(0));
        request["phrases"][0]["replacement"]["bass_at"] = json!(100);
        assert!(TrackEdit::parse(&request, &d).is_err());
    }
}
