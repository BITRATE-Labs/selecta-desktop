//! One pair of computers from initial consent through interrupted copies and removal.
use super::*;

use super::listing::{copy_list, own_list, shelf};
const CUT: u64 = 4 * BLOCK as u64;

// Link once with a code. Home confirms before anything is stored.
fn code(desk: &Arc<Desk>) -> Result<String> {
    desk.computers_request(&json!({"action":"offer"}))?;
    Ok(desk.computers_view()?["offer"]["code"]
        .as_str()
        .unwrap()
        .into())
}

fn join(desk: &Arc<Desk>, code: &str) -> Result<Value> {
    desk.computers_request(&json!({"action":"join","job":code,"code":code}))
}

// `shows` answers the computer that types the code.
fn link(shows: &Arc<Desk>, types: &Arc<Desk>, accept: bool) -> Result<Value> {
    let code = code(shows)?;
    let result = std::thread::scope(|s| {
        let joined = s.spawn(|| join(types, &code));
        while shows.computers_view()?["offer"]["pairing"]["state"] != "asking" {
            if joined.is_finished() {
                return joined.join().unwrap();
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(read_book(&shows.root)?.is_empty() && read_book(&types.root)?.is_empty());
        shows.computers_request(&json!({"action":"decide","accept":accept}))?;
        joined.join().unwrap()
    });
    assert!(join(types, &code).is_err(), "A code works once");
    shows.computers_request(&json!({"action":"cancel_offer"}))?;
    result
}

fn browse(desk: &Arc<Desk>, id: &str) -> Result<Listing> {
    let started = Instant::now();
    loop {
        match desk.browse_computer(id, &|| true) {
            Err(_) if started.elapsed() < Duration::from_secs(10) => {}
            list => break list,
        }
    }
}

// Both books are empty once each computer knows.
fn unlinked(home: &Home, travel: &Arc<Desk>) -> Result<()> {
    let started = Instant::now();
    while !(read_book(&home.desk.root)?.is_empty() && read_book(&travel.root)?.is_empty()) {
        ensure!(started.elapsed() < Duration::from_secs(20), "Still linked");
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

fn online(desk: &Desk, id: &str, yes: bool) -> Duration {
    let started = Instant::now();
    while desk.online(id) != yes {
        assert!(started.elapsed() < Duration::from_secs(10), "Online: {yes}");
        std::thread::sleep(Duration::from_millis(10));
    }
    started.elapsed()
}

fn wait(what: &str, done: &dyn Fn() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < Duration::from_secs(60), "{what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

struct Pair {
    home: Home,
    travel: Arc<Desk>,
    there: Computer,
    here: Computer,
}

impl Pair {
    fn new(home: Home, travel: Arc<Desk>) -> Result<Self> {
        let old = code(&home.desk)?;
        code(&home.desk)?;
        std::thread::sleep(Duration::from_secs(1));
        assert!(join(&travel, &old).is_err());
        let refused = link(&home.desk, &travel, false).unwrap_err();
        assert!(refused.to_string().contains("refused"), "{refused:#}");
        unlinked(&home, &travel)?;
        assert_eq!(link(&home.desk, &travel, true)?, json!(my_name()));
        let there = read_book(&travel.root)?.remove(0);
        let here = read_book(&home.desk.root)?.remove(0);
        assert_eq!(there.secret, here.secret);
        assert!(!there.showed && here.showed);
        online(&home.desk, &here.id, true);
        online(&travel, &there.id, true);
        Ok(Self {
            home,
            travel,
            there,
            here,
        })
    }
    fn check_lists(&self) -> Result<()> {
        let Self {
            home,
            travel,
            there,
            ..
        } = self;
        let listing = browse(travel, &there.id)?;
        assert_eq!((listing.rows.len(), listing.withheld), (3, 1));
        let late = |tracks| ("Rekordbox/Sets/2026".into(), "Late".into(), tracks);
        let late = late(vec!["linked", "Cloud", "linked"]);
        assert_eq!(shelf(&listing), std::slice::from_ref(&late));
        // A playlist made there since shows with the next list.
        own_list(&home.desk, "mine-1", "Warm up", &[home.own]);
        let listing = browse(travel, &there.id)?;
        let warm = (String::new(), "Warm up".into(), vec!["Tide"]);
        assert_eq!(shelf(&listing), [warm, late]);
        for list in 0..2 {
            copy_list(travel, &there.id, &listing, list)?;
        }
        let playlist = |n: usize| travel.data.lock().catalog.playlists[n].ids.clone();
        assert_eq!(playlist(1), [home.own.to_string()]);

        Ok(())
    }
    fn copy_back(&self) -> Result<()> {
        let Self {
            home, travel, here, ..
        } = self;
        // The other way over the same link, without the private track.
        let add = |name: &str, seed| -> Result<Id> {
            let path = travel.root.join(name);
            let id = recording(&path, seed, 2);
            travel.lib.entries.write().insert(id, scan(&path)?);
            Ok(id)
        };
        let (open, private) = (add("open.wav", 21)?, add("private.wav", 22)?);
        travel.library_request("privacy", &json!({"id":private,"private":true}))?;
        own_list(travel, "mine-2", "Bus", &[private, open]);
        let listing = browse(&home.desk, &here.id)?;
        // What only waits here is not offered back.
        assert_eq!((listing.rows.len(), listing.withheld), (1, 1));
        let bus = shelf(&listing).pop().unwrap();
        assert_eq!((bus.1.as_str(), bus.2), ("Bus", vec!["open"]));
        let fetch = |id: Id| {
            home.desk
                .copy_from_computer(&here.id, &id.to_string(), &|_, _| true)
        };
        assert_eq!(fetch(open)?, open);
        assert!(
            home.desk
                .lib
                .lookup(open)?
                .path
                .starts_with(home.desk.root.join(FOLDER))
        );
        // A private recording is still absent from the remote browser. Only
        // its own playlist can supply the exact file, and the lock travels.
        assert_eq!(fetch(private)?, private);
        assert!(home.desk.private(private));

        Ok(())
    }
    fn reconnect_during_copy(&self) -> Result<()> {
        let Self {
            home,
            travel,
            there,
            ..
        } = self;
        // A cut in the middle: home's door closes and opens again.
        let seen = Mutex::new(Vec::new());
        let cut = Cell::new(false);
        let id = travel.copy_from_computer(&there.id, &home.own.to_string(), &|done, _| {
            seen.lock().push(done);
            if done >= CUT && !cut.replace(true) {
                home.desk.computers.serving.lock().clear();
                home.desk.start_computers().unwrap();
            }
            true
        })?;
        assert!(cut.get());
        let seen = seen.into_inner();
        assert!(seen.is_sorted(), "The copy started over");
        assert_eq!(id, home.own);
        let (a, b) = (home.desk.lib.lookup(id)?, travel.lib.lookup(id)?);
        assert_eq!(fs::read(&a.path)?, fs::read(&b.path)?);
        assert!(b.path.starts_with(travel.root.join(FOLDER)));
        assert_eq!(
            (a.marks, a.has_grid, a.tagged),
            (b.marks, b.has_grid, b.tagged)
        );
        assert_eq!((a.title, a.artist, a.key), (b.title, b.artist, b.key));
        let cues = |desk: &Desk| desk.data.lock().catalog.local[&id].cues.clone();
        assert_eq!(cues(&home.desk), cues(travel));
        assert_eq!(cues(travel)[1].end, Some(18000));
        assert!(!travel.private(id));

        Ok(())
    }
    fn resume_linked_row(&self, saved: usize) -> Result<()> {
        let Self {
            home,
            travel,
            there,
            ..
        } = self;
        let playlist = |n: usize| travel.data.lock().catalog.playlists[n].ids.clone();
        let waiting = |key: &str| format!("pc:{}:{key}", there.id);
        // Stop a copy of a linked row, then continue it from there.
        let copy =
            |step: &dyn Fn(u64, u64) -> bool| travel.copy_from_computer(&there.id, "rb:1", step);
        assert!(copy(&|done, _| done < CUT).is_err());
        let partial = travel
            .root
            .join(FOLDER)
            .join(format!("partial-{}.wav", home.linked));
        assert!(partial.metadata()?.len() >= CUT);
        assert!(travel.lib.lookup(home.linked).is_err());
        let first = Cell::new(0);
        assert_eq!(
            copy(&|done, _| {
                if first.get() == 0 {
                    first.set(done);
                }
                true
            })?,
            home.linked
        );
        assert!(first.get() >= CUT && !partial.exists());
        // Loading fetched them, and the copied playlists have them now.
        let linked = home.linked.to_string();
        assert_eq!(playlist(1), [home.own.to_string()]);
        assert_eq!(playlist(0), [linked.clone(), waiting("rb:3"), linked]);
        let linked = travel.lib.lookup(home.linked)?;
        assert_eq!((linked.marks.bpm, linked.marks.grid), (174., 24000.));
        assert_eq!(
            travel.data.lock().catalog.local[&home.linked].cues[0].at,
            9000
        );
        // Home served a linked row without adopting it.
        assert_eq!(home.desk.lib.list().len(), saved);

        Ok(())
    }
    fn short_on_space(&self) -> Result<Id> {
        let Self {
            home,
            travel,
            there,
            ..
        } = self;
        // Too little room for a recording beside it: the space comes back.
        let path = home.root.path().join("room.wav");
        let room = recording(&path, 12, 60);
        home.desk.lib.entries.write().insert(room, scan(&path)?);
        let partial = travel.root.join(FOLDER).join(format!("partial-{room}.wav"));
        let copy_room = |step: &dyn Fn(u64, u64) -> bool| {
            travel.copy_from_computer(&there.id, &room.to_string(), step)
        };
        assert!(copy_room(&|done, _| done < CUT).is_err());
        assert!(partial.exists());
        *travel.computers.free.lock() = Some(1 << 30);
        let error = copy_room(&|_, _| true).unwrap_err();
        assert!(error.to_string().contains("free space"), "{error:#}");
        assert!(!partial.exists());
        *travel.computers.free.lock() = None;
        // It is looked at again during the copy.
        let error = copy_room(&|done, _| {
            if done >= CUT && travel.computers.free.lock().replace(0).is_none() {
                std::thread::sleep(SPACE);
            }
            true
        });
        assert!(error.unwrap_err().to_string().contains("free space"));
        assert!(!partial.exists());
        *travel.computers.free.lock() = None;

        Ok(room)
    }
    fn file_changed(&self) -> Result<()> {
        let Self {
            home,
            travel,
            there,
            ..
        } = self;
        // Bytes that change during the copy, behind an unchanged time and size.
        let path = home.root.path().join("changing.wav");
        let changing = recording(&path, 9, 60);
        home.desk.lib.entries.write().insert(changing, scan(&path)?);
        let swapped = Cell::new(false);
        let error = travel
            .copy_from_computer(&there.id, &changing.to_string(), &|done, _| {
                if done >= CUT && !swapped.replace(true) {
                    let time = path.metadata().unwrap().modified().unwrap();
                    let mut file = fs::OpenOptions::new().write(true).open(&path).unwrap();
                    file.seek(SeekFrom::End(-4)).unwrap();
                    file.write_all(&[1, 2, 3, 4]).unwrap();
                    file.set_modified(time).unwrap();
                }
                true
            })
            .unwrap_err();
        assert!(error.to_string().contains("Copy failed"), "{error:#}");
        assert!(travel.lib.lookup(changing).is_err());
        let again = travel.copy_from_computer(&there.id, &changing.to_string(), &|_, _| true);
        assert!(again.unwrap_err().to_string().contains("changed"));
        let left = fs::read_dir(travel.root.join(FOLDER))?.count();
        assert_eq!(left, 2);

        Ok(())
    }
    fn check_playback(&self) -> Result<()> {
        let deck = self.load_copy()?;
        self.start_live_copy(deck)?;
        self.tempo_on_load()
    }
    fn load_copy(&self) -> Result<selecta_engine::Deck> {
        let Self {
            home,
            travel,
            there,
            ..
        } = self;
        // The deck load itself, from click to a playable deck.
        let click = json!({"side":0,"before":0,"emptyOnly":true,"job":"load",
        "id":there.id,"key":"rb:1"});
        let reservation = travel.reserve_computer(&click)?;
        assert_eq!(
            travel.pick_computer(&click, reservation)?,
            json!(home.linked)
        );
        let deck = loaded(travel, 0, home.linked);

        Ok(deck)
    }
    fn load(&self, side: usize, track: Id) -> Result<Value> {
        let Self { travel, there, .. } = self;
        let click = json!({"side":side,"before":0,"emptyOnly":true,"id":there.id,"key":track});
        let reservation = travel.reserve_computer(&click)?;

        travel.pick_computer(&click, reservation)
    }
    fn eject(&self, side: usize) -> Result<()> {
        let Self { travel, .. } = self;
        let d = travel.mode.lock().session()?.planned().decks[side];
        travel.command(json!({"cmd":"control","change":
            {"op":"unload","side":side,"value":0,"id":d.id,"rev":d.rev}}))?;

        Ok(())
    }
    fn start_live_copy(&self, deck: selecta_engine::Deck) -> Result<()> {
        let Self {
            home,
            travel,
            there,
            ..
        } = self;
        // A new one plays before its file is here.
        let path = home.root.path().join("stream.wav");
        let stream = recording(&path, 15, 300);
        home.desk.lib.entries.write().insert(stream, scan(&path)?);
        // Use the normal in-set transfer cap on the test mixer. A loopback
        // relay can otherwise finish the file inside the eject grace period.
        let transport = |op: &str| {
            travel.command(json!({"cmd":"control","change":
        {"op":op,"side":0,"value":1,"id":deck.id,"rev":deck.rev}}))
        };
        transport("play")?;
        wait("Playing", &|| travel.in_a_set());
        assert_eq!(self.load(1, stream)?, json!(stream));
        loaded(travel, 1, stream);
        assert!(!travel.complete_file(stream) && !travel.private(stream));
        // Ejected early, it leaves nothing but the part for the next try.
        self.eject(1)?;
        wait("Withdrawn", &|| travel.lib.lookup(stream).is_err());
        assert!(travel.lib.arriving(stream).is_none());
        // On two decks it still comes once, and home may go meanwhile.
        for side in [1, 2] {
            assert_eq!(self.load(side, stream)?, json!(stream));
            loaded(travel, side, stream);
        }
        home.desk.leave_computers();
        online(travel, &there.id, false);
        assert!(!travel.complete_file(stream));
        transport("pause")?;
        wait("Paused", &|| !travel.in_a_set());
        home.desk.start_computers()?;
        wait("Whole", &|| travel.lib.arriving(stream).is_none());
        self.verify_live_copy(stream, &path)?;

        Ok(())
    }
    fn verify_live_copy(&self, stream: Id, path: &Path) -> Result<()> {
        let Self { travel, .. } = self;
        let copy_of = travel.lib.lookup(stream)?;
        assert_eq!(fs::read(copy_of.path)?, fs::read(path)?);
        assert_eq!(copy_of.title, "stream");
        assert_eq!(travel.lib.load(stream)?.frames(), 300 * 48000);
        self.eject(1)?;
        self.eject(2)?;

        Ok(())
    }
    fn tempo_on_load(&self) -> Result<()> {
        let Self { home, travel, .. } = self;
        // Nobody has measured this one. The deck has its BPM as soon as it is ready.
        let song = catalog::tests::drums(&home.root.path().join("drums.wav")).id;
        let file = scan(&home.root.path().join("drums.wav"))?;
        home.desk.lib.entries.write().insert(song, file);
        self.load(1, song)?;
        loaded(travel, 1, song);
        let board = travel.mode.lock().session()?.planned();
        assert!((board.tempo(1).context("No BPM")? - 174.).abs() < 0.02);
        wait("Whole", &|| travel.lib.arriving(song).is_none());
        self.eject(1)?;

        Ok(())
    }
    fn throughput(&self) -> Result<()> {
        let Self {
            home,
            travel,
            there,
            ..
        } = self;
        // How fast a big file moves with both ends on this computer.
        let path = home.root.path().join("long.wav");
        let long = recording(&path, 11, 1100);
        home.desk.lib.entries.write().insert(long, scan(&path)?);
        let size = path.metadata()?.len();
        let (started, moved) = (Instant::now(), Cell::new(None));
        travel.copy_from_computer(&there.id, &long.to_string(), &|done, _| {
            if done == size && moved.get().is_none() {
                moved.set(Some(started.elapsed()));
            }
            true
        })?;
        let mb = |t: Duration| size as f64 / 1e6 / t.as_secs_f64();
        println!(
            "{:.0} MB: received at {:.1} MB/s, {:.1} MB/s with checks and import",
            size as f64 / 1e6,
            mb(moved.get().unwrap()),
            mb(started.elapsed())
        );

        Ok(())
    }
    fn idle_and_wake(&self) -> Result<()> {
        let Self {
            home,
            travel,
            there,
            ..
        } = self;
        // An idle link asks nothing. An active list wakes the computer at once
        // and asks every two seconds. A transfer watches independently of the UI.
        let asked = |seconds| {
            std::thread::sleep(Duration::from_secs(3));
            let before = home.desk.computers.asked.load(Ordering::Relaxed);
            std::thread::sleep(Duration::from_secs(seconds));
            let requests = home.desk.computers.asked.load(Ordering::Relaxed) - before;
            println!("{requests} link requests in {seconds}s");
            requests
        };
        let show = |ids: Value| travel.computers_request(&json!({"action":"watch","ids":ids}));
        assert_eq!(asked(25), 0);
        assert!(travel.online(&there.id) && home.desk.online(&read_book(&home.desk.root)?[0].id));
        let before = home.desk.computers.asked.load(Ordering::Relaxed);
        let start = Instant::now();
        show(json!([there.id]))?;
        while home.desk.computers.asked.load(Ordering::Relaxed) == before {
            ensure!(start.elapsed() < BEAT, "No immediate check after waking");
            std::thread::sleep(Duration::from_millis(5));
        }
        println!("Link checked after {:?}", start.elapsed());
        assert!((3..=6).contains(&asked(10)));
        let transfer = travel.watch(&there.id);
        show(json!([]))?;
        assert!((2..=4).contains(&asked(6)));
        drop(transfer);
        assert_eq!(asked(6), 0);

        Ok(())
    }
    fn remove_offline(&self) -> Result<()> {
        let Self {
            home,
            travel,
            there,
            ..
        } = self;
        let copy =
            |step: &dyn Fn(u64, u64) -> bool| travel.copy_from_computer(&there.id, "rb:1", step);
        // Home closes. The list and the copies stay, a new track says why not.
        home.desk.leave_computers();
        println!("offline after {:?}", online(travel, &there.id, false));
        let list = travel.computers_request(&json!({"action":"saved","id":there.id}))?;
        let rows = list["list"]["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1]["id"], json!(home.linked));
        assert_eq!(copy(&|_, _| true)?, home.linked);
        let missing = travel.copy_from_computer(&there.id, "rb:9", &|_, _| true);
        assert!(missing.unwrap_err().to_string().contains("is offline"));

        // Removed on this side while home is off. Home learns when it starts.
        travel.remove_computer(&there.id)?;
        std::thread::sleep(Duration::from_secs(1));
        assert_eq!(read_book(&home.desk.root)?.len(), 1);
        home.desk.start_computers()?;
        unlinked(home, travel)?;

        Ok(())
    }
    fn remove_during_copy(&self, room: Id) -> Result<()> {
        let Self { home, travel, .. } = self;
        // The other computer shows the code this time, and home removes the link
        // in the middle of a copy. Nothing more arrives or is added.
        link(travel, &home.desk, true)?;
        let there = read_book(&travel.root)?.remove(0);
        let here = read_book(&home.desk.root)?.remove(0);
        // Each offers the copies it took from the other too.
        assert_eq!(browse(&home.desk, &here.id)?.rows.len(), 6);
        let listing = browse(travel, &there.id)?;
        let shown: Vec<_> = listing.rows.iter().map(|r| (&r.title, &r.key)).collect();
        assert!(
            listing
                .rows
                .iter()
                .all(|r| !r.key.starts_with("waiting:") && !r.key.starts_with("pc:"))
        );
        assert_eq!((listing.rows.len(), listing.withheld), (9, 2), "{shown:?}");
        let error = travel.copy_from_computer(&there.id, &room.to_string(), &|done, _| {
            if done >= CUT && home.desk.paired(&here.id) {
                home.desk.remove_computer(&here.id).unwrap();
            }
            true
        });
        assert!(error.unwrap_err().to_string().contains("removed"));
        assert!(travel.lib.lookup(room).is_err());
        unlinked(home, travel)?;
        for (secret, showed) in [(&there.secret, true), (&there.secret, false)] {
            assert!(Link::dial(secret, showed, "Travel", "Home").is_err());
        }
        // Both copies still play with home gone.
        for id in [home.own, home.linked] {
            assert_eq!(travel.lib.load(id)?.frames(), 60 * 48000);
        }

        Ok(())
    }
}
pub(super) fn run() -> Result<()> {
    let relay: std::net::SocketAddrV4 = std::env::var("SELECTA_ROOMS_LOCAL")?.parse()?;
    assert!(relay.ip().is_loopback());
    let home = home(60);
    let travel = desk(home.root.path(), "travel");
    let saved = home.desk.lib.list().len();
    let pair = Pair::new(home, travel)?;
    pair.check_lists()?;
    pair.copy_back()?;
    pair.reconnect_during_copy()?;
    pair.resume_linked_row(saved + 2)?;
    let room = pair.short_on_space()?;
    pair.file_changed()?;
    pair.check_playback()?;
    pair.throughput()?;
    pair.idle_and_wake()?;
    pair.remove_offline()?;
    pair.remove_during_copy(room)
}
