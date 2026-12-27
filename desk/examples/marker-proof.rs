//! Paired with Tests/marker-proof.mjs. Read one projected track per line.
//! No files, decoding or playback. Only positions and indices leave the desk.
use anyhow::{Result, anyhow};
use selecta_desk::catalog::{Cue, Edits, Local, PhraseInputs, adjacent, point, visible};
use selecta_engine::{Deck, Id, Marks, phrases};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};

#[derive(Deserialize)]
struct Track {
    marks: Marks,
    length: usize,
    gridded: bool,
    mine: Option<Edits>,
    imported: Vec<Cue>,
}

fn answers(track: Track) -> Value {
    let Track {
        marks,
        length,
        gridded,
        mine,
        imported,
    } = track;
    let id = Id([1; 32]);
    let mut local = Local::new();
    if let Some(edits) = mine {
        local.insert(id, edits);
    }
    let mine = local.get(&id);
    let all = || {
        imported
            .iter()
            .chain(mine.into_iter().flat_map(|e| &e.cues))
    };
    let index = |cue: &Cue| all().position(|c| std::ptr::eq(c, cue)).unwrap();
    let cues: Vec<_> = visible(mine, imported.iter()).map(index).collect();
    let pads: Vec<_> = (0..16)
        .map(|slot| point(&local, imported.iter(), id, slot).map(index))
        .collect();
    let mut deck = Deck {
        id,
        length,
        marks,
        ..Default::default()
    };
    let mut positions = vec![0, length.saturating_sub(1) as u64];
    for at in all()
        .map(|c| c.at)
        .chain([marks.cue.round() as u64, marks.drop.round() as u64])
    {
        positions.extend([at.saturating_sub(1), at, at.saturating_add(1)]);
    }
    positions.sort_unstable();
    positions.dedup();
    let mut jumps = Vec::new();
    for at in positions.into_iter().filter(|&n| n < length as u64) {
        deck.pos = at as f64;
        let step = |forward, hot| {
            adjacent(
                &local,
                imported.iter(),
                0,
                &deck,
                forward,
                hot,
                Default::default(),
            )
            .ok()
            .map(|m| (m.op, m.value, m.loop_end))
        };
        jumps.push((
            at,
            step(false, false),
            step(true, false),
            step(false, true),
            step(true, true),
        ));
    }

    // No audio analysis. Resolve just the named hints, grid and saved edits.
    let inputs = PhraseInputs::new(mine, imported.iter());
    let labels = inputs.labels();
    let hints: Vec<_> = labels
        .iter()
        .map(|(at, name)| all().position(|c| c.at == *at && c.name == *name))
        .collect();
    let mut grid = marks;
    if let Some(anchor) = mine.and_then(|m| m.phrase_anchor) {
        grid.grid = anchor as f64;
    }
    let edits = mine.and_then(|m| m.phrases.as_deref());
    if edits.is_some() {
        grid.drop = 0.;
    }
    let (markers, _) = phrases::resolve_with_review(
        &grid,
        gridded,
        length as u64,
        &[],
        &labels,
        edits.unwrap_or_default(),
    );
    json!({"cues":cues,"pads":pads,"jumps":jumps,"hints":hints,"markers":markers})
}

fn main() -> Result<()> {
    let mut out = io::BufWriter::new(io::stdout().lock());
    for (i, line) in io::stdin().lock().lines().enumerate() {
        let track = serde_json::from_str(&line?).map_err(|_| anyhow!("Invalid track {}", i + 1))?;
        serde_json::to_writer(&mut out, &answers(track))?;
        writeln!(out)?;
    }
    Ok(())
}
