//! Reconstruct recorded control history with local clips. The comparison WAV
//! goes only to the independent reader, never to the player.
use anyhow::{Context, Result, ensure};
use selecta_engine::{take::*, *};
use std::{collections::HashMap, fs, path::PathBuf, sync::Arc};

fn performance(b: &Board) -> bool {
    b.beat_fx.on
        || b.sampler.mask != 0
        || b.decks.iter().any(|d| {
            b.fx.active(d)
                || d.parts != parts::ALL
                || d.part_eq
                || d.jog.touch
                || d.jog.reverse
                || d.jog.moving()
                || d.pad_fx != 0
                || (d.lock && d.playing && (d.sync || d.pitch != 0.))
                || d.semitones() != 0
        })
}

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args_os().collect();
    let root = PathBuf::from(
        args.get(1)
            .context("replay-check <crate> <take> <report>")?,
    );
    let take = PathBuf::from(args.get(2).context("take directory")?);
    let dest = PathBuf::from(args.get(3).context("report file")?);
    let mut entries: Vec<Entry> = serde_json::from_slice(&fs::read(root.join("crate.json"))?)?;
    let studies = root.join("studies.json");
    if studies.try_exists()? {
        entries.extend(serde_json::from_slice::<Vec<Entry>>(&fs::read(studies)?)?);
    }
    let history = Arc::new(History::open(&take)?);
    let mut clips = HashMap::new();
    for mut entry in entries {
        if !history
            .events
            .iter()
            .any(|e| e.board.decks.iter().any(|d| d.id == entry.id))
            && !history.sample_cuts().any(|cut| cut.source == entry.id)
        {
            continue;
        }
        entry.path = root.join(entry.path);
        let clip = decode(&entry)?;
        // A Studio take can switch to a newly prepared region mid-song.
        // Replay only those saved pages that the original events used.
        for page in history
            .events
            .iter()
            .flat_map(|event| event.board.decks.iter())
            .filter(|d| d.id == entry.id)
            .filter_map(|d| d.detail)
            .flat_map(|span| span.regions())
        {
            if clip.detail_ready(page) {
                continue;
            }
            let path = take
                .parent()
                .and_then(|p| p.parent())
                .context("Take profile")?
                .join("Stems-v1")
                .join(entry.id.to_string())
                .join(format!("{page:04}.bin"));
            let four = path.with_extension("four");
            let (path, size) = if four.exists() {
                (four, detail::BYTES)
            } else {
                (path, detail::LEGACY_BYTES)
            };
            let block = fs::read(&path)
                .with_context(|| format!("Missing Studio page {}", path.display()))?;
            ensure!(
                block.len() == 32 + size
                    && detail::cache_signature(entry.id, page, &block[32..]) == block[..32],
                "Invalid Studio page"
            );
            clip.detail_publish(page, &block[32..])?;
        }
        clips.insert(entry.id, clip);
    }
    let mut player = Player::new(history.clone(), clips);
    ensure!(player.complete(), "Missing local clip");
    ensure!(!player.playing, "Review should open paused");
    let mut reference = hound::WavReader::open(take.join("master.wav"))?;
    ensure!(
        reference.duration() as u64 == history.info.frames,
        "Different durations"
    );
    let mut block = [Output::default(); BLOCK];
    let mut worst = 0f32;
    let mut regions = vec![(0, history.info.frames)];
    let mut jumps = [0u64; DECKS];
    for p in &history.entries {
        jumps[p.side] += 1;
        regions.push((p.start, (p.end - p.start).min(RATE as u64 * 2)))
    }
    // Exercise pre-existing tails and pitches after the initial pre-roll
    // window, independent of the ordinary entry points.
    let mut interior = 0;
    if history.events.iter().any(|e| performance(&e.board)) {
        for f in (RATE as u64 / 2..history.info.frames).step_by(RATE as usize / 2) {
            let b = history.inspect(f).sound;
            if performance(&b) {
                regions.push((f, (history.info.frames - f).min(RATE as u64 / 3)));
                interior += 1;
            }
        }
    }
    let mut compared = 0u64;
    for &(start, len) in &regions {
        reference.seek(start as u32)?;
        let mut samples = reference.samples::<f32>();
        player.seek(start);
        let cur = player.cursor;
        // A room recording can begin with all decks empty.
        // Retrying before the first chosen edit must remain unavailable.
        let scene = history.inspect(start).sound;
        if scene.decks.iter().any(Deck::ready) {
            let retry = player.retry()?;
            for (deck, saved) in retry.mix.board.decks.iter().zip(scene.decks) {
                ensure!(
                    !deck.playing && deck.ready() == saved.ready(),
                    "Retry transport"
                );
                if saved.ready() {
                    ensure!(
                        deck.id == saved.id && deck.pos == saved.marks.cue,
                        "Retry positions"
                    );
                }
            }
        } else {
            ensure!(
                player
                    .retry()
                    .is_err_and(|e| e.to_string().contains("Jump to a passage first")),
                "Unexpected retry before a load"
            );
        }
        ensure!(player.cursor == cur, "Retry modified review");
        player.playing = true;
        let mut left = len;
        while left > 0 {
            let n = left.min(BLOCK as u64) as usize;
            player.render(&mut block[..n]);
            for (j, out) in block[..n].iter().enumerate() {
                for x in out.master {
                    let expected = samples.next().context("Missing sample")??;
                    let error = (x - expected).abs();
                    ensure!(
                        error < 0.000001,
                        "Replay differs at frame {} by {error}",
                        start + len - left + j as u64
                    );
                    worst = worst.max(error);
                }
            }
            left -= n as u64;
            compared += n as u64;
        }
    }
    let report = serde_json::json!({
        "actor":history.info.actor,
        "duration_frames":history.info.frames,
        "B_jumps":jumps[1],
        // Four-deck fixtures compare this field with a four-element score.
        // Keep the complete counts for recordings that also use E through H.
        "entry_jumps_ABCD":&jumps[..4],
        "entry_jumps":jumps,
        "stereo_frames_compared":compared,
        "interior_effect_seeks":interior,
        "worst_absolute_sample_difference":worst,
        "method":"Re-render from original audio files and local event log. Compare with the separate master WAV from frame zero and after seeking to every audible entry on all decks. Check active effect, jog, key and sampler regions every half second. Verify paused startup and retry positions."
    });
    fs::write(dest, serde_json::to_vec_pretty(&report)?)?;
    println!("PASS {report}");
    Ok(())
}
