use selecta_engine::*;
use std::sync::Arc;

fn clip(i: usize, count: usize) -> Arc<Clip> {
    let mut buf = Vec::with_capacity(count);
    demo::synth(i, count, |s| {
        buf.push(s.map(|x| x as f32 / 32768.));
        Ok(())
    })
    .unwrap();
    Arc::new(Clip::new(Id([i as u8 + 1; 32]), buf))
}
fn loaded(a: Arc<Clip>, b: Arc<Clip>) -> Mixer {
    let mut mix = Mixer::default();
    for (i, c) in [a, b].into_iter().enumerate() {
        let s = Change::select(i, c.id, demo::marks(i), 1);
        mix.board.apply(Actor::Solo, s).unwrap();
        let r = Change::new(i, Op::Ready, c.data.len() as f64).on(&mix.board.decks[i]);
        mix.board.apply(Actor::System, r).unwrap();
        mix.clips[i] = Some(c);
    }
    mix
}

fn act(m: &mut Mixer, i: usize, op: Op, value: f64) {
    let c = Change::new(i, op, value).on(&m.board.decks[i]);
    m.board.apply(Actor::Solo, c).unwrap();
}
fn separate(master: Stereo) -> Stereo {
    [
        (master[0] - master[1] * 0.5) / 0.6,
        (master[1] - master[0] * 0.5) / 0.6,
    ]
}
fn clean(master: Stereo, want: Stereo) -> bool {
    let got = separate(master);
    (got[0] - want[0]).abs() < 0.000002 && (got[1] - want[1]).abs() < 0.000002
}

#[test]
fn two_independent_passages_with_a_negative_control() {
    let count = bars(49.) as usize;
    let a = clip(0, count);
    let b = clip(1, count);
    let mut m = loaded(a.clone(), b.clone());
    let mut chunk = [Output::default(); BLOCK];
    let mut active = 0;
    let mut entries = vec![];
    let mut was = false;
    let mut low = 0f32;
    let mut contaminated = false;
    act(&mut m, 0, Op::Play, 0.);
    assert!((m.board.wait_bars(0).unwrap() - 16.).abs() < 0.0001);
    for boundary in [16., 32., 40., 44., 48.] {
        while m.frame < bars(boundary) {
            let at = m.frame;
            let n = m.slice_len((bars(boundary) - m.frame) as usize);
            let levels = m.render(&mut chunk[..n]);
            let mut peak = [0f32; 3];
            for (o, s) in chunk[..n].iter().enumerate() {
                let t = at + o as u64;
                let live = (bars(32.)..bars(40.)).contains(&t) || t >= bars(44.);
                let av = a.data[t as usize][0];
                low += (av - low) * 0.020727342;
                let expected_a = if t >= bars(32.) { av - low } else { av };
                let expected_b = if live { b.data[t as usize][1] } else { 0. };
                assert!(
                    clean(s.master, [expected_a, expected_b]),
                    "first mismatch at frame {t}, beat {}",
                    t as f64 * 174. / 2880000.
                );
                if t == bars(16.) {
                    assert!(s.phones[1].abs() > 0.03, "missing headphone kick");
                    let leak = [
                        s.master[0] + s.phones[0] * 0.1,
                        s.master[1] + s.phones[1] * 0.1,
                    ];
                    contaminated = !clean(leak, [expected_a, 0.]);
                }
                peak[0] = peak[0].max(expected_a.abs());
                peak[1] = peak[1].max(expected_b.abs());
                peak[2] = peak[2]
                    .max((0.8 * (expected_a + 0.5 * expected_b)).abs())
                    .max((0.8 * (expected_a * 0.5 + expected_b)).abs());
            }
            assert!(
                (peak[0] - levels.a).abs() < 1e-5
                    && (peak[1] - levels.b).abs() < 1e-5
                    && (peak[2] - levels.master).abs() < 1e-5
            );
            if levels.b > 0. {
                if !was {
                    entries.push(at)
                }
                active += n;
            }
            was = levels.b > 0.;
        }
        match boundary as u32 {
            16 => {
                m.phones.cue[1] = true;
                act(&mut m, 1, Op::Play, 0.)
            }
            32 => {
                act(&mut m, 1, Op::Fader, 1.);
                act(&mut m, 0, Op::Low, 0.)
            }
            40 => act(&mut m, 1, Op::Fader, 0.),
            44 => act(&mut m, 1, Op::Fader, 1.),
            48 => act(&mut m, 1, Op::Pause, 0.),
            _ => unreachable!(),
        }
    }
    assert!(contaminated, "cue leak went undetected");
    assert_eq!(entries, [bars(32.), bars(44.)]);
    assert!((active as f64 / HZ - 16.551724).abs() < 0.00003);
    assert_eq!(m.board.decks[1].starts, 1);
    assert_eq!(m.board.decks[1].pos, bars(48.) as f64);
    println!("two entries at {entries:?}, B on master {active} frames. Injected cue leak rejected");
}

#[test]
fn guardrails_and_timing() {
    let mut m = Mixer::default();
    for i in 0..2 {
        let id = Id([i as u8 + 1; 32]);
        m.board
            .apply(Actor::Solo, Change::select(i, id, demo::marks(i), 1))
            .unwrap();
        act_ready(&mut m, i);
    }
    act(&mut m, 0, Op::Play, 1.);
    assert!(
        m.board
            .apply(
                Actor::Solo,
                Change::select(0, Id([4; 32]), demo::marks(0), 2)
            )
            .is_err()
    );
    act(&mut m, 0, Op::Jump, 8.);
    assert!((m.board.wait_bars(0).unwrap() - 8.).abs() < 0.001);
    act(&mut m, 0, Op::Loop, 1.);
    assert_eq!(m.board.wait_bars(0), None);
    m.board.advance(bars(3.5));
    assert!(m.board.decks[0].pos < bars(9.) as f64);
    act(&mut m, 0, Op::Loop, 0.);
    act(&mut m, 0, Op::Pitch, 5.);
    act(&mut m, 1, Op::Sync, 1.);
    for (op, v) in [(Op::Range, 16.), (Op::Pitch, -13.), (Op::Range, 4.)] {
        act(&mut m, 1, op, v);
        assert_eq!(m.board.bpm(1), 174. * 1.05);
        assert_eq!(m.board.bpm(0), 174. * 1.05);
    }
    act(&mut m, 1, Op::CueOn, 1.);
    m.board.advance(4000);
    act(&mut m, 1, Op::CueOff, 0.);
    assert_eq!(m.board.decks[1].pos, bars(16.) as f64);
    m.board.advance(bars(100.));
    assert!(!m.board.decks[0].playing);
}
#[test]
fn manual_beat_buttons_share_a_boundary_and_keep_the_first_attack() {
    let mut m = Mixer::default();
    assert_eq!(m.board.next_beat_delay(), 0);
    for i in 0..2 {
        let id = Id([i as u8 + 1; 32]);
        m.board
            .apply(Actor::Solo, Change::select(i, id, demo::marks(i), 1))
            .unwrap();
        act_ready(&mut m, i);
    }
    act(&mut m, 0, Op::Play, 1.);
    m.board.advance(5400);
    let cue = m.board.decks[1].marks.cue;
    act(&mut m, 1, Op::Sync, 1.);
    assert_eq!(m.board.decks[1].pos, cue);
    act(&mut m, 1, Op::Play, 1.);
    // A synced deck starts on the master's nearest beat, not where it was pressed.
    assert!((m.board.decks[1].pos - cue).abs() <= beat(m.board.decks[1].marks.bpm) / 2.);
    act(&mut m, 1, Op::Pause, 0.);
    for beat_index in 1..=192 {
        let wait = m.board.next_beat_delay();
        assert!(wait < 16553);
        m.board.advance(wait);
        assert_eq!(m.board.decks[0].pos, bars(beat_index as f64 / 4.) as f64);
        assert_eq!(m.board.next_beat_delay(), 0);
        assert!(!m.board.decks[1].playing);
        m.board.advance(130);
    }
    act(&mut m, 0, Op::Pitch, 5.);
    let wait = m.board.next_beat_delay();
    m.board.advance(wait);
    assert!((m.board.decks[0].pos - beat(174.) * 193.).abs() < 0.53);
}

#[test]
fn delayed_edit_and_play_preserve_running_audio_and_the_first_kick() {
    // This intentionally reproduces the missed deadline at frame 98,880.
    let id_a = Id([3; 32]);
    let id_b = Id([4; 32]);
    let mut m = Mixer::default();
    m.frame = 98880;
    let a = Arc::new(Clip::new(id_a, vec![[0.125, 0.0625]; 120000]));
    let mut b = vec![[0.01, 0.02]; 120000];
    b[0] = [0.125, 0.25];
    let b = Arc::new(Clip::new(id_b, b));
    m.board.decks[0] = Deck {
        id: id_a,
        rev: 1,
        length: a.data.len(),
        playing: true,
        pos: 19911.,
        owner: Some(Actor::Friend),
        starts: 1,
        ..Default::default()
    };
    m.clips[0] = Some(a);
    let mut stale = m.board;
    stale.decks[0].pos = 45000.;
    for (idx, (who, c)) in [
        (Actor::Friend, Change::select(1, id_b, Marks::default(), 1)),
        (
            Actor::System,
            Change {
                id: id_b,
                rev: 1,
                ..Change::new(1, Op::Ready, b.data.len() as f64)
            },
        ),
        (
            Actor::Friend,
            Change {
                id: id_b,
                rev: 1,
                ..Change::new(1, Op::Play, 1.)
            },
        ),
    ]
    .into_iter()
    .enumerate()
    {
        stale.apply(who, c).unwrap();
        let seq = idx as u64 + 1;
        let mut clips = m.clips.clone();
        if stale.decks[1].ready() {
            clips[1] = Some(b.clone())
        }
        m.queue(Prepared {
            event: Event {
                at: 92000,
                seq,
                who,
                change: c,
                board: stale,
            },
            clips,
        })
        .unwrap();
        m.due().unwrap();
        assert_eq!(m.board.decks[0].pos, 19911.);
    }
    m.phones.cue[1] = true;
    let mut out = [Output::default(); BLOCK];
    m.render(&mut out);
    assert_eq!(m.late, 3);
    assert_eq!(m.board.decks[0].pos, 19911. + BLOCK as f64);
    assert_eq!(m.board.decks[1].pos, BLOCK as f64);
    assert_eq!(m.board.decks[1].starts, 1);
    assert_eq!(out[0].phones, [0.125 * 0.7, 0.25 * 0.7]);
    assert!(
        out.iter()
            .all(|f| f.b == [0.; 2] && f.master == [0.1, 0.05])
    );
}
fn act_ready(m: &mut Mixer, i: usize) {
    let r = Change::new(i, Op::Ready, bars(49.) as f64).on(&m.board.decks[i]);
    m.board.apply(Actor::System, r).unwrap();
}

#[test]
fn key_lock_preserves_tone() {
    let mut m = Mixer::default();
    let data = (0..RATE * 3)
        .map(|x| [(x as f64 * 440. * std::f64::consts::TAU / HZ).sin() as f32; 2])
        .collect();
    let id = Id([9; 32]);
    m.clips[0] = Some(Arc::new(Clip::new(id, data)));
    m.board.decks[0] = Deck {
        id,
        length: RATE as usize * 3,
        playing: true,
        lock: true,
        pitch: 8.,
        ..Default::default()
    };
    let mut out = vec![Output::default(); RATE as usize];
    m.render(&mut out);
    let crossings = out
        .windows(2)
        .filter(|s| s[0].a[0] < 0. && s[1].a[0] >= 0.)
        .count();
    assert!((437..=443).contains(&crossings), "{crossings} Hz");
    assert!((m.board.decks[0].pos - HZ * 1.08).abs() < 0.01);
}

#[test]
fn a_second_reader_between_blocks_still_sees_the_rider() {
    let block = Levels {
        master: 0.9,
        limiting: 1.5,
        rider: 4.,
        ..Levels::default()
    };
    let mut live = Levels::default();
    live.merge(block);
    let first = live.take();
    let second = live.take();
    assert_eq!((first.rider, first.master), (4., 0.9));
    // Peaks are handed over once. The rider's gain is still in force.
    assert_eq!((second.rider, second.master, second.limiting), (4., 0., 0.));
    // It follows the rider back down instead of holding its largest value.
    live.merge(Levels {
        rider: 1.,
        ..Levels::default()
    });
    assert_eq!(live.take().rider, 1.);
}

#[derive(serde::Deserialize)]
struct CrossCase {
    cross: f64,
    assign: f64,
    gain: f32,
}

// The app warns about a muted deck with the same cases
// (Tests/silence-rule.test.mjs), so the two curves cannot drift.
#[test]
fn the_crossfader_curve_matches_the_cases_the_app_warns_from() {
    let cases: Vec<CrossCase> =
        serde_json::from_str(include_str!("../../Tests/crossfader-cases.json")).unwrap();
    let c = clip(0, 48000 * 90);
    let mut m = loaded(c.clone(), c);
    act(&mut m, 0, Op::Fader, 1.);
    act(&mut m, 0, Op::Play, 1.);
    for case in cases {
        act(&mut m, 0, Op::Cross, case.cross);
        act(&mut m, 0, Op::Assign, case.assign);
        assert_eq!(m.board.channel_gain(0), case.gain);
        let mut out = vec![Output::default(); 2048];
        m.render(&mut out);
        let peak = out.iter().fold(0_f32, |p, f| p.max(f.a[0].abs()));
        assert_eq!(peak > 0., case.gain > 0.);
    }
}

#[test]
fn ejecting_a_long_track_does_not_hold_the_sound_up_to_free_it() {
    use std::time::{Duration, Instant};
    let sound = || std::hint::black_box(vec![[0.1; 2]; 5 * 60 * RATE as usize]);
    let time = |f: &mut dyn FnMut()| {
        let start = Instant::now();
        f();
        start.elapsed()
    };
    let (mut here, mut ejected) = (Duration::MAX, Duration::MAX);
    for _ in 0..3 {
        let mut data = Some(sound());
        here = here.min(time(&mut || drop(data.take())));
        let mut mix = Mixer::default();
        let clip = Clip::new(Id([7; 32]), sound());
        mix.board.decks[0].id = clip.id;
        mix.board.decks[0].length = clip.frames();
        mix.board.decks[0].owner = Some(Actor::Solo);
        mix.clips[0] = Some(Arc::new(clip));
        let event = Event {
            at: 0,
            seq: 1,
            who: Actor::Solo,
            change: Change::new(0, Op::Unload, 0.).on(&mix.board.decks[0]),
            board: Board::default(),
        };
        mix.queue(Prepared {
            event,
            clips: Default::default(),
        })
        .unwrap();
        ejected = ejected.min(time(&mut || assert!(mix.due().is_some())));
        assert!(mix.clips[0].is_none());
    }
    println!("freed here in {here:?}, ejected in {ejected:?}");
    assert!(ejected * 4 < here, "{ejected:?} of {here:?}");
}
