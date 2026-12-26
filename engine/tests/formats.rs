//! Hand-built file fixtures. No external encoder or personal library required.
use anyhow::Result;
use selecta_engine::*;
use std::{
    fs,
    path::{Path, PathBuf},
};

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

#[test]
fn a_file_read_into_memory_is_the_same_edit() -> Result<()> {
    // 44.1 kHz, so the bytes path also goes through the resampler.
    let name = format!("Test Press - Memory {}.wav", std::process::id());
    let file = Scratch(std::env::temp_dir().join(&name));
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: 44100,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut w = hound::WavWriter::create(&file.0, spec)?;
    for i in 0..44100 * 3 {
        let v = ((i as f32 * 0.031).sin() * 9000.) as i16;
        w.write_sample(v)?;
        w.write_sample(-v / 2)?;
    }
    w.finalize()?;
    let bytes = fs::read(&file.0)?;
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
    let rebuilt = Clip::with_peaks(b.id, b.data.clone(), b.peaks.clone())?;
    assert_eq!(rebuilt.peaks, a.peaks);
    assert!(Clip::with_peaks(b.id, b.data.clone(), vec![]).is_err());
    let mut changed = bytes;
    changed[100] ^= 1;
    assert!(decode_bytes(&in_memory, changed, &|| true).is_err());
    assert!(scan_bytes(Path::new("x.aiff"), vec![]).is_err());
    Ok(())
}
