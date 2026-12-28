//! A deck moved by hand lets go of the beat alone and keeps its tempo.
use selecta_engine::*;

const HOLD: u64 = 9600;

fn act(b: &mut Board, i: usize, op: Op, x: f64) {
    b.apply(Actor::Solo, Change::new(i, op, x).on(&b.decks[i]))
        .unwrap();
}
/// Deck 0 is Master, with its own Sync as given. The others follow.
fn mix(own: bool, faders: &[f64]) -> Board {
    let mut b = Board::default();
    for (i, &fader) in faders.iter().enumerate() {
        let marks = Marks {
            bpm: [174., 172., 176., 170.][i],
            grid: 153. + (i * 27) as f64,
            cue: 50521.,
            ..Default::default()
        };
        let mut c = Change::select(i, Id([i as u8 + 1; 32]), marks, 1);
        c.load.sync = i > 0 || own;
        b.apply(Actor::Solo, c).unwrap();
        let ready = Change::new(i, Op::Ready, 40_000_000.).on(&b.decks[i]);
        b.apply(Actor::System, ready).unwrap();
        act(&mut b, i, Op::Fader, fader);
        act(&mut b, i, Op::Play, 1.);
        b.advance(4711);
    }
    assert_eq!(b.tempo_master, Some(0));
    b
}
/// Beats between two decks, off the nearest whole one.
fn off(b: &Board, i: usize, j: usize) -> f64 {
    let phase = |i: usize| {
        let d = &b.decks[i];
        (d.pos - d.marks.grid) / beat(d.marks.bpm)
    };
    let x = phase(i) - phase(j);
    x - x.round()
}
fn on(b: &Board, i: usize, j: usize) -> bool {
    off(b, i, j).abs() < 1e-6
}
/// Where every deck is after this many frames without a hand.
fn free(b: &Board, n: u64) -> [f64; DECKS] {
    std::array::from_fn(|i| b.decks[i].pos + b.base_speed(i) * n as f64)
}
#[track_caller]
fn stayed(b: &Board, want: &[f64; DECKS], decks: &[usize]) {
    for &i in decks {
        let gap = b.decks[i].pos - want[i];
        assert!(gap.abs() < 1e-3, "deck {i} moved {gap} frames");
    }
}
#[track_caller]
fn loose(b: &Board, decks: &[usize]) {
    let now: Vec<_> = (0..DECKS).filter(|&i| b.decks[i].loose).collect();
    assert_eq!(now, decks, "loose decks");
}
/// Two cues on top of each other, as Align, Smart Snap and Live load do.
fn line_up(b: &mut Board, target: usize, leader: usize) {
    let mut m = Change::new(target, Op::AlignPoint, 900_000.).on(&b.decks[target]);
    let Deck { id, rev, .. } = b.decks[leader];
    m.align = Some(Alignment {
        leader,
        id,
        rev,
        at: 700_000.,
    });
    b.apply(Actor::Solo, m).unwrap();
}
/// The three ways to move a deck on purpose. Each takes `HOLD` frames.
fn shove(b: &mut Board, i: usize, how: usize) {
    match how {
        0 => {
            for _ in 0..10 {
                act(b, i, Op::Wheel, 200.);
                b.advance(HOLD / 10);
            }
        }
        1 => {
            act(b, i, Op::Touch, 1.);
            b.advance(HOLD);
            act(b, i, Op::Touch, 0.);
        }
        _ => {
            act(b, i, Op::Nudge, 0.04);
            b.advance(HOLD);
        }
    }
    b.advance(4800);
}
const SHOVED: u64 = HOLD + 4800;

fn turn(b: &mut Board, i: usize, distance: f64, release: bool) {
    // Include the DJ's setting in the recorded control, like the room wire.
    let mut v = serde_json::to_value(Change::new(i, Op::Wheel, distance).on(&b.decks[i])).unwrap();
    v["jog_breaks_sync"] = release.into();
    b.apply(Actor::Solo, serde_json::from_value(v).unwrap())
        .unwrap();
}

#[test]
fn separated_rim_pulses_preserve_the_adjustment_without_extending_the_bend() {
    let mut b = mix(true, &[1.; 3]);
    let speed = b.base_speed(1);
    let natural = free(&b, 4 * 4800 + 12_000);
    for _ in 0..4 {
        turn(&mut b, 1, 200., false);
        b.advance(2160);
        assert_eq!(b.speed(1), speed);
        b.advance(2640);
        assert!(!on(&b, 1, 0));
    }
    b.advance(12_000);
    assert!(b.decks[1].jog.empty() && b.decks[1].sync);
    loose(&b, &[1]);
    stayed(&b, &natural, &[0, 2]);
    assert!((b.decks[1].pos - natural[1] - speed * 800. * 0.16).abs() < 1e-5);

    let mut brush = mix(true, &[1.; 2]);
    let mut legacy = brush;
    act(&mut legacy, 1, Op::Wheel, 200.);
    legacy.advance(2160);
    assert!(on(&legacy, 1, 0) && legacy.decks[1].jog.empty());
    turn(&mut brush, 1, 200., false);
    brush.advance(12_000);
    assert!(on(&brush, 1, 0) && brush.decks[1].jog.empty());
}

#[test]
fn a_manual_turn_releases_only_this_deck_and_keeps_its_current_tempo() {
    for i in [0, 1] {
        let mut b = mix(true, &[1.; 3]);
        let bpm = b.bpm(i);
        let natural = free(&b, 16_000);
        act(&mut b, i, Op::Touch, 1.);
        assert!(b.decks[i].sync);
        turn(&mut b, i, 75., true);
        assert!(!b.decks[i].sync);
        b.advance(1000);
        act(&mut b, i, Op::Touch, 0.);
        b.advance(15_000);
        assert!((b.bpm(i) - bpm).abs() < 1e-6);
        assert!(!on(&b, i, 2));
        stayed(&b, &natural, &[1 - i, 2]);
        assert!(b.decks[2].sync && b.decks[1 - i].sync);
        act(&mut b, i, Op::Sync, 1.);
        assert!(b.decks[i].sync && on(&b, i, 2));
    }
}

#[test]
fn temporary_slip_scratch_never_releases_sync() {
    let mut b = mix(true, &[1.; 2]);
    act(&mut b, 1, Op::Slip, 1.);
    act(&mut b, 1, Op::Touch, 1.);
    turn(&mut b, 1, 4000., true);
    b.advance(HOLD);
    act(&mut b, 1, Op::Touch, 0.);
    assert!(b.decks[1].sync && on(&b, 1, 0));
}

#[test]
fn moment_1_a_nudged_follower_alone_goes_loose_and_stays_where_it_was_put() {
    for how in 0..3 {
        let mut b = mix(true, &[1.; 3]);
        let (want, bpm) = (free(&b, SHOVED), b.bpm(0));
        shove(&mut b, 1, how);
        stayed(&b, &want, &[0, 2]);
        loose(&b, &[1]);
        assert!(b.decks[1].sync && b.decks[1].jog.empty());
        let put = off(&b, 1, 0);
        assert!(put.abs() > 0.005, "{put}");
        b.advance(480_000);
        assert!((off(&b, 1, 0) - put).abs() < 1e-6);
        // The tempo stays matched.
        act(&mut b, 0, Op::Pitch, 3.);
        assert!((0..3).all(|i| b.bpm(i) == b.bpm(0) && b.bpm(i) != bpm));
        // One press.
        let others = [b.decks[0], b.decks[2]];
        act(&mut b, 1, Op::Sync, 2.);
        assert!(on(&b, 1, 0));
        loose(&b, &[]);
        assert_eq!(others, [b.decks[0], b.decks[2]]);
    }
}

#[test]
fn moment_2_a_nudged_master_goes_loose_alone_and_stays_master() {
    for own in [false, true] {
        for how in 0..3 {
            // The last one is silent and stays with the others.
            let mut b = mix(own, &[1., 0.5, 0.8, 0.]);
            let (want, bpm) = (free(&b, SHOVED), b.bpm(0));
            shove(&mut b, 0, how);
            stayed(&b, &want, &[1, 2, 3]);
            loose(&b, &[0]);
            assert_eq!((b.tempo_master, b.bpm(3)), (Some(0), bpm));
            assert!(!on(&b, 0, 1));
            // It still sets the tempo.
            act(&mut b, 0, Op::Pitch, 2.);
            assert!(b.bpm(1) != bpm && b.bpm(1) == b.bpm(0));
            // Cue points and drags put it anywhere. The others keep the beat.
            let want = free(&b, 1000);
            act(&mut b, 0, Op::Seek, 777_777.);
            assert_eq!(b.decks[0].pos, 777_777.);
            act(&mut b, 0, Op::ScrubTo, 888_888.);
            b.advance(1000);
            act(&mut b, 0, Op::EndScrub, 0.);
            stayed(&b, &want, &[1, 2, 3]);
            loose(&b, &[0]);
            act(&mut b, 0, Op::Sync, 1.);
            assert!(on(&b, 0, 1) && on(&b, 0, 3) && b.decks[0].sync);
            stayed(&b, &want, &[1, 2, 3]);
            loose(&b, &[]);
            assert_eq!(b.tempo_master, Some(0));
        }
    }
}

#[test]
fn moment_3_master_pressed_on_a_loose_deck_brings_the_others() {
    for side in [0, 1] {
        for held in [false, true] {
            let mut b = mix(true, &[1.; 3]);
            act(&mut b, side, Op::Nudge, 0.05);
            if held {
                act(&mut b, side, Op::Touch, 1.);
                b.advance(HOLD);
            }
            let put = b.decks[side].pos;
            act(&mut b, side, Op::TempoMaster, 1.);
            if held {
                b.advance(HOLD);
                act(&mut b, side, Op::Touch, 0.);
            }
            assert_eq!((b.tempo_master, b.decks[side].pos), (Some(side), put));
            assert!((0..3).all(|i| on(&b, i, side)));
            loose(&b, &[]);
        }
    }
}

#[test]
fn moment_4_when_the_others_stop_the_master_is_the_beat_and_nothing_moves() {
    for how in 0..4 {
        let mut b = mix(true, &[1., 1., 0.]);
        if how == 3 {
            b.decks[1].pos = 40_000_000. - 3000.;
            act(&mut b, 1, Op::Sync, 1.);
        }
        act(&mut b, 0, Op::Nudge, 0.05);
        loose(&b, &[0]);
        let want = free(&b, 20_000);
        match how {
            0 => act(&mut b, 1, Op::Pause, 0.),
            1 => act(&mut b, 1, Op::Fader, 0.),
            2 => act(&mut b, 1, Op::Unload, 1.),
            _ => (),
        }
        b.advance(20_000);
        stayed(&b, &want, &[0, 2]);
        assert_eq!(b.tempo_master, Some(0));
        // Decks still running unheard say that they are off its beat.
        loose(&b, if how == 1 { &[1, 2] } else { &[2] });
        // Back in after a cut: the correction by hand is still there.
        if how == 1 {
            act(&mut b, 1, Op::Fader, 1.);
            stayed(&b, &want, &[0, 1, 2]);
            assert!((off(&b, 0, 1) - 0.05).abs() < 1e-6);
            act(&mut b, 1, Op::Pause, 0.);
            loose(&b, &[2]);
            act(&mut b, 1, Op::Play, 1.);
            assert!(on(&b, 1, 0));
            stayed(&b, &want, &[0, 2]);
        }
    }
}

#[test]
fn moment_5_a_deck_brought_in_joins_the_beat_that_is_heard() {
    for sync_first in [false, true] {
        let mut b = mix(true, &[1., 1., 0.]);
        act(&mut b, 2, if sync_first { Op::Pause } else { Op::Sync }, 0.);
        act(&mut b, 0, Op::Nudge, 0.05);
        b.advance(5000);
        let want = free(&b, 0);
        if sync_first {
            act(&mut b, 2, Op::Play, 1.);
        } else {
            act(&mut b, 2, Op::Seek, 654_321.);
            act(&mut b, 2, Op::Sync, 1.);
        }
        assert!(on(&b, 2, 1) && !on(&b, 2, 0));
        stayed(&b, &want, &[0, 1]);
        loose(&b, &[0]);
        // A jump of the only heard follower lands on its own old beat.
        let old = b.decks[1];
        act(&mut b, 1, Op::Seek, 999_999.);
        let beats = (b.decks[1].pos - old.pos) / beat(old.marks.bpm);
        assert!((beats - beats.round()).abs() < 1e-6 && on(&b, 1, 2));
        loose(&b, &[0]);
    }
}

#[test]
fn a_deck_lined_up_by_its_drop_with_a_loose_master_joins_the_beat_that_is_heard() {
    // Live load and Smart Snap press Sync and then line up two cues.
    for playing in [false, true] {
        let mut b = mix(true, &[1., 1., 0.]);
        if !playing {
            act(&mut b, 2, Op::Pause, 0.);
        }
        act(&mut b, 0, Op::Nudge, 0.2);
        let want = free(&b, 0);
        act(&mut b, 2, Op::Sync, 2.);
        line_up(&mut b, 2, 0);
        assert!(b.decks[2].playing && on(&b, 2, 1) && !on(&b, 2, 0));
        stayed(&b, &want, &[0, 1]);
        loose(&b, &[0]);
    }
}

#[test]
fn moment_6_alone_on_air_the_master_is_the_beat_and_nothing_blinks() {
    for how in 0..3 {
        let mut b = mix(true, &[1., 0., 0.]);
        shove(&mut b, 0, how);
        loose(&b, &[]);
        let gap = b.decks[0].pos - free(&mix(true, &[1., 0., 0.]), SHOVED)[0];
        assert!(gap.abs() > 100., "{how}: {gap}");
        assert!(on(&b, 1, 0) && on(&b, 2, 0));
        assert_eq!(b.tempo_master, Some(0));
    }
    // One comes in while the hand is still on it: that one is heard now.
    let mut b = mix(true, &[1., 0., 0.]);
    let want = free(&b, 2 * HOLD);
    act(&mut b, 0, Op::Touch, 1.);
    b.advance(HOLD);
    act(&mut b, 1, Op::Fader, 1.);
    b.advance(HOLD);
    act(&mut b, 0, Op::Touch, 0.);
    stayed(&b, &want, &[1, 2]);
    loose(&b, &[0]);
}

fn check_brush(faders: &[f64], side: usize, turn: f64, held: u64, end: Op) {
    let mut b = mix(false, faders);
    let want = free(&b, 12_000);
    act(&mut b, side, Op::Touch, 1.);
    if turn != 0. {
        act(&mut b, side, Op::Wheel, turn);
    }
    b.advance(held);
    act(&mut b, side, end, 0.);
    b.advance(12_000 - held);
    stayed(&b, &want, &[0, 1, 2]);
    loose(&b, &[]);
    assert!(b.decks[side].jog.empty());
}

#[test]
fn moment_7_a_brush_puts_only_the_touched_deck_back() {
    for faders in [[1., 1., 1.], [1., 0., 0.]] {
        for side in 0..3 {
            for (turn, held) in [(0., 7100), (700., 4800), (-700., 3000)] {
                for end in [Op::Touch, Op::LetGo] {
                    check_brush(&faders, side, turn, held, end);
                }
            }
        }
    }
    // Trembling on the rim adds up to nothing. A slow turn adds up.
    for side in 0..3 {
        let mut b = mix(false, &[1.; 3]);
        for n in 0..2000 {
            act(&mut b, side, Op::Wheel, [24., -24.][n % 2]);
            b.advance(480);
        }
        loose(&b, &[]);
        for _ in 0..30 {
            act(&mut b, side, Op::Wheel, 24.);
            b.advance(1500);
        }
        loose(&b, &[side]);
        // A brush on a loose deck goes back to where it was put. The rim
        // fine-tunes it.
        b.advance(4800);
        let want = free(&b, 6000);
        act(&mut b, side, Op::Touch, 1.);
        b.advance(3000);
        act(&mut b, side, Op::Touch, 0.);
        b.advance(3000);
        stayed(&b, &want, &[0, 1, 2]);
        let want = free(&b, 6000);
        act(&mut b, side, Op::Wheel, 100.);
        b.advance(6000);
        assert!((b.decks[side].pos - want[side] - 16.).abs() < 0.5);
        loose(&b, &[side]);
    }
    // Nobody to be in time with: fine moves stay, as always.
    let mut b = mix(false, &[1.]);
    let want = free(&b, 6000);
    act(&mut b, 0, Op::Wheel, 200.);
    b.advance(6000);
    assert!((b.decks[0].pos - want[0] - 32.).abs() < 1e-3);
}

fn check_mouse_drag(faders: &[f64], side: usize, lost: bool) {
    let mut b = mix(true, faders);
    // The rim still trembles when the mouse takes hold.
    act(&mut b, side, Op::Wheel, 24.);
    let want = free(&b, 17_000);
    for speed in [7., -7., 7.] {
        act(&mut b, side, Op::Scrub, speed);
        b.advance(4000);
    }
    act(&mut b, side, Op::ScrubTo, 777_777.);
    b.advance(1000);
    if !lost {
        act(&mut b, side, Op::EndScrub, 0.);
    }
    b.advance(4000);
    loose(&b, &[]);
    assert!(on(&b, 1, 0) && on(&b, 2, 0));
    assert!((b.decks[side].pos - want[side]).abs() > 100_000.);
    let heard = faders[1] > 0.;
    for i in (0..3).filter(|&i| i != side && (side > 0 || heard)) {
        stayed(&b, &want, &[i]);
    }
}

#[test]
fn moment_8_a_mouse_drag_never_breaks_sync() {
    for faders in [[1., 1., 1.], [1., 0., 0.]] {
        for side in 0..3 {
            for lost in [false, true] {
                check_mouse_drag(&faders, side, lost);
            }
        }
    }
}

#[test]
fn moment_9_a_scratch_under_slip_comes_back_on_the_beat() {
    for side in 0..3 {
        for reverse in [false, true] {
            let mut b = mix(true, &[1.; 3]);
            act(&mut b, side, Op::Slip, 1.);
            let want = free(&b, 40_000);
            let op = if reverse { Op::Reverse } else { Op::Touch };
            act(&mut b, side, op, 1.);
            for _ in 0..20 {
                if !reverse {
                    act(&mut b, side, Op::Wheel, -900.);
                }
                b.advance(1000);
            }
            act(&mut b, side, op, 0.);
            b.advance(20_000);
            stayed(&b, &want, &[0, 1, 2]);
            loose(&b, &[]);
        }
    }
}

#[test]
fn moment_10_the_mix_hands_over_without_a_jump() {
    for end in [Op::Fader, Op::Pause] {
        // Corrected on the Master: the next deck takes over, on the beat.
        let mut b = mix(true, &[1., 1., 0.]);
        act(&mut b, 0, Op::Nudge, 0.05);
        let want = free(&b, 5000);
        act(&mut b, 0, end, 0.);
        b.advance(5000);
        assert_eq!(b.tempo_master, Some(1));
        stayed(&b, &want, &[1, 2]);
        loose(&b, if end == Op::Fader { &[0] } else { &[] });
        // Corrected on the next deck: it takes over where it is.
        let mut b = mix(true, &[1., 1., 0.]);
        act(&mut b, 1, Op::Nudge, 0.05);
        let want = free(&b, 5000);
        act(&mut b, 0, end, 0.);
        b.advance(5000);
        assert_eq!(b.tempo_master, Some(1));
        stayed(&b, &want, &[1, 2]);
        loose(&b, if end == Op::Fader { &[0, 2] } else { &[2] });
        // A deck on the beat goes before a loose one.
        let mut b = mix(true, &[1., 1., 0.4]);
        act(&mut b, 1, Op::Nudge, 0.05);
        act(&mut b, 0, end, 0.);
        assert_eq!(b.tempo_master, Some(2));
        assert!(b.decks[1].loose && !b.decks[2].loose);
    }
}

#[test]
fn sync_pressed_with_a_hand_on_the_deck_lands_when_it_lets_go() {
    for side in [0, 1] {
        let mut b = mix(true, &[1.; 3]);
        let want = free(&b, 3 * HOLD);
        act(&mut b, side, Op::Touch, 1.);
        b.advance(HOLD);
        loose(&b, &[side]);
        act(&mut b, side, Op::Sync, 1.);
        b.advance(HOLD);
        loose(&b, &[]);
        act(&mut b, side, Op::Touch, 0.);
        b.advance(HOLD);
        assert!(on(&b, 0, 1) && on(&b, 0, 2));
        stayed(&b, &want, &[1 - side, 2]);
    }
}

fn move_linked_layers(heard: bool, held: bool) -> Board {
    let both = |b: &mut Board, op, x| {
        let c = Change::new(0, op, x).on(&b.decks[0]).paired(&b.decks[2]);
        b.apply(Actor::Solo, c).unwrap();
    };
    let mut b = mix(true, &[1., f64::from(u8::from(heard)), 1.]);
    if held {
        both(&mut b, Op::Touch, 1.);
        if !heard {
            both(&mut b, Op::Wheel, -5000.);
        }
        b.advance(HOLD);
        both(&mut b, Op::Touch, 0.);
    } else {
        both(&mut b, Op::Nudge, 0.05);
    }
    b
}

#[test]
fn linked_layers_stay_together() {
    for heard in [true, false] {
        for held in [true, false] {
            let b = move_linked_layers(heard, held);
            assert!(on(&b, 0, 2) && on(&b, 0, 1) != heard);
            loose(&b, if heard { &[0, 2] } else { &[] });
        }
    }
}

#[test]
fn moving_a_pair_beside_the_master_leaves_both_decks_where_they_are() {
    let mut b = mix(true, &[1.; 4]);
    act(&mut b, 2, Op::Sync, 0.);
    act(&mut b, 3, Op::Sync, 4.);
    assert!(b.decks[3].explicit_sync);
    let before = b;
    act(&mut b, 2, Op::Nudge, 0.05);
    loose(&b, &[3]);
    for i in [0, 1, 3] {
        assert_eq!(b.decks[i].pos, before.decks[i].pos);
    }
    assert_eq!((b.tempo_master, b.decks[3].leader), (Some(0), 2));
}

#[test]
fn align_puts_a_loose_deck_on_the_beat() {
    for (target, lead) in [(0, 1), (1, 0)] {
        for off_beat in [target, lead] {
            let mut b = mix(true, &[1.; 2]);
            act(&mut b, off_beat, Op::Nudge, 0.05);
            let anchor = b.decks[lead];
            line_up(&mut b, target, lead);
            assert_eq!(b.decks[lead].pos, anchor.pos);
            assert!(on(&b, 0, 1));
            loose(&b, &[]);
        }
    }
}

struct Dice(u64);
impl Dice {
    fn roll(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
    fn next_move(&mut self, b: &Board) -> (usize, bool, Op, f64) {
        use Op::*;
        const HANDS: [Op; 9] = [
            Touch, Touch, Wheel, Wheel, LetGo, Nudge, Scrub, EndScrub, Reverse,
        ];
        const DESK: [Op; 11] = [
            Loop,
            Slip,
            Fader,
            Fader,
            Play,
            Pause,
            Sync,
            TempoMaster,
            Pitch,
            BeatJump,
            Seek,
        ];
        let i = self.roll(4);
        let hand = self.roll(3) > 0;
        let op = if hand {
            HANDS[self.roll(HANDS.len())]
        } else {
            DESK[self.roll(DESK.len())]
        };
        (i, hand, op, self.value(op, &b.decks[i]))
    }

    fn value(&mut self, op: Op, deck: &Deck) -> f64 {
        use Op::*;
        match op {
            Touch | Slip | Reverse => self.roll(2) as f64,
            Sync if deck.loose => 1.,
            Sync => self.roll(2) as f64,
            Play | TempoMaster => 1.,
            Wheel => (self.roll(100) as f64 - 49.5) * 24.,
            Nudge => 0.04,
            Scrub => self.roll(9) as f64 - 4.,
            Fader => self.roll(3) as f64 / 2.,
            Loop => [0., 1., 0.125][self.roll(3)],
            Pitch => self.roll(12) as f64 - 6.,
            BeatJump => 4.,
            Seek => 60_000. + self.roll(4_000_000) as f64,
            _ => 0.,
        }
    }

    fn advance_in_blocks(&mut self, mut parts: Board, n: u64) -> Board {
        let mut left = n;
        while left > 0 {
            let k = left.min(1 + self.roll(480) as u64);
            parts.advance(k);
            left -= k;
        }
        parts
    }
}

// Silent decks line up to a Master that is the only one heard, and all of
// them to one pressed under a hand.
fn master_calls_followers(b: &Board, i: usize) -> bool {
    let d = &b.decks[i];
    b.tempo_master == Some(i) && d.jog.moving() && d.jog.hand.is_none()
}

fn check_hand_scope(before: &Board, b: &Board, i: usize, seed: u64, op: Op) {
    let alone = |b: &Board, j: usize| {
        b.tempo_master == Some(i) && b.channel_gain(j) == 0. && !b.decks[i].loose
            || master_calls_followers(before, i)
    };
    assert_eq!(b.tempo_master, before.tempo_master, "{seed} {op:?}");
    for j in 0..4 {
        assert_eq!(b.bpm(j), before.bpm(j), "{seed} {op:?}");
        let was = before.decks[j].pos;
        assert!(
            j == i || b.decks[j].pos == was || alone(b, j),
            "{seed}: {op:?} on {i} moved {j} by {}",
            b.decks[j].pos - was
        );
    }
}

fn shared_beat(b: &Board, m: usize) -> Option<usize> {
    // The shared beat: the Master, or those it left.
    (0..4).find(|&j| {
        let d = &b.decks[j];
        let gives = j == m || d.follows(j) && b.decks[m].loose;
        gives && d.playing && !d.loose && !d.jog.moving() && !d.looping()
    })
}

fn check_advance(
    b: &Board,
    still: &Board,
    parts: &Board,
    want: &[f64; DECKS],
    seed: u64,
    op: Op,
) -> usize {
    let m = b.tempo_master.unwrap();
    assert!(!b.decks[m].follows(m));
    let lead = shared_beat(b, m);
    let mut seen = 0;
    for (j, expected) in want.iter().enumerate().take(4) {
        let (d, p) = (&b.decks[j], &parts.decks[j]);
        assert!((d.pos - p.pos).abs() < 1e-3, "{seed}: block size");
        let state = |d: &Deck| (d.loose, d.jog.frames, d.jog.hand.map(|h| (h.held, h.turn)));
        assert_eq!(state(d), state(p), "{seed}: block size");
        if d.jog.moving() || !d.playing || d.looping() {
            continue;
        }
        if !still.decks[j].jog.moving() {
            let hand = still.decks[m].jog.moving() && b.channel_gain(j) == 0.
                || master_calls_followers(still, m);
            assert!((d.pos - expected).abs() < 1e-3 || hand, "{seed}: {j} moved");
        }
        if let Some(lead) = lead
            && (d.follows(j) || j == m)
            && !d.loose
        {
            seen += 1;
            assert!(off(b, j, lead).abs() < 1e-5, "{seed} {op:?}: {j} is off");
        }
    }
    seen
}

/// Whatever the hands and the rest of the desk do, a hand moves its own deck
/// only and no tempo, and every solid deck is on the beat.
#[test]
fn random_hands_move_only_their_own_deck_and_no_tempo() {
    let (mut hands, mut seen) = (0, 0);
    for seed in 1..500_u64 {
        let mut r = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut b = mix(seed % 2 == 0, &[1., (seed % 3) as f64 / 2., 1., 0.]);
        for _ in 0..150 {
            let (i, hand, op, x) = r.next_move(&b);
            let before = b;
            // The desk refuses some of these, such as Play on a playing deck.
            if b.apply(Actor::Solo, Change::new(i, op, x).on(&b.decks[i]))
                .is_err()
            {
                b = before;
                continue;
            }
            if hand {
                hands += 1;
                check_hand_scope(&before, &b, i, seed, op);
            }
            let n = 1 + r.roll(9000) as u64;
            let (master, want) = (b.tempo_master, free(&b, n));
            let still = b;
            let parts = r.advance_in_blocks(b, n);
            b.advance(n);
            assert_eq!(b.tempo_master, master, "{seed}");
            seen += check_advance(&b, &still, &parts, &want, seed, op);
        }
    }
    assert!(hands > 20_000 && seen > 20_000, "{hands} {seen}");
}
