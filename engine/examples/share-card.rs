//! Supply Scripts/share-card.mjs with the desk waveform of the first built-in demo.
use selecta_engine::{Clip, Id, bars, demo};
use std::io::{self, Write};

fn main() -> anyhow::Result<()> {
    let frames = demo::study(0)?.1;
    let mut out = io::stdout().lock();
    // Four bars before and after the first drop, in the same units as drawWave.
    for n in [frames.len() as u64, demo::marks(0).drop as u64, bars(4.)] {
        out.write_all(&u32::try_from(n)?.to_le_bytes())?;
    }
    out.write_all(&Clip::new(Id([0; 32]), frames).wave())?;
    Ok(())
}
