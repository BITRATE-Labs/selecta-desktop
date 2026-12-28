//! A clip is heard by one DJ. Nothing that leaves this computer changes.
use crossbeam_channel::{Receiver, bounded};
use selecta_engine::{
    take::{excerpt::*, *},
    *,
};
use std::{fs, path::PathBuf, sync::Arc};

const CLIP: usize = 24_000;

struct Folder(PathBuf);
impl Folder {
    fn new(name: &str) -> Self {
        let name = format!("selecta-clip-{name}-{}", std::process::id());
        let root = std::env::temp_dir().join(name);
        fs::create_dir_all(&root).unwrap();
        Self(root)
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn wave(i: usize, hz: f32) -> f32 {
    (i as f32 * hz * std::f32::consts::TAU / RATE as f32).sin() * 0.4
}
fn clip_frame(i: usize) -> Stereo {
    [wave(i + 40, 330.), wave(i + 90, 500.)]
}
fn clip() -> Receiver<Stereo> {
    let (tx, rx) = bounded(CLIP);
    (0..CLIP).for_each(|i| tx.send(clip_frame(i)).unwrap());
    rx
}
fn playing() -> Live {
    let mut live = Live::default();
    live.mix.phones.level = 0.5;
    live.mix.phones.cue[0] = true;
    let audio = (0..4 * RATE as usize)
        .map(|i| [wave(i, 110.), wave(i, 90.)])
        .collect();
    let source = Arc::new(Clip::new(Id([7; 32]), audio));
    live.mix.board.decks[0] = Deck {
        id: source.id,
        length: source.data.len(),
        fader: 1.,
        rev: 1,
        playing: true,
        ..Default::default()
    };
    live.mix.clips[0] = Some(source);
    live
}
struct Heard {
    out: Vec<Output>,
    sent: Vec<Stereo>,
    wav: Vec<u8>,
    frame: u64,
    seq: u64,
}
/// Two seconds of a set, with the clip from frame 480 on if `phones` says where.
fn run(name: &str, phones: Option<bool>) -> Heard {
    let folder = Folder::new(name);
    let mut live = playing();
    let (tx, rx) = bounded(500);
    live.master_send = Some(MasterSend::new(tx, Default::default()));
    let take = folder.0.join("take");
    live.recorder =
        Some(Recorder::start(take.clone(), false, true, Actor::Solo, &live.mix).unwrap());
    let mut out = vec![Output::default(); 2 * RATE as usize];
    for (n, block) in out.chunks_mut(BLOCK).enumerate() {
        if n * BLOCK == 480
            && let Some(phones) = phones
        {
            live.clip.play(1, 0..CLIP as u32, clip(), phones);
        }
        live.render(block);
    }
    live.recorder.take().unwrap().close().unwrap();
    Heard {
        out,
        sent: rx.try_iter().flatten().collect(),
        wav: fs::read(take.join("master.wav")).unwrap(),
        frame: live.mix.frame,
        seq: live.mix.seq,
    }
}
fn steepest(values: impl Iterator<Item = f32> + Clone) -> f32 {
    let next = values.clone().skip(1);
    values
        .zip(next)
        .map(|(a, b)| (a - b).abs())
        .fold(0., f32::max)
}

fn expected_phones(dry: Stereo, frame: usize, phones: bool) -> Stereo {
    let first = 480;
    if !phones || !(first..first + CLIP).contains(&frame) {
        return dry;
    }
    let s = clip_frame(frame - first);
    [dry[0] + s[0] * 0.5, dry[1] + s[1] * 0.5]
}

#[test]
fn a_clip_changes_only_what_this_computer_plays() {
    let dry = run("dry", None);
    assert!(dry.sent.iter().any(|s| s[0].abs() > 0.1));
    for phones in [false, true] {
        let wet = run(if phones { "phones" } else { "speakers" }, Some(phones));
        assert_eq!(dry.sent, wet.sent, "OBS");
        assert!(dry.wav == wet.wav, "recording");
        assert_eq!((dry.frame, dry.seq), (wet.frame, wet.seq));
        assert_eq!(dry.out.len(), wet.out.len());
        for (i, (a, b)) in dry.out.iter().zip(&wet.out).enumerate() {
            assert_eq!((a.booth, a.a, a.sampler), (b.booth, b.a, b.sampler));
            assert_eq!(a.master, b.master, "{i}");
            assert_eq!(b.phones, expected_phones(a.phones, i, phones), "{i}");
        }
    }
}

#[test]
fn a_half_second_short_read_is_not_the_end_of_a_selection() {
    let mut player = ClipPlayer::default();
    let mut out = vec![Output::default(); CLIP];
    let half = CLIP as u32;
    player.play(1, 0..2 * half, clip(), false);
    player.mix(&mut out, 1.);
    assert_eq!(player.position(1), Some(half));
    player.mix(&mut out[..1], 1.);
    assert_eq!(player.position(1), None);
    player.cancel();
    assert!(
        player
            .interruption(1)
            .unwrap()
            .contains("could not be read")
    );
    // A retry can use the same open editor. It ends exactly on the last frame.
    player.play(1, 0..half, clip(), false);
    assert_eq!(player.interruption(1), None);
    player.mix(&mut out, 1.);
    player.mix(&mut out[..1], 1.);
    assert_eq!(player.position(1), None);
    assert_eq!(player.interruption(1), None);
}

#[test]
fn the_idle_monitor_stops_after_stop_an_error_and_a_window_that_is_gone() {
    for case in ["stop", "error", "gone"] {
        let mut live = Live::default();
        live.mix.board.master = 1.;
        let mut dry = Live::default();
        let (tx, rx) = bounded(30 * RATE as usize);
        let sent = if case == "gone" {
            25 * RATE as usize
        } else {
            CLIP
        };
        (0..sent).for_each(|i| tx.send(clip_frame(i)).unwrap());
        live.clip.play(9, 100..100 + 30 * RATE, rx, false);
        let mut heard = Vec::new();
        let mut render = |live: &mut Live, frames: usize| {
            let mut out = vec![Output::default(); frames];
            out.chunks_mut(BLOCK).for_each(|b| live.render(b));
            heard.extend(out.iter().map(|o| o.master[0]));
            out
        };
        render(&mut live, 14_400);
        assert!(live.clip.position(8).is_none());
        assert_eq!(live.clip.position(9), Some(100 + 14_400));
        let frames = match case {
            "stop" => {
                live.clip.stop(8);
                assert!(live.clip.position(9).is_some());
                live.clip.stop(9);
                BLOCK * 4
            }
            // The disk gave up: the rest of the sound never arrives.
            "error" => {
                drop(tx);
                CLIP
            }
            _ => 16 * RATE as usize,
        };
        let frames = frames.next_multiple_of(BLOCK);
        render(&mut live, frames);
        assert!(live.clip.position(9).is_none(), "{case}");
        assert_eq!(live.clip.interruption(8), None);
        let reason = live.clip.interruption(9);
        match case {
            "stop" => assert_eq!(reason, None),
            "gone" => assert!(reason.unwrap().contains("timed out")),
            _ => assert!(reason.unwrap().contains("could not be read")),
        }
        dry.render(&mut vec![Output::default(); 14_400 + frames]);
        let mut a = [Output::default(); BLOCK];
        let mut b = a;
        live.render(&mut a);
        dry.render(&mut b);
        assert_eq!(a.map(|o| o.master), b.map(|o| o.master), "{case}");
        if case == "stop" {
            assert!(steepest(heard.iter().copied()) < 0.03);
        }
    }
}

/// The room holds everybody's mix. The clip goes on.
#[test]
fn a_clip_plays_through_a_wait_for_the_room() {
    let mut live = playing();
    live.clock = Some(RoomClock::waiting());
    live.clip.play(1, 0..CLIP as u32, clip(), true);
    let mut out = vec![Output::default(); CLIP];
    out.chunks_mut(BLOCK).for_each(|b| live.render(b));
    assert_eq!(live.mix.frame, 0);
    for (i, f) in out.iter().enumerate() {
        assert_eq!(f.master, [0.; 2]);
        assert_eq!(f.phones, clip_frame(i).map(|x| x * 0.5));
    }
}

#[test]
fn a_clip_over_a_replay_never_interrupts_playback() {
    let folder = Folder::new("replay");
    let take = folder.0.join("take");
    let mut live = playing();
    live.recorder =
        Some(Recorder::start(take.clone(), true, false, Actor::Solo, &live.mix).unwrap());
    live.render(&mut vec![Output::default(); 2 * RATE as usize]);
    live.recorder.take().unwrap().close().unwrap();
    let source = live.mix.clips[0].clone().unwrap();
    let history = Arc::new(History::open(&take).unwrap());
    let [dry, blocked, wet] = [None, Some(false), Some(true)].map(|with| {
        let mut player = Player::new(history.clone(), [(source.id, source.clone())].into());
        player.playing = true;
        player.preview_phones = 0.375;
        if let Some(phones) = with {
            player.clip.play(1, 0..CLIP as u32, clip(), phones);
        }
        let mut out = vec![Output::default(); RATE as usize];
        out.chunks_mut(BLOCK).for_each(|b| player.render(b));
        out
    });
    assert!(dry.iter().any(|o| o.booth[0].abs() > 0.1));
    for (i, ((a, b), c)) in dry.iter().zip(&blocked).zip(&wet).enumerate() {
        assert_eq!((a.booth, a.master, a.phones), (b.booth, b.master, b.phones));
        assert_eq!((a.booth, a.master), (c.booth, c.master));
        assert_eq!(
            c.phones,
            if i < CLIP {
                clip_frame(i).map(|v| v * 0.375)
            } else {
                [0.; 2]
            }
        );
    }
    let mut player = Player::new(history, [(source.id, source)].into());
    player.playing = false;
    player.clip.play(1, 0..CLIP as u32, clip(), false);
    let mut block = [Output::default(); BLOCK];
    player.render(&mut block);
    assert_eq!(block[0].master, clip_frame(0));
    player.playing = true;
    player.render(&mut block);
    assert_eq!(player.clip.position(1), None);
    assert_eq!(block[0].master, dry[0].master);
}

#[test]
fn a_main_preview_is_solo_and_ends_on_the_first_unsafe_block() {
    let folder = Folder::new("solo");
    for fire in [
        "deck", "sampler", "record", "room", "master", "stream", "mic", "line", "tail",
    ] {
        let mut live = Live::default();
        live.mix.board.master = 0.75;
        live.clip.play(1, 0..CLIP as u32, clip(), false);
        let reader = live.clip.reader();
        let mut block = [Output::default(); BLOCK];
        live.render(&mut block);
        assert_eq!(reader.strong_count(), 1);
        for (i, f) in block.iter().enumerate() {
            assert_eq!(f.master, clip_frame(i).map(|x| x * 0.75));
            assert_eq!((f.phones, f.booth), ([0.; 2], [0.; 2]));
        }
        let mut input = LineFeed::default();
        let (tx, rx) = bounded(8);
        match fire {
            "deck" => live.mix.board.decks[0].playing = true,
            "sampler" => live.mix.board.sampler.mask = 1,
            "record" => {
                live.recorder = Some(
                    Recorder::start(folder.0.join("take"), false, true, Actor::Solo, &live.mix)
                        .unwrap(),
                )
            }
            "room" => live.clock = Some(RoomClock::waiting()),
            "master" => live.master_send = Some(MasterSend::new(tx, Default::default())),
            "stream" => live.stream_send = Some(Box::new(MasterSend::new(tx, Default::default()))),
            "mic" => {
                input.mic = true;
                input.controls.mic_cue = true;
            }
            "line" => input.channels[0] = true,
            "tail" => {
                live.clip.stop(1);
                live.clock = Some(RoomClock::waiting());
            }
            _ => unreachable!(),
        }
        live.render_local(&mut block, input);
        assert_eq!(reader.strong_count(), 0, "{fire}");
        assert_eq!(live.clip.position(1), None, "{fire}");
        assert!(block.iter().all(|f| f.master == [0.; 2]), "{fire}");
        assert!(rx.try_iter().flatten().all(|f| f == [0.; 2]));
        if let Some(recorder) = live.recorder.take() {
            recorder.close().unwrap();
        }
        live.clock = None;
        live.render(&mut block);
        assert!(block.iter().all(|f| f.master == [0.; 2]), "{fire} resumed");
    }
}

#[test]
fn what_is_heard_is_what_is_saved() {
    let folder = Folder::new("saved");
    let path = folder.0.join("master.wav");
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut writer = hound::WavWriter::create(&path, spec).unwrap();
    let frames = 5 * RATE;
    for i in 0..frames as usize {
        // Too loud in the third second only, and most of all in its fade.
        let gain = match i as u32 / RATE {
            2 => 3.,
            4 => 6.,
            _ => 1.,
        };
        writer.write_sample(wave(i, 220.) * gain).unwrap();
        writer.write_sample(wave(i, 300.)).unwrap();
    }
    writer.finalize().unwrap();
    let open = || RecordingAudio::from_path(&path, frames.into()).unwrap();
    for (start, end, fade_out) in [
        (1_000, RATE, 0),
        (30_000, 3 * RATE + 77, 20_000),
        (100, frames, RATE),
    ] {
        let sel = Selection {
            start,
            end,
            fade_in: 4_800,
            fade_out,
            curve: Curve::Smooth,
        };
        let mut audio = open();
        // Before and after the overview was read.
        let peak = audio.peak(sel).unwrap();
        audio.wave(0, frames).unwrap();
        assert_eq!(audio.peak(sel).unwrap(), peak);
        let name = folder.0.join("clip.wav");
        let db = audio
            .write(sel, &mut fs::File::create(&name).unwrap())
            .unwrap();
        assert_eq!(db, 20. * peak.log10());
        assert_eq!(peak > 1., end > RATE);
        let mut heard = Vec::new();
        for from in (start..end).step_by(12_000) {
            let part = from..end.min(from + 12_000);
            audio.read(sel, peak, part, &mut heard).unwrap();
        }
        let saved: Vec<i16> = hound::WavReader::open(&name)
            .unwrap()
            .into_samples()
            .map(Result::unwrap)
            .collect();
        let heard: Vec<i16> = heard
            .as_flattened()
            .iter()
            .map(|x| (x * 32767.).round() as i16)
            .collect();
        assert!(heard == saved, "{start}");
    }
}
