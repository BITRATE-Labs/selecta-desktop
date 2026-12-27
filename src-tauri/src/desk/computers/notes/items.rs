//! Translate between library rows and independent, dated changes. Imported
//! positions are local to each library until the DJ actually moves the cue.
use super::*;

const PARTS: [Part; 4] = [Part::Place, Part::Name, Part::Look, Part::Note];

fn text(note: &str) -> State {
    State {
        at: None,
        end: None,
        memory: false,
        pad: None,
        name: String::new(),
        art: None,
        hidden: false,
        note: note.into(),
        hover: false,
    }
}

pub(super) fn valid(key: &str, change: &Change) -> bool {
    let when = &change.when;
    if !valid_key(key) || !valid_when(when) || when.last.keys().any(|p| !PARTS.contains(p)) {
        return false;
    }
    let Some(s) = &change.now else {
        return key != "track";
    };
    if !valid_text(&s.note) || when.was.is_some() || s.hidden {
        return false;
    }
    if key == "track" {
        return when.last.len() == 1 && when.last.contains_key(&Part::Note) && s == &text(&s.note);
    }
    valid_marker(s)
}

fn valid_marker(s: &State) -> bool {
    s.at.is_some_and(|at| valid_place(at, s.end, s.pad))
        && s.name.chars().count() <= 128
        && !s.name.chars().any(char::is_control)
        && ((!s.memory && s.pad.is_none()) || s.art.is_none_or(|a| a.icon != Symbol::Note))
}

/// Only these pre-sync edits belong to this computer. The other cues in
/// Edits can be a copy of an entire imported track.
pub(super) fn legacy(c: &mut Catalog) -> Result<()> {
    for (id, edits) in &c.local {
        let source = id.to_string();
        let keys = edits
            .cues
            .iter()
            .filter(|cue| cue.key.starts_with("mine-"))
            .map(|cue| &cue.key)
            .chain(edits.styles.keys())
            .chain(&edits.hidden);
        for key in keys {
            if !valid_key(key) {
                continue;
            }
            let notes = c.notes.entry(source.clone()).or_default();
            if notes.when.contains_key(key) {
                continue;
            }
            let mut when = When::default();
            let own = edits
                .cues
                .iter()
                .any(|cue| &cue.key == key && key.starts_with("mine-"));
            let parts = if own || edits.hidden.contains(key) {
                &PARTS[..]
            } else {
                &[Part::Look]
            };
            c.writer
                .change(&mut when, &source, parts.iter().copied(), 1, &mut c.eras)?;
            notes.when.insert(key.clone(), when);
        }
    }
    Ok(())
}

/// Stage one touched track, never the entire library or a playing deck.
pub(super) struct Track {
    source: String,
    id: Option<Id>,
    edits: Edits,
    pub(super) notes: Notes,
    imported: Vec<Cue>,
}

impl Track {
    pub(super) fn read(c: &Catalog, source: &str) -> Self {
        let id = whole(source);
        Self {
            source: source.into(),
            id,
            edits: id
                .and_then(|id| c.local.get(&id))
                .cloned()
                .unwrap_or_default(),
            notes: c.notes.get(source).cloned().unwrap_or_default(),
            imported: id
                .map(|id| c.imported(id).cloned().collect())
                .unwrap_or_default(),
        }
    }

    fn imported(&self, key: &str) -> Option<&Cue> {
        self.imported
            .iter()
            .find(|c| c.key == key)
            .or_else(|| self.notes.on.get(key)?.cue.as_ref())
    }

    pub(super) fn change(&self, key: &str) -> Option<Change> {
        let mut when = self.notes.when.get(key)?.clone();
        when.here = 0;
        let now = if key == "track" {
            Some(text(&self.notes.track))
        } else {
            let now = State::read(key, &self.edits, &self.notes, self.imported(key));
            if now.is_none()
                && when.was.is_none()
                && !self.edits.hidden.contains(key)
                && !when.last.contains_key(&Part::Place)
            {
                // A missing source cue was not removed by the DJ.
                return None;
            }
            if let Some(mut s) = now {
                if s.hidden {
                    when.was = s.at.map(|at| (at, s.end, s.pad));
                    None
                } else {
                    s.name = s
                        .name
                        .chars()
                        .filter(|c| !c.is_control())
                        .take(128)
                        .collect();
                    Some(s)
                }
            } else {
                None
            }
        };
        Some(Change { when, now })
    }

    fn key(&mut self, key: String, incoming: &Change) -> String {
        if self.notes.when.contains_key(&key) || self.imported(&key).is_some() || key == "track" {
            return key;
        }
        if let Some(alias) = self.notes.aliases.get(&key) {
            return alias.clone();
        }
        let place = incoming
            .now
            .as_ref()
            .and_then(|s| Some((s.at?, s.end, s.pad)))
            .or(incoming.when.was);
        let mut matches = self
            .imported
            .iter()
            .filter(|c| Some((c.at, c.end, c.slot)) == place);
        if let Some(found) = matches.next()
            && matches.next().is_none()
            && !self.notes.aliases.values().any(|key| *key == found.key)
        {
            self.notes.aliases.insert(key, found.key.clone());
            return found.key.clone();
        }
        key
    }

    fn keep_original(s: &mut State, imported: Option<&Cue>, moved: bool, renamed: bool) {
        if let Some(cue) = imported {
            if !moved {
                s.at = Some(cue.at);
                s.end = cue.end;
                s.memory = cue.is_memory();
                s.pad = cue.slot;
            }
            if !renamed {
                s.name.clone_from(&cue.name)
            }
        }
        if (s.memory || s.pad.is_some()) && s.art.is_some_and(|a| a.icon == Symbol::Note) {
            // A concurrent place edit turned a note into a cue.
            s.art = None;
        }
    }

    fn put_marker(&mut self, key: &str, item: &mut Change) -> Result<()> {
        let imported = self.imported(key).cloned();
        let moved = item.when.last.contains_key(&Part::Place);
        let renamed = item.when.last.contains_key(&Part::Name);
        if let Some(s) = &mut item.now {
            Self::keep_original(s, imported.as_ref(), moved, renamed);
        }
        if item.now.is_none() || (!moved && !renamed && imported.is_some()) {
            store_marker(&mut self.edits, &mut self.notes, key, None, None)?;
            if let Some(cue) = &imported {
                store_marker(
                    &mut self.edits,
                    &mut self.notes,
                    key,
                    item.now.as_ref(),
                    Some(cue),
                )?;
            }
        } else {
            self.edits.hidden.remove(key);
            store_marker(
                &mut self.edits,
                &mut self.notes,
                key,
                item.now.as_ref(),
                None,
            )?;
        }
        Ok(())
    }

    fn put(&mut self, key: &str, mut item: Change) -> Result<()> {
        if key == "track" {
            self.notes.track = item.now.context("Missing track note")?.note;
        } else {
            self.put_marker(key, &mut item)?;
        }
        self.notes.when.insert(key.into(), item.when);
        Ok(())
    }

    pub(super) fn take(
        &mut self,
        c: &mut Catalog,
        items: BTreeMap<String, Change>,
    ) -> Result<bool> {
        let before = c.writer.position();
        for (key, incoming) in items {
            let key = self.key(key, &incoming);
            let old = self.change(&key);
            if let Some(item) =
                c.writer
                    .receive(&self.source, old.as_ref(), incoming, &mut c.eras)?
            {
                self.put(&key, item)?;
            }
        }
        if c.writer.position() == before {
            return Ok(false);
        }
        let mut own: BTreeMap<_, _> = self
            .edits
            .cues
            .iter()
            .filter_map(|cue| Some((cue.key.clone(), self.change(&cue.key)?)))
            .collect();
        c.writer.tidy(&self.source, &mut own, &mut c.eras)?;
        for (key, item) in own {
            if item.when.here != 0 {
                self.put(&key, item)?
            }
        }
        self.edits.cues.sort_by_key(|c| c.at);
        self.notes.places.sort_by_key(|c| c.at);
        Ok(true)
    }

    pub(super) fn commit(self, c: &mut Catalog) {
        if let Some(id) = self.id {
            if self.edits == Edits::default() {
                c.local.remove(&id);
            } else {
                c.local.insert(id, self.edits);
            }
        }
        c.notes.insert(self.source, self.notes);
    }
}
