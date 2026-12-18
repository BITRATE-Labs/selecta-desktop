//! What the desktop reads from each file, for `web/check-music.mjs` to compare
//! with the browser: the row (`scan`) and, per decoded clip, its frame count
//! and SHA-256 digests of the samples (f32, little-endian) and the peaks.
//! With an output directory, also the samples themselves, to measure any
//! difference.
//!
//!   decode-hash <out.json> [samples-dir] <file>...
use anyhow::{Context, Result};
use selecta_engine::{decode, scan};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, path::PathBuf};

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let out = PathBuf::from(
        args.next()
            .context("decode-hash <out.json> [dir] <file>...")?,
    );
    let mut files: Vec<String> = args.collect();
    let dir = files
        .first()
        .filter(|f| fs::metadata(f).is_ok_and(|m| m.is_dir()))
        .cloned();
    if dir.is_some() {
        files.remove(0);
    }
    let mut result = serde_json::Map::new();
    for f in files {
        let entry = scan(f.as_ref())?;
        let clip = decode(&entry)?;
        let raw: Vec<u8> = clip
            .data
            .iter()
            .flatten()
            .flat_map(|x| x.to_le_bytes())
            .collect();
        let name = PathBuf::from(&f)
            .file_name()
            .context("No file name")?
            .to_string_lossy()
            .into_owned();
        if let Some(d) = &dir {
            fs::write(PathBuf::from(d).join(format!("{name}.f32")), &raw)?;
        }
        let mut row = json!(entry);
        row["path"] = Value::from(name.clone());
        result.insert(
            name,
            json!({
                "row": row,
                "frames": clip.data.len(),
                "samples": hex(&raw),
                "peaks": hex(clip.peaks.as_flattened()),
            }),
        );
    }
    fs::write(out, serde_json::to_vec_pretty(&result)?)?;
    Ok(())
}
fn hex(b: &[u8]) -> String {
    Sha256::digest(b)
        .iter()
        .map(|x| format!("{x:02x}"))
        .collect()
}
