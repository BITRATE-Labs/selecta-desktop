//! A start that waits for its track, pressed and taken back with what the
//! page and the controllers really send, alone and in a room.
use super::*;
use selecta_desk::{catalog::Cue, preferences::Choice};
use selecta_room::stage::{Arriving, Playout, Relay, page};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    thread,
};

const FRAMES: usize = 100 * PAGE;
/// To the room's clock, and back.
const TRIP: Duration = Duration::from_millis(45);

fn slow_lane(mut from: TcpStream, mut to: TcpStream) {
    let (tx, rx) = mpsc::channel::<(Instant, Vec<u8>)>();
    thread::spawn(move || {
        for (due, bytes) in rx {
            thread::sleep(due.saturating_duration_since(Instant::now()));
            if to.write_all(&bytes).is_err() {
                break;
            }
        }
        let _ = to.shutdown(std::net::Shutdown::Both);
    });
    thread::spawn(move || {
        let mut part = vec![0; 1 << 16];
        while let Ok(n @ 1..) = from.read(&mut part) {
            if tx
                .send((Instant::now() + TRIP, part[..n].to_vec()))
                .is_err()
            {
                break;
            }
        }
    });
}
/// The same room, as far away as another city.
fn far(invite: &str) -> String {
    let addr = invite.split('/').nth(1).unwrap().to_owned();
    let door = TcpListener::bind("127.0.0.1:0").unwrap();
    let far = invite.replace(&addr, &door.local_addr().unwrap().to_string());
    thread::spawn(move || {
        for guest in door.incoming() {
            let (guest, room) = (guest.unwrap(), TcpStream::connect(&addr).unwrap());
            for s in [&guest, &room] {
                s.set_nodelay(true).unwrap();
            }
            slow_lane(guest.try_clone().unwrap(), room.try_clone().unwrap());
            slow_lane(room, guest);
        }
    });
    far
}

struct Lab {
    desk: Arc<Desk>,
    _root: tempfile::TempDir,
}
impl Lab {
    fn new(room: bool) -> Self {
        let (_root, desk) = crate::desk::agent::tests::desk("starts");
        desk.midi.test_ports();
        let lab = Self { desk, _root };
        if room {
            let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)
                .unwrap()
                .with_playout(Playout::Internet);
            let invite = far(&relay.invite());
            thread::spawn(move || relay.run(Duration::from_secs(1)));
            lab.send(json!({"cmd":"join","invite":invite,"name":"Starts","replaceDecks":null}));
            lab.until("the room", |l| {
                l.desk.snapshot(false)["room"]["online"] == true
            });
        }
        lab
    }
    fn send(&self, v: Value) {
        self.desk.dispatch(v).unwrap();
    }
    fn until(&self, what: &str, ok: impl Fn(&Self) -> bool) {
        let end = Instant::now() + Duration::from_secs(20);
        while !ok(self) {
            assert!(Instant::now() < end, "waiting for {what}");
            thread::sleep(Duration::from_millis(5));
        }
    }
    fn board(&self) -> Board {
        self.desk.mode.lock().session().unwrap().planned()
    }
    fn deck(&self) -> Deck {
        self.board().decks[0]
    }
    /// Choose a track whose audio is still on its way to this computer.
    fn choose(&self, n: u8) -> (Arc<Arriving>, Clip) {
        self.choose_on(0, n, None)
    }
    /// With a grid and a cue, or without.
    fn choose_on(&self, side: usize, n: u8, marks: Option<Marks>) -> (Arc<Arriving>, Clip) {
        let id = Id([n; 32]);
        let entry = Entry {
            id,
            path: format!("{n}.wav").into(),
            title: format!("Track {n}"),
            artist: String::new(),
            key: String::new(),
            marks: marks.unwrap_or_default(),
            tagged: true,
            has_grid: marks.is_some(),
            meta: Default::default(),
        };
        self.desk.lib.entries.write().insert(id, entry);
        let whole = Clip::new(id, vec![[0.1; 2]; FRAMES]);
        let clip = Clip::paged(id, FRAMES, whole.peaks.clone()).unwrap();
        let cue = marks.map_or(0., |m| m.cue) as usize;
        let track = self.desk.lib.expect(Arriving::new(clip, cue)).unwrap();
        track.coming.store(true, Ordering::Relaxed);
        let chosen = (0..4).any(|n| {
            if n > 0 {
                // A start still on its way from the room refused the load.
                self.stop_all();
            }
            self.send(
                json!({"cmd":"control","via":"mouse","change":{"op":"select","side":side,"id":id}}),
            );
            let end = Instant::now() + Duration::from_secs(4);
            while Instant::now() < end && self.board().decks[side].id != id {
                thread::sleep(Duration::from_millis(5));
            }
            self.board().decks[side].id == id
        });
        assert!(chosen, "the choice");
        assert!(!self.board().decks[side].ready());
        (track, whole)
    }
    fn arrive(&self, (track, whole): &(Arc<Arriving>, Clip)) {
        for i in 0..FRAMES.div_ceil(PAGE) {
            track.receive_page(i, &page(whole, i).unwrap()).unwrap();
        }
    }
    fn midi(&self, name: &str, down: bool) {
        let g = Gesture {
            other: None,
            target: format!("a.{name}"),
            value: f64::from(u8::from(down)),
            down,
            bank: None,
            fine: false,
        };
        self.desk.midi_gesture("lab-flx", g).unwrap();
    }
    fn page(&self, op: &str) {
        let d = self.deck();
        self.send(json!({"cmd":"control","via":"mouse","change":
            {"op":op,"side":0,"value":0,"id":d.id,"rev":d.rev}}));
    }
    /// A hot cue on the first pad of a track.
    fn cue(&self, n: u8, at: f64) {
        let cue = Cue {
            key: "hot".into(),
            at: at as u64,
            slot: Some(0),
            kind: "cue".into(),
            ..Default::default()
        };
        let mut data = self.desk.data.lock();
        let notes = data.catalog.local.entry(Id([n; 32])).or_default();
        notes.cues.push(cue);
    }
    /// The first pad in hot cue mode, on the page.
    fn pad(&self) {
        let d = self.deck();
        self.send(
            json!({"cmd":"pad","via":"mouse","side":0,"id":d.id,"rev":d.rev,
            "bank":"hot","slot":0,"shift":false}),
        );
    }
    fn stop_all(&self) {
        let d = self.deck();
        self.send(
            json!({"cmd":"stop_all","via":"mouse","decks":[[0,d.id,d.rev]],
            "sampler":false,"unload":false}),
        );
    }
}

fn no_start_survives(room: bool) {
    let lab = Lab::new(room);
    let told = Arc::new(Mutex::new(vec![]));
    let log = told.clone();
    let _ = lab.desk.on_transport.set(Box::new(move |v: Value| {
        log.lock().push(v["playing"].clone())
    }));
    let mut n = 10;
    // First that a press is kept at all. The start must come within 2 s.
    let kept = (0..5).any(|_| {
        n += 1;
        let track = lab.choose(n);
        lab.midi("play", true);
        lab.arrive(&track);
        lab.until("the track", |l| l.deck().ready());
        thread::sleep(Duration::from_millis(500));
        let started = lab.deck().playing;
        lab.stop_all();
        lab.until("the stop", |l| !l.deck().playing);
        started
    });
    assert!(kept, "a press on a loading deck was lost");
    told.lock().clear();
    let other = std::cell::Cell::new(100);
    type Way<'a> = &'a dyn Fn(&Lab);
    let ways: [(&str, Way); 8] = [
        ("controller twice", &|l| l.midi("play", true)),
        ("controller, Quantize off", &|l| {
            l.midi("quantize", true);
            l.midi("play", true);
            l.midi("quantize", true);
        }),
        ("the page after the controller", &|l| l.page("pause")),
        ("stop all", &|l| l.stop_all()),
        ("fader down", &|l| l.page("return_cue")),
        ("a place", &|l| l.page("seek")),
        ("another track", &|l| {
            other.set(other.get() + 1);
            let track = l.choose(other.get());
            l.arrive(&track);
        }),
        ("the connection", &|l| {
            l.desk.mode.lock().session().unwrap().interrupt();
            l.until("offline", |l| {
                !room || l.desk.snapshot(false)["room"]["online"] == false
            });
        }),
    ];
    for (name, way) in ways {
        if name == "the connection" && !room {
            continue;
        }
        n += 1;
        let track = lab.choose(n);
        lab.midi("play", true);
        thread::sleep(Duration::from_millis(60));
        way(&lab);
        // The waiting symbol ends with the start.
        if name.starts_with("controller") || ["a place", "fader down"].contains(&name) {
            assert_eq!(*told.lock(), [true, false], "{name}: what the page hears");
        }
        told.lock().clear();
        thread::sleep(Duration::from_millis(60));
        lab.arrive(&track);
        lab.until("the track", |l| {
            l.deck().ready() && (!room || l.desk.snapshot(false)["room"]["online"] == true)
        });
        let end = Instant::now() + Duration::from_millis(600);
        while Instant::now() < end {
            let d = lab.deck();
            assert!(!d.playing && d.starts == 0, "{name}, in a room: {room}");
            thread::sleep(Duration::from_millis(5));
        }
    }
}

#[test]
fn no_start_survives_its_end_alone() {
    no_start_survives(false);
}

#[test]
fn no_start_survives_its_end_in_a_room() {
    no_start_survives(true);
}

/// Deck 2 plays at 128 BPM and can be heard, four bars round and round.
fn beside(lab: &Lab) {
    let marks = Marks {
        bpm: 128.,
        grid: 311.,
        ..Default::default()
    };
    let track = lab.choose_on(1, 9, Some(marks));
    lab.arrive(&track);
    lab.until("the other track", |l| l.board().decks[1].ready());
    let d = lab.board().decks[1];
    for (op, value) in [("fader", 1), ("play", 0), ("loop", 4)] {
        lab.send(json!({"cmd":"control","via":"mouse","change":
            {"op":op,"side":1,"value":value,"id":d.id,"rev":d.rev}}));
    }
    lab.until("the other deck", |l| {
        let d = l.board().decks[1];
        d.playing && d.looping()
    });
}
/// How far the first beat of deck 1 was from one of deck 2, in ms. The tempos
/// may differ, and it starts up to a beat from `from`.
fn apart(b: &Board, from: f64) -> f64 {
    let [d, lead] = [b.decks[0], b.decks[1]];
    let own = (from - d.marks.grid) / beat(d.marks.bpm);
    assert!((own - own.round()).abs() < 1e-3, "{own}");
    let at = |n: i32| {
        let since = (d.pos - from) / beat(d.marks.bpm) - f64::from(n);
        let heard = lead.pos - since * beat(d.marks.bpm) / b.base_speed(0) * b.base_speed(1);
        let beats = (heard - lead.marks.grid) / beat(lead.marks.bpm);
        (beats - beats.round()).abs() * beat(128.) / 48.
    };
    at(-1).min(at(0)).min(at(1))
}

fn starts_meet_the_beat(room: bool) {
    let lab = Lab::new(room);
    let told = Arc::new(Mutex::new(vec![]));
    let log = told.clone();
    let _ = lab.desk.on_transport.set(Box::new(move |v: Value| {
        log.lock().push(v["playing"].clone())
    }));
    beside(&lab);
    lab.midi("bankhot", true);
    let marks = Marks {
        bpm: 125.,
        grid: 96_000.,
        cue: 96_000. + 8. * beat(125.),
        ..Default::default()
    };
    let hot = marks.grid + 25. * beat(125.);
    type Press<'a> = &'a dyn Fn(&Lab);
    let presses: [(&str, Press, bool); 4] = [
        ("Play on the page", &|l| l.page("play"), false),
        ("Play on the controller", &|l| l.midi("play", true), false),
        ("pad on the page", &|l| l.pad(), true),
        ("pad on the controller", &|l| l.midi("pad1", true), true),
    ];
    let mut n = 20;
    for (sync, quantize) in [(false, true), (true, true), (true, false), (false, false)] {
        lab.desk.preferences.change(Choice::Sync, sync);
        lab.desk.quantize(0, quantize);
        let mut off: f64 = 0.;
        for (name, press, pad) in presses {
            let case = format!("{name}, Sync {sync}, Quantize {quantize}, in a room: {room}");
            // On a busy computer a track can take more than the two seconds a
            // start waits for it.
            let came = (0..5).any(|_| {
                n += 1;
                lab.cue(n, hot);
                lab.stop_all();
                lab.until("the stop", |l| !l.deck().playing);
                let (track, whole) = lab.choose_on(0, n, Some(marks));
                let from = if pad { hot } else { marks.cue };
                let first = marks.cue as usize / PAGE - 4;
                let pages: Vec<_> = (first..from as usize / PAGE + 16)
                    .map(|i| (i, page(&whole, i).unwrap()))
                    .collect();
                told.lock().clear();
                press(&lab);
                let pressed = Instant::now();
                // Any moment of the beat.
                thread::sleep(Duration::from_millis(40 + 53 * u64::from(n % 7)));
                let d = lab.deck();
                assert!(!d.ready() && !d.playing && d.starts == 0, "{case}");
                // The page knows its own Play. It hears of everything else.
                let heard = name != "Play on the page";
                assert_eq!(*told.lock(), vec![json!(true); heard.into()], "{case}");
                for (i, bytes) in &pages {
                    track.receive_page(*i, bytes).unwrap();
                }
                lab.until(&case, |l| l.deck().ready());
                while !lab.deck().playing {
                    if pressed.elapsed() > Duration::from_secs(4) {
                        return false;
                    }
                    thread::sleep(Duration::from_millis(5));
                }
                let b = lab.board();
                let d = b.decks[0];
                assert!(d.pos > from - 24_000., "{case}: {}", d.pos - from);
                assert!(d.starts == 1 && d.sync == sync, "{case}");
                let ms = apart(&b, from);
                if sync || quantize {
                    assert!(ms.abs() < 0.1, "{case}: {ms} ms off");
                }
                off = off.max(ms.abs());
                true
            });
            assert!(came, "{case}");
        }
        assert!(sync || quantize || off > 5., "left where it was pressed");
    }
    // A loop or Sync pressed with the start, and a deck nobody hears.
    for (name, pad) in [("a loop", false), ("Sync", true), ("silent", false)] {
        lab.desk.preferences.change(Choice::Sync, name == "silent");
        lab.desk.quantize(0, name != "Sync");
        if name == "silent" {
            let lead = lab.board().decks[1];
            lab.send(json!({"cmd":"control","via":"mouse","change":
                {"op":"fader","side":1,"value":0,"id":lead.id,"rev":lead.rev}}));
            lab.until("the fader", |l| l.board().decks[1].fader == 0.);
        }
        let came = (0..5).any(|_| {
            n += 1;
            lab.cue(n, hot);
            lab.stop_all();
            lab.until("the stop", |l| !l.deck().playing);
            let track = lab.choose_on(0, n, Some(marks));
            match name {
                "a loop" => {
                    lab.midi("play", true);
                    lab.midi("loop", true);
                }
                "Sync" => {
                    lab.midi("sync", true);
                    lab.midi("pad1", true);
                }
                _ => {}
            }
            lab.arrive(&track);
            lab.until("the track", |l| l.deck().ready());
            if name == "silent" {
                lab.midi("play", true);
            }
            let end = Instant::now() + Duration::from_secs(2);
            while !lab.deck().playing {
                if Instant::now() > end {
                    return false;
                }
                thread::sleep(Duration::from_millis(5));
            }
            lab.until(name, |l| l.deck().looping() == (name == "a loop"));
            let b = lab.board();
            assert!(b.decks[0].sync == (name != "a loop"), "{name}");
            let d = b.decks[0];
            let from = if pad { hot } else { marks.cue };
            // A loop may lead in through its end, which is its start again.
            let leads = d.looping() && d.pos > (d.loop_in + d.loop_out) / 2.;
            let ms = apart(&b, if leads { d.loop_out } else { from });
            assert!(ms.abs() < 0.1, "{name}, in a room: {room}: {ms} ms off");
            true
        });
        assert!(came, "{name}, in a room: {room}");
    }
    let lead = lab.board().decks[1];
    lab.send(json!({"cmd":"control","via":"mouse","change":
        {"op":"fader","side":1,"value":1,"id":lead.id,"rev":lead.rev}}));
    lab.until("the fader", |l| l.board().decks[1].fader == 1.);

    // A deck with nothing on it has nothing to wait for.
    let d = lab.board().decks[2];
    let press = json!({"cmd":"control","via":"mouse","change":
        {"op":"play","side":2,"value":0,"id":d.id,"rev":d.rev}});
    let refused = lab.desk.dispatch(press).unwrap_err().to_string();
    assert_eq!(refused, "Edit not ready. Press again once loaded");

    // The start a load makes by itself, late for its moment.
    let lead = lab.board().decks[1];
    lab.send(json!({"cmd":"control","via":"mouse","change":
        {"op":"loop","side":1,"value":0,"id":lead.id,"rev":lead.rev}}));
    lab.until("the end of the loop", |l| !l.board().decks[1].looping());
    lab.desk.preferences.change(Choice::Sync, true);
    lab.desk.quantize(0, true);
    for late in [30., 400., 1_500.] {
        // A busy computer can take it past the two seconds.
        let came = (0..4).any(|_| {
            n += 1;
            lab.stop_all();
            lab.until("the stop", |l| !l.deck().playing);
            let track = lab.choose_on(0, n, Some(marks));
            lab.arrive(&track);
            lab.until("the track", |l| l.deck().ready() && l.deck().follows(0));
            let b = lab.board();
            let (d, lead) = (b.decks[0], b.decks[1]);
            let at = lead.pos - late * 48. * b.base_speed(1);
            let to = marks.cue + 48_000.;
            lab.send(
                json!({"cmd":"control","via":"mouse","change":{"op":"align_point","side":0,
                "id":d.id,"rev":d.rev,"value":to,"mute_on_load":true,
                "align":{"leader":1,"id":lead.id,"rev":lead.rev,"at":at}}}),
            );
            let end = Instant::now() + Duration::from_secs(2);
            while !lab.deck().playing {
                if Instant::now() > end {
                    return false;
                }
                thread::sleep(Duration::from_millis(5));
            }
            let b = lab.board();
            let own = (b.decks[0].pos - to) / b.base_speed(0);
            let their = (b.decks[1].pos - at) / b.base_speed(1);
            // Sync moves it to the nearest beat of its leader.
            let off = (own - their).abs();
            assert!(off < 0.51 * beat(128.), "{late}: {off}");
            assert!(apart(&b, marks.cue).abs() < 0.1, "{late}");
            true
        });
        assert!(came, "the automatic start, {late} ms late");
    }
}

#[test]
fn a_start_during_a_load_meets_the_beat_alone() {
    starts_meet_the_beat(false);
}

#[test]
fn a_start_during_a_load_meets_the_beat_in_a_room() {
    starts_meet_the_beat(true);
}

/// At the start of a file there is no room to lead in, so the deck waits for
/// the beat. What ends a start ends this one too.
fn no_start_survives_its_end_before_the_beat(room: bool) {
    let lab = Lab::new(room);
    beside(&lab);
    lab.midi("bankhot", true);
    let marks = Marks {
        bpm: 128.,
        ..Default::default()
    };
    type Way<'a> = &'a dyn Fn(&Lab);
    let other = std::cell::Cell::new(100);
    let hot = 8. * beat(128.);
    let ways: [(&str, Way); 9] = [
        ("nothing", &|_| ()),
        ("a hot cue", &|l| l.pad()),
        ("cue tap", &|l| {
            l.page("cue_on");
            thread::sleep(Duration::from_millis(40));
            l.page("cue_off");
        }),
        ("the page", &|l| l.page("pause")),
        ("controller twice", &|l| l.midi("play", true)),
        ("stop all", &|l| l.stop_all()),
        ("fader down", &|l| l.page("return_cue")),
        ("a place", &|l| l.page("seek")),
        ("another track", &|l| {
            other.set(other.get() + 1);
            let track = l.choose_on(0, other.get(), Some(marks));
            l.arrive(&track);
        }),
    ];
    let mut n = 20;
    for (name, way) in ways {
        let starts = ["nothing", "a hot cue"].contains(&name);
        // Not every press can be caught between the track and its beat.
        let caught = (0..8).any(|_| {
            n += 1;
            lab.cue(n, hot);
            let track = lab.choose_on(0, n, Some(marks));
            lab.arrive(&track);
            lab.until("the track", |l| l.deck().ready());
            let step = beat(128.);
            // The room's clock is ahead of what this computer plays.
            lab.until("just after the beat", |l| {
                let lead = l.desk.snapshot(false)["room"]["lead_ms"].as_f64();
                let now = l.board().decks[1].pos + lead.unwrap_or(0.) * 48.;
                (0.27..0.33).contains(&((now - 311.).rem_euclid(step) / step))
            });
            lab.midi("play", true);
            thread::sleep(Duration::from_millis(20));
            let sounding = |l: &Lab| {
                let mode = l.desk.mode.lock();
                let d = mode.session().unwrap().live.lock().mix.board.decks[0];
                d.playing && !d.holding
            };
            let before = sounding(&lab);
            way(&lab);
            let at = Instant::now();
            let mut started = before;
            while at.elapsed() < Duration::from_millis(900) {
                started |= sounding(&lab);
                thread::sleep(Duration::from_millis(3));
            }
            let mut met = started && apart(&lab.board(), 0.).abs() < 0.1;
            if name == "nothing" {
                // In a room the audio can come late.
                assert!(met || room && !started);
            } else if name == "a hot cue" {
                // In a room the audio there has to come first, within 2 s.
                while lab.deck().pos <= hot {
                    if at.elapsed() > Duration::from_secs(4) {
                        assert!(room, "{name}, alone");
                        return false;
                    }
                    thread::sleep(Duration::from_millis(5));
                }
                met = apart(&lab.board(), 0.).abs() < 0.1;
                // After a start the clock already sent, it is a plain jump.
                assert!(met || room || before, "{name}, alone");
            } else if !room && !before {
                assert!(!started, "{name}, alone");
            }
            // Also when the room had started the deck by then.
            let stops = [
                "cue tap",
                "the page",
                "controller twice",
                "stop all",
                "fader down",
            ]
            .contains(&name);
            if stops {
                lab.until(name, |l| !l.deck().playing);
            }
            lab.stop_all();
            lab.until("the stop", |l| !l.deck().playing);
            // Only the room's clock knows whether this came before the beat.
            if starts {
                met
            } else {
                !started || room && stops
            }
        });
        assert!(caught, "{name}, in a room: {room}");
    }
}

#[test]
fn no_start_survives_its_end_before_the_beat_alone() {
    no_start_survives_its_end_before_the_beat(false);
}

#[test]
fn no_start_survives_its_end_before_the_beat_in_a_room() {
    no_start_survives_its_end_before_the_beat(true);
}
