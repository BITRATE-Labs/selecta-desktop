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
        publish(&mut c, key, 0..48)?;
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
        moved: (board.decks[1].pos - s.cue) / MS,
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
