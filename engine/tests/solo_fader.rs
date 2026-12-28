use selecta_engine::*;

fn input(b: &mut Board, side: usize, op: Op, value: f64, allow: bool) {
    let mut c = Change::new(side, op, value).on(&b.decks[side]);
    c.solo_fader = allow;
    c.input = InputSource::Keyboard;
    b.apply(Actor::Solo, c).unwrap();
}
fn load(b: &mut Board, side: usize, allow: bool, mute: bool) {
    let mut change = Change::select(
        side,
        Id([side as u8 + 1; 32]),
        Marks::default(),
        b.decks[side].rev + 1,
    );
    change.solo_fader = allow;
    change.mute_on_load = mute;
    change.input = InputSource::Mouse;
    b.apply(Actor::Solo, change).unwrap();
    b.apply(
        Actor::System,
        Change::new(side, Op::Ready, 480_000.).on(&b.decks[side]),
    )
    .unwrap();
}
fn waiting() -> Board {
    let mut b = Board::default();
    load(&mut b, 0, true, false);
    input(&mut b, 0, Op::Play, 0., true);
    load(&mut b, 1, true, true);
    assert_eq!(b.decks[1].solo_fader, Some(SoloFader::Waiting));
    assert_eq!(b.decks[1].fader, 0.);
    b
}
#[test]
fn only_closed_faders_move_and_never_the_master() {
    for muted in [false, true] {
        let mut b = Board {
            master: 0.,
            ..Board::default()
        };
        b.decks[2].fader = 0.37;
        load(&mut b, 1, true, muted);
        assert_eq!(
            (b.decks[1].fader, b.decks[1].solo_fader),
            (1., Some(SoloFader::Raised))
        );
        load(&mut b, 2, true, muted);
        assert_eq!((b.decks[2].fader, b.decks[2].solo_fader), (0.37, None));
        assert_eq!(b.master, 0.);
        assert!(b.decks.iter().all(|d| !d.playing));
    }
}

#[test]
fn play_can_claim_the_unmoved_strip_once_after_the_other_deck_stops() {
    let mut b = waiting();
    input(&mut b, 0, Op::Pause, 0., true);
    input(&mut b, 1, Op::Play, 0., true);
    assert_eq!(
        (b.decks[1].fader, b.decks[1].solo_fader),
        (1., Some(SoloFader::Raised))
    );
    input(&mut b, 1, Op::Pause, 0., true);
    input(&mut b, 1, Op::Fader, 0., false);
    input(&mut b, 1, Op::Play, 0., true);
    assert_eq!(b.decks[1].fader, 0.);
}

#[test]
fn touching_zero_cueing_or_starting_in_a_mix_cancels_the_fallback() {
    for op in [Op::Fader, Op::CueOn, Op::Play] {
        let mut b = waiting();
        input(&mut b, 1, op, 0., true);
        if b.decks[1].playing {
            input(&mut b, 1, Op::Pause, 0., false);
        }
        input(&mut b, 0, Op::Pause, 0., false);
        input(&mut b, 1, Op::Play, 0., true);
        assert_eq!((b.decks[1].fader, b.decks[1].solo_fader), (0., None));
    }
}

#[test]
fn practice_start_rechecks_idle_and_identity_at_commit() {
    let mut b = Board::default();
    b.decks[0].fader = 0.23;
    load(&mut b, 0, true, true);
    load(&mut b, 1, true, false);
    let mut start = Change::new(0, Op::Play, 0.).on(&b.decks[0]);
    start.play_if_idle = true;
    start.solo_fader = true;
    let mut interrupted = b;
    input(&mut interrupted, 1, Op::Play, 0., false);
    assert!(interrupted.apply(Actor::Solo, start).is_err());
    assert!(!interrupted.decks[0].playing);
    let mut newer = b;
    load(&mut newer, 0, true, true);
    assert!(newer.apply(Actor::Solo, start).is_err());
    assert!(b.apply(Actor::Dj(0), start).is_err());
    b.apply(Actor::Solo, start).unwrap();
    assert!(b.decks[0].playing);
    assert_eq!(b.decks[0].fader, 0.23);
    input(&mut b, 0, Op::Pause, 0., false);
    assert!(b.apply(Actor::Solo, start).is_err());
}

#[test]
fn controller_opt_out_room_and_failed_commands_do_not_open_a_channel() {
    let mut b = waiting();
    input(&mut b, 0, Op::Pause, 0., false);
    let before = b;
    let mut stale = Change::new(1, Op::Play, 1.).on(&b.decks[1]);
    stale.solo_fader = true;
    stale.rev += 1;
    assert!(b.apply(Actor::Solo, stale).is_err());
    assert_eq!(b, before);
    input(&mut b, 1, Op::Play, 0., false);
    assert_eq!(b.decks[1].fader, 0.);
    for (who, source) in [
        (Actor::Solo, InputSource::Midi),
        (Actor::Host, InputSource::Mouse),
    ] {
        let mut b = Board::default();
        let mut m = Change::select(1, Id([1; 32]), Marks::default(), 1);
        m.input = source;
        m.solo_fader = true;
        b.apply(who, m).unwrap();
        assert_eq!(b.decks[1].fader, 0.);
    }
}
