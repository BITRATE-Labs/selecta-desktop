use super::*;

#[test]
fn shared_window_and_desk_marker_cases() -> Result<()> {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../../Tests/marker-cases.json"))?;
    assert!(!cases.is_empty());
    for case in cases {
        let id = Id([5; 32]);
        let mut local = Local::new();
        if let Some(mine) = field(&case, "mine")? {
            local.insert(id, mine);
        }
        let imported: Vec<Cue> = field(&case, "imported")?;
        let c = visible(local.get(&id), imported.iter());
        let keys: Vec<_> = c.map(|c| c.key.as_str()).collect();
        assert_eq!(json!(keys), case["visible"], "{}", case["name"]);
        for slot in 0..16 {
            let key = point(&local, imported.iter(), id, slot).map(|c| c.key.as_str());
            assert_eq!(
                key,
                case["pads"][slot.to_string()].as_str(),
                "{}",
                case["name"]
            );
        }
        let notes: Notes = field(&case, "notes")?;
        if !notes.places.is_empty() {
            let d = deck();
            assert!(
                PhraseInputs::new(local.get(&id), imported.iter())
                    .labels()
                    .is_empty()
            );
            let step = |d: &Deck, on| {
                adjacent(
                    &local,
                    imported.iter(),
                    0,
                    d,
                    true,
                    false,
                    Walk {
                        notes: Some(&notes),
                        stops: Stops {
                            stop_notes: on,
                            stop_hot: false,
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                )
            };
            let d = Deck { id, pos: 0., ..d };
            assert!(step(&d, false).is_err());
            let place = step(&d, true)?;
            assert_eq!(
                (place.value, place.op, place.loop_end),
                (30., Op::Seek, None)
            );
            let lost = step(&Deck { pos: 31., ..d }, true)?;
            assert_eq!((lost.value, lost.op, lost.loop_end), (60., Op::Seek, None));
        }
    }
    Ok(())
}

fn deck() -> Deck {
    Deck {
        length: 1000,
        id: Id([6; 32]),
        rev: 11,
        pos: 120.,
        ..Default::default()
    }
}
fn cue(key: &str, at: u64, pad: Option<usize>, end: Option<u64>) -> Cue {
    Cue {
        key: key.into(),
        at,
        slot: pad,
        end,
        kind: if end.is_some() { "loop" } else { "cue" }.into(),
        ..Default::default()
    }
}

#[test]
fn phrase_call_preserves_master_beat_at_dispatch_and_stops_at_markers_while_paused() -> Result<()> {
    let mut b = Board::default();
    let a = &mut b.decks[0];
    *a = deck();
    a.length = 5_000_000;
    a.pos = 2_040_517.25;
    a.marks.bpm = 174.;
    a.playing = true;
    a.leader = 0;
    a.sync = true;
    let pin = cue("test", 2_050_000, Some(0), None);
    let call = |d: &Deck, forward, hot_only, phrase_call| {
        adjacent(
            &Local::new(),
            [&pin].into_iter(),
            0,
            d,
            forward,
            hot_only,
            Walk {
                phrase_call,
                ..Default::default()
            },
        )
    };
    assert_eq!(call(a, true, false, false)?.value, pin.at as f64);
    assert_eq!(call(a, true, true, true)?.value, pin.at as f64);
    let m = call(a, true, false, true)?;
    assert_eq!((m.op, m.value), (Op::BeatJump, 64.));
    b.advance(4176);
    let before = b.decks[0].pos;
    b.apply(Actor::Solo, m)?;
    let d = &b.decks[0];
    assert!((d.pos - before - 64. * beat(174.)).abs() < 1e-6);
    assert!(d.playing && d.sync && d.leader == 0);
    b.apply(Actor::Solo, call(d, false, false, true)?)?;
    let d = &mut b.decks[0];
    assert!((d.pos - before).abs() < 1e-6);
    d.has_grid = Some(false);
    assert_eq!(call(d, true, false, true)?.value, pin.at as f64);
    d.has_grid = Some(true);
    d.playing = false;
    assert_eq!(call(d, true, false, true)?.value, pin.at as f64);
    d.playing = true;
    d.pos = 1.;
    assert!(call(d, false, false, true).is_err());
    d.pos = d.length as f64 - 1.;
    assert!(call(d, true, false, true).is_err());
    Ok(())
}

#[test]
fn hot_pads_launch_at_the_saved_frame_and_retrigger_without_a_second_play() -> Result<()> {
    let mut b = Board::default();
    b.decks[0] = deck();
    let mut local = Local::new();
    let imported = [cue("loop", 330, Some(9), Some(470))];
    let mut pad = |b: &mut Board, slot, shift| -> Result<()> {
        if let Some(m) = hot_pad(&mut local, &imported, 0, &b.decks[0], slot, shift)? {
            // A room or recording must carry the same action as a local pad.
            b.apply(Actor::Solo, serde_json::from_value(json!(m))?)?;
        }
        Ok(())
    };
    pad(&mut b, 0, false)?;
    assert!(!b.decks[0].playing);
    b.decks[0].pos = 500.;
    pad(&mut b, 0, false)?;
    assert!(b.decks[0].playing);
    assert_eq!((b.decks[0].pos, b.decks[0].starts), (120., 1));
    b.advance(50);
    pad(&mut b, 9, false)?;
    let d = b.decks[0];
    assert_eq!(
        (d.pos, d.loop_in, d.loop_out, d.starts),
        (330., 330., 470., 1)
    );
    b.advance(142);
    assert_eq!(b.decks[0].pos, 332.);
    pad(&mut b, 0, false)?;
    assert!(!b.decks[0].looping());
    assert_eq!((b.decks[0].pos, b.decks[0].starts), (120., 1));
    b.apply(Actor::Solo, Change::new(0, Op::Pause, 0.).on(&b.decks[0]))?;
    pad(&mut b, 9, true)?;
    assert!(!b.decks[0].playing);
    assert_eq!(b.decks[0].pos, 330.);
    pad(&mut b, 9, false)?;
    assert!(b.decks[0].playing && b.decks[0].looping());
    assert_eq!(b.decks[0].starts, 2);
    Ok(())
}

#[test]
fn a_hot_cue_keeps_its_attack_on_a_synced_deck_even_after_preview() -> Result<()> {
    let mut b = Board {
        tempo_master: Some(0),
        ..Board::default()
    };
    b.decks[0] = Deck {
        playing: true,
        pos: 500.,
        ..deck()
    };
    b.decks[1] = Deck {
        sync: true,
        leader: 0,
        ..deck()
    };
    b.apply(Actor::Solo, Change::new(1, Op::CueOn, 1.).on(&b.decks[1]))?;
    let imported = [cue("attack", 300, Some(0), None)];
    let hit = hot_pad(&mut Local::new(), &imported, 1, &b.decks[1], 0, false)?.unwrap();
    b.apply(Actor::Solo, hit)?;
    b.apply(Actor::Solo, Change::new(1, Op::CueOff, 0.).on(&b.decks[1]))?;
    assert_eq!(b.decks[0].pos, 500.);
    let d = b.decks[1];
    assert!(d.playing && !d.holding);
    assert_eq!((d.pos, d.starts), (300., 1));
    Ok(())
}

#[test]
fn hot_pad_on_first_sample_keeps_a_playing_follower_on_the_clock() -> Result<()> {
    let mut b = Board {
        tempo_master: Some(0),
        ..Default::default()
    };
    for (i, d) in b.decks.iter_mut().enumerate().take(2) {
        *d = deck();
        d.id = Id([1 + i as u8; 32]);
        d.length = 2_000_000;
        d.pos = 54_000.;
        d.playing = true;
        d.owner = Some(Actor::Solo);
        d.marks = Marks {
            bpm: 120.,
            grid: 0.,
            cue: 0.,
            drop: 96_000.,
        };
        d.fader = 1.;
        d.leader = 0;
        d.sync = i != 0;
    }
    let mut local = Local::new();
    let imported = [cue("first", 0, Some(2), None)];
    let press = hot_pad(&mut local, &imported, 1, &b.decks[1], 2, false)?.unwrap();
    let clock = b.decks[0];
    b.apply(Actor::Solo, press)?;
    assert!(b.decks[1].follows(1), "the pad released Sync");
    assert_eq!(clock, b.decks[0]);
    assert_eq!(press.value, 0.);
    assert!(local.is_empty());
    Ok(())
}

#[test]
fn aligned_memory_has_one_stop_and_uses_the_same_beat_for_go_and_save() -> Result<()> {
    let mut d = deck();
    d.length = 200_000;
    d.marks.bpm = 120.;
    d.marks.grid = 0.;
    d.marks.cue = 50_208.;
    d.marks.drop = 50_208.;
    let msg = json!({
        "id": d.id, "rev": d.rev, "lines": [], "sections": [48000],
        "memory_beats": [[50208, 48000], [98100, 96000], [146401, 144000]]
    });
    let lines = PhraseLines::read(&d, &msg)?.unwrap();
    let raw = [
        cue("memory", 50_208, None, None),
        cue("pad", 98_100, Some(2), None),
        cue("loop", 98_100, None, Some(119_000)),
        cue("far", 146_401, None, None),
    ];
    let mut cues = raw.clone();
    lines.align_memories(&d, &mut cues);
    assert_eq!(cues[0].at, 48_000);
    assert_eq!(cues[1..], raw[1..]);
    let mut local = Local::new();
    let go = cue_jump(&local, cues.iter(), 0, &d, "memory")?;
    assert_eq!(go.value, 48_000.);
    d.pos = go.value;
    assert!(!memory_cue(&mut local, &cues, &d)?);
    assert!(local.is_empty());
    local.entry(d.id).or_default().pinned.insert(Field::Grid);
    let step = |d: &Deck, local: &Local, forward| {
        adjacent(
            local,
            cues.iter(),
            0,
            d,
            forward,
            false,
            Walk {
                stops: Stops {
                    stop_memory: true,
                    stop_sections: true,
                    stop_hot: false,
                    stop_loops: false,
                    ..Default::default()
                },
                phrases: Some(&lines),
                ..Default::default()
            },
        )
    };
    assert_eq!(step(&d, &local, true)?.value, 146_401.);
    d.pos = 52_000.;
    assert_eq!(step(&d, &local, false)?.value, 48_000.);
    for field in [Field::Cue, Field::Drop] {
        let mut own = local.clone();
        own.entry(d.id).or_default().pinned.insert(field);
        assert_eq!(step(&d, &own, false)?.value, 50_208.);
    }
    for stale in [
        Deck {
            rev: d.rev + 1,
            ..d
        },
        Deck {
            id: Id([8; 32]),
            ..d
        },
        Deck {
            has_grid: Some(false),
            ..d
        },
        Deck {
            length: 49_000,
            ..d
        },
        Deck {
            marks: Marks {
                grid: 900.,
                ..d.marks
            },
            ..d
        },
    ] {
        let mut unchanged = raw.clone();
        lines.align_memories(&stale, &mut unchanged);
        assert_eq!(unchanged, raw);
    }
    Ok(())
}

#[test]
fn go_uses_the_selected_key_even_under_a_local_pad_and_checks_the_loop_end() -> Result<()> {
    let d = deck();
    let imported = [
        cue("covered", 300, Some(0), Some(500)),
        cue("same", 400, Some(1), None),
        cue("outside", 600, None, Some(1001)),
    ];
    let mut local = Local::new();
    local
        .entry(d.id)
        .or_default()
        .cues
        .push(cue("same", 100, Some(0), None));
    let go = |key| cue_jump(&local, imported.iter(), 2, &d, key);
    let own = go("same")?;
    assert_eq!((own.side, own.op, own.value), (2, Op::Seek, 100.));
    let covered = go("covered")?;
    assert_eq!(
        (covered.op, covered.value, covered.loop_end),
        (Op::CueLoop, 300., Some(500))
    );
    assert!(go("outside").is_err());
    assert!(go("absent").is_err());
    Ok(())
}

#[test]
fn same_walk_for_all_stops_preserves_dedicated_hot_steps() -> Result<()> {
    let mut d = deck();
    d.marks.cue = 140.;
    d.marks.drop = 380.;
    let imported = [
        cue("hotloop", 135, Some(1), Some(210)),
        cue("pad", 150, Some(0), None),
        cue("memory", 170, None, None),
        cue("loop", 200, None, Some(260)),
        Cue {
            memory: true,
            ..cue("dual", 270, Some(3), None)
        },
    ];
    let notes = Notes {
        places: vec![cue("place", 130, None, Some(180))],
        ..Default::default()
    };
    let lines = PhraseLines {
        id: d.id,
        rev: d.rev,
        lines: vec![123, 160, 170],
        sections: vec![160],
        phrases: vec![124, 126, 128, 135, 170],
        ..Default::default()
    };
    let local = Local::new();
    let step = |d: &Deck, stops, forward, hot_only| {
        adjacent(
            &local,
            imported.iter(),
            0,
            d,
            forward,
            hot_only,
            Walk {
                stops,
                notes: Some(&notes),
                phrases: Some(&lines),
                ..Default::default()
            },
        )
    };
    let off = Stops {
        stop_memory: false,
        stop_hot: false,
        stop_loops: false,
        stop_sections: false,
        stop_phrases: false,
        stop_notes: false,
    };
    assert!(step(&d, off, true, false).is_err());
    for (stops, expected, end) in [
        (Stops::default(), 124., None),
        (
            Stops {
                stop_phrases: true,
                ..off
            },
            124.,
            None,
        ),
        (
            Stops {
                stop_memory: true,
                ..off
            },
            140.,
            None,
        ),
        (
            Stops {
                stop_hot: true,
                ..off
            },
            135.,
            Some(210),
        ),
        (
            Stops {
                stop_loops: true,
                ..off
            },
            200.,
            Some(260),
        ),
        (
            Stops {
                stop_sections: true,
                ..off
            },
            160.,
            None,
        ),
        (
            Stops {
                stop_notes: true,
                ..off
            },
            130.,
            None,
        ),
    ] {
        let hit = step(&d, stops, true, false)?;
        assert_eq!((hit.value, hit.loop_end), (expected, end));
        assert_eq!(step(&d, stops, true, true)?.value, 135.);
        let back = step(
            &Deck {
                pos: expected + 2.,
                ..d
            },
            stops,
            false,
            false,
        )?;
        assert_eq!((back.value, back.loop_end), (expected, end));
    }
    // A bass entry is a separate stop. A saved loop at a diamond wins the tie.
    let after = |pos| step(&Deck { pos, ..d }, Stops::default(), true, false);
    assert_eq!(after(126.)?.value, 128.);
    assert_eq!(after(128.)?.value, 130.);
    assert_eq!(after(130.)?.loop_end, Some(210));
    let mut walk = d;
    for expected in [
        124., 126., 128., 130., 135., 140., 150., 160., 170., 200., 270., 380.,
    ] {
        let hit = step(&walk, Stops::default(), true, false)?;
        assert_eq!(hit.value, expected);
        walk.pos = hit.value;
    }
    assert_eq!(
        step(&Deck { pos: 210., ..d }, Stops::default(), true, false)?.value,
        270.
    );
    assert_eq!(
        step(&Deck { pos: 270., ..d }, Stops::default(), true, false)?.value,
        380.
    );
    d.rev += 1;
    assert!(
        step(
            &d,
            Stops {
                stop_sections: true,
                stop_phrases: true,
                ..off
            },
            true,
            false
        )
        .is_err()
    );
    Ok(())
}

#[test]
fn note_navigation_distinguishes_missing_hidden_and_covered_imports() -> Result<()> {
    let d = deck();
    let source = cue("source", 200, Some(2), Some(250));
    let mut notes = Notes::default();
    notes.on.insert(
        source.key.clone(),
        Note {
            text: "Entrance".into(),
            cue: Some(source.clone()),
            ..Default::default()
        },
    );
    let step = |mine: Edits, present: bool, hot: bool| {
        let local = Local::from([(d.id, mine)]);
        adjacent(
            &local,
            present.then_some(&source).into_iter(),
            0,
            &d,
            true,
            false,
            Walk {
                stops: Stops {
                    stop_notes: true,
                    stop_hot: hot,
                    stop_memory: false,
                    stop_loops: false,
                    ..Stops::default()
                },
                notes: Some(&notes),
                phrases: None,
                ..Default::default()
            },
        )
    };

    // A note always seeks. Only the matching visible pad can start the loop.
    for present in [false, true] {
        let seek = step(Edits::default(), present, false)?;
        assert_eq!((seek.value, seek.loop_end), (200., None));
    }
    let landed = step(Edits::default(), true, true)?;
    assert_eq!((landed.value, landed.loop_end), (200., Some(250)));
    let hidden = Edits {
        hidden: [source.key.clone()].into(),
        ..Default::default()
    };
    assert!(step(hidden.clone(), true, false).is_err());
    assert!(step(hidden, false, false).is_err());
    let own = |key| Edits {
        cues: vec![cue(key, 300, Some(2), None)],
        ..Default::default()
    };
    assert!(step(own("other"), true, false).is_err());
    assert_eq!(step(own("source"), false, false)?.value, 300.);
    Ok(())
}

#[test]
fn repeated_memory_press_respects_imports_and_a_note_does_not_reserve_a_beat() -> Result<()> {
    let mut local = Local::new();
    let d = deck();
    let at = nearest_memory_beat(&d);
    let imported = [Cue {
        memory: true,
        ..cue("a", at, Some(0), None)
    }];
    assert!(!memory_cue(&mut local, &imported, &d)?);
    assert!(local.is_empty());
    local.entry(d.id).or_default().hidden.insert("a".into());
    assert!(memory_cue(&mut local, &imported, &d)?);
    assert!(!memory_cue(&mut local, &imported, &d)?);
    assert!(hot_pad(&mut local, &imported, 0, &d, 2, false)?.is_none());
    let pad = point(&local, imported.iter(), d.id, 2).unwrap();
    assert!(pad.name.is_empty());
    Ok(())
}

const A: &str = "mine-0000000000000001";
const B: &str = "mine-0000000000000002";
fn marker(at: u64, memory: bool, pad: Option<usize>) -> Value {
    json!({"at":at,"memory":memory,"pad":pad,"name":"","note":"","hover":false,"hidden":false,"end":null,"art":null})
}
fn put(key: &str, was: &Value, now: &Value) -> Value {
    json!({"key":key,"was":was,"now":now})
}
fn undo(reply: &Value) -> Vec<Value> {
    reply
        .as_array()
        .unwrap()
        .iter()
        .map(|p| put(p["key"].as_str().unwrap(), &p["now"], &p["was"]))
        .collect()
}
#[derive(Default)]
struct Sheet {
    mine: Local,
    all: HashMap<String, Notes>,
    imported: Vec<Cue>,
}
impl Sheet {
    fn save(&mut self, puts: Vec<Value>) -> Result<Value> {
        let batch = Batch::prepare(
            &self.mine,
            &self.all,
            &self.imported,
            &deck(),
            &json!({"puts":puts}),
        )?;
        Ok(batch.apply(&mut self.mine, &mut self.all, deck().id))
    }
    fn saved(&self) -> Value {
        json!([self.mine, self.all])
    }
}

#[test]
fn one_undo_restores_a_swap_and_stale_or_conflicting_batches_are_atomic() -> Result<()> {
    let mut s = Sheet::default();
    let (a, b) = (marker(20, true, Some(0)), marker(30, false, Some(1)));
    s.save(vec![put(A, &Value::Null, &a), put(B, &Value::Null, &b)])?;
    let old = s.saved();
    let (x, y) = (marker(20, true, Some(1)), marker(30, false, Some(0)));
    assert!(s.save(vec![put(A, &a, &x)]).is_err());
    assert!(s.save(vec![put(A, &a, &x), put(B, &y, &b)]).is_err());
    assert_eq!(s.saved(), old);
    let swapped = s.save(vec![put(A, &a, &x), put(B, &b, &y)])?;
    assert_eq!(
        point(&s.mine, std::iter::empty(), deck().id, 1)
            .unwrap()
            .key,
        A
    );
    s.save(undo(&swapped))?;
    assert_eq!(s.saved(), old);
    let clear = s.save(vec![put(A, &a, &marker(20, true, None))])?;
    let moved = s.save(vec![
        put(A, &marker(20, true, None), &x),
        put(B, &b, &marker(30, true, None)),
    ])?;
    assert!(s.mine[&deck().id].cues[1].is_memory());
    s.save(undo(&moved))?;
    s.save(undo(&clear))?;
    assert_eq!(s.saved(), old);
    Ok(())
}

#[test]
fn places_move_between_stores_without_creating_synthetic_cues() -> Result<()> {
    let mut s = Sheet::default();
    let mut place = marker(20, false, None);
    place["at"] = Value::Null;
    place["name"] = json!("Drop");
    place["note"] = json!("Keep this");
    place["art"] = json!({"ink":"sky","icon":"note"});
    let created = s.save(vec![put(A, &Value::Null, &place)])?;
    assert!(s.mine.is_empty());
    let place = &created[0]["now"];
    assert_eq!(place["at"], 120);
    let mut both = place.clone();
    both["pad"] = json!(2);
    both["memory"] = json!(true);
    let moved = s.save(vec![put(A, place, &both)])?;
    assert_eq!(moved[0]["now"]["art"]["icon"], "mark");
    assert_eq!(s.all[&deck().id.to_string()].on[A].text, "Keep this");
    assert!(s.all[&deck().id.to_string()].places.is_empty());
    assert!(s.mine[&deck().id].cues[0].is_memory());
    s.save(undo(&moved))?;
    assert!(s.mine.is_empty());
    s.save(undo(&created))?;
    assert!(s.all.is_empty());
    assert!(s.save(vec![put(A, &Value::Null, &both)]).is_err());
    Ok(())
}

#[test]
fn imported_positions_are_fixed_and_concurrent_notes_keep_both_texts() -> Result<()> {
    let mut s = Sheet {
        imported: vec![cue("a", 50, Some(4), None)],
        ..Default::default()
    };
    let old = marker(50, false, Some(4));
    let mut changed = old.clone();
    changed["note"] = json!("One");
    changed["art"] = json!({"icon":"loop","ink":"mint"});
    changed["hover"] = json!(true);
    let mut illegal = changed.clone();
    illegal["at"] = json!(10);
    assert!(s.save(vec![put("a", &old, &illegal)]).is_err());
    let start = s.save(vec![put("a", &old, &changed)])?;
    let mut next = changed.clone();
    next["hidden"] = json!(true);
    next["note"] = json!("Two");
    let mut stale = changed.clone();
    stale["note"] = json!("");
    let reply = s.save(vec![put("a", &stale, &next)])?;
    assert_eq!(reply[0]["now"]["note"], "Two\nOne");
    assert_eq!(reply[0]["was"]["note"], "One");
    let edits = &s.mine[&deck().id];
    assert!(edits.cues.is_empty() && edits.hidden.contains("a"));
    let note = &s.all[&deck().id.to_string()].on["a"];
    assert_eq!(note.cue.as_ref(), Some(&s.imported[0]));
    assert!(note.hover);
    s.save(undo(&reply))?;
    s.save(undo(&start))?;
    assert_eq!(s.saved(), Sheet::default().saved());
    Ok(())
}

#[test]
fn moving_and_restoring_a_high_imported_pad_cannot_assign_a_new_one() -> Result<()> {
    let mut s = Sheet {
        imported: vec![cue("a", 50, Some(15), None)],
        ..Default::default()
    };
    let old = marker(50, false, Some(15));
    let mut hidden = old.clone();
    hidden["hidden"] = json!(true);
    let hide = put("a", &old, &hidden);
    let moved = marker(100, false, Some(15));
    let copy = put(A, &Value::Null, &moved);
    assert!(s.save(vec![copy.clone()]).is_err());
    for pad in [8, 14, 16] {
        let other = put(A, &Value::Null, &marker(100, false, Some(pad)));
        assert!(s.save(vec![hide.clone(), other]).is_err());
    }
    let reply = s.save(vec![copy.clone(), hide])?;
    assert_eq!(s.mine[&deck().id].cues[0].slot, Some(15));
    s.save(undo(&reply))?;
    assert_eq!(s.saved(), Sheet::default().saved());

    let notes = s.all.entry(deck().id.to_string()).or_default();
    notes.when.entry(A.into()).or_default().was = Some((100, None, Some(15)));
    assert!(s.save(vec![put(A, &Value::Null, &old)]).is_err());
    assert!(s.save(vec![put(B, &Value::Null, &moved)]).is_err());
    s.save(vec![copy])?;
    Ok(())
}

#[test]
fn invalid_inputs_are_rejected_before_an_edit_can_be_applied() {
    let mut s = Sheet::default();
    for (field, value) in [
        ("at", json!(1000)),
        ("end", json!(20)),
        ("end", json!(1001)),
        ("pad", json!(8)),
        ("name", json!("x".repeat(129))),
        ("note", json!("x".repeat(1001))),
        ("note", json!("a\u{0000}b")),
        ("hidden", json!(true)),
    ] {
        let mut state = marker(20, true, None);
        state[field] = value;
        assert!(
            s.save(vec![put(A, &Value::Null, &state)]).is_err(),
            "{field}"
        );
    }
    let memory = marker(20, true, None);
    assert!(
        s.save(vec![
            put(A, &Value::Null, &memory),
            put(B, &Value::Null, &marker(20, true, Some(3)))
        ])
        .is_err()
    );
    assert!(s.save(vec![put("foreign", &Value::Null, &memory)]).is_err());
    assert!(s.mine.is_empty() && s.all.is_empty());
}

#[test]
fn a_look_without_flag_choices_reads_and_writes_as_before() -> Result<()> {
    let old = json!({"ink":"red","icon":"mark"});
    let style: CueStyle = serde_json::from_value(old.clone())?;
    assert_eq!(style, CueStyle::new(Ink::Red, Symbol::Mark));
    assert_eq!(json!(style), old);
    let chosen = json!({"ink":"red","icon":"mark","side":"left","weight":"top"});
    let style: CueStyle = serde_json::from_value(chosen.clone())?;
    assert_eq!(json!(style), chosen);
    Ok(())
}
