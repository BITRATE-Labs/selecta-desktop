//! Hand-built file fixtures. No external encoder or personal library required.
use anyhow::Result;
use selecta_engine::*;
use std::{
    fs,
    path::{Path, PathBuf},
};

// Run the patched decoder sample comparison in workspace tests.
#[path = "../../vendor/opus-decoder/src/celt/kiss_fft.rs"]
mod opus_transform;

#[test]
fn display_wave_keeps_short_hits_between_the_regular_swings() {
    let mut audio = vec![[0.; 2]; 48000];
    audio[1] = [1.; 2];
    audio[119] = [-1.; 2];
    let clip = Clip::new(Id::default(), audio);
    // Both hits fall outside the old 84-frame glimpse in this bin.
    assert_eq!(clip.swings[0], [128, 128]);
    let original = clip.wave();
    let display = clip.display_wave();
    assert_eq!(&display[..4], b"SWV\x01");
    assert_eq!(
        u32::from_le_bytes(display[4..8].try_into().unwrap()) as usize,
        clip.peaks.len()
    );
    assert_eq!(display[8..8 + original.len()], original);
    let detail = &display[8 + original.len()..];
    assert!(detail.len() <= 512000 * 2);
    assert_eq!(&detail[..2], &[255, 128]);
    assert!(detail[2..10].contains(&1));
    assert_eq!(clip.wave(), original);
}

fn chunk(buf: &mut Vec<u8>, name: &[u8; 4], data: &[u8]) {
    buf.extend(name);
    buf.extend((data.len() as u32).to_be_bytes());
    buf.extend(data);
    if data.len() % 2 == 1 {
        buf.push(0)
    }
}
fn tags() -> Vec<u8> {
    let mut fields = Vec::new();
    for (name, text) in [
        (b"TIT2", "After the break"),
        (b"TPE1", "Test Press"),
        (b"TBPM", "174"),
        (b"TKEY", "Gm"),
        (b"TDRL", "2026-12-07"),
    ] {
        fields.extend(name);
        fields.extend((text.len() as u32 + 1).to_be_bytes());
        fields.extend([0, 0, 0]);
        fields.extend(text.as_bytes());
    }
    assert!(fields.len() < 128);
    let mut tag = b"ID3\x03\0\0\0\0\0".to_vec();
    tag.push(fields.len() as u8);
    tag.extend(fields);
    tag
}
fn aiff(bits: u16, count: u32, declared: u32) -> Vec<u8> {
    let mut form = if bits == 32 {
        let mut c = b"AIFC".to_vec();
        chunk(&mut c, b"FVER", &0xa2805140u32.to_be_bytes());
        c
    } else {
        b"AIFF".to_vec()
    };
    let mut comm = 2u16.to_be_bytes().to_vec();
    comm.extend(declared.to_be_bytes());
    comm.extend(bits.to_be_bytes());
    comm.extend([0x40, 0x0e, 0xbb, 0x80, 0, 0, 0, 0, 0, 0]); // 48 kHz, extended float
    if bits == 32 {
        comm.extend(b"fl32\0\0")
    }
    chunk(&mut form, b"COMM", &comm);
    chunk(&mut form, b"NAME", b"Draft");
    let mut samples = vec![0; 8];
    for _ in 0..count {
        for v in [0.125f32, -0.25] {
            match bits {
                16 => samples.extend(((v * 32768.) as i16).to_be_bytes()),
                24 => samples.extend(&((v * 8388608.) as i32).to_be_bytes()[1..]),
                32 => samples.extend(v.to_be_bytes()),
                _ => unreachable!(),
            }
        }
    }
    chunk(&mut form, b"SSND", &samples);
    chunk(&mut form, b"ID3 ", &tags());
    chunk(&mut form, b"ANNO", &[0xab; 1701]);
    let mut file = Vec::new();
    chunk(&mut file, b"FORM", &form);
    file
}

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn float_wave(channels: u16, damage: Option<usize>) -> Result<(Vec<u8>, Vec<[f32; 2]>)> {
    let mut file = std::io::Cursor::new(Vec::new());
    let mut audio = hound::WavWriter::new(
        &mut file,
        hound::WavSpec {
            channels,
            sample_rate: RATE,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        },
    )?;
    let mut expected = Vec::new();
    for i in 0..16_417 {
        let l = (1 + i % 31) as f32 / 32.;
        let r = if channels == 1 { l } else { -l * 0.5 };
        audio.write_sample(if damage == Some(i) { f32::NAN } else { l })?;
        if channels == 2 {
            audio.write_sample(r)?;
        }
        expected.push([l, r]);
    }
    audio.finalize()?;
    Ok((file.into_inner(), expected))
}

#[test]
fn short_final_packets_and_damaged_float_samples_keep_their_positions() -> Result<()> {
    const BAD: usize = 8192;
    for channels in [1, 2] {
        for damaged in [false, true] {
            let (bytes, mut expected) = float_wave(channels, damaged.then_some(BAD))?;
            let entry = scan_bytes(Path::new("float.wav"), bytes.clone())?;
            let clip = decode_bytes(&entry, bytes, &|| true)?;
            assert_eq!(clip.frames(), expected.len());
            if damaged {
                // Keep the full packet silent, even for an error in one channel.
                let first = clip.data.iter().position(|x| *x == [0.; 2]).unwrap();
                let end = first + clip.lost;
                assert!(first > 0 && end < expected.len() && (first..end).contains(&BAD));
                assert!(clip.lost > 1);
                expected[first..end].fill([0.; 2]);
            } else {
                assert_eq!(clip.lost, 0);
            }
            assert!(clip.data == expected);
        }
    }
    Ok(())
}

#[test]
fn tagged_aiff_stops_at_the_last_sample() -> Result<()> {
    for (bits, ext) in [(16, "AIF"), (24, "aiff"), (32, "aifc")] {
        let file = Scratch(
            std::env::temp_dir().join(format!("selecta-decode-{}.{ext}", std::process::id())),
        );
        let path = &file.0;
        let source = aiff(bits, 4097, 4097);
        fs::write(path, &source)?;
        assert!(music_file(path));
        let entry = scan(path)?;
        assert_eq!(entry.artist, "Test Press");
        assert_eq!(entry.title, "After the break");
        assert_eq!(entry.key, "Gm");
        assert_eq!(
            entry.meta.get("ReleaseDate").map(String::as_str),
            Some("2026-12-07")
        );
        assert_eq!(entry.meta["Year"], "2026");
        assert!(entry.tagged && entry.marks.bpm == 174.);
        let clip = decode(&entry)?;
        assert_eq!(clip.frames(), 4097);
        assert_eq!(verified_frames_while(&entry, &|| true)?, 4097);
        assert!(FileExcerpt::decode(&entry, 4097, &|| true).is_err());
        let tail = FileExcerpt::decode(&entry, 4001, &|| true)?;
        assert_eq!(tail.frames(), 4097);
        assert_eq!(tail.start(), 4001);
        assert!(verified_frames_while(&entry, &|| false).is_err());
        assert!(FileExcerpt::decode(&entry, 0, &|| false).is_err());
        assert!(clip.data.iter().all(|&v| v == [0.125, -0.25]));
        assert_eq!(clip.sample(4097.), [0.; 2]);
        assert_eq!(fs::read(path)?, source);
        fs::write(path, aiff(bits, 4096, 4097))?;
        assert!(scan(path).is_err());
        assert!(decode(&entry).is_err());
        assert!(verified_frames_while(&entry, &|| true).is_err());
        assert!(FileExcerpt::decode(&entry, 0, &|| true).is_err());
    }
    Ok(())
}
#[test]
fn replaced_load_stops_without_publishing_a_partial_clip() -> Result<()> {
    use std::cell::Cell;
    let file =
        Scratch(std::env::temp_dir().join(format!("selecta-cancel-{}.aiff", std::process::id())));
    let n = 88200;
    let source = aiff(24, n, n);
    fs::write(&file.0, &source)?;
    let entry = scan(&file.0)?;
    // Count the packet and overview checkpoints in the unmodified file.
    let count = Cell::new(0);
    let clip = decode_while(&entry, &|| {
        count.set(count.get() + 1);
        true
    })?;
    let end = count.get();
    assert!(end > 700);
    for stop in [0, 2, 9, end - 4] {
        count.set(0);
        let error = decode_while(&entry, &|| {
            count.set(count.get() + 1);
            count.get() <= stop
        })
        .unwrap_err();
        assert_eq!(error.to_string(), "Selection changed");
        assert_eq!(count.get(), stop + 1);
    }
    assert_eq!(decode(&entry)?.data, clip.data);
    assert_eq!(fs::read(&file.0)?, source);
    Ok(())
}

#[test]
fn audio_containers_and_sidecars_are_distinct() {
    for ext in [
        "aif", "AIFF", "aifc", "wav", "WAVE", "mp3", "mp2", "flac", "m4a", "mp4", "aac", "m4b",
        "ogg", "oga", "opus", "caf", "webm", "mka",
    ] {
        assert!(music_file(Path::new(&format!("mix.{ext}"))));
        assert!(!music_file(Path::new(&format!("._mix.{ext}"))));
    }
    for name in ["song.wav.asd", "untagged", "logo.png", "list.m3u8"] {
        assert!(!music_file(Path::new(name)));
    }
}

#[test]
fn long_recording_limits_match_for_deck_and_room() -> Result<()> {
    let frames = 68 * 60 * RATE as usize;
    let id = Id([123; 32]);
    let c = Clip::paged(id, frames, vec![])?;
    let last = (frames - 1) / PAGE;
    c.publish(last, vec![[0.25, -0.25]; PAGE].into_boxed_slice())?;
    assert_eq!(c.frame(frames - 1), [0.25, -0.25]);
    assert_eq!(c.misses(), 0);
    assert!(Clip::paged(id, MAX_FRAMES + 1, vec![]).is_err());
    Ok(())
}

fn write_resampled_fixture(path: &Path) -> Result<Vec<u8>> {
    // 44.1 kHz, so the bytes path also goes through the resampler.
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: 44100,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut w = hound::WavWriter::create(path, spec)?;
    for i in 0..44100 * 3 {
        let v = ((i as f32 * 0.031).sin() * 9000.) as i16;
        w.write_sample(v)?;
        w.write_sample(-v / 2)?;
    }
    w.finalize()?;
    Ok(fs::read(path)?)
}

#[test]
fn a_file_read_into_memory_is_the_same_edit() -> Result<()> {
    let name = format!("Test Press - Memory {}.wav", std::process::id());
    let file = Scratch(std::env::temp_dir().join(&name));
    let bytes = write_resampled_fixture(&file.0)?;
    let name = Path::new(&name);
    let mut on_disk = scan(&file.0)?;
    let in_memory = scan_bytes(name, bytes.clone())?;
    on_disk.path = name.into();
    assert_eq!(
        serde_json::to_value(&on_disk)?,
        serde_json::to_value(&in_memory)?
    );
    let a = decode(&scan(&file.0)?)?;
    let b = decode_bytes(&in_memory, bytes.clone(), &|| true)?;
    assert!(a.frames() == 144000 && a.data == b.data && a.peaks == b.peaks);
    let rebuilt = Clip::with_wave(b.id, b.data.clone(), &b.measured_wave())?;
    assert!(rebuilt.peaks == a.peaks && rebuilt.swings == a.swings);
    assert!(Clip::with_wave(b.id, b.data.clone(), &[]).is_err());
    let mut changed = bytes;
    changed[100] ^= 1;
    assert!(decode_bytes(&in_memory, changed, &|| true).is_err());
    assert!(scan_bytes(Path::new("x.aiff"), vec![]).is_err());
    Ok(())
}

#[test]
fn bitrate_leaves_the_cover_out() -> Result<()> {
    // Silent 128 kbit/s frames behind a 100 KB picture.
    let mut frame = vec![0xff, 0xfb, 0x90, 0x00];
    frame.resize(417, 0);
    let mut picture = b"\0image/jpeg\0\x03\0".to_vec();
    picture.resize(100_000, 0xaa);
    let mut tag = b"APIC".to_vec();
    tag.extend((picture.len() as u32).to_be_bytes());
    tag.extend([0, 0]);
    tag.extend(picture);
    let size = tag.len();
    let mut file = b"ID3\x03\0\0".to_vec();
    file.extend([21, 14, 7, 0].map(|n| (size >> n) as u8 & 0x7f));
    file.extend(tag);
    file.extend(frame.repeat(400));
    let entry = scan_bytes(Path::new("a.mp3"), file)?;
    let rate: u32 = entry.meta["BitRate"].parse()?;
    assert!((127..=129).contains(&rate), "{rate}");
    Ok(())
}

/// MP3 frames of 1152 samples at 48 kHz. `parts` are the bits of both
/// channels in both halves, filled with ones, which hold no sound.
fn mp3_frame(kbps: u8, size: usize, parts: [u64; 4], big_values: u64) -> Vec<u8> {
    let mut bits = vec![0u8; 20];
    for part in parts {
        for (value, width) in [(part, 12), (big_values, 9), (0, 37), (1, 1)] {
            bits.extend((0..width).rev().map(|i| (value >> i) as u8 & 1));
        }
    }
    let mut frame = vec![0xff, 0xfb, kbps << 4 | 4, 0];
    frame.extend(
        bits.chunks(8)
            .map(|b| b.iter().fold(0, |n, bit| n << 1 | bit)),
    );
    frame.resize(size, 0xff);
    frame
}
fn saved(name: &str, bytes: &[u8]) -> Result<(Scratch, Entry)> {
    let file = Scratch(std::env::temp_dir().join(format!("selecta-{}-{name}", std::process::id())));
    fs::write(&file.0, bytes)?;
    let entry = scan(&file.0)?;
    Ok((file, entry))
}

#[test]
fn a_full_mp3_frame_may_end_in_an_empty_part() -> Result<()> {
    // 960 bytes less the header and side information leave 7392 bits.
    let full = mp3_frame(14, 960, [4092, 2620, 680, 0], 0);
    let (_file, entry) = saved("full.mp3", &full.repeat(8))?;
    let clip = decode(&entry)?;
    assert_eq!((clip.frames(), clip.lost), (8 * 1152, 0));
    assert_eq!(verified_frames_while(&entry, &|| true)?, 8 * 1152);
    Ok(())
}

#[test]
fn a_refused_mp3_packet_is_silence_of_its_own_length() -> Result<()> {
    let good = mp3_frame(9, 384, [0; 4], 0);
    let bad = mp3_frame(9, 384, [0; 4], 511);
    // A UTF-16 tag looks like the start of a Layer I frame.
    let mut tag = b"ID3\x03\0\0\0\0\x03\0\xff\xfe\x41\0".to_vec();
    tag.resize(400, 0);
    let bytes = [good.repeat(9), bad.repeat(3), tag, good.repeat(5)].concat();
    let (file, entry) = saved("damaged.mp3", &bytes)?;
    let clip = decode(&entry)?;
    assert_eq!((clip.frames(), clip.lost), (17 * 1152, 3 * 1152));
    let sound = audio_id::sound(&file.0, entry.id, &|| true)?;
    assert!(sound.contains(&format!("/0/{}/", clip.frames())), "{sound}");
    assert_eq!(playable_frames(&entry)?, clip.frames());
    assert_eq!(
        FileExcerpt::decode(&entry, 0, &|| true)?.frames(),
        clip.frames()
    );
    assert!(verified_frames_while(&entry, &|| true).is_err());

    // Music joined from stereo and mono files. One stray frame is no music.
    let mut mono = good.clone();
    mono[3] = 0xc0;
    let bytes = [good.repeat(5), mono.repeat(4), good.repeat(2)].concat();
    let (file, entry) = saved("joined.mp3", &bytes)?;
    let clip = decode(&entry)?;
    assert_eq!((clip.frames(), clip.lost), (10 * 1152, 3 * 1152));
    let sound = audio_id::sound(&file.0, entry.id, &|| true)?;
    assert!(sound.contains(&format!("/0/{}/", clip.frames())), "{sound}");

    let (_file, entry) = saved("dead.mp3", &bad.repeat(9))?;
    for error in [
        decode(&entry).map(|_| ()),
        saved("zeros.mp3", &[0; 9999]).map(|_| ()),
        saved("cut.m4a", b"\0\0\0\x18ftypM4A ").map(|_| ()),
    ] {
        assert_eq!(error.unwrap_err().to_string(), "This file is damaged");
    }
    Ok(())
}

#[test]
fn sound_after_a_damaged_flac_packet_keeps_its_place() -> Result<()> {
    let crc = |bytes: &[u8], width: u32, poly: u32| {
        bytes.iter().fold(0u32, |crc, b| {
            (0..8).fold(crc ^ u32::from(*b) << (width - 8), |c, _| {
                (c << 1 ^ if c >> (width - 1) & 1 == 1 { poly } else { 0 }) & ((1 << width) - 1)
            })
        })
    };
    const N: usize = 4096;
    // Every packet holds one steady level, so a sample tells its packet.
    let level = |i: usize| i as i16 * 1000 + 1000;
    let packet = |i: usize| {
        let mut p = vec![0xff, 0xf8, 0xca, 0x18, i as u8];
        p.push(crc(&p, 8, 0x07) as u8);
        for v in [level(i), -level(i)] {
            p.push(0);
            p.extend(v.to_be_bytes());
        }
        p.extend((crc(&p, 16, 0x8005) as u16).to_be_bytes());
        p
    };
    let mut bytes = b"fLaC\x80\0\0\x22\x10\0\x10\0\0\0\0\0\0\0".to_vec();
    // 48 kHz, stereo, 16 bits and 20 packets.
    bytes.extend((48000u64 << 44 | 1 << 41 | 15 << 36 | (20 * N as u64)).to_be_bytes());
    bytes.extend([0; 16]);
    let start = bytes.len();
    bytes.extend((0..20).flat_map(packet));
    let (file, entry) = saved("whole.flac", &bytes)?;
    let whole = decode(&entry)?;
    assert_eq!((whole.frames(), whole.lost), (20 * N, 0));
    let sound = audio_id::sound(&file.0, entry.id, &|| true)?;
    // Some programs put an MP3's tag in front. The recording stays the same.
    let mut tag = b"ID3\x03\0\0\0\0\x02\x05TIT2".to_vec();
    tag.resize(10 + 2 * 128 + 5, 0);
    let (tagged, other) = saved("tagged.flac", &[&tag[..], &bytes].concat())?;
    assert_eq!(audio_id::sound(&tagged.0, other.id, &|| true)?, sound);
    let [plain, tagged] = [&file.0, &tagged.0].map(|p| audio_id::audio_facts(p, &|| true));
    let (plain, tagged) = (plain?, tagged?);
    assert_ne!(plain.file_sha, tagged.file_sha);
    assert_eq!((tagged.format, tagged.audio_domain), ("flac", "pcm"));
    assert_eq!(
        (plain.audio_sha, plain.duration_ms),
        (tagged.audio_sha, tagged.duration_ms)
    );

    bytes[start + 7 * packet(0).len() + 8] ^= 0x55;
    let (file, entry) = saved("damaged.flac", &bytes)?;
    let clip = decode(&entry)?;
    assert_eq!((clip.frames(), clip.lost), (20 * N, N));
    for (i, (a, b)) in clip.data.chunks(N).zip(whole.data.chunks(N)).enumerate() {
        assert!(if i == 7 { a == [[0.; 2]; N] } else { a == b }, "{i}");
    }
    // The name covers the master's samples, and these are not all of them.
    assert!(audio_id::sound(&file.0, entry.id, &|| true).is_err());

    // The last 13 of 20 packets are gone. That is more than a second.
    let (_file, entry) = saved("cut.flac", &bytes[..start + 7 * packet(0).len()])?;
    let clip = decode(&entry)?;
    assert_eq!((clip.frames(), clip.lost), (7 * N, 13 * N));
    Ok(())
}
