//! Timed stages of the large linked library scenario.
use super::*;
use computers::tests::Home;

pub(super) fn populate(home: &Home) -> Result<()> {
    let desk = &home.desk;
    let folder = home.root.path().join("many");
    fs::create_dir(&folder)?;
    let keys: Vec<String> = (0..18_000).map(|n| format!("rb:{}", n + 10)).collect();
    let mut items = serde_json::Map::new();
    for key in &keys {
        let file = folder.join(format!("{}.wav", &key[3..]));
        fs::write(&file, b"RIFF")?;
        items.insert(
            key.clone(),
            json!({"fields":{"Location":file,"Name":format!("Title of {key}"),
                "Artist":"A usual artist","AverageBpm":"174.00","Tonality":"8A","TotalTime":"312"}}),
        );
    }
    items.insert(
        "rb:1".into(),
        json!({"fields":{"Location":home.root.path().join("linked.wav"),"Name":"linked"}}),
    );
    let index = json!({"schema":1,"folders":0,"skipped_refs":0,"items":items,
        "lists":[{"key":"rk-list-2","name":"All","folder":[],"ids":keys}]});
    fs::write(
        desk.root.join("Imports/master.db"),
        serde_json::to_vec(&index)?,
    )?;
    desk.library_request("xml", &json!({"method":"refresh"}))?;

    Ok(())
}

pub(super) fn measure_listing(desk: &Desk) -> Result<()> {
    for list in ["rk-list-2", "all"] {
        let start = Instant::now();
        let rows = desk.shared_tracks(list);
        let listed = start.elapsed();
        let (mut slowest, mut bytes) = (Duration::ZERO, 0);
        for page in rows.chunks(PAGE_TRACKS) {
            let start = Instant::now();
            for row in page.iter().filter(|row| row.starts_with("rb:")) {
                let track = desk.unread_track(row, Id([255; 32])).unwrap();
                bytes += serde_json::to_vec(&track)?.len();
            }
            slowest = slowest.max(start.elapsed());
        }
        println!(
            "{list}: {} rows listed in {listed:.0?}, all pages in {:.0?}, the slowest {slowest:.1?}, {} bytes a row",
            rows.len(),
            start.elapsed() - listed,
            bytes / rows.len()
        );
    }
    let start = Instant::now();
    assert!(desk.may_ask("rb:17000", |list| list == "rk-list-2"));
    println!("asked in {:.1?}", start.elapsed());

    Ok(())
}

pub(super) fn connect(home: &Home) -> Result<Arc<Desk>> {
    let desk = &home.desk;
    // The same through a room, both desks asking as often as their windows do.
    enter(desk, "Owner", &relay()?)?;
    let invite = desk.mode.lock().session()?.status.lock().invite.clone();
    let root = home.root.path();
    let guest = Desk::new(root.join("guest"), root.into(), "sharing".into())?;
    enter(&guest, "Guest", &invite)?;
    let room = poll(desk)?["room"].clone();
    desk.dispatch(json!({"cmd":"sharing","action":"room_share","room":room,"enabled":true}))?;

    Ok(guest)
}

fn fetch(guest: &Arc<Desk>, owner: &Value, events: &mut VecDeque<Value>) -> Result<()> {
    let room = guest.mode.lock().session()?.library_generation();
    let reply = guest.dispatch(json!({"cmd":"sharing","action":"fetch","room":room,
                    "owner":owner,"key":wire_key("all")}))?;
    events.extend(reply["events"].as_array().unwrap().clone());

    Ok(())
}

struct Pages {
    start: Instant,
    first: Duration,
    got: usize,
    linked: Value,
}
impl Pages {
    fn receive(&mut self, event: &Value) -> bool {
        self.got += event["tracks"].as_array().unwrap().len();
        if self.first.is_zero() {
            self.first = self.start.elapsed();
        }
        if event["more"] == false {
            let took = self.start.elapsed();
            println!(
                "{} rows in the room: {:.0?} to the first, {took:.1?} to the last",
                self.got, self.first
            );
            assert_eq!(self.got, 18_002);
            return true;
        }
        if let Some(track) = event["tracks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["title"] == "linked")
        {
            self.linked = track["id"].clone();
        }

        false
    }
}

pub(super) fn measure_transfer(desk: &Arc<Desk>, guest: &Arc<Desk>) -> Result<(Value, Value)> {
    let mut events = VecDeque::new();
    let mut pages = Pages {
        start: Instant::now(),
        first: Duration::ZERO,
        got: 0,
        linked: Value::Null,
    };
    loop {
        poll(desk)?;
        events.extend(poll(guest)?["events"].as_array().unwrap().clone());
        while let Some(event) = events.pop_front() {
            match event["op"].as_str() {
                Some("index") if event["lists"][0].is_object() => {
                    fetch(guest, &event["owner"], &mut events)?;
                    pages.got = 0;
                }
                Some("page") if pages.receive(&event) => {
                    return Ok((event["owner"].clone(), pages.linked));
                }
                _ => {}
            }
        }
        ensure!(
            pages.start.elapsed().as_secs() < 120,
            "{} rows, then no more",
            pages.got
        );
        thread::sleep(Duration::from_millis(25));
    }
}

pub(super) fn measure_load(
    home: &Home,
    guest: &Arc<Desk>,
    owner: Value,
    linked: Value,
) -> Result<()> {
    let desk = &home.desk;
    // Loading one of them sends no list again.
    let start = Instant::now();
    let room = guest.mode.lock().session()?.library_generation();
    guest.dispatch(
        json!({"cmd":"sharing","action":"load","room":room,"owner":owner,"id":linked,"side":0}),
    )?;
    let mut indexes = 0;
    let mut loaded = None;
    while start.elapsed().as_secs() < 5 {
        poll(desk)?;
        let events = poll(guest)?["events"].as_array().unwrap().clone();
        indexes += events.iter().filter(|e| e["op"] == "index").count();
        if guest.mode.lock().session()?.planned().decks[0].id == home.linked {
            loaded.get_or_insert(start.elapsed());
        }
        thread::sleep(Duration::from_millis(25));
    }
    println!(
        "loaded in {:.0?}, {indexes} new indexes",
        loaded.context("Not loaded")?
    );
    assert_eq!(indexes, 0);
    Ok(())
}
