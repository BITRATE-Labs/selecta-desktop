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

/// Every way a paused deck starts, pressed on any device and by any DJ.
fn starts() -> Vec<(&'static str, Op, bool)> {
    vec![
        ("play", Op::Play, false),
        ("hot cue", Op::Seek, true),
        ("hot cue loop", Op::CueLoop, true),
    ]
}
fn start(b: &Board, side: usize, (_, op, hot): (&str, Op, bool)) -> Change {
    let mut m = Change::new(side, op, 0.).on(&b.decks[side]);
    m.hot_cue = hot;
    m.loop_end = (op == Op::CueLoop).then_some(48_000);
    m.solo_fader = true;
    m
}
fn owned_by(mut b: Board, who: Actor) -> Board {
    for d in &mut b.decks {
        d.owner = d.owner.map(|_| who);
    }
    b
}

#[test]
fn any_start_raises_a_closed_fader_only_while_nothing_else_plays() {
    type Case = (&'static str, f32, fn(&mut Board));
    let cases: [Case; 11] = [
        ("nothing else", 1., |_| ()),
        ("stopped before", 1., |b| {
            input(b, 1, Op::Play, 0., false);
            input(b, 1, Op::Pause, 0., false);
        }),
        ("previewed on Cue", 1., |b| {
            input(b, 1, Op::CueOn, 0., true);
            assert_eq!(b.decks[1].fader, 0.);
            input(b, 1, Op::CueOff, 0., true);
        }),
        ("another deck", 0., |b| input(b, 0, Op::Play, 0., false)),
        ("another deck, closed", 0., |b| {
            b.decks[0].fader = 0.;
            input(b, 0, Op::Play, 0., false);
        }),
        ("another DJ", 0., |b| {
            b.decks[0].owner = Some(Actor::Dj(7));
            b.decks[0].playing = true;
        }),
        ("another deck on Cue", 0., |b| {
            input(b, 0, Op::CueOn, 0., false)
        }),
        ("a sample", 0., |b| b.sampler.mask = 1),
        ("the audience mic", 0., |b| {
            b.mic = Some(OnAir {
                who: Actor::Dj(7),
                mode: 1,
            });
        }),
        ("closed by hand", 0., |b| input(b, 1, Op::Fader, 0., false)),
        ("partly open", 0.37, |b| input(b, 1, Op::Fader, 0.37, false)),
    ];
    for how in starts() {
        for source in [InputSource::Mouse, InputSource::Keyboard, InputSource::Midi] {
            for who in [Actor::Solo, Actor::Host, Actor::Dj(1)] {
                for (name, fader, prepare) in cases {
                    let mut b = waiting();
                    input(&mut b, 0, Op::Pause, 0., false);
                    prepare(&mut b);
                    b.decks[1].owner = Some(who);
                    let mut m = start(&b, 1, how);
                    m.input = source;
                    b.apply(who, m).unwrap();
                    assert!(b.decks[1].playing);
                    assert_eq!(b.decks[1].fader, fader, "{} {name} {who:?}", how.0);
                }
            }
        }
    }
}

#[test]
fn a_hot_cue_on_a_running_deck_and_an_unallowed_start_move_nothing() {
    for how in starts() {
        let mut b = waiting();
        input(&mut b, 0, Op::Pause, 0., false);
        let mut m = start(&b, 1, how);
        m.solo_fader = false;
        b.apply(Actor::Solo, m).unwrap();
        assert_eq!(b.decks[1].fader, 0., "{}", how.0);
        if how.2 {
            b.apply(Actor::Solo, start(&b, 1, how)).unwrap();
            assert_eq!(b.decks[1].fader, 0., "{}", how.0);
        }
    }
}

#[test]
fn a_load_without_permission_leaves_the_choice_to_play() {
    let mut b = Board::default();
    b.decks[1].fader = 0.;
    load(&mut b, 1, false, false);
    assert_eq!(b.decks[1].fader, 0.);
    input(&mut b, 1, Op::Play, 0., true);
    assert_eq!(b.decks[1].fader, 1.);
}

#[test]
fn the_raised_start_sounds_exactly_like_an_open_fader() {
    let clip = std::sync::Arc::new(Clip::new(
        Id([2; 32]),
        (0..480_000)
            .map(|i| [(i as f32 * 0.05).sin() * 0.5; 2])
            .collect(),
    ));
    let render = |mut b: Board| {
        b.apply(Actor::Solo, start(&b, 1, starts()[0])).unwrap();
        let mut m = Mixer::default();
        m.board = b;
        m.clips[1] = Some(clip.clone());
        let mut out = vec![Output::default(); 9600];
        m.render(&mut out);
        out.iter().map(|o| o.master).collect::<Vec<_>>()
    };
    let mut closed = waiting();
    input(&mut closed, 0, Op::Pause, 0., false);
    let mut open = closed;
    input(&mut open, 1, Op::Fader, 1., false);
    let heard = render(closed);
    assert!(heard.iter().any(|s| s[0].abs() > 0.1));
    assert_eq!(heard, render(open));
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
    assert!(
        b.apply(Actor::Dj(0), start).is_err(),
        "somebody else's deck"
    );
    let mut room = owned_by(b, Actor::Dj(0));
    room.decks[1].owner = Some(Actor::Dj(7));
    let mut taken = room;
    taken.decks[1].playing = true;
    assert!(taken.apply(Actor::Dj(0), start).is_err());
    room.apply(Actor::Dj(0), start).unwrap();
    assert!(room.decks[0].playing);
    b.apply(Actor::Solo, start).unwrap();
    assert!(b.decks[0].playing);
    assert_eq!(b.decks[0].fader, 0.23);
    input(&mut b, 0, Op::Pause, 0., false);
    assert!(b.apply(Actor::Solo, start).is_err());
}

#[test]
fn an_opt_out_and_failed_commands_do_not_open_a_channel() {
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
}

#[test]
fn a_load_raises_for_every_device_and_dj_but_never_as_a_replacement() {
    for who in [Actor::Solo, Actor::Host, Actor::Dj(1)] {
        for (source, playing, fader) in [
            (InputSource::Mouse, false, 1.),
            (InputSource::Midi, false, 1.),
            (InputSource::Mouse, true, 0.),
        ] {
            let mut b = Board::default();
            load(&mut b, 0, false, false);
            b.decks[0].playing = playing;
            b.decks[1].fader = 0.;
            let mut m = Change::select(1, Id([1; 32]), Marks::default(), 1);
            m.input = source;
            m.solo_fader = true;
            b = owned_by(b, Actor::Dj(7));
            b.apply(who, m).unwrap();
            assert_eq!(b.decks[1].fader, fader, "{who:?} {source:?} {playing}");
        }
    }
    let mut b = Board::default();
    load(&mut b, 1, false, false);
    input(&mut b, 1, Op::Play, 0., false);
    let mut m = Change::select(1, Id([9; 32]), Marks::default(), b.decks[1].rev + 1);
    m.replace_before = Some(b.decks[1].rev);
    m.mute_on_load = true;
    m.solo_fader = true;
    b.apply(Actor::Solo, m).unwrap();
    assert_eq!(b.decks[1].fader, 0.);
}
