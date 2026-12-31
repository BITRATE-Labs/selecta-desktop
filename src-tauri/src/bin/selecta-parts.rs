//! The optional worker has no device, library or network connection.
//! One bounded raw stereo segment arrives on stdin. stdout carries the
//! drums, vocals and bass estimates. Other is the exact residual.
use anyhow::{Context, Result, ensure};
use ort::{session::Session, value::TensorRef};
use selecta_engine::{RATE, Stereo, detail::*, rate};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

fn verify(path: &Path, digest: &str) -> Result<()> {
    let mut hash = Sha256::new();
    std::io::copy(&mut fs::File::open(path)?, &mut hash)?;
    ensure!(
        hex::encode(hash.finalize()) == digest,
        "The stem engine needs to be repaired"
    );
    Ok(())
}
fn open(root: &Path, automatic: bool) -> Result<Session> {
    let dll = root.join("onnxruntime.dll");
    let model = root.join("htdemucs_fixed.onnx");
    verify(
        &dll,
        "b95efb2113b603bbbf3f191061c5516a871ed546893c820e4f3b7b6c358dbf2a",
    )?;
    verify(
        &model,
        "2695ac0db46a069085d855d8422ebc4a17717089e1dbccf91181de76b68ab94d",
    )?;
    ort::init_from(dll)?
        .with_name("Selecta local separation")
        .commit();
    session(&model, automatic)
}
fn thread_count(logical: usize, automatic: bool) -> usize {
    (logical / 3).clamp(1, if automatic { 2 } else { 4 })
}
fn session(model: &Path, automatic: bool) -> Result<Session> {
    let logical = std::thread::available_parallelism().map_or(1, usize::from);
    let threads = thread_count(logical, automatic);
    // On this fixed graph, the default runtime optimizer uses several GiB
    // more working memory than direct evaluation. The expensive constant
    // window sum is already baked into the artifact at packaging time.
    let session = Session::builder()?
        .with_optimization_level(ort::session::builder::GraphOptimizationLevel::Disable)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        // Asking Windows for fresh pages for every tensor costs as much time
        // as the model. An arena reuses them, for about 150 MiB more. A
        // memory-pattern plan would double that memory and gain nothing.
        .with_execution_providers([ort::ep::CPU::default().with_arena_allocator(true).build()])
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .with_memory_pattern(false)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .with_intra_threads(threads)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .with_inter_threads(1)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .with_intra_op_spinning(false)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .commit_from_file(model)?;
    Ok(session)
}
fn estimate(session: &mut Session, input: &[Stereo]) -> Result<Vec<u8>> {
    let audio = rate::offline(input, RATE, MODEL_RATE);
    let n = MODEL_FRAMES;
    ensure!(audio.len() == n, "Wrong model input size");
    let mut data = vec![0_f32; n * 2];
    for (k, s) in audio.iter().enumerate() {
        data[k] = s[0];
        data[n + k] = s[1];
    }
    let wave = TensorRef::from_array_view(([1, 2, n], data.as_slice()))?;
    let result = session.run(ort::inputs!["mix"=>wave])?;
    let (dims, out) = result
        .get("stems")
        .context("No stem output")?
        .try_extract_tensor::<f32>()?;
    ensure!(
        **dims == [1, 4, 2, n as i64] && out.len() == 8 * n,
        "Wrong model output size"
    );
    let part = |base: usize| -> Vec<Stereo> {
        let samples: Vec<_> = (0..n).map(|i| [out[base + i], out[base + n + i]]).collect();
        rate::offline(&samples, MODEL_RATE, RATE)
    };
    // HTDemucs order is drums, bass, other, vocals. Keep the sum exact.
    let drums = part(0);
    let bass = part(2 * n);
    let voice = part(6 * n);
    let mut bytes = Vec::with_capacity(BYTES);
    for j in CONTEXT - EDGE..CONTEXT + CHUNK + EDGE {
        for x in drums[j].into_iter().chain(voice[j]).chain(bass[j]) {
            ensure!(x.is_finite(), "Invalid separation");
            bytes.extend_from_slice(&((x * SCALE).round() as i16).to_le_bytes());
        }
    }
    Ok(bytes)
}
#[test]
#[ignore = "build-time comparison against the pinned upstream model on CPU"]
fn prepared_model_matches_original_at_the_first_drop() -> Result<()> {
    use std::time::Instant;
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../work/StemEngine");
    let source = root.join("htdemucs_fp16weights.onnx");
    verify(
        &source,
        "d05c269d0178d2a72ad484b10b11dd370193fc923201c3b27a99f848745db70a",
    )?;
    let start = CHUNK * 7 - CONTEXT;
    let mut i = 0;
    let mut input = Vec::with_capacity(WINDOW);
    selecta_engine::demo::synth(0, start + WINDOW + 4800, |s| {
        if (start..start + WINDOW).contains(&i) {
            input.push(s.map(|v| v as f32 / 32768.));
        }
        i += 1;
        Ok(())
    })?;
    let before = Instant::now();
    let packaged = estimate(&mut open(&root, false)?, &input)?;
    let faster = before.elapsed();
    let reference = Instant::now();
    let original = estimate(&mut session(&source, false)?, &input)?;
    assert_eq!(original.len(), BYTES);
    ensure!(
        packaged == original,
        "The packaged estimate differs from the upstream result"
    );
    println!(
        "{} bytes identical at the first drop, packaged {faster:?}, upstream {:?}, SHA-256 {}",
        BYTES,
        reference.elapsed(),
        hex::encode(Sha256::digest(&packaged))
    );
    Ok(())
}
#[test]
fn automatic_stems_leave_room_for_live_playback() {
    for (logical, background, full) in [(1, 1, 1), (4, 1, 1), (8, 2, 2), (9, 2, 3), (32, 2, 4)] {
        assert_eq!(thread_count(logical, true), background);
        assert_eq!(thread_count(logical, false), full);
    }
}

fn main() -> Result<()> {
    ensure!(
        std::env::args().nth(1).as_deref() == Some("--local-stems-v2"),
        "Start from the deck's Stems menu"
    );
    let exe = std::env::current_exe()?;
    let automatic = std::env::args().nth(2).as_deref() == Some("--automatic");
    let mut session = open(exe.parent().context("Missing directory")?, automatic)?;
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout().lock();
    let mut bytes = vec![0; WINDOW * 8];
    loop {
        if input.read(&mut bytes[..1])? == 0 {
            return Ok(());
        }
        input.read_exact(&mut bytes[1..])?;
        let pcm = bytes
            .as_chunks::<8>()
            .0
            .iter()
            .map(|v| {
                [
                    f32::from_le_bytes(v[..4].try_into().unwrap()),
                    f32::from_le_bytes(v[4..].try_into().unwrap()),
                ]
            })
            .collect::<Vec<_>>();
        let block = estimate(&mut session, &pcm)?;
        output.write_all(&block)?;
        output.flush()?;
    }
}
