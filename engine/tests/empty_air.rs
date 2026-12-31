//! A recording never pays for empty air, and never loses a sound to that.
//! Generated audio only.
use selecta_engine::{take::*, *};
use std::{
    collections::HashMap,
    fs,
    io::{Seek, SeekFrom, Write},
    path::PathBuf,
    sync::Arc,
};

const SECOND: u64 = RATE as u64;
const MINUTE: u64 = 60 * SECOND;

struct Folder(PathBuf);
impl Folder {
    fn new(name: &str) -> Self {
        Self(std::env::temp_dir().join(format!("selecta-air-{name}-{}", std::process::id())))
    }
    fn wav(&self) -> Vec<Stereo> {
        let mut wav = hound::WavReader::open(self.0.join("master.wav")).unwrap();
        let flat: Vec<f32> = wav.samples().map(Result::unwrap).collect();
        flat.chunks(2).map(|s| [s[0], s[1]]).collect()
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn tone(id: u8, gain: f32, seconds: u64) -> Arc<Clip> {
    let at = |i: u64| (i as f32 * 220. * std::f32::consts::TAU / RATE as f32).cos() * gain;
    let audio = (0..seconds * SECOND).map(|i| [at(i % SECOND); 2]).collect();
    Arc::new(Clip::new(Id([id; 32]), audio))
}
fn load(live: &mut Live, i: usize, clip: Arc<Clip>) {
    live.mix.board.decks[i] = Deck {
        id: clip.id,
        length: clip.data.len(),
        fader: 1.,
        rev: 1,
        ..Default::default()
    };
    live.mix.clips[i] = Some(clip);
}
fn desk(clip: Arc<Clip>) -> Live {
    let mut live = Live::default();
    live.mix.board.output.rider = false;
    load(&mut live, 0, clip);
    live
}
fn arm(live: &mut Live, folder: &Folder, replay: bool) {
    let rec = Recorder::prepare_session(folder.0.clone(), replay, true, Actor::Solo, true).unwrap();
    live.armed = Some(rec);
}
/// The recorder gets this move at the current frame, as from the desk.
fn set(live: &mut Live, op: Op, side: usize, edit: impl Fn(&mut Board)) {
    let mut board = live.mix.board;
    edit(&mut board);
    live.mix
        .queue(Prepared {
            event: Event {
                at: live.mix.frame,
                seq: live.mix.seq + 1,
                who: Actor::System,
                // A plain board change, for the test's own edits.
                change: Change::new(side, op, 0.),
                board,
            },
            clips: live.mix.clips.clone(),
        })
        .unwrap();
}
fn play(live: &mut Live, i: usize, on: bool) {
    set(live, Op::Resume, i, |b| b.decks[i].playing = on);
}
fn run(live: &mut Live, frames: u64) -> Vec<Stereo> {
    let mut heard = Vec::with_capacity(frames as usize);
    let mut out = [Output::default(); BLOCK];
    let mut left = frames;
    while left > 0 {
        let n = left.min(BLOCK as u64) as usize;
        live.render(&mut out[..n]);
        heard.extend(out[..n].iter().map(|x| x.master));
        left -= n as u64;
        while live
            .recorder
            .as_ref()
            .is_some_and(|r| r.backlog() > 4 * SECOND)
        {
            std::thread::yield_now();
        }
    }
    heard
}
// A continuous take and a resumed one use the same reference samples.
fn replay_errors(player: &mut Player, heard: &[Stereo]) -> impl Iterator<Item = f32> {
    player.playing = true;
    let mut out = vec![Output::default(); heard.len()];
    player.render(&mut out);
    out.into_iter()
        .zip(heard)
        .map(|(x, y)| (x.master[0] - y[0]).abs())
}
fn over(live: &Live) -> bool {
    live.recorder.as_ref().unwrap().over()
}
fn close(live: &mut Live) -> Info {
    live.recorder.take().unwrap().close().unwrap()
}
fn peak(samples: &[Stereo]) -> f32 {
    samples.iter().flatten().fold(0., |p, x| p.max(x.abs()))
}
fn size(folder: &Folder, name: &str) -> u64 {
    fs::metadata(folder.0.join(name)).unwrap().len()
}

/// Left recording overnight: sound, then over twelve hours of nothing.
#[test]
fn twelve_silent_hours_started_by_hand_cost_a_few_kilobytes() {
    let folder = Folder::new("night");
    let mut live = desk(tone(1, 0.3, 4));
    live.recorder =
        Some(Recorder::start(folder.0.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    play(&mut live, 0, true);
    run(&mut live, 3 * SECOND);
    play(&mut live, 0, false);
    run(&mut live, SECOND);
    // The mixer would take minutes for this. Hand over the silence itself.
    let mut rec = live.recorder.take().unwrap();
    let silence = [Output::default(); BLOCK];
    let frames = 12 * 60 * MINUTE;
    let before = size(&folder, "levels.jsonl.gz");
    for _ in 0..frames / BLOCK as u64 {
        rec.block(Row::start(&live.mix, BLOCK), &silence);
        live.mix.frame += BLOCK as u64;
        while rec.backlog() > 8 * SECOND {
            std::thread::yield_now();
        }
    }
    assert!(!rec.over(), "a recording started by hand never ends itself");
    live.recorder = Some(rec);
    run(&mut live, SECOND);
    let info = close(&mut live);
    assert_eq!(info.frames, 5 * SECOND + frames);
    let bytes: u64 = fs::read_dir(&folder.0)
        .unwrap()
        .map(|f| f.unwrap().metadata().unwrap().len())
        .sum();
    println!(
        "12 h of silence: {} bytes in all, {before} before it",
        bytes
    );
    assert!(bytes < 200_000, "{bytes}");
    let history = Arc::new(History::open(&folder.0).unwrap());
    // A seek deep into the silence renders none of the hours before it.
    let clip = live.mix.clips[0].clone().unwrap();
    let mut player = Player::new(history, HashMap::from([(clip.id, clip)]));
    let now = std::time::Instant::now();
    player.seek(frames - 7);
    assert_eq!(player.cursor, frames - 7);
    assert!(now.elapsed().as_millis() < 500, "{:?}", now.elapsed());
}

#[test]
fn a_forgotten_automatic_take_ends_and_keeps_ten_seconds_of_silence() {
    let folder = Folder::new("forgotten");
    let mut live = desk(tone(2, 0.3, 30));
    arm(&mut live, &folder, true);
    run(&mut live, SECOND);
    assert!(live.recorder.is_none());
    play(&mut live, 0, true);
    let heard = run(&mut live, 5 * SECOND);
    play(&mut live, 0, false);
    // A break of nearly five minutes stays in the take.
    run(&mut live, 5 * MINUTE - SECOND);
    assert!(!over(&live));
    run(&mut live, 2 * SECOND);
    assert!(over(&live));
    let info = close(&mut live);
    let wav = folder.wav();
    assert!(
        info.frames.abs_diff(15 * SECOND) <= BLOCK as u64,
        "{info:?}"
    );
    assert_eq!(wav.len() as u64, info.frames);
    assert!(wav[..heard.len()] == heard[..]);
    assert_eq!(History::open(&folder.0).unwrap().info.frames, info.frames);

    // The next one starts with the next sound, from its first sample.
    let folder = Folder::new("next");
    arm(&mut live, &folder, true);
    run(&mut live, SECOND);
    play(&mut live, 0, true);
    let heard = run(&mut live, 2 * SECOND);
    assert!(peak(&heard[..64]) > 0.01);
    close(&mut live);
    assert!(folder.wav() == heard);
}

#[test]
fn a_three_minute_break_and_restarted_decks_are_one_exact_take() {
    let folder = Folder::new("break");
    let mut live = desk(tone(3, 0.3, 30));
    load(&mut live, 1, tone(4, 0.2, 30));
    arm(&mut live, &folder, true);
    play(&mut live, 0, true);
    let mut heard = run(&mut live, 3 * SECOND);
    play(&mut live, 0, false);
    heard.extend(run(&mut live, 3 * MINUTE));
    for i in [1, 0, 1, 0] {
        play(&mut live, i, true);
        heard.extend(run(&mut live, SECOND));
        play(&mut live, i, false);
        heard.extend(run(&mut live, 20 * SECOND + 7));
    }
    play(&mut live, 0, true);
    heard.extend(run(&mut live, SECOND));
    assert!(!over(&live));
    let clips: HashMap<_, _> = live
        .mix
        .clips
        .iter()
        .flatten()
        .map(|c| (c.id, c.clone()))
        .collect();
    assert_eq!(close(&mut live).frames, heard.len() as u64);
    assert!(folder.wav() == heard, "the WAV is what was heard");

    // Replay across the break, and from a point after it.
    let history = Arc::new(History::open(&folder.0).unwrap());
    let mut player = Player::new(history, clips);
    let error = replay_errors(&mut player, &heard).fold(0f32, f32::max);
    assert!(error < 1e-6, "{error}");
    let at = heard.len() - SECOND as usize / 2;
    player.seek(at as u64);
    player.playing = true;
    let mut out = [Output::default(); BLOCK];
    player.render(&mut out);
    assert!(peak(&out.map(|x| x.master)) > 0.1);
}

#[test]
fn quiet_music_is_never_cut() {
    // An intro at -60 dB, from the first sample, for longer than the limit.
    let folder = Folder::new("intro");
    let mut live = desk(tone(5, 0.001, 330));
    arm(&mut live, &folder, false);
    play(&mut live, 0, true);
    let heard = run(&mut live, 5 * MINUTE + 20 * SECOND);
    assert!(peak(&heard) < 0.0011 && peak(&heard[..64]) > 0.0002);
    assert!(!over(&live));
    assert_eq!(close(&mut live).frames, heard.len() as u64);
    assert!(folder.wav() == heard);
    // A deck started with its fader down: the take begins as the fader opens.
    let folder = Folder::new("fade");
    let mut live = desk(tone(6, 0.5, 30));
    live.mix.board.decks[0].fader = 0.;
    arm(&mut live, &folder, false);
    play(&mut live, 0, true);
    run(&mut live, 3 * SECOND);
    assert!(live.recorder.is_none(), "nobody can hear it yet");
    set(&mut live, Op::Resume, 0, |b| b.decks[0].fader = 0.001);
    let heard = run(&mut live, SECOND);
    close(&mut live);
    assert!(peak(&heard[..64]) > 0. && folder.wav() == heard);
}

#[test]
fn a_silent_deck_left_running_ends_after_half_an_hour() {
    let folder = Folder::new("loop");
    let mut live = desk(tone(7, 0.3, 5));
    // A silent loop: the fader comes down and the deck plays on.
    arm(&mut live, &folder, false);
    play(&mut live, 0, true);
    run(&mut live, 2 * SECOND);
    let d = &mut live.mix.board.decks[0];
    (d.fader, d.loop_in, d.loop_out) = (0., 48_000., 96_000.);
    let last = live.recorder.as_ref().unwrap().accepted_frames();
    run(&mut live, 29 * MINUTE);
    assert!(!over(&live));
    run(&mut live, MINUTE + SECOND);
    assert!(over(&live));
    let info = close(&mut live);
    assert!(
        info.frames.abs_diff(last + 10 * SECOND) < SECOND,
        "{info:?}"
    );
}

#[test]
fn a_microphone_alone_starts_a_take_and_keeps_it_open() {
    let folder = Folder::new("mic");
    let mut live = Live::default();
    arm(&mut live, &folder, false);
    let voice: Vec<_> = (0..BLOCK)
        .map(|i| ExternalFrame {
            mic: [(i as f32 * 0.05).sin() * 0.2; 2],
            ..Default::default()
        })
        .collect();
    let quiet = [ExternalFrame::default(); BLOCK];
    let controls = LocalControls {
        mic: 1,
        ..Default::default()
    };
    let talk = |live: &mut Live, frames: &[ExternalFrame], seconds: u64| {
        let mut heard = vec![];
        for _ in 0..seconds * SECOND / BLOCK as u64 {
            let mut out = [Output::default(); BLOCK];
            let feed = LineFeed {
                controls,
                mic: true,
                frames,
                ..Default::default()
            };
            live.render_local(&mut out, feed);
            heard.extend(out.map(|x| x.master));
            while live
                .recorder
                .as_ref()
                .is_some_and(|r| r.backlog() > 4 * SECOND)
            {
                std::thread::yield_now();
            }
        }
        heard
    };
    talk(&mut live, &quiet, 5);
    assert!(live.recorder.is_none(), "an open mic with no sound");
    let heard = talk(&mut live, &voice, 2);
    assert!(live.recorder.is_some());
    // Six quiet minutes between two announcements, with the mic open.
    talk(&mut live, &quiet, 6 * 60);
    assert!(!over(&live));
    talk(&mut live, &voice, 1);
    let info = close(&mut live);
    // At most the block that woke it up is missing.
    let whole = (2 + 6 * 60 + 1) * SECOND;
    assert_eq!(info.frames, whole - BLOCK as u64);
    assert!(folder.wav()[..heard.len() - BLOCK] == heard[BLOCK..]);
}

#[test]
fn a_silent_stub_is_not_kept_but_a_sound_or_a_flag_is() {
    for (gain, flag, kept) in [(0., false, false), (0., true, true), (0.1, false, true)] {
        let folder = Folder::new(&format!("stub-{gain}-{flag}"));
        let mut live = desk(tone(8, gain, 5));
        arm(&mut live, &folder, true);
        play(&mut live, 0, true);
        run(&mut live, 3 * SECOND);
        if flag {
            assert_eq!(live.recorder.as_mut().unwrap().flag(), 3 * SECOND);
        }
        assert_eq!(close(&mut live).frames > 0, kept);
        assert_eq!(folder.0.exists(), kept);
    }
}

/// The room link drops 26 times. Each time the mixer is replaced by one that
/// is already further on.
#[test]
fn twenty_six_dropouts_are_one_take_on_the_rooms_clock() {
    let folder = Folder::new("drops");
    let clip = tone(9, 0.3, 120);
    let mut live = desk(clip.clone());
    live.mix.frame = 1_000_000;
    arm(&mut live, &folder, true);
    play(&mut live, 0, true);
    let mut heard = run(&mut live, SECOND);
    let origin = live.recorder.as_ref().unwrap().origin;
    for i in 0..26u64 {
        let gap = SECOND / 2 + i * 977;
        let mut away = desk(clip.clone());
        away.mix.board = live.mix.board;
        away.mix.seq = live.mix.seq + i % 2;
        away.mix.frame = live.mix.frame + gap;
        away.mix.board.advance(gap);
        let old = std::mem::replace(&mut live.mix, away.mix);
        assert!(live.recorder.as_mut().unwrap().resume(&old, &live.mix));
        heard.extend(vec![[0.; 2]; gap as usize]);
        heard.extend(run(&mut live, SECOND));
    }
    let info = close(&mut live);
    assert_eq!(info.frames, live.mix.frame - origin);
    assert_eq!(info.frames, heard.len() as u64);
    assert!(folder.wav() == heard);
    let history = Arc::new(History::open(&folder.0).unwrap());
    assert_eq!(history.entries.len(), 27);
    let mut player = Player::new(history, HashMap::from([(clip.id, clip)]));
    let wrong = replay_errors(&mut player, &heard)
        .filter(|&e| e > 1e-3)
        .count();
    assert!(wrong < 27 * 480, "{wrong} frames differ around the drops");
}

/// The room is ahead with the voice too. A quick return gets the end of it
/// again, and the time away is as silent in the replay as in the WAV.
#[test]
fn a_dropout_while_someone_speaks_keeps_the_take() {
    let folder = Folder::new("spoken");
    let mut live = desk(tone(14, 0., 5));
    arm(&mut live, &folder, true);
    live.recorder = live.armed.take();
    let who = Actor::Dj(1);
    live.mix.board.mic = Some(OnAir { who, mode: 1 });
    live.recorder.as_mut().unwrap().attach(&live.mix);
    let piece = |i: u64| Spoken::new(i * 960, &[6000; 960], &mut Coder::default());
    (0..60).for_each(|i| live.hear(piece(i)));
    let mut heard = run(&mut live, SECOND);
    let mut away = desk(tone(14, 0., 5));
    away.mix.board = live.mix.board;
    away.mix.seq = live.mix.seq;
    away.mix.frame = SECOND + 4800;
    (55..110).for_each(|i| away.mix.hear(piece(i)));
    let old = std::mem::replace(&mut live.mix, away.mix);
    assert!(live.recorder.as_mut().unwrap().resume(&old, &live.mix));
    heard.extend(vec![[0.; 2]; 4800]);
    heard.extend(run(&mut live, SECOND));
    close(&mut live);
    assert!(folder.wav() == heard && peak(&heard) > 0.1);
    let history = Arc::new(History::open(&folder.0).unwrap());
    let clip = tone(14, 0., 5);
    let mut player = Player::new(history, HashMap::from([(clip.id, clip)]));
    let wrong = replay_errors(&mut player, &heard)
        .filter(|&e| e > 1e-3)
        .count();
    assert!(wrong < 2 * 480, "{wrong} frames differ around the drop");
}

/// The room turned this DJ's mic off. Their own switch may still be up.
#[test]
fn a_mic_the_room_turned_off_does_not_keep_a_recording_open() {
    let folder = Folder::new("switch");
    let mut live = desk(tone(15, 0.3, 5));
    arm(&mut live, &folder, true);
    play(&mut live, 0, true);
    run(&mut live, SECOND);
    play(&mut live, 0, false);
    live.mix.lockstep = true;
    let mut input = LineFeed {
        mic: true,
        ..Default::default()
    };
    input.controls.mic = 1;
    let mut out = [Output::default(); BLOCK];
    for _ in 0..6 * MINUTE / BLOCK as u64 {
        live.render_local(&mut out, input);
        while live.recorder.as_ref().unwrap().backlog() > 4 * SECOND {
            std::thread::yield_now();
        }
    }
    assert!(over(&live));
    close(&mut live);
}

#[test]
fn a_room_clock_that_went_back_ends_the_take() {
    let folder = Folder::new("behind");
    let mut live = desk(tone(10, 0.3, 5));
    live.mix.frame = 1_000_000;
    arm(&mut live, &folder, true);
    play(&mut live, 0, true);
    run(&mut live, SECOND);
    let old = std::mem::replace(&mut live.mix, desk(tone(10, 0.3, 5)).mix);
    assert!(!live.recorder.as_mut().unwrap().resume(&old, &live.mix));
    assert_eq!(close(&mut live).frames, SECOND);
    History::open(&folder.0).unwrap();
}

/// A room whose clock started over can still be ahead of the recording.
#[test]
fn a_room_whose_moves_started_over_ends_the_take() {
    let folder = Folder::new("moves");
    let mut live = desk(tone(10, 0.3, 5));
    arm(&mut live, &folder, true);
    play(&mut live, 0, true);
    run(&mut live, SECOND);
    let mut new = desk(tone(10, 0.3, 5)).mix;
    new.frame = live.mix.frame + MINUTE;
    assert!(new.seq < live.mix.seq);
    let old = std::mem::replace(&mut live.mix, new);
    if live.recorder.as_mut().unwrap().resume(&old, &live.mix) {
        run(&mut live, SECOND);
    }
    let info = close(&mut live);
    History::open(&folder.0).unwrap();
    assert_eq!(info.frames, SECOND);
}

/// Forty minutes without the room, while its music goes on.
#[test]
fn a_long_dropout_does_not_end_an_automatic_take() {
    let folder = Folder::new("away");
    let clip = tone(13, 0.3, 10);
    let mut live = desk(clip.clone());
    arm(&mut live, &folder, true);
    play(&mut live, 0, true);
    run(&mut live, SECOND);
    live.clock = Some(RoomClock::default());
    let gap = 40 * MINUTE;
    for _ in 0..gap / BLOCK as u64 {
        live.render(&mut [Output::default(); BLOCK]);
    }
    assert!(!over(&live), "the music never stopped");
    live.clock = None;
    let mut away = desk(clip);
    away.mix.board.decks[0].playing = true;
    away.mix.seq = live.mix.seq;
    away.mix.frame = live.mix.frame + gap;
    let old = std::mem::replace(&mut live.mix, away.mix);
    assert!(live.recorder.as_mut().unwrap().resume(&old, &live.mix));
    assert!(!over(&live));
    run(&mut live, SECOND);
    assert_eq!(close(&mut live).frames, gap + 2 * SECOND);
    History::open(&folder.0).unwrap();
}

/// Silent files of a long take were deleted by hand.
#[test]
fn a_take_with_missing_wav_files_opens_and_plays_what_is_there() {
    let folder = Folder::new("pieces");
    fs::create_dir_all(&folder.0).unwrap();
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let write = |name: &str, value: f32, n: usize| {
        let mut w = hound::WavWriter::create(folder.0.join(name), spec).unwrap();
        for _ in 0..n * 2 {
            w.write_sample(value).unwrap();
        }
        w.finalize().unwrap();
    };
    // As many frames as need five files. Only the first and fourth are left.
    let full = (u64::from(u32::MAX) - 4096) / 8;
    let frames = full * 4 + 1000;
    write("master.wav", 0.5, 1000);
    let open = || excerpt::RecordingAudio::from_path(&folder.0.join("master.wav"), frames).unwrap();
    let mut audio = open();
    assert_eq!(u64::from(audio.frames()), frames);
    let copy = folder.0.join("copy.wav");
    audio.write_master(990, 1010, &copy).unwrap();
    let mut wav = hound::WavReader::open(&copy).unwrap();
    let got: Vec<f32> = wav.samples().map(Result::unwrap).collect();
    assert_eq!(got, [[0.5; 20], [0.; 20]].concat());
    drop((audio, wav));
    fs::remove_file(&copy).unwrap();
    audio = open();
    audio
        .write_master(full as u32 * 3, full as u32 * 3 + 10, &copy)
        .unwrap();
    fs::remove_file(&copy).unwrap();
    // One file missing from the middle is known to the sample.
    write("master-3.wav", 0.25, 100);
    let mut first = fs::OpenOptions::new()
        .write(true)
        .open(folder.0.join("master.wav"))
        .unwrap();
    // The header alone says how long a full file is.
    first.seek(SeekFrom::Start(64)).unwrap();
    first.write_all(&(full as u32 * 8).to_le_bytes()).unwrap();
    let frames = full * 2 + 100;
    let mut audio =
        excerpt::RecordingAudio::from_path(&folder.0.join("master.wav"), frames).unwrap();
    let at = (frames - 100) as u32;
    audio.write_master(at - 1, at + 1, &copy).unwrap();
    let mut wav = hound::WavReader::open(&copy).unwrap();
    let got: Vec<f32> = wav.samples().map(Result::unwrap).collect();
    assert_eq!(got, [0., 0., 0.25, 0.25]);
}

/// A take from version 6: a row for every block, no matter what, and a
/// screen for every paint.
#[test]
fn a_version_6_take_opens_the_same_as_before() {
    let folder = Folder::new("old");
    fs::create_dir_all(&folder.0).unwrap();
    let clip = tone(11, 0.3, 30);
    let mut live = desk(clip.clone());
    let lines = |name: &str, rows: Vec<String>| {
        fs::write(folder.0.join(name), rows.join("\n") + "\n").unwrap();
    };
    let event = |live: &Live, op| Event {
        at: live.mix.frame,
        seq: live.mix.seq,
        who: Actor::Solo,
        change: Change::new(0, op, 0.),
        board: live.mix.board,
    };
    let mut events = vec![serde_json::to_string(&event(&live, Op::Resume)).unwrap()];
    let (mut rows, mut heard, mut screens) = (vec![], vec![], vec![]);
    for i in 0..6000 {
        if [1000, 2000, 4000].contains(&i) {
            live.mix.seq += 1;
            live.mix.board.decks[0].playing = i != 2000;
            events.push(serde_json::to_string(&event(&live, Op::Play)).unwrap());
        }
        let mut out = [Output::default(); 96];
        let mut row = Row::start(&live.mix, 96);
        row.levels = live.mix.render(&mut out);
        rows.push(serde_json::to_string(&row).unwrap());
        heard.extend(out.map(|x| x.master));
        if i % 25 == 0 {
            screens.push(
                serde_json::to_string(&Screen {
                    at: row.at,
                    sampled: row.at,
                    board: live.mix.board,
                    phones: live.mix.phones,
                    levels: row.levels,
                })
                .unwrap(),
            );
        }
    }
    lines("moves.jsonl", events);
    lines("levels.jsonl", rows);
    lines("display.jsonl", screens);
    fs::write(
        folder.0.join("take.json"),
        r#"{"version":6,"frames":576000,"replay":true,"wav":false,"actor":"solo"}"#,
    )
    .unwrap();
    let history = Arc::new(History::open(&folder.0).unwrap());
    assert_eq!(history.screens.len(), 240);
    assert!(
        history.rows.len() < 200,
        "{} rows in memory",
        history.rows.len()
    );
    let spans: Vec<_> = history.entries.iter().map(|p| (p.start, p.end)).collect();
    assert_eq!(spans, [(96_000, 192_000), (384_000, 576_000)]);
    let mut player = Player::new(history, HashMap::from([(clip.id, clip)]));
    let error = replay_errors(&mut player, &heard).fold(0f32, f32::max);
    assert!(error < 1e-6, "{error}");
}

/// The process ends in the middle of a long silence.
#[test]
fn a_crash_in_the_silence_keeps_the_sound_and_the_clock() {
    const CHILD: &str = "SELECTA_TEST_SILENT_CRASH";
    if let Some(dir) = std::env::var_os(CHILD) {
        let mut live = desk(tone(12, 0.3, 30));
        let folder = Folder(dir.into());
        arm(&mut live, &folder, true);
        play(&mut live, 0, true);
        run(&mut live, 5 * SECOND);
        play(&mut live, 0, false);
        run(&mut live, 2 * MINUTE);
        let rec = live.recorder.as_mut().unwrap();
        rec.snapshot_wav().unwrap().recv().unwrap();
        std::process::exit(37);
    }
    let folder = Folder::new("crash");
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "a_crash_in_the_silence_keeps_the_sound_and_the_clock",
        ])
        .env(CHILD, &folder.0)
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(37));
    let history = History::open(&folder.0).unwrap();
    let frames = history.info.frames;
    assert!(frames >= 2 * MINUTE + 2 * SECOND, "{frames}");
    assert!(history.info.started.is_some());
    assert_eq!(folder.wav().len() as u64, 5 * SECOND);
    let mut audio =
        excerpt::RecordingAudio::from_path(&folder.0.join("master.wav"), frames).unwrap();
    assert_eq!(u64::from(audio.frames()), frames);
    let overview = audio.wave(0, frames as u32).unwrap();
    assert!(!overview.is_empty());
}

/// Every take in a folder still opens. Reads only.
/// `SELECTA_TAKES=<folder> cargo test --release --test empty_air saved -- --ignored --nocapture`
#[test]
#[ignore = "reads the recordings on this computer"]
fn every_saved_take_opens() {
    let folder = std::env::var_os("SELECTA_TAKES").expect("SELECTA_TAKES");
    let (mut opened, mut failed) = (0, 0);
    for take in fs::read_dir(folder).unwrap().flatten() {
        let root = take.path();
        let Ok(bytes) = fs::read(root.join("take.json")) else {
            continue;
        };
        let info: Info = serde_json::from_slice(&bytes).unwrap();
        let hours = info.frames as f64 / HZ / 3600.;
        let name = take.file_name().display().to_string();
        if info.wav {
            let audio = excerpt::RecordingAudio::from_path(&root.join("master.wav"), info.frames);
            assert_eq!(u64::from(audio.unwrap().frames()), info.frames, "{name}");
        }
        if !info.replay {
            continue;
        }
        let now = std::time::Instant::now();
        match History::open(&root) {
            Ok(h) => {
                opened += 1;
                let text = |r: &Row| serde_json::to_vec(r).unwrap().len() as u64 + 1;
                let after: u64 = h.rows.iter().map(text).sum();
                let mut levels = open_log(&root, "levels.jsonl", u64::MAX).unwrap();
                let before = std::io::copy(&mut levels, &mut std::io::sink()).unwrap();
                println!(
                    "{name} v{} {:.0} min, {} passages, levels {:.0} -> {:.0} MB/h, {:.1} s",
                    info.version,
                    hours * 60.,
                    h.entries.len(),
                    before as f64 / hours / 1e6,
                    after as f64 / hours / 1e6,
                    now.elapsed().as_secs_f64(),
                );
            }
            Err(e) => {
                failed += 1;
                println!("{name} v{}: {e}", info.version);
            }
        }
    }
    println!("{opened} opened, {failed} did not");
}
