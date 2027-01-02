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
//! `decline` (the oldest request to play), `reactions on|off`, `cursors on|off`,
//! `requests on|off`, `list`, `unlist`. It prints `REQUEST <name>`, `REACTED <kind>
//! <name>` and `LISTENERS <n>` as they happen.
//!
//!   web-host <dir> <seconds> relay <name> own <track.wav>
//!
//! plays only that track, at 174 BPM on deck A, and adds the commands for
//! `web/check-room.mjs`: `tap <side> <op> <value>` (on the next beat) and
//! `set <side> <op> <value>`, `clear <side>`, `frame` (the mixer's frame, and deck A's
//! position and speed there), `save <path>` (the master), `people` (who is
//! connected), `friend` (a second desktop DJ joins), `handoff` (the host
//! passes the clock to the friend), `remove <name>` (that DJ leaves and the
//! room code changes), `invite`. It prints every committed event as
//! `EVENT <json>`. With `SELECTA_FRIEND_TRACK` set, that track is one from a
//! friend's Vault.
use anyhow::{Context, Result};
use selecta_engine::{Actor, Change, Entry, Event, Id, Op};
use selecta_room::{
    Library, Session,
    stage::{
        Access, Annotation, DeckTarget, Lead, Manage, Playout, Pointer, Reaction, View,
        listen::host::Host,
    },
};
use std::{
    io::{BufRead, Write},
    path::PathBuf,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

struct Fixture {
    dir: PathBuf,
    seconds: u64,
    listing: Option<String>,
    own: Option<Entry>,
    shared: Option<Entry>,
}
impl Fixture {
    fn parse() -> Result<Self> {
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
            Some(e)
        } else {
            None
        };

        Ok(Self {
            dir,
            seconds,
            listing,
            own,
            shared,
        })
    }

    fn start(&self) -> Result<Host> {
        let lib = Library::default();
        if let Some(e) = &self.shared {
            lib.entries.write().insert(e.id, e.clone());
        }
        let mut own = self.own.clone();
        let host = if let Some(a) = &mut own {
            if std::env::var_os("SELECTA_FRIEND_TRACK").is_some() {
                // As from a friend's Vault: only this load knows the track.
                let clip = selecta_engine::decode(a)?;
                a.title = "Friend row".into();
                *a = lib.offer_borrowed(0, a.clone(), clip, Id(rand::random()))?;
            } else {
                lib.entries.write().insert(a.id, a.clone());
            }
            let host = Host::start(lib, Playout::Internet, self.listing.is_some())?;
            // Recorded from before deck A loads.
            *host.master.lock() = Some((0, vec![]));
            host
        } else {
            let crate_dir = self.dir.join("crate");
            selecta_engine::demo::generate(&crate_dir)?;
            let ids = lib.demos(&crate_dir)?;
            let entry = |i: usize| lib.entries.read()[&ids[i]].clone();
            let (a, b) = (entry(0), entry(1));
            let host = Host::start(lib, Playout::Internet, self.listing.is_some())?;
            host.play(&a, &b)?;
            host
        };

        watch_events(&host.session);
        if let Some(a) = &own {
            host.press(|_| Change::select(0, a.id, a.marks, 0))?;
            host.wait("deck A ready", 60., |s| {
                let v = s.status.lock().group.clone().unwrap_or_default();
                s.planned().decks[0].ready() && v.decks[0].as_ref().is_some_and(|x| !x.waiting)
            })?;
            host.press(|s| s.change(0, Op::Fader, 1.))?;
            host.press(|s| s.change(0, Op::Play, 0.))?;
        }

        Ok(host)
    }
    fn announce(&self, host: &Host) -> Result<mpsc::Receiver<String>> {
        let s = &host.session;
        if let Some(name) = &self.listing {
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
        if self.listing.is_some() {
            thread::spawn(move || {
                for line in std::io::stdin().lock().lines().map_while(Result::ok) {
                    let _ = tx.send(line);
                }
            });
        }

        Ok(commands)
    }
}

fn watch_events(s: &Session) {
    // Every committed event, as it is queued (at least one lead ahead).
    let live = s.live.clone();
    thread::spawn(move || {
        let mut seen = 0;
        loop {
            let fresh: Vec<Event> = live.lock().mix.pending().filter(|e| e.seq > seen).collect();
            for e in fresh {
                seen = e.seq;
                let c = e.change;
                println!(
                    "EVENT {}",
                    serde_json::json!({"seq": e.seq, "at": e.at, "who": e.who,
                            "op": c.op, "side": c.side, "value": c.value, "id": c.id})
                );
            }
            let _ = std::io::stdout().flush();
            thread::sleep(Duration::from_millis(2));
        }
    });
}

#[derive(Default)]
struct Demo {
    started_b: bool,
    minute: u64,
}
impl Demo {
    fn update(&mut self, host: &Host, seconds: u64, time: Duration) -> Result<()> {
        if !self.started_b && time >= Duration::from_secs(seconds.min(120) / 2) {
            host.start_b()?;
            self.started_b = true;
            eprintln!("Deck B started");
        }
        // The demo edits last about two minutes. Keep both decks sounding.
        if time >= Duration::from_secs(60 * (self.minute + 1)) {
            self.minute += 1;
            for side in 0..2 {
                host.press(|s| s.change(side, Op::Seek, 4. * 48_000.))?;
            }
            eprintln!("Both decks back to 0:04");
        }

        Ok(())
    }
}

fn share(s: &Session, e: &Entry, advertised: &mut Vec<Actor>) -> Result<()> {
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

    Ok(())
}

#[derive(Default)]
struct Changes {
    notices: u64,
    last_points: Vec<(Actor, u32, Pointer)>,
    seen: u64,
    last_message: Option<(Actor, u64)>,
    last_chat: u64,
    last_pin: Option<(u64, usize)>,
    asks: Vec<Actor>,
    listeners: Option<usize>,
}
impl Changes {
    fn group(&mut self, s: &Session) -> Option<View> {
        let st = s.status.lock();
        if st.notice != self.notices {
            self.notices = st.notice;
            println!("NOTICE {}", st.message);
        }
        st.group.clone()
    }
    fn pointers(&mut self, g: &View, name: impl Fn(Actor) -> String) {
        let points: Vec<_> = g
            .pointers
            .iter()
            .map(|p| (p.role, p.seq, p.point.clone()))
            .collect();
        if points != self.last_points {
            for (role, _, point) in &points {
                println!(
                    "POINTER {} {} {} {} {}",
                    point.target,
                    point.x,
                    point.y,
                    point.click,
                    name(*role)
                );
            }
            if points.is_empty() {
                println!("POINTER CLEAR");
            }
            self.last_points = points;
        }
    }
    fn report(&mut self, g: &View) -> Result<()> {
        let name = |role| {
            g.people
                .iter()
                .find(|p| p.role == role)
                .map_or(String::new(), |p| p.name.clone())
        };

        self.pointers(g, name);
        let last = self.seen;
        for r in g.reactions.iter().filter(|r| r.id > last) {
            if let Some(deck) = r.deck {
                println!("DECK_REACTION {} {:?} {}", deck.side, r.kind, name(r.role));
            } else {
                println!("REACTED {:?} {}", r.kind, name(r.role));
            }
            self.seen = r.id;
        }
        if let Some(line) = g.chat.back()
            && line.id != self.last_chat
        {
            self.last_chat = line.id;
            println!("CHAT {} {}", name(line.role), line.text.chars().count());
        }
        let mut pins = g.annotations.iter().filter(|m| m.message.pinned());
        let count = pins.clone().count();
        let latest_pin = pins.next_back().map(|d| (d.id, count));
        if self.last_pin != latest_pin {
            self.last_pin = latest_pin;
            println!("PINS {count}");
        }
        let latest = g.annotations.back().map(|m| (m.role, m.id));
        if latest != self.last_message {
            self.last_message = latest;
            if let Some(m) = g.annotations.back() {
                match &m.message {
                    Annotation::Chat { .. }
                    | Annotation::ClearDrawings { .. }
                    | Annotation::DeleteChat { .. }
                    | Annotation::Dismiss { .. }
                    | Annotation::Ping { .. }
                    | Annotation::SetPin { .. } => {
                        anyhow::bail!("Chat and editing actions should never appear as notes")
                    }
                    Annotation::Note { places, .. } => {
                        println!("NOTE {} {}", places[0].0, name(m.role))
                    }
                    Annotation::Cut { deck } => println!("CUT {} {}", deck.side, name(m.role)),
                    Annotation::Drawing { points, .. } => {
                        let color = g
                            .people
                            .iter()
                            .find(|p| p.role == m.role)
                            .and_then(|p| p.color);
                        println!("DRAWING {} {} {color:?}", points.len(), name(m.role))
                    }
                }
            }
        }
        if g.requests != self.asks {
            for r in g.requests.iter().filter(|r| !self.asks.contains(r)) {
                println!("REQUEST {}", name(*r));
            }
            self.asks = g.requests.clone();
        }
        let count = g
            .people
            .iter()
            .filter(|p| p.access == Access::Listener && p.connected)
            .count();
        if Some(count) != self.listeners {
            self.listeners = Some(count);
            println!("LISTENERS {count}");
        }
        std::io::stdout().flush()?;

        Ok(())
    }
}

fn clear(host: &Host, side: &str) -> Result<()> {
    let s = &host.session;
    let i: usize = side.parse()?;
    let me = s.status.lock().role;
    // A departing DJ offers a playing deck. Even a room owner
    // must take it before stopping and ejecting the track.
    if s.planned().decks[i].id != Id::default() {
        host.wait("deck released", 10., |s| {
            let d = s.planned().decks[i];
            d.offered || d.owner.is_none() || d.owner == Some(me)
        })?;
        host.press(|s| s.change(i, Op::Claim, 0.))?;
        host.wait("deck claimed", 3., |s| {
            s.planned().decks[i].owner == Some(me)
        })?;
        if s.planned().decks[i].playing {
            host.press(|s| s.change(i, Op::Pause, 0.))?;
            host.wait("deck stopped", 3., |s| !s.planned().decks[i].playing)?;
        }
        host.press(|s| s.change(i, Op::Unload, 0.))?;
        host.wait("deck empty", 3., |s| {
            s.planned().decks[i].id == Id::default()
        })?;
    }
    Ok(())
}

fn save(host: &Host, path: &str) -> Result<()> {
    let (start, m) = host.master.lock().take().context("Not recording")?;
    let raw: Vec<u8> = m.iter().flat_map(|x| x.to_le_bytes()).collect();
    std::fs::write(format!("{path}.f32"), raw)?;
    std::fs::write(
        format!("{path}.json"),
        serde_json::to_vec(&serde_json::json!({"start": start}))?,
    )?;
    Ok(())
}

fn handoff(s: &Session, friend: Option<&Host>) -> Result<()> {
    let f = friend.context("No friend")?;
    let friend_role = f.session.status.lock().role;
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
    // A newly arrived desktop may still be receiving older
    // audio for up to a minute before the handoff begins.
    f.wait("handoff", 80., |x| {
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
}

fn manage(s: &Session, g: &View, listing: Option<&str>, words: &[&str], line: &str) -> Result<()> {
    let settings = &g.settings;
    let answer = |accept| -> Result<()> {
        let target = *g.requests.first().context("No request to answer")?;
        s.manage(Manage::Answer {
            target,
            accept,
            never: false,
        })
    };
    let set = |requests, reactions| {
        s.manage(Manage::Settings {
            requests,
            reactions,
        })
    };

    match words {
        ["remove", name @ ..] => {
            let name = name.join(" ");
            let person = g.people.iter().find(|p| p.name == name);
            s.manage(Manage::Remove {
                target: person.context("Nobody has that name")?.role,
                expected: Access::Member,
            })
        }
        ["accept"] => answer(true),
        ["decline"] => answer(false),
        ["reactions", "on"] => set(settings.requests, true),
        ["reactions", "off"] => set(settings.requests, false),
        ["cursors", v @ ("on" | "off")] => s.manage(Manage::Cursors {
            enabled: *v == "on",
        }),
        ["requests", "on"] => set(true, settings.reactions),
        ["requests", "off"] => set(false, settings.reactions),
        ["color"] => s.manage(Manage::DjColor {
            color: Some([51, 204, 119]),
        }),
        ["theme", v] => s.manage(Manage::Theme {
            theme: (*v == "on").then_some(selecta_room::stage::RoomTheme {
                light: true,
                colors: None,
                decks: [[77, 52, 203]; 8],
                vocal: [31, 167, 240],
            }),
        }),
        ["auto", v] => s.manage(Manage::AutoApprove {
            enabled: *v == "on",
        }),
        ["open", v] => s.manage(Manage::OpenControl {
            enabled: *v == "on",
        }),
        ["list"] => s.manage(Manage::Listing {
            name: listing.map(str::to_owned),
        }),
        ["unlist"] => s.manage(Manage::Listing { name: None }),
        _ => Err(anyhow::anyhow!("Unknown command {line}")),
    }
}

fn inspect(host: &Host, g: &View, words: &[&str]) -> Option<Result<()>> {
    let s = &host.session;
    Some(match words {
        ["frame"] => {
            let l = s.live.lock();
            let b = &l.mix.board;
            println!("FRAME {} {} {}", l.mix.frame, b.decks[0].pos, b.speed(0));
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
        ["people"] => {
            let on = g.people.iter().filter(|p| p.connected);
            println!("PEOPLE {:?}", on.map(|p| &p.name).collect::<Vec<_>>());
            Ok(())
        }

        ["save", path] => save(host, path),
        _ => return None,
    })
}

struct Controls<'a> {
    host: &'a Host,
    listing: Option<&'a str>,
    friend: Option<Host>,
    commands: mpsc::Receiver<String>,
}
impl Controls<'_> {
    fn update(&mut self, g: &View) -> Result<()> {
        let host = self.host;
        let s = &host.session;
        while let Ok(line) = self.commands.try_recv() {
            let words: Vec<&str> = line.split_whitespace().collect();
            let change = |side: &str, op: &str, value: &str| -> Result<Change> {
                let side: usize = side.parse()?;
                let op: Op = serde_json::from_value(op.into())?;
                Ok(s.change(side, op, value.parse()?))
            };

            let done = match words.as_slice() {
                ["tap", side, op, value] => change(side, op, value).and_then(|mut c| {
                    c.next_beat = true;
                    s.request(c)
                }),
                ["set", side, op, value] => change(side, op, value).and_then(|c| s.request(c)),

                ["clear", side] => clear(host, side),
                ["cheer", side] => {
                    let side: usize = side.parse()?;
                    let target = {
                        let l = s.live.lock();
                        let d = l.mix.board.decks.get(side).context("Missing deck")?;
                        DeckTarget {
                            side,
                            id: d.id,
                            rev: d.rev,
                        }
                    };
                    s.react_on(Reaction::Heart, target)
                }
                ["chat"] => s.annotate(Annotation::Chat {
                    text: "Ready for the next track?".into(),
                }),
                ["pin"] => s.annotate(Annotation::Drawing {
                    places: vec![(0, 240, 360)],
                    points: vec![(-350, 100), (40, -100), (350, 100)],
                    times: vec![0, 350, 350],
                    pinned: true,
                }),
                ["clear-pins"] => s.annotate(Annotation::ClearDrawings {
                    all: true,
                    include_pinned: false,
                }),
                ["unpin", id] => s.annotate(Annotation::SetPin {
                    id: id.parse()?,
                    pinned: false,
                }),
                ["dismiss", id] => s.annotate(Annotation::Dismiss { id: id.parse()? }),
                ["note", target] => s.annotate(Annotation::Note {
                    pinned: false,
                    text: "Here on the fader".into(),
                    places: vec![(target.parse()?, 500, 500), (0, 250, 250)],
                }),
                ["pointer"] | ["pointer", _] => {
                    let target = words.get(1).map_or(Ok(123), |s| s.parse())?;
                    s.pointer(selecta_room::stage::Pointer {
                        target,
                        x: 225,
                        y: 430,
                        click: true,
                        places: vec![(target, 225, 430), (0, 225, 430)],
                    });
                    Ok(())
                }
                ["friend"] => {
                    let code = s.status.lock().invite.clone();
                    Host::join(Library::default(), &code, "Friend", 300.)
                        .map(|f| self.friend = Some(f))
                }

                ["handoff"] => handoff(s, self.friend.as_ref()),
                _ => inspect(host, g, &words)
                    .unwrap_or_else(|| manage(s, g, self.listing, &words, &line)),
            };
            match done {
                Ok(()) => println!("OK {}", line.trim()),
                Err(e) => println!("ERROR {e:#}"),
            }
        }

        Ok(())
    }
}
fn main() -> Result<()> {
    let fixture = Fixture::parse()?;
    let host = fixture.start()?;
    let s = &host.session;
    let mut controls = Controls {
        host: &host,
        listing: fixture.listing.as_deref(),
        friend: None,
        commands: fixture.announce(&host)?,
    };
    let mut demo = Demo::default();
    let mut advertised = vec![];
    let mut changes = Changes::default();
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(fixture.seconds) {
        thread::sleep(Duration::from_millis(100));
        if fixture.own.is_none() {
            demo.update(&host, fixture.seconds, started.elapsed())?;
        }
        let Some(g) = changes.group(s) else { continue };
        if let Some(e) = &fixture.shared {
            share(s, e, &mut advertised)?;
        }
        changes.report(&g)?;
        controls.update(&g)?;
    }
    let proofs = host.witness.lock().proofs.clone();
    std::fs::write(fixture.dir.join("host.json"), serde_json::to_vec(&proofs)?)?;
    println!("DONE");
    Ok(())
}
