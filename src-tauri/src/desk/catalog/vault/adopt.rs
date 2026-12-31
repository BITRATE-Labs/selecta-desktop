use super::*;

/// Use the website's grid and cues on a track that is new here.
pub(super) fn adopt(row: &mut Entry, marks: &Value) -> Edits {
    let mut item = exchange::Exported::default();
    let seconds = |v: &Value| {
        v.as_f64()
            .map_or(String::new(), |ms| (ms / 1000.).to_string())
    };
    let field = |k: &str, v: String| (k.to_owned(), v);
    if let Some(grid) = marks["grid"].as_array() {
        // Without a downbeat only the tempo is known.
        if let Some(m) = grid.iter().find(|m| m["isDownbeat"] == true) {
            item.tempos.push(
                [
                    field("Bpm", m["bpm"].to_string()),
                    field("Inizio", seconds(&m["positionMs"])),
                ]
                .into(),
            );
        } else if let Some(m) = grid.first() {
            item.tempos
                .push([field("Bpm", m["bpm"].to_string())].into());
        }
    }
    for c in marks["cues"].as_array().into_iter().flatten().take(256) {
        let kind = if c["kind"] == "loop" { "4" } else { "0" };
        let slot = c["slot"].as_u64().map_or("-1".into(), |n| n.to_string());
        let name = c["label"].as_str().unwrap_or_default();
        let mark = [
            field("Type", kind.into()),
            field("Start", seconds(&c["positionMs"])),
            field("End", seconds(&c["endMs"])),
            field("Num", slot),
            field("Name", name.chars().take(128).collect()),
        ];
        if let Some(mut cue) = exchange::point(&mark.into())
            && !item
                .cues
                .iter()
                .any(|old| cue.slot.is_some() && old.slot == cue.slot)
        {
            cue.key = format!("mine-{:016x}", rand::random::<u64>());
            item.cues.push(cue);
        }
    }
    let before = row.clone();
    item.apply(row);
    let mut notes = Edits {
        cues: item.cues,
        ..Default::default()
    };
    // A later scan of the file must not undo the grid.
    notes.remember(&before, row);
    notes
}
