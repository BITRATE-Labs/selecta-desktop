use crate::{ADDRESS, Result, config::Config, pairing::Pairing, session};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};
use tungstenite::{
    WebSocket,
    handshake::{
        machine::TryParse,
        server::{Request, create_response, write_response},
    },
    protocol::{Role, WebSocketConfig},
};

const REJECTED: &str = "Connection rejected.";
const MESSAGE_LIMIT: usize = 1024 * 1024;
const MAX_CONNECTIONS: usize = 8;

struct State {
    config: Config,
    pairing: Pairing,
}

pub fn serve(listener: TcpListener, config: Config) -> Result<()> {
    let state = Arc::new(State {
        config,
        pairing: Pairing::default(),
    });
    for client in listener.incoming() {
        let socket = client.map_err(|_| "The local publisher stopped listening.")?;
        // The listener owns one reference and each client gets just one.
        if Arc::strong_count(&state) > MAX_CONNECTIONS {
            continue;
        }
        let state = state.clone();
        thread::Builder::new()
            .spawn(move || {
                let _ = handle(socket, &state);
            })
            .map_err(|_| "Could not accept local connections.")?;
    }
    Ok(())
}

fn request(socket: &mut TcpStream) -> Result<(Request, Vec<u8>)> {
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut bytes = [0u8; 8192];
    let mut end = 0;
    loop {
        let left = deadline
            .checked_duration_since(Instant::now())
            .ok_or(REJECTED)?;
        socket.set_read_timeout(Some(left)).map_err(|_| REJECTED)?;
        let count = socket.read(&mut bytes[end..]).map_err(|_| REJECTED)?;
        if count == 0 {
            return Err(REJECTED);
        }
        end += count;
        if let Some((used, req)) = Request::try_parse(&bytes[..end]).map_err(|_| REJECTED)? {
            return Ok((req, bytes[used..end].to_vec()));
        }
    }
}

fn single(req: &Request, name: &str, expected: &str) -> bool {
    let mut values = req.headers().get_all(name).iter();
    values.next().is_some_and(|v| v == expected) && values.next().is_none()
}

fn navigation(req: &Request) -> bool {
    let headers = req.headers();
    req.uri() == "/"
        && !headers.contains_key("origin")
        && !headers.contains_key("upgrade")
        && (!headers.contains_key("sec-fetch-mode") || single(req, "sec-fetch-mode", "navigate"))
        && (!headers.contains_key("sec-fetch-dest") || single(req, "sec-fetch-dest", "document"))
}

fn page(socket: &mut TcpStream, kind: &str, content: &str) -> Result<()> {
    let headers = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/{kind}; charset=utf-8\r\n\
        Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
        X-Frame-Options: DENY\r\nX-Content-Type-Options: nosniff\r\n\
        Cross-Origin-Opener-Policy: same-origin\r\nCross-Origin-Resource-Policy: same-origin\r\n\
        Content-Security-Policy: default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'\r\n\
        Connection: close\r\nContent-Length: {}\r\n\r\n",
        content.len()
    );
    socket
        .write_all(headers.as_bytes())
        .and_then(|()| socket.write_all(content.as_bytes()))
        .map_err(|_| REJECTED)
}

fn reject(socket: &mut TcpStream) -> Result<()> {
    let _ = socket
        .write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    Err(REJECTED)
}

fn handle(mut socket: TcpStream, state: &State) -> Result<()> {
    socket
        .set_write_timeout(Some(Duration::from_secs(3)))
        .map_err(|_| REJECTED)?;
    let Ok((req, extra)) = request(&mut socket) else {
        return reject(&mut socket);
    };
    if !single(&req, "host", ADDRESS) || req.uri().authority().is_some() {
        return reject(&mut socket);
    }
    if navigation(&req) {
        return page(&mut socket, "html", &state.pairing.page(Instant::now())?);
    }
    if req.uri() == "/pairing.css" {
        return page(&mut socket, "css", include_str!("pairing.css"));
    }
    upgrade(socket, state, req, extra)
}

fn upgrade(mut socket: TcpStream, state: &State, req: Request, extra: Vec<u8>) -> Result<()> {
    if req.uri() != "/publish"
        || !single(&req, "origin", &state.config.origin)
        || req.headers().contains_key("sec-websocket-protocol")
        || req.headers().contains_key("authorization")
    {
        return reject(&mut socket);
    }
    let Ok(response) = create_response(&req) else {
        return reject(&mut socket);
    };
    write_response(&mut socket, &response).map_err(|_| REJECTED)?;
    socket.set_nodelay(true).map_err(|_| REJECTED)?;
    socket
        .set_read_timeout(Some(Duration::from_millis(250)))
        .map_err(|_| REJECTED)?;
    let limits = WebSocketConfig::default()
        .max_message_size(Some(MESSAGE_LIMIT))
        .max_frame_size(Some(MESSAGE_LIMIT))
        .read_buffer_size(16384)
        .write_buffer_size(0)
        .max_write_buffer_size(65536);
    let ws = WebSocket::from_partially_read(socket, extra, Role::Server, Some(limits));
    session::run(ws, &state.config, &state.pairing);
    Ok(())
}
