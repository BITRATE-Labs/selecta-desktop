use selecta_engine::{take::*, *};
use std::{
    collections::HashMap,
    fs,
    sync::Arc,
    time::{Duration, Instant},
};
#[test]
fn display_clock_and_worker_backlog_are_independent() {
    let root = scratch("display");
    fs::create_dir_all(&root).unwrap();
    let mut live = Live::default();
    let id = Id([9; 32]);
    let clip = Arc::new(Clip::new(id, vec![[0.4, 0.2]; RATE as usize * 2]));
    live.mix.clips[1] = Some(clip.clone());
    live.mix.board.decks[1] = Deck {
        id,
        length: clip.data.len(),
        playing: true,
        fader: 0.,
        ..Default::default()
    };
    live.mix.phones.cue[1] = true;
    let root1 = root.join("replay-only");
    let mut rec = Recorder::start(root1.clone(), true, false, Actor::Solo, &live.mix).unwrap();
    rec.stall_writer(Duration::from_millis(800));
    let initial = Screen {
        at: 0,
        sampled: 0,
        board: live.mix.board,
        phones: live.mix.phones,
        levels: Levels::default(),
    };
    rec.screen(initial);
    live.recorder = Some(rec);
    let change = Change::new(1, Op::Fader, 1.).on(&live.mix.board.decks[1]);
    let mut b = live.mix.board;
    b.advance(9600);
    b.apply(Actor::Solo, change).unwrap();
    live.mix
        .queue(Prepared {
            event: Event {
                at: 9600,
                seq: 1,
                who: Actor::Solo,
                change,
                board: b,
            },
            clips: live.mix.clips.clone(),
        })
        .unwrap();
    let mut out = vec![Output::default(); RATE as usize];
    let now = Instant::now();
    live.render(&mut out[..24000]);
    live.recorder.as_mut().unwrap().screen(Screen {
        at: 24000,
        sampled: 24000,
        board: live.mix.board,
        ..initial
    });
    live.render(&mut out[24000..]);
    let elapsed = now.elapsed();
    assert!(
        elapsed < Duration::from_millis(650),
        "writer blocked rendering for {elapsed:?}"
    );
    assert_eq!(live.mix.frame, RATE as u64);
    assert!(
        out[..9600]
            .iter()
            .all(|x| x.master == [0.; 2] && x.phones[0] > 0.)
    );
    assert!(out[9600..].iter().all(|x| x.master[0] > 0.3));
    live.recorder.take().unwrap().close().unwrap();
    assert!(!root1.join("master.wav").exists());
    let h = Arc::new(History::open(&root1).unwrap());
    assert_eq!(h.entries[0].start, 9600);
    assert_eq!(h.inspect(12000).sound.decks[1].fader, 1.);
    assert_eq!(h.inspect(12000).displayed.unwrap().board.decks[1].fader, 0.);
    assert_eq!(h.inspect(24000).displayed.unwrap().board.decks[1].fader, 1.);
    let mut player = Player::new(h, HashMap::from([(id, clip)]));
    player.playing = true;
    let mut check = vec![Output::default(); out.len()];
    player.render(&mut check);
    assert!(out.iter().zip(check).all(|(x, y)| x.master == y.master));
    let mut retry = player.retry().unwrap();
    assert_eq!(retry.mix.board.decks[1].pos, 0.);
    assert!(!retry.mix.board.decks[1].playing);
    let root2 = root.join("audio-only");
    retry.recorder =
        Some(Recorder::start(root2.clone(), false, true, Actor::Solo, &retry.mix).unwrap());
    retry.render(&mut out[..BLOCK]);
    retry.recorder.take().unwrap().close().unwrap();
    assert!(root2.join("master.wav").exists() && !root2.join("levels.jsonl").exists());
    println!(
        "800 ms writer stall. Render took {elapsed:?} for 1 s. Audio preceded display by 300 ms"
    );
}

// Two parallel tests can observe the same Windows timestamp.
fn scratch(case: &str) -> std::path::PathBuf {
    let path = std::env::current_dir()
        .unwrap()
        .parent()
        .unwrap()
        .join("work")
        .join(format!(
            "writer-{case}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    path
}
#[test]
fn small_callbacks_survive_a_stalled_disk() {
    let path = scratch("small-callbacks");
    let mut mix = Mixer::default();
    let mut rec = Recorder::start(path.clone(), true, true, Actor::Solo, &mix).unwrap();
    rec.stall_writer(Duration::from_millis(750));
    // Submit sixteen seconds of changing stereo at 64 frames per callback,
    // faster than real time. The tail ends in the middle of a buffer.
    let frames = 16 * RATE as usize + 7;
    let mut sound = [Output::default(); 64];
    let sample = |i: usize| [i as f32 / 1048576., -((i + 1) as f32) / 1048576.];
    let mut screens = 0;
    for start in (0..frames).step_by(64) {
        let n = 64.min(frames - start);
        let row = Row::start(&mix, n);
        for (i, x) in sound[..n].iter_mut().enumerate() {
            x.master = sample(start + i);
        }
        if start % 960 == 0 {
            rec.screen(Screen {
                at: mix.frame,
                sampled: mix.frame,
                board: mix.board,
                phones: mix.phones,
                levels: row.levels,
            });
            screens += 1;
        }
        rec.block(row, &sound[..n]);
        assert!(!rec.failed, "queue stopped after {start} frames");
        mix.frame += n as u64;
    }
    assert!(rec.backlog() > 8 * RATE as u64);
    assert_eq!(rec.close().unwrap().frames, frames as u64);
    let stats: serde_json::Value =
        serde_json::from_slice(&fs::read(path.join("writer.json")).unwrap()).unwrap();
    assert!(stats["peak_pending_frames"].as_u64().unwrap() > 8 * RATE as u64);
    let history = History::open(&path).unwrap();
    assert_eq!(history.rows.len(), frames.div_ceil(64));
    assert_eq!(history.screens.len(), screens);
    assert_eq!(history.rows.last().unwrap().n, 7);
    let mut wav = hound::WavReader::open(path.join("master.wav")).unwrap();
    let mut samples = wav.samples::<f32>();
    for i in 0..frames {
        for expected in sample(i) {
            assert_eq!(samples.next().unwrap().unwrap(), expected);
        }
    }
    assert!(samples.next().is_none());
    println!(
        "Stalled writer retained all {frames} stereo frames, {screens} screens and the short final block"
    );
}

#[test]
fn overflow_fails_the_take_without_silencing_live_audio() {
    let path = scratch("overflow");
    let mut live = Live::default();
    let id = Id([11; 32]);
    let clip = Arc::new(Clip::new(id, vec![[0.25, -0.5]; 2 * BLOCK]));
    live.mix.board.decks[0] = Deck {
        id,
        length: clip.frames(),
        playing: true,
        fader: 1.,
        ..Default::default()
    };
    live.mix.clips[0] = Some(clip);
    let mut rec = Recorder::start(path.clone(), true, false, Actor::Solo, &live.mix).unwrap();
    rec.stall_writer(Duration::from_millis(800));
    let sound = [Output::default(); BLOCK];
    let mut frame = 0;
    for _ in 0..6000 {
        let mut row = Row::start(&live.mix, BLOCK);
        row.at = frame;
        rec.block(row, &sound);
        if rec.failed {
            break;
        }
        frame += BLOCK as u64;
    }
    assert!(rec.failed, "deliberate overflow was not detected");
    assert_eq!(rec.accepted_frames(), frame);
    assert!(frame >= 32 * RATE as u64);
    live.recorder = Some(rec);
    let mut out = [Output::default(); BLOCK];
    live.render(&mut out);
    assert!(out.iter().all(|v| v.master[0] > 0. && v.master[1] < 0.));
    assert_eq!(live.recorder.as_ref().unwrap().accepted_frames(), frame);
    let error = live.recorder.take().unwrap().close().unwrap_err();
    assert!(error.to_string().contains("Recording buffer full"));
    assert!(!path.join("take.json").exists() && !path.join("master.wav").exists());
    let log: serde_json::Value =
        serde_json::from_slice(&fs::read(path.join("incomplete.json")).unwrap()).unwrap();
    assert_eq!(log["at"], frame);
    assert_eq!(log["written_frames"], frame);
    println!("Deliberate overload after {frame} frames marked incomplete, live audio continued");
}
