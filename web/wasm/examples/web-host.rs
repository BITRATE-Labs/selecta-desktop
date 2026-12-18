//! Headless desktop host for `web/check-audio.mjs`. Plays the generated demo
//! crate in a loopback room, prints the direct invite, then writes the
//! host's per-second mixer digests with their wall times.
use anyhow::{Context, Result};
use selecta_engine::Op;
use selecta_room::{
    Library,
    stage::{Playout, listen::host::Host},
};
use std::{
    io::Write,
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let dir = PathBuf::from(args.next().context("web-host <dir> <seconds>")?);
    let seconds: u64 = args.next().context("seconds")?.parse()?;
    let crate_dir = dir.join("crate");
    selecta_engine::demo::generate(&crate_dir)?;
    let lib = Library::default();
    let ids = lib.demos(&crate_dir)?;
    let entry = |i: usize| lib.entries.read()[&ids[i]].clone();
    let (a, b) = (entry(0), entry(1));
    let host = Host::start(lib, Playout::Internet)?;
    host.play(&a, &b)?;
    println!("INVITE {}", host.invite);
    std::io::stdout().flush()?;
    let started = Instant::now();
    let mut b = false;
    let mut minute = 1;
    while started.elapsed() < Duration::from_secs(seconds) {
        thread::sleep(Duration::from_millis(100));
        if !b && started.elapsed() >= Duration::from_secs(seconds.min(120) / 2) {
            host.start_b()?;
            b = true;
            eprintln!("Deck B started");
        }
        // The demo edits last about two minutes. Keep both decks sounding.
        if started.elapsed() >= Duration::from_secs(60 * minute) {
            minute += 1;
            let s = &host.session;
            for side in 0..2 {
                s.request(s.change(side, Op::Seek, 4. * 48_000.))?;
            }
            eprintln!("Both decks back to 0:04");
        }
    }
    let proofs = host.witness.lock().proofs.clone();
    std::fs::write(dir.join("host.json"), serde_json::to_vec(&proofs)?)?;
    println!("DONE");
    Ok(())
}
