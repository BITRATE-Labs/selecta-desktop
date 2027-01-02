mod copies;
mod listing;
mod relay;
use super::*;
use crate::exchange::Cue;

/// Two seconds or more of generated 16-bit noise. Each seed is another edit.
fn recording(path: &Path, seed: u32, seconds: u32) -> Id {
    let bytes = 48000 * 2 * seconds;
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + bytes).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wav.extend(48000u32.to_le_bytes());
    wav.extend(96000u32.to_le_bytes());
    wav.extend(b"\x02\0\x10\0data");
    wav.extend(bytes.to_le_bytes());
    let mut n = seed;
    wav.extend((0..bytes / 2).flat_map(|_| {
        n = n.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        ((n >> 20) as i16).to_le_bytes()
    }));
    fs::write(path, wav).unwrap();
    scan(path).unwrap().id
}
fn cue(key: &str, at: u64, end: Option<u64>, slot: usize) -> Cue {
    Cue {
        key: key.into(),
        name: key.to_uppercase(),
        at,
        end,
        slot: Some(slot),
        kind: if end.is_some() { "loop" } else { "cue" }.into(),
        ..Default::default()
    }
}
pub(super) fn desk(root: &Path, name: &str) -> Arc<Desk> {
    Desk::new(root.join(name), root.to_owned(), format!("auto-{name}")).unwrap()
}
pub(in crate::desk) struct Home {
    pub root: tempfile::TempDir,
    pub desk: Arc<Desk>,
    /// In Selecta's library, with a grid, hot cue and loop.
    pub own: Id,
    /// Only in the linked index, as rb:1.
    pub linked: Id,
}
pub(in crate::desk) fn home(seconds: u32) -> Home {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("home");
    fs::create_dir_all(dir.join("Imports")).unwrap();
    let file = |n: &str| root.path().join(format!("{n}.wav"));
    let own = recording(&file("own"), 1, seconds);
    let linked = recording(&file("linked"), 2, seconds);
    recording(&file("secret"), 3, 2);
    let row = |n: &str| {
        json!({"fields":{"Location":file(n),"Name":n,"Artist":"Lake","AverageBpm":"174"},
        "tempos":[{"Bpm":"174","Inizio":"0.5","Battito":"1"}],
        "cues":[cue("hot-0", 9000, None, 0)]})
    };
    let index = json!({"schema":1,"folders":0,"skipped_refs":0,
        "items":{"rb:1":row("linked"),"rb:2":row("secret"),
            "rb:3":{"fields":{"Name":"Cloud","Kind":"Streaming"},"issue":"Streaming track"}},
        "lists":[{"key":"rk-list-1","name":"Dubs","folder":[],"ids":["rb:2"]},
            {"key":"rk-list-2","name":"Late","folder":["Sets","2026"],
                "ids":["rb:1","rb:2","rb:3","rb:1"]}]});
    fs::write(
        dir.join("Imports/master.db"),
        serde_json::to_vec(&index).unwrap(),
    )
    .unwrap();
    let desk = desk(root.path(), "home");
    let mut entry = scan(&file("own")).unwrap();
    entry.title = "Tide".into();
    entry.marks = Marks {
        bpm: 172.,
        grid: 512.,
        cue: 4000.,
        drop: 48000.,
    };
    (entry.tagged, entry.has_grid) = (true, true);
    desk.lib.entries.write().insert(own, entry);
    let notes = Edits {
        cues: vec![cue("a", 5000, None, 0), cue("b", 9000, Some(18000), 1)],
        ..Edits::default()
    };
    desk.data.lock().catalog.local.insert(own, notes);
    desk.library_request("xml", &json!({"method":"connect"}))
        .unwrap();
    desk.library_request("privacy", &json!({"key":"rk-list-1","private":true}))
        .unwrap();
    Home {
        root,
        desk,
        own,
        linked,
    }
}
/// Wait until the deck holds `id`, decoded, and no load is still on its way to
/// the mixer.
fn loaded(desk: &Desk, side: usize, id: Id) -> selecta_engine::Deck {
    let end = Instant::now() + Duration::from_secs(10);
    loop {
        let (d, now) = {
            let mode = desk.mode.lock();
            let live = mode.session().unwrap().live.lock();
            (
                live.mix.forecast().2.decks[side],
                live.mix.board.decks[side],
            )
        };
        if d.id == id && d.ready() && now.rev == d.rev && now.ready() {
            return d;
        }
        assert!(Instant::now() < end, "Load never completed");
        std::thread::sleep(Duration::from_millis(2));
    }
}

#[test]
fn a_remote_load_holds_a_free_deck_and_never_replaces_a_changed_one() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "travel");
    let add = |name: &str, seed| {
        let path = root.path().join(name);
        let id = recording(&path, seed, 2);
        desk.lib.entries.write().insert(id, scan(&path).unwrap());
        id
    };
    let (a, b) = (add("a.wav", 1), add("b.wav", 2));
    let free = json!({"side":0,"before":0,"emptyOnly":true,"muteOnLoad":true});
    let rev = || desk.mode.lock().session().unwrap().planned().decks[0].rev;

    // Two double-clicks before either copy ends take two decks. The desk can
    // offer both to an explicit load, but not to another double-click.
    let first = desk.reserve_computer(&free)?;
    let second = desk.reserve_computer(&free)?;
    assert_eq!((first.side, second.side), (0, 1));
    assert!(desk.checking(0) && desk.checking(1) && !desk.checking(2));
    // The screen skips them too, without refusing an explicit load.
    let view = desk.snapshot(false);
    assert_eq!(
        view["copying"],
        json!([true, true, false, false, false, false, false, false])
    );
    assert_eq!(view["checking"], Value::Null);
    assert_eq!(
        desk.load_copy(&free, second, |current| {
            assert!(current());
            Ok(b)
        })?,
        json!(b)
    );
    loaded(&desk, 1, b);
    // An explicit local load wins, and the copy is told to stop.
    let select = json!({"cmd":"control","change":{"op":"select","side":0,"value":0,"id":b}});
    let result = desk.load_copy(&free, first, |current| {
        assert!(current());
        desk.command(select.clone())?;
        assert!(!current());
        Ok(a)
    })?;
    assert_eq!(result, Value::Null);
    loaded(&desk, 0, b);

    check_competing_loads(&desk, &free, a, b)?;

    // A paused deck stays usable while the copy runs. Its load still lands.
    let onto = json!({"side":0,"before":rev()});
    let kept = desk.reserve_computer(&onto)?;
    assert!(!desk.checking(0));
    assert_eq!(desk.load_copy(&onto, kept, |_| Ok(a))?, json!(a));
    loaded(&desk, 0, a);

    // Another track on it means the copy no longer has a deck.
    let onto = json!({"side":0,"before":rev()});
    let late = desk.reserve_computer(&onto)?;
    let error = desk
        .load_copy(&onto, late, |current| {
            desk.command(select.clone())?;
            loaded(&desk, 0, b);
            assert!(!current());
            Ok(a)
        })
        .map(|v| assert_eq!(v, Value::Null));
    assert!(error.is_ok());
    assert_eq!(
        desk.mode.lock().session()?.planned().decks[0].id,
        b,
        "The newer choice stays"
    );

    check_playing_destination(&desk, rev(), a)?;
    // A failed copy frees its deck.
    let next = desk.reserve_computer(&free)?;
    let side = next.side;
    assert!(desk.load_copy(&free, next, |_| bail!("Offline")).is_err());
    assert!(!desk.checking(side));
    Ok(())
}

fn check_playing_destination(desk: &Arc<Desk>, before: u64, id: Id) -> Result<()> {
    // A copy requested while paused cannot replace a deck that started meanwhile.
    let onto = json!({"side":0,"before":before});
    let late = desk.reserve_computer(&onto)?;
    let error = desk
        .load_copy(&onto, late, |_| {
            let d = desk.mode.lock().session()?.planned().decks[0];
            desk.command(json!({"cmd":"control","change":
                {"op":"play","side":0,"value":1,"id":d.id,"rev":d.rev}}))?;
            let end = Instant::now() + Duration::from_secs(10);
            while !desk.mode.lock().session()?.planned().decks[0].playing {
                ensure!(Instant::now() < end, "It never started");
                std::thread::sleep(Duration::from_millis(1));
            }
            Ok(id)
        })
        .unwrap_err();
    assert!(error.to_string().contains("deck changed"), "{error}");
    assert!(
        desk.reserve_computer(&onto).is_err(),
        "Only a deliberate replacement can take a playing deck"
    );
    let replace = json!({"side":0,"before":before,"replace":true,"muteOnLoad":true});
    let waiting = desk.reserve_computer(&replace)?;
    assert!(
        desk.load_copy(&replace, waiting, |_| bail!("Offline"))
            .is_err()
    );
    assert!(desk.mode.lock().session()?.planned().decks[0].playing);
    let waiting = desk.reserve_computer(&replace)?;
    desk.load_copy(&replace, waiting, |_| Ok(id))?;
    loaded(desk, 0, id);
    let after = desk.mode.lock().session()?.planned().decks[0];
    assert!(!after.playing && after.fader == 0.);
    Ok(())
}

fn check_competing_loads(desk: &Arc<Desk>, free: &Value, a: Id, b: Id) -> Result<()> {
    // So does another copy for that deck, and a load that starts muted.
    let third = desk.reserve_computer(free)?.side;
    let click = |mute: bool| json!({"side":third,"before":0,"muteOnLoad":mute});
    let older = desk.reserve_computer(&click(false))?;
    let newer = desk.reserve_computer(&click(false))?;
    let result = desk.load_copy(&click(false), older, |current| {
        assert!(!current());
        Ok(a)
    })?;
    assert_eq!(result, Value::Null);
    let muted = json!({"cmd":"control","change":{"op":"select","side":third,"value":0,"id":b,"mute_on_load":true}});
    let result = desk.load_copy(&click(false), newer, |current| {
        desk.command(muted)?;
        assert!(!current());
        Ok(a)
    })?;
    assert_eq!(result, Value::Null);
    loaded(desk, third, b);
    Ok(())
}
#[test]
fn another_computers_list_opens_offline_until_it_is_removed() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "travel");
    let there = desk.keep_computer("Home", &[7; 32], false)?;
    let ask = |v: Value| desk.computers_request(&v);
    let saved = json!({"action":"saved","id":there.id});
    assert_eq!(ask(saved.clone())?["list"], Value::Null);
    let row = |key: &str| Listed {
        key: key.into(),
        title: "Tide".into(),
        ..Default::default()
    };
    let id = Id([9; 32]);
    desk.keep_listing(
        &there.id,
        &mut Listing {
            rows: vec![row("rb:1"), row("rb:2")],
            lists: vec![],
            withheld: 2,
            saved: 5,
        },
    )?;
    // The exact file behind a linked row is known once it was copied.
    desk.note_copy(&there.id, "rb:1", id)?;
    let list = ask(saved.clone())?;
    assert_eq!(list["busy"], false);
    let list = &list["list"];
    assert_eq!((&list["withheld"], &list["saved"]), (&json!(2), &json!(5)));
    assert_eq!(list["rows"][0]["id"], json!(id));
    assert!(list["rows"][1].get("id").is_none());
    assert!(ask(json!({"action":"saved","id":"../collection"})).is_err());
    // Linked again, one entry stays. Removed, it is out of sight until the
    // other computer knows.
    let again = desk.keep_computer("Home", &[8; 32], true)?;
    assert!(ask(saved).is_err());
    assert_eq!(read_book(&desk.root)?.len(), 1);
    desk.drop_computer(|c| c.id == again.id, false)?;
    assert_eq!(read_book(&desk.root)?.len(), 1);
    assert_eq!(desk.computers_view()?["computers"], json!([]));
    assert_eq!(fs::read_dir(desk.root.join(LISTS))?.count(), 0);
    // An answer that arrives after the removal leaves nothing behind.
    let mut late = Listing::default();
    assert!(desk.keep_listing(&there.id, &mut late).is_err());
    assert_eq!(fs::read_dir(desk.root.join(LISTS))?.count(), 0);
    Ok(())
}

#[cfg(windows)]
#[test]
fn a_link_that_went_one_way_is_dropped_and_said_once() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = desk(root.path(), "home");
    let old = json!([{"id":"a","name":"Laptop","secret":vec![7; 32],"serves":true}]);
    let sealed = crate::protected::dpapi(old.to_string().as_bytes(), CONTEXT, true)?;
    fs::write(desk.root.join(FILE), sealed)?;
    let said = desk.start_computers().unwrap_err().to_string();
    assert_eq!(said, "Link your computers again in Settings → Library");
    assert_eq!(desk.computers_view()?["computers"], json!([]));
    desk.start_computers()
}

impl Desk {
    /// Exercise the file protocol without a deck. Tests can stop the copy,
    /// cut the link or change the file after a particular block.
    pub(super) fn copy_from_computer(
        self: &Arc<Self>,
        id: &str,
        key: &str,
        step: &dyn Fn(u64, u64) -> bool,
    ) -> Result<Id> {
        let computer = self.computer(id)?;
        let _watch = self.watch(id);
        let progress = Cell::new((0, 0));
        let current = || self.paired(id) && step(progress.get().0, progress.get().1);
        let fetch = || {
            let mut open = self.dial(&computer, &current)?;
            let details = self.ask_track(&mut open, key, &current)?;
            let away = match self.place_track(*details, &current)? {
                Asked::Here(track) => return Ok(track),
                Asked::Away(away) => away,
            };
            let mut part = stream::Part::open(self, &away)?;
            self.pull(
                &mut open.link,
                &away.transfer,
                None,
                Some(&mut part),
                &|have| {
                    progress.set((have, away.size));
                    current()
                },
            )?;
            let entry = part.check(&away, &current)?;
            self.import_track(&away.row, entry, None)
        };
        let until = Instant::now() + Duration::from_secs(30);
        let track = loop {
            match fetch() {
                Ok(track) => break track,
                Err(e) => {
                    ensure!(self.paired(id), REMOVED);
                    if progress.get().0 == 0 {
                        break self.earlier_copy(id, key, &e).ok_or(e)?;
                    }
                    if !e.is::<Cut>() || Instant::now() >= until {
                        return Err(e);
                    }
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        };
        self.keep_track(id, key, track);
        Ok(track)
    }
}

fn wait_for_room(what: &str, done: &dyn Fn() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < Duration::from_secs(40), "{what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}
fn start_supplier(home: &Home, host: &Arc<Desk>) -> Result<(Computer, String)> {
    use crate::desk::sharing::tests::{enter, relay};
    let secret: Secret = rand::random();
    home.desk.keep_computer("Host", &secret, true)?;
    let there = host.keep_computer("Home", &secret, false)?;
    home.desk.start_computers()?;
    host.start_computers()?;
    wait_for_room("Computer online", &|| host.online(&there.id));
    enter(host, "Host", &relay()?)?;
    let invite = host.mode.lock().session()?.status.lock().invite.clone();
    let id = home.own;
    let click = json!({"side":0,"before":0,"emptyOnly":true,"id":there.id,"key":id});
    let reservation = host.reserve_computer(&click)?;
    assert_eq!(host.pick_computer(&click, reservation)?, json!(id));
    loaded(host, 0, id);
    Ok((there, invite))
}
fn check_both_copies(host: &Desk, guest: &Desk, id: Id, target: f64) -> Result<()> {
    let own = host.lib.load(id)?;
    let page = target as usize / selecta_engine::PAGE;
    for desk in [host, guest] {
        let mode = desk.mode.lock();
        let status = mode.session()?.status.lock();
        let clip = &status.group.as_ref().unwrap().clips[&id];
        assert_eq!(clip.misses(), 0);
        assert_eq!(status.reconnects, 0);
        assert_eq!(clip.page(page).unwrap(), own.page(page).unwrap());
    }
    assert!(guest.lib.lookup(id).is_err());
    Ok(())
}
/// Two active DJs and the supplier's other computer. Only the original
/// computer starts with the file. Both DJs render to memory.
#[test]
#[ignore = "needs a local relay"]
fn a_room_plays_from_a_linked_computer_while_copying() -> Result<()> {
    use crate::desk::sharing::tests::enter;
    let local: std::net::SocketAddrV4 = std::env::var("SELECTA_ROOMS_LOCAL")?.parse()?;
    assert!(local.ip().is_loopback());
    let home = home(120);
    let host = desk(home.root.path(), "host");
    let guest = desk(home.root.path(), "guest");
    let (there, invite) = start_supplier(&home, &host)?;
    let id = home.own;
    let control = |op, value| {
        let mode = host.mode.lock();
        let session = mode.session()?;
        session.request(session.change(0, op, value))
    };
    let deck = |desk: &Desk| {
        desk.mode
            .lock()
            .session()
            .unwrap()
            .live
            .lock()
            .mix
            .board
            .decks[0]
    };
    control(Op::Play, 0.)?;
    wait_for_room("Supplier plays", &|| deck(&host).playing);
    // A DJ joining a running set needs the earlier pages too.
    enter(&guest, "Guest", &invite)?;
    loaded(&guest, 0, id);
    wait_for_room("Guest plays", &|| deck(&guest).playing);
    assert!(!host.complete_file(id) && guest.lib.lookup(id).is_err());
    let track = host.lib.arriving(id).unwrap();
    let target = 85. * HZ;
    control(Op::Seek, 35. * HZ)?;
    control(Op::Seek, target)?;
    let both = |at: f64| [&host, &guest].iter().all(|d| deck(d).pos >= at);
    wait_for_room("Latest jump plays", &|| both(target));
    assert!(!host.complete_file(id));
    // Losing the source pauses both decks before an unprepared page. The
    // control connection survives and a late page cannot restart playback.
    home.desk.leave_computers();
    wait_for_room("Computer offline", &|| !host.online(&there.id));
    wait_for_room("Both decks paused", &|| {
        !deck(&host).playing && !deck(&guest).playing
    });
    assert!(deck(&host).pos < 100. * HZ && track.clip.arriving());
    home.desk.start_computers()?;
    wait_for_room("Copy checked", &|| host.lib.arriving(id).is_none());
    assert!(host.complete_file(id) && !track.clip.arriving());
    assert!(!deck(&host).playing && !deck(&guest).playing);
    let again = deck(&host).pos;
    control(Op::Play, 0.)?;
    wait_for_room("Both play the checked copy", &|| both(again + HZ));
    check_both_copies(&host, &guest, id, target)?;
    home.desk.leave_computers();
    host.leave_computers();
    Ok(())
}

/// `node Tests/own-devices.mjs` starts the relay in Rooms/ and runs this.
#[test]
#[ignore = "needs a local relay"]
fn two_desks_pair_and_copy_through_a_local_relay() -> Result<()> {
    relay::run()
}
