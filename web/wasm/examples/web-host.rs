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
//!
//!   web-host <dir> <seconds> relay <name> own <track.wav>
//!
//! plays only that track, at 174 BPM on deck A, and adds the commands for
//! `web/check-room.mjs`: `tap <side> <op> <value>` (on the next beat) and
//! `set <side> <op> <value>`, `frame`, `record` and `save <path>` (the master
//! and every committed event from then on), `friend` (a second desktop DJ
//! joins), `handoff` (the host passes the clock to the friend), `remove`
//! (the friend leaves and the room code changes), `invite`. It prints every
//! committed event as `EVENT <json>`.
use anyhow::{Context, Result};
use selecta_engine::{Actor, Change, Event, Op};
use selecta_room::{
    Library,
    stage::{Access, Lead, Manage, Playout, listen::host::Host},
};
use std::{
    io::{BufRead, Write},
    path::PathBuf,
    sync::{Arc, Mutex, mpsc},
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
    let own = match args.next().as_deref() {
        Some("own") => Some(PathBuf::from(args.next().context(usage)?)),
        _ => None,
    };
    let lib = Library::default();
    let own = match own {
        Some(path) => {
            let mut a = selecta_engine::scan(&path)?;
            a.marks.bpm = 174.;
            a.marks.grid = 0.;
            a.marks.cue = 0.;
            a.tagged = true;
            Some(a)
        }
        None => None,
    };
    // Optional fixture outside the browser's imported music folder.
    let shared = if let Some(path) = args.next() {
        let mut e = selecta_engine::scan(std::path::Path::new(&path))?;
        e.marks.bpm = 174.;
        e.tagged = true;
        e.has_grid = true;
        lib.entries.write().insert(e.id, e.clone());
        Some(e)
    } else {
        None
    };
    let mut advertised = vec![];
    let host = if let Some(a) = &own {
        lib.entries.write().insert(a.id, a.clone());
        let host = Host::start(lib, Playout::Internet, listing.is_some())?;
        // Recorded from before deck A loads, so its events render it again.
        *host.master.lock() = Some((0, vec![]));
        host
    } else {
        let crate_dir = dir.join("crate");
        selecta_engine::demo::generate(&crate_dir)?;
        let ids = lib.demos(&crate_dir)?;
        let entry = |i: usize| lib.entries.read()[&ids[i]].clone();
        let (a, b) = (entry(0), entry(1));
        let host = Host::start(lib, Playout::Internet, listing.is_some())?;
        host.play(&a, &b)?;
        host
    };
    let s = &host.session;
    // Every committed event, as it is queued (at least one lead ahead).
    let events: Arc<Mutex<(bool, Vec<Event>)>> = Arc::default();
    {
        let (live, log) = (s.live.clone(), events.clone());
        thread::spawn(move || {
            let mut seen = 0;
            loop {
                let fresh: Vec<Event> =
                    live.lock().mix.pending().filter(|e| e.seq > seen).collect();
                for e in fresh {
                    seen = e.seq;
                    let c = e.change;
                    println!(
                        "EVENT {}",
                        serde_json::json!({"seq": e.seq, "at": e.at, "who": e.who,
                            "op": c.op, "side": c.side, "value": c.value, "id": c.id})
                    );
                    let mut l = log.lock().unwrap();
                    if l.0 {
                        l.1.push(e);
                    }
                }
                let _ = std::io::stdout().flush();
                thread::sleep(Duration::from_millis(2));
            }
        });
    }
    if let Some(a) = &own {
        *events.lock().unwrap() = (true, vec![]);
        host.press(|_| Change::select(0, a.id, a.marks, 0))?;
        host.wait("deck A ready", 60., |s| {
            let v = s.status.lock().group.clone().unwrap_or_default();
            s.planned().decks[0].ready() && v.decks[0].as_ref().is_some_and(|x| !x.waiting)
        })?;
        host.press(|s| s.change(0, Op::Fader, 1.))?;
        host.press(|s| s.change(0, Op::Play, 0.))?;
    }
    let mut friend: Option<Host> = None;
    let mut notices = 0;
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
    let mut last_points = Vec::new();
    let (mut seen, mut asks, mut listeners) = (0, vec![], usize::MAX);
    while started.elapsed() < Duration::from_secs(seconds) {
        thread::sleep(Duration::from_millis(100));
        if own.is_none() && !b && started.elapsed() >= Duration::from_secs(seconds.min(120) / 2) {
            host.start_b()?;
            b = true;
            eprintln!("Deck B started");
        }
        // The demo edits last about two minutes. Keep both decks sounding.
        if own.is_none() && started.elapsed() >= Duration::from_secs(60 * minute) {
            minute += 1;
            for side in 0..2 {
                host.press(|s| s.change(side, Op::Seek, 4. * 48_000.))?;
            }
            eprintln!("Both decks back to 0:04");
        }
        {
            let st = s.status.lock();
            if st.notice != notices {
                notices = st.notice;
                println!("NOTICE {}", st.message);
            }
        }
        let Some(g) = s.status.lock().group.clone() else {
            continue;
        };
        if let Some(e) = &shared {
            use serde_json::json;
            let key = "a".repeat(64);
            for role in s.library_peers() {
                let index = json!({
                    "op":"index", "revision":1, "offset":0, "more":false,
                    "lists":[{"key":key,"title":"Host crate","browse":true,"dj":true,
                        "download":false,"contribute":false,"preview":false}]
                });
                if !advertised.contains(&role) && s.send_library(role, index).is_ok() {
                    advertised.push(role);
                }
            }
            for (role, msg) in s.drain_library() {
                if msg["op"] == "refresh" {
                    advertised.retain(|r| *r != role);
                }
                if msg["op"] == "fetch" && msg["key"] == key {
                    let page = json!({
                        "op":"page","revision":1,"key":key,"offset":0,"next":null,
                        "tracks":[{"id":e.id,"title":"Shared demo","artist":"Host","key":"",
                            "marks":e.marks,"tagged":true,"has_grid":true}]
                    });
                    s.send_library(role, page)?;
                }
            }
            for (role, side, id) in s.drain_library_loads() {
                if id == e.id {
                    s.approve_library_load(role, side, id)?;
                    println!("SHARED {role:?} {side}");
                }
            }
        }
        let name = |role| {
            g.people
                .iter()
                .find(|p| p.role == role)
                .map_or(String::new(), |p| p.name.clone())
        };
        let points: Vec<_> = g
            .pointers
            .iter()
            .map(|p| (p.role, p.seq, p.point))
            .collect();
        if points != last_points {
            for &(role, _, point) in &points {
                println!(
                    "POINTER {} {} {} {} {}",
                    point.target,
                    point.x,
                    point.y,
                    point.click,
                    name(role)
                );
            }
            if points.is_empty() {
                println!("POINTER CLEAR");
            }
            last_points = points;
        }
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
            let words: Vec<&str> = line.split_whitespace().collect();
            let change = |side: &str, op: &str, value: &str| -> Result<Change> {
                let side: usize = side.parse()?;
                let op: Op = serde_json::from_value(op.into())?;
                Ok(s.change(side, op, value.parse()?))
            };
            let friend_role = friend
                .as_ref()
                .map(|f| f.session.status.lock().role)
                .unwrap_or(Actor::Solo);
            let done = match words.as_slice() {
                ["tap", side, op, value] => change(side, op, value).and_then(|mut c| {
                    c.next_beat = true;
                    s.request(c)
                }),
                ["set", side, op, value] => change(side, op, value).and_then(|c| s.request(c)),
                ["pointer"] | ["pointer", _] => {
                    s.pointer(selecta_room::stage::Pointer {
                        target: words.get(1).map_or(Ok(123), |s| s.parse())?,
                        x: 225,
                        y: 430,
                        click: true,
                    });
                    Ok(())
                }
                ["frame"] => {
                    println!("FRAME {}", s.live.lock().mix.frame);
                    Ok(())
                }
                ["proofs", path] => {
                    let proofs = host.witness.lock().proofs.clone();
                    std::fs::write(path, serde_json::to_vec(&proofs).unwrap_or_default())
                        .map_err(Into::into)
                }
                ["invite"] => {
                    println!("INVITE {}", s.status.lock().invite);
                    Ok(())
                }
                ["record"] => {
                    *host.master.lock() = Some((0, vec![]));
                    *events.lock().unwrap() = (true, vec![]);
                    Ok(())
                }
                ["save", path] => (|| {
                    let (start, m) = host.master.lock().take().context("Not recording")?;
                    let log = std::mem::take(&mut *events.lock().unwrap()).1;
                    let raw: Vec<u8> = m.iter().flat_map(|x| x.to_le_bytes()).collect();
                    std::fs::write(format!("{path}.f32"), raw)?;
                    std::fs::write(
                        format!("{path}.json"),
                        serde_json::to_vec(&serde_json::json!({"start": start, "events": log}))?,
                    )?;
                    Ok(())
                })(),
                ["friend"] => {
                    let code = s.status.lock().invite.clone();
                    Host::join(Library::default(), &code, "Friend", 300.).map(|f| friend = Some(f))
                }
                ["handoff"] => (|| {
                    let f = friend.as_ref().context("No friend")?;
                    s.lead(Lead::Offer {
                        target: friend_role,
                    })?;
                    f.wait("offer", 15., |x| {
                        x.status
                            .lock()
                            .group
                            .as_ref()
                            .is_some_and(|g| g.timing.proposal.is_some())
                    })?;
                    let id = f
                        .session
                        .status
                        .lock()
                        .group
                        .as_ref()
                        .unwrap()
                        .timing
                        .proposal
                        .unwrap()
                        .id;
                    let t = Instant::now();
                    f.session.lead(Lead::Accept { id })?;
                    f.wait("handoff", 30., |x| {
                        x.status
                            .lock()
                            .group
                            .as_ref()
                            .is_some_and(|g| g.timing.proposal.is_none())
                    })?;
                    let st = f.session.status.lock();
                    let led = st.group.as_ref().and_then(|g| g.timing.leader) == Some(friend_role);
                    println!(
                        "HANDOFF {} after {} ms: {}",
                        if led { "done" } else { "aborted" },
                        t.elapsed().as_millis(),
                        st.message
                    );
                    anyhow::ensure!(led, "The handoff was aborted: {}", st.message);
                    Ok(())
                })(),
                ["remove"] => s.manage(Manage::Remove {
                    target: friend_role,
                    expected: Access::Member,
                }),
                ["accept"] => answer(true),
                ["decline"] => answer(false),
                ["reactions", "on"] => set(settings.requests, true),
                ["reactions", "off"] => set(settings.requests, false),
                ["requests", "on"] => set(true, settings.reactions),
                ["requests", "off"] => set(false, settings.reactions),
                ["unlist"] => s.manage(Manage::Listing { name: None }),
                _ => Err(anyhow::anyhow!("Unknown command {line}")),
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
