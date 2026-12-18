//! Developer-only measurement tool. --detect sees only waveform bins.
//! --saved-grid separately tests the existing-grid cue workflow. Neither
//! analysis mode receives reference cues, a song name or a path to the edit.
use anyhow::{Context, Result, ensure};
use selecta_engine::{decode, scan};
use std::{
    env, fs,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
};

fn extract(dir: &Path, index: usize, file: &Path) -> Result<(usize, usize)> {
    let clip = decode(&scan(file)?)?;
    let n = clip.data.len();
    let stride = n.div_ceil(64000).max(120);
    ensure!(clip.peaks.len() == n.div_ceil(stride), "measurement length");
    let out = dir.join(format!("{index}.bins"));
    ensure!(!out.exists(), "use a new run folder");
    fs::write(out, clip.peaks.as_flattened())?;
    Ok((n, stride))
}
fn main() -> Result<()> {
    let root = PathBuf::from(
        env::args_os()
            .nth(1)
            .context("Choose a new measurement directory")?,
    );
    let mut reply = io::stdout().lock();
    let mode = env::args_os().nth(2);
    if mode.as_deref() == Some(std::ffi::OsStr::new("--saved-grid")) {
        for row in io::stdin().lock().lines() {
            let (index, n, stride, bpm, grid): (usize, usize, usize, f64, f64) =
                serde_json::from_str(&row?)?;
            let bins = fs::read(root.join(format!("{index}.bins")))?;
            let (peaks, rest) = bins.as_chunks::<4>();
            ensure!(rest.is_empty(), "invalid energy data");
            let marks = selecta_engine::Marks {
                bpm,
                grid,
                ..Default::default()
            };
            let suggestions = selecta_engine::rhythm::cues_for_grid(peaks, stride, n, marks, false);
            writeln!(reply, "{}", serde_json::to_string(&suggestions)?)?;
        }
        return Ok(());
    }
    if mode.as_deref() == Some(std::ffi::OsStr::new("--detect")) {
        for row in io::stdin().lock().lines() {
            let (index, n, stride): (usize, usize, usize) = serde_json::from_str(&row?)?;
            let bins = fs::read(root.join(format!("{index}.bins")))?;
            let (peaks, rest) = bins.as_chunks::<4>();
            ensure!(rest.is_empty(), "invalid energy data");
            let draft = selecta_engine::rhythm::detect(peaks, stride, n);
            writeln!(reply, "{}", serde_json::to_string(&draft)?)?;
        }
        return Ok(());
    }
    for row in io::stdin().lock().lines() {
        let (index, file): (usize, PathBuf) = serde_json::from_str(&row?)?;
        match extract(&root, index, &file) {
            Ok((n, stride)) => writeln!(reply, "{index} {n} {stride}")?,
            Err(_) => writeln!(reply, "{index} 0 0")?,
        }
        reply.flush()?;
    }
    Ok(())
}
