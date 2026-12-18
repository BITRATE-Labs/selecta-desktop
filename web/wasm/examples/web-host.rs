//! Headless desktop host for `web/check-audio.mjs` and `web/check-relay.mjs`.
//! Plays the generated demo crate, prints the invite, then writes the host's
//! per-second mixer digests with their wall times.
//!
//!   web-host <dir> <seconds>                 loopback room, direct invite
//!   web-host <dir> <seconds> relay <name>    clock registered with the relay
//!                                            in SELECTA_ROOMS_LOCAL, listed
//!                                            publicly as <name>
//!
//! In relay mode it reads commands on stdin, one per line: `accept`,
//! `decline` (the oldest request to play), `reactions on|off`,
//! `requests on|off`, `unlist`. It prints `REQUEST <name>`, `REACTED <kind>
//! <name>` and `LISTENERS <n>` as they happen.
use anyhow::{Context, Result};
use selecta_engine::Op;
use selecta_room::{
    Library,
    stage::{Access, Manage, Playout, listen::host::Host},
};
use std::{
    io::{BufRead, Write},
    path::PathBuf,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let usage = "web-host <dir> <seconds> [relay <name>]";
    let dir = PathBuf::from(args.next().context(usage)?);
    let seconds: u64 = args.next().context(usage)?.parse()?;
    let listing = match args.next().as_deref() {
        Some("relay") => Some(args.next().context(usage)?),
        _ => None,
    };
    let crate_dir = dir.join("crate");
    selecta_engine::demo::generate(&crate_dir)?;
    let lib = Library::default();
    let ids = lib.demos(&crate_dir)?;
    let entry = |i: usize| lib.entries.read()[&ids[i]].clone();
    let (a, b) = (entry(0), entry(1));
    let host = Host::start(lib, Playout::Internet, listing.is_some())?;
    host.play(&a, &b)?;
    let s = &host.session;
    if let Some(name) = &listing {
        s.manage(Manage::Listing {
            name: Some(name.clone()),
        })?;
        host.wait("listed", 15., |s| {
            s.status
                .lock()
                .group
                .as_ref()
                .is_some_and(|g| g.settings.listed == "Listed")
        })?;
    }
    println!("INVITE {}", host.invite);
    std::io::stdout().flush()?;
    let (tx, commands) = mpsc::channel::<String>();
    if listing.is_some() {
        thread::spawn(move || {
            for line in std::io::stdin().lock().lines().map_while(Result::ok) {
                let _ = tx.send(line);
            }
        });
    }
    let started = Instant::now();
    let mut b = false;
    let mut minute = 1;
    let (mut seen, mut asks, mut listeners) = (0, vec![], usize::MAX);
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
            for side in 0..2 {
                host.press(|s| s.change(side, Op::Seek, 4. * 48_000.))?;
            }
            eprintln!("Both decks back to 0:04");
        }
        let Some(g) = s.status.lock().group.clone() else {
            continue;
        };
        let name = |role| {
            g.people
                .iter()
                .find(|p| p.role == role)
                .map_or(String::new(), |p| p.name.clone())
        };
        let last = seen;
        for r in g.reactions.iter().filter(|r| r.id > last) {
            println!("REACTED {:?} {}", r.kind, name(r.role));
            seen = r.id;
        }
        if g.requests != asks {
            for r in g.requests.iter().filter(|r| !asks.contains(r)) {
                println!("REQUEST {}", name(*r));
            }
            asks = g.requests.clone();
        }
        let count = g
            .people
            .iter()
            .filter(|p| p.access == Access::Listener && p.connected)
            .count();
        if count != listeners {
            listeners = count;
            println!("LISTENERS {count}");
        }
        std::io::stdout().flush()?;
        let settings = g.settings.clone();
        while let Ok(line) = commands.try_recv() {
            let answer = |accept| -> Result<()> {
                let target = *asks.first().context("No request to answer")?;
                s.manage(Manage::Answer { target, accept })
            };
            let set = |requests, reactions| {
                s.manage(Manage::Settings {
                    requests,
                    reactions,
                })
            };
            let done = match line.trim() {
                "accept" => answer(true),
                "decline" => answer(false),
                "reactions on" => set(settings.requests, true),
                "reactions off" => set(settings.requests, false),
                "requests on" => set(true, settings.reactions),
                "requests off" => set(false, settings.reactions),
                "unlist" => s.manage(Manage::Listing { name: None }),
                other => Err(anyhow::anyhow!("Unknown command {other}")),
            };
            match done {
                Ok(()) => println!("OK {}", line.trim()),
                Err(e) => println!("ERROR {e:#}"),
            }
        }
    }
    let proofs = host.witness.lock().proofs.clone();
    std::fs::write(dir.join("host.json"), serde_json::to_vec(&proofs)?)?;
    println!("DONE");
    Ok(())
}
