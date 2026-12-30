use selecta_engine::{
    take::{automation::*, *},
    *,
};
use std::{collections::HashMap, sync::Arc};

fn setup() -> Live {
    let mut live = Live::default();
    for i in 0..2 {
        let t = target(i);
        let length = RATE as usize * 2;
        live.mix.board.decks[i] = Deck {
            id: t.id,
            rev: t.rev,
            starts: t.starts,
            length,
            fader: if i == 0 { 1. } else { 0. },
            playing: true,
            ..Deck::default()
        };
        live.mix.clips[i] = Some(Arc::new(Clip::new(
            t.id,
            vec![[0.05 * (1 + i) as f32; 2]; length],
        )));
    }
    live
}
fn target(side: usize) -> ClockDeck {
    ClockDeck {
        side,
        id: Id([side as u8 + 1; 32]),
        rev: 3,
        starts: 1,
    }
}
fn level(side: usize, control: MixLevel, start: u64, end: u64, from: f32, to: f32) -> LevelMove {
    LevelMove {
        deck: target(side),
        control,
        start,
        end,
        from,
        to,
    }
}
fn pair() -> Vec<LevelMove> {
    vec![
        level(0, MixLevel::Fader, 733, 24733, 1., 0.),
        level(1, MixLevel::Fader, 733, 24733, 0., 1.),
        level(1, MixLevel::Low, 1151, 8911, 1., 0.1),
        level(0, MixLevel::Low, 8911, 16151, 1., 0.),
        level(1, MixLevel::Low, 8911, 16151, 0.1, 1.),
    ]
}
fn render(live: &mut Live, n: usize) {
    let mut output = vec![Output::default(); n];
    live.render(&mut output);
    live.at_boundary();
}

#[test]
fn preplanned_fades_and_bass_moves_land_at_source_frames_and_replay() {
    let root = std::env::temp_dir().join(format!(
        "mix-clock-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    assert!(!root.exists());
    let mut live = setup();
    live.recorder =
        Some(Recorder::start(root.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    let started = live.schedule_mix(0, target(0), pair()).unwrap();
    assert_eq!(started.total, 5);
    let mut audio = vec![Output::default(); 30000];
    live.render(&mut audio[..733]);
    assert_eq!(live.mix.seq, 0);
    live.render(&mut audio[733..8912]);
    assert_eq!(live.mix.board.decks[1].low, 0.1);
    live.render(&mut audio[8912..16152]);
    assert_eq!(live.mix.board.decks[0].low, 0.);
    assert_eq!(live.mix.board.decks[1].low, 1.);
    live.render(&mut audio[16152..]);
    assert_eq!(live.mix.board.decks[0].fader, 0.);
    assert_eq!(live.mix.board.decks[1].fader, 1.);
    assert_eq!(live.schedule.status().state, MixPlanState::Finished);
    assert_eq!(live.schedule.status().finished, 5);
    live.recorder.take().unwrap().close().unwrap();
    let h = Arc::new(History::open(&root).unwrap());
    assert_eq!(
        h.events
            .iter()
            .filter(|e| e.at == 24733 && e.change.op == Op::Fader)
            .count(),
        2
    );
    assert!(h.events.windows(2).all(|p| p[1].seq == p[0].seq + 1));
    let clips: HashMap<_, _> = live
        .mix
        .clips
        .iter()
        .flatten()
        .map(|c| (c.id, c.clone()))
        .collect();
    let mut player = Player::new(h, clips);
    player.playing = true;
    let mut check = vec![Output::default(); audio.len()];
    player.render(&mut check);
    assert!(audio.iter().zip(check).all(|(x, y)| x.master == y.master));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn manual_takeover_preempts_the_next_move_without_restarting_it() {
    let mut l = setup();
    l.schedule_mix(0, target(0), pair()).unwrap();
    render(&mut l, 10000);
    let a = l.mix.board.decks[0].fader;
    assert!(a > 0.4 && a < 0.8);
    let m = Change::new(1, Op::Fader, 0.63).on(&l.mix.board.decks[1]);
    let mut board = l.mix.board;
    board.apply(Actor::Solo, m).unwrap();
    let event = Event {
        who: Actor::Solo,
        at: l.mix.frame,
        seq: l.mix.seq + 1,
        change: m,
        board,
    };
    l.mix
        .queue(Prepared {
            event,
            clips: l.mix.clips.clone(),
        })
        .unwrap();
    render(&mut l, 20000);
    assert_eq!(l.schedule.status().state, MixPlanState::Takeover);
    assert_eq!(l.mix.board.decks[1].fader, 0.63);
    assert_eq!(l.mix.board.decks[0].fader, a);
}

#[test]
fn replacement_is_atomic_and_cancel_fences_an_in_flight_write() {
    let mut l = setup();
    let rev = l.schedule_mix(0, target(0), pair()).unwrap().revision;
    assert!(l.schedule_mix(0, target(0), pair()).is_err());
    for mut bad in [
        pair()[0],
        level(1, MixLevel::High, 400, 600, 1., 3.),
        level(0, MixLevel::Mid, 700, 700, 1., 0.),
    ] {
        let mut steps = pair();
        steps.push(bad);
        assert!(l.schedule_mix(rev, target(0), steps).is_err());
        bad.deck.rev += 1;
        assert!(l.schedule_mix(rev, target(0), vec![bad]).is_err());
        assert_eq!(l.schedule.status().revision, rev);
    }
    let new = l
        .schedule_mix(
            rev,
            target(0),
            vec![level(0, MixLevel::High, 1000, 2100, 1., 0.25)],
        )
        .unwrap();
    render(&mut l, 2101);
    assert_eq!(l.mix.board.decks[0].high, 0.25);
    assert_eq!(l.mix.board.decks[0].fader, 1.);
    l.schedule.cancel();
    assert!(
        l.schedule_mix(
            new.revision,
            target(0),
            vec![level(0, MixLevel::Trim, 5000, 7100, 1., 0.5)]
        )
        .is_err()
    );
    assert_eq!(l.schedule.status().state, MixPlanState::Cancelled);
}

#[test]
fn source_speed_changes_elapsed_samples_and_an_expired_sheet_cannot_resume() {
    let mut l = setup();
    l.mix.board.decks[0].pitch = 5.;
    l.schedule_mix(
        0,
        target(0),
        vec![level(0, MixLevel::Fader, 10500, 21000, 1., 0.)],
    )
    .unwrap();
    render(&mut l, 19999);
    assert!(l.mix.board.decks[0].fader > 0.);
    render(&mut l, 2);
    assert_eq!(l.mix.board.decks[0].fader, 0.);
    let mut l = setup();
    let rev = l.schedule_mix(0, target(0), pair()).unwrap().revision;
    l.mix.frame = 13 * RATE as u64;
    l.at_boundary();
    assert_eq!(l.schedule.status().state, MixPlanState::Expired);
    l.schedule.renew(rev, l.mix.frame);
    render(&mut l, 26000);
    assert_eq!(l.mix.board.decks[0].fader, 1.);
}

#[test]
fn editing_future_controls_keeps_finished_and_in_flight_ramps_on_their_clock() {
    let mut live = setup();
    let rev = live.schedule_mix(0, target(0), pair()).unwrap().revision;
    render(&mut live, 12001);
    let level_now = live.mix.board.decks[0].low;
    assert!((0.4..0.8).contains(&level_now));
    let mut draft = pair();
    draft.push(level(1, MixLevel::Mid, 20000, 24000, 1., 0.82));
    draft[3].from = 0.6;
    assert!(live.schedule_mix(rev, target(0), draft.clone()).is_err());
    draft[3].from = 1.;
    let result = live.schedule_mix(rev, target(0), draft).unwrap();
    assert_eq!(result.finished, 1);
    assert_eq!(live.mix.board.decks[0].low, level_now);
    render(&mut live, 13000);
    assert_eq!(live.mix.board.decks[1].mid, 0.82);
    assert_eq!(live.mix.board.decks[0].low, 0.);
    assert_eq!(live.schedule.status().finished, 6);
    assert_eq!(live.schedule.status().state, MixPlanState::Finished);
}

#[test]
fn an_external_input_or_a_missed_heartbeat_fences_the_queued_edit() {
    let mut l = setup();
    let rev = l.schedule_mix(0, target(0), pair()).unwrap().revision;
    let mut line = LineFeed::default();
    line.channels[1] = true;
    l.render_local(&mut [Output::default(); 64], line);
    assert_eq!(l.schedule.status().state, MixPlanState::Running);
    line.controls.input[1] = 1;
    l.render_local(&mut [Output::default(); 64], line);
    assert_eq!(l.schedule.status().state, MixPlanState::Takeover);
    assert!(l.schedule_mix(rev, target(0), pair()).is_err());
    let mut l = setup();
    let rev = l.schedule_mix(0, target(0), pair()).unwrap().revision;
    l.mix.frame = 12 * RATE as u64;
    l.schedule.renew(rev, l.mix.frame);
    assert_eq!(l.schedule.status().state, MixPlanState::Expired);
    assert!(l.schedule_mix(rev, target(0), pair()).is_err());
}

// Exercise an entire offline hour through the real renderer, including the
// aligned starts and pause events on either side of every unattended fade.
#[test]
#[ignore = "release-mode hour render with synthetic input"]
fn hour_of_solo_transitions() {
    const SECOND: u64 = RATE as u64;
    fn run(l: &mut Live, seconds: u64) {
        let mut buffer = vec![Output::default(); 2048];
        let end = l.mix.frame + seconds * SECOND;
        let mut renew = l.mix.frame;
        while l.mix.frame < end {
            if l.mix.frame >= renew {
                l.schedule.renew(l.schedule.status().revision, l.mix.frame);
                renew += SECOND;
            }
            let n = buffer.len().min((end - l.mix.frame) as usize);
            l.render(&mut buffer[..n]);
            let mut peak = 0f32;
            for frame in &buffer[..n] {
                for v in frame.master {
                    assert!(v.is_finite());
                    peak = peak.max(v.abs());
                }
            }
            assert!(peak > 0.0001, "Unplanned silence at {}", l.mix.frame);
        }
        l.at_boundary();
    }
    fn apply(l: &mut Live, m: Change) {
        let mut board = l.mix.board;
        board.apply(Actor::Solo, m).unwrap();
        let event = Event {
            at: l.mix.frame,
            seq: l.mix.seq + 1,
            who: Actor::Solo,
            change: m,
            board,
        };
        let clips = l.mix.clips.clone();
        l.mix.queue(Prepared { event, clips }).unwrap();
        l.at_boundary();
    }
    fn clock(l: &Live, i: usize) -> ClockDeck {
        let d = &l.mix.board.decks[i];
        ClockDeck {
            side: i,
            id: d.id,
            rev: d.rev,
            starts: d.starts,
        }
    }
    let mut l = Live::default();
    let length = RATE as usize * 100;
    for i in 0..2 {
        let id = target(i).id;
        let samples = (0..length)
            .map(|n| {
                let v = (((n as u32).wrapping_mul(2654435761) >> (26 + i)) as f32 - 16.) * 0.001;
                [v; 2]
            })
            .collect();
        l.mix.clips[i] = Some(Arc::new(Clip::new(id, samples)));
        let level = if i == 0 { 1. } else { 0. };
        l.mix.board.decks[i] = Deck {
            id,
            rev: 1,
            length,
            playing: i == 0,
            fader: level,
            low: level,
            ..Deck::default()
        };
    }
    for minute in 0..60 {
        let src = minute % 2;
        let dst = 1 - src;
        run(&mut l, 38);
        let a = l.mix.board.decks[src];
        let b = l.mix.board.decks[dst];
        assert!(a.playing && !b.playing);
        let center = a.pos as u64 + 16 * SECOND;
        let mut align = Change::new(dst, Op::AlignPoint, (30 * SECOND) as f64).on(&b);
        align.align = Some(Alignment {
            leader: src,
            id: a.id,
            rev: a.rev,
            at: center as f64,
        });
        apply(&mut l, align);
        let steps = [
            (src, MixLevel::Fader, 4, 1., 0.),
            (dst, MixLevel::Fader, 4, 0., 1.),
            (src, MixLevel::Low, 1, 1., 0.),
            (dst, MixLevel::Low, 1, 0., 1.),
        ]
        .into_iter()
        .map(|(i, control, width, from, to)| LevelMove {
            deck: clock(&l, i),
            control,
            start: center - width * SECOND,
            end: center + width * SECOND,
            from,
            to,
        })
        .collect();
        let status = l.schedule.status();
        l.schedule_mix(status.revision, clock(&l, src), steps)
            .unwrap();
        run(&mut l, 16);
        assert_eq!(l.mix.board.decks[src].pos, center as f64);
        assert_eq!(l.mix.board.decks[dst].pos, (30 * SECOND) as f64);
        assert_eq!(l.mix.board.decks[src].fader, 0.5);
        run(&mut l, 5);
        assert_eq!(l.schedule.status().state, MixPlanState::Finished);
        assert_eq!(l.mix.board.decks[dst].low, 1.);
        assert_eq!(l.mix.board.decks[src].fader, 0.);
        let pause = Change::new(src, Op::Pause, 0.).on(&a);
        apply(&mut l, pause);
        let rewind = Change::new(src, Op::Seek, 0.).on(&a);
        apply(&mut l, rewind);
        run(&mut l, 1);
        assert_eq!(l.mix.frame, (minute as u64 + 1) * 60 * SECOND);
    }
    assert_eq!(l.mix.frame, 3600 * SECOND);
}
