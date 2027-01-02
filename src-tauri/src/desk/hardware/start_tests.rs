//! A start that waits for its track, pressed and taken back with what the
//! page and the controllers really send, alone and in a room.
use super::*;
use selecta_room::stage::{Arriving, Playout, Relay, page};
use std::thread;

const FRAMES: usize = 100 * PAGE;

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
            let invite = relay.invite();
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
    fn deck(&self) -> Deck {
        self.desk.mode.lock().session().unwrap().planned().decks[0]
    }
    /// Choose a track whose audio is still on its way to this computer.
    fn choose(&self, n: u8) -> (Arc<Arriving>, Clip) {
        let id = Id([n; 32]);
        let entry = Entry {
            id,
            path: format!("{n}.wav").into(),
            title: format!("Track {n}"),
            artist: String::new(),
            key: String::new(),
            marks: Marks::default(),
            tagged: true,
            has_grid: false,
            meta: Default::default(),
        };
        self.desk.lib.entries.write().insert(id, entry);
        let whole = Clip::new(id, vec![[0.1; 2]; FRAMES]);
        let clip = Clip::paged(id, FRAMES, whole.peaks.clone()).unwrap();
        let track = self.desk.lib.expect(Arriving::new(clip, 0)).unwrap();
        track.coming.store(true, Ordering::Relaxed);
        self.send(json!({"cmd":"control","via":"mouse","change":{"op":"select","side":0,"id":id}}));
        self.until("the choice", |l| l.deck().id == id);
        assert!(!self.deck().ready());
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
            {"op":op,"side":0,"value":0,"id":d.id,"rev":d.rev,"next_beat":false}}));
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
        ("controller, quantized", &|l| {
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
        if name.starts_with("controller") {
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
