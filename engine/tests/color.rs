use selecta_engine::{
    take::{History, Live, Player, Recorder},
    *,
};
use std::{collections::HashMap, f32::consts::TAU, path::Path, sync::Arc};

fn tone(n: usize, hz: f32) -> f32 {
    (n as f32 * (TAU * hz / 48000.)).sin() * 0.18
}
fn channel(fx: ColorFx, amount: f32, n: usize, mut source: impl FnMut(usize) -> Stereo) -> Mixer {
    let mut mix = Mixer::default();
    let id = Id([37; 32]);
    mix.clips[0] = Some(Arc::new(Clip::new(id, (0..n).map(&mut source).collect())));
    mix.board.decks[0] = Deck {
        id,
        rev: 1,
        length: n,
        starts: 1,
        playing: true,
        owner: Some(Actor::Solo),
        ..Default::default()
    };
    mix.board
        .apply(Actor::Solo, Change::new(0, Op::SelectFx, fx.index() as f64))
        .unwrap();
    mix.board
        .apply(
            Actor::Solo,
            Change::new(0, Op::Color, amount as f64).on(&mix.board.decks[0]),
        )
        .unwrap();
    mix.board.master = 1.;
    mix.phones.cue[0] = true;
    mix.phones.level = 1.;
    mix
}
fn render(m: &mut Mixer, n: usize) -> Vec<Output> {
    let mut out = vec![Output::default(); n];
    for b in out.chunks_mut(241) {
        m.render(b);
    }
    out
}
fn energy_at(s: &[Output], hz: f64) -> f64 {
    let (mut re, mut im) = (0., 0.);
    for (i, x) in s.iter().enumerate() {
        let (sn, cs) = (std::f64::consts::TAU * hz * i as f64 / HZ).sin_cos();
        re += x.a[0] as f64 * cs;
        im += x.a[0] as f64 * sn;
    }
    2. * re.hypot(im) / s.len() as f64
}
fn has_signal(s: &[Output]) -> bool {
    s.iter().any(|v| v.a[0].abs() + v.a[1].abs() > 1e-7)
}
#[test]
fn color_is_exactly_dry_at_center_and_silent_after_close() {
    for fx in ColorFx::ALL {
        let mut m = channel(fx, 0., 100000, |i| [tone(i, 220.), tone(i, 330.)]);
        let dry = render(&mut m, 1024);
        for (i, x) in dry.iter().enumerate() {
            assert_eq!(x.master, [tone(i, 220.), tone(i, 330.)]);
            assert_eq!(x.phones, x.master);
        }
        m.board.decks[0].color = 0.9;
        m.board.decks[0].fader = 0.;
        let wet = render(&mut m, 41000);
        assert!(wet.iter().all(|r| r.master == [0.; 2] && r.a == [0.; 2]));
        assert!(wet.iter().all(|r| r.phones.iter().all(|x| x.is_finite())));
        assert!(wet[25000..].iter().any(|r| r.phones[0] != 0.));
        let differs = wet
            .iter()
            .enumerate()
            .skip(12000)
            .any(|(i, r)| (r.phones[0] - tone(i + 1024, 220.)).abs() > 1e-4);
        assert_eq!(differs, fx != ColorFx::Off, "{fx:?}");
        m.board.decks[0].fader = 1.;
        m.board.decks[0].color = 0.;
        let clean = render(&mut m, 1)[0];
        assert_eq!(clean.master, [tone(42024, 220.), tone(42024, 330.)]);
        m.board.decks[0].color = -1.;
        m.board.decks[0].playing = false;
        assert!(
            render(&mut m, 512)
                .iter()
                .all(|x| x.master == [0.; 2] && x.phones == [0.; 2])
        );
    }
}

#[test]
fn filter_rejects_the_other_band_and_pitch_moves_a_sine_one_octave() {
    for knob in [-1., 1.] {
        let (keep, reject) = if knob < 0. {
            (35., 18500.)
        } else {
            (18500., 35.)
        };
        let mut m = channel(ColorFx::Filter, knob, 58000, |i| {
            [tone(i, 35.) + tone(i, 18500.); 2]
        });
        let s = render(&mut m, 52000);
        let (pass, stop) = (energy_at(&s[4000..], keep), energy_at(&s[4000..], reject));
        assert!(pass > 0.12 && stop < 0.001, "{knob}: {pass} vs {stop}");
        let mut m = channel(ColorFx::Pitch, knob, 58000, |i| [tone(i, 440.); 2]);
        let s = render(&mut m, 52000);
        let target = if knob < 0. { 220. } else { 880. };
        let peak = energy_at(&s[4000..], target);
        assert!(peak > 0.17, "{knob}: {peak}");
        assert!(energy_at(&s[4000..], 440.) < 0.001);
        assert_eq!(m.board.decks[0].pos, 52000.);
    }
}

#[test]
fn space_diffuses_and_dub_echo_returns_at_musical_subdivisions() {
    let pulse = |n| if n == 0 { [0.45, 0.2] } else { [0.; 2] };
    let mut m = channel(ColorFx::Space, 0.95, 95000, pulse);
    let s = render(&mut m, 93000);
    assert!(has_signal(&s[800..9000]) && has_signal(&s[21000..37000]));
    assert!(!has_signal(&s[85000..]));
    for depth in [-1., 1.] {
        let mut m = channel(ColorFx::DubEcho, depth, 128000, pulse);
        let t = if depth < 0. { 18000 } else { 12000 };
        let s = render(&mut m, 124000);
        assert!(!has_signal(&s[1..t]));
        assert!(has_signal(&s[t..t + 10]) && has_signal(&s[2 * t..2 * t + 10]));
        assert!(!has_signal(&s[6 * t + 3000..]));
    }
}

#[test]
fn crush_reduces_resolution_noise_is_repeatable_and_a_different_edit_clears_tails() {
    let mut crush = channel(ColorFx::Crush, -1., 12000, |n| [tone(n, 360.); 2]);
    assert!(
        render(&mut crush, 10000)
            .iter()
            .all(|s| (s.a[0] * 4.).fract() == 0.)
    );
    let noise = || {
        let mut m = channel(ColorFx::Noise, 0.8, 24000, |_| [0.; 2]);
        render(&mut m, 23000)
            .into_iter()
            .map(|s| s.a)
            .collect::<Vec<_>>()
    };
    let n = noise();
    assert!(n.iter().any(|s| s[0].abs() > 0.08));
    assert_eq!(n, noise());
    for fx in [ColorFx::DubEcho, ColorFx::Space] {
        let mut m = channel(
            fx,
            -0.8,
            40000,
            |n| if n < 500 { [0.32; 2] } else { [0.; 2] },
        );
        render(&mut m, 1000);
        m.board.decks[0].rev += 1;
        assert!(!has_signal(&render(&mut m, 34000)));
    }
}

#[test]
fn a_shared_selector_cannot_override_a_friends_active_strip() {
    let mut b = Board::default();
    b.decks[2] = Deck {
        playing: true,
        owner: Some(Actor::Friend),
        color: 0.3,
        ..Default::default()
    };
    let change = Change::new(0, Op::SelectFx, ColorFx::Noise.index() as f64);
    assert!(b.apply(Actor::Host, change).is_err());
    assert_eq!(b.fx, ColorFx::Off);
    assert!(b.apply(Actor::Host, Change::new(2, Op::Color, 0.)).is_err());
    b.apply(Actor::Friend, Change::new(2, Op::Color, 0.))
        .unwrap();
    b.apply(Actor::Host, change).unwrap();
    assert_eq!(b.fx, ColorFx::Noise);
    for bad in [-1., 7., 2.5, f64::NAN] {
        assert!(
            b.apply(Actor::Solo, Change::new(0, Op::SelectFx, bad))
                .is_err()
        )
    }
}

#[test]
fn a_control_only_take_seeks_into_each_effect_without_recording_audio() {
    let work = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work");
    std::fs::create_dir_all(&work).unwrap();
    let dir = work.join(format!(
        "color-{:016x}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    const WIDTH: usize = 36000;
    let mut live = Live::default();
    live.mix = channel(ColorFx::Filter, -0.79, WIDTH * 7, |n| {
        [tone(n, 360.), tone(n, 560.)]
    });
    let mut recorder = Recorder::prepare(dir.clone(), true, false, Actor::Solo).unwrap();
    recorder.attach(&live.mix);
    live.recorder = Some(recorder);
    let clip = live.mix.clips[0].clone().unwrap();
    let mut signal = vec![Output::default(); WIDTH * 6];
    for (i, fx) in ColorFx::ALL[1..].iter().enumerate() {
        for (j, (op, value)) in [
            (Op::SelectFx, fx.index() as f64),
            (Op::Color, if i % 2 == 0 { -0.79 } else { 0.82 }),
        ]
        .into_iter()
        .enumerate()
        {
            let change = Change::new(0, op, value).on(&live.mix.board.decks[0]);
            let (_, _, mut board, clips) = live.mix.forecast();
            board.apply(Actor::Solo, change).unwrap();
            let event = Event {
                at: live.mix.frame,
                seq: (1 + 2 * i + j) as u64,
                board,
                change,
                who: Actor::Solo,
            };
            live.mix.queue(Prepared { event, clips }).unwrap();
        }
        live.render(&mut signal[i * WIDTH..(i + 1) * WIDTH]);
    }
    live.recorder.take().unwrap().close().unwrap();
    assert!(!dir.join("master.wav").exists());
    let history = Arc::new(History::open(&dir).unwrap());
    history.export(&dir.join("timeline.csv")).unwrap();
    let mut player = Player::new(history.clone(), HashMap::from([(clip.id, clip)]));
    for i in 0..6 {
        let frame = i * WIDTH + 28000;
        player.seek(frame as u64);
        player.playing = true;
        let mut actual = [Output::default(); 300];
        player.render(&mut actual);
        for (j, v) in actual.iter().enumerate() {
            assert_eq!(v.master, signal[frame + j].master, "effect {i} at {j}")
        }
        assert_eq!(history.inspect(frame as u64).sound.fx, ColorFx::ALL[i + 1]);
    }
}

#[test]
fn an_effect_already_running_at_capture_survives_random_seeks_and_restart() {
    use std::time::{SystemTime, UNIX_EPOCH};
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!(
            "active-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
    std::fs::create_dir_all(&root).unwrap();
    for fx in ColorFx::ALL {
        let mut live = Live::default();
        live.mix = channel(fx, -0.68, 700000, |n| {
            let pulse = if n % 12137 < 14 { 0.32 } else { 0. };
            [
                tone(n, 237.) + tone(n, 71.) + pulse,
                tone(n, 440.) + tone(n, 1400.) - pulse,
            ]
        });
        let d = &mut live.mix.board.decks[0];
        d.lock = true;
        d.pitch = 4.7;
        d.high = 0.65;
        let mut before = [Output::default(); BLOCK];
        for n in 0..435 {
            if n == 325 {
                let d = &mut live.mix.board.decks[0];
                d.low = 0.38;
                d.color = -0.29;
            }
            if n == 370 {
                live.mix.board.decks[0].pos = 120345.;
            }
            if n == 406 {
                live.mix.board.decks[0].color = 0.73;
            }
            live.render(&mut before);
        }
        let clip = live.mix.clips[0].clone().unwrap();
        let dir = root.join(fx.name());
        let rec = Recorder::start(dir.clone(), true, false, Actor::Solo, &live.mix).unwrap();
        live.recorder = Some(rec);
        let mut actual = vec![Output::default(); 220000];
        live.render(&mut actual);
        live.recorder.take().unwrap().close().unwrap();
        assert!(!dir.join("master.wav").exists());
        let pointers =
            std::io::read_to_string(take::open_log(&dir, "readers.jsonl", u64::MAX).unwrap())
                .unwrap();
        assert!(
            !pointers.contains("audio")
                && !pointers.contains("phones")
                && !pointers.contains("owner")
                && !pointers.contains("id\"")
        );
        let history = Arc::new(History::open(&dir).unwrap());
        assert_eq!(history.events.len(), 1);
        let mut player = Player::new(history, HashMap::from([(clip.id, clip)]));
        for at in [0, 205040, 148931, 14, 90040, 180012] {
            player.seek(at as u64);
            player.playing = true;
            let mut replay = [Output::default(); 2000];
            player.render(&mut replay);
            for (i, sample) in replay.iter().enumerate() {
                for ch in [0, 1] {
                    let err = (sample.master[ch] - actual[at + i].master[ch]).abs();
                    assert!(
                        err < 1e-6,
                        "{fx:?} @ {at}+{i} delta {err} {:?}",
                        sample.master
                    );
                }
            }
        }
    }
}
