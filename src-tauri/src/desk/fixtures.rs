//! Small, deterministic media for in-process desk tests.
use std::{fs, io::Write, path::Path};

/// Create two seconds of signed 16-bit mono PCM at 48 kHz.
pub(super) fn wav(path: &Path, period: u32) {
    let samples = 48000u32 * 2;
    let mut out = fs::File::create_new(path).unwrap();
    for piece in [
        &b"RIFF"[..],
        &(36 + samples * 2).to_le_bytes(),
        b"WAVEfmt ",
        &16u32.to_le_bytes(),
        &1u16.to_le_bytes(),
        &1u16.to_le_bytes(),
        &48000u32.to_le_bytes(),
        &96000u32.to_le_bytes(),
        &2u16.to_le_bytes(),
        &16u16.to_le_bytes(),
        b"data",
        &(samples * 2).to_le_bytes(),
    ] {
        out.write_all(piece).unwrap();
    }
    let pcm: Vec<u8> = (0..samples)
        .flat_map(|i| (((i % period) as i16 - 100) * 110).to_le_bytes())
        .collect();
    out.write_all(&pcm).unwrap();
}
