//! Loopback transport, bounded requests and token rotation.
use super::*;
use std::{
    io::{Read, Write},
    net::TcpStream,
    sync::{Weak, atomic::AtomicUsize},
};

/// `PER_SECOND` requests a second, and at most that many at once.
pub(super) struct Bucket {
    at: Instant,
    left: f64,
}
impl Bucket {
    pub(super) fn new(at: Instant) -> Self {
        Self {
            at,
            left: PER_SECOND,
        }
    }
    pub(super) fn take(&mut self, now: Instant) -> bool {
        let passed = now.saturating_duration_since(self.at).as_secs_f64();
        self.left = (self.left + passed * PER_SECOND).min(PER_SECOND);
        self.at = self.at.max(now);
        let ok = self.left >= 1.;
        self.left -= f64::from(u8::from(ok));
        ok
    }
}
pub(super) struct Shared {
    pub(super) stop: AtomicBool,
    clients: AtomicUsize,
    token: String,
    pub(super) bucket: Mutex<Bucket>,
}
pub(super) struct Link {
    pub(super) url: String,
    pub(super) shared: Arc<Shared>,
    task: Option<thread::JoinHandle<()>>,
}
impl Drop for Link {
    fn drop(&mut self) {
        stop_worker(&self.shared.stop, &mut self.task);
    }
}
struct Request {
    method: String,
    path: String,
    body: Vec<u8>,
}
fn read_request(stream: &mut TcpStream) -> Result<Option<Request>> {
    let mut buf = Vec::new();
    let mut chunk = [0; 4096];
    let until = Instant::now() + Duration::from_secs(2);
    let end = loop {
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p + 4;
        }
        ensure!(
            buf.len() < 8192 && Instant::now() < until,
            "Request too long"
        );
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Ok(None);
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = std::str::from_utf8(&buf[..end])?.to_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    let (Some(method), Some(path), Some(version)) = (first.next(), first.next(), first.next())
    else {
        return Ok(None);
    };
    if !matches!(version, "HTTP/1.1" | "HTTP/1.0") || !path.starts_with('/') {
        return Ok(None);
    }
    let field = |name: &str| {
        head.split("\r\n").skip(1).find_map(|s| {
            s.split_once(':')
                .filter(|(k, _)| k.eq_ignore_ascii_case(name))
                .map(|(_, v)| v.trim().to_owned())
        })
    };
    // A page elsewhere cannot rebind a name to this port.
    if field("host") != Some(stream.local_addr()?.to_string()) {
        return Ok(None);
    }
    let length: usize = field("content-length").map_or(Ok(0), |v| v.parse())?;
    ensure!(length <= BODY, "Body too large");
    let body = read_body(stream, buf[end..].to_vec(), length, until)?;
    Ok(Some(Request {
        method: method.into(),
        path: path.into(),
        body,
    }))
}

fn read_body(
    stream: &mut TcpStream,
    mut body: Vec<u8>,
    length: usize,
    until: Instant,
) -> Result<Vec<u8>> {
    let mut chunk = [0; 4096];
    while body.len() < length {
        ensure!(Instant::now() < until, "Body incomplete");
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(length);
    Ok(body)
}

fn reply(stream: &mut TcpStream, status: u16, body: &Value) -> Result<()> {
    let text = serde_json::to_vec(body)?;
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        429 => "Too Many Requests",
        _ => "Service Unavailable",
    };
    write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        text.len()
    )?;
    stream.write_all(&text)?;
    Ok(())
}
fn serve(mut stream: TcpStream, shared: &Shared, desk: &Weak<Desk>) -> Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    let request = match read_request(&mut stream) {
        Ok(r) => r,
        Err(e) => return reply(&mut stream, 400, &json!({"error": format!("{e:#}")})),
    };
    let Some(req) = request else {
        return reply(&mut stream, 404, &json!({"error": "Not found"}));
    };
    let path = req.path.split('#').next().unwrap_or_default();
    let Some(rest) = path
        .strip_prefix('/')
        .and_then(|p| p.strip_prefix(shared.token.as_str()))
        .and_then(|p| p.strip_prefix('/'))
    else {
        return reply(&mut stream, 404, &json!({"error": "Not found"}));
    };
    let allowed = shared.bucket.lock().take(Instant::now());
    if !allowed {
        return reply(
            &mut stream,
            429,
            &json!({"error": "Slow down: about 50 requests a second"}),
        );
    }
    let Some(desk) = desk.upgrade() else {
        return reply(&mut stream, 503, &json!({"error": "Closing"}));
    };
    let (status, body, summary) = desk.agent_route(&req.method, rest, &req.body, shared);
    let result = if status == 200 {
        "ok".to_owned()
    } else {
        format!("{status} {}", body["error"].as_str().unwrap_or_default())
    };
    // Never log a search or track id. Repeated identical reads of one endpoint
    // log once.
    let endpoint = rest.split(['?', '/']).next().unwrap_or_default();
    let text = format!("agent {} /{endpoint}: {summary} -> {result}", req.method);
    let read = req.method == "GET" || endpoint == "do" && only_reads(&req.body);
    if read && status == 200 {
        crate::logs::changed(&format!("agent-read {} {endpoint}", req.method), &text);
    } else {
        crate::logs::line(&text);
    }
    reply(&mut stream, status, &body)
}

impl Link {
    pub(super) fn start(root: &Path, desk: Weak<Desk>, rotate: bool) -> Result<Self> {
        let (socket, addr, token) = loopback::bind(root, loopback::Service::Agent { rotate })?;
        let url = format!("http://{addr}/{token}/");
        let shared = Arc::new(Shared {
            stop: AtomicBool::new(false),
            clients: AtomicUsize::new(0),
            token,
            bucket: Mutex::new(Bucket::new(Instant::now())),
        });
        let worker = shared.clone();
        let task = thread::Builder::new()
            .name("agent-listen".into())
            .spawn(move || {
                while !worker.stop.load(Ordering::Acquire) && desk.strong_count() > 0 {
                    let Ok((mut stream, peer)) = socket.accept() else {
                        thread::sleep(POLL);
                        continue;
                    };
                    if !peer.ip().is_loopback() || stream.set_nonblocking(false).is_err() {
                        continue;
                    }
                    if worker.clients.fetch_add(1, Ordering::AcqRel) >= CLIENTS {
                        worker.clients.fetch_sub(1, Ordering::AcqRel);
                        let _ = reply(&mut stream, 503, &json!({"error": "Too many connections"}));
                        continue;
                    }
                    let (shared, desk) = (worker.clone(), desk.clone());
                    let spawned =
                        thread::Builder::new()
                            .name("agent-client".into())
                            .spawn(move || {
                                let _ = serve(stream, &shared, &desk);
                                shared.clients.fetch_sub(1, Ordering::AcqRel);
                            });
                    if spawned.is_err() {
                        worker.clients.fetch_sub(1, Ordering::AcqRel);
                    }
                }
            })?;
        Ok(Self {
            url,
            shared,
            task: Some(task),
        })
    }
}
