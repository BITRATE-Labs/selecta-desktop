//! Read-only HTTP routes and event streams for the local Stage page.
use super::*;

pub(super) fn reply(stream: &mut TcpStream, status: &str, mime: &str, body: &[u8]) -> Result<()> {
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
pub(super) fn missing(stream: &mut TcpStream) -> Result<()> {
    reply(stream, "404 Not Found", "text/plain", b"")
}
pub(super) fn image_type(bytes: &[u8]) -> Option<&'static str> {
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
pub(super) fn serve<S: Source>(
    mut stream: TcpStream,
    shared: &Arc<Shared>,
    source: &Weak<S>,
) -> Result<()> {
    stream.set_read_timeout(Some(Duration::from_millis(400)))?;
    stream.set_write_timeout(Some(Duration::from_millis(500)))?;
    let mut buf = [0; loopback::HEADER_LIMIT];
    let Some(request) = loopback::get(&mut stream, &mut buf)? else {
        return missing(&mut stream);
    };
    let path = request.path.split('#').next().unwrap_or_default();
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    let Some(rest) = path
        .strip_prefix('/')
        .and_then(|p| p.strip_prefix(shared.token.as_str()))
        .and_then(|p| p.strip_prefix('/'))
    else {
        return missing(&mut stream);
    };
    let (head, tail) = rest.split_once('/').unwrap_or((rest, ""));
    match (head, tail) {
        ("window.jpg", "") => window::serve(&mut stream, shared, source),
        ("spout", "") => {
            spout_input::serve(stream, shared, source, request.field("x-selecta-preview"))
        }
        ("state", "") => open_page(stream, shared, source, query),
        ("seen", "") => seen(&mut stream, shared, query),
        ("camera", "") => {
            if shared.cameras.fetch_add(1, Ordering::AcqRel) >= CLIENTS {
                shared.cameras.fetch_sub(1, Ordering::AcqRel);
                return reply(&mut stream, "503 Service Unavailable", "text/plain", b"");
            }
            let result = webcam(stream, shared, source);
            shared.cameras.fetch_sub(1, Ordering::AcqRel);
            result
        }
        ("media", name) if asset_name(name) => {
            let range = request.field("range");
            let ours = request
                .field("referer")
                .is_some_and(|v| v.contains("monitor=1"));
            let one = usize::from(!ours);
            shared.clips.fetch_add(one, Ordering::AcqRel);
            let sent = media(&mut stream, &shared.folder.join("media").join(name), range);
            shared.clips.fetch_sub(one, Ordering::AcqRel);
            sent
        }
        ("dj", logo) => match source.upgrade().and_then(|desk| desk.dj(logo)) {
            Some(picture) => reply(&mut stream, "200 OK", picture.mime, &picture.bytes),
            None => missing(&mut stream),
        },
        ("wave" | "cover", _) => track(&mut stream, source, head, tail),
        _ => file(&mut stream, shared, head, tail),
    }
}

fn track<S: Source>(
    stream: &mut TcpStream,
    source: &Weak<S>,
    kind: &str,
    tail: &str,
) -> Result<()> {
    let id = || serde_json::from_value::<Id>(Value::String(tail.into())).ok();
    match kind {
        "wave" => match id().and_then(|id| source.upgrade()?.wave(id)) {
            Some(body) => reply(stream, "200 OK", "application/octet-stream", &body),
            None => missing(stream),
        },
        "cover" => {
            let body = id().and_then(|id| source.upgrade()?.cover(id));
            match body.as_deref().and_then(|b| Some((b, image_type(b)?))) {
                Some((body, mime)) => reply(stream, "200 OK", mime, body),
                None => missing(stream),
            }
        }
        _ => missing(stream),
    }
}

fn file(stream: &mut TcpStream, shared: &Shared, head: &str, tail: &str) -> Result<()> {
    match (head, tail) {
        ("" | "stage.html", "") => match (shared.assets)("stage.html") {
            Some((body, _)) => reply(stream, "200 OK", "text/html; charset=utf-8", &body),
            None => missing(stream),
        },
        ("assets", name) if asset_name(name) => asset(stream, shared, name),
        ("chrome-logo.bin", "") => match fs::read(shared.folder.join("chrome-logo.bin")) {
            Ok(body) if body.len() <= 4_000_000 && body.len() % 96 == 0 => {
                reply(stream, "200 OK", "application/octet-stream", &body)
            }
            _ => missing(stream),
        },
        ("layout", name) if layout_name(name) => {
            match fs::read(shared.folder.join(format!("{name}.json"))) {
                Ok(body) => reply(stream, "200 OK", "application/json", &body),
                Err(_) => missing(stream),
            }
        }
        ("image", name) if logo_name(name) => image(stream, shared, name),
        _ => missing(stream),
    }
}

fn asset(stream: &mut TcpStream, shared: &Shared, name: &str) -> Result<()> {
    // The resolver falls back to index.html for unknown names; never
    // serve the main window's page from here.
    match (shared.assets)(&format!("assets/{name}")) {
        Some((body, mime)) if !mime.starts_with("text/html") => {
            reply(stream, "200 OK", &mime, &body)
        }
        _ => missing(stream),
    }
}

fn image(stream: &mut TcpStream, shared: &Shared, name: &str) -> Result<()> {
    let body = match fs::read(shared.folder.join("media").join(name)) {
        Ok(body) => body,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::read(shared.folder.join(name)).unwrap_or_default()
        }
        Err(_) => return missing(stream),
    };
    match image_type(&body) {
        Some(mime) => reply(stream, "200 OK", mime, &body),
        None if name.ends_with(".svg") && !body.is_empty() => {
            reply(stream, "200 OK", "image/svg+xml", &body)
        }
        None => missing(stream),
    }
}

fn open_page<S: Source>(
    mut stream: TcpStream,
    shared: &Shared,
    source: &Weak<S>,
    query: &str,
) -> Result<()> {
    let spectrum = query.split('&').any(|q| q == "spectrum=1");
    if query.split('&').any(|q| q == "monitor=1") {
        return events(stream, shared, source, spectrum, true);
    }
    let serial = shared.opened.fetch_add(1, Ordering::Relaxed);
    let full = {
        let mut pages = shared.pages.lock();
        let own = field_of(query, "host") == Some("spout");
        let full = !own && pages.iter().filter(|p| !p.spout).count() >= CLIENTS;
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
    let result = events(stream, shared, source, spectrum, false);
    shared.pages.lock().retain(|p| p.serial != serial);
    result
}

// A page says what it is drawing. It can change nothing else.
fn seen(stream: &mut TcpStream, shared: &Shared, query: &str) -> Result<()> {
    let known = page_id(query).is_some_and(|id| {
        let mut pages = shared.pages.lock();
        let mut mine = pages.iter_mut().filter(|p| p.id == id).peekable();
        mine.peek().is_some() && mine.all(|p| p.report(query).is_some())
    });
    if known {
        reply(stream, "204 No Content", "text/plain", b"")
    } else {
        missing(stream)
    }
}

// Only "bytes=a-", "bytes=a-b" and "bytes=-n", as browsers send them.
fn byte_range(r: &str, size: u64) -> Option<(u64, u64)> {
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
}

fn media_type(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()? {
        e if e.eq_ignore_ascii_case("webm") => Some("video/webm"),
        e if e.eq_ignore_ascii_case("mp4") || e.eq_ignore_ascii_case("m4v") => Some("video/mp4"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// A clip for a `<video>`, with byte ranges so it can seek and loop.
fn media(stream: &mut TcpStream, path: &Path, range: Option<&str>) -> Result<()> {
    let Some(mime) = media_type(path) else {
        return missing(stream);
    };
    let Ok(mut file) = fs::File::open(path) else {
        return missing(stream);
    };
    let size = file.metadata()?.len();
    let span = range.and_then(|header| byte_range(header, size));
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
/// `u32 length + JPEG` for every new picture. Length 0 means there is none:
/// at once when the camera goes off, then every second. Only while the
/// picture that goes out has a webcam layer.
fn webcam<S: Source>(mut stream: TcpStream, shared: &Shared, source: &Weak<S>) -> Result<()> {
    let camera = || {
        let desk = source.upgrade()?;
        camera::live(&*desk.shows()?).then(|| desk.camera())?
    };
    if camera().is_none() {
        return missing(&mut stream);
    }
    stream.set_nodelay(true)?;
    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n")?;
    let (mut seen, mut told) = (0, Instant::now() - TOLD);
    while !shared.stop.load(Ordering::Acquire) {
        let Some(camera) = camera() else { break };
        let before = seen;
        match camera.wait(&mut seen, TOLD / 4) {
            Some(jpeg) => {
                stream.write_all(&(jpeg.len() as u32).to_be_bytes())?;
                stream.write_all(&jpeg)?;
                told = Instant::now();
            }
            None if seen != before || told.elapsed() >= TOLD => {
                stream.write_all(&[0; 4])?;
                told = Instant::now();
            }
            None => {}
        }
    }
    Ok(())
}
fn read_state<S: Source>(
    desk: &S,
    shared: &Shared,
    state: &mut Value,
    heard: &mut usize,
    spectrum: bool,
    follows: bool,
) {
    desk.state(state);
    // A busy tap keeps the last bands, like the rest of the state.
    // Sound rows are new each time, so a skipped reading sends none.
    if let Some(object) = state.as_object_mut() {
        object.remove("sound");
        object.insert("limit_flashing".into(), json!(desk.limit_flashing()));
        object.insert("black".into(), json!(desk.black()));
        object.insert("logo".into(), (*desk.logo()).clone());
        object.insert("director".into(), (*desk.director()).clone());
        // A skipped mixer snapshot can reuse the last packet. Lighting
        // must stop immediately even when the mixer is busy.
        if let Some(state) = desk.dmx() {
            object.insert("dmx".into(), (*state).clone());
        } else {
            object.remove("dmx");
        }
        // The app's own previews show the scene that OBS shows.
        object.remove("leader");
        if follows && let Some(leader) = shared.pages.lock().iter().find_map(Page::leads) {
            object.insert("leader".into(), leader);
        }
        if spectrum && let Some((bands, sound)) = desk.spectrum(heard) {
            object.insert("spectrum".into(), json!(bands));
            object.insert("sound".into(), json!(sound));
        }
    }
}

/// About 30 state events a second until the page leaves or output stops.
fn events<S: Source>(
    mut stream: TcpStream,
    shared: &Shared,
    source: &Weak<S>,
    spectrum: bool,
    follows: bool,
) -> Result<()> {
    stream.set_nodelay(true)?;
    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\nretry: 1000\n\n")?;
    let mut state = Value::Null;
    let mut sent: Option<Arc<Value>> = None;
    let mut heard = 0;
    let mut line = Vec::new();
    while !shared.stop.load(Ordering::Acquire) {
        let began = Instant::now();
        let Some(desk) = source.upgrade() else { break };
        read_state(&*desk, shared, &mut state, &mut heard, spectrum, follows);
        let shows = desk.shows();
        drop(desk);
        if !state.is_null() {
            if let Some(shows) = shows
                && sent.as_ref().is_none_or(|old| !Arc::ptr_eq(old, &shows))
            {
                state["shows"] = (*shows).clone();
                sent = Some(shows);
            }
            line.clear();
            line.extend_from_slice(b"data: ");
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
