//! The browser's practice mix, rendered again by the native engine, for
//! `web/check-practice.mjs`. Reads the events the browser desk committed and
//! submits each person's change at the same mixer frame to a native session
//! on the same demo crate and, if given, the same music folder (read from
//! disk by the desktop's decoder). The browser hands each load its clip; here
//! the same files are decoded before the load is submitted. Renders the same
//! 128-frame quanta from frame 0 and writes the master and the per-second
//! digests the listener check compares.
//!
//!   practice-replay <capture.json> <frames> <out-dir> [music-dir]
use anyhow::{Context, Result, ensure};
use selecta_desk::preferences::Settings;
use selecta_engine::{Actor, Event, Op, Output, demo};
use selecta_room::{Faults, Library, Session, stage::listen::Witness};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let usage = "practice-replay <capture.json> <frames> <out-dir> [music-dir]";
    let capture: Value = serde_json::from_slice(&fs::read(args.next().context(usage)?)?)?;
    let frames: u64 = args.next().context(usage)?.parse()?;
    let out = PathBuf::from(args.next().context(usage)?);
    let start = capture["start"].as_u64().context("No start frame")?;
    let events: Vec<Event> = serde_json::from_value(capture["events"].clone())?;
    let crate_dir = out.join("crate");
    demo::generate(&crate_dir)?;
    let lib = Library::default();
    lib.demos(&crate_dir)?;
    if let Some(music) = args.next() {
        let (count, errors) = lib.import(music.as_ref())?;
        ensure!(errors.is_empty(), "Unreadable music: {errors:?}");
        println!("{count} tracks in {music}");
    }
    // A fresh browser profile: default deck settings.
    let faults = Faults {
        scripted: true,
        ..Default::default()
    };
    let s = Session::polled(lib.clone(), Settings::default().offline(), faults);
    let mut block = vec![Output::default(); 128];
    let mut witness = Witness::default();
    let mut master = Vec::new();
    let mut next = 0;
    let mut frame = 0;
    while frame < start + frames {
        while next < events.len() && events[next].at < frame + 128 {
            let e = events[next];
            // Loads become ready by themselves, as in the browser.
            if e.who != Actor::System {
                if e.change.op == Op::Select {
                    lib.load(e.change.id)?;
                }
                let mut change = e.change;
                change.next_beat = false;
                s.submit(change, Some(e.at), false)?;
                s.pump();
            }
            next += 1;
        }
        s.pump();
        let mut live = s.live.lock();
        let from = live.mix.frame;
        live.render(&mut block);
        let to = live.mix.frame;
        drop(live);
        if frame >= start {
            witness.note(from, to, &block, frame);
        }
        // From exactly `start`, which need not begin a quantum (a room's
        // recording starts where its output was).
        let skip = start.saturating_sub(frame).min(128) as usize;
        master.extend(block[skip..].iter().flat_map(|o| o.master));
        frame += 128;
    }
    let status = s.status.lock().clone();
    ensure!(
        status.blocked == 0,
        "The native session refused a change: {}",
        status.message
    );
    let raw: Vec<u8> = master.iter().flat_map(|x| x.to_le_bytes()).collect();
    fs::write(out.join("native.f32"), raw)?;
    fs::write(
        out.join("native.json"),
        serde_json::to_vec(&json!({"proofs": witness.proofs}))?,
    )?;
    fs::remove_dir_all(crate_dir)?;
    println!("rendered {} frames from {start}", master.len() / 2);
    Ok(())
}
