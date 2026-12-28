//! A cancellable, full-duplex path for the RTMP reply parser and media writer.
//! TLS records use one session. No lock is held across a blocking socket call.
use crate::{
    config::Target,
    rtmp::{Fault, Result},
};
use rand::RngCore;
use rustls::{ClientConfig, ClientConnection, RootCertStore, StreamOwned, pki_types::ServerName};
use std::{
    io::{self, Read, Write},
    net::{TcpStream, ToSocketAddrs},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

trait Socket: Read + Write + Send {}
impl<T: Read + Write + Send> Socket for T {}

#[derive(Clone)]
pub struct Link {
    socket: Arc<Mutex<Box<dyn Socket>>>,
    closed: Arc<AtomicBool>,
    pub deadline: Option<Instant>,
}

fn provider() -> Arc<rustls::crypto::CryptoProvider> {
    // Keep the helper buildable on the same toolchain as Selecta. rustls
    // marks ring deprecated because it lacks post-quantum key exchange.
    #[expect(deprecated, reason = "Use the existing ring toolchain")]
    let provider = rustls::crypto::ring::default_provider();
    Arc::new(provider)
}

fn secure(socket: TcpStream, host: &str, roots: RootCertStore) -> Result<Box<dyn Socket>> {
    let config = ClientConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .map_err(|_| Fault::Invalid)?
        .with_root_certificates(roots)
        .with_no_client_auth();
    let name = ServerName::try_from(host.to_owned()).map_err(|_| Fault::Invalid)?;
    let client = ClientConnection::new(Arc::new(config), name).map_err(|_| Fault::Closed)?;
    // The first read/write drives the TLS handshake. Certificate validation
    // must succeed before rustls releases application data to the server.
    Ok(Box::new(StreamOwned::new(client, socket)))
}

fn dial(target: &Target, until: Instant, closed: &AtomicBool) -> Result<TcpStream> {
    let addresses = (target.host.as_str(), target.port).to_socket_addrs()?;
    for address in addresses.take(8) {
        if closed.load(Ordering::Acquire) {
            return Err(Fault::Closed);
        }
        let left = until
            .checked_duration_since(Instant::now())
            .ok_or(Fault::Closed)?;
        if let Ok(socket) = TcpStream::connect_timeout(&address, left.min(Duration::from_secs(2))) {
            socket.set_nodelay(true)?;
            socket.set_nonblocking(true)?;
            return Ok(socket);
        }
    }
    Err(Fault::Closed)
}

impl Link {
    pub fn open(target: &Target, deadline: Instant, closed: Arc<AtomicBool>) -> Result<Self> {
        let tcp = dial(target, deadline, &closed)?;
        let socket: Box<dyn Socket> = if target.tls {
            let roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            secure(tcp, &target.host, roots)?
        } else {
            Box::new(tcp)
        };
        let mut link = Self {
            socket: Arc::new(Mutex::new(socket)),
            closed,
            deadline: Some(deadline),
        };
        let mut hello = [0; 1537];
        hello[0] = 3;
        rand::thread_rng().fill_bytes(&mut hello[9..]);
        link.send(&hello)?;
        link.read_exact(&mut hello)?;
        if hello[0] != 3 {
            return Err(Fault::Invalid);
        }
        link.send(&hello[1..])?;
        link.read_exact(&mut hello[1..])?;
        Ok(link)
    }

    pub fn close(&self) {
        self.closed.store(true, Ordering::Release);
    }

    fn retry<T>(
        &self,
        until: Option<Instant>,
        delay: u64,
        mut operation: impl FnMut(&mut dyn Socket) -> io::Result<T>,
    ) -> io::Result<T> {
        while !self.closed.load(Ordering::Acquire) && until.is_none_or(|end| Instant::now() < end) {
            let result = {
                let mut socket = self.socket.lock().map_err(|_| io::ErrorKind::BrokenPipe)?;
                operation(&mut **socket)
            };
            match result {
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(delay))
                }
                other => return other,
            }
        }
        Err(io::ErrorKind::TimedOut.into())
    }

    pub fn send(&self, mut data: &[u8]) -> Result<()> {
        let end = Instant::now() + Duration::from_secs(3);
        let until = Some(self.deadline.unwrap_or(end).min(end));
        while !data.is_empty() {
            let sent = self.retry(until, 3, |s| s.write(data))?;
            if sent == 0 {
                return Err(Fault::Closed);
            }
            data = &data[sent..];
        }
        self.retry(until, 3, |s| s.flush())?;
        Ok(())
    }
}

impl Read for Link {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        self.retry(self.deadline, 12, |s| s.read(bytes))
    }
}

#[cfg(test)]
mod tests;
