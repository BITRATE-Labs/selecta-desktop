use selecta_engine::{take::*, *};
use std::{
    collections::HashMap,
    fs,
    sync::Arc,
    time::{Duration, Instant},
};
#[test]
fn automatic_take_starts_on_first_play_and_checkpoints_through_pauses() {
    let root = scratch("automatic");
    let mut live = Live::default();
    let id = Id([3; 32]);
    let n = RATE as usize;
    live.mix.clips[0] = Some(Arc::new(Clip::new(id, vec![[0.2; 2]; n * 5])));
    live.mix.board.decks[0] = Deck {
        id,
        length: n * 5,
        ..Default::default()
    };
    live.armed =
        Some(Recorder::prepare_session(root.clone(), true, true, Actor::Solo, true).unwrap());
    let mut buf = [Output::default(); BLOCK];
    live.render(&mut buf);
    assert!(live.recorder.is_none());
    live.mix.board.decks[0].playing = true;
    live.render(&mut buf);
    assert_eq!(
        live.recorder.as_ref().unwrap().accepted_frames(),
        BLOCK as u64
    );
    live.mix.board.decks[0].playing = false;
    for _ in 0..(n * 3 / BLOCK) {
        live.render(&mut buf);
    }
    let mut rec = live.recorder.take().unwrap();
    let frames = rec
        .snapshot_wav()
        .unwrap()
        .recv_timeout(Duration::from_secs(5))
        .unwrap();
    assert!(frames >= (n * 2) as u64);
    assert!(root.join("checkpoint.json").exists());
    assert!(!root.join("take.json").exists());
    let recovered = History::open(&root).unwrap();
    assert!((2 * RATE as u64..=frames).contains(&recovered.info.frames));
    assert!(
        hound::WavReader::open(root.join("master.wav"))
            .unwrap()
            .duration()
            >= RATE * 2
    );
    assert_eq!(rec.close().unwrap().frames, frames);
    assert!(root.join("take.json").exists());
    assert!(!root.join("checkpoint.json").exists());
    fs::remove_dir_all(root).unwrap();
}
#[test]
fn abrupt_exit_recovers_replay_and_master_without_finalizing() {
    const CHILD: &str = "SELECTA_TEST_INTERRUPTED_WRITER";
    if let Some(dir) = std::env::var_os(CHILD) {
        let mut live = Live::default();
        let mut rec = Recorder::prepare_session(dir.into(), true, true, Actor::Solo, true).unwrap();
        rec.attach(&live.mix);
        live.recorder = Some(rec);
        for _ in 0..(RATE as usize * 3 / BLOCK) {
            live.render(&mut [Output::default(); BLOCK]);
        }
        live.recorder
            .as_mut()
            .unwrap()
            .snapshot_wav()
            .unwrap()
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
        std::process::exit(37);
    }
    let root = scratch("abrupt");
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "abrupt_exit_recovers_replay_and_master_without_finalizing",
        ])
        .env(CHILD, &root)
        .status()
        .unwrap();
    assert_eq!(result.code(), Some(37));
    assert!(!root.join("take.json").exists());
    use std::io::Write;
    fs::OpenOptions::new()
        .append(true)
        .open(root.join("moves.jsonl"))
        .unwrap()
        .write_all(b"{")
        .unwrap();
    let history = History::open(&root).unwrap();
    let wav = hound::WavReader::open(root.join("master.wav")).unwrap();
    assert!(history.info.frames >= 2 * RATE as u64);
    assert!(u64::from(wav.duration()) >= history.info.frames);
    fs::remove_dir_all(root).unwrap();
}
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
#[test]
fn clip_crosses_master_parts_without_repeating_or_skipping_a_frame() {
    let root = scratch("parts");
    fs::create_dir_all(&root).unwrap();
    for (name, values) in [("master.wav", [0.1f32, 0.2]), ("master-2.wav", [0.3, 0.4])] {
        let mut writer = hound::WavWriter::create(
            root.join(name),
            hound::WavSpec {
                channels: 2,
                sample_rate: RATE,
                bits_per_sample: 32,
                sample_format: hound::SampleFormat::Float,
            },
        )
        .unwrap();
        for v in values {
            writer.write_sample(v).unwrap();
            writer.write_sample(-v).unwrap();
        }
        writer.finalize().unwrap();
    }
    let mut audio = excerpt::RecordingAudio::from_path(&root.join("master.wav"), 4).unwrap();
    let selection = excerpt::Selection {
        start: 1,
        end: 3,
        fade_in: 0,
        fade_out: 0,
        curve: excerpt::Curve::Linear,
    };
    let out = root.join("test.wav");
    audio
        .write(selection, &mut fs::File::create(&out).unwrap())
        .unwrap();
    let actual = hound::WavReader::open(out)
        .unwrap()
        .into_samples::<i16>()
        .map(Result::unwrap)
        .collect::<Vec<_>>();
    assert_eq!(actual, [6553, -6553, 9830, -9830]);
    let path = root.join("upload.wav");
    audio.write_master(1, 3, &path).unwrap();
    let upload = hound::WavReader::open(&path).unwrap();
    assert_eq!(upload.duration(), 2);
    assert_eq!(upload.spec().sample_rate, RATE);
    assert_eq!(upload.spec().channels, 2);
    assert_eq!(
        upload
            .into_samples::<f32>()
            .map(Result::unwrap)
            .collect::<Vec<_>>(),
        [0.2, -0.2, 0.3, -0.3]
    );
    assert!(audio.write_master(1, 3, &path).is_err());
    assert!(audio.write_master(2, 1, &root.join("bad.wav")).is_err());
    assert!(!root.join("bad.wav").exists());
    drop(audio);
    fs::remove_dir_all(root).unwrap();
}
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
