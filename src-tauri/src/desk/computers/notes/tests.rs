use super::super::tests::{desk, home};
use super::*;

fn note(desk: &Desk, id: Id, new: &str) -> Result<()> {
    let was = words(desk, id);
    desk.library_request(
        "cues",
        &json!({"action":"note","id":id,"was":was,"text":new}),
    )?;
    desk.flush_library()
}

fn words(desk: &Desk, id: Id) -> String {
    desk.data
        .lock()
        .catalog
        .notes
        .get(&id.to_string())
        .map(|n| n.track.clone())
        .unwrap_or_default()
}

pub(super) fn eventually(what: &str, ready: impl Fn() -> bool) -> Result<Duration> {
    let start = Instant::now();
    while !ready() {
        ensure!(
            start.elapsed() < Duration::from_secs(18),
            "Timed out waiting for {what}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    Ok(start.elapsed())
}

#[test]
#[ignore = "needs a local relay"]
fn two_computers_exchange_notes_and_private_playlists() -> Result<()> {
    let relay: std::net::SocketAddrV4 = std::env::var("SELECTA_ROOMS_LOCAL")?.parse()?;
    assert!(relay.ip().is_loopback());
    let home = home(6);
    let a = &home.desk;
    let b = desk(home.root.path(), "other");
    let id = home.own;
    a.library_request("privacy", &json!({"id":id,"private":true}))?;
    a.library_request(
        "playlist",
        &json!({"action":"create","name":"Private file","id":id}),
    )?;
    note(a, id, "First")?;
    note(&b, id, "Second")?;
    let secret: Secret = rand::random();
    let ab = a.keep_computer("B", &secret, true)?;
    let ba = b.keep_computer("A", &secret, false)?;
    a.start_computers()?;
    b.start_computers()?;
    check_initial_copy(a, &b, id, &ab.id, &ba.id)?;
    check_live(a, &b, id)?;
    check_removal(a, &b, id, &ab.id, &ba.id)
}

fn check_initial_copy(a: &Arc<Desk>, b: &Arc<Desk>, id: Id, ab: &str, ba: &str) -> Result<()> {
    let same = || {
        let text = words(a, id);
        text == words(b, id)
            && text.lines().count() == 2
            && text.contains("First")
            && text.contains("Second")
    };
    let elapsed = eventually("two-way notes", same)?;
    println!("first exchange {elapsed:?}");
    eventually("playlist", || {
        b.data
            .lock()
            .catalog
            .playlists
            .iter()
            .any(|l| l.name == "Private file" && l.ids == [id.to_string()])
    })?;
    eventually("status", || {
        a.computers.sync.time(ab).is_some() && b.computers.sync.time(ba).is_some()
    })?;
    assert_eq!(b.waiting_notes().0, 1);
    assert!(
        b.browse_computer(ba, &|| true)?
            .rows
            .iter()
            .all(|r| r.key != id.to_string())
    );
    // The flag is durable even after an interrupted delivery.
    assert!(
        b.copy_from_computer(ba, &id.to_string(), &|done, _| done == 0)
            .is_err()
    );
    assert!(b.private(id));
    assert_eq!(b.copy_from_computer(ba, &id.to_string(), &|_, _| true)?, id);
    assert!(b.private(id) && a.private(id));
    assert_eq!(b.waiting_notes().0, 0);
    Ok(())
}

fn check_live(a: &Desk, b: &Desk, id: Id) -> Result<()> {
    note(a, id, "Live")?;
    let took = eventually("live change", || words(b, id) == "Live")?;
    println!("live exchange {took:?}");
    let count = || {
        a.computers.notes_asked.load(Ordering::Relaxed)
            + b.computers.notes_asked.load(Ordering::Relaxed)
    };
    std::thread::sleep(Duration::from_secs(3));
    let before = count();
    std::thread::sleep(Duration::from_secs(5));
    assert_eq!(
        before,
        count(),
        "An acknowledgement woke the other computer again"
    );
    println!("No more pages after {before} requests");
    Ok(())
}

fn check_removal(a: &Arc<Desk>, b: &Arc<Desk>, id: Id, ab: &str, ba: &str) -> Result<()> {
    b.leave_computers();
    eventually("close", || !a.online(ab))?;
    note(a, id, "Offline")?;
    b.start_computers()?;
    eventually("restart", || words(b, id) == "Offline")?;
    b.remove_computer(ba)?;
    eventually("remove", || !a.paired(ab))?;
    assert!(!a.data.lock().catalog.heard.contains_key(ab));
    assert!(!a.data.lock().catalog.heard.contains_key(&cursor(ab)));
    assert!(!b.data.lock().catalog.heard.contains_key(&cursor(ba)));
    assert!(!b.data.lock().catalog.heard.contains_key(ba));
    note(a, id, "Unlinked")?;
    assert_eq!(words(b, id), "Offline");
    assert!(b.lib.lookup(id)?.path.is_file());
    a.leave_computers();
    b.leave_computers();
    Ok(())
}

#[test]
fn a_bad_page_applies_nothing_and_an_old_reader_can_still_browse() -> Result<()> {
    let home = home(2);
    let a = &home.desk;
    let b = desk(home.root.path(), "other");
    let id = home.own;
    note(a, id, "https://example.test\nnotes")?;
    note(a, Id([7; 32]), "good")?;
    let mut changes = Page::next(a, "B", &Mark::default())?;
    assert_eq!(changes.tracks.len(), 2);
    let wire = serde_json::to_string(&changes)?;
    assert!(!wire.contains("Tide") && !wire.contains("own.wav") && !wire.contains("marks"));
    changes.tracks[1]
        .items
        .get_mut("track")
        .unwrap()
        .now
        .as_mut()
        .unwrap()
        .note
        .push('\t');
    assert!(changes.take(&b, "A", "peer").is_err());
    assert!(b.data.lock().catalog.notes.is_empty());
    assert!(b.data.lock().catalog.heard.is_empty());
    let good: Page = serde_json::from_str(&wire)?;
    good.take(&b, "A", "peer")?;
    assert_eq!(words(&b, id), "https://example.test\nnotes");
    let position = b.data.lock().catalog.writer.position();
    serde_json::from_str::<Page>(&wire)?.take(&b, "A", "peer")?;
    assert_eq!(b.data.lock().catalog.writer.position(), position);
    let mut reader = Reader::new(Arc::downgrade(a), "B");
    assert!(matches!(
        reader.reply(json!({"op":"future"})).0,
        Reply::Error { .. }
    ));
    assert!(matches!(
        reader.reply(json!({"op":"list","offset":0})).0,
        Reply::List { .. }
    ));
    a.library_request("privacy", &json!({"id":id,"private":true}))?;
    a.library_request(
        "playlist",
        &json!({"action":"create","id":id,"name":"Mine"}),
    )?;
    assert!(matches!(
        reader.reply(json!({"op":"track","key":id})).0,
        Reply::Error { .. }
    ));
    let Reply::Track(track) = reader
        .reply(json!({"op":"track","key":id,"playlist":true}))
        .0
    else {
        bail!("Missing playlist file")
    };
    assert!(track.private);
    a.data.lock().catalog.playlists.clear();
    assert!(matches!(
        reader
            .reply(json!({"op":"block","transfer":track.transfer,"offset":0}))
            .0,
        Reply::Error { .. }
    ));
    Ok(())
}

#[test]
fn a_failed_private_mark_refuses_the_copy_then_retry_persists_it() -> Result<()> {
    let home = home(2);
    let a = &home.desk;
    let id = home.own;
    fs::create_dir(a.root.join("collection.tmp"))?;
    assert!(a.protect_copy(id).is_err());
    assert!(!a.private(id));
    fs::remove_dir(a.root.join("collection.tmp"))?;
    a.protect_copy(id)?;
    assert!(a.private(id));
    let data: Data = serde_json::from_slice(&fs::read(a.root.join("collection.json"))?)?;
    assert!(data.catalog.protected(id));
    Ok(())
}

pub(super) fn isolated(root: &Path, name: &str) -> Result<Arc<Desk>> {
    Desk::open(
        root.join(name),
        root.to_path_buf(),
        format!("auto-{name}"),
        true,
    )
}

fn marker(at: u64, pad: Option<usize>, note: &str) -> State {
    State {
        at: Some(at),
        end: None,
        memory: pad.is_none(),
        pad,
        name: String::new(),
        art: None,
        hidden: false,
        note: note.into(),
        hover: false,
    }
}

fn edit(c: &mut Catalog, id: Id, key: &str, state: State, parts: &[Part], time: u64) -> Result<()> {
    let source = id.to_string();
    let notes = c.notes.entry(source.clone()).or_default();
    let when = notes.when.entry(key.into()).or_default();
    c.writer
        .change(when, &source, parts.iter().copied(), time, &mut c.eras)?;
    store_marker(
        c.local.entry(id).or_default(),
        notes,
        key,
        Some(&state),
        None,
    )
}

pub(super) fn exchange(a: &Desk, b: &Desk) -> Result<usize> {
    let mut pages = 0;
    let mut heard = b
        .data
        .lock()
        .catalog
        .heard
        .get("a")
        .cloned()
        .unwrap_or_default();
    loop {
        let page = Page::next(a, "b", &heard)?;
        if page.empty() && page.upto == heard {
            return Ok(pages);
        }
        ensure!(
            page.upto != heard && pages < 1000,
            "Journal stopped advancing"
        );
        heard = page.upto.clone();
        let packet = serde_json::to_vec(&Request::Notes(page))?;
        let Request::Notes(page) = serde_json::from_slice(&packet)? else {
            unreachable!()
        };
        page.take(b, "a", "A")?;
        pages += 1;
    }
}

fn cut_first_page(a: &Desk, b: &Desk) -> Result<(Mark, Vec<u8>)> {
    let first = Page::next(a, "b", &Mark::default())?;
    assert!(first.bytes()? <= PAGE_BYTES);
    let stop = first.upto.clone();
    let bytes = serde_json::to_vec(&first)?;
    assert!(serde_json::from_slice::<Page>(&bytes[..bytes.len() / 2]).is_err());
    first.take(b, "a", "A")?;
    assert_eq!(b.data.lock().catalog.heard["a"], stop);
    b.flush_library()?;
    let backup = fs::read(b.root.join("collection.json"))?;
    assert!(exchange(a, b)? > 0);
    assert_eq!(exchange(a, b)?, 0);
    Ok((stop, backup))
}

#[test]
fn a_link_cut_and_restored_library_resume_the_same_page_without_duplicates() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (a, b) = (
        isolated(root.path(), "first")?,
        isolated(root.path(), "second")?,
    );
    let id = Id([71; 32]);
    let insert = |first: u64, end: u64| -> Result<()> {
        let mut data = a.data.lock();
        for n in first..end {
            let key = format!("mine-{n}");
            edit(
                &mut data.catalog,
                id,
                &key,
                marker(n, None, &"♫".repeat(15_000)),
                &[Part::Name, Part::Note, Part::Place],
                5000,
            )?;
        }
        Ok(())
    };
    insert(0, 40)?;
    let (stop, backup) = cut_first_page(&a, &b)?;
    insert(40, 42)?;
    assert_eq!(exchange(&a, &b)?, 1);
    *b.data.lock() = serde_json::from_slice(&backup)?;
    b.data.lock().catalog.start_writer();
    assert!(exchange(&a, &b)? > 0);
    assert_eq!(b.data.lock().catalog.local[&id].cues.len(), 42);
    assert_eq!(exchange(&a, &b)?, 0);
    insert(42, 43)?;
    let stale = Page::next(&a, "b", &stop)?;
    b.computers.removed.lock().insert("a".into());
    assert!(stale.take(&b, "a", "A").is_err());
    assert_eq!(b.data.lock().catalog.local[&id].cues.len(), 42);
    b.computers.removed.lock().clear();
    b.data.lock().catalog.heard.clear();
    assert!(exchange(&a, &b)? > 0);
    assert_eq!(b.data.lock().catalog.local[&id].cues.len(), 43);
    Ok(())
}

#[test]
fn an_incoming_page_survives_a_failed_playlist_save_and_its_own_retry() -> Result<()> {
    use selecta_room::playlists::List;
    let root = tempfile::tempdir()?;
    let (a, b) = (
        isolated(root.path(), "left")?,
        isolated(root.path(), "right")?,
    );
    let id = Id([57; 32]);
    let key = "mine-0000000000000001";
    note(&a, id, "Keep this note")?;
    b.change(|data| {
        data.catalog.playlists.push(List {
            key: key.into(),
            name: "Keep this list".into(),
            ids: vec![id.to_string()],
            ..Default::default()
        });
        Ok(())
    })?;
    let incoming = Page::next(&a, "b", &Mark::default())?;
    let mark = incoming.upto.clone();
    let block = b.root.join("collection.tmp");
    fs::create_dir(&block)?;
    let start = std::sync::Barrier::new(2);
    std::thread::scope(|scope| -> Result<()> {
        let disk = b.disk.lock();
        let save =
            scope.spawn(|| b.library_request("playlist", &json!({"action":"delete","key":key})));
        eventually("tentative removal", || {
            b.data.lock().catalog.playlists.is_empty()
        })?;
        assert!(b.files.try_lock().is_none());
        let arrival = scope.spawn(|| {
            start.wait();
            incoming.take(&b, "a", "Other")
        });
        start.wait();
        drop(disk);
        assert!(save.join().unwrap().is_err());
        arrival.join().unwrap()
    })?;
    // The command failed, and the page has been accepted but isn't on disk.
    assert!(b.flush_library().is_err());
    assert_eq!(words(&b, id), "Keep this note");
    let snapshot = || -> Result<Data> {
        Ok(serde_json::from_slice(&fs::read(
            b.root.join("collection.json"),
        )?)?)
    };
    assert!(!snapshot()?.catalog.heard.contains_key("a"));
    fs::remove_dir(block)?;
    b.flush_library()?;
    let c = snapshot()?.catalog;
    assert_eq!(c.playlists[0].key, key);
    assert_eq!(c.notes[&id.to_string()].track, "Keep this note");
    assert_eq!(c.heard["a"], mark);
    assert_eq!(exchange(&a, &b)?, 0);
    Ok(())
}

#[test]
fn an_unread_source_row_waits_for_silence_and_only_the_recording_can_match() -> Result<()> {
    let sender = home(2);
    let a = &sender.desk;
    let id = sender.linked;
    a.resolve_native(&json!({"key":"rb:1", "epoch":1}))?;
    note(a, id, "First break")?;
    for receiver in [home(2), home(3)] {
        let b = &receiver.desk;
        // The test mixer can stop an empty deck on its next render. A
        // room keeps the desk in a set for the entire exchange.
        b.mode.lock().session()?.status.lock().role = Actor::Host;
        exchange(a, b)?;
        let mut skipped = HashSet::new();
        assert!(b.in_a_set());
        assert!(b.lib.lookup(receiver.linked).is_err());
        assert!(b.next_linked_row(false, &mut skipped));
        assert!(b.lib.lookup(receiver.linked).is_err());
        assert_eq!(b.waiting_notes().0, 1);
        {
            let mode = b.mode.lock();
            let me = selecta_room::stage::Person {
                role: Actor::Host,
                ..Default::default()
            };
            let mut status = mode.session()?.status.lock();
            status.group.get_or_insert_default().people = vec![me];
        }
        assert!(!b.in_a_set() && b.quiet(), "nobody else is here");
        {
            let mode = b.mode.lock();
            let mut status = mode.session()?.status.lock();
            status.role = Actor::Solo;
            status.group = None;
        }
        assert!(!b.in_a_set());
        assert!(b.next_linked_row(true, &mut skipped));
        assert!(!b.next_linked_row(true, &mut skipped));
        assert_eq!(b.lib.lookup(receiver.linked)?.id, receiver.linked);
        if receiver.linked == id {
            assert_eq!(words(b, receiver.linked), "First break");
            assert_eq!(b.waiting_notes().0, 0);
        } else {
            assert_eq!(words(b, receiver.linked), "");
            assert_eq!(b.waiting_notes().0, 1);
        }
    }
    Ok(())
}

#[test]
fn imported_aliases_keep_local_positions_and_ambiguous_matches_stay_separate() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (a, b) = (
        isolated(root.path(), "left")?,
        isolated(root.path(), "right")?,
    );
    let id = Id([22; 32]);
    let key = id.to_string();
    let import = |c: &mut Catalog, at: u64| -> Result<()> {
        let cue = |name: &str, at: u64, pad: Option<usize>| Cue {
            key: name.into(),
            name: name.into(),
            slot: pad,
            at,
            kind: "cue".into(),
            ..Default::default()
        };
        let cues = vec![
            cue("local", at, Some(1)),
            cue("same", at, None),
            cue("twin", at, None),
        ];
        c.linked = Some(serde_json::from_value(json!({
            "file":"library.xml","stamp":"1","lists":[],"missing":0,"skipped_refs":0,
            "items":{key.clone():{"cues":cues}}
        }))?);
        Ok(())
    };
    import(&mut b.data.lock().catalog, 500)?;
    edit(
        &mut a.data.lock().catalog,
        id,
        "there",
        marker(500, Some(1), "One"),
        &[Part::Note],
        5,
    )?;
    edit(
        &mut a.data.lock().catalog,
        id,
        "extra",
        marker(500, None, "Two"),
        &[Part::Note],
        5,
    )?;
    exchange(&a, &b)?;
    {
        let mut d = b.data.lock();
        assert_eq!(d.catalog.notes[&key].aliases["there"], "local");
        assert!(!d.catalog.notes[&key].aliases.contains_key("extra"));
        assert_eq!(d.catalog.notes[&key].on["local"].text, "One");
        assert_eq!(d.catalog.visible_cues(id).count(), 4);
        import(&mut d.catalog, 750)?;
    }
    edit(
        &mut a.data.lock().catalog,
        id,
        "there",
        marker(500, Some(1), "Three"),
        &[Part::Note],
        6,
    )?;
    exchange(&a, &b)?;
    {
        let mut d = b.data.lock();
        let get = |c: &Catalog| Track::read(c, &key).change("local").unwrap().now.unwrap();
        assert_eq!(get(&d.catalog).at, Some(750));
        assert_eq!(get(&d.catalog).name, "local");
        assert_eq!(get(&d.catalog).note, "Three");
        d.catalog.linked = None;
        let fallback = get(&d.catalog);
        assert_eq!((fallback.at, fallback.pad), (Some(750), Some(1)));
        import(&mut d.catalog, 900)?;
        assert_eq!(get(&d.catalog).at, Some(900));
    }
    assert_eq!(exchange(&a, &b)?, 0);
    Ok(())
}

#[test]
fn the_initial_exchange_skips_untouched_copies_and_stamps_only_once() -> Result<()> {
    let mut c = Catalog::default();
    let id = Id([4; 32]);
    let item = c.local.entry(id).or_default();
    for key in ["mine-a", "rb-copy"] {
        item.cues.push(Cue {
            key: key.into(),
            ..Default::default()
        });
    }
    item.hidden.insert("gone".into());
    items::legacy(&mut c)?;
    let stamp = c.writer.position();
    items::legacy(&mut c)?;
    assert_eq!(c.writer.position(), stamp);
    let when = &c.notes[&id.to_string()].when;
    assert_eq!(when.len(), 2);
    assert_eq!(when["mine-a"].newest(), 1);
    assert_eq!(when["gone"].newest(), 1);
    Ok(())
}

#[test]
fn an_incoming_first_page_preserves_a_local_cue_from_before_linking() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (a, b) = (
        isolated(root.path(), "first")?,
        isolated(root.path(), "other")?,
    );
    let id = Id([74; 32]);
    let key = "mine-old";
    b.data
        .lock()
        .catalog
        .local
        .entry(id)
        .or_default()
        .cues
        .push(Cue {
            key: key.into(),
            at: 125,
            name: "Start".into(),
            ..Default::default()
        });
    edit(
        &mut a.data.lock().catalog,
        id,
        key,
        marker(22, None, "Other"),
        &[Part::Note],
        3,
    )?;
    assert_eq!(exchange(&a, &b)?, 1);
    let d = b.data.lock();
    let c = Track::read(&d.catalog, &id.to_string())
        .change(key)
        .unwrap();
    assert_eq!(c.when.last[&Part::Place].0, 1);
    let s = c.now.unwrap();
    assert_eq!(
        (s.at, s.name.as_str(), s.note.as_str()),
        (Some(125), "Start", "Other")
    );
    Ok(())
}

fn seed_mixed_page(desk: &Desk, i: u8) -> Result<()> {
    let mut data = desk.data.lock();
    let c = &mut data.catalog;
    for n in 0..40 {
        let id = Id([1 + n + i * 50; 32]);
        edit(
            c,
            id,
            "mine-a",
            marker(100, None, &"a".repeat(32000)),
            &[Part::Place, Part::Note],
            4,
        )?;
        if n % 10 == 0 {
            c.playlists.push(serde_json::from_value(
                json!({"key":format!("mine-{:016x}",1+n+i*50),
                    "name":format!("Order {i} {n}"),"ids":[id],"folder":[]}),
            )?);
            c.settle()?;
        }
    }
    Ok(())
}

#[test]
fn playlist_and_marker_pages_share_the_same_cursor_in_both_directions() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (a, b) = (
        isolated(root.path(), "first")?,
        isolated(root.path(), "next")?,
    );
    seed_mixed_page(&a, 0)?;
    seed_mixed_page(&b, 1)?;
    std::thread::scope(|s| -> Result<()> {
        let a_to_b = s.spawn(|| exchange(&a, &b));
        let b_to_a = exchange(&b, &a)?;
        assert!(b_to_a > 1 && a_to_b.join().unwrap()? > 1);
        Ok(())
    })?;
    // Follow through the local stamps of arrivals. No new stamp on an echo.
    exchange(&a, &b)?;
    exchange(&b, &a)?;
    assert_eq!((exchange(&a, &b)?, exchange(&b, &a)?), (0, 0));
    for desk in [&a, &b] {
        let data = desk.data.lock();
        assert_eq!(data.catalog.notes.len(), 80);
        assert_eq!(data.catalog.playlists.len(), 8);
    }
    Ok(())
}

#[test]
#[ignore = "large synthetic library"]
fn eighteen_thousand_tracks_with_a_live_deck() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (a, b) = (
        isolated(root.path(), "first")?,
        isolated(root.path(), "next")?,
    );
    let n = 18000u64;
    {
        let mut data = a.data.lock();
        let c = &mut data.catalog;
        for i in 1..=n {
            let mut id = Id::default();
            id.0[..8].copy_from_slice(&i.to_le_bytes());
            let source = id.to_string();
            let notes = c.notes.entry(source.clone()).or_default();
            notes.track = format!("Some words for recording {i}");
            c.writer.change(
                notes.when.entry("track".into()).or_default(),
                &source,
                [Part::Note],
                10,
                &mut c.eras,
            )?;
            for pad in 0..4 {
                edit(
                    c,
                    id,
                    &format!("mine-{pad}"),
                    marker(100 + pad as u64 * 200, Some(pad), "Keep this cue"),
                    &[Part::Place, Part::Name, Part::Look, Part::Note],
                    11,
                )?;
            }
        }
    }
    let deck = selecta_engine::Deck {
        id: Id([199; 32]),
        length: 1000,
        playing: true,
        ..Default::default()
    };
    for desk in [&a, &b] {
        selecta_desk::catalog::add_cue(
            &mut desk.data.lock().catalog.local,
            deck.id,
            150,
            Some(0),
            "Live cue".into(),
        )?;
        desk.mode.lock().session()?.live.lock().mix.board.decks[0].playing = true;
        assert!(desk.in_a_set());
    }
    let start = Instant::now();
    let mut sent = 0;
    let mut pages = 0;
    let mut heard = Mark::default();
    let finish = AtomicBool::new(false);
    let mut pace = Pace(start);
    std::thread::scope(|s| -> Result<()> {
        let lock = s.spawn(|| {
            let mut wait = [vec![], vec![]];
            while !finish.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(2));
                for (i, desk) in [&a, &b].into_iter().enumerate() {
                    let now = Instant::now();
                    let jump = desk.hot_pad(0, &deck, 0, false).unwrap().unwrap();
                    assert_eq!(jump.value, 150.);
                    wait[i].push(now.elapsed());
                }
            }
            wait
        });
        let run = (|| -> Result<()> {
            loop {
                let page = Page::next(&a, "b", &heard)?;
                if page.empty() {
                    break;
                }
                assert!(page.upto.0 > heard.0);
                heard = page.upto.clone();
                let payload = serde_json::to_vec(&Request::Notes(page))?;
                assert!(payload.len() <= PAGE_BYTES);
                sent += payload.len();
                pages += 1;
                pace.wait(a.in_a_set(), payload.len() as u64);
                let Request::Notes(copy) = serde_json::from_slice(&payload)? else {
                    unreachable!()
                };
                copy.take(&b, "a", "A")?;
            }
            Ok(())
        })();
        finish.store(true, Ordering::Relaxed);
        let (samples, wait) = {
            let times = lock.join().unwrap();
            (
                times[0].len(),
                times.map(|mut t| {
                    t.sort_unstable();
                    (t[t.len() * 99 / 100], *t.last().unwrap())
                }),
            )
        };
        println!(
            "{n} tracks, {pages} pages, {sent} bytes, {:?}, {samples} hot cues per computer, (p99, max) {wait:?}",
            start.elapsed()
        );
        run
    })?;
    {
        let data = b.data.lock();
        let c = &data.catalog;
        // Preparing the first incoming page also dates the receiver's
        // pre-existing live cue, independently of the incoming tracks.
        assert_eq!(c.notes.len(), n as usize + 1);
        assert_eq!(c.local[&deck.id].cues.len(), 1);
        assert_eq!(c.notes[&deck.id.to_string()].when.len(), 1);
        for i in 1..=n {
            let mut id = Id::default();
            id.0[..8].copy_from_slice(&i.to_le_bytes());
            let notes = &c.notes[&id.to_string()];
            assert_eq!(notes.track, format!("Some words for recording {i}"));
            assert_eq!(notes.when.len(), 5);
            assert_eq!(c.local[&id].cues.len(), 4);
        }
    }
    assert_eq!(exchange(&a, &b)?, 0);
    Ok(())
}
