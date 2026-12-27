//! One writer per connection. Even a ping received during a multi-chunk
//! frame waits for that frame, so it cannot split a chunk in the TCP stream.
use super::{
    SERVER, Shared, Size, aac,
    media::{Kind, Packet},
    wire::{self, Amf::*, Event, Reader},
};
use crossbeam_channel::{Receiver, bounded};
use std::{
    io::{self, BufReader, Read, Write},
    net::{Shutdown, SocketAddr, TcpStream, ToSocketAddrs},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

const WAIT: Duration = Duration::from_secs(5);
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Fault {
    Closed,
    Invalid,
    Refused,
}
impl From<std::io::Error> for Fault {
    fn from(_: std::io::Error) -> Self {
        Self::Closed
    }
}
pub(super) type Result<T> = std::result::Result<T, Fault>;

#[derive(Clone, Copy)]
pub(super) enum Destination {
    Vrcdn,
    #[cfg(test)]
    Local(SocketAddr),
}
impl Destination {
    fn connect(self, shared: &Shared) -> Result<Connection> {
        let addresses: Vec<SocketAddr> = match self {
            Self::Vrcdn => ("ingest.vrcdn.live", 1935)
                .to_socket_addrs()?
                .take(8)
                .collect(),
            #[cfg(test)]
            Self::Local(addr) => {
                assert!(addr.ip().is_loopback());
                vec![addr]
            }
        };
        let deadline = Instant::now() + WAIT;
        for addr in addresses {
            if shared.cancelled() || Instant::now() >= deadline {
                break;
            }
            let timeout = (deadline - Instant::now()).min(Duration::from_secs(2));
            if let Ok(io) = TcpStream::connect_timeout(&addr, timeout) {
                io.set_nodelay(true)?;
                io.set_nonblocking(true)?;
                return Ok(Connection {
                    io,
                    cancel: shared.register()?,
                    deadline: Some(Instant::now() + WAIT),
                });
            }
        }
        Err(Fault::Closed)
    }
}

// On Windows, shutting down a cloned socket can leave a pending read
// blocked until its timeout. Use cancellable reads and writes for both
// halves, including a partially received handshake or chunk header.
struct Connection {
    io: TcpStream,
    cancel: Arc<AtomicBool>,
    deadline: Option<Instant>,
}
impl Connection {
    fn handshake(&mut self) -> Result<()> {
        let mut hello = [0u8; 1537];
        hello[0] = 3;
        rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut hello[9..]);
        self.send(&hello)?;
        let mut reply = [0; 1537];
        self.read_exact(&mut reply)?;
        if reply[0] != 3 {
            return Err(Fault::Invalid);
        }
        self.send(&reply[1..])?;
        self.read_exact(&mut reply[1..])?;
        Ok(())
    }

    fn send(&mut self, mut bytes: &[u8]) -> Result<()> {
        let until = Instant::now() + WAIT;
        while !bytes.is_empty() {
            if self.cancel.load(Ordering::Acquire) || Instant::now() >= until {
                return Err(Fault::Closed);
            }
            match self.io.write(bytes) {
                Ok(0) => return Err(Fault::Closed),
                Ok(n) => bytes = &bytes[n..],
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(3))
                }
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }
}
impl Read for Connection {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        while !self.cancel.load(Ordering::Acquire)
            && self.deadline.is_none_or(|t| Instant::now() < t)
        {
            match self.io.read(bytes) {
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20))
                }
                result => return result,
            }
        }
        Ok(0)
    }
}
struct Publisher {
    io: Connection,
    stream: u32,
    replies: Receiver<Result<Event>>,
    reader: Option<JoinHandle<()>>,
    // Reuse the allocation across media packets. Commands carrying the
    // stream key always use their own zeroizing buffer.
    framed: Vec<u8>,
    sent: u64,
}
impl Drop for Publisher {
    fn drop(&mut self) {
        self.io.cancel.store(true, Ordering::Release);
        let _ = self.io.io.shutdown(Shutdown::Both);
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}
impl Publisher {
    fn connect(shared: &Shared, destination: Destination, key: &str) -> Result<Self> {
        let mut io = destination.connect(shared)?;
        io.handshake()?;
        let mut publisher = Self::with_replies(io)?;
        publisher.start(key)?;
        Ok(publisher)
    }

    fn with_replies(io: Connection) -> Result<Self> {
        let mut from = Reader::new(BufReader::new(Connection {
            io: io.io.try_clone()?,
            cancel: io.cancel.clone(),
            deadline: None,
        }));
        let (tx, replies) = bounded(32);
        let reader = thread::Builder::new()
            .name("broadcast-replies".into())
            .spawn(move || {
                loop {
                    let reply = from.next();
                    if matches!(reply, Ok(Event::Ignore)) {
                        continue;
                    }
                    let done = reply.is_err();
                    // The sender must never have to wake a blocked channel on stop.
                    if tx.try_send(reply).is_err() || done {
                        break;
                    }
                }
            })?;
        Ok(Self {
            framed: Vec::new(),
            io,
            stream: 0,
            replies,
            reader: Some(reader),
            sent: 0,
        })
    }

    fn start(&mut self, key: &str) -> Result<()> {
        self.message(2, 1, 0, &(wire::CHUNK as u32).to_be_bytes())?;
        self.command(
            0,
            &[
                Text("connect"),
                Number(1.),
                Object(&[
                    ("app", Text("live")),
                    ("type", Text("nonprivate")),
                    ("flashVer", Text("FMLE/3.0 (compatible; Selecta)")),
                    ("tcUrl", Text(SERVER)),
                ]),
            ],
        )?;
        self.wait(|e| (e == Event::Connected).then_some(()))?;
        self.command(0, &[Text("releaseStream"), Number(2.), Null, Text(key)])?;
        self.command(0, &[Text("FCPublish"), Number(3.), Null, Text(key)])?;
        self.command(0, &[Text("createStream"), Number(4.), Null])?;
        self.stream = self.wait(|e| {
            if let Event::Stream(n) = e {
                Some(n)
            } else {
                None
            }
        })?;
        self.command(
            self.stream,
            &[Text("publish"), Number(5.), Null, Text(key), Text("live")],
        )?;
        self.wait(|e| (e == Event::Publishing).then_some(()))?;
        self.sent = 0;
        Ok(())
    }
    fn wait<T>(&mut self, answer: impl Fn(Event) -> Option<T>) -> Result<T> {
        let deadline = Instant::now() + WAIT;
        loop {
            if Instant::now() >= deadline {
                return Err(Fault::Closed);
            }
            let event = self
                .replies
                .recv_deadline(deadline)
                .map_err(|_| Fault::Closed)??;
            self.control(&event)?;
            if let Some(value) = answer(event) {
                return Ok(value);
            }
        }
    }
    fn control(&mut self, event: &Event) -> Result<()> {
        match event {
            Event::Ping(ts) => self.send_tag(2, 4, 0, &[0, 7], ts),
            Event::Ack(n) => self.message(2, 3, 0, &n.to_be_bytes()),
            _ => Ok(()),
        }
    }
    fn poll(&mut self) -> Result<()> {
        for _ in 0..32 {
            match self.replies.try_recv() {
                Ok(event) => self.control(&event?)?,
                Err(crossbeam_channel::TryRecvError::Empty) => break,
                Err(crossbeam_channel::TryRecvError::Disconnected) => return Err(Fault::Closed),
            }
        }
        Ok(())
    }
    fn command(&mut self, stream: u32, items: &[wire::Amf<'_>]) -> Result<()> {
        let bytes = Zeroizing::new(wire::chunks(3, 20, stream, 0, &wire::amf(items)));
        self.io.send(&bytes)?;
        Ok(())
    }
    fn message(&mut self, csid: u8, kind: u8, ts: u32, body: &[u8]) -> Result<()> {
        self.send_tag(csid, kind, ts, &[], body)
    }

    fn send_tag(&mut self, csid: u8, kind: u8, ts: u32, tag: &[u8], body: &[u8]) -> Result<()> {
        let stream = if csid > 3 { self.stream } else { 0 };
        wire::write_chunks(&mut self.framed, csid, kind, stream, ts, tag, body);
        self.io.send(&self.framed)?;
        self.sent += self.framed.len() as u64;
        Ok(())
    }
    fn headers(
        &mut self,
        Size {
            width,
            height,
            fps,
            kbps,
        }: Size,
        audio_kbps: u32,
        config: &[u8],
    ) -> Result<()> {
        let body = wire::amf(&[
            Text("@setDataFrame"),
            Text("onMetaData"),
            Object(&[
                ("width", Number(width.into())),
                ("height", Number(height.into())),
                ("framerate", Number(fps.into())),
                ("videodatarate", Number(kbps.into())),
                ("videocodecid", Number(7.)),
                ("audiocodecid", Number(10.)),
                ("audiodatarate", Number(audio_kbps.into())),
                ("audiosamplerate", Number(48000.)),
                ("audiosamplesize", Number(16.)),
                ("stereo", Boolean(true)),
            ]),
        ]);
        self.message(4, 18, 0, &body)?;
        self.send_tag(5, 8, 0, &[0xaf, 0], &aac::CONFIG)?;
        self.video(0, true, true, config)
    }
    fn video(&mut self, ts: u32, key: bool, config: bool, data: &[u8]) -> Result<()> {
        let tag = [if key { 0x17 } else { 0x27 }, u8::from(!config), 0, 0, 0];
        self.send_tag(6, 9, ts, &tag, data)
    }
}

pub(super) fn publish(
    shared: &Shared,
    destination: Destination,
    key: &str,
    size: Size,
) -> Result<()> {
    let mut out = Publisher::connect(shared, destination, key)?;
    let (mut config, audio_kbps) = {
        let state = shared.inner.lock();
        (
            state.config.clone().ok_or(Fault::Invalid)?,
            state.status.audio_kbps,
        )
    };
    out.headers(size, audio_kbps, &config)?;
    shared.connected();
    let mut base = None;
    let mut last = 0u64;
    while !shared.cancelled() {
        out.poll()?;
        let Some(Packet { ts, data, kind, .. }) = shared.next() else {
            continue;
        };
        // Each RTMP chunk stream has its own timestamps. A delayed AAC
        // packet keeps its sample time even if video has already passed it.
        let ts = ts.saturating_sub(*base.get_or_insert(ts));
        last = last.max(ts);
        let video = matches!(kind, Kind::Video(_));
        match kind {
            Kind::Audio => out.send_tag(5, 8, ts as u32, &[0xaf, 1], &data)?,
            Kind::Video(header) => {
                let key = header.is_some();
                if let Some(header) = header
                    && config != header
                {
                    out.video(ts as u32, true, true, &header)?;
                    config = header;
                }
                out.video(ts as u32, key, false, &data)?;
            }
        }
        shared.sent(std::mem::take(&mut out.sent), video);
    }
    // Between complete messages, end the AVC stream and release its RTMP
    // stream number. One nonblocking attempt only. A stalled or partially
    // written socket is simply closed by Drop.
    let mut end = wire::chunks(6, 9, out.stream, last as u32, &[0x17, 2, 0, 0, 0]);
    let delete = wire::amf(&[
        Text("deleteStream"),
        Number(0.),
        Null,
        Number(out.stream.into()),
    ]);
    end.extend(wire::chunks(3, 20, 0, 0, &delete));
    let _ = out.io.io.write(&end);
    Ok(())
}
