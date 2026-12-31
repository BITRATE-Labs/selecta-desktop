use selecta_engine::{
    take::{automation::*, *},
    *,
};
use std::{collections::HashMap, sync::Arc};

#[path = "mix_schedule/led.rs"]
mod led;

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
fn plan(reference: ClockDeck, steps: Vec<LevelMove>) -> MixPlan {
    MixPlan {
        reference,
        steps,
        launch: vec![],
        cues: vec![],
        levels: vec![],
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
    let started = live.schedule_mix(0, plan(target(0), pair())).unwrap();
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
    l.schedule_mix(0, plan(target(0), pair())).unwrap();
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
    let rev = l.schedule_mix(0, plan(target(0), pair())).unwrap().revision;
    assert!(l.schedule_mix(0, plan(target(0), pair())).is_err());
    for mut bad in [
        pair()[0],
        level(1, MixLevel::High, 400, 600, 1., 3.),
        level(0, MixLevel::Mid, 700, 700, 1., 0.),
    ] {
        let mut steps = pair();
        steps.push(bad);
        assert!(l.schedule_mix(rev, plan(target(0), steps)).is_err());
        bad.deck.rev += 1;
        assert!(l.schedule_mix(rev, plan(target(0), vec![bad])).is_err());
        assert_eq!(l.schedule.status().revision, rev);
    }
    let new = l
        .schedule_mix(
            rev,
            plan(
                target(0),
                vec![level(0, MixLevel::High, 1000, 2100, 1., 0.25)],
            ),
        )
        .unwrap();
    render(&mut l, 2101);
    assert_eq!(l.mix.board.decks[0].high, 0.25);
    assert_eq!(l.mix.board.decks[0].fader, 1.);
    l.schedule.cancel();
    assert!(
        l.schedule_mix(
            new.revision,
            plan(
                target(0),
                vec![level(0, MixLevel::Trim, 5000, 7100, 1., 0.5)]
            )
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
        plan(
            target(0),
            vec![level(0, MixLevel::Fader, 10500, 21000, 1., 0.)],
        ),
    )
    .unwrap();
    render(&mut l, 19999);
    assert!(l.mix.board.decks[0].fader > 0.);
    render(&mut l, 2);
    assert_eq!(l.mix.board.decks[0].fader, 0.);
    let mut l = setup();
    let rev = l.schedule_mix(0, plan(target(0), pair())).unwrap().revision;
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
    let rev = live
        .schedule_mix(0, plan(target(0), pair()))
        .unwrap()
        .revision;
    render(&mut live, 12001);
    let level_now = live.mix.board.decks[0].low;
    assert!((0.4..0.8).contains(&level_now));
    let mut draft = pair();
    draft.push(level(1, MixLevel::Mid, 20000, 24000, 1., 0.82));
    draft[3].from = 0.6;
    assert!(
        live.schedule_mix(rev, plan(target(0), draft.clone()))
            .is_err()
    );
    draft[3].from = 1.;
    let result = live.schedule_mix(rev, plan(target(0), draft)).unwrap();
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
    let rev = l.schedule_mix(0, plan(target(0), pair())).unwrap().revision;
    let mut line = LineFeed::default();
    line.channels[1] = true;
    l.render_local(&mut [Output::default(); 64], line);
    assert_eq!(l.schedule.status().state, MixPlanState::Running);
    line.controls.input[1] = 1;
    l.render_local(&mut [Output::default(); 64], line);
    assert_eq!(l.schedule.status().state, MixPlanState::Takeover);
    assert!(l.schedule_mix(rev, plan(target(0), pair())).is_err());
    let mut l = setup();
    let rev = l.schedule_mix(0, plan(target(0), pair())).unwrap().revision;
    l.mix.frame = 12 * RATE as u64;
    l.schedule.renew(rev, l.mix.frame);
    assert_eq!(l.schedule.status().state, MixPlanState::Expired);
    assert!(l.schedule_mix(rev, plan(target(0), pair())).is_err());
}

fn start_at(side: usize, at: u64, point: u64, meets: u64) -> DeckCue {
    let mut deck = target(side);
    deck.starts = 0;
    let action = CueAction::Start { point, meets };
    DeckCue { deck, at, action }
}
fn stop_at(deck: ClockDeck, at: u64) -> DeckCue {
    let action = CueAction::Stop;
    DeckCue { deck, at, action }
}
/// Three loaded decks. Those in `playing` already run.
fn trio(playing: &[usize]) -> Live {
    let mut live = setup();
    live.mix.board.decks[2] = live.mix.board.decks[1];
    live.mix.board.decks[2].id = target(2).id;
    live.mix.clips[2] = Some(Arc::new(Clip::new(
        target(2).id,
        vec![[0.03; 2]; RATE as usize * 2],
    )));
    for (i, d) in live.mix.board.decks.iter_mut().enumerate().take(3) {
        d.playing = playing.contains(&i);
        d.starts = u32::from(d.playing);
        d.fader = 1.;
    }
    live
}
fn parked(side: usize) -> ClockDeck {
    ClockDeck {
        starts: 0,
        ..target(side)
    }
}
fn press(live: &mut Live, side: usize, op: Op, value: f64) {
    let change = Change::new(side, op, value).on(&live.mix.board.decks[side]);
    press_in(live, 0, change);
}
/// Behind the presses that already wait, or `wait` frames from now.
fn press_in(live: &mut Live, wait: u64, change: Change) {
    let (base, seq, mut board, mut clips) = live.mix.forecast();
    let at = base.max(live.mix.frame + wait);
    board.advance(at - base);
    board.apply(Actor::Solo, change).unwrap();
    if change.op == Op::Select {
        let sound = vec![[0.01; 2]; RATE as usize];
        clips[change.side] = Some(Arc::new(Clip::new(change.id, sound)));
    }
    let event = Event {
        who: Actor::Solo,
        at,
        seq: seq + 1,
        change,
        board,
    };
    live.mix.queue(Prepared { event, clips }).unwrap();
}

#[test]
fn a_planned_triple_starts_on_one_frame_and_runs_to_its_stop_and_replays() {
    let root = std::env::temp_dir().join(format!("mix-launch-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let mut live = trio(&[]);
    for (i, pos) in [500., 1500., 0.].into_iter().enumerate() {
        live.mix.board.decks[i].pos = pos;
    }
    live.recorder =
        Some(Recorder::start(root.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    let on = |side, control, start, end, from, to| LevelMove {
        deck: parked(side),
        ..level(side, control, start, end, from, to)
    };
    let status = live
        .schedule_mix(
            0,
            MixPlan {
                reference: parked(0),
                launch: (0..3).map(parked).collect(),
                steps: vec![
                    on(1, MixLevel::Low, 500, 1000, 1., 0.),
                    on(1, MixLevel::Fader, 10_500, 20_500, 1., 0.),
                    on(2, MixLevel::High, 10_500, 12_500, 1., 0.4),
                ],
                cues: vec![stop_at(parked(1), 20_500), stop_at(parked(0), 30_500)],
                levels: vec![],
            },
        )
        .unwrap();
    assert_eq!(status.total, 5);
    // Odd callback sizes never move a planned moment.
    let mut audio = vec![Output::default(); 40_000];
    let mut at = 0;
    for n in [1, 479, 64, 1013, 2048].into_iter().cycle() {
        let n = n.min(audio.len() - at);
        live.render(&mut audio[at..at + n]);
        at += n;
        if at > 0 && at <= 20_000 {
            let d = &live.mix.board.decks;
            let run = at as f64;
            assert_eq!(
                [d[0].pos, d[1].pos, d[2].pos],
                [500. + run, 1500. + run, run]
            );
        }
        if at == audio.len() {
            break;
        }
    }
    let d = &live.mix.board.decks;
    assert_eq!((d[1].playing, d[1].pos, d[1].fader), (false, 21_500., 0.));
    assert_eq!((d[0].playing, d[0].pos), (false, 30_500.));
    assert!(d[2].playing && d[2].high == 0.4);
    assert_eq!(live.schedule.status().state, MixPlanState::Finished);
    live.recorder.take().unwrap().close().unwrap();
    let history = Arc::new(History::open(&root).unwrap());
    let starts: Vec<_> = history
        .events
        .iter()
        .filter(|e| e.change.op == Op::Play)
        .map(|e| e.at)
        .collect();
    assert_eq!(starts, [0, 0, 0]);
    let clips: HashMap<_, _> = live
        .mix
        .clips
        .iter()
        .flatten()
        .map(|c| (c.id, c.clone()))
        .collect();
    let mut player = Player::new(history, clips);
    player.playing = true;
    let mut check = vec![Output::default(); audio.len()];
    player.render(&mut check);
    assert!(audio.iter().zip(check).all(|(x, y)| x.master == y.master));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_cued_deck_meets_the_reference_at_any_tempo() {
    for (pitch, own) in [(0., 0.), (4., -3.), (-6.25, 5.5)] {
        let mut l = trio(&[0]);
        l.mix.board.decks[0].pitch = pitch;
        l.mix.board.decks[1].pitch = own;
        let (point, meets) = (30_000u64, 48_000u64);
        let ratio = l.mix.board.speed(1) / l.mix.board.speed(0);
        // Enter with 20,000 frames of its own music before the point.
        let at = meets - (20_000. / ratio).floor() as u64;
        l.schedule_mix(
            0,
            MixPlan {
                cues: vec![start_at(1, at, point, meets)],
                ..plan(
                    target(0),
                    vec![LevelMove {
                        deck: parked(1),
                        ..level(1, MixLevel::Low, meets, meets + 2000, 1., 0.)
                    }],
                )
            },
        )
        .unwrap();
        while l.mix.board.decks[0].pos < meets as f64 {
            let before = l.mix.board.decks[1].playing;
            render(&mut l, 1);
            let d = &l.mix.board.decks;
            if d[1].playing && !before {
                assert!((d[0].pos - at as f64).abs() <= 2., "{}", d[0].pos);
                assert!((d[1].pos - 10_000.).abs() <= 3., "{}", d[1].pos);
            }
        }
        let d = &l.mix.board.decks;
        let off = (d[0].pos - meets as f64) * ratio - (d[1].pos - point as f64);
        assert!(off.abs() < 0.01, "{off}");
        assert_eq!(d[1].starts, 1);
        render(&mut l, 4000);
        assert_eq!(l.mix.board.decks[1].low, 0.);
        assert_eq!(l.schedule.status().state, MixPlanState::Finished);
    }
}

/// Sync moves a deck to the nearest beat when it starts. A plan on the grid
/// has to come out exactly as written, also from the first sample.
#[test]
fn synced_decks_start_where_the_plan_says() {
    const BEAT: f64 = 60. * RATE as f64;
    let mut l = trio(&[]);
    for (i, bpm) in [174., 170., 174.].into_iter().enumerate() {
        let d = &mut l.mix.board.decks[i];
        d.marks.bpm = bpm;
        d.has_grid = Some(true);
        d.sync = true;
        d.leader = 0;
        d.length = RATE as usize * 20;
        d.pos = 0.;
        l.mix.clips[i] = Some(Arc::new(Clip::new(
            target(i).id,
            vec![[0.02; 2]; RATE as usize * 20],
        )));
    }
    l.mix.board.tempo_master = Some(0);
    let beat = |n: f64, bpm: f64| (n * BEAT / bpm).round() as u64;
    // Decks 1 and 2 start on their first sample. Deck 3 joins on beat 16,
    // so its beat 8 sounds with the others' beat 24.
    let sheet = MixPlan {
        launch: vec![parked(0), parked(1)],
        cues: vec![start_at(
            2,
            beat(16., 174.),
            beat(8., 174.),
            beat(24., 174.),
        )],
        ..plan(parked(0), vec![])
    };
    l.schedule_mix(0, sheet).unwrap();
    render(&mut l, 1);
    assert!(l.mix.board.decks[0].playing && l.mix.board.decks[1].playing);
    render(&mut l, beat(24., 174.) as usize - 1);
    assert_eq!(l.schedule.status().state, MixPlanState::Finished);
    for (i, (bpm, beats)) in [(174., 24.), (170., 24.), (174., 8.)].iter().enumerate() {
        let now = l.mix.board.decks[i].pos * bpm / BEAT;
        assert!((now - beats).abs() < 0.0005, "deck {} at beat {now}", i + 1);
    }
}

#[test]
fn a_deck_that_was_touched_after_it_was_set_does_not_enter() {
    let set = |side| EntryLevels {
        side,
        fader: 0.5,
        low: 0.,
        mid: 1.,
        high: 1.,
    };
    let touches: [fn(&mut Deck); 3] = [|_| {}, |d| d.fader = 1., |d| d.low = 1.];
    for (i, touch) in touches.into_iter().enumerate() {
        for side in [1, 2] {
            let mut l = trio(&[0]);
            for d in &mut l.mix.board.decks[1..3] {
                (d.fader, d.low) = (0.5, 0.);
            }
            touch(&mut l.mix.board.decks[side]);
            let sheet = MixPlan {
                cues: vec![start_at(1, 5_000, 0, 5_000), start_at(2, 9_000, 0, 9_000)],
                levels: vec![set(1), set(2)],
                ..plan(target(0), vec![])
            };
            assert_eq!(l.schedule_mix(0, sheet).is_ok(), i == 0, "{i}");
            render(&mut l, 10_000);
            assert_eq!(l.mix.board.decks[side].playing, i == 0, "{i}");
        }
    }
}

#[test]
fn a_cue_right_on_its_meeting_point_still_starts() {
    let mut l = trio(&[0]);
    l.mix.board.decks[0].pitch = 3.;
    let cues = vec![start_at(1, 9_001, 0, 9_001)];
    let sheet = MixPlan {
        cues,
        ..plan(target(0), vec![])
    };
    l.schedule_mix(0, sheet).unwrap();
    render(&mut l, 12_000);
    let d = &l.mix.board.decks;
    let ratio = l.mix.board.speed(1) / l.mix.board.speed(0);
    assert!(d[1].playing);
    assert!((d[1].pos - (d[0].pos - 9_001.) * ratio).abs() < 0.01);
}

#[test]
fn a_deck_with_nothing_left_to_do_is_free_and_a_waiting_one_is_not() {
    let sheet = || MixPlan {
        cues: vec![
            stop_at(target(0), 40_000),
            stop_at(target(1), 5_000),
            start_at(2, 30_000, 10_000, 40_000),
        ],
        ..plan(target(0), vec![])
    };
    let mut l = trio(&[0, 1]);
    l.schedule_mix(0, sheet()).unwrap();
    render(&mut l, 6_000);
    press(&mut l, 1, Op::Unload, 0.);
    render(&mut l, 100);
    assert_eq!(l.schedule.status().state, MixPlanState::Running);
    // Touching the deck that is due next cancels its start.
    press(&mut l, 2, Op::Fader, 0.2);
    render(&mut l, 40_000);
    assert_eq!(l.schedule.status().state, MixPlanState::Takeover);
    assert!(l.mix.board.decks[0].playing && !l.mix.board.decks[2].playing);
}

/// Deck 1 fades out over most of a second while deck 2 plays.
fn fading() -> Live {
    let mut l = trio(&[0, 1]);
    let fade = level(0, MixLevel::Fader, 1_000, 41_000, 1., 0.);
    l.schedule_mix(0, plan(target(0), vec![fade])).unwrap();
    render(&mut l, 5_000);
    l
}

#[test]
fn desk_wide_controls_and_new_studio_detail_leave_the_plan_running() {
    for (op, value) in [
        (Op::Master, 0.8),
        (Op::MasterLow, 0.9),
        (Op::Sample, -1.),
        (Op::SampleLevel, 0.5),
        (Op::SelectFx, 1.),
        (Op::BeatDepth, 0.4),
        (Op::DetailedParts, 0.),
    ] {
        let mut l = fading();
        let mut change = Change::new(0, op, value);
        let mut who = Actor::Solo;
        if op == Op::DetailedParts {
            change = change.on(&l.mix.board.decks[0]);
            who = Actor::System;
        }
        let mut board = l.mix.board;
        board.apply(who, change).unwrap();
        let event = Event {
            who,
            at: l.mix.frame,
            seq: l.mix.seq + 1,
            change,
            board,
        };
        let clips = l.mix.clips.clone();
        l.mix.queue(Prepared { event, clips }).unwrap();
        render(&mut l, 40_000);
        assert_eq!(l.schedule.status().state, MixPlanState::Finished, "{op:?}");
        assert_eq!(l.mix.board.decks[0].fader, 0.);
    }
}

#[test]
fn a_press_waiting_for_its_beat_on_a_free_deck_lands_beside_the_plan() {
    let mut l = fading();
    let mut change = Change::new(2, Op::Play, 0.).on(&l.mix.board.decks[2]);
    change.next_beat = true;
    press_in(&mut l, 6_000, change);
    render(&mut l, 5_999);
    assert!(!l.mix.board.decks[2].playing);
    let forecast = l.mix.forecast().2;
    assert!(forecast.decks[2].playing);
    assert!((forecast.decks[0].fader - l.mix.board.decks[0].fader).abs() < 0.02);
    render(&mut l, 1_001);
    let d = &l.mix.board.decks;
    assert_eq!((d[2].playing, d[2].pos), (true, 1_000.));
    assert_eq!(l.mix.late, 0);
    render(&mut l, 40_000);
    assert_eq!(l.schedule.status().state, MixPlanState::Finished);

    // On a deck of the plan, the waiting press ends it when it lands.
    let mut l = fading();
    let change = Change::new(0, Op::Low, 0.).on(&l.mix.board.decks[0]);
    press_in(&mut l, 3_000, change);
    render(&mut l, 2_900);
    assert_eq!(l.schedule.status().state, MixPlanState::Running);
    render(&mut l, 20_000);
    assert_eq!(l.schedule.status().state, MixPlanState::Takeover);
    let held = l.mix.board.decks[0].fader;
    assert!(held > 0.8 && l.mix.board.decks[0].low == 0.);
}

#[test]
fn any_number_of_moves_on_a_free_deck_can_wait_for_their_beat() {
    let mut l = fading();
    let deck = l.mix.board.decks[2];
    press_in(&mut l, 15_000, Change::new(2, Op::Play, 0.).on(&deck));
    for i in 1..=30 {
        let value = f64::from(i) / 40.;
        press_in(&mut l, 0, Change::new(2, Op::Fader, value).on(&deck));
        render(&mut l, 480);
        assert_eq!(l.schedule.status().state, MixPlanState::Running, "{i}");
        let (_, seq, board, _) = l.mix.forecast();
        assert_eq!(seq, l.mix.seq + 1 + i as u64);
        assert_eq!(board.decks[2].fader, value as f32);
        assert!(board.decks[0].fader <= l.mix.board.decks[0].fader);
    }
    render(&mut l, 1_600);
    let d = &l.mix.board.decks;
    assert_eq!((d[2].playing, d[2].pos, d[2].fader), (true, 1_000., 0.75));
    render(&mut l, 40_000);
    assert_eq!(l.schedule.status().state, MixPlanState::Finished);
    assert_eq!(l.mix.board.decks[0].fader, 0.);
}

#[test]
fn a_press_that_lands_after_the_planned_start_changes_nothing() {
    let sheet = || MixPlan {
        cues: vec![start_at(2, 10_000, 5_000, 10_000)],
        ..plan(
            target(0),
            vec![
                level(0, MixLevel::Low, 8_000, 9_000, 1., 0.),
                level(0, MixLevel::Fader, 6_000, 26_000, 1., 0.),
            ],
        )
    };
    let mut l = trio(&[0]);
    l.schedule_mix(0, sheet()).unwrap();
    render(&mut l, 5_000);
    let deck = l.mix.board.decks[2];
    press_in(&mut l, 8_000, Change::new(2, Op::Play, 0.).on(&deck));
    render(&mut l, 7_999);
    let planned = l.mix.board.decks[0].fader;
    let forecast = l.mix.forecast().2;
    assert_eq!(forecast.decks[2].pos, 8_000.);
    assert_eq!(forecast.decks[0].low, 0.);
    render(&mut l, 1);
    assert_eq!(l.mix.pending().count(), 0);
    let d = &l.mix.board.decks;
    assert_eq!((d[2].playing, d[2].pos), (true, 8_000.));
    assert!(d[0].low == 0. && d[0].fader <= planned);
    render(&mut l, 20_000);
    assert_eq!(l.schedule.status().state, MixPlanState::Finished);
    assert_eq!(l.mix.board.decks[2].pos, 28_000.);

    // A load behind another press comes too late in the same way.
    let mut l = trio(&[0]);
    l.schedule_mix(0, sheet()).unwrap();
    render(&mut l, 5_000);
    let [_, free, waiting, ..] = l.mix.board.decks;
    press_in(&mut l, 8_000, Change::new(1, Op::Play, 0.).on(&free));
    let load = Change::select(2, Id([9; 32]), waiting.marks, waiting.rev + 1);
    press_in(&mut l, 0, load);
    press_in(&mut l, 0, Change::new(1, Op::Fader, 0.4).on(&free));
    render(&mut l, 9_000);
    let d = &l.mix.board.decks;
    assert_eq!((d[1].playing, d[1].fader), (true, 0.4));
    assert_eq!((d[2].id, d[2].pos), (target(2).id, 9_000.));
    assert_eq!(l.mix.clips[2].as_ref().unwrap().id, target(2).id);
}

#[test]
fn a_corrected_grid_on_a_waiting_deck_ends_the_plan() {
    let mut l = trio(&[0]);
    let sheet = MixPlan {
        cues: vec![start_at(2, 20_000, 5_000, 20_000)],
        ..plan(
            target(0),
            vec![level(0, MixLevel::Fader, 1_000, 41_000, 1., 0.)],
        )
    };
    l.schedule_mix(0, sheet).unwrap();
    render(&mut l, 5_000);
    let deck = l.mix.board.decks[2];
    let mut m = Change::new(2, Op::Grid, 0.).on(&deck);
    m.automatic_grid = true;
    m.marks = Some(Marks {
        bpm: 174.,
        grid: 1_200.,
        ..deck.marks
    });
    press_in(&mut l, 0, m);
    render(&mut l, 1);
    let held = l.mix.board.decks[0].fader;
    render(&mut l, 40_000);
    assert_eq!(l.schedule.status().state, MixPlanState::Takeover);
    let d = &l.mix.board.decks;
    assert_eq!((d[2].starts, d[2].playing), (0, false));
    assert!(d[0].playing && d[0].fader == held && held > 0.8);
}

#[test]
fn an_impossible_start_or_stop_is_refused_before_anything_moves() {
    let bad = [
        // Already playing, no room before its point, twice, after a stop.
        vec![DeckCue {
            deck: target(0),
            ..start_at(0, 100, 100, 200)
        }],
        vec![start_at(1, 100, 50, 900)],
        vec![start_at(1, 100, 900, 900), start_at(1, 200, 900, 900)],
        vec![stop_at(target(0), 500), stop_at(target(0), 700)],
        // A stop for a parked deck, and a reference that ends too early.
        vec![stop_at(parked(1), 500)],
        vec![stop_at(target(0), 500), start_at(1, 800, 900, 900)],
        vec![stop_at(target(0), RATE as u64 * 3)],
    ];
    for cues in bad {
        let mut l = trio(&[0]);
        let sheet = MixPlan {
            cues,
            ..plan(target(0), vec![])
        };
        assert!(l.schedule_mix(0, sheet.clone()).is_err(), "{sheet:?}");
        assert_eq!(l.schedule.status().revision, 0);
        assert!(!l.mix.board.decks[1].playing);
    }
    let mut l = trio(&[0]);
    let mut early = plan(target(0), vec![level(0, MixLevel::Low, 100, 900, 1., 0.)]);
    early.cues = vec![stop_at(target(0), 500)];
    assert!(l.schedule_mix(0, early).is_err());
    let mut running = plan(target(0), vec![]);
    running.launch = vec![target(0)];
    assert!(l.schedule_mix(0, running).is_err());
    assert!(l.schedule_mix(0, plan(target(0), vec![])).is_err());
    assert!(l.schedule_mix(0, plan(parked(1), pair())).is_err());
}

#[test]
fn an_edit_during_the_plan_keeps_the_starts_that_are_still_ahead() {
    let mut l = trio(&[]);
    let ahead = start_at(2, 20_000, 5_000, 24_000);
    let sheet = MixPlan {
        launch: vec![parked(0), parked(1)],
        cues: vec![ahead],
        ..plan(
            parked(0),
            vec![LevelMove {
                deck: parked(1),
                ..level(1, MixLevel::Fader, 1_000, 9_000, 1., 0.5)
            }],
        )
    };
    let rev = l.schedule_mix(0, sheet).unwrap().revision;
    render(&mut l, 5_000);
    // The desk now shows one start on both decks.
    let edit = MixPlan {
        cues: vec![ahead],
        ..plan(
            target(0),
            vec![
                level(1, MixLevel::Fader, 1_000, 9_000, 1., 0.5),
                level(1, MixLevel::Low, 10_000, 11_000, 1., 0.),
            ],
        )
    };
    l.schedule_mix(rev, edit).unwrap();
    render(&mut l, 20_000);
    let d = &l.mix.board.decks;
    assert_eq!((d[1].fader, d[1].low), (0.5, 0.));
    assert!(d[2].playing && (d[2].pos - (d[0].pos - 19_000.)).abs() < 0.01);
    assert_eq!(l.schedule.status().state, MixPlanState::Finished);
}

#[test]
fn a_plan_reads_the_fields_the_desk_sends() {
    let deck = |side| serde_json::json!({"side":side,"id":target(side).id,"rev":3,"starts":0});
    let sent = serde_json::json!({
        "member":"m","approved":true,"revision":4,"reference":deck(0),"steps":[],
        "launch":[deck(0)],
        "cues":[
            {"deck":deck(1),"at":5,"action":"start","point":7,"meets":9},
            {"deck":deck(0),"at":8,"action":"stop"},
        ],
        "levels":[{"side":1,"fader":0.0,"low":0.5,"mid":1,"high":1}],
    });
    let read: MixPlan = serde_json::from_value(sent).unwrap();
    assert_eq!(read.cues, [start_at(1, 5, 7, 9), stop_at(parked(0), 8)]);
    assert_eq!((read.levels[0].side, read.levels[0].low), (1, 0.5));
    let old = serde_json::json!({"reference":deck(0),"steps":[]});
    let read: MixPlan = serde_json::from_value(old).unwrap();
    assert!(read.launch.is_empty() && read.cues.is_empty());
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
        l.schedule_mix(status.revision, plan(clock(&l, src), steps))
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
