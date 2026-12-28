use super::*;
use std::time::{Duration, Instant};

fn signal(frame: u32) -> Stereo {
    let left = (frame % 4093) as f32 / 8192.;
    [left, 0.5 - left]
}

fn fixture(invalid: Option<u32>) -> Result<RecordingAudio> {
    let name = format!("selecta-reader-{}-{invalid:?}.wav", std::process::id());
    let path = std::env::temp_dir().join(name);
    let mut file = File::options()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&path)?;
    fs::remove_file(path)?;
    let mut writer = hound::WavWriter::new(
        &mut file,
        hound::WavSpec {
            channels: 2,
            sample_rate: RATE,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        },
    )?;
    for frame in 0..9 * RATE {
        let [l, r] = signal(frame);
        writer.write_sample(if Some(frame) == invalid { f32::NAN } else { l })?;
        writer.write_sample(r)?;
    }
    writer.finalize()?;
    std::io::Seek::rewind(&mut file)?;
    RecordingAudio::open(file, 9 * u64::from(RATE))
}

fn check(reader: &mut Stream, mut cursor: u32, end: u32) {
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut out = [Output::default(); 469];
    while cursor < end {
        let n = out.len().min((end - cursor) as usize);
        let got = reader.render(cursor, &mut out[..n]);
        assert!(reader.issue.is_none());
        assert_eq!(reader.buffering, got < n);
        for frame in &out[..got] {
            assert_eq!(frame.master, signal(cursor));
            cursor += 1;
        }
        for frame in &out[got..n] {
            assert_eq!(frame.master, [0.; 2]);
        }
        if got < n {
            assert!(Instant::now() < deadline, "The reader stalled at {cursor}");
            std::thread::yield_now();
        }
    }
}

#[test]
fn bounded_stream_preserves_stereo_across_pages_and_rapid_seeks() -> Result<()> {
    let mut reader = Stream::start(fixture(None)?, 17)?;
    assert_eq!(reader.current.as_ref().unwrap().start, 17);
    check(&mut reader, 17, 9 * RATE);
    for i in 0..120 {
        reader.seek((i * 12673) % (8 * RATE));
    }
    reader.seek(788);
    check(&mut reader, 788, 4 * RATE);
    reader.seek(8 * RATE + 10);
    check(&mut reader, 8 * RATE + 10, 9 * RATE);
    Ok(())
}

#[test]
fn buffering_does_not_consume_source_time_and_a_failed_reader_is_reported() {
    let (supply, ready) = bounded(PAGES);
    let (recycle, _empty) = bounded(PAGES);
    let mut reader = Stream {
        request: Arc::new(AtomicU64::new(0)),
        ready,
        recycle,
        current: None,
        buffering: false,
        issue: None,
    };
    let mut out = [Output::default(); BLOCK];
    out[0].master = [1.; 2];
    assert_eq!(reader.render(42, &mut out), 0);
    assert_eq!(out[0].master, [0.; 2]);
    assert!(reader.buffering && reader.issue.is_none());
    drop(supply);
    assert_eq!(reader.render(42, &mut out), 0);
    assert!(!reader.buffering && reader.issue.is_some());
}

#[test]
fn a_corrupt_page_stops_at_its_start_and_a_later_seek_can_recover() -> Result<()> {
    let mut reader = Stream::start(fixture(Some(2 * RATE + 18))?, 0)?;
    check(&mut reader, 0, 2 * RATE);
    let mut out = [Output::default(); BLOCK];
    let deadline = Instant::now() + Duration::from_secs(5);
    while reader.issue.is_none() {
        assert_eq!(reader.render(2 * RATE, &mut out), 0);
        assert!(Instant::now() < deadline);
        std::thread::yield_now();
    }
    reader.seek(3 * RATE);
    check(&mut reader, 3 * RATE, 4 * RATE);
    Ok(())
}
