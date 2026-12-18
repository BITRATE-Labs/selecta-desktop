//! Print format counts only. No playback, profile changes or filenames.
use anyhow::{Context, Result};
use selecta_engine::*;
use serde_json::json;
use std::{collections::BTreeMap, env, path::PathBuf};
fn main() -> Result<()> {
    let path = PathBuf::from(env::args_os().nth(1).context("Pass a local music folder")?);
    let tree = music_folder(&path, true, |_| Ok(()))?;
    let mut counts = BTreeMap::<String, usize>::new();
    let mut types = BTreeMap::<String, usize>::new();
    let mut errors = BTreeMap::<String, usize>::new();
    let (mut bpm, mut key, mut long, mut excess, mut longest, mut bytes) =
        (0, 0, 0, 0, 0usize, 0u64);
    for file in &tree.songs {
        let ext = file.extension().unwrap().to_string_lossy().to_lowercase();
        *types.entry(ext.clone()).or_default() += 1;
        bytes += file.metadata().map(|s| s.len()).unwrap_or(0);
        match header(file) {
            Ok(t) => {
                let sig = format!(
                    "{} {} {} Hz {} ch {} bits",
                    ext, t.codec, t.rate, t.channels, t.bits
                );
                *counts.entry(sig).or_default() += 1;
                bpm += i32::from(t.tempo);
                key += i32::from(t.key);
                longest = longest.max(t.seconds.ceil() as usize);
                long += i32::from(t.seconds * HZ > 100_000_000.);
                excess += i32::from(t.seconds * HZ > MAX_FRAMES as f64);
            }
            Err(_) => *errors.entry(ext).or_default() += 1,
        }
    }
    let result = json!({
       "method":"Read-only folder walk, demuxer, codec setup and tags. No playback or import.",
       "files":tree.files,"audio":tree.songs.len(),"sidecars":tree.sidecars,"playlists":tree.lists.len(),
       "bytes":bytes,"skipped":tree.skipped,"read_errors":tree.errors,"header_errors":errors,
       "recognized":counts.values().sum::<usize>(),"bpm":bpm,"key":key,"over_old_limit":long,"over_limit":excess,"longest_seconds":longest,"by_extension":types,"by_codec":counts
    });
    println!("{}", serde_json::to_string_pretty(&result)?);
    Ok(())
}
