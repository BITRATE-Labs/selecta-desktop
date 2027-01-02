//! Cue playback and saving from the deck's memory and hot cue buttons.
use super::*;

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
    // The length is not known before the track is there.
    ensure!(
        !d.ready()
            || point.at < d.length as u64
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

/// A called memory cue is also the place Cue returns to, until the track is
/// loaded again. See `Core::submit_control`.
pub(super) fn called(d: &Deck, jump: Change) -> Change {
    Change {
        marks: Some(Marks {
            cue: jump.value,
            ..d.marks
        }),
        ..jump
    }
}

/// The cue on a pad: the track's own first, then an imported one not hidden.
pub fn point<'a>(
    local: &'a Local,
    imported: impl Iterator<Item = &'a Cue>,
    id: Id,
    slot: usize,
) -> Option<&'a Cue> {
    // An own assignment covers every import on that pad. Of the remaining
    // imported cues on the same pad the first one wins.
    visible(local.get(&id), imported).find(|c| c.slot == Some(slot))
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
            c.is_memory() && c.at == at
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
        ..Default::default()
    });
    notes.cues.sort_by_key(|c| c.at);
    Ok(())
}
/// A filled pad plays from its cue. Shift recalls without starting playback.
/// An empty pad just saves the playhead (None; the host saves the catalogue).
pub fn hot_pad(
    local: &mut Local,
    imported: &[Cue],
    i: usize,
    d: &Deck,
    pad: usize,
    shift: bool,
) -> Result<Option<Change>> {
    if let Some(p) = point(local, imported.iter(), d.id, pad) {
        return Ok(Some(Change {
            hot_cue: !shift,
            ..select_point(i, d, p)?
        }));
    }
    ensure!(!shift, "No cue saved here");
    ensure!(d.ready(), "Wait for the selected edit to be ready");
    ensure!(
        d.pos.round() < d.length as f64,
        "Choose a point inside the track"
    );
    add_cue(local, d.id, d.pos.round() as u64, Some(pad), String::new())?;
    Ok(None)
}
/// A memory cue on the nearest beat. False when this beat already has one:
/// a repeated press keeps the cue, including its name and color.
pub fn memory_cue(local: &mut Local, imported: &[Cue], d: &Deck) -> Result<bool> {
    let at = nearest_memory_beat(d);
    if visible(local.get(&d.id), imported.iter()).any(|c| c.is_memory() && c.at == at) {
        return Ok(false);
    }
    add_cue(local, d.id, at, None, String::new())?;
    Ok(true)
}

/// The editor can open an imported cue even when a local assignment
/// covers its pad. A local key still wins when the keys themselves match.
pub fn cue_jump<'a>(
    local: &'a Local,
    mut imported: impl Iterator<Item = &'a Cue>,
    i: usize,
    d: &Deck,
    key: &str,
) -> Result<Change> {
    let cue = local
        .get(&d.id)
        .and_then(|n| n.cues.iter().find(|c| c.key == key))
        .or_else(|| imported.find(|c| c.key == key))
        .context("Cue not found")?;
    let jump = select_point(i, d, cue)?;
    Ok(if cue.is_memory() {
        called(d, jump)
    } else {
        jump
    })
}
