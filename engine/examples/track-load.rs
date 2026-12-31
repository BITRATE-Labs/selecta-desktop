//! cargo run --release -p selecta-engine --example track-load -- <audio file>... [--runs N]
//!
//! Time the stages between choosing a file and a deck that can play it.
//! Reads the given files only. No audio device and no app data.
use anyhow::{Result, ensure};
use selecta_engine::*;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{hint::black_box, path::PathBuf, time::Instant};

fn main() -> Result<()> {
    let mut runs = 5;
    let mut files = vec![];
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        if a == "--runs" {
            runs = args.next().unwrap_or_default().parse()?;
        } else {
            files.push(PathBuf::from(a));
        }
    }
    ensure!(runs > 0 && !files.is_empty(), "Name an audio file");
    for path in files {
        let mut entry = scan(&path)?;
        entry.tagged = true;
        let mut stages: Vec<(&str, Vec<f64>)> = vec![];
        for _ in 0..runs {
            let mut rows = vec![];
            let mut clock = Instant::now();
            let mut lap = |name| {
                rows.push((name, clock.elapsed().as_secs_f64() * 1000.));
                clock = Instant::now();
            };
            black_box(Sha256::digest(std::fs::read(&path)?));
            lap("check");
            let clip = decode_deck(&entry, &|| true)?;
            lap("load");
            black_box(rhythm::detect(
                &clip.peaks,
                Clip::peak_stride(clip.frames()),
                clip.frames(),
            ));
            lap("grid");
            black_box(clip.display_wave());
            lap("waveform");
            for (name, ms) in rows {
                match stages.iter_mut().find(|s| s.0 == name) {
                    Some(s) => s.1.push(ms),
                    None => stages.push((name, vec![ms])),
                }
            }
        }
        let summary: serde_json::Map<_, _> = stages
            .into_iter()
            .map(|(name, mut ms)| {
                ms.sort_by(f64::total_cmp);
                let worst = ms[ms.len() - 1];
                let both = [ms[ms.len() / 2], worst].map(|x| (x * 10.).round() / 10.);
                (name.to_owned(), json!(both))
            })
            .collect();
        let format = path.extension().and_then(|x| x.to_str()).unwrap_or("");
        println!(
            "{}",
            json!({"format": format, "median_and_worst_ms": summary})
        );
    }
    Ok(())
}
