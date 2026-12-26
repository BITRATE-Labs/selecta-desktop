//! Optional local stage page for an OBS Browser Source. Read-only: the built
//! page, layouts from <profile>/Stage, deck state as Server-Sent Events,
//! waveforms and covers. No control, no paths, no library listing.
use super::{
    visuals_status::{Page, field_of, page_id},
    *,
};
mod window;
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    sync::{
        Weak,
        atomic::{AtomicBool, AtomicUsize},
    },
    thread,
    time::{Duration, Instant},
};

/// Built page files by path, as the Tauri asset resolver returns them.
pub(crate) type Assets = Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;
const CLIENTS: usize = 4;
const CONNECTIONS: usize = 24;
const TICK: Duration = Duration::from_millis(33);
const POLL: Duration = Duration::from_millis(25);
const LAYOUTS: [(&str, &str); 2] = [
    ("simple", include_str!("../../../src/stage-simple.json")),
    ("orbit", include_str!("../../../src/stage-orbit.json")),
];
/// FNV-1a of earlier shipped defaults (carriage returns removed). A file
/// still byte-identical to one of these was never edited, so it is replaced.
const OLD_DEFAULTS: [u64; 2] = [0x6be1153db0e05985, 0x2bd5bb805862f796];
fn fnv(bytes: &[u8]) -> u64 {
    bytes
        .iter()
        .filter(|&&b| b != b'\r')
        .fold(0xcbf29ce484222325, |h, &b| {
            (h ^ u64::from(b)).wrapping_mul(0x100000001b3)
        })
}
const CSP: &str = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'";

/// What the page reads: the desk in the app, a fixture in tests.
pub(super) trait Source: Send + Sync + 'static {
    fn shows(&self) -> Option<Arc<Value>> {
        None
    }
    /// Refresh in place. Leave `prev` as it is when the engine is busy.
    fn state(&self, prev: &mut Value);
    fn wave(&self, id: Id) -> Option<Vec<u8>>;
    fn cover(&self, id: Id) -> Option<Vec<u8>>;
    /// Master spectrum, 30 third-octave bands in dB. Only read when a page
    /// asks for it: the engine tap has one reader at a time. `heard` is where
    /// this reader stopped, so the short sound rows follow on from it.
    fn spectrum(&self, _heard: &mut usize) -> Option<(Vec<f32>, spectrum::Sound)> {
        None
    }
    /// The one switch on the finished picture. On unless turned off.
    fn limit_flashing(&self) -> bool {
        true
    }
    /// Which logo shader scenes wear.
    fn logo(&self) -> Arc<Value> {
        Arc::default()
    }
}

struct Shared {
    stop: AtomicBool,
    /// Every open page, except the app's own previews.
    pages: Mutex<Vec<Page>>,
    opened: AtomicU64,
    /// When OBS last asked for one page too many.
    refused: Mutex<Option<Instant>>,
    /// Clips being sent now, except to the app's own previews.
    clips: AtomicUsize,
    connections: AtomicUsize,
    token: String,
    folder: PathBuf,
    assets: Assets,
    window: window::Feed,
}
pub(super) struct Link {
    addr: String,
    shared: Arc<Shared>,
    task: Option<thread::JoinHandle<()>>,
}
impl Drop for Link {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::Release);
        if let Some(t) = self.task.take() {
            let _ = t.join();
        }
    }
}

/// The request path, any Range header and whether one of the app's own
/// previews asks, if the request line and Host header are acceptable.
fn read_path(stream: &mut TcpStream) -> Result<Option<(String, Option<String>, bool)>> {
    let mut buf = [0; 8192];
    let until = Instant::now() + Duration::from_millis(450);
    let mut used = 0;
    while used < buf.len() && Instant::now() < until {
        let read = stream.read(&mut buf[used..])?;
        if read == 0 {
            break;
        }
        used += read;
        if buf[..used].windows(4).any(|s| s == b"\r\n\r\n") {
            let header = std::str::from_utf8(&buf[..used])?;
            let mut lines = header.lines();
            let Some(first) = lines.next() else {
                return Ok(None);
            };
            let path = first
                .strip_prefix("GET ")
                .and_then(|s| {
                    s.strip_suffix(" HTTP/1.1")
                        .or_else(|| s.strip_suffix(" HTTP/1.0"))
                })
                .filter(|p| p.starts_with('/'));
            // A page elsewhere cannot rebind a name to this port.
            let host = stream.local_addr()?.to_string();
            let field = |name: &str| {
                header.lines().skip(1).find_map(|s| {
                    s.split_once(':')
                        .filter(|(k, _)| k.eq_ignore_ascii_case(name))
                        .map(|(_, v)| v.trim().to_owned())
                })
            };
            let valid_host = field("host").is_some_and(|v| v == host);
            let ours = field("referer").is_some_and(|v| v.contains("monitor=1"));
            return Ok(path
                .filter(|_| valid_host)
                .map(|p| (p.to_owned(), field("range"), ours)));
        }
    }
    Ok(None)
}
fn reply(stream: &mut TcpStream, status: &str, mime: &str, body: &[u8]) -> Result<()> {
    let csp = if mime.starts_with("text/html") {
        format!("Content-Security-Policy: {CSP}\r\n")
    } else if mime == "image/svg+xml" {
        // Opened as a page of its own, a picture may still not do anything.
        "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox\r\n".into()
    } else {
        String::new()
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n{csp}Connection: close\r\n\r\n",
        body.len()
    )?;
    stream.write_all(body)?;
    Ok(())
}
fn missing(stream: &mut TcpStream) -> Result<()> {
    reply(stream, "404 Not Found", "text/plain", b"")
}
fn image_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}
pub(super) fn layout_name(s: &str) -> bool {
    (1..=40).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
pub(super) fn image_name(s: &str) -> bool {
    s.rsplit_once('.').is_some_and(|(stem, ext)| {
        layout_name(stem) && matches!(ext, "png" | "jpg" | "jpeg" | "webp")
    })
}
/// Your logo may also be an SVG.
pub(super) fn logo_name(s: &str) -> bool {
    image_name(s) || s.strip_suffix(".svg").is_some_and(layout_name)
}
pub(super) fn asset_name(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('.')
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

fn serve<S: Source>(mut stream: TcpStream, shared: &Arc<Shared>, source: &Weak<S>) -> Result<()> {
    stream.set_read_timeout(Some(Duration::from_millis(400)))?;
    stream.set_write_timeout(Some(Duration::from_millis(500)))?;
    let Some((path, range, ours)) = read_path(&mut stream)? else {
        return missing(&mut stream);
    };
    let path = path.split('#').next().unwrap_or_default();
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    let spectrum = query.split('&').any(|q| q == "spectrum=1");
    let Some(rest) = path
        .strip_prefix('/')
        .and_then(|p| p.strip_prefix(shared.token.as_str()))
        .and_then(|p| p.strip_prefix('/'))
    else {
        return missing(&mut stream);
    };
    let (head, tail) = rest.split_once('/').unwrap_or((rest, ""));
    let id = || serde_json::from_value::<Id>(Value::String(tail.into())).ok();
    match (head, tail) {
        ("window.jpg", "") => window::serve(&mut stream, shared, source),
        ("" | "stage.html", "") => match (shared.assets)("stage.html") {
            Some((body, _)) => reply(&mut stream, "200 OK", "text/html; charset=utf-8", &body),
            None => missing(&mut stream),
        },
        // The resolver falls back to index.html for unknown names; never
        // serve the main window's page from here.
        ("assets", name) if asset_name(name) => match (shared.assets)(&format!("assets/{name}")) {
            Some((body, mime)) if !mime.starts_with("text/html") => {
                reply(&mut stream, "200 OK", &mime, &body)
            }
            _ => missing(&mut stream),
        },
        ("state", "") => {
            if query.split('&').any(|q| q == "monitor=1") {
                return events(stream, shared, source, spectrum);
            }
            let serial = shared.opened.fetch_add(1, Ordering::Relaxed);
            let full = {
                let mut pages = shared.pages.lock();
                let full = pages.len() >= CLIENTS;
                if !full {
                    pages.push(Page::open(serial, query));
                }
                full
            };
            if full {
                if field_of(query, "host") == Some("obs") {
                    *shared.refused.lock() = Some(Instant::now());
                }
                return reply(&mut stream, "503 Service Unavailable", "text/plain", b"");
            }
            let result = events(stream, shared, source, spectrum);
            shared.pages.lock().retain(|p| p.serial != serial);
            result
        }
        // A page says what it is drawing. It can change nothing else.
        ("seen", "") => {
            let known = page_id(query).is_some_and(|id| {
                let mut pages = shared.pages.lock();
                let mut mine = pages.iter_mut().filter(|p| p.id == id).peekable();
                mine.peek().is_some() && mine.all(|p| p.report(query).is_some())
            });
            if known {
                reply(&mut stream, "204 No Content", "text/plain", b"")
            } else {
                missing(&mut stream)
            }
        }
        ("chrome-logo.bin", "") => match fs::read(shared.folder.join("chrome-logo.bin")) {
            Ok(body) if body.len() <= 4_000_000 && body.len() % 96 == 0 => {
                reply(&mut stream, "200 OK", "application/octet-stream", &body)
            }
            _ => missing(&mut stream),
        },
        ("layout", name) if layout_name(name) => {
            match fs::read(shared.folder.join(format!("{name}.json"))) {
                Ok(body) => reply(&mut stream, "200 OK", "application/json", &body),
                Err(_) => missing(&mut stream),
            }
        }
        ("image", name) if logo_name(name) => {
            let body = match fs::read(shared.folder.join("media").join(name)) {
                Ok(body) => body,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    fs::read(shared.folder.join(name)).unwrap_or_default()
                }
                Err(_) => return missing(&mut stream),
            };
            match image_type(&body) {
                Some(mime) => reply(&mut stream, "200 OK", mime, &body),
                None if name.ends_with(".svg") && !body.is_empty() => {
                    reply(&mut stream, "200 OK", "image/svg+xml", &body)
                }
                None => missing(&mut stream),
            }
        }
        ("media", name) if asset_name(name) => {
            let one = usize::from(!ours);
            shared.clips.fetch_add(one, Ordering::AcqRel);
            let sent = media(&mut stream, &shared.folder.join("media").join(name), range);
            shared.clips.fetch_sub(one, Ordering::AcqRel);
            sent
        }
        ("wave", _) => match id().and_then(|id| source.upgrade()?.wave(id)) {
            Some(body) => reply(&mut stream, "200 OK", "application/octet-stream", &body),
            None => missing(&mut stream),
        },
        ("cover", _) => {
            let body = id().and_then(|id| source.upgrade()?.cover(id));
            match body.as_deref().and_then(|b| Some((b, image_type(b)?))) {
                Some((body, mime)) => reply(&mut stream, "200 OK", mime, body),
                None => missing(&mut stream),
            }
        }
        _ => missing(&mut stream),
    }
}
/// A clip for a `<video>`, with byte ranges so it can seek and loop.
fn media(stream: &mut TcpStream, path: &Path, range: Option<String>) -> Result<()> {
    let Ok(mut file) = fs::File::open(path) else {
        return missing(stream);
    };
    let size = file.metadata()?.len();
    let mime = match path.extension().and_then(|e| e.to_str()) {
        Some(e) if e.eq_ignore_ascii_case("webm") => "video/webm",
        Some(e) if e.eq_ignore_ascii_case("mp4") || e.eq_ignore_ascii_case("m4v") => "video/mp4",
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        _ => return missing(stream),
    };
    // Only "bytes=a-", "bytes=a-b" and "bytes=-n", as browsers send them.
    let span = range.and_then(|r| {
        let (a, b) = r.strip_prefix("bytes=")?.split_once('-')?;
        let (from, to) = match (a.trim(), b.trim()) {
            ("", n) => (size.checked_sub(n.parse().ok()?)?, size.checked_sub(1)?),
            (a, "") => (a.parse().ok()?, size.checked_sub(1)?),
            (a, b) => (
                a.parse().ok()?,
                b.parse::<u64>().ok()?.min(size.checked_sub(1)?),
            ),
        };
        Some((from, to))
    });
    let (status, from, len, extra) = match span {
        Some((from, to)) if from <= to && to < size => (
            "206 Partial Content",
            from,
            to - from + 1,
            format!("Content-Range: bytes {from}-{to}/{size}\r\n"),
        ),
        Some(_) => {
            write!(
                stream,
                "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )?;
            return Ok(());
        }
        None => ("200 OK", 0, size, String::new()),
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {len}\r\nAccept-Ranges: bytes\r\n{extra}Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n"
    )?;
    use std::io::Seek;
    file.seek(std::io::SeekFrom::Start(from))?;
    // A video decoder stops reading when its forward buffer fills. Each
    // transfer has a dedicated, capped worker, separate from live events.
    stream.set_write_timeout(Some(Duration::from_secs(90)))?;
    std::io::copy(&mut file.take(len), stream)?;
    Ok(())
}
/// About 30 state events a second until the page leaves or output stops.
fn events<S: Source>(
    mut stream: TcpStream,
    shared: &Shared,
    source: &Weak<S>,
    spectrum: bool,
) -> Result<()> {
    stream.set_nodelay(true)?;
    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\nretry: 1000\n\n")?;
    let mut state = Value::Null;
    let mut sent: Option<Arc<Value>> = None;
    let mut heard = 0;
    while !shared.stop.load(Ordering::Acquire) {
        let began = Instant::now();
        let Some(desk) = source.upgrade() else { break };
        desk.state(&mut state);
        // A busy tap keeps the last bands, like the rest of the state.
        // Sound rows are new each time, so a skipped reading sends none.
        if let Some(object) = state.as_object_mut() {
            object.remove("sound");
            object.insert("limit_flashing".into(), json!(desk.limit_flashing()));
            object.insert("logo".into(), (*desk.logo()).clone());
            if spectrum && let Some((bands, sound)) = desk.spectrum(&mut heard) {
                object.insert("spectrum".into(), json!(bands));
                object.insert("sound".into(), json!(sound));
            }
        }
        let shows = desk.shows();
        drop(desk);
        if !state.is_null() {
            if let Some(shows) = shows
                && sent.as_ref().is_none_or(|old| !Arc::ptr_eq(old, &shows))
            {
                state["shows"] = (*shows).clone();
                sent = Some(shows);
            }
            let mut line = b"data: ".to_vec();
            serde_json::to_writer(&mut line, &state)?;
            if let Some(object) = state.as_object_mut() {
                object.remove("shows");
            }
            line.extend_from_slice(b"\n\n");
            stream.write_all(&line)?;
        }
        thread::sleep(TICK.saturating_sub(began.elapsed()));
    }
    Ok(())
}

impl Link {
    #[cfg(test)]
    pub(super) fn addr(&self) -> &str {
        &self.addr
    }
    fn clients(&self) -> usize {
        self.shared.pages.lock().len()
    }
    /// The open pages, and whether OBS was refused one in the last seconds.
    /// A refused page asks again about every two.
    pub(super) fn pages(&self) -> (Vec<Page>, bool) {
        let refused = self.shared.refused.lock();
        let mut pages = self.shared.pages.lock().clone();
        // Browsers open six connections to one address. Each page holds one
        // and so does each large clip, so then no report can get through.
        let clips = self.shared.clips.load(Ordering::Acquire);
        let mute = clips + pages.iter().filter(|p| p.obs).count() >= 6;
        pages.iter_mut().for_each(|p| p.mute = mute);
        (
            pages,
            refused.is_some_and(|t| t.elapsed() < Duration::from_secs(5)),
        )
    }
    fn start<S: Source>(
        root: &Path,
        source: Weak<S>,
        assets: Assets,
        window: window::Feed,
    ) -> Result<Self> {
        let folder = root.join("Stage");
        fs::create_dir_all(folder.join("media"))?;
        for (name, body) in LAYOUTS {
            let file = folder.join(format!("{name}.json"));
            let stale = match fs::read(&file) {
                Ok(old) => OLD_DEFAULTS.contains(&fnv(&old)),
                Err(e) => e.kind() == std::io::ErrorKind::NotFound,
            };
            if stale {
                fs::write(file, body)?;
            }
        }
        let file = root.join("stage-local.json");
        let saved = fs::read(&file)
            .ok()
            .and_then(|data| serde_json::from_slice::<(u16, String)>(&data).ok())
            .filter(|(port, token)| {
                *port >= 1024 && token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit())
            });
        let (port, token) =
            saved.unwrap_or_else(|| (0, format!("{:032x}", rand::random::<u128>())));
        let socket = TcpListener::bind(("127.0.0.1", port))
            .context("The local stage address is busy. Close the other copy and try again.")?;
        let addr = socket.local_addr()?;
        if port == 0 {
            let mut temp = tempfile::NamedTempFile::new_in(root)?;
            serde_json::to_writer(&mut temp, &(addr.port(), &token))?;
            temp.persist(&file)?;
        }
        socket.set_nonblocking(true)?;
        let url = format!("http://{addr}/{token}/");
        let shared = Arc::new(Shared {
            stop: AtomicBool::new(false),
            pages: Mutex::default(),
            opened: AtomicU64::new(0),
            refused: Mutex::default(),
            clips: AtomicUsize::new(0),
            connections: AtomicUsize::new(0),
            token,
            folder,
            assets,
            window,
        });
        let worker = shared.clone();
        let task = thread::Builder::new()
            .name("stage-listen".into())
            .spawn(move || {
                while !worker.stop.load(Ordering::Acquire) && source.strong_count() > 0 {
                    worker.window.expire();
                    let Ok((mut stream, peer)) = socket.accept() else {
                        thread::sleep(POLL);
                        continue;
                    };
                    if !peer.ip().is_loopback() || stream.set_nonblocking(false).is_err() {
                        continue;
                    }
                    if worker.connections.fetch_add(1, Ordering::AcqRel) >= CONNECTIONS {
                        worker.connections.fetch_sub(1, Ordering::AcqRel);
                        let _ = reply(&mut stream, "503 Service Unavailable", "text/plain", b"");
                        continue;
                    }
                    let (shared, source) = (worker.clone(), source.clone());
                    let spawned =
                        thread::Builder::new()
                            .name("stage-client".into())
                            .spawn(move || {
                                let _ = serve(stream, &shared, &source);
                                shared.connections.fetch_sub(1, Ordering::AcqRel);
                            });
                    if spawned.is_err() {
                        worker.connections.fetch_sub(1, Ordering::AcqRel);
                    }
                }
            })?;
        Ok(Self {
            addr: url,
            shared,
            task: Some(task),
        })
    }
}

/// A running Stage with a made-up desk. Keep the desk for as long.
#[cfg(test)]
pub(super) fn for_test(root: &Path) -> (Arc<dyn std::any::Any>, Link) {
    let desk = Arc::new(tests::Fake(visuals::Store::open(root)));
    let weak = Arc::downgrade(&desk);
    let link = Link::start(root, weak, tests::assets(), Default::default()).unwrap();
    (desk, link)
}
type RoomTitles = Vec<Option<Song>>;
/// Track metadata and the original room selection for one deck.
#[derive(Clone, Default)]
struct Song {
    id: Id,
    title: String,
    artist: String,
    key: String,
    loaded_by: String,
    private: bool,
}
/// The page's view of every deck. Arrays follow the deck count.
fn state_json(motion: &Value, board: &Board, levels: &[f32], master: f32, songs: &[Song]) -> Value {
    let decks: Vec<Value> = board
        .decks
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let mut v = motion["decks"][i].clone();
            let song = songs
                .get(i)
                .filter(|s| s.id == d.id)
                .cloned()
                .unwrap_or_default();
            let ready = d.ready() && d.marks.bpm > 0.;
            v["length"] = json!(d.length);
            v["bpm"] = json!(if ready { board.bpm(i) } else { 0. });
            v["beat"] = json!(if ready {
                f64::from(RATE) * 60. / d.marks.bpm
            } else {
                0.
            });
            v["grid"] = json!(d.marks.grid);
            v["cue"] = json!(d.marks.cue);
            v["playing"] = json!(d.playing);
            v["level"] = json!(levels.get(i).copied().unwrap_or(0.));
            v["title"] = json!(song.title);
            v["artist"] = json!(song.artist);
            v["key"] = json!(song.key);
            v["shift"] = json!(d.semitones());
            v["private"] = json!(song.private);
            v["loaded_by"] = json!(if song.private { "" } else { &song.loaded_by });
            // Show inputs: drop mark (frames), phrase lineup, the channel's
            // fader, EQ (1 = flat, 0 = kill), stems mask and crossfader side.
            v["drop"] = json!(if ready { d.marks.drop } else { 0. });
            v["bar_offset"] = json!(d.marks.bar_offset);
            v["phrase_offset"] = json!(d.marks.phrase_offset);
            v["fader"] = json!(d.fader);
            v["eq"] = json!([d.low, d.mid, d.high]);
            v["parts"] = json!(d.parts);
            v["assign"] = json!(d.assign);
            // A tempo from a tag says nothing about where the beats are.
            v["has_grid"] = json!(d.has_grid != Some(false));
            v
        })
        .collect();
    let mut state = json!({
        "at": motion["at"],
        "count": decks.len(),
        "decks": decks,
        "cross": board.cross,
        "master": master,
        "fx": board.beat_fx.on,
    });
    for key in ["review", "seeks"] {
        if !motion[key].is_null() {
            state[key] = motion[key].clone();
        }
    }
    state
}

impl Desk {
    /// Board, post-fader levels and room titles, or None while the engine
    /// is busy. Same rule as the headset: audio never waits for drawing.
    fn stage_board(&self) -> Option<(Board, Levels, RoomTitles)> {
        let mode = self.mode.try_lock()?;
        match &*mode {
            Mode::Active(s) => {
                let (board, levels) = {
                    let live = s.live.try_lock()?;
                    (live.mix.board, live.mix.levels)
                };
                let mut room = vec![None; board.decks.len()];
                let status = s.status.try_lock()?;
                if let Some(g) = &status.group {
                    for (i, d) in g.decks.iter().enumerate() {
                        if let Some(row) = d
                            && row.card.id == board.decks[i].id
                        {
                            let c = &row.card;
                            room[i] = Some(Song {
                                id: c.id,
                                title: c.title.clone(),
                                artist: c.artist.clone(),
                                key: c.key.clone(),
                                loaded_by: row.loaded_by.clone(),
                                ..Song::default()
                            });
                        }
                    }
                }
                Some((board, levels, room))
            }
            Mode::Review(_, p) => {
                let (history, cursor) = {
                    let p = p.try_lock()?;
                    (p.history.clone(), p.cursor)
                };
                let heard = history.inspect(cursor);
                Some((heard.sound, heard.row.levels, vec![]))
            }
        }
    }
    pub(crate) fn stage(
        self: &Arc<Self>,
        v: &Value,
        assets: Assets,
        app: tauri::AppHandle,
    ) -> Result<Value> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Stage),
            "The stage output is not available in this build"
        );
        self.agent.check_action(v)?;
        let mut slot = self.stage.lock();
        if let Some(enable) = v.get("enable").and_then(Value::as_bool) {
            if !enable {
                slot.take();
            } else if slot.is_none() {
                *slot = Some(Link::start(
                    &self.root,
                    Arc::downgrade(self),
                    assets,
                    window::Feed::new(app),
                )?);
            }
        }
        Ok(match &*slot {
            None => json!({"enabled": false}),
            Some(link) => json!({"enabled": true, "url": link.addr, "clients": link.clients()}),
        })
    }
}
impl Source for Desk {
    fn shows(&self) -> Option<Arc<Value>> {
        self.visuals.shows()
    }
    fn state(&self, prev: &mut Value) {
        let Some(motion) = self.motion().and_then(|m| serde_json::to_value(m).ok()) else {
            return;
        };
        let Some((board, levels, mut room)) = self.stage_board() else {
            return;
        };
        // Keep the last titles for an unchanged deck when a lock is busy.
        let old = |i: usize, d: &Deck| {
            let p = &prev["decks"][i];
            (p["id"] == json!(d.id)).then(|| Song {
                id: d.id,
                title: p["title"].as_str().unwrap_or_default().into(),
                artist: p["artist"].as_str().unwrap_or_default().into(),
                key: p["key"].as_str().unwrap_or_default().into(),
                loaded_by: String::new(),
                private: p["private"] != false,
            })
        };
        let entries = self.lib.entries.try_read();
        let data = self.data.try_lock();
        let songs: Vec<Song> = board
            .decks
            .iter()
            .enumerate()
            .map(|(i, d)| {
                if d.id == Id::default() {
                    return Song::default();
                }
                let mine = entries.as_ref().and_then(|e| e.get(&d.id));
                let private = match &data {
                    Some(data) => data.catalog.protected(d.id),
                    None => old(i, d).is_none_or(|s| s.private),
                };
                let shared = room.get_mut(i).and_then(Option::take);
                if let Some(e) = mine {
                    Song {
                        id: d.id,
                        title: e.title.clone(),
                        artist: e.artist.clone(),
                        key: e.key.clone(),
                        loaded_by: shared.map(|s| s.loaded_by).unwrap_or_default(),
                        private,
                    }
                } else if let Some(song) = shared {
                    Song { private, ..song }
                } else {
                    old(i, d).unwrap_or(Song {
                        id: d.id,
                        private: true,
                        ..Song::default()
                    })
                }
            })
            .collect();
        drop((entries, data));
        let camelot = self
            .pads
            .try_lock()
            .map_or(prev["camelot"] != false, |p| !p.classic);
        *prev = state_json(&motion, &board, &levels.channels(), levels.master, &songs);
        prev["camelot"] = json!(camelot);
    }
    fn wave(&self, id: Id) -> Option<Vec<u8>> {
        self.waveform(id).ok()
    }
    fn cover(&self, id: Id) -> Option<Vec<u8>> {
        let row = self.lib.lookup(id).ok()?;
        embedded_cover(&row.path).map(Vec::from)
    }
    /// The headphone analyser takes priority. The renderer can use deck
    /// waveform data until the master tap is available again.
    fn spectrum(&self, heard: &mut usize) -> Option<(Vec<f32>, spectrum::Sound)> {
        let mut block = spectrum::buffer();
        let mut read =
            |tap: &mut spectrum::Tap| tap.read_master_if_available(&mut block).then(|| tap.head());
        let route = self.route.try_lock()?.clone();
        let head = match route {
            crate::audio::Source::Live(l) => read(&mut l.try_lock()?.spectrum),
            crate::audio::Source::Review(r) => read(&mut r.try_lock()?.spectrum),
        }?;
        let sound = spectrum::listen(&block, head, std::mem::replace(heard, head));
        Some((spectrum::measure(&block).bands.to_vec(), sound))
    }
    fn limit_flashing(&self) -> bool {
        self.visuals.limit_flashing()
    }
    fn logo(&self) -> Arc<Value> {
        self.visuals.logo()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) struct Fake(pub visuals::Store);
    impl Source for Fake {
        fn shows(&self) -> Option<Arc<Value>> {
            self.0.shows()
        }
        fn logo(&self) -> Arc<Value> {
            self.0.logo()
        }
        fn state(&self, prev: &mut Value) {
            let mut board = Board::default();
            board.decks[0].id = Id([7; 32]);
            board.decks[0].length = RATE as usize * 60;
            board.decks[0].marks.bpm = 120.;
            board.decks[0].playing = true;
            let motion = json!({"at": 4800, "decks": board.decks.iter().map(|d| json!({"id": d.id, "pos": d.pos})).collect::<Vec<_>>()});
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
            let sound = spectrum::listen(&spectrum::buffer(), *heard, last);
            Some((vec![-20.; 30], sound))
        }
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
    #[test]
    fn window_requires_a_taken_orbit_laptop_and_a_valid_token() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Arc::new(Fake(visuals::Store::open(dir.path())));
        let link = Link::start(
            dir.path(),
            Arc::downgrade(&fake),
            assets(),
            Default::default(),
        )
        .unwrap();
        let base = url::Url::parse(&link.addr).unwrap().path().to_owned();
        let path = format!("{base}window.jpg?laptop=window");
        let take = |venue: &str, id: &str, content: &str| {
            let size = if venue == "orbit" {
                [1920, 1080]
            } else {
                [1280, 720]
            };
            fake.0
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
        let fake = Arc::new(Fake(visuals::Store::open(dir.path())));
        let link = Link::start(
            dir.path(),
            Arc::downgrade(&fake),
            assets(),
            Default::default(),
        )
        .unwrap();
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
            whole.contains("200 OK")
                && whole.contains("video/webm")
                && whole.ends_with("0123456789")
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
    }
    #[test]
    fn state_events_are_json_with_one_entry_per_deck() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Arc::new(Fake(visuals::Store::open(dir.path())));
        let link = Link::start(
            dir.path(),
            Arc::downgrade(&fake),
            assets(),
            Default::default(),
        )
        .unwrap();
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
        for e in events {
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
            assert_eq!(e["limit_flashing"], true);
            assert_eq!(e["logo"], json!({"src":null,"use":"selecta"}));
        }
        let layout: Value = serde_json::from_str(LAYOUTS[0].1).unwrap();
        let take = fake
            .0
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
                    event.get("shows").cloned()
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
    fn loader_is_visible_only_for_the_matching_public_track() {
        let mut board = Board::default();
        let id = Id([7; 32]);
        board.decks[0].id = id;
        board.decks[1].id = id;
        board.decks[2].id = Id([8; 32]);
        let motion = json!({"decks": vec![json!({}); board.decks.len()]});
        let song = Song {
            id,
            loaded_by: "Ada".into(),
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
}
