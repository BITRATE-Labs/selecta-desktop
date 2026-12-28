use super::*;

#[test]
fn imported_grid_survives_local_edits_and_can_start_at_zero() {
    let mut source = exchange::Exported::default();
    source.tempos.push(
        [
            ("Inizio".into(), "0".into()),
            ("Bpm".into(), "128.12".into()),
        ]
        .into(),
    );
    let timing = source.timing(130., 256_000.);
    assert_eq!(timing.bpm, Some(128.12));
    assert_eq!(timing.grid, Some(0.));
    assert_eq!(timing.cue, None);
    assert_eq!(timing.drop, None);
    source.tempos[0].insert("Battito".into(), "2".into());
    let expected = (3. * 48_000. * 60. / 128.12_f64).round();
    assert_eq!(source.timing(100., 256_000.).grid, Some(expected));
    assert_eq!(source.timing(100., 200.).grid, None);
    source.tempos.clear();
    assert_eq!(
        source.timing(100., 256_000.),
        exchange::ImportedTiming::default()
    );
}

#[test]
fn original_cues_restore_their_look_and_pad_without_losing_a_local_cue_or_note() -> Result<()> {
    let mut c = Catalog::default();
    let id = Id([53; 32]);
    let d = Deck {
        id,
        rev: 7,
        length: 300_000,
        ..Deck::default()
    };
    let mut source = exchange::Exported::default();
    source.cues.push(Cue {
        key: "orig-a".into(),
        name: "First".into(),
        kind: "cue".into(),
        at: 1280,
        slot: Some(3),
        ..Default::default()
    });
    c.linked = Some(Linked {
        items: [(id.to_string(), source)].into(),
        ..Default::default()
    });
    c.local_cue(id, 4500, Some(3), "New".into())?;
    let local = c.local.get_mut(&id).unwrap();
    local.hidden.insert("orig-a".into());
    local.styles.insert(
        "orig-a".into(),
        CueStyle {
            ink: Ink::Violet,
            icon: Symbol::Drop,
        },
    );
    let notes = c.notes.entry(id.to_string()).or_default();
    notes.on.entry("orig-a".into()).or_default().text = "Keep".into();
    let choices = c.originals(&d);
    let offer = &choices[0];
    assert_eq!(offer["timing"]["cue"], 1280);
    assert_eq!(offer["moved"], 1);
    assert_eq!(c.point(id, 3).unwrap().at, 4500);
    let puts = c.put(&d, offer)?;
    assert_eq!(c.point(id, 3).unwrap().at, 1280);
    assert!(c.local[&id].styles.is_empty());
    assert!(
        c.local[&id]
            .cues
            .iter()
            .any(|cue| cue.at == 4500 && cue.slot.is_none() && cue.is_memory())
    );
    assert_eq!(c.notes[&id.to_string()].on["orig-a"].text, "Keep");
    assert!(c.put(&d, offer).is_err());
    let reverse: Vec<_> = puts
        .as_array()
        .unwrap()
        .iter()
        .map(|p| json!({"key":p["key"],"was":p["now"], "now":p["was"]}))
        .collect();
    c.put(&d, &json!({"puts":reverse}))?;
    assert_eq!(c.point(id, 3).unwrap().at, 4500);
    assert!(c.local[&id].hidden.contains("orig-a"));
    Ok(())
}
