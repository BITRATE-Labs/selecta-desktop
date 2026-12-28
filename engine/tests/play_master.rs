use selecta_engine::*;

fn change(b: &mut Board, side: usize, op: Op, value: f64) {
    b.apply(Actor::Solo, Change::new(side, op, value).on(&b.decks[side]))
        .unwrap();
}
fn load(b: &mut Board, side: usize, bpm: Option<f64>, sync: bool) {
    let marks = Marks {
        bpm: bpm.unwrap_or(120.),
        ..Marks::default()
    };
    let mut m = Change::select(side, Id([side as u8 + 1; 32]), marks, b.decks[side].rev + 1);
    m.mute_on_load = true;
    m.load.sync = sync;
    m.no_tempo = bpm.is_none();
    m.has_grid = Some(bpm.is_some());
    b.apply(Actor::Solo, m).unwrap();
    b.apply(
        Actor::System,
        Change::new(side, Op::Ready, 480_000.).on(&b.decks[side]),
    )
    .unwrap();
}
fn paused() -> Board {
    let mut b = Board::default();
    load(&mut b, 0, Some(174.), false);
    change(&mut b, 0, Op::Fader, 1.);
    change(&mut b, 0, Op::Play, 1.);
    b.advance(144_000);
    change(&mut b, 0, Op::Pause, 0.);
    b
}

#[test]
fn play_takes_over_from_pause_even_at_zero_volume_but_loading_does_not() {
    let mut b = paused();
    change(&mut b, 0, Op::Master, 0.);
    load(&mut b, 1, Some(128.), false);
    assert_eq!(b.tempo_master, Some(0));
    let pos = b.decks[0].pos;
    change(&mut b, 1, Op::Play, 1.);
    assert_eq!(b.tempo_master, Some(1));
    assert_eq!(b.clock_deck(), Some(1));
    assert_eq!(b.bpm(1), 128.);
    assert_eq!(b.master, 0.);
    assert_eq!(b.channel_gain(1), 0.);
    b.advance(500);
    assert_eq!(b.decks[0].pos, pos);
    assert_eq!(b.decks[1].pos, 500.);
}

#[test]
fn cue_only_becomes_master_on_play_and_keeps_its_synced_speed() {
    let mut b = paused();
    load(&mut b, 1, Some(160.), true);
    change(&mut b, 1, Op::CueOn, 1.);
    b.advance(357);
    assert_eq!(b.tempo_master, Some(0));
    change(&mut b, 1, Op::Play, 1.);
    assert_eq!(b.tempo_master, Some(1));
    assert_eq!(b.bpm(1), 174.);
    assert_eq!(b.decks[1].starts, 1);
    change(&mut b, 1, Op::CueOff, 0.);
    assert!(b.decks[1].playing);
}

#[test]
fn a_silent_start_leaves_a_running_master_alone_then_the_open_channel_wins() {
    let mut b = paused();
    load(&mut b, 1, Some(128.), false);
    load(&mut b, 2, Some(130.), false);
    change(&mut b, 1, Op::Play, 1.);
    change(&mut b, 2, Op::Play, 1.);
    assert_eq!(b.tempo_master, Some(1));
    change(&mut b, 2, Op::Fader, 1.);
    assert_eq!(b.tempo_master, Some(2));
    change(&mut b, 1, Op::Pause, 0.);
    change(&mut b, 1, Op::Play, 1.);
    assert_eq!(b.tempo_master, Some(2));
}

#[test]
fn a_track_with_no_bpm_cannot_take_over() {
    let mut b = paused();
    load(&mut b, 1, None, false);
    change(&mut b, 1, Op::Play, 1.);
    assert_eq!(b.tempo_master, Some(0));
    change(&mut b, 1, Op::Fader, 1.);
    assert_eq!(b.tempo_master, Some(0));
}

#[test]
fn earlier_replays_keep_waiting_for_an_open_channel() {
    let mut b = paused();
    b.audible_handoff_only = true;
    load(&mut b, 1, Some(128.), false);
    change(&mut b, 1, Op::Play, 1.);
    assert_eq!(b.tempo_master, Some(0));
    change(&mut b, 1, Op::Fader, 1.);
    assert_eq!(b.tempo_master, Some(1));
}
