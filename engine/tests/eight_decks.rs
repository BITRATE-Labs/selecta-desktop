use selecta_engine::*;

#[test]
fn eighth_channel_can_load_play_and_meter_without_touching_the_first() {
    let mut mixer = Mixer::default();
    assert_eq!(mixer.board.decks.len(), 8);
    let first = mixer.board.decks[0];
    let i = mixer.board.decks.len() - 1;
    let id = Id([87; 32]);
    mixer
        .board
        .apply(
            Actor::Solo,
            Change::select(
                i,
                id,
                Marks {
                    bpm: 174.,
                    ..Default::default()
                },
                1,
            ),
        )
        .unwrap();
    mixer.clips[i] = Some(std::sync::Arc::new(Clip::new(id, vec![[0.15; 2]; 48000])));
    for (actor, op, x) in [
        (Actor::System, Op::Ready, 48000.),
        (Actor::Solo, Op::Fader, 1.),
        (Actor::Solo, Op::Play, 1.),
    ] {
        mixer
            .board
            .apply(actor, Change::new(i, op, x).on(&mixer.board.decks[i]))
            .unwrap();
    }
    mixer.board.cross = 1.;
    let mut out = [Output::default(); BLOCK];
    mixer.render(&mut out);
    let peaks = out.last().unwrap().peaks();
    assert!(peaks.channels()[i] > 0.);
    assert!(peaks.master > 0.);
    assert_eq!(peaks.a, 0.);
    assert_eq!(mixer.board.decks[0], first);
    let board: Board = serde_json::from_value(serde_json::to_value(mixer.board).unwrap()).unwrap();
    assert_eq!(board, mixer.board);
}

#[test]
fn old_takes_keep_fx_destinations_and_silent_extra_channels() -> anyhow::Result<()> {
    use selecta_engine::take::{History, Row, Screen};
    use serde_json::json;
    use std::fs;
    let dir = std::env::temp_dir().join(format!("selecta-old-take-{}", std::process::id()));
    fs::create_dir_all(&dir)?;
    let mut mix = Mixer::default();
    mix.phones.cue[3] = true;
    mix.board.beat_fx.on = true;
    let mut level = Row::start(&mix, BLOCK);
    level.levels.d = 0.2;
    let screen = Screen {
        at: 0,
        sampled: 0,
        board: mix.board,
        phones: mix.phones,
        levels: level.levels,
    };
    let event = Event {
        at: 0,
        seq: level.seq,
        who: Actor::Solo,
        change: Change::new(0, Op::BeatTarget, 4.),
        board: mix.board,
    };
    fs::write(
        dir.join("take.json"),
        json!({"version":5,"frames":BLOCK,"replay":true,"wav":false,"actor":Actor::Solo})
            .to_string(),
    )?;
    for (name, mut record) in [
        ("moves", json!(event)),
        ("display", json!(screen)),
        ("levels", json!(level)),
    ] {
        for path in ["/board/decks", "/phones/cue", "/pos", "/play"] {
            if let Some(items) = record.pointer_mut(path) {
                items.as_array_mut().unwrap().truncate(4);
            }
        }
        if let Some(fx) = record.pointer_mut("/board/beat_fx") {
            fx["target"] = json!(4);
        }
        if let Some(levels) = record.get_mut("levels") {
            levels["pre_fader"] = json!([0., 0., 0., 0.2]);
            levels["pre_rms"] = json!([0., 0., 0., 0.1]);
        }
        fs::write(dir.join(format!("{name}.jsonl")), record.to_string())?;
    }
    fs::write(
        dir.join("readers.jsonl"),
        "{\"Initial\":[[],[],[],[]]}\n{\"At\":{\"frame\":0,\"heads\":[null,null,null,null]}}\n",
    )?;
    let history = History::open(&dir)?;
    assert_eq!(history.events[0].change.value, DECKS as f64);
    assert_eq!(history.events[0].board.beat_fx.target, DECKS);
    mix.board.range_ends_sync = true;
    mix.board.audible_handoff_only = true;
    assert_eq!(history.screens[0].board, mix.board);
    assert_eq!(history.entries.len(), 1);
    assert_eq!(history.entries[0].side, 3);
    assert_eq!(history.rows[0].phones, mix.phones);
    assert_eq!(history.rows[0].levels.pre_fader.unwrap()[7], 0.);
    assert_eq!(history.rows[0].levels.pre_rms.unwrap()[3], 0.1);
    fs::remove_dir_all(dir)?;
    Ok(())
}
