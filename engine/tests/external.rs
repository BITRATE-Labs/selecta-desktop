use selecta_engine::{
    take::{Audition, Live, Recorder},
    *,
};
fn feed(frames: &[ExternalFrame]) -> LineFeed<'_> {
    LineFeed {
        frames,
        controls: LocalControls {
            mic_level: 1.,
            booth: 0.5,
            input: [1, 0, 1, 2, 0, 0, 0, 0],
            ..Default::default()
        },
        channels: [true; DECKS],
        mic: true,
    }
}
/// One 10 ms fade, after which the mic is fully on or off.
const FADE: usize = 480;
fn input(n: usize) -> Vec<ExternalFrame> {
    (0..n)
        .map(|i| {
            let x = 0.08 + (i % 101) as f32 * 0.001;
            ExternalFrame {
                channels: [
                    [x, -x],
                    [0.17; 2],
                    [-0.3; 2],
                    [0.96; 2],
                    [0.; 2],
                    [0.; 2],
                    [0.; 2],
                    [0.; 2],
                ],
                mic: [0.23; 2],
            }
        })
        .collect()
}
#[test]
fn mic_can_be_auditioned_without_reaching_master_or_booth() {
    let frames = input(480);
    let mut l = Live::default();
    l.mix.phones.level = 1.;
    let mut out = vec![Output::default(); frames.len()];
    let mut f = feed(&frames);
    f.channels = [false; DECKS];
    f.controls.mic_cue = true;
    l.render_local(&mut out, f);
    for o in &out {
        assert_eq!(o.master, [0.; 2]);
        assert_eq!(o.booth, [0.; 2]);
        assert!(o.phones[0] > 0. && o.phones[0] < 0.23 + 1e-6);
    }
    assert!((out.last().unwrap().phones[0] - 0.23).abs() < 1e-6);
    f.controls.mic = 1;
    l.render_local(&mut out, f);
    assert!(out.iter().all(|o| o.master[0] > 0. && o.phones[0] > 0.));
}

#[test]
fn line_and_mic_require_separate_permissions_and_never_leak_cue() {
    let frames = input(2109);
    let mut l = Live::default();
    let mut out = vec![Output::default(); frames.len()];
    l.mix.phones.cue[2] = true;
    l.mix.phones.level = 1.;
    l.mix.board.decks[1].fader = 1.;
    l.mix.board.decks[3].fader = 1.;
    l.render(&mut out);
    assert!(
        out.iter()
            .all(|o| o.master == [0.; 2] && o.phones == [0.; 2])
    );
    l.render_local(&mut out, feed(&frames));
    for (o, f) in out.iter().zip(&frames) {
        assert_eq!(o.a, f.channels[0]);
        assert_eq!(o.phones, [-0.3; 2]);
        assert_eq!(o.master, o.a.map(|x| x * 0.8));
        assert_eq!(o.booth, o.a.map(|x| x * 0.5));
        assert_eq!(o.b, [0.; 2]);
        assert_eq!(o.c, [0.; 2]);
        assert_eq!(o.d, [0.; 2]);
    }
    let mut f = feed(&frames);
    f.controls.mic = 1;
    l.render_local(&mut out, f);
    for o in &out[FADE..] {
        assert_eq!(o.phones, [-0.3; 2]);
        for k in 0..2 {
            assert!((o.master[k] - (o.a[k] + 0.23) * 0.8).abs() < 1e-6);
        }
    }
    l.mix.board.cross = 1.;
    l.mix.board.master = 0.;
    f.mic = false;
    l.render_local(&mut out, f);
    assert!(
        out[FADE..]
            .iter()
            .all(|o| o.master == [0.; 2] && o.booth == [0.; 2] && o.phones == [-0.3; 2])
    );
    l.render(&mut out);
    assert!(
        out.iter()
            .all(|o| o.master == [0.; 2] && o.phones == [0.; 2])
    );
}

#[test]
fn mic_talkover_eq_and_beat_fx_apply_only_while_routed() {
    let frames = input(48000);
    let mut f = feed(&frames);
    let mut l = Live::default();
    let mut out = vec![Output::default(); frames.len()];
    l.mix.board.master = 1.;
    f.controls.mic = 2;
    l.render_local(&mut out, f);
    let o = out.last().unwrap();
    assert!((o.master[0] - o.a[0] * 0.25 - 0.23).abs() < 1e-4);
    f.controls.mic = 1;
    f.controls.mic_low = 0.;
    l.render_local(&mut out, f);
    let o = out.last().unwrap();
    assert!((o.master[0] - o.a[0]).abs() < 0.0001);
    f.controls.mic_low = 1.;
    f.controls.mic_high = 0.;
    l.mix.board.beat_fx = BeatFx {
        on: true,
        target: MIC,
        depth: 0.9,
        effect: 5,
        ..Default::default()
    };
    l.render_local(&mut out, f);
    assert!(out.iter().any(|o| (o.master[0] - o.a[0]).abs() < 0.1));
    assert!(out.iter().any(|o| o.master[0] - o.a[0] > 0.22));
    f.controls.mic = 0;
    l.render_local(&mut out, f);
    assert!(out[FADE..].iter().all(|o| o.master == o.a));
}
/// The largest jump between neighbouring samples of what the crowd hears.
fn step(out: &[Output]) -> f32 {
    out.windows(2)
        .map(|w| (w[1].master[0] - w[0].master[0]).abs())
        .fold(0., f32::max)
}
#[test]
fn turning_the_mic_on_or_off_never_clicks_and_the_music_comes_back_smoothly() {
    // Steady music and a steady voice, so any jump is the switch itself.
    let mut frames = input(RATE as usize * 2);
    for f in &mut frames {
        f.channels[0] = [0.4; 2];
        f.mic = [0.3; 2];
    }
    let mut l = Live::default();
    l.mix.board.master = 1.;
    let mut out = vec![Output::default(); frames.len()];
    let mut f = feed(&frames);
    l.render_local(&mut out, f);
    let mut before = out.last().copied().unwrap();
    // On, Off, Talkover, Off, and Talkover ended by the device going away.
    for (mode, mic) in [
        (1, true),
        (0, true),
        (2, true),
        (0, true),
        (2, true),
        (0, false),
    ] {
        f.controls.mic = mode;
        f.mic = mic;
        l.render_local(&mut out, f);
        let joined: Vec<_> = std::iter::once(before).chain(out.iter().copied()).collect();
        assert!(step(&joined) < 0.003, "{mode} {mic}: {}", step(&joined));
        before = out.last().copied().unwrap();
        if mode == 2 {
            assert!((before.master[0] - (0.4 * 0.25 + 0.3)).abs() < 1e-3);
        }
        if mode == 0 {
            assert!((before.master[0] - 0.4).abs() < 1e-4, "{before:?}");
        }
    }
    // The music rises at the release speed: still low after 20 ms.
    f.mic = true;
    f.controls.mic = 2;
    l.render_local(&mut out, f);
    f.controls.mic = 0;
    l.render_local(&mut out, f);
    assert!(out[960].master[0] < 0.2 && out[RATE as usize].master[0] > 0.39);
}
#[test]
fn an_off_mic_leaves_local_previews_alone() {
    let frames = input(RATE as usize * 2);
    let source = Id([7; 32]);
    let clip = std::sync::Arc::new(Clip::new(source, vec![[0.2; 2]; RATE as usize * 8]));
    let heard = |mic: u8| {
        let mut l = Live::default();
        l.mix.board.master = 1.;
        let mut f = feed(&frames);
        f.channels = [false; DECKS];
        f.controls.mic = mic;
        l.audition = Some(Audition::file(clip.clone(), 1, 0, false).unwrap());
        let mut out = vec![Output::default(); frames.len()];
        l.render_local(&mut out, f);
        out.last().unwrap().master[0]
    };
    assert!(heard(0) > 0.01, "an open but muted mic stopped the preview");
    assert!((heard(1) - 0.23).abs() < 1e-3);
}
#[test]
fn explicit_master_wav_contains_the_final_bus_without_line_cue_or_replay() {
    let frames = input(3762);
    let mut f = feed(&frames);
    f.controls.mic = 1;
    let mut l = Live::default();
    l.mix.phones.cue[2] = true;
    let mut out = vec![Output::default(); frames.len()];
    // The mic has faded in before the recording starts.
    l.render_local(&mut out[..FADE], f);
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!(
            "inputs-wav-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
    l.recorder = Some(Recorder::start(root.clone(), false, true, Actor::Solo, &l.mix).unwrap());
    l.render_local(&mut out, f);
    l.recorder.take().unwrap().close().unwrap();
    let recorded: Vec<f32> = hound::WavReader::open(root.join("master.wav"))
        .unwrap()
        .samples()
        .map(Result::unwrap)
        .collect();
    assert!(!root.join("moves.jsonl").exists());
    assert_eq!(recorded.len(), frames.len() * 2);
    for (pair, expected) in recorded.as_chunks::<2>().0.iter().zip(frames) {
        for k in 0..2 {
            assert!((pair[k] - (expected.channels[0][k] + 0.23) * 0.8).abs() < 1e-6);
        }
    }
}
