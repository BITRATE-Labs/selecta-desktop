//! Inspect generated fixtures using exactly the import and deck path.
use anyhow::{Context, Result, ensure};
use selecta_engine::take::{Audition, Live};
use selecta_engine::*;
use serde_json::json;
use std::{env, fs, path::PathBuf};
// Compare every headphone frame to the same decoded offset a deck plays.
// Start at a fractional resampling phase and include the last trimmed packet.
fn listen(entry: &Entry, expected: Option<&Clip>) -> Result<serde_json::Value> {
    let n = verified_frames_while(entry, &|| true)?;
    let start = n / 3 + usize::from(n > 3);
    let excerpt = FileExcerpt::decode(entry, start as u32, &|| true)?;
    ensure!(
        excerpt.frames() == n && expected.is_none_or(|c| c.frames() == n),
        "Duration mismatch"
    );
    let mut live = Live::default();
    live.mix.phones.level = 1.;
    live.audition = Some(Audition::excerpt(&excerpt, 1, true)?);
    let frames = (n - start).min(12 * RATE as usize);
    let mut out = [Output::default(); BLOCK];
    let mut max_error = 0f32;
    let mut energy = 0f64;
    for i in (0..frames).step_by(BLOCK) {
        ensure!(
            live.audition.as_ref().and_then(Audition::position) == Some((start + i) as u32),
            "Wrong preview position"
        );
        let count = (frames - i).min(BLOCK);
        live.render(&mut out[..count]);
        for (j, frame) in out[..count].iter().enumerate() {
            ensure!(frame.master == [0.; 2], "Headphone preview reached master");
            let pos = i + j;
            let edge = pos.min(frames - pos - 1).min(192) as f32 / 192.;
            for (ch, &sample) in frame.phones.iter().enumerate() {
                energy += f64::from(sample).powi(2);
                if let Some(c) = expected {
                    let reference = (c.data[start + pos][ch] * 0.65 * edge).clamp(-1., 1.);
                    max_error = max_error.max((reference - sample).abs());
                }
            }
        }
    }
    ensure!(energy > 0. && max_error <= 1e-6, "Preview audio mismatch");
    ensure!(
        live.audition
            .as_ref()
            .and_then(Audition::position)
            .is_none(),
        "Preview overran its end"
    );
    Ok(
        json!({"frames":n,"start":start,"heard":frames,"master_leak":false,"max_error":expected.map(|_|max_error)}),
    )
}

fn main() -> Result<()> {
    let root = PathBuf::from(
        env::args_os()
            .nth(1)
            .context("Pass a generated audio fixture directory")?,
    );
    let mode = env::args().nth(2).unwrap_or_default();
    let segments = mode == "--segments";
    let mut out = Vec::new();
    for path in fs::read_dir(root)? {
        let path = path?.path();
        if !music_file(&path) {
            continue;
        }
        let name = path.file_name().unwrap().to_string_lossy();
        if mode == "--listen-only" {
            let excerpt = listen(&scan(&path)?, None)?;
            out.push(json!({"file":name,"excerpt":excerpt}));
            continue;
        }
        let mut meta = serde_json::Value::Null;
        let result = scan(&path).and_then(|e| {
            meta=json!({"artist":e.artist,"title":e.title,"key":e.key,"bpm":e.marks.bpm,"tagged":e.tagged});
            let clip = decode(&e)?;
            let excerpt = (mode == "--excerpts").then(|| listen(&e, Some(&clip))).transpose()?;
            Ok((clip, excerpt))
        });
        match result {
            Err(e) => out.push(json!({"file":name,"error":e.to_string()})),
            Ok((c, excerpt)) => {
                let n = c.data.len();
                let mut mixer = Mixer::default();
                mixer.board.decks[0] = Deck {
                    id: c.id,
                    rev: 1,
                    length: n,
                    playing: true,
                    ..Default::default()
                };
                mixer.clips[0] = Some(c);
                let mut heard = Vec::new();
                let mut buf = [Output::default(); BLOCK];
                if segments && n > BLOCK * 2 {
                    let mut samples = Vec::new();
                    for pos in [0, n / 2, n - BLOCK] {
                        mixer.board.decks[0].pos = pos as f64;
                        mixer.render(&mut buf);
                        samples.push(json!({"frame":pos,"first":buf[0].a,"last":buf[BLOCK-1].a}));
                    }
                    out.push(json!({"file":name,"frames":n,"ended":!mixer.board.decks[0].playing,"samples":samples}));
                    continue;
                }
                while heard.len() < n {
                    let step = BLOCK.min(n - heard.len());
                    mixer.render(&mut buf[..step]);
                    heard.extend(buf[..step].iter().map(|x| x.a));
                }
                let mut data = Vec::with_capacity(n * 8);
                for sample in heard.iter().flatten() {
                    data.extend(sample.to_le_bytes())
                }
                fs::write(path.with_file_name(format!("{name}.f32")), data)?;
                out.push(json!({"file":name,"frames":n,"ended":!mixer.board.decks[0].playing,"tags":meta,"excerpt":excerpt}))
            }
        }
    }
    println!("{}", serde_json::to_string_pretty(&out)?);
    Ok(())
}
