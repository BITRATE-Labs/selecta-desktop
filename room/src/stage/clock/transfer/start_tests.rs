//! Where a start lands beside a deck that plays, pressed a little early or
//! late and delivered by the network, the controller and the audio block.
use super::*;

const MS: f64 = 48.;
const CUE: f64 = 4. * 24_000.;

struct Start {
    sync: bool,
    quantize: bool,
    /// The press against the beat of the deck that plays, in ms.
    late: f64,
    /// On its way to the room's clock, in ms.
    latency: f64,
    tempos: [f64; 2],
    cue: f64,
    /// Beats from the cue to the place the grid is counted from.
    beats: f64,
    hot: bool,
}
struct Landed {
    /// Between the press and the start, in ms.
    wait: f64,
    /// The first beat heard against the nearest one of the other deck, in ms.
    error: f64,
    /// How far into the cue it starts. Negative leads into it.
    moved: f64,
    board: Board,
}

fn press(c: &mut Clock, m: Change) -> Result<()> {
    let ticket = c.participants[&OWNER].ticket + 1;
    let m = Box::new(m);
    c.command(
        OWNER,
        Msg::Action {
            ticket,
            m,
            card: None,
        },
    )
}

fn until(d: &Deck, bpm: f64) -> f64 {
    (d.marks.grid - d.pos) / beat(d.marks.bpm) * beat(bpm)
}

fn ready(tempos: [f64; 2], sync: bool, cue: f64) -> Result<Clock> {
    let mut c = room();
    for (i, bpm) in tempos.into_iter().enumerate() {
        let key = select(&mut c, OWNER, i, 71 + i as u8)?;
        publish(&mut c, key, 0..0)?;
        arrive(&mut c, key);
        let d = &mut c.board.decks[i];
        d.marks.bpm = bpm;
        d.marks.grid = if i == 0 { 311. } else { cue };
        d.marks.cue = if i == 0 { 311. } else { cue };
    }
    act(&mut c, OWNER, 1, Op::Seek, cue)?;
    if sync {
        act(&mut c, OWNER, 1, Op::Sync, 1.)?;
    }
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    Ok(c)
}

fn start(s: &Start) -> Result<Landed> {
    let mut c = ready(s.tempos, s.sync, s.cue)?;
    c.board.decks[1].marks.grid += s.beats * beat(s.tempos[1]);
    let pressed = 311. + 8. * beat(s.tempos[0]) + s.late * MS;
    c.advance((pressed + s.latency * MS) as u64)?;
    let d = c.board.decks[1];
    // The desk sends a hot cue that has to meet a beat as a jump and a start.
    let exact = s.hot && !s.quantize && !s.sync;
    if s.hot {
        let mut pad = Change::new(1, Op::Seek, s.cue).on(&d);
        pad.hot_cue = exact;
        press(&mut c, pad)?;
    }
    if !exact {
        let mut play = Change::new(1, Op::Play, 0.).on(&d);
        play.next_beat = s.quantize;
        press(&mut c, play)?;
    }
    c.advance(c.now + 2 * u64::from(RATE))?;
    landed(&c, s.cue, pressed)
}

/// How deck 2 started, `pressed` being the frame it could start from.
fn landed(c: &Clock, cue: f64, pressed: f64) -> Result<Landed> {
    let (at, board) = c
        .journal
        .iter()
        .map(|m| (m.event.at, m.event.board))
        .find(|(_, b)| b.decks[1].playing)
        .context("It never started")?;
    let [lead, own] = [0, 1].map(|i| board.bpm(i));
    // A beat up to a quarter old is still heard.
    let mut next = until(&board.decks[1], own).rem_euclid(beat(own));
    if next > 0.75 * beat(own) {
        next -= beat(own);
    }
    let count = (own / lead).log2().round().max(0.).exp2();
    let apart = (next - until(&board.decks[0], lead)) / (beat(lead) / count);
    Ok(Landed {
        wait: (at as f64 - pressed) / MS,
        error: (apart - apart.round()) * beat(lead) / count / MS,
        moved: (board.decks[1].pos - cue) / MS,
        board: c.board,
    })
}

#[test]
fn a_start_lands_on_the_beat_however_it_was_pressed_and_sent() -> Result<()> {
    for (sync, quantize) in [(false, false), (true, false), (false, true), (true, true)] {
        for hot in [false, true] {
            for tempos in [[128., 128.], [128., 122.], [174., 87.], [87., 174.]] {
                for (late, latency) in [(-120., 45.), (35., 15.), (30., 105.)] {
                    let s = Start {
                        sync,
                        quantize,
                        late,
                        latency,
                        tempos,
                        cue: CUE,
                        beats: 0.,
                        hot,
                    };
                    let l = start(&s)?;
                    let off = if sync || quantize { 0. } else { late + latency };
                    let case = format!("{sync} {quantize} {hot} {tempos:?} {late}+{latency}");
                    assert!((l.error - off).abs() < 0.03, "{case}: {} ms off", l.error);
                    assert!((l.wait - latency).abs() < 0.03, "{case}: waited {}", l.wait);
                    assert_eq!(l.board.decks[1].sync, sync);
                    // Only Sync changes the tempo.
                    let own = if sync && tempos[1] == 122. {
                        128.
                    } else {
                        tempos[1]
                    };
                    assert_eq!(l.board.bpm(1), own);
                    assert_eq!(l.board.bpm(0), tempos[0]);
                }
            }
        }
    }
    Ok(())
}

#[test]
fn a_cue_at_the_start_of_the_file_waits_only_for_a_beat_ahead() -> Result<()> {
    for (sync, own) in [(false, 128.), (true, 128.), (false, 122.)] {
        for beats in [0., 1., 8., 32.] {
            for (late, waits) in [(-60., 60.), (-1., 1.), (20., 0.), (90., 0.), (200., 268.75)] {
                let l = start(&Start {
                    sync,
                    quantize: true,
                    late,
                    latency: 0.,
                    tempos: [128., own],
                    cue: 0.,
                    beats,
                    hot: false,
                })?;
                let case = format!("{sync} {own} {beats} {late} ms");
                assert!((l.wait - waits).abs() < 0.05, "{case}: waited {}", l.wait);
                assert!(l.error.abs() < 0.05, "{case}: {} ms off", l.error);
                let skipped = if waits > 0. { 0. } else { late };
                assert!((l.moved - skipped).abs() < 0.05, "{case}: {}", l.moved);
                assert_eq!(l.board.decks[1].sync, sync);
            }
        }
    }
    Ok(())
}

#[test]
fn a_start_with_nothing_to_meet_is_immediate() -> Result<()> {
    for case in 0..4 {
        let mut c = ready([128., 128.], false, CUE)?;
        c.advance(5_000)?;
        match case {
            0 => act(&mut c, OWNER, 0, Op::Pause, 0.)?,
            1 => c.board.decks[0].has_grid = Some(false),
            2 => c.board.decks[1].has_grid = Some(false),
            _ => c.board.decks[1].no_tempo = true,
        }
        let mut play = Change::new(1, Op::Play, 0.).on(&c.board.decks[1]);
        play.next_beat = true;
        press(&mut c, play)?;
        let d = c.board.decks[1];
        assert!(d.playing && d.pos == CUE, "{case}");
    }
    Ok(())
}

// Each of these once ended Sync without a word.
#[test]
fn sync_survives_a_jump_to_a_marker_near_the_start_and_a_replay() -> Result<()> {
    for late in [3_000, 9_000, 17_000, 21_000] {
        // The cue is less than a beat into the file.
        let mut c = ready([128., 128.], true, 900.)?;
        act(&mut c, OWNER, 1, Op::Play, 0.)?;
        c.advance(c.now + 200_000 + late)?;
        let m = Change::new(1, Op::Seek, 900.).on(&c.board.decks[1]);
        press(&mut c, m)?;
        c.advance(c.now + 48_000)?;
        let d = c.board.decks[1];
        assert!(
            d.sync && !d.loose && d.playing && d.pos < 100_000.,
            "{late}"
        );
        let apart = (until(&d, 128.) - until(&c.board.decks[0], 128.)) / beat(128.);
        assert!((apart - apart.round()).abs() < 1e-3, "{late}: {apart}");

        // Played to its end, Play starts it again.
        c.board.decks[1].pos = c.board.decks[1].length as f64;
        c.board.decks[1].playing = false;
        let m = Change::new(1, Op::Play, 0.).on(&c.board.decks[1]);
        press(&mut c, m)?;
        c.advance(c.now + 48_000)?;
        let d = c.board.decks[1];
        assert!(d.sync && !d.loose && d.playing, "replay {late}");
        let apart = (until(&d, 128.) - until(&c.board.decks[0], 128.)) / beat(128.);
        assert!(
            (apart - apart.round()).abs() < 1e-3,
            "replay {late}: {apart}"
        );
    }
    Ok(())
}

/// Deck 1 plays. The track of deck 2 is chosen and still on its way.
fn on_its_way(tempos: [f64; 2], sync: bool, cue: f64, gridless: bool) -> Result<(Clock, Key)> {
    let mut c = room();
    let lead = select(&mut c, OWNER, 0, 71)?;
    publish(&mut c, lead, 0..0)?;
    arrive(&mut c, lead);
    let d = &mut c.board.decks[0];
    (d.marks.bpm, d.marks.grid) = (tempos[0], 311.);
    d.pos = 311.;
    act(&mut c, OWNER, 0, Op::Play, 0.)?;
    let id = Id([91; 32]);
    let marks = Marks {
        bpm: tempos[1],
        grid: CUE,
        cue,
        ..Default::default()
    };
    let mut m = Change::select(1, id, marks, c.board.decks[1].rev + 1);
    m.load.sync = sync;
    m.has_grid = Some(!gridless);
    let card = Card {
        id,
        cue: cue as usize,
        frames: 48 * PAGE,
        ..Card::default()
    };
    let ticket = c.participants[&OWNER].ticket + 1;
    c.command(
        OWNER,
        Msg::Action {
            ticket,
            m: Box::new(m),
            card: Some(Box::new(card)),
        },
    )?;
    let key = c.tracks[1].unwrap();
    publish(&mut c, key, 0..0)?;
    if gridless {
        // Measured from the sound, so it comes with the sound.
        let grid = Marks { cue: 0., ..marks };
        c.cache.get_mut(&key).unwrap().spec.as_mut().unwrap().grid = Some(grid);
    }
    assert!(!c.board.decks[1].ready());
    Ok((c, key))
}
/// The whole track at once, for every DJ.
fn arrive(c: &mut Clock, key: Key) {
    let b = media::pack(key, 0, &vec![[0.125, -0.5]; PAGE]);
    let digest = media::digest(&b);
    for page in &mut c.cache.get_mut(&key).unwrap().pages {
        *page = Some(Page::Packed(b.clone(), digest));
    }
    for p in c.participants.values_mut() {
        p.has.insert(key, vec![true; 48]);
    }
    c.apply_ready();
}
/// What the desk sends for Play and for a hot cue while the track loads.
fn press_loading(c: &mut Clock, sync: bool, quantize: bool, hot: Option<f64>) -> Result<()> {
    let d = c.board.decks[1];
    let exact = !sync && !quantize;
    if let Some(at) = hot {
        let mut pad = Change::new(1, Op::Seek, at).on(&d);
        pad.hot_cue = exact;
        press(c, pad)?;
        if exact {
            return Ok(());
        }
    }
    let mut play = Change::new(1, Op::Play, 0.).on(&d);
    play.next_beat = quantize;
    press(c, play)
}

#[test]
fn a_start_pressed_while_its_track_loads_comes_in_on_the_beat_when_it_is_there() -> Result<()> {
    for (sync, quantize) in [(false, false), (true, false), (false, true), (true, true)] {
        // A cue at the start of the file leaves no room to lead in. A hot cue
        // further in has it, also when the load cue has none.
        for (cue, hot) in [
            (CUE, None),
            (0., None),
            (0., Some(CUE)),
            (CUE, Some(7. * 24_000.)),
        ] {
            for (tempos, gridless) in [
                ([128., 128.], false),
                ([128., 122.], false),
                ([174., 87.], false),
                ([128., 122.], true),
            ] {
                for after in [77., 260., 444., 1_500.] {
                    let case =
                        format!("{sync} {quantize} {cue} {hot:?} {tempos:?} {gridless} {after}");
                    let (mut c, key) = on_its_way(tempos, sync, cue, gridless)?;
                    c.advance((311. + 8. * beat(tempos[0]) - 120. * MS) as u64)?;
                    press_loading(&mut c, sync, quantize, hot)?;
                    c.advance(c.now + (after * MS) as u64)?;
                    assert!(!c.board.decks[1].playing, "{case}");
                    let there = c.now as f64;
                    arrive(&mut c, key);
                    c.advance(c.now + u64::from(RATE))?;
                    let from = hot.unwrap_or(cue);
                    let l = landed(&c, from, there)?;
                    let d = l.board.decks[1];
                    assert!(d.playing && d.starts == 1 && d.sync == sync, "{case}");
                    if !sync && !quantize {
                        assert_eq!((l.wait, l.moved), (0., 0.), "{case}");
                        continue;
                    }
                    assert!(l.error.abs() < 0.05, "{case}: {} ms off", l.error);
                    if from == 0. {
                        let step = beat(tempos[0].min(l.board.bpm(1))) / MS;
                        assert!(l.wait < 0.76 * step, "{case}: waited {}", l.wait);
                    } else {
                        // The press is long ago. Now it starts in phase, at once.
                        assert_eq!(l.wait, 0., "{case}");
                        assert!(l.moved.abs() <= 0.51 * beat(d.marks.bpm) / MS, "{case}");
                    }
                }
            }
        }
    }
    Ok(())
}

#[test]
fn a_start_pressed_while_loading_beside_nothing_is_immediate() -> Result<()> {
    for sync in [false, true] {
        for hot in [None, Some(7. * 24_000.)] {
            let (mut c, key) = on_its_way([128., 122.], sync, CUE, false)?;
            act(&mut c, OWNER, 0, Op::Pause, 0.)?;
            press_loading(&mut c, sync, true, hot)?;
            c.advance(c.now + 20_000)?;
            arrive(&mut c, key);
            let d = c.board.decks[1];
            assert!(d.playing && d.pos == hot.unwrap_or(CUE), "{sync} {hot:?}");
        }
    }
    Ok(())
}

#[test]
fn a_start_that_waits_for_its_track_or_its_beat_ends_with_any_press_but_a_loop() -> Result<()> {
    type Way<'a> = &'a dyn Fn(&mut Clock) -> Result<()>;
    let stop = |c: &mut Clock| {
        let d = c.board.decks[1];
        let press = DeckPress {
            action: Transport::Stop { sampler: false },
            decks: vec![(1, d.id, d.rev)],
            input: Default::default(),
        };
        let ticket = c.participants[&OWNER].ticket + 1;
        c.command(OWNER, Msg::Transport { ticket, press })
    };
    // A preview ends where it began, and nothing follows it.
    let preview = |c: &mut Clock, who, down: (Op, f64), up: (Op, f64)| {
        act(c, who, 1, down.0, down.1)?;
        c.advance(c.now + 480)?;
        act(c, who, 1, up.0, up.1)
    };
    let (on, off) = ((Op::CueOn, 0.), (Op::CueOff, 0.));
    let ways: [(&str, Way); 13] = [
        ("nothing", &|_| Ok(())),
        ("a loop", &|c| act(c, OWNER, 1, Op::ToggleLoop, 4.)),
        ("cue tap", &|c| preview(c, OWNER, on, off)),
        ("cue tap of the other DJ", &|c| preview(c, FRIEND, on, off)),
        ("a key", &|c| {
            preview(c, OWNER, (Op::Keyboard, 5.), (Op::Keyboard, -5.))
        }),
        ("pause", &|c| act(c, OWNER, 1, Op::Pause, 0.)),
        ("the other DJ", &|c| act(c, FRIEND, 1, Op::Pause, 0.)),
        ("stop all", &stop),
        ("fader down", &|c| act(c, OWNER, 1, Op::ReturnCue, 0.)),
        ("a place", &|c| act(c, OWNER, 1, Op::Seek, 3. * 24_000.)),
        ("the same place", &|c| act(c, OWNER, 1, Op::Seek, 0.)),
        ("passed on", &|c| act(c, OWNER, 1, Op::Release, 0.)),
        ("disconnected", &|c| {
            c.links.insert(7, OWNER);
            c.disconnect(7, false);
            Ok(())
        }),
    ];
    for (name, way) in ways {
        for there in [false, true] {
            for (sync, hot) in [
                (false, None),
                (true, None),
                (false, Some(0.)),
                (true, Some(0.)),
            ] {
                if name == "a key" && !there {
                    continue;
                }
                let case = format!("{name} {there} {sync} {hot:?}");
                let (mut c, key) = on_its_way([128., 128.], sync, 0., false)?;
                // Half a beat after the last one, the start of a file waits.
                c.advance((311. + 8.5 * beat(128.)) as u64)?;
                press_loading(&mut c, sync, true, hot)?;
                if there {
                    arrive(&mut c, key);
                    assert!(!c.board.decks[1].playing, "{case}");
                }
                c.advance(c.now + 480)?;
                way(&mut c)?;
                if !there {
                    arrive(&mut c, key);
                }
                c.advance(c.now + 2 * u64::from(RATE))?;
                let d = c.board.decks[1];
                let started = ["nothing", "a loop"].contains(&name);
                let heard = started || there && (name.starts_with("cue") || name == "a key");
                assert_eq!((d.playing, d.starts), (started, heard.into()), "{case}");
                assert_eq!(d.looping(), name == "a loop", "{case}");
                if name == "a place" {
                    assert_eq!(d.pos, 3. * 24_000., "{case}");
                }
            }
        }
    }
    Ok(())
}

/// The start can lead in to the cue, and a start that waits goes on from it.
#[test]
fn a_loop_on_a_start_that_waits_counts_from_the_chosen_place() -> Result<()> {
    let far = CUE + 4. * beat(128.);
    for (sync, quantize) in [(true, false), (false, true), (true, true)] {
        for (hot, bars) in [(None, 0.25), (None, 4.), (Some(far), 0.25), (Some(far), 4.)] {
            for there in [false, true] {
                for after in [77., 260., 444., 1_500.] {
                    let case = format!("{sync} {quantize} {hot:?} {bars} {there} {after}");
                    let (mut c, key) = on_its_way([128., 128.], sync, CUE, false)?;
                    let hear = |c: &mut Clock, yes| {
                        let friend = c.participants.get_mut(&FRIEND).unwrap();
                        friend.has.insert(key, vec![yes; 48]);
                        c.apply_ready();
                    };
                    c.advance((311. + 8. * beat(128.) - 120. * MS) as u64)?;
                    if there {
                        arrive(&mut c, key);
                        hear(&mut c, false);
                    }
                    press_loading(&mut c, sync, quantize, hot)?;
                    c.advance(c.now + 2_000)?;
                    act(&mut c, OWNER, 1, Op::ToggleLoop, bars)?;
                    c.advance(c.now + (after * MS) as u64)?;
                    assert!(!c.board.decks[1].playing, "{case}");
                    if there {
                        hear(&mut c, true);
                    } else {
                        arrive(&mut c, key);
                    }
                    c.advance(c.now + 4_800)?;
                    let (d, lead) = (c.board.decks[1], c.board.decks[0]);
                    let from = hot.unwrap_or(CUE);
                    assert!(d.playing && d.sync == sync && !d.loose, "{case}");
                    let range = [d.loop_in, d.loop_out];
                    assert_eq!(range, [from, from + bars * 4. * beat(128.)], "{case}");
                    assert!((range[0]..range[1]).contains(&d.pos), "{case}");
                    let apart = (until(&d, 128.) - until(&lead, 128.)) / beat(128.);
                    assert!((apart - apart.round()).abs() < 1e-3, "{case}: {apart}");
                }
            }
        }
    }
    Ok(())
}
