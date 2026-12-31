use super::*;
mod destinations;
mod lab;
pub(super) struct Fake {
    pub(super) store: visuals::Store,
    camera: Arc<camera::Camera>,
    start: Instant,
    samples: Vec<[f32; 2]>,
}

impl Fake {
    fn new(root: &Path) -> Self {
        // A repeating sine sweep exercises the actual spectrum and shader paths.
        let mut samples = spectrum::buffer();
        let n = samples.len() as f32;
        for (i, sample) in samples.iter_mut().enumerate() {
            let t = i as f32 / n;
            *sample = [0.4 * (std::f32::consts::TAU * t * (9. + 405. * t)).sin(); 2];
        }
        samples.extend_from_within(..);
        Self {
            store: visuals::Store::open(root),
            camera: Default::default(),
            start: Instant::now(),
            samples,
        }
    }
}

impl Source for Fake {
    fn shows(&self) -> Option<Arc<Value>> {
        self.store.shows()
    }
    fn logo(&self) -> Arc<Value> {
        self.store.logo()
    }
    fn director(&self) -> Arc<Value> {
        self.store.director()
    }
    fn dmx(&self) -> Option<Arc<Value>> {
        self.store.dmx()
    }
    fn dj(&self, logo: &str) -> Option<crate::services::Picture> {
        (logo == "oxide-cloud/p-1").then(|| crate::services::Picture {
            mime: "image/svg+xml",
            bytes: Arc::new(b"<svg/>".to_vec()),
        })
    }
    fn camera(&self) -> Option<Arc<camera::Camera>> {
        Some(self.camera.clone())
    }
    fn state(&self, prev: &mut Value) {
        let mut board = Board::default();
        board.decks[0].id = Id([7; 32]);
        board.decks[0].length = RATE as usize * 60;
        board.decks[0].marks.bpm = 120.;
        board.decks[0].playing = true;
        // A missing speed makes the projected position and shader beat nonfinite.
        let at = (self.start.elapsed().as_secs_f64() * f64::from(RATE)) as u64;
        board.decks[0].pos = (at % board.decks[0].length as u64) as f64;
        let decks = board
            .decks
            .iter()
            .enumerate()
            .map(|(i, d)| {
                json!({
                    "id": d.id, "rev": d.rev, "pos": d.pos, "starts": d.starts,
                    "speed": if d.playing { board.speed(i) } else { 0. },
                    "loop_in": d.loop_in, "loop_out": d.loop_out, "remaining": 0
                })
            })
            .collect::<Vec<_>>();
        let motion = json!({"at": at, "decks": decks});
        let songs = [Song {
            id: Id([7; 32]),
            title: "Shown".into(),
            ..Song::default()
        }];
        *prev = state_json(&motion, &board, &[0.5, 0., 0., 0.], 0.5, &songs);
    }
    fn wave(&self, _: Id) -> Option<Vec<u8>> {
        Some(vec![1, 2, 3, 4])
    }
    fn cover(&self, _: Id) -> Option<Vec<u8>> {
        None
    }
    fn spectrum(&self, heard: &mut usize) -> Option<(Vec<f32>, spectrum::Sound)> {
        let last = std::mem::replace(heard, *heard + 1024);
        let n = self.samples.len() / 2;
        let start = *heard % n;
        let sound = spectrum::listen(&self.samples[start..start + n], *heard, last);
        Some((vec![-20.; 30], sound))
    }
    fn limit_flashing(&self) -> bool {
        self.store.limit_flashing()
    }
}
pub(super) fn start_stage(root: &Path) -> (Arc<Fake>, Link) {
    let fake = Arc::new(Fake::new(root));
    let link = Link::start(root, Arc::downgrade(&fake), assets(), Default::default()).unwrap();
    (fake, link)
}

pub(super) fn assets() -> Assets {
    Arc::new(|path: &str| match path {
        "stage.html" => Some((b"<canvas>".to_vec(), "text/html".into())),
        "assets/stage.js" => Some((b"1".to_vec(), "text/javascript".into())),
        // The Tauri resolver answers unknown names with index.html.
        _ => Some((b"<main>".to_vec(), "text/html".into())),
    })
}
fn get(link: &Link, path: &str, host: Option<&str>) -> String {
    let url = url::Url::parse(&link.addr).unwrap();
    let addr = format!("127.0.0.1:{}", url.port().unwrap());
    let mut socket = TcpStream::connect(&addr).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let host = host.unwrap_or(&addr);
    write!(socket, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
    let mut out = String::new();
    let _ = socket.read_to_string(&mut out);
    out
}
fn get_range(link: &Link, path: &str, range: &str) -> String {
    let url = url::Url::parse(&link.addr).unwrap();
    let addr = format!("127.0.0.1:{}", url.port().unwrap());
    let mut socket = TcpStream::connect(&addr).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    write!(
        socket,
        "GET {path} HTTP/1.1\r\nHost: {addr}\r\nRange: {range}\r\n\r\n"
    )
    .unwrap();
    let mut out = String::new();
    let _ = socket.read_to_string(&mut out);
    out
}
/// Reads one `length + JPEG` packet.
fn packet(stream: &mut TcpStream) -> Vec<u8> {
    let mut size = [0; 4];
    stream.read_exact(&mut size).unwrap();
    let mut jpeg = vec![0; u32::from_be_bytes(size) as usize];
    stream.read_exact(&mut jpeg).unwrap();
    jpeg
}
#[test]
fn the_webcam_streams_only_while_program_has_its_layer() {
    let dir = tempfile::tempdir().unwrap();
    let (fake, link) = start_stage(dir.path());
    let url = url::Url::parse(&link.addr).unwrap();
    let path = format!("{}camera", url.path());
    let take = |content: &str, extra: Value| {
        let mut zone = json!({"id":"a","content":content});
        zone.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        fake.store.command(
            dir.path(),
            &json!({"action":"take","venue":"simple","fadeMs":0,
                "layout":{"size":[1280,720],"zones":[zone]}}),
        )
    };
    let ask = |action: &str| {
        fake.camera
            .command(dir.path(), &json!({"action": action}), true)
            .unwrap()
    };
    let one = b"\xff\xd8\xffone";
    ask("open");
    fake.camera.picture(one).unwrap();
    // On, but only in the DJ's own Preview: nothing leaves the window.
    assert!(get(&link, &path, None).contains("404"));
    assert!(take("webcam", json!({"shape":"logo","src":"crew.png"})).is_err());
    take("webcam", json!({})).unwrap();
    assert!(get(&link, "/camera", None).contains("404"));
    assert!(get(&link, &path, Some("evil.example")).contains("404"));
    let connect = || {
        let addr = format!("127.0.0.1:{}", url.port().unwrap());
        let mut s = TcpStream::connect(&addr).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        write!(s, "GET {path} HTTP/1.1\r\nHost: {addr}\r\n\r\n").unwrap();
        let mut head = Vec::new();
        let mut byte = [0];
        while !head.ends_with(b"\r\n\r\n") {
            s.read_exact(&mut byte).unwrap();
            head.push(byte[0]);
        }
        (s, String::from_utf8(head).unwrap())
    };
    let (mut page, head) = connect();
    assert!(head.contains("200 OK") && head.contains("no-store"));
    assert_eq!(packet(&mut page), one);
    let began = Instant::now();
    ask("close");
    assert!(packet(&mut page).is_empty());
    assert!(began.elapsed() < Duration::from_millis(500), "told at once");
    assert!(packet(&mut page).is_empty(), "and again while it is off");
    ask("open");
    fake.camera.picture(one).unwrap();
    assert_eq!(packet(&mut page), one);
    // Pages beyond the cap are turned away, and leave room when they go.
    let held: Vec<_> = (0..CLIENTS - 1).map(|_| connect()).collect();
    assert!(held.iter().all(|(_, head)| head.contains("200 OK")));
    assert!(connect().1.contains("503"));
    drop(held);
    take("blank", json!({})).unwrap();
    let mut rest = Vec::new();
    page.read_to_end(&mut rest).unwrap();
    assert!(rest.iter().all(|&b| b == 0), "ends without a picture");
    assert!(get(&link, &path, None).contains("404"));
}
#[test]
fn window_requires_a_taken_orbit_laptop_and_a_valid_token() {
    let dir = tempfile::tempdir().unwrap();
    let (fake, link) = start_stage(dir.path());
    let base = url::Url::parse(&link.addr).unwrap().path().to_owned();
    let path = format!("{base}window.jpg?laptop=window");
    let take = |venue: &str, id: &str, content: &str| {
        let size = if venue == "orbit" {
            [1920, 1080]
        } else {
            [1280, 720]
        };
        fake.store
            .command(
                dir.path(),
                &json!({
                    "action":"take", "venue":venue, "fadeMs":0,
                    "layout":{"size":size, "zones":[{"id":id, "content":content}]}
                }),
            )
            .unwrap();
    };
    assert!(get(&link, &path, None).contains("404"));
    take("simple", "laptop", "window");
    assert!(get(&link, &path, None).contains("404"));
    take("orbit", "booth", "window");
    assert!(get(&link, &path, None).contains("404"));
    take("orbit", "laptop", "window");
    assert!(get(&link, "/window.jpg", None).contains("404"));
    assert!(get(&link, &path, Some("evil.example")).contains("404"));
    assert!(get(&link, &path, None).contains("503"));
    take("orbit", "laptop", "blank");
    assert!(get(&link, &path, None).contains("404"));
}
#[test]
fn serves_only_the_token_path_and_refuses_strangers() {
    let dir = tempfile::tempdir().unwrap();
    let (fake, link) = start_stage(dir.path());
    let base = url::Url::parse(&link.addr).unwrap().path().to_owned();
    assert_eq!(base.len(), 34);
    let mesh = dir.path().join("Stage/chrome-logo.bin");
    let logo = format!("{base}chrome-logo.bin");
    assert!(get(&link, &logo, None).contains("404"));
    fs::write(&mesh, [0; 95]).unwrap();
    assert!(get(&link, &logo, None).contains("404"));
    fs::write(&mesh, [0; 96]).unwrap();
    assert!(get(&link, &logo, None).contains("200 OK"));
    assert!(get(&link, "/chrome-logo.bin", None).contains("404"));
    assert!(get(&link, &base, None).contains("200 OK"));
    assert!(get(&link, &format!("{base}?layout=orbit&test=1"), None).contains("<canvas>"));
    assert!(get(&link, &format!("{base}assets/stage.js"), None).contains("200 OK"));
    // Wrong token, bad Host, the main window and traversal attempts.
    assert!(get(&link, "/00000000000000000000000000000000/", None).contains("404"));
    assert!(get(&link, "/", None).contains("404"));
    assert!(get(&link, &base, Some("evil.example:80")).contains("404"));
    assert!(get(&link, &base, Some("localhost")).contains("404"));
    assert!(get(&link, &format!("{base}assets/index.html"), None).contains("404"));
    for bad in [
        "../stage-local",
        "..%2fstage-local",
        "Simple",
        "a/b",
        "",
        "simple.json",
    ] {
        let reply = get(&link, &format!("{base}layout/{bad}"), None);
        assert!(reply.contains("404"), "{bad}: {reply}");
    }
    assert!(
        get(
            &link,
            &format!("{base}assets/..%5c..%5cstage-local.json"),
            None
        )
        .contains("404")
    );
    assert!(get(&link, &format!("{base}image/..%2fstage-local.json"), None).contains("404"));
    // Defaults are written once and never overwritten.
    let simple = get(&link, &format!("{base}layout/simple"), None);
    assert!(simple.contains("200 OK") && simple.contains("\"show\""));
    fs::write(dir.path().join("Stage/orbit.json"), "{\"mine\":1}").unwrap();
    // An untouched earlier default is replaced by the current one.
    let old = "{\n  \"name\": \"x\"\n}\n";
    assert_ne!(fnv(old.as_bytes()), fnv(b"{}"));
    assert_eq!(
        fnv(old.as_bytes()),
        fnv(old.replace('\n', "\r\n").as_bytes())
    );
    drop(link);
    let link = Link::start(
        dir.path(),
        Arc::downgrade(&fake),
        assets(),
        Default::default(),
    )
    .unwrap();
    assert!(get(&link, &format!("{base}layout/orbit"), None).ends_with("{\"mine\":1}"));
    assert_eq!(url::Url::parse(&link.addr).unwrap().path(), base);
    // Clips: whole file, byte ranges, nothing outside Stage/media.
    fs::write(dir.path().join("Stage/card.webp"), b"RIFF1111WEBP").unwrap();
    assert!(get(&link, &format!("{base}image/card.webp"), None).ends_with("RIFF1111WEBP"));
    fs::write(dir.path().join("Stage/media/mark.svg"), b"<svg/>").unwrap();
    let mark = get(&link, &format!("{base}image/mark.svg"), None);
    assert!(mark.contains("image/svg+xml") && mark.contains("default-src 'none'"));
    assert!(get(&link, &format!("{base}image/other.svg"), None).contains("404"));
    fs::write(dir.path().join("Stage/media/card.webp"), b"RIFF0000WEBP").unwrap();
    for route in ["media", "image"] {
        let response = get(&link, &format!("{base}{route}/card.webp"), None);
        assert!(response.contains("image/webp") && response.ends_with("RIFF0000WEBP"));
    }
    fs::write(dir.path().join("Stage/media/private.json"), b"{}").unwrap();
    assert!(get(&link, &format!("{base}media/private.json"), None).contains("404"));
    fs::write(dir.path().join("Stage/media/loop.webm"), b"0123456789").unwrap();
    let whole = get(&link, &format!("{base}media/loop.webm"), None);
    assert!(
        whole.contains("200 OK") && whole.contains("video/webm") && whole.ends_with("0123456789")
    );
    let part = get_range(&link, &format!("{base}media/loop.webm"), "bytes=2-4");
    assert!(
        part.contains("206") && part.contains("bytes 2-4/10") && part.ends_with("\r\n\r\n234"),
        "{part}"
    );
    assert!(get_range(&link, &format!("{base}media/loop.webm"), "bytes=-3").ends_with("789"));
    assert!(get_range(&link, &format!("{base}media/loop.webm"), "bytes=7-").ends_with("789"));
    assert!(get_range(&link, &format!("{base}media/loop.webm"), "bytes=20-30").contains("416"));
    // A WebView pauses reads once it has buffered enough of a local loop.
    let bytes = 12 * 1024 * 1024;
    fs::write(dir.path().join("Stage/media/long.webm"), vec![1u8; bytes]).unwrap();
    let addr = format!(
        "127.0.0.1:{}",
        url::Url::parse(&link.addr).unwrap().port().unwrap()
    );
    let mut reader = TcpStream::connect(&addr).unwrap();
    write!(
        reader,
        "GET {base}media/long.webm HTTP/1.1\r\nHost: {addr}\r\nRange: bytes=0-\r\n\r\n"
    )
    .unwrap();
    thread::sleep(Duration::from_millis(1200));
    let mut response = Vec::new();
    reader.read_to_end(&mut response).unwrap();
    let body = response.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
    assert_eq!(response.len() - body, bytes);
    for bad in [
        "..%2fsimple.json",
        "../simple.json",
        ".hidden",
        "a/b.webm",
        "missing.webm",
    ] {
        assert!(
            get(&link, &format!("{base}media/{bad}"), None).contains("404"),
            "{bad}"
        );
    }
    let id = Id([7; 32]);
    assert!(get(&link, &format!("{base}wave/{id}"), None).contains("200 OK"));
    assert!(get(&link, &format!("{base}wave/nothex"), None).contains("404"));
    assert!(get(&link, &format!("{base}cover/{id}"), None).contains("404"));
    let logo = get(&link, &format!("{base}dj/oxide-cloud/p-1"), None);
    assert!(logo.contains("image/svg+xml") && logo.contains("sandbox"));
    assert!(get(&link, &format!("{base}dj/other/p-1"), None).contains("404"));
}
#[test]
fn state_events_are_json_with_one_entry_per_deck() {
    let dir = tempfile::tempdir().unwrap();
    let (fake, link) = start_stage(dir.path());
    let lighting = json!({"enabled":true,"room":1,"motion":2,"split":1,"theme":3,
                          "beats":0,"roomLevel":188,"laserLevel":0});
    let send_lighting = |state: &Value| {
        fake.store
            .command(dir.path(), &json!({"action":"dmx","state":state}))
            .unwrap();
    };
    send_lighting(&lighting);
    let url = url::Url::parse(&link.addr).unwrap();
    let addr = format!("127.0.0.1:{}", url.port().unwrap());
    let mut socket = TcpStream::connect(&addr).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    write!(
        socket,
        "GET {}state?spectrum=1 HTTP/1.1\r\nHost: {addr}\r\n\r\n",
        url.path()
    )
    .unwrap();
    let mut seen = String::new();
    let mut buf = [0; 4096];
    while seen.matches("data: ").count() < 3 {
        let n = socket.read(&mut buf).unwrap();
        assert!(n > 0);
        seen.push_str(std::str::from_utf8(&buf[..n]).unwrap());
    }
    assert!(seen.starts_with("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream"));
    // The last one may not have arrived whole.
    let (whole, _) = seen.rsplit_once("\n\n").unwrap();
    let events: Vec<Value> = whole
        .split("\n\n")
        .filter_map(|e| e.strip_prefix("data: "))
        .map(|e| serde_json::from_str(e).unwrap())
        .collect();
    assert!(events.len() >= 2);
    assert_eq!(events[0]["shows"], json!({}));
    assert!(events[1].get("shows").is_none());
    assert_eq!(events[0]["decks"][0]["speed"], 1.);
    assert!(events[1]["at"].as_u64().unwrap() > events[0]["at"].as_u64().unwrap());
    assert!(
        events[1]["decks"][0]["pos"].as_f64().unwrap()
            > events[0]["decks"][0]["pos"].as_f64().unwrap()
    );
    for e in events {
        assert_eq!(e["dmx"], lighting);
        assert_eq!(e["count"], DECKS);
        assert_eq!(e["decks"].as_array().unwrap().len(), DECKS);
        assert_eq!(e["decks"][0]["title"], "Shown");
        assert_eq!(e["decks"][0]["bpm"], 120.);
        assert_eq!(e["decks"][0]["beat"], 24000.);
        assert_eq!(e["decks"][0]["level"], 0.5);
        assert_eq!(e["decks"][1]["title"], "");
        assert_eq!(e["decks"][0]["fader"], 1.);
        assert_eq!(e["decks"][0]["eq"], json!([1., 1., 1.]));
        assert_eq!(e["master"], 0.5);
        assert_eq!(e["spectrum"].as_array().unwrap().len(), 30);
        assert_eq!(e["sound"]["hops"][0].as_array().unwrap().len(), 8);
        assert!(
            e["sound"]["wave"]
                .as_array()
                .unwrap()
                .iter()
                .any(|n| n.as_i64().is_some_and(|value| value != 0))
        );
        assert_eq!(e["limit_flashing"], false);
        assert_eq!(
            e["logo"],
            json!({"src":null,"on":true,"size":1.,"mark":true})
        );
        assert_eq!(e["director"]["every"], 8);
    }
    send_lighting(&Value::Null);
    let layout: Value = serde_json::from_str(LAYOUTS[0].1).unwrap();
    let take = fake
        .store
        .command(
            dir.path(),
            &json!({"action":"take","venue":"simple","fadeMs":300,"layout":layout}),
        )
        .unwrap();
    let mut monitor = TcpStream::connect(&addr).unwrap();
    write!(
        monitor,
        "GET {}state?monitor=1 HTTP/1.1\r\nHost: {addr}\r\n\r\n",
        url.path()
    )
    .unwrap();
    monitor
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    use std::io::BufRead;
    for stream in [&mut socket, &mut monitor] {
        let message = std::io::BufReader::new(stream)
            .lines()
            .map_while(Result::ok)
            .take(100)
            .find_map(|line| {
                let event: Value = serde_json::from_str(line.strip_prefix("data: ")?).ok()?;
                let shows = event.get("shows")?.clone();
                assert!(event.get("dmx").is_none());
                Some(shows)
            });
        assert_eq!(message, Some(json!({"simple":take})));
    }
    assert_eq!(link.clients(), 1);
    // A fifth simultaneous external reader is turned away.
    let mut held: Vec<TcpStream> = (0..3)
        .map(|_| {
            let mut s = TcpStream::connect(&addr).unwrap();
            write!(
                s,
                "GET {}state HTTP/1.1\r\nHost: {addr}\r\n\r\n",
                url.path()
            )
            .unwrap();
            s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let _ = s.read(&mut buf).unwrap();
            s
        })
        .collect();
    assert_eq!(link.clients(), CLIENTS);
    let answer = get(&link, &format!("{}state", url.path()), None);
    assert!(answer.contains("503"), "{answer}");
    // Only a page in OBS that is turned away counts as trouble.
    assert!(!link.pages().1);
    let answer = get(&link, &format!("{}state?host=obs", url.path()), None);
    assert!(answer.contains("503") && link.pages().1, "{answer}");
    // Five clips and one page use every connection a browser has.
    let page = format!("{}state?page=00000000000000aa&host=obs", url.path());
    let clip = |referer: &str| {
        let mut s = TcpStream::connect(&addr).unwrap();
        write!(
            s,
            "GET {}media/long.webm HTTP/1.1\r\nHost: {addr}\r\n{referer}\r\n",
            url.path()
        )
        .unwrap();
        s.read_exact(&mut [0; 100]).unwrap();
        s
    };
    let long = dir.path().join("Stage/media/long.webm");
    fs::File::create(long).unwrap().set_len(50_000_000).unwrap();
    held.pop();
    let from = Instant::now();
    while link.clients() == CLIENTS && from.elapsed() < Duration::from_secs(3) {
        thread::sleep(Duration::from_millis(20));
    }
    let mut open = TcpStream::connect(&addr).unwrap();
    write!(open, "GET {page} HTTP/1.1\r\nHost: {addr}\r\n\r\n").unwrap();
    open.read_exact(&mut [0; 20]).unwrap();
    let mute = || link.pages().0.iter().any(|p| p.mute);
    let mut clips: Vec<_> = (0..4).map(|_| clip("")).collect();
    clips.push(clip("Referer: http://x/?live=orbit&monitor=1\r\n"));
    assert!(!mute());
    clips.push(clip(""));
    assert!(mute());
    drop(clips);
    let from = Instant::now();
    while mute() && from.elapsed() < Duration::from_secs(3) {
        thread::sleep(Duration::from_millis(20));
    }
    assert!(!mute());
    held.push(open);
    // A report needs an open page, the token and known words.
    let good = "page=0123456789abcdef&picture=scene&take=1&paints=9";
    let answer = get(&link, &format!("{}seen?{good}", url.path()), None);
    assert!(answer.contains("404"), "{answer}");
    fs::write(dir.path().join("Stage/media/show.webm"), b"video").unwrap();
    assert!(get(&link, &format!("{}media/show.webm", url.path()), None).ends_with("video"));
    held.push(socket);
    drop(held);
    drop(link);
}
#[test]
fn stage_dj_follows_the_live_deck_owner() {
    use selecta_room::stage::{Access, Person, View};
    let mut group = View::default();
    let first = Actor::Dj(1);
    let next = Actor::Dj(2);
    for (role, name) in [(first, "One"), (next, "Two")] {
        group.people.push(Person {
            role,
            name: name.into(),
            live: true,
            ..Person::default()
        });
    }
    assert_eq!(deck_dj(&group, Some(first)), "One");
    assert_eq!(deck_dj(&group, Some(next)), "Two");
    assert_eq!(deck_dj(&group, None), "");
    group.people[0].live = false;
    group.people[1].access = Access::Listener;
    assert_eq!(deck_dj(&group, Some(first)), "");
    assert_eq!(deck_dj(&group, Some(next)), "");
}
#[test]
fn solo_dj_is_scoped_to_this_session_and_not_saved() {
    let dir = tempfile::tempdir().unwrap();
    let store = visuals::Store::open(dir.path());
    let set = |name: &str| store.command(dir.path(), &json!({"action":"solo_dj","name":name}));
    assert_eq!(store.solo_dj(), "");
    set("Solo").unwrap();
    assert_eq!(store.solo_dj(), "Solo");
    assert_eq!(visuals::Store::open(dir.path()).solo_dj(), "");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    set("").unwrap();
    assert_eq!(store.solo_dj(), "");
}
#[test]
fn waveform_lanes_follow_the_decks_in_view() {
    let dir = tempfile::tempdir().unwrap();
    let store = visuals::Store::open(dir.path());
    let set = |count: u32| store.command(dir.path(), &json!({"action":"lanes","count":count}));
    let mut state = json!({});
    store.write_lanes(&mut state);
    assert!(state.get("lanes").is_none());
    set(4).unwrap();
    assert!(set(0).is_err() && set(17).is_err());
    store.write_lanes(&mut state);
    assert_eq!(state["lanes"], 4);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}
#[test]
fn djs_on_stage_are_checked_and_never_saved_or_shown_in_a_replay() {
    let dir = tempfile::tempdir().unwrap();
    let store = visuals::Store::open(dir.path());
    let set = |djs: Value| store.command(dir.path(), &json!({"action":"djs","djs":djs}));
    let dj = |name: &str, logo: &str| json!({"name":name,"color":"#86e9cb","logo":logo});
    let shown = |review: Value| {
        let mut state = json!({ "review": review });
        store.write_djs(&mut state);
        state["djs"].clone()
    };
    set(json!([dj("One", "oxide-cloud/p-1")])).unwrap();
    assert_eq!(shown(Value::Null)[0]["logo"], "oxide-cloud/p-1");
    assert_eq!(shown(json!(true)), json!([]));
    for bad in [
        json!([dj("One", "../p-1")]),
        json!([dj("One", "https://example.invalid/x")]),
        json!([dj(&"long".repeat(8), "oxide-cloud/p-1")]),
        json!(vec![dj("One", "oxide-cloud/p-1"); 9]),
        Value::Null,
    ] {
        assert!(set(bad).is_err());
    }
    assert_eq!(shown(Value::Null)[0]["name"], "One");
    set(json!([{"name":"Two","color":"#ffffff"}])).unwrap();
    assert!(shown(Value::Null)[0].get("logo").is_none());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}
#[test]
fn loader_is_visible_only_for_the_matching_public_track() {
    let mut board = Board::default();
    let id = Id([7; 32]);
    board.decks[0].id = id;
    board.decks[1].id = id;
    board.decks[2].id = Id([8; 32]);
    for deck in &mut board.decks[..3] {
        deck.playing = true;
    }
    let motion = json!({"decks": vec![json!({}); board.decks.len()]});
    let song = Song {
        id,
        loaded_by: "Ada".into(),
        dj: "Two".into(),
        ..Song::default()
    };
    let mut hidden = song.clone();
    hidden.private = true;
    let songs = [song.clone(), hidden, song];
    board.decks[0].key_shift = -2;
    board.decks[1].has_grid = Some(false);
    let state = state_json(&motion, &board, &board_levels(), 0., &songs);
    assert_eq!(state["decks"][0]["has_grid"], true);
    assert_eq!(state["decks"][1]["has_grid"], false);
    assert_eq!(state["decks"][0]["loaded_by"], "Ada");
    assert_eq!(state["decks"][0]["shift"], -2);
    assert_eq!(state["decks"][1]["loaded_by"], "");
    assert_eq!(state["decks"][2]["loaded_by"], "");
    assert_eq!(state["decks"][0]["dj"], "Two");
    assert!(state["decks"][1].get("dj").is_none());
    assert!(state["decks"][2].get("dj").is_none());
    board.decks[0].playing = false;
    let paused = state_json(&motion, &board, &board_levels(), 0., &songs);
    assert!(paused["decks"][0].get("dj").is_none());
}
#[test]
fn state_arrays_follow_the_board() {
    let board = Board::default();
    let motion = json!({"at": 1, "review": true, "decks": vec![json!({}); board.decks.len()]});
    let s = state_json(&motion, &board, &board_levels(), 0., &[]);
    assert_eq!(s["count"], board.decks.len());
    assert_eq!(s["decks"].as_array().unwrap().len(), board.decks.len());
    assert_eq!(s["review"], true);
    assert!(s.get("seeks").is_none());
    // An empty deck never reports a tempo or a beat length.
    assert_eq!(s["decks"][2]["bpm"], 0.);
    assert_eq!(s["decks"][2]["beat"], 0.);
    assert_eq!(s["decks"][2]["loaded_by"], "");
}
fn board_levels() -> Vec<f32> {
    Levels::default().channels().to_vec()
}
