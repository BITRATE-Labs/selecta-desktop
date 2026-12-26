//! The sound rows a Stage page would receive while a WAV plays, as JSON lines.
//! Scripts/shader-lab.mjs renders shaders from them.
//!   cargo run --release -p selecta-engine --example stage-sound -- in.wav > out.jsonl
use selecta_engine::{Output, RATE, spectrum};
use serde_json::json;
use std::io::Write;

fn main() -> anyhow::Result<()> {
    let path = std::env::args().nth(1).expect("a WAV file");
    let mut wav = hound::WavReader::open(path)?;
    anyhow::ensure!(
        wav.spec().sample_rate == RATE && wav.spec().channels == 2,
        "48 kHz stereo only"
    );
    let samples: Vec<f32> = match wav.spec().sample_format {
        hound::SampleFormat::Float => wav.samples::<f32>().collect::<Result<_, _>>()?,
        hound::SampleFormat::Int => wav
            .samples::<i16>()
            .map(|s| s.map(|s| f32::from(s) / 32768.))
            .collect::<Result<_, _>>()?,
    };
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    let mut tap = spectrum::Tap::default();
    let mut block = spectrum::buffer();
    tap.read(false, &mut block);
    let mut last = tap.head();
    // The app sends a state event every 33 ms.
    for (i, part) in samples.chunks(1584 * 2).enumerate() {
        let frames: Vec<Output> = part
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&master| Output {
                master,
                ..Output::default()
            })
            .collect();
        tap.write(&frames);
        tap.read(false, &mut block);
        let sound = spectrum::listen(&block, tap.head(), last);
        last = tap.head();
        let row = json!({
            "at": i * 1584 + frames.len(),
            "spectrum": spectrum::measure(&block).bands,
            "sound": sound,
        });
        writeln!(out, "{row}")?;
    }
    Ok(())
}
