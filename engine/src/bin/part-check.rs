//! Listen to the actual channel outputs and time the same four-deck renderer
//! with 5 ms blocks. This is a local processing measurement, not USB latency.
use anyhow::{Context, Result, ensure};
use selecta_engine::*;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::Instant,
};

const HOP: usize = 240;
type Sources = Vec<(Entry, Arc<Clip>)>;
fn loaded(sources: &Sources, count: usize) -> Mixer {
    let mut mix = Mixer::default();
    for (i, (edit, clip)) in sources.iter().enumerate().take(count) {
        mix.clips[i] = Some(clip.clone());
        mix.board.decks[i] = Deck {
            id: edit.id,
            length: clip.data.len(),
            marks: edit.marks,
            rev: 1,
            starts: 1,
            pos: edit.marks.drop,
            playing: true,
            fader: 1.,
            ..Default::default()
        }
    }
    mix.board.master = 0.75;
    mix
}
fn listen(sources: &Sources, dest: &Path) -> Result<()> {
    let mut mix = loaded(sources, 1);
    // Write the left and right channels as returned from the renderer, with
    // no gain adjustment. This lets a second program add the three parts.
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut writer = hound::WavWriter::create(dest.join("Parts.wav"), spec)?;
    let mut rows = vec![];
    let mut start = 0;
    let mut out = vec![Output::default(); bars(2.) as usize];
    let mut notes = String::from(
        "# Listen to the part controls\n\nOpen [Parts.wav](Parts.wav). Each pass starts at the same drop in Glass Orchard. The demo is instrumental. Listen for the lead synth in the vocal estimate and percussion in the drums. You can hear where one part spills into another. The last pass plays the three estimates on separate decks.\n\n| Start | What plays |\n| --- | --- |\n",
    );
    for (label, bits) in [
        ("Original", 7),
        ("Drums", 1),
        ("Vocal estimate", 2),
        ("Instruments and bass", 4),
        ("Three parts together", 0),
    ] {
        mix.reset();
        let (entry, clip) = &sources[0];
        for (i, mask) in (if bits == 0 { vec![1, 2, 4] } else { vec![bits] })
            .into_iter()
            .enumerate()
        {
            mix.clips[i] = Some(clip.clone());
            mix.board.decks[i] = Deck {
                id: entry.id,
                rev: 1,
                length: clip.data.len(),
                pos: entry.marks.drop,
                marks: entry.marks,
                fader: 1.,
                playing: true,
                parts: mask,
                starts: 1,
                ..Default::default()
            };
        }
        mix.board.master = 0.75;
        let peak = mix.render(&mut out).master;
        ensure!(
            peak > 0.001 && peak < 0.99,
            "Check output level for {label}"
        );
        for v in &out {
            for s in v.master {
                writer.write_sample(s)?;
            }
        }
        rows.push(json!({"label":label,"start":start,"frames":out.len(),"peak":peak}));
        notes.push_str(&format!("| {:.2} s | {label} |\n", start as f64 / HZ));
        start += out.len();
    }
    writer.finalize()?;
    let (entry, _) = &sources[0];
    fs::write(dest.join("Listening.md"), notes)?;
    fs::write(
        dest.join("parts.json"),
        serde_json::to_vec_pretty(
            &json!({"source":entry.id,"drop":entry.marks.drop,"gain":0.75,"segments":rows}),
        )?,
    )?;
    Ok(())
}

fn run(sources: &Sources, decks: usize, changed: bool) -> Result<Value> {
    let mut mix = loaded(sources, decks);
    for (i, d) in mix.board.decks.iter_mut().enumerate().take(decks) {
        d.pitch = [-3.4, 1.5, -1.9, 2.9][i];
        d.fader = 0.44;
        d.lock = true;
        d.key_shift = [1, -3, 2, -2][i];
        d.color = [-0.47, 0.39, 0.21, -0.37][i];
        if changed {
            d.part_eq = true;
            d.parts = [5, 6, 3, 7][i];
            d.low = 0.8;
        }
    }
    mix.board.fx = ColorFx::Filter;
    mix.board.beat_fx.on = true;
    if changed {
        mix.board.beat_fx.parts = 2
    }
    let mut block = [Output::default(); HOP];
    let frames = HOP * 2400;
    let mut samples = Vec::with_capacity(frames / HOP);
    let mut peak = 0f32;
    for _ in 0..frames / HOP {
        let then = Instant::now();
        let level = mix.render(&mut block);
        samples.push(then.elapsed().as_nanos() as u64);
        peak = peak.max(level.master);
    }
    ensure!(
        peak > 0.001 && block.iter().all(|o| o.master.iter().all(|v| v.is_finite())),
        "No signal"
    );
    let first = samples[0];
    samples.sort_unstable();
    let ns = samples.iter().sum::<u64>() as f64;
    let budget = 1e9 * HOP as f64 / HZ;
    let at = |pct: usize| samples[(samples.len() - 1) * pct / 100] as f64 / 1e6;
    Ok(
        json!({"decks":decks,"parts":changed,"blockFrames":HOP,"frames":frames,"blockBudgetMs":budget/1e6,
        "firstMs":first as f64/1e6,"medianMs":at(50),"p95Ms":at(95),"p99Ms":at(99),"maxMs":at(100),
        "overBudget":samples.iter().filter(|&&n|n as f64>budget).count(),"speed":frames as f64/HZ*1e9/ns,"peak":peak}),
    )
}
fn main() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let root = PathBuf::from(args.next().context("part-check <crate> <out>")?);
    let dest = PathBuf::from(args.next().context("output directory")?);
    fs::create_dir_all(&dest)?;
    let items: Vec<Entry> = serde_json::from_slice(&fs::read(root.join("crate.json"))?)?;
    let mut sources = vec![];
    for title in demo::TITLES {
        let mut entry = items
            .iter()
            .find(|e| e.title == title)
            .context("Missing demo")?
            .clone();
        entry.path = root.join(entry.path);
        let clip = decode(&entry)?;
        sources.push((entry, clip));
    }
    listen(&sources, &dest)?;
    let mut rows = vec![];
    for (n, parts) in [(4, false), (1, true), (2, true), (4, true)] {
        let row = run(&sources, n, parts)?;
        println!("{row}");
        rows.push(row);
    }
    fs::write(
        dest.join("processing.json"),
        serde_json::to_vec_pretty(&rows)?,
    )?;
    Ok(())
}
