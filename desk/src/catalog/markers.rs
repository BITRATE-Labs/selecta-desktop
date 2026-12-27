//! State shared by the editor and the exchange. A batch stages only the
//! touched track so an invalid edit cannot partially change a library.
use super::*;
#[cfg(test)]
mod tests;

/// Editor and linked computers exchange the same marker state. The editor
/// may omit the position on creation to take the desk's current playhead.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct State {
    pub at: Option<u64>,
    pub end: Option<u64>,
    pub memory: bool,
    pub pad: Option<usize>,
    pub name: String,
    pub art: Option<CueStyle>,
    pub hidden: bool,
    pub note: String,
    pub hover: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Put {
    pub key: String,
    pub was: Option<State>,
    pub now: Option<State>,
}

impl State {
    fn place(&self) -> bool {
        !self.memory && self.pad.is_none()
    }
    pub fn read(key: &str, edits: &Edits, notes: &Notes, imported: Option<&Cue>) -> Option<Self> {
        let own = edits.cues.iter().find(|c| c.key == key);
        let place = notes.places.iter().find(|c| c.key == key);
        let note = notes.on.get(key);
        let cue = own.or(place).or(imported).or_else(|| note?.cue.as_ref())?;
        let is_place = place.is_some() || (own.is_none() && imported.is_none());
        Some(Self {
            at: Some(cue.at),
            end: cue.end,
            memory: !is_place && cue.is_memory(),
            pad: if is_place { None } else { cue.slot },
            name: cue.name.clone(),
            art: if is_place {
                cue.art
            } else {
                edits.styles.get(key).copied().or(cue.art)
            },
            hidden: own.is_none() && imported.is_some() && edits.hidden.contains(key),
            note: note.map(|n| n.text.clone()).unwrap_or_default(),
            hover: note.is_some_and(|n| n.hover),
        })
    }
}

/// Concurrent note edits retain every distinct line. Length limits apply to
/// typed text, before combining it with a note that arrived in the meantime.
pub fn changed_text(was: &str, mut text: String, current: &str) -> Result<String> {
    if text.contains('\r') {
        text = text.replace("\r\n", "\n");
    }
    ensure!(
        text.len() <= 65536 && text.chars().count() <= 1000.max(was.chars().count()),
        "Note is too long"
    );
    ensure!(
        !text.chars().any(|c| c.is_control() && c != '\n'),
        "Invalid character in note"
    );
    if current != was {
        if text == was {
            return Ok(current.into());
        }
        let submitted = text.clone();
        let mut seen: BTreeSet<_> = submitted.lines().collect();
        for line in current.lines() {
            if seen.insert(line) {
                if !text.is_empty() {
                    text.push('\n');
                }
                text.push_str(line);
            }
        }
        ensure!(text.len() <= 65536, "Combined note is too long");
    }
    Ok(text)
}

pub fn track_note(notes: &HashMap<String, Notes>, v: &Value) -> Result<(String, String)> {
    ensure!(
        v.get("list").is_none() && v.get("row").is_none(),
        "Choose a track"
    );
    let id: String = field(v, "id")?;
    ensure!(
        Id::try_from(id.clone()).is_ok()
            || (id.starts_with("ref:")
                && (5..=200).contains(&id.len())
                && !id.chars().any(char::is_control)),
        "Invalid track"
    );
    let current = notes.get(&id).map_or("", |n| n.track.as_str());
    let text = changed_text(
        v["was"].as_str().context("Missing previous note")?,
        field(v, "text")?,
        current,
    )?;
    Ok((id, text))
}

fn annotate(notes: &mut Notes, key: &str, now: Option<&State>, imported: Option<&Cue>) {
    if let Some(state) = now.filter(|s| !s.note.is_empty() || s.hover) {
        notes.on.insert(
            key.into(),
            Note {
                text: state.note.clone(),
                hover: state.hover,
                cue: imported.cloned(),
            },
        );
    } else {
        notes.on.remove(key);
    }
}

fn style_import(edits: &mut Edits, key: &str, now: Option<&State>, cue: &Cue) {
    if now.is_none_or(|s| s.hidden) {
        edits.hidden.insert(key.into());
    } else {
        edits.hidden.remove(key);
    }
    if let Some(art) = now.and_then(|s| s.art).filter(|a| Some(*a) != cue.art) {
        edits.styles.insert(key.into(), art);
    } else {
        edits.styles.remove(key);
    }
}

/// Apply a checked change to a single track. A place is kept outside the
/// playback edits, even when its name matches a phrase or it has a range.
pub fn store_marker(
    edits: &mut Edits,
    notes: &mut Notes,
    key: &str,
    now: Option<&State>,
    imported: Option<&Cue>,
) -> Result<()> {
    if let Some(state) = now {
        ensure!(state.at.is_some(), "Missing marker position");
        ensure!(
            state.place() || state.art.is_none_or(|a| a.icon != Symbol::Note),
            "The note icon is only for places"
        );
    }
    annotate(notes, key, now, imported);
    if let Some(cue) = imported {
        style_import(edits, key, now, cue);
        Ok(())
    } else {
        store_local(edits, notes, key, now)
    }
}

fn store_local(edits: &mut Edits, notes: &mut Notes, key: &str, now: Option<&State>) -> Result<()> {
    if now.is_none_or(|s| s.place()) {
        if edits.cues.iter().any(|c| c.key == key) {
            edits.styles.remove(key);
        }
        edits.cues.retain(|c| c.key != key);
    }
    if now.is_none_or(|s| !s.place()) {
        notes.places.retain(|c| c.key != key);
    }
    let Some(state) = now else {
        return Ok(());
    };
    let rows = if state.place() {
        &mut notes.places
    } else {
        edits.styles.remove(key);
        &mut edits.cues
    };
    let cue = Cue {
        key: key.into(),
        name: state.name.clone(),
        at: state.at.context("Missing marker position")?,
        end: state.end,
        slot: state.pad,
        memory: state.pad.is_some() && state.memory,
        kind: if state.end.is_some() { "loop" } else { "cue" }.into(),
        art: state.art,
    };
    if let Some(old) = rows.iter_mut().find(|c| c.key == key) {
        *old = cue;
    } else {
        rows.push(cue);
    }
    Ok(())
}

impl State {
    fn create(&mut self, key: &str, version: Option<&When>, position: f64) -> Result<()> {
        let known = version.is_some_and(|w| w.was.is_some());
        let fresh = key
            .strip_prefix("mine-")
            .is_some_and(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit()));
        ensure!(known || fresh, "Invalid marker key");
        self.at.get_or_insert(position.round() as u64);
        self.note = changed_text("", std::mem::take(&mut self.note), "")?;
        Ok(())
    }

    fn revise(&mut self, old: &Self, source: Option<&Cue>) -> Result<()> {
        if let Some(source) = source {
            ensure!(
                (self.at, self.end, self.memory, self.pad, &self.name)
                    == (old.at, old.end, old.memory, old.pad, &old.name),
                "Move a copy of an imported cue"
            );
            self.art = self.art.or(source.art);
        }
        if old.place()
            && !self.place()
            && old.art == self.art
            && let Some(art) = &mut self.art
            && art.icon == Symbol::Note
        {
            art.icon = Symbol::Mark;
        }
        Ok(())
    }

    fn validate_local(
        &self,
        length: u64,
        was: Option<&Self>,
        version: Option<&When>,
        copied: &BTreeSet<usize>,
    ) -> Result<()> {
        let at = self.at.context("Choose a marker position")?;
        ensure!(
            at < length && self.end.is_none_or(|e| at < e && e <= length),
            "Choose a range inside the track"
        );
        let valid_pad = self.pad.is_none_or(|i| {
            i < 8
                || was.is_some_and(|s| s.pad == Some(i))
                || (i < 16
                    && was.is_none()
                    && (copied.contains(&i)
                        || version.and_then(|w| w.was) == Some((at, self.end, self.pad))))
        });
        ensure!(!self.hidden && valid_pad, "Invalid pad or hidden marker");
        ensure!(
            self.name.chars().count() <= 128 && !self.name.chars().any(char::is_control),
            "Invalid marker name"
        );
        Ok(())
    }
}

fn copied_pads(puts: &[Put], imported: &[Cue]) -> BTreeSet<usize> {
    // Moving an imported marker hides the original in this same batch.
    // Preserve its pad, including pads 9 to 16, without opening those
    // numbers to new assignments. The source and its old state are
    // checked below regardless of the order of the two changes.
    puts.iter()
        .filter(|p| {
            p.was.as_ref().is_some_and(|s| !s.hidden) && p.now.as_ref().is_some_and(|s| s.hidden)
        })
        .filter_map(|p| imported.iter().find(|c| c.key == p.key)?.slot)
        .collect()
}

fn check_assignments(edits: &Edits, notes: &Notes, imports: usize) -> Result<()> {
    ensure!(
        edits.cues.len() + notes.places.len() + imports <= 4096,
        "Too many markers"
    );
    let (mut pads, mut memory) = (BTreeSet::new(), BTreeSet::new());
    for c in &edits.cues {
        ensure!(c.slot.is_none_or(|i| pads.insert(i)), "Pad already in use");
        ensure!(
            !c.is_memory() || memory.insert(c.at),
            "Memory cue already here"
        );
    }
    Ok(())
}

// A simultaneous note edit merges. Every other changed field still rejects
// the batch. Undo needs the note that was present just before the merge.
fn compare_current(
    was: &mut Option<State>,
    current: Option<State>,
    now: Option<&mut State>,
) -> Result<()> {
    if let (Some(old), Some(actual), Some(next)) = (was.as_mut(), &current, now) {
        next.note = changed_text(&old.note, std::mem::take(&mut next.note), &actual.note)?;
        old.note.clone_from(&actual.note);
    }
    ensure!(current == *was, "Marker changed. Try again.");
    Ok(())
}

/// Validate a batch on copies of just the affected track. Swaps are checked
/// on the final assignment, and a stale marker rejects every change.
pub struct Batch {
    pub edits: Edits,
    pub notes: Notes,
    pub puts: Vec<Put>,
}
impl Batch {
    pub fn prepare(
        local: &Local,
        all: &HashMap<String, Notes>,
        imported: &[Cue],
        d: &Deck,
        v: &Value,
    ) -> Result<Self> {
        let mut edits = local.get(&d.id).cloned().unwrap_or_default();
        let mut notes = all.get(&d.id.to_string()).cloned().unwrap_or_default();
        let mut puts: Vec<Put> = field(v, "puts")?;
        ensure!((1..=4096).contains(&puts.len()), "Choose markers to change");
        let copied = copied_pads(&puts, imported);
        let mut keys = BTreeSet::new();
        for p in &mut puts {
            let key = p.key.as_str();
            ensure!(keys.insert(key), "Marker appears twice");
            let own = edits.cues.iter().chain(&notes.places).any(|c| c.key == key);
            let source = imported.iter().find(|c| !own && c.key == key);
            let current = State::read(key, &edits, &notes, source);
            compare_current(&mut p.was, current, p.now.as_mut())?;
            let version = notes.when.get(key);
            match (&p.was, &mut p.now) {
                (Some(old), Some(now)) => now.revise(old, source)?,
                (None, Some(now)) => now.create(key, version, d.pos)?,
                (old, None) => ensure!(
                    old.is_some() && source.is_none(),
                    "Hide an imported cue instead"
                ),
            }
            if let Some(now) = &p.now
                && source.is_none()
            {
                now.validate_local(d.length as u64, p.was.as_ref(), version, &copied)?;
            }
            store_marker(&mut edits, &mut notes, key, p.now.as_ref(), source)?;
        }
        check_assignments(&edits, &notes, imported.len())?;
        edits.cues.sort_by_key(|c| c.at);
        notes.places.sort_by_key(|c| c.at);
        Ok(Self { edits, notes, puts })
    }
    pub fn apply(self, local: &mut Local, all: &mut HashMap<String, Notes>, id: Id) -> Value {
        if self.edits == Edits::default() {
            local.remove(&id);
        } else {
            local.insert(id, self.edits);
        }
        if self.notes.is_empty() {
            all.remove(&id.to_string());
        } else {
            all.insert(id.to_string(), self.notes);
        }
        json!(self.puts)
    }
}
