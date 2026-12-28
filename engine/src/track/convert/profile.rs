//! Release-only measurements for a generated audio fixture. Scan is a separate
//! library operation. The decoder checks the file again on a cold deck load.
use super::*;
use std::{
    cell::Cell,
    hint::black_box,
    time::{Duration, Instant},
};

thread_local! {
    pub(super) static RESAMPLE: Cell<Duration> = const { Cell::new(Duration::ZERO) };
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.
}

#[test]
#[ignore = "Set SELECTA_DESKTOP_LOAD_FIXTURE to a generated track and run in release mode"]
fn time_load_stages() -> Result<()> {
    let path = std::env::var("SELECTA_DESKTOP_LOAD_FIXTURE")?;
    let current = || true;
    let start = Instant::now();
    let entry = scan(Path::new(&path))?;
    let scanned = Instant::now();
    let (id, probe) = source(&entry.path, &current)?;
    let rate = audio_track(&*probe.format)?.codec_params.sample_rate;
    RESAMPLE.set(Duration::ZERO);
    let checked = Instant::now();
    let raw = decode_probe(&entry, id, probe, Convert::bounded(MAX_FRAMES), &current)?;
    let decoded = Instant::now();
    let clip = raw.clip(id, &current)?;
    let prepared = Instant::now();

    // A missing grid can block Ready. A known grid or key can skip work,
    // so time each independently, regardless of the fixture's tags.
    let frames = clip.frames();
    let stride = Clip::peak_stride(frames);
    let draft = rhythm::detect(&clip.peaks, stride, frames);
    let grid = Instant::now();
    let marks = draft.map_or(entry.marks, |d| d.grid_for(entry.marks));
    let cues = rhythm::cues_for_grid(&clip.peaks, stride, frames, marks, false);
    let phrases = Instant::now();
    let key = tonality::estimate(&clip.data, &current);
    let finished = Instant::now();
    black_box((cues, key));

    // Include packet reads, codec, sample conversion, buffer management and
    // trim in decode, but charge the filter loop only to resampling.
    let filter = RESAMPLE.get();
    let sample_id = clip.fingerprint(&current)?;
    let wave_id = Id(Sha256::digest(clip.wave()).into());
    drop(clip);
    // Time the actual deck path separately. Its decoder and resampler
    // may run concurrently, so their individual times do not add up.
    let deck_start = Instant::now();
    let deck = decode_deck(&entry, &current)?;
    let deck_time = deck_start.elapsed();
    assert_eq!(deck.fingerprint(&current)?, sample_id);
    assert_eq!(Id(Sha256::digest(deck.wave()).into()), wave_id);
    println!(
        "load_stages {}",
        serde_json::json!({
            "rate": rate,
            "frames": frames,
            "lost": deck.lost,
            "deck_ms": ms(deck_time),
            "scan_ms": ms(scanned - start),
            "hash_probe_ms": ms(checked - scanned),
            "decode_ms": ms((decoded - checked) - filter),
            "resample_ms": ms(filter),
            "bands_swings_ms": ms(prepared - decoded),
            "grid_ms": ms(grid - prepared),
            "grid_cues_ms": ms(phrases - grid),
            "key_ms": ms(finished - phrases),
            "pcm": sample_id,
            "wave": wave_id,
        })
    );
    Ok(())
}
