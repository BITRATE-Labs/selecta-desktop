use super::*;
use rustls::{
    ServerConfig, ServerConnection,
    pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject},
};
use std::{net::TcpListener, process::Command};
use zeroize::Zeroizing;

// One in-memory identity, created locally for this test run only. No system
// trust store changes, persistent fixtures, or external network access.
fn identity() -> (Arc<ServerConfig>, RootCertStore) {
    let output = Command::new("openssl")
        .args([
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=localhost",
            "-addext",
            "subjectAltName=DNS:localhost",
            "-addext",
            "basicConstraints=critical,CA:FALSE",
            "-keyout",
            "-",
            "-out",
            "-",
        ])
        .output()
        .expect("This test requires OpenSSL.");
    assert!(output.status.success());
    let pem = Zeroizing::new(output.stdout);
    let cert = CertificateDer::from_pem_slice(&pem).unwrap();
    let key = PrivateKeyDer::from_pem_slice(&pem).unwrap();
    let mut roots = RootCertStore::empty();
    roots.add(cert.clone()).unwrap();
    let config = ServerConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![cert], key)
        .unwrap();
    (Arc::new(config), roots)
}

fn transfer(identity: Arc<ServerConfig>, host: &str, roots: RootCertStore) -> bool {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let socket = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    socket.set_nonblocking(true).unwrap();
    let peer = thread::spawn(move || -> io::Result<()> {
        let (socket, _) = listener.accept()?;
        socket.set_read_timeout(Some(Duration::from_secs(4)))?;
        socket.set_write_timeout(Some(Duration::from_secs(4)))?;
        let mut server = StreamOwned::new(ServerConnection::new(identity).unwrap(), socket);
        let mut data = vec![0; 256 * 1024];
        server.read_exact(&mut data)?;
        server.write_all(&data)?;
        server.flush()
    });
    let stream = secure(socket, host, roots).unwrap();
    let mut link = Link {
        socket: Arc::new(Mutex::new(stream)),
        closed: Arc::new(AtomicBool::new(false)),
        deadline: Some(Instant::now() + Duration::from_secs(4)),
    };
    let mut data = vec![0; 256 * 1024];
    let sent = link.send(&vec![42; data.len()]).is_ok() && link.read_exact(&mut data).is_ok();
    drop(link);
    let received = peer.join().unwrap().is_ok();
    sent && received && data.iter().all(|&b| b == 42)
}

#[test]
#[ignore = "Generates a one-time loopback identity with OpenSSL"]
fn tls_round_trip_rejects_untrusted_or_mismatched_peers() {
    let (id, trusted) = identity();
    let public = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    assert!(!transfer(id.clone(), "localhost", public));
    assert!(!transfer(id.clone(), "example.org", trusted.clone()));
    assert!(transfer(id, "localhost", trusted));
}
