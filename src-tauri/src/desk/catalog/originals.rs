//! What the last successful read supplied, before this desk's edits.
use super::*;

impl Catalog {
    pub(super) fn originals(&self, d: &Deck) -> Value {
        let key = d.id.to_string();
        let local = self.local.get(&d.id).cloned().unwrap_or_default();
        let notes = self.notes.get(&key).cloned().unwrap_or_default();
        let linked = self.linked.iter().map(|link| ("Rekordbox", link));
        let others = self
            .collections
            .iter()
            .map(|(kind, c)| (kind.name(), &c.link));
        let choices: Vec<_> = linked
            .chain(others)
            .filter_map(|(name, link)| {
                let row = link.items.get(&key).filter(|row| row.issue.is_empty())?;
                let timing = row.timing(d.marks.bpm, d.length as f64);
                let (puts, moved) = cue_changes(&row.cues, &local, &notes);
                Some(json!({
                    "name": name, "timing": timing, "puts": puts, "moved": moved,
                    "cue_count": row.cues.len()
                }))
            })
            .collect();
        Value::Array(choices)
    }
}

// Use the ordinary undoable marker batch. Only restore visibility, the
// imported look and the original pad. Keep notes and any new cues, even
// if a new cue occupies a pad the linked application used.
fn cue_changes(
    source: &[Cue],
    local: &shared::Edits,
    notes: &shared::Notes,
) -> (Vec<shared::Put>, usize) {
    let pads: HashSet<_> = source.iter().filter_map(|c| c.slot).collect();
    let mut puts = Vec::new();
    for cue in &local.cues {
        if cue.slot.is_some_and(|slot| pads.contains(&slot))
            && let Some(was) = shared::State::read(&cue.key, local, notes, None)
        {
            let now = shared::State {
                pad: None,
                memory: true,
                ..was.clone()
            };
            puts.push(shared::Put {
                key: cue.key.clone(),
                was: Some(was),
                now: Some(now),
            });
        }
    }
    let moved = puts.len();
    for cue in source {
        if !local.hidden.contains(&cue.key) && !local.styles.contains_key(&cue.key) {
            continue;
        }
        if local.cues.iter().any(|other| other.key == cue.key) {
            continue;
        }
        if let Some(was) = shared::State::read(&cue.key, local, notes, Some(cue)) {
            let now = shared::State {
                hidden: false,
                art: cue.art,
                ..was.clone()
            };
            if now != was {
                puts.push(shared::Put {
                    key: cue.key.clone(),
                    was: Some(was),
                    now: Some(now),
                });
            }
        }
    }
    (puts, moved)
}
