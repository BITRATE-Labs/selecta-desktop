//! The deck arrows and dedicated controller steps share the same search.
use super::*;

/// A supplied deck revision protects against stale presses from a page.
pub fn check_walk(v: &Value, d: &Deck) -> Result<()> {
    ensure!(
        (v.get("id").is_none() || field::<Id>(v, "id")? == d.id)
            && (v.get("rev").is_none() || field::<u64>(v, "rev")? == d.rev),
        "Track changed. Press again."
    );
    Ok(())
}

#[derive(Default)]
pub struct Walk<'a> {
    pub stops: Stops,
    /// The saved start of the track. The deck's own can be a called cue.
    pub cue: Option<f64>,
    pub phrase_call: bool,
    pub notes: Option<&'a Notes>,
    pub phrases: Option<&'a PhraseLines>,
}

impl Walk<'_> {
    fn calls(&self, cue: &Cue, hot_only: bool) -> bool {
        if hot_only {
            return cue.slot.is_some();
        }
        let memory = if cue.end.is_some() {
            self.stops.stop_loops
        } else {
            self.stops.stop_memory
        };
        (cue.slot.is_some() && self.stops.stop_hot) || (cue.is_memory() && memory)
    }

    fn landmarks(&self, d: &Deck, mine: Option<&Edits>, mut seek: impl FnMut(f64, bool)) {
        if self.stops.stop_memory {
            // An import can also seed the start and drop. Do not visit the
            // same memory twice. A separately set transport mark stays exact.
            let stop = |field, at: f64| {
                if mine.is_some_and(|edits| {
                    edits.pinned.contains(&Field::Grid) && !edits.pinned.contains(&field)
                }) && let Some(beat) = self
                    .phrases
                    .and_then(|p| p.memory_beat(d, at.round() as u64))
                {
                    return beat as f64;
                }
                at
            };
            for cue in self.cue.into_iter().chain([d.marks.cue]) {
                seek(stop(Field::Cue, cue), true);
            }
            if d.marks.drop > 0. {
                seek(stop(Field::Drop, d.marks.drop), false);
            }
        }
        if let Some(p) = self.phrases
            && (p.id, p.rev) == (d.id, d.rev)
        {
            for (enabled, marks) in [
                (self.stops.stop_sections, &p.sections),
                (self.stops.stop_phrases, &p.phrases),
            ] {
                if enabled {
                    for &at in marks {
                        seek(at as f64, false);
                    }
                }
            }
        }
    }
}

fn note_positions(
    notes: &Notes,
    mine: Option<&Edits>,
    missing: BTreeMap<&str, u64>,
    mut seek: impl FnMut(f64),
) {
    for place in &notes.places {
        seek(place.at as f64);
    }
    for (key, at) in missing {
        if !mine.is_some_and(|e| e.hidden.contains(key) || e.cues.iter().any(|c| c.key == key)) {
            seek(at as f64);
        }
    }
}

/// Cue call and the deck arrows. Dedicated hot steps always visit pads only.
pub fn adjacent<'a>(
    local: &'a Local,
    imported: impl Iterator<Item = &'a Cue>,
    i: usize,
    d: &Deck,
    forward: bool,
    hot_only: bool,
    walk: Walk<'_>,
) -> Result<Change> {
    if walk.phrase_call && !hot_only && d.playing && d.has_grid != Some(false) {
        // A relative jump is evaluated at the audio frame that processes
        // the press. An absolute seek measured here would lose the beat
        // during a room round trip, especially on the master deck.
        let beats = if forward { 64. } else { -64. };
        let at = d.pos + beats * beat(d.marks.bpm);
        ensure!(
            (0.0..d.length as f64).contains(&at),
            "No full phrase in that direction"
        );
        return Ok(Change::new(i, Op::BeatJump, beats).on(d));
    }
    let mine = local.get(&d.id);
    // Visit the visible cues first, preserving order at a shared frame.
    // Only a selected cue may start a loop. Notes and sections always seek.
    let mut nearest = None;
    let mut best = f64::INFINITY;
    let mut memory = false;
    let mut offer = |at: f64, cue: Option<&'a Cue>, calls: bool| {
        let distance = if forward { at - d.pos } else { d.pos - at };
        if !(0.0..d.length as f64).contains(&at) || distance <= 1. || distance > best {
            return;
        }
        if distance < best {
            best = distance;
            nearest = Some((at, cue));
            memory = false;
        }
        memory |= calls;
    };
    let notes = walk.notes.filter(|_| !hot_only && walk.stops.stop_notes);
    // An import that really disappeared keeps a seekable note at its last
    // position. Hidden and covered imports still exist, so exclude them too.
    let mut missing: BTreeMap<_, _> = notes
        .into_iter()
        .flat_map(|n| &n.on)
        .filter_map(|(key, n)| Some((key.as_str(), n.cue.as_ref()?.at)))
        .collect();
    let imported = imported.inspect(|c| {
        missing.remove(c.key.as_str());
    });
    for c in visible(mine, imported) {
        if walk.calls(c, hot_only) {
            offer(c.at as f64, Some(c), !hot_only && c.is_memory());
        } else if notes.is_some_and(|n| n.on.contains_key(&c.key)) {
            offer(c.at as f64, None, false);
        }
    }
    if !hot_only {
        walk.landmarks(d, mine, |at, calls| offer(at, None, calls));
    }
    if let Some(notes) = notes {
        note_positions(notes, mine, missing, |at| offer(at, None, false));
    }
    let jump = match nearest {
        Some((_, Some(c))) => select_point(i, d, c)?,
        Some((at, None)) => Change::new(i, Op::Seek, at).on(d),
        None if hot_only => bail!("No further hot cue in that direction"),
        _ => bail!("No further marker in that direction"),
    };
    Ok(if memory { cues::called(d, jump) } else { jump })
}
