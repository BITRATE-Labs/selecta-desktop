use selecta_engine::{take::*, *};
use std::{
    collections::HashMap,
    fs,
    sync::Arc,
    time::{Duration, Instant},
};

#[test]
fn stage_keeps_the_last_block_across_desk_meter_reads() {
    let mut live = Live::default();
    let id = Id([12; 32]);
    live.mix.board.decks[0] = Deck {
        id,
        length: 48_000,
        fader: 1.,
        playing: true,
        ..Default::default()
    };
    live.mix.clips[0] = Some(Arc::new(Clip::new(id, vec![[0.2; 2]; 48_000])));
    let mut out = [Output::default(); BLOCK];
    for _ in 0..8 {
        live.render(&mut out);
    }
    assert!(live.mix.levels.take().master > 0.);
    assert_eq!(live.mix.levels.master, 0.);
    assert!(live.stage_levels.master > 0.);
    assert!(live.stage_levels.a > 0.);
    live.mix.board.decks[0].playing = false;
    for _ in 0..16 {
        live.render(&mut out);
    }
    assert_eq!(live.stage_levels.a, 0.);
}

#[test]
fn replay_freezes_phrases_at_load_and_at_edits() {
    use phrases::{Kind, Origin, PhraseMarker};
    let root = scratch("phrase-history");
    let mut live = Live::default();
    let deck = Deck {
        id: Id([55; 32]),
        length: 480_000,
        marks: Marks {
            drop: 77_000.,
            ..Default::default()
        },
        rev: 7,
        ..Default::default()
    };
    live.mix.board.decks[0] = deck;
    live.mix.frame = 5_000;
    live.recorder =
        Some(Recorder::start(root.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    let marker = PhraseMarker {
        at: 0,
        kind: Kind::Drop,
        bass_at: Some(156_000),
        origin: Origin::Manual,
    };
    let mut audio = [Output::default(); BLOCK];
    live.render(&mut audio);
    let rec = live.recorder.as_mut().unwrap();
    rec.record_phrases(0, &deck, vec![marker], Some(0));
    live.render(&mut audio);
    let rec = live.recorder.as_mut().unwrap();
    rec.record_phrases(0, &deck, vec![marker], Some(0));
    rec.record_phrases(0, &deck, vec![], None);
    live.render(&mut audio);
    // Loading the same track again on the same side gets its own first snapshot.
    let reload = Deck { rev: 8, ..deck };
    live.mix.board.decks[0] = reload;
    live.mix.seq += 1;
    live.recorder.as_mut().unwrap().event(Event {
        at: live.mix.frame,
        seq: live.mix.seq,
        who: Actor::Solo,
        change: Change::new(0, Op::Select, 0.),
        board: live.mix.board,
    });
    live.render(&mut audio);
    live.recorder
        .as_mut()
        .unwrap()
        .record_phrases(0, &reload, vec![], None);
    live.render(&mut audio);
    live.recorder.take().unwrap().close().unwrap();

    let history = History::open(&root).unwrap();
    assert!(!root.join("phrases.jsonl").exists());
    let snapshots = &history.notes.unwrap().phrases;
    assert_eq!(snapshots.len(), 3);
    assert_eq!((snapshots[0].at, snapshots[0].rev), (0, 7));
    assert_eq!(snapshots[0].markers, [marker]);
    assert_eq!(snapshots[0].primary, Some(0));
    assert_eq!(snapshots[1].at, 2 * BLOCK as u64);
    assert!(snapshots[1].markers.is_empty());
    assert_eq!(snapshots[1].primary, None);
    assert_eq!((snapshots[2].at, snapshots[2].rev), (3 * BLOCK as u64, 8));
    fs::write(root.join("room.json"), r#"{"people":[],"tracks":[]}"#).unwrap();
    let old = History::open(&root).unwrap();
    assert!(old.notes.as_ref().unwrap().phrases.is_empty());
    assert_eq!(old.inspect(0).sound.decks[0].marks.drop, deck.marks.drop);
    fs::remove_dir_all(root).unwrap();
}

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
    let marker = phrases::PhraseMarker {
        at: 100,
        kind: phrases::Kind::Phrase,
        bass_at: None,
        origin: phrases::Origin::Manual,
    };
    for i in 0..(n * 5 / BLOCK) {
        if i == 0 || i == 3 * n / BLOCK {
            live.recorder.as_mut().unwrap().record_phrases(
                0,
                &live.mix.board.decks[0],
                if i == 0 { vec![marker] } else { vec![] },
                None,
            );
        }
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
    assert!((4 * RATE as u64..=frames).contains(&recovered.info.frames));
    let snapshots = recovered.notes.unwrap().phrases;
    assert_eq!(snapshots.len(), 2);
    assert_eq!(snapshots[0].markers, [marker]);
    assert!(snapshots[1].markers.is_empty());
    // The silence at the end stays out of the file until the end is known.
    let path = root.join("master.wav");
    let saved = |path| hound::WavReader::open(path).unwrap().duration();
    assert_eq!(saved(&path), BLOCK as u32);
    let mix = excerpt::RecordingAudio::from_path(&path, frames).unwrap();
    assert_eq!(u64::from(mix.frames()), frames);
    drop(mix);
    assert_eq!(rec.close().unwrap().frames, frames);
    assert_eq!(u64::from(saved(&path)), frames);
    assert!(root.join("take.json").exists());
    assert!(!root.join("checkpoint.json").exists());
    assert!(!root.join("phrases.jsonl").exists());
    let finished = History::open(&root).unwrap().notes.unwrap();
    assert_eq!(finished.phrases.len(), 2);
    assert_eq!(finished.phrases[1].at, snapshots[1].at);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn unavailable_marker_journal_does_not_stop_recording() {
    let root = scratch("phrase-failure");
    let mut live = Live::default();
    let mut rec = Recorder::start(root.clone(), true, true, Actor::Solo, &live.mix).unwrap();
    fs::create_dir(root.join("phrases.jsonl")).unwrap();
    rec.record_phrases(0, &live.mix.board.decks[0], vec![], None);
    live.recorder = Some(rec);
    for _ in 0..(RATE as usize * 3 / BLOCK) {
        live.render(&mut [Output::default(); BLOCK]);
    }
    let mut rec = live.recorder.take().unwrap();
    let frames = rec
        .snapshot_wav()
        .unwrap()
        .recv_timeout(Duration::from_secs(5))
        .unwrap();
    let recovered = History::open(&root).unwrap();
    assert!(recovered.notes.is_none());
    assert!(recovered.info.frames >= 2 * RATE as u64);
    assert_eq!(rec.close().unwrap().frames, frames);
    assert_eq!(
        History::open(&root).unwrap().notes.unwrap().phrases.len(),
        1
    );
    fs::remove_dir_all(root).unwrap();
}
#[test]
fn abrupt_exit_recovers_replay_and_master_without_finalizing() {
    const CHILD: &str = "SELECTA_TEST_INTERRUPTED_WRITER";
    let marker = phrases::PhraseMarker {
        at: 96_000,
        kind: phrases::Kind::Drop,
        bass_at: Some(180_000),
        origin: phrases::Origin::Manual,
    };
    if let Some(dir) = std::env::var_os(CHILD) {
        let mut live = Live::default();
        let deck = Deck {
            id: Id([12; 32]),
            length: 300_000,
            rev: 3,
            ..Default::default()
        };
        live.mix.board.decks[0] = deck;
        let mut rec = Recorder::prepare_session(dir.into(), true, true, Actor::Solo, true).unwrap();
        rec.attach(&live.mix);
        live.recorder = Some(rec);
        for i in 0..(RATE as usize * 3 / BLOCK) {
            let rec = live.recorder.as_mut().unwrap();
            if i == 1 {
                rec.record_phrases(0, &deck, vec![marker], Some(marker.at));
            } else if i == 2 {
                rec.record_phrases(0, &deck, vec![], None);
            } else if i == RATE as usize * 5 / 2 / BLOCK {
                rec.record_phrases(0, &deck, vec![marker], Some(marker.at));
            }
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
        .open(root.join("moves.jsonl.gz"))
        .unwrap()
        .write_all(b"{")
        .unwrap();
    let history = History::open(&root).unwrap();
    let frames = history.info.frames;
    assert!(frames >= 2 * RATE as u64 && history.info.started.is_some());
    let mix = excerpt::RecordingAudio::from_path(&root.join("master.wav"), frames).unwrap();
    assert_eq!(u64::from(mix.frames()), frames);
    drop(mix);
    let notes = history.notes.unwrap();
    assert_eq!(notes.phrases.len(), 2);
    assert_eq!(notes.phrases[0].at, 0);
    assert_eq!(notes.phrases[0].markers, [marker]);
    assert_eq!(notes.phrases[0].primary, Some(marker.at));
    assert_eq!(notes.phrases[1].at, 2 * BLOCK as u64);
    assert!(notes.phrases[1].markers.is_empty());

    // A partial line past the checkpoint and a room file from a close that
    // never committed cannot extend the recovered marker timeline.
    fs::OpenOptions::new()
        .append(true)
        .open(root.join("phrases.jsonl"))
        .unwrap()
        .write_all(b"{")
        .unwrap();
    fs::write(root.join("room.json"), r#"{"people":[],"tracks":[]}"#).unwrap();
    assert_eq!(
        History::open(&root).unwrap().notes.unwrap().phrases.len(),
        2
    );
    // Legacy checkpoints without a marker journal remain readable.
    let path = root.join("checkpoint.json");
    let mut saved: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    saved.as_object_mut().unwrap().remove("phrase_bytes");
    fs::write(path, saved.to_string()).unwrap();
    assert!(
        History::open(&root)
            .unwrap()
            .notes
            .unwrap()
            .phrases
            .is_empty()
    );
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
    player.seek(9600);
    player.set_range = Some(9600..9703);
    player.playing = true;
    player.render(&mut out[..BLOCK]);
    assert_eq!(player.cursor, 9703);
    assert!(!player.playing);
    assert!(out[103..BLOCK].iter().all(|x| x.master == [0.; 2]));
    let root2 = root.join("audio-only");
    retry.recorder =
        Some(Recorder::start(root2.clone(), false, true, Actor::Solo, &retry.mix).unwrap());
    retry.render(&mut out[..BLOCK]);
    retry.recorder.take().unwrap().close().unwrap();
    assert!(root2.join("master.wav").exists() && !root2.join("levels.jsonl.gz").exists());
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
/// An older engine let go of Sync when the tempo left the fader's range, also
/// between two recorded moves. Its recordings must go on doing so.
#[test]
fn only_an_older_recording_lets_go_of_sync_beyond_the_range() {
    let root = scratch("sync-range");
    let mut live = Live::default();
    let n = RATE as usize;
    for (i, bpm) in [174., 170., 128.].into_iter().enumerate() {
        let id = Id([i as u8 + 1; 32]);
        live.mix.clips[i] = Some(Arc::new(Clip::new(id, vec![[0.2; 2]; n * 5])));
        live.mix.board.decks[i] = Deck {
            id,
            length: n * 5,
            has_grid: Some(true),
            marks: Marks {
                bpm,
                ..Default::default()
            },
            playing: true,
            ..Default::default()
        };
    }
    // The master ends after one second. Deck 2 follows it unheard, so the
    // audible deck 3 takes over at 128 BPM.
    live.mix.board.tempo_master = Some(0);
    live.mix.board.decks[0].pos = (n * 4) as f64;
    live.mix.board.decks[1].sync = true;
    live.mix.board.decks[1].leader = 0;
    live.mix.board.decks[1].fader = 0.;
    live.recorder =
        Some(Recorder::start(root.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    let mut buf = [Output::default(); BLOCK];
    for _ in 0..2 * n / BLOCK {
        live.render(&mut buf);
    }
    live.recorder.take().unwrap().close().unwrap();
    let late = (n + n / 2) as u64;
    let bpm = || {
        let h = History::open(&root).unwrap();
        let board = h.inspect(late).sound;
        (h.info.version, board.bpm(1), board.audible_handoff_only)
    };
    assert_eq!(bpm(), (10, 128., false));
    let info = root.join("take.json");
    let mut fields: serde_json::Value = serde_json::from_slice(&fs::read(&info).unwrap()).unwrap();
    for (version, speed) in [(8, 128.), (7, 174.)] {
        fields["version"] = version.into();
        fs::write(&info, serde_json::to_vec(&fields).unwrap()).unwrap();
        assert_eq!(bpm(), (version, speed, true));
    }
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
    for start in (0..frames).step_by(64) {
        let n = 64.min(frames - start);
        let mut row = Row::start(&mix, n);
        row.levels.master = sample(start + n)[0];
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
    // Level rows join up to 50 ms, and a board that never changes is one screen.
    assert_eq!(history.rows.len(), frames.div_ceil(2400 / 64 * 64));
    assert_eq!(
        history.rows.iter().map(|r| r.n as usize).sum::<usize>(),
        frames
    );
    assert_eq!(history.screens.len(), 1);
    let mut wav = hound::WavReader::open(path.join("master.wav")).unwrap();
    let mut samples = wav.samples::<f32>();
    for i in 0..frames {
        for expected in sample(i) {
            assert_eq!(samples.next().unwrap().unwrap(), expected);
        }
    }
    assert!(samples.next().is_none());
    println!("Stalled writer retained all {frames} stereo frames and the short final block");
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
