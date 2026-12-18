//! Short, repeatable listening comparison. Every pass uses the same
//! two bars of one original edit. The signal comes from Mixer::render.
use anyhow::{Context, Result, ensure};
use selecta_engine::*;
use std::{fs, path::PathBuf};

fn main() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let crate_dir = PathBuf::from(args.next().context("listen <crate> <directory>")?);
    let dest = PathBuf::from(args.next().context("output folder")?);
    fs::create_dir_all(&dest)?;
    let tracks: Vec<Entry> = serde_json::from_slice(&fs::read(crate_dir.join("crate.json"))?)?;
    let mut edit = tracks
        .into_iter()
        .find(|e| e.title == demo::TITLES[0])
        .context("Glass Orchard")?;
    edit.path = crate_dir.join(edit.path);
    let clip = decode(&edit)?;
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    // Both reels and all individual comparisons share the same unprocessed
    // two bars. Leave the master gain alone, including on quiet effects.
    let render = |fx: ColorFx, amount: f32, beat: BeatFx| -> Result<Pass> {
        let mut m = Mixer::default();
        m.clips[0] = Some(clip.clone());
        m.board.decks[0] = Deck {
            id: edit.id,
            length: clip.data.len(),
            playing: true,
            pos: edit.marks.drop,
            marks: edit.marks,
            rev: 1,
            starts: 1,
            color: amount,
            ..Default::default()
        };
        m.board.master = 0.74;
        m.board.fx = fx;
        m.board.beat_fx = beat;
        let mut out = vec![Output::default(); bars(2.) as usize];
        m.render(&mut out);
        let mut peak = 0f32;
        let mut energy = 0f64;
        let mut samples = Vec::with_capacity(out.len() * 2);
        for (i, frame) in out.iter().enumerate() {
            let edge = (i.min(out.len() - i - 1) as f32 / 160.).min(1.);
            for s in frame.master {
                peak = peak.max(s.abs());
                energy += s as f64 * s as f64;
                samples.push((s * edge * 32767.).round() as i16);
            }
        }
        ensure!(
            peak < 1. && energy > 1.,
            "Invalid signal {fx:?} {amount} {beat:?} {peak}"
        );
        let rms = (energy / samples.len() as f64).sqrt();
        Ok(Pass { samples, peak, rms })
    };
    let mut reel = hound::WavWriter::create(dest.join("Color.wav"), spec)?;
    let mut frames = 0;
    let mut report = vec![];
    let mut text = String::from(
        "# Hear the COLOR controls\n\nEach passage uses the same two bars from the drop in Glass Orchard. The first is dry. Then each effect plays first to the left of center and then to the right. Each separate WAV starts with the dry version. The source, fader and master settings stay the same throughout.\n\n| Sound | Left | Right |\n| --- | --- | --- |\n",
    );
    let mut clean = vec![];
    for (fx, a, b, low, high) in [
        (ColorFx::Off, 0., 0., "Dry", "Dry"),
        (
            ColorFx::Filter,
            -0.73,
            0.64,
            "Keep the lows",
            "Keep the highs",
        ),
        (ColorFx::Space, -0.94, 0.94, "Dark room", "Bright room"),
        (
            ColorFx::DubEcho,
            -0.85,
            0.90,
            "Dotted repeat",
            "Half-beat repeat",
        ),
        (ColorFx::Crush, -0.85, 0.76, "Fewer bits", "Slower samples"),
        (
            ColorFx::Pitch,
            -7. / 12.,
            7. / 12.,
            "Down seven semitones",
            "Up seven semitones",
        ),
        (ColorFx::Noise, -0.68, 0.54, "Dark noise", "Bright noise"),
    ] {
        let mut single = if fx == ColorFx::Off {
            None
        } else {
            let mut w = hound::WavWriter::create(
                dest.join(format!("{}.wav", fx.name().replace(' ', ""))),
                spec,
            )?;
            for v in &clean {
                w.write_sample(*v)?
            }
            Some(w)
        };
        text.push_str(&format!(
            "| {} ",
            if fx == ColorFx::Off {
                "Center"
            } else {
                fx.name()
            }
        ));
        for (amount, action) in [(a, low), (b, high)] {
            let Pass { samples, peak, rms } = render(fx, amount, BeatFx::default())?;
            let start = frames;
            frames += samples.len() / 2;
            for value in samples {
                reel.write_sample(value)?;
                if let Some(w) = &mut single {
                    w.write_sample(value)?
                } else {
                    clean.push(value);
                }
            }
            report.push(serde_json::json!({"fx":fx,"value":amount,"start":start,"end":frames,"peak":peak,"rms":rms}));
            text.push_str(&format!("| {:.2} s · {action} ", start as f64 / HZ));
            if fx == ColorFx::Off {
                text.push_str("| ");
                break;
            }
        }
        text.push_str("|\n");
        if let Some(w) = single {
            w.finalize()?
        }
    }
    reel.finalize()?;
    fs::write(dest.join("Listening.md"), text)?;
    fs::write(
        dest.join("levels.json"),
        serde_json::to_vec_pretty(&report)?,
    )?;
    println!(
        "{} stereo passages, {:.2}s",
        report.len(),
        frames as f64 / HZ
    );
    let mut beat_reel = hound::WavWriter::create(dest.join("BeatFX.wav"), spec)?;
    let mut index = vec![];
    let mut guide = String::from(
        "# Hear the Beat FX selector\n\nPlay [BeatFX.wav](BeatFX.wav) at a low volume. The first two bars are dry. Each position then plays the same drop in Glass Orchard at 174 BPM. The deck effect stays at half a beat and 75% depth with Color off. Each clip has a short edge fade. The order follows the selector. These are the app's effects.\n\n| Starts at | Position | Effect |\n| --- | --- | --- |\n",
    );
    let mut start = 0;
    for position in 0..=beat_fx::NAMES.len() {
        let setting = BeatFx {
            effect: position.saturating_sub(1) as u8,
            target: 0,
            step: 3,
            depth: 0.75,
            on: position != 0,
            elapsed: 0,
            parts: selecta_engine::parts::ALL,
        };
        let name = if setting.on { setting.name() } else { "Dry" };
        let Pass { samples, peak, rms } = render(ColorFx::Off, 0., setting)?;
        ensure!(
            setting.on != (samples == clean),
            "Unexpected dry signal for {name}"
        );
        let end = start + samples.len() / 2;
        for value in samples {
            beat_reel.write_sample(value)?;
        }
        index.push(serde_json::json!({"position":position,"name":name,"start":start,"end":end,"peak":peak,"rms":rms}));
        let label = if setting.on {
            position.to_string()
        } else {
            "Off".into()
        };
        guide.push_str(&format!(
            "| {:.2} s | {label} | {name} |\n",
            start as f64 / HZ
        ));
        start = end;
    }
    beat_reel.finalize()?;
    fs::write(dest.join("BeatFX.md"), guide)?;
    fs::write(dest.join("BeatFX.json"), serde_json::to_vec_pretty(&index)?)?;
    println!(
        "Dry plus {} Beat FX, {:.2}s",
        index.len() - 1,
        start as f64 / HZ
    );
    Ok(())
}

struct Pass {
    samples: Vec<i16>,
    peak: f32,
    rms: f64,
}
