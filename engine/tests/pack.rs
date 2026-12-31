//! Packing gives back every sample and row, and never costs a recording.
//! Generated audio only.
use selecta_engine::{
    take::{
        pack::{pack, unpacked},
        *,
    },
    *,
};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    },
};

struct Folder(PathBuf);
impl Folder {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("selecta-pack-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        Self(path)
    }
    fn names(&self) -> Vec<String> {
        let names = fs::read_dir(&self.0).unwrap();
        let mut names: Vec<_> = names
            .map(|f| f.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
/// Eleven seconds: a tone, a silent stretch and a quieter tone.
fn recorded(folder: &Folder, replay: bool) -> (Arc<Clip>, Info) {
    let wave = |i: u32| (i as f32 * 0.03).sin() * if i > 400_000 { 0.007 } else { 0.4 };
    let audio = (0..RATE * 11).map(|i| {
        let quiet = (150_000..300_000).contains(&i);
        [
            if quiet { 0. } else { wave(i) },
            if quiet { 0. } else { wave(i / 2) },
        ]
    });
    let clip = Arc::new(Clip::new(Id([7; 32]), audio.collect()));
    let mut live = Live::default();
    live.mix.clips[0] = Some(clip.clone());
    live.mix.board.decks[0] = Deck {
        id: clip.id,
        length: clip.data.len(),
        fader: 1.,
        rev: 1,
        playing: true,
        ..Default::default()
    };
    let rec = Recorder::start(folder.0.clone(), replay, true, Actor::Solo, &live.mix);
    live.recorder = Some(rec.unwrap());
    for _ in 0..1090 {
        live.render(&mut [Output::default(); BLOCK]);
    }
    let info = live.recorder.take().unwrap().close().unwrap();
    (clip, info)
}
/// As an older version left it: text, and a level row for every 96 frames.
fn age(folder: &Folder, version: u32) {
    for name in [
        "moves.jsonl",
        "levels.jsonl",
        "display.jsonl",
        "readers.jsonl",
    ] {
        let log = open_log(&folder.0, name, u64::MAX).unwrap();
        let mut text = std::io::read_to_string(log).unwrap();
        if name == "levels.jsonl" && version < 7 {
            let rows = text
                .lines()
                .map(|l| serde_json::from_str::<Row>(l).unwrap());
            let mut short = String::new();
            for row in rows {
                for from in (0..row.n).step_by(96) {
                    let mut part = row;
                    part.at += u64::from(from);
                    part.n = (row.n - from).min(96);
                    if row.play[0] {
                        part.pos[0] += f64::from(from);
                    }
                    short += &(serde_json::to_string(&part).unwrap() + "\n");
                }
            }
            text = short;
        }
        fs::write(folder.0.join(name), text).unwrap();
        fs::remove_file(folder.0.join(format!("{name}.gz"))).unwrap();
    }
    let path = folder.0.join("take.json");
    let mut info: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    info["version"] = version.into();
    fs::write(path, info.to_string()).unwrap();
}
fn mix(folder: &Path, info: &Info) -> excerpt::RecordingAudio {
    excerpt::RecordingAudio::from_path(&folder.join("master.wav"), info.frames).unwrap()
}
fn samples(folder: &Path, info: &Info) -> Vec<[u32; 2]> {
    let all = excerpt::Selection {
        start: 0,
        end: info.frames as u32,
        fade_in: 0,
        fade_out: 0,
        curve: excerpt::Curve::Linear,
    };
    let mut out = Vec::new();
    mix(folder, info)
        .read(all, 1., 0..all.end, &mut out)
        .unwrap();
    out.into_iter().map(|s| s.map(f32::to_bits)).collect()
}
fn view(folder: &Path) -> String {
    let h = History::open(folder).unwrap();
    let rows = (0..h.info.frames).step_by(4801).map(|t| h.inspect(t));
    serde_json::to_string(&(&h.events, &h.screens, &h.entries, rows.collect::<Vec<_>>())).unwrap()
}

#[test]
fn a_packed_recording_is_the_same_for_every_reader() {
    for version in [6, 9] {
        let folder = Folder::new(&format!("same-{version}"));
        let (clip, info) = recorded(&folder, true);
        age(&folder, version);
        let (before, sound) = (view(&folder.0), samples(&folder.0, &info));
        let end = info.frames as u32;
        let picture = mix(&folder.0, &info).wave(0, end).unwrap();
        let part = mix(&folder.0, &info).wave(5_000, 200_000).unwrap();
        let bytes = unpacked(&folder.0).unwrap();
        // Someone listens while it is packed.
        let history = || Arc::new(History::open(&folder.0).unwrap());
        let mut listener = Player::recorded(history(), &folder.0.join("master.wav"), 0).unwrap();
        listener.playing = true;

        pack(&folder.0, &|| true).unwrap();
        assert_eq!(unpacked(&folder.0), None);
        assert_eq!(
            folder.names(),
            [
                "display.jsonl.gz",
                "levels.jsonl.gz",
                "master.exact",
                "master.flac",
                "moves.jsonl.gz",
                "readers.jsonl.gz",
                "take.json",
                "writer.json",
            ]
        );
        let sizes = fs::read_dir(&folder.0).unwrap();
        let after: u64 = sizes.map(|f| f.unwrap().metadata().unwrap().len()).sum();
        assert!(after < bytes, "{after} of {bytes}");

        assert!(before == view(&folder.0), "version {version}");
        assert!(sound == samples(&folder.0, &info));
        assert_eq!(mix(&folder.0, &info).wave(0, end).unwrap(), picture);
        assert_eq!(mix(&folder.0, &info).wave(5_000, 200_000).unwrap(), part);
        // Where a seek lands, and across blocks.
        let first = Player::listen_first(&folder.0, Some(123_457)).unwrap();
        for mut p in [first, listener] {
            p.playing = true;
            let mut block = [Output::default(); 1111];
            while p.cursor < 330_000 {
                let at = p.cursor as usize;
                p.render(&mut block);
                assert!(p.playback_issue().is_none());
                let n = p.cursor as usize - at;
                let heard = block[..n].iter().map(|o| o.master.map(f32::to_bits));
                assert!(heard.eq(sound[at..at + n].iter().copied()), "{at}");
                if n == 0 {
                    std::thread::yield_now();
                }
            }
        }
        // Rebuilt from the tracks it still ends where it did.
        let mut again = Player::new(history(), HashMap::from([(clip.id, clip)]));
        again.seek(info.frames - 7);
        assert_eq!(again.cursor, info.frames - 7);
        // FLAC for any other program: the same sound to 24 bits.
        let wav = folder.0.join("out.wav");
        mix(&folder.0, &info).save_wav(&wav).unwrap();
        let saved = hound::WavReader::open(&wav).unwrap().into_samples::<f32>();
        assert!(
            saved
                .map(|s| s.unwrap().to_bits())
                .eq(sound.into_iter().flatten())
        );
    }
}

#[test]
fn a_flac_of_the_mix_opens_like_any_track() {
    let folder = Folder::new("track");
    let (_, info) = recorded(&folder, false);
    let sound = samples(&folder.0, &info);
    pack(&folder.0, &|| true).unwrap();
    assert_eq!(
        folder.names(),
        [
            "master-tracks.json",
            "master.exact",
            "master.flac",
            "take.json"
        ]
    );
    let bytes = fs::read(folder.0.join("master.flac")).unwrap();
    let entry = scan_bytes(Path::new("master.flac"), bytes.clone()).unwrap();
    let clip = decode_bytes(&entry, bytes, &|| true).unwrap();
    assert_eq!(clip.data.len(), sound.len());
    for (a, b) in clip.data.iter().flatten().zip(sound.iter().flatten()) {
        assert!((a - f32::from_bits(*b)).abs() < 2f32.powi(-22));
    }
}

#[test]
fn stopping_anywhere_leaves_a_whole_recording() {
    let folder = Folder::new("stop");
    let (_, info) = recorded(&folder, true);
    age(&folder, 6);
    let (before, sound) = (view(&folder.0), samples(&folder.0, &info));
    // A little further every time, as if Selecta closed there.
    let mut turns = 0;
    for allowed in std::iter::successors(Some(0), |n| Some(n * 3 / 2 + 1)) {
        let asked = AtomicU32::new(0);
        let result = pack(&folder.0, &|| {
            asked.fetch_add(1, Ordering::Relaxed) < allowed
        });
        turns += 1;
        assert!(before == view(&folder.0) && sound == samples(&folder.0, &info));
        assert!(!folder.names().iter().any(|n| n.ends_with(".tmp")));
        if result.is_ok() {
            break;
        }
    }
    assert!(turns > 8 && unpacked(&folder.0).is_none());
}

/// Put a file back that packing removed, as if it ended right before that.
#[test]
fn what_a_crash_left_is_compared_again_or_cleared() {
    let folder = Folder::new("crash");
    let (_, info) = recorded(&folder, true);
    age(&folder, 9);
    let keep: HashMap<_, _> = ["master.wav", "moves.jsonl"]
        .map(|n| (n, fs::read(folder.0.join(n)).unwrap()))
        .into();
    let sound = samples(&folder.0, &info);
    pack(&folder.0, &|| true).unwrap();
    let names = folder.names();
    let restore = || {
        for (name, bytes) in &keep {
            fs::write(folder.0.join(name), bytes).unwrap();
        }
    };
    restore();
    pack(&folder.0, &|| true).unwrap();
    assert_eq!(folder.names(), names);
    // The end of the last step: a second WAV file was still there.
    fs::write(folder.0.join("master-2.wav"), b"RIFF").unwrap();
    assert!(unpacked(&folder.0).is_some());
    pack(&folder.0, &|| true).unwrap();
    assert_eq!(folder.names(), names);
    // A damaged copy never replaces the original.
    for name in ["master.flac", "moves.jsonl.gz"] {
        restore();
        let path = folder.0.join(name);
        let good = fs::read(&path).unwrap();
        let mut bad = good.clone();
        let middle = bad.len() / 2;
        bad[middle] ^= 4;
        fs::write(&path, bad).unwrap();
        assert!(pack(&folder.0, &|| true).is_err());
        fs::write(&path, good).unwrap();
    }
    assert!(folder.0.join("master.wav").is_file());
    pack(&folder.0, &|| true).unwrap();
    assert!(sound == samples(&folder.0, &info));
}

#[test]
fn nothing_is_removed_when_the_copy_cannot_be_written_or_the_original_is_short() {
    let folder = Folder::new("full");
    let (_, info) = recorded(&folder, true);
    age(&folder, 9);
    let names = folder.names();
    // As on a full drive: the files can't be made.
    for name in ["moves.jsonl.tmp", "master.exact.tmp"] {
        fs::create_dir(folder.0.join(name)).unwrap();
        assert!(pack(&folder.0, &|| true).is_err());
        fs::remove_dir(folder.0.join(name)).unwrap();
        assert!(folder.0.join("master.wav").is_file());
        assert!(History::open(&folder.0).unwrap().has_timeline());
    }
    assert!(names.contains(&"master.wav".into()));
    // Part of the mix is gone. Silence must not take its place for good.
    let wav = folder.0.join("master.wav");
    let whole = samples(&folder.0, &info);
    let mut longer = info.clone();
    longer.frames += 4_800;
    fs::write(
        folder.0.join("take.json"),
        serde_json::to_vec(&longer).unwrap(),
    )
    .unwrap();
    assert!(pack(&folder.0, &|| true).is_err());
    assert!(wav.is_file() && whole == samples(&folder.0, &info));
    // One that never finished isn't touched.
    fs::rename(folder.0.join("take.json"), folder.0.join("checkpoint.json")).unwrap();
    assert_eq!(unpacked(&folder.0), None);
}
