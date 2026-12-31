//! Decks of a plan that follow the tempo of a deck outside it.
use super::*;

const BPM: f64 = 171.3;
const BEAT: f64 = 60. * RATE as f64 / BPM;
/// Decks 1 to 3 run on one beat. Deck 1 follows deck 3, which the plan does
/// not know.
fn led_from_outside() -> Live {
    let mut l = trio(&[0, 1, 2]);
    for d in l.mix.board.decks.iter_mut().take(3) {
        d.marks.bpm = BPM;
        d.has_grid = Some(true);
    }
    l.mix.board.tempo_master = Some(2);
    l.mix.board.decks[0].sync = true;
    l.mix.board.decks[0].leader = 2;
    let fade = level(1, MixLevel::Fader, 20_000, 60_000, 1., 0.);
    l.schedule_mix(0, plan(target(0), vec![fade])).unwrap();
    l
}

#[test]
fn a_new_tempo_from_a_deck_outside_the_plan_ends_it() {
    let mut l = led_from_outside();
    render(&mut l, 5_000);
    assert_eq!(l.schedule.status().state, MixPlanState::Running);
    press(&mut l, 2, Op::Pitch, 4.);
    render(&mut l, 1_000);
    assert!(l.mix.board.speed(0) > 1.03);
    assert_eq!(l.schedule.status().state, MixPlanState::Takeover);
    assert_eq!(l.mix.board.decks[1].fader, 1.);
}

#[test]
fn a_new_beat_from_a_deck_outside_the_plan_ends_it() {
    let grid = |l: &mut Live| {
        let deck = l.mix.board.decks[2];
        let mut m = Change::new(2, Op::Grid, 0.).on(&deck);
        m.marks = Some(Marks {
            grid: 3_000.,
            ..deck.marks
        });
        press_in(l, 0, m);
    };
    let seek = |to: f64| move |l: &mut Live| press(l, 2, Op::Seek, to);
    // The last lands on the same place in another beat. The others stay.
    let jumps: [&dyn Fn(&mut Live); 3] =
        [&seek(12_000.), &grid, &seek((5_000. + 2. * BEAT).round())];
    for (i, jump) in jumps.into_iter().enumerate() {
        let off = i < 2;
        let mut l = led_from_outside();
        render(&mut l, 5_000);
        jump(&mut l);
        render(&mut l, 25_000);
        let d = &l.mix.board.decks;
        assert_eq!((d[0].pos - d[1].pos).abs() > 1., off, "{i}");
        let state = l.schedule.status().state;
        assert_eq!(state == MixPlanState::Takeover, off, "{i}: {state:?}");
        assert_eq!(d[1].fader == 1., off, "{i}");
    }
    // Also between the install and the first sound after it.
    let mut l = led_from_outside();
    press(&mut l, 2, Op::Seek, 12_000.);
    render(&mut l, 1);
    assert_eq!(l.schedule.status().state, MixPlanState::Takeover);
}

/// The ends of a saved loop are whole frames, so its deck slips a little on
/// every round. Deck 1 follows by a few frames when the loop ends.
#[test]
fn a_saved_loop_on_a_deck_outside_the_plan_does_not_end_it() {
    let mut l = led_from_outside();
    render(&mut l, 5_000);
    let mut saved = Change::new(2, Op::CueLoop, BEAT.round()).on(&l.mix.board.decks[2]);
    saved.loop_end = Some((2. * BEAT).round() as u64);
    saved.hot_cue = true;
    press_in(&mut l, 0, saved);
    render(&mut l, 50_000);
    assert!(l.mix.board.decks[2].looping());
    press(&mut l, 2, Op::Loop, 0.);
    render(&mut l, 10_000);
    let d = &l.mix.board.decks;
    let slip = (d[0].pos - d[1].pos).abs();
    assert!((1. ..5.).contains(&slip), "{slip}");
    assert_eq!(l.schedule.status().state, MixPlanState::Finished);
}

/// Only a deck that follows the outside one moves with it.
#[test]
fn a_jump_outside_the_plan_leaves_unsynced_decks_alone() {
    let mut l = led_from_outside();
    l.mix.board.decks[0].sync = false;
    render(&mut l, 5_000);
    press(&mut l, 2, Op::Seek, 12_000.);
    render(&mut l, 1_000);
    press(&mut l, 2, Op::Pause, 0.);
    render(&mut l, 60_000);
    assert_eq!(l.schedule.status().state, MixPlanState::Finished);
    let d = &l.mix.board.decks;
    assert_eq!((d[0].pos, d[1].fader), (d[1].pos, 0.));
}

/// Another outside deck at the same tempo but between the beats takes the
/// lead.
#[test]
fn a_new_leader_off_the_beat_ends_the_plan() {
    for off in [0., 9_000.] {
        let mut l = led_from_outside();
        l.mix.board.decks[3] = l.mix.board.decks[2];
        l.mix.board.decks[3].id = target(3).id;
        l.mix.board.decks[3].pos += off;
        let sound = vec![[0.03; 2]; RATE as usize * 2];
        l.mix.clips[3] = Some(Arc::new(Clip::new(target(3).id, sound)));
        render(&mut l, 5_000);
        press(&mut l, 3, Op::TempoMaster, 1.);
        render(&mut l, 1_000);
        assert_eq!(l.mix.board.tempo_master, Some(3));
        let state = l.schedule.status().state;
        assert_eq!(state == MixPlanState::Takeover, off > 0., "{state:?}");
    }
}
