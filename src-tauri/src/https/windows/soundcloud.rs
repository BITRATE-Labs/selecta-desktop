//! Exercise WinHTTP against a disposable loopback listener only.
use super::*;
use std::{
    io::{BufRead, BufReader, Cursor},
    net::{TcpListener, TcpStream},
    thread,
};

fn accept(listener: &TcpListener) -> Result<TcpStream> {
    listener.set_nonblocking(true)?;
    let start = Instant::now();
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                // Winsock inherits the listener's mode. Only accept should poll.
                stream.set_nonblocking(false)?;
                return Ok(stream);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                ensure!(start.elapsed() < Duration::from_secs(8), "No test request");
                thread::sleep(Duration::from_millis(10));
            }
            Err(e) => return Err(e.into()),
        }
    }
}

#[test]
fn a_track_stream_uses_oauth_and_never_follows_a_redirect() -> Result<()> {
    const SIZE: usize = 600_123;
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let host = listener.local_addr()?;
    let target = Url::parse(&format!("http://{host}/tracks"))?;
    let mut connection = Connection::open(&target, 5000)?;
    connection.soundcloud = true;
    let server = thread::spawn(move || -> Result<String> {
        let stream = accept(&listener)?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        let mut input = BufReader::new(stream);
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            ensure!(input.read_line(&mut headers)? != 0, "Missing headers");
            ensure!(headers.len() < 8192, "Test request too large");
        }
        if headers
            .to_ascii_lowercase()
            .contains("expect: 100-continue")
        {
            input
                .get_mut()
                .write_all(b"HTTP/1.1 100 Continue\r\n\r\n")?;
        }
        let mut bytes = vec![0; SIZE];
        input.read_exact(&mut bytes)?;
        ensure!(bytes.iter().all(|&b| b == 7), "Incomplete body");
        write!(
            input.get_mut(),
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{host}/other\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        )?;
        Ok(headers)
    });
    let mut bytes = Cursor::new(vec![7; SIZE]);
    let response = connection.start(
        "/tracks",
        Body::Track(&mut bytes, SIZE as u32, "Fixture"),
        Some("fixture"),
        false,
        0,
    );
    let headers = server.join().unwrap()?.to_ascii_lowercase();
    assert_eq!(response?.1, 307);
    assert!(headers.starts_with("post /tracks http/"));
    assert!(headers.contains("authorization: oauth fixture\r\n"));
    assert!(headers.contains("content-type: multipart/form-data; boundary=fixture\r\n"));
    assert!(headers.contains(&format!("content-length: {SIZE}\r\n")));
    Ok(())
}
