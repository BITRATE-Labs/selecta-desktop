use selecta_engine::{take::Live, *};
use std::sync::Arc;

fn ready() -> Live {
    let mut music = Live::default();
    let id = Id([63; 32]);
    let length = 48000;
    let audio = Arc::new(Clip::new(id, vec![[0.2, 0.1]; length]));
    music
        .mix
        .board
        .apply(
            Actor::Solo,
            Change::select(
                0,
                id,
                Marks {
                    bpm: 150.,
                    ..Default::default()
                },
                1,
            ),
        )
        .unwrap();
    let prepared = Change::new(0, Op::Ready, length as f64).on(&music.mix.board.decks[0]);
    music.mix.board.apply(Actor::System, prepared).unwrap();
    music.mix.clips[0] = Some(audio);
    music
}
fn act(l: &mut Live, op: Op, value: f64) {
    let m = Change::new(0, op, value).on(&l.mix.board.decks[0]);
    l.mix.board.apply(Actor::Solo, m).unwrap();
}

#[test]
fn pad_units_are_beats_and_all_actions_keep_the_transport_state() {
    let mut b = ready().mix.board;
    b.decks[0].length = 10_000_000;
    b.decks[0].pos = 2_000_000.;
    for n in [-1., 1., -4., 4., -16., 16., -64., 64.] {
        let old = b.decks[0];
        b.apply(Actor::Solo, Change::new(0, Op::BeatJump, n).on(&old))
            .unwrap();
        assert_eq!(b.decks[0].pos, old.pos + n * 19200.);
        assert!(!b.decks[0].playing);
    }
    let mut cue = Change::new(0, Op::CueLoop, 1000.).on(&b.decks[0]);
    cue.loop_end = Some(2300);
    b.apply(Actor::Solo, cue).unwrap();
    assert_eq!(b.decks[0].loop_in, 1000.);
    assert!(!b.decks[0].playing);
    b.apply(Actor::Solo, Change::new(0, Op::Play, 1.).on(&b.decks[0]))
        .unwrap();
    b.advance(1400);
    assert_eq!(b.decks[0].pos, 1100.);
    cue.loop_end = Some(12_000_000);
    assert!(b.apply(Actor::Solo, cue).is_err());
    b.apply(
        Actor::Solo,
        Change::new(0, Op::BeatJump, 1.).on(&b.decks[0]),
    )
    .unwrap();
    assert!(b.decks[0].playing && !b.decks[0].looping());
    assert_eq!(b.decks[0].starts, 1);
}

#[test]
fn a_jump_past_the_end_names_the_deck() {
    let mut b = ready().mix.board;
    let refused = |b: &mut Board, op| {
        let jump = Change::new(0, op, 4.).on(&b.decks[0]);
        b.apply(Actor::Solo, jump).unwrap_err().to_string()
    };
    for op in [Op::BeatJump, Op::Jump] {
        b.decks[0].pos = 1000.;
        assert_eq!(refused(&mut b, op), "Deck 1 ends before that");
        b.decks[0].pos = b.decks[0].length as f64;
        assert_eq!(refused(&mut b, op), "Deck 1 is at its end");
    }
    // Back from the end still works.
    let back = Change::new(0, Op::BeatJump, -1.).on(&b.decks[0]);
    b.apply(Actor::Solo, back).unwrap();
    assert_eq!(b.decks[0].pos, 48000. - 19200.);
}

#[test]
fn dj_plays_count_once_when_a_start_first_reaches_master() {
    let mut l = ready();
    let (tx, rx) = crossbeam_channel::bounded(20);
    l.on_air = Some(tx);
    l.mix.phones.cue[0] = true;
    let mut out = [Output::default(); 480];
    act(&mut l, Op::CueOn, 1.);
    l.render(&mut out);
    act(&mut l, Op::CueOff, 0.);
    act(&mut l, Op::Fader, 0.);
    act(&mut l, Op::Play, 1.);
    l.render(&mut out);
    assert!(out.iter().all(|x| x.master == [0., 0.] && x.phones[0] > 0.));
    act(&mut l, Op::Fader, 1.);
    act(&mut l, Op::Master, 0.);
    l.render(&mut out);
    assert!(rx.is_empty());
    act(&mut l, Op::Master, 1.);
    l.render(&mut out);
    assert_eq!(rx.try_recv().unwrap(), Id([63; 32]));
    for x in [0., 1., 0., 1.] {
        act(&mut l, Op::Fader, x);
        l.render(&mut out);
    }
    act(&mut l, Op::Seek, 50.);
    l.render(&mut out);
    assert!(rx.is_empty());
    act(&mut l, Op::Pause, 0.);
    act(&mut l, Op::Play, 1.);
    l.render(&mut out);
    assert_eq!(rx.len(), 1);
}
