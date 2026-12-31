//! The local catalogue's own rules, shared by both hosts: edits laid
//! over a track (manual fields, saved and hot cues, styles), where the deck
//! jumps for a cue, cue suggestions, beat jump sizes and admitting scanned
//! files. The host keeps the catalogue and saves it; imported cues (from a
//! linked library) arrive as a plain list.
mod cues;
mod markers;
mod preparation;
pub use preparation::Preparation;
pub mod tags;
mod walk;
use crate::{field, preferences::Stops, written::When};
use anyhow::{Context, Result, bail, ensure};
pub use cues::{add_cue, cue_jump, hot_pad, memory_cue, nearest_memory_beat, point, select_point};
pub use markers::{Batch, Put, State, changed_text, store_marker, track_note};
use selecta_engine::phrases::{self, PhraseOverride};
use selecta_engine::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
pub use walk::{Walk, adjacent, check_walk};

/// Unlock only the exact files in the confirmation. A row added while the
/// dialog is open is never part of that decision.
pub fn confirmed_unlock(v: &Value, members: impl Iterator<Item = String>) -> Result<Vec<Id>> {
    ensure!(
        v["private"] == false && v["action"] == "unlock_tracks",
        "Confirm which tracks to unlock"
    );
    let ids: Vec<Id> = field(v, "ids")?;
    ensure!(!ids.is_empty(), "Choose tracks to unlock");
    let mut pending: std::collections::HashSet<_> = ids.iter().map(Id::to_string).collect();
    ensure!(pending.len() == ids.len(), "Choose each track once");
    for member in members {
        pending.remove(&member);
        if pending.is_empty() {
            return Ok(ids);
        }
    }
    bail!("Playlist changed. Review the track locks again.")
}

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
    /// A pad can also be a memory cue. Unassigned cues always are.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub memory: bool,
}
impl Cue {
    pub fn is_memory(&self) -> bool {
        self.slot.is_none() || self.memory
    }
}

#[derive(Clone, Copy, Ord, PartialOrd, Eq, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Field {
    Title,
    Artist,
    Key,
    Grid,
    /// Read from 0.8.0 files, where it kept phrase offsets.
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
    #[serde(untagged)]
    Custom(crate::Rgb),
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
    Note,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FlagSide {
    Left,
    Right,
}
/// How much a marker matters on the waveform, in three steps.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineWeight {
    Thin,
    Bold,
    Top,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct CueStyle {
    pub ink: Ink,
    pub icon: Symbol,
    /// Where the flag goes. The waveform chooses until the DJ does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side: Option<FlagSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<LineWeight>,
}
impl CueStyle {
    pub fn new(ink: Ink, icon: Symbol) -> Self {
        Self {
            ink,
            icon,
            side: None,
            weight: None,
        }
    }
}

/// Private annotations live apart from playback edits. A place alone
/// creates neither a memory cue nor an edit to the track.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Notes {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub track: String,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub on: BTreeMap<String, Note>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub places: Vec<Cue>,
    /// An entry without content remembers a removal.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub when: BTreeMap<String, When>,
    /// A linked program can give the same cue a different key. Remember a
    /// unique match so a later move does not create a second cue.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub aliases: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub sound: String,
}
impl Notes {
    pub fn is_empty(&self) -> bool {
        self.track.is_empty()
            && self.on.is_empty()
            && self.places.is_empty()
            && self.when.is_empty()
            && self.aliases.is_empty()
            && self.sound.is_empty()
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Note {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hover: bool,
    /// Last imported position, in case the source drops the cue.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cue: Option<Cue>,
}

/// The grid a DJ chose for linked cue times. Later manual grid nudges
/// leave the resulting audio positions alone.
#[derive(Debug, Copy, Clone, PartialEq, Serialize, Deserialize)]
pub struct CueGrid {
    pub bpm: f64,
    pub grid: f64,
    pub length: u64,
}

/// Before adopting a measurement, retain the file's timing for comparison.
/// A tempo tag by itself is not a confirmed downbeat at frame zero.
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SourceGrid {
    pub bpm: f64,
    pub grid: f64,
    pub has_grid: bool,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Edits {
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_grid: Option<CueGrid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_grid: Option<SourceGrid>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub follows_linked: BTreeSet<Field>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub selecta_grid: bool,
}
impl Edits {
    /// Add what an older version of the same recording had and this one
    /// doesn't. True if cues or phrases already here kept the older ones out.
    pub fn inherit(&mut self, older: &Edits, old: &Entry, new: &mut Entry) -> bool {
        let fields: BTreeSet<_> = [
            Field::Title,
            Field::Artist,
            Field::Key,
            Field::Grid,
            Field::Cue,
            Field::Drop,
        ]
        .into_iter()
        .filter(|f| older.keeps(*f) && !self.keeps(*f))
        .collect();
        if !fields.is_empty() {
            let part = Edits {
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
                before.tagged != after.tagged
                    || before.marks.bpm != after.marks.bpm
                    || before.marks.grid != after.marks.grid,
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
        if keep(Field::Cue) {
            refreshed.marks.cue = old.marks.cue;
        }
        if keep(Field::Drop) {
            refreshed.marks.drop = old.marks.drop;
        }
    }
}
/// Playback edits, by track.
pub type Local = HashMap<Id, Edits>;

pub struct TrackEdit {
    pub id: Id,
    pub marks: Marks,
    pub phrases: Option<Vec<PhraseOverride>>,
    primary: Option<u64>,
    phrases_only: bool,
    anchor: Option<Option<u64>>,
    length: u64,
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
            length: d.length as u64,
        })
    }
    fn follow_linked(&self, before: &Entry, notes: &mut Edits, v: &Value) {
        for (field, changed) in [
            (Field::Cue, before.marks.cue != self.marks.cue),
            (Field::Drop, before.marks.drop != self.marks.drop),
        ] {
            if v["alignLinked"] == false || (changed && v["alignLinked"] != true) {
                notes.follows_linked.remove(&field);
            } else if v["alignLinked"] == true && changed && !notes.keeps(field) {
                notes.follows_linked.insert(field);
            }
        }
    }
    fn apply_grid(&self, e: &mut Entry, notes: &mut Edits, v: &Value) {
        let before = e.clone();
        if v["selectaGrid"] == true && !notes.keeps(Field::Grid) && e.has_tempo() {
            notes.source_grid.get_or_insert(SourceGrid {
                bpm: e.marks.bpm,
                grid: e.marks.grid,
                has_grid: e.gridded(),
            });
        }
        self.follow_linked(&before, notes, v);
        crate::edited(e, self.marks, v);
        if v["restoreGrid"] == true
            && let Some(source) = notes.source_grid
            && source.grid == e.marks.grid
            && source.bpm == e.marks.bpm
        {
            e.has_grid = source.has_grid;
            notes.source_grid = None;
        }
        notes.remember(&before, e);
        if crate::sets_grid(before.marks, self.marks, v) || before.marks.bpm != self.marks.bpm {
            notes.selecta_grid = v["selectaGrid"] == true;
        }
        if let Some(enabled) = v["alignLinked"].as_bool() {
            notes.linked_grid = enabled.then_some(CueGrid {
                grid: self.marks.grid,
                bpm: self.marks.bpm,
                length: self.length,
            });
        }
    }
    pub fn apply(self, e: &mut Entry, notes: &mut Edits, v: &Value) {
        if self.phrases_only {
            // A cue correction must not adopt a recalled grid or tag an unmeasured file.
            e.marks.drop = self.marks.drop;
        } else {
            self.apply_grid(e, notes, v);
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

/// Whether a deck plays on a known grid, not on a measured one. The same
/// track can be on two decks with different saved or recalled grids. Only
/// borrow grid provenance from the row if it still matches.
pub fn on_grid(marks: Marks, entry: &Entry, notes: Option<&Edits>, linked_grid: bool) -> bool {
    let same = entry.marks.bpm == marks.bpm && entry.marks.grid == marks.grid;
    marks.grid != 0.
        || (same && (entry.has_grid || linked_grid || notes.is_some_and(|n| n.keeps(Field::Grid))))
}
/// Imported cues keep their order, including several on one pad. Only the
/// DJ's own assignment of that pad covers them.
pub fn visible<'a>(
    mine: Option<&'a Edits>,
    imported: impl Iterator<Item = &'a Cue>,
) -> impl Iterator<Item = &'a Cue> {
    imported
        .filter(move |c| {
            !mine.is_some_and(|n| {
                n.hidden.contains(&c.key)
                    || n.cues
                        .iter()
                        .any(|q| q.key == c.key || (c.slot.is_some() && q.slot == c.slot))
            })
        })
        .chain(mine.into_iter().flat_map(|n| &n.cues))
}

/// The window computes sections and full phrase starts together. Key both
/// to the loaded revision so a late response cannot replace a new track.
#[derive(Clone, Default, Debug, PartialEq)]
pub struct PhraseLines {
    pub id: Id,
    pub rev: u64,
    pub lines: Vec<u64>,
    pub sections: Vec<u64>,
    /// Actual in-section markers, including delayed bass hits. Do not turn
    /// estimated guide ticks between markers into extra stops.
    pub phrases: Vec<u64>,
    /// Half-open drop sections, including their intervening phrase lines.
    pub drops: Vec<[u64; 2]>,
    /// The deck's imported memory positions, before and after alignment.
    pub memory_beats: BTreeMap<u64, u64>,
}
impl PhraseLines {
    pub fn read(deck: &Deck, v: &Value) -> Result<Option<Self>> {
        let id: Id = field(v, "id")?;
        let rev: u64 = field(v, "rev")?;
        if !deck.ready() || (deck.id, deck.rev) != (id, rev) {
            return Ok(None);
        }
        let sections: Vec<u64> = v
            .get("sections")
            .map(|_| field(v, "sections"))
            .transpose()?
            .unwrap_or_default();
        let mut phrases: Vec<_> = v
            .get("markers")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .flat_map(|p| [p["at"].as_u64(), p["bass_at"].as_u64()])
            .flatten()
            .filter(|at| !sections.contains(at) && *at < deck.length as u64)
            .collect();
        phrases.sort_unstable();
        phrases.dedup();
        Ok(Some(Self {
            id,
            rev,
            sections,
            phrases,
            lines: field(v, "lines")?,
            memory_beats: v
                .get("memory_beats")
                .map(|_| field(v, "memory_beats"))
                .transpose()?
                .unwrap_or_else(Vec::<(u64, u64)>::new)
                .into_iter()
                .collect(),
            drops: v
                .get("drops")
                .map(|_| field(v, "drops"))
                .transpose()?
                .unwrap_or_default(),
        }))
    }

    fn memory_beat(&self, d: &Deck, from: u64) -> Option<u64> {
        let &at = self.memory_beats.get(&from)?;
        let window = (HZ * 0.05).min(beat(d.marks.bpm) / 6.);
        ((self.id, self.rev) == (d.id, d.rev)
            && d.has_grid != Some(false)
            && at < d.length as u64
            && from < d.length as u64
            && from.abs_diff(at) as f64 <= window
            && (d.marks.snap(from as f64).round() - at as f64).abs() <= 1.)
            .then_some(at)
    }

    /// Work on the deck's copy only. Marker edits and restore always read
    /// the unmodified import, even while auditioning a different grid.
    pub fn align_memories(&self, d: &Deck, cues: &mut [Cue]) {
        for cue in cues {
            if cue.slot.is_none()
                && cue.end.is_none()
                && !matches!(cue.kind.as_str(), "loop" | "load")
                && let Some(at) = self.memory_beat(d, cue.at)
            {
                cue.at = at;
            }
        }
    }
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
    pub fn new<'a>(notes: Option<&'a Edits>, imported: impl Iterator<Item = &'a Cue>) -> Self {
        Self {
            labels: visible(notes, imported)
                .filter(|c| !c.name.is_empty())
                .map(|c| (c.at, c.name.clone()))
                .collect(),
            anchor: notes.and_then(|n| n.phrase_anchor),
            edits: notes.and_then(|n| n.phrases.clone()),
            primary: notes.and_then(|n| n.primary_drop),
        }
    }
    pub fn labels(&self) -> Vec<(u64, &str)> {
        self.labels
            .iter()
            .map(|(at, name)| (*at, name.as_str()))
            .collect()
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
    Ok(analysis(clip, marks, true, None, inputs))
}

pub fn analysis(
    clip: &Clip,
    marks: Marks,
    on_grid: bool,
    draft: Option<rhythm::Measured>,
    inputs: PhraseInputs,
) -> Value {
    let draft = draft.map(rhythm::Measured::suggestion);
    let anchor = inputs.anchor.filter(|at| *at < clip.frames() as u64);
    let scoring = anchor.map_or(marks, |at| anchored_grid(marks, at));
    let on_line = anchor.is_some() || on_grid;
    let cues = if on_line {
        rhythm::cues_for_grid(
            &clip.peaks,
            Clip::peak_stride(clip.data.len()),
            clip.data.len(),
            scoring,
            anchor.is_some(),
        )
        .unwrap_or_default()
    } else {
        draft.as_ref().map_or_else(Vec::new, |a| a.cues.clone())
    };
    let labels = inputs.labels();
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
        on_line || draft.as_ref().is_some_and(|a| a.recommended),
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
    // A skip or two is nothing to tell. From one second on, say how much.
    let damaged = (clip.lost >= RATE as usize).then_some(clip.lost as f64 / HZ);
    json!({"analysis":measured,"phrases":markers,"primary_drop":primary,
           "phrase_review":review,"onGrid":on_grid,"damaged_seconds":damaged})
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
mod marker_tests {
    use super::*;

    #[test]
    fn old_cues_keep_their_shape_and_pads_may_also_be_memory_cues() -> Result<()> {
        let old = json!({"key":"p","name":"Entry","at":400,"end":null,"slot":2,"kind":"cue"});
        let mut cue: Cue = serde_json::from_value(old.clone())?;
        assert_eq!(json!(cue), old);
        assert!(!cue.is_memory());
        cue.memory = true;
        let both: Cue = serde_json::from_value(json!(cue))?;
        assert!(both.is_memory());
        assert_eq!(both.slot, Some(2));
        cue.slot = None;
        cue.memory = false;
        assert!(cue.is_memory());
        Ok(())
    }

    #[test]
    fn a_place_is_private_and_cannot_put_its_icon_on_a_cue() -> Result<()> {
        assert_eq!(json!(Notes::default()), json!({}));
        assert_eq!(json!(Note::default()), json!({}));
        let edits = Local::new();
        let art = CueStyle::new(Ink::Light, Symbol::Note);
        let imported = Cue {
            key: "a".into(),
            at: 24,
            ..Default::default()
        };
        let was = State::read("a", &Edits::default(), &Notes::default(), Some(&imported)).unwrap();
        let now = State {
            art: Some(art),
            ..was.clone()
        };
        let req = json!({"puts":[{"key":"a", "was":was, "now":now}]});
        let deck = Deck {
            length: 100,
            ..Default::default()
        };
        let result = Batch::prepare(
            &edits,
            &HashMap::new(),
            std::slice::from_ref(&imported),
            &deck,
            &req,
        );
        assert!(matches!(result, Err(e) if e.to_string() == "The note icon is only for places"));
        assert!(edits.is_empty());
        let place = Cue {
            art: Some(art),
            ..imported
        };
        let notes = Notes {
            places: vec![place],
            ..Default::default()
        };
        let saved = json!(notes);
        assert_eq!(saved["places"][0]["art"]["icon"], "note");
        assert_eq!(serde_json::from_value::<Notes>(saved)?, notes);
        Ok(())
    }

    #[test]
    fn section_starts_belong_to_one_loaded_revision() -> Result<()> {
        let mut deck = Deck {
            id: Id([1; 32]),
            rev: 2,
            length: 300,
            ..Default::default()
        };
        let mut msg = json!({"id":deck.id,"rev":2,"lines":[0,64,128,192,256]});
        assert!(PhraseLines::read(&deck, &msg)?.unwrap().sections.is_empty());
        msg["sections"] = json!([0, 192]);
        msg["markers"] = json!([{"at":32}, {"at":96,"bass_at":104}, {"at":192}]);
        msg["drops"] = json!([[0, 192]]);
        let lines = PhraseLines::read(&deck, &msg)?.unwrap();
        assert_eq!(lines.lines, vec![0, 64, 128, 192, 256]);
        assert_eq!(lines.sections, vec![0, 192]);
        assert_eq!(lines.drops, [[0, 192]]);
        assert_eq!(lines.phrases, vec![32, 96, 104]);
        deck.rev += 1;
        assert!(PhraseLines::read(&deck, &msg)?.is_none());
        deck.rev -= 1;
        deck.id = Id([2; 32]);
        assert!(PhraseLines::read(&deck, &msg)?.is_none());
        Ok(())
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
        let mut notes: Edits = serde_json::from_value(old).unwrap();
        assert!(json!(&notes).get("phrases").is_none());
        let pinned = json!({"manual":true,"cues":[],"hidden":[],"pinned":["grid","phrases"]});
        assert!(serde_json::from_value::<Edits>(pinned).is_ok());
        let marks =
            json!({"bar_offset":3,"phrase_offset":1,"bpm":120.,"grid":0.,"cue":0.,"drop":0.});
        assert_eq!(
            serde_json::from_value::<Marks>(marks).unwrap(),
            Marks::default()
        );
        notes.phrases = Some(vec![]);
        let again: Edits = serde_json::from_value(json!(notes)).unwrap();
        assert_eq!(again.phrases, Some(vec![]));
    }

    #[test]
    fn phrase_anchor_is_independent_of_deck_timing_and_must_exist() {
        let marks = Marks {
            grid: 111.,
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
        let clip = Clip::with_wave(id, vec![[0.; 2]; length], &vec![0; 6 * bins + 4]).unwrap();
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
        let mut notes = Edits::default();
        TrackEdit::parse(&request, &deck)
            .unwrap()
            .apply(&mut entry, &mut notes, &request);
        let reopened: Edits = serde_json::from_value(json!(notes)).unwrap();
        let actual = analysis(
            &clip,
            entry.marks,
            true,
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
