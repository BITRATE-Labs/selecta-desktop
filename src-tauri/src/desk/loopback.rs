//! The desk's three local services keep independent, durable addresses.
use anyhow::{Context, Result};
use std::{
    fs,
    io::Read,
    net::{SocketAddr, TcpListener, TcpStream},
    path::Path,
    time::{Duration, Instant},
};

#[derive(Clone, Copy)]
pub(super) enum Service {
    Agent { rotate: bool },
    Stage,
    Obs,
}

pub(super) fn bind(root: &Path, service: Service) -> Result<(TcpListener, SocketAddr, String)> {
    let (name, busy) = match service {
        Service::Agent { .. } => ("agent-local.json", "The agent address is busy"),
        Service::Stage => (
            "stage-local.json",
            "The local stage address is busy. Close the other copy and try again.",
        ),
        Service::Obs => (
            "obs-local.json",
            "The local OBS address is busy. Close the other output and try again.",
        ),
    };
    let file = root.join(name);
    let saved = fs::read(&file)
        .ok()
        .and_then(|data| serde_json::from_slice::<(u16, String)>(&data).ok())
        .filter(|(port, token)| {
            *port >= 1024 && token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit())
        });
    let port = saved.as_ref().map_or(0, |s| s.0);
    // OBS sources have a fixed URL. Only the agent can discover a new port.
    let socket = TcpListener::bind(("127.0.0.1", port))
        .or_else(|err| match service {
            Service::Agent { .. } => TcpListener::bind(("127.0.0.1", 0)),
            _ => Err(err),
        })
        .context(busy)?;
    socket.set_nonblocking(true)?;
    let addr = socket.local_addr()?;
    let rotate = matches!(service, Service::Agent { rotate: true });
    let token = match saved {
        Some((_, token)) if !rotate => token,
        _ => format!("{:032x}", rand::random::<u128>()),
    };
    if port != addr.port() || rotate {
        let mut temp = tempfile::NamedTempFile::new_in(root)?;
        serde_json::to_writer(&mut temp, &(addr.port(), &token))?;
        temp.persist(&file)?;
    }
    Ok((socket, addr, token))
}

pub(super) const HEADER_LIMIT: usize = 8192;

pub(super) struct Get<'a> {
    pub path: &'a str,
    headers: &'a str,
}

impl<'a> Get<'a> {
    pub fn field(&self, name: &str) -> Option<&'a str> {
        self.headers.lines().find_map(|line| {
            line.split_once(':')
                .filter(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.trim())
        })
    }
}

fn parse<'a>(head: &'a str, host: &str) -> Option<Get<'a>> {
    let (line, headers) = head.split_once("\r\n")?;
    let line = line.strip_prefix("GET ")?;
    let path = line
        .strip_suffix(" HTTP/1.1")
        .or_else(|| line.strip_suffix(" HTTP/1.0"))?;
    let request = Get { path, headers };
    // Browsers must address the bound loopback socket directly.
    if !path.starts_with('/')
        || path.bytes().any(|b| b.is_ascii_whitespace())
        || request.field("host") != Some(host)
    {
        return None;
    }
    Some(request)
}

/// Read one GET for Stage or the OBS audio source. Each caller sets the
/// socket read timeout. The agent has a separate parser for requests with bodies.
pub(super) fn get<'a>(
    stream: &mut TcpStream,
    buf: &'a mut [u8; HEADER_LIMIT],
) -> Result<Option<Get<'a>>> {
    let until = Instant::now() + Duration::from_millis(450);
    let mut used: usize = 0;
    while used < buf.len() && Instant::now() < until {
        let read = stream.read(&mut buf[used..])?;
        if read == 0 {
            break;
        }
        // Only a separator crossing the last read can start before this chunk.
        let from = used.saturating_sub(3);
        used += read;
        if let Some(end) = buf[from..used].windows(4).position(|w| w == b"\r\n\r\n") {
            let header = std::str::from_utf8(&buf[..from + end + 2])?;
            return Ok(parse(header, &stream.local_addr()?.to_string()));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn obs_and_stage_keep_distinct_saved_addresses_and_refuse_to_move() -> Result<()> {
        let folder = tempfile::tempdir()?;
        let root = folder.path();
        let (obs, obs_addr, obs_token) = bind(root, Service::Obs)?;
        let (stage, stage_addr, stage_token) = bind(root, Service::Stage)?;
        assert_ne!(obs_addr, stage_addr);
        assert_ne!(obs_token, stage_token);
        for (socket, service, addr, token) in [
            (obs, Service::Obs, obs_addr, obs_token),
            (stage, Service::Stage, stage_addr, stage_token),
        ] {
            assert!(addr.ip().is_loopback());
            assert!(bind(root, service).is_err());
            drop(socket);
            let (_again, reopened, saved) = bind(root, service)?;
            assert_eq!(addr, reopened);
            assert_eq!(token, saved);
        }
        Ok(())
    }

    #[test]
    fn agent_can_rebind_and_rotation_replaces_only_its_token() -> Result<()> {
        let folder = tempfile::tempdir()?;
        let root = folder.path();
        let keep = Service::Agent { rotate: false };
        let (_busy, old, first) = bind(root, keep)?;
        let (new, addr, token) = bind(root, keep)?;
        assert_ne!(addr, old);
        assert_eq!(token, first);
        drop(new);
        let (socket, next, fresh) = bind(root, Service::Agent { rotate: true })?;
        assert_eq!(next, addr);
        assert_ne!(fresh, first);
        drop(socket);
        let (_, reopened, saved) = bind(root, keep)?;
        assert_eq!((reopened, saved), (next, fresh));
        Ok(())
    }

    #[test]
    fn only_the_first_complete_get_supplies_stage_and_audio_fields() -> Result<()> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let addr = listener.local_addr()?;
        let mut writer = TcpStream::connect(addr)?;
        let (mut reader, _) = listener.accept()?;
        reader.set_read_timeout(Some(Duration::from_secs(1)))?;
        write!(
            writer,
            "GET /one HTTP/1.0\r\nhOst: {addr}\r\nRange: bytes=1-\r\n\r\nReferer: monitor=1\r\n\r\n"
        )?;
        let mut buffer = [0; HEADER_LIMIT];
        let get = get(&mut reader, &mut buffer)?.unwrap();
        assert_eq!(get.path, "/one");
        assert_eq!(get.field("range"), Some("bytes=1-"));
        assert_eq!(get.field("referer"), None);
        Ok(())
    }

    #[test]
    fn the_request_line_and_loopback_host_must_match() {
        let host = "127.0.0.1:12345";
        for line in [
            "POST /a HTTP/1.1",
            "GET a HTTP/1.0",
            "GET /a HTTP/2",
            "GET /a b HTTP/1.1",
        ] {
            assert!(parse(&format!("{line}\r\nHost: {host}\r\n"), host).is_none());
        }
        let header = format!("GET /a HTTP/1.1\r\nHost: {host}\r\n");
        assert!(parse(&header, "localhost").is_none());
        assert!(parse(&header, host).is_some());
    }
}
