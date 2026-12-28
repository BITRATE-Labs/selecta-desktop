use crate::{
    config::Target,
    transport::Link,
    wire::{
        self,
        Amf::{self, *},
        Event,
    },
};
use std::{
    io::BufReader,
    sync::{
        Arc,
        atomic::AtomicBool,
        mpsc::{self, Receiver, TryRecvError},
    },
    thread::{self, JoinHandle},
    time::Instant,
};
use zeroize::Zeroizing;

#[derive(Debug)]
pub enum Fault {
    Invalid,
    Closed,
    Refused,
}
pub type Result<T> = std::result::Result<T, Fault>;

impl From<std::io::Error> for Fault {
    fn from(_: std::io::Error) -> Self {
        Self::Closed
    }
}

impl Fault {
    pub fn message(self) -> &'static str {
        match self {
            Self::Invalid => "The streaming server sent an unexpected reply.",
            Self::Closed => "Could not reach the streaming server or the connection was lost.",
            Self::Refused => {
                "The streaming server declined the broadcast. Check the selected profile."
            }
        }
    }
}

pub struct Publisher {
    link: Link,
    reader: Option<JoinHandle<()>>,
    replies: Receiver<Result<Event>>,
    stream: u32,
    media: Vec<u8>,
}

impl Drop for Publisher {
    fn drop(&mut self) {
        self.link.close();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

impl Publisher {
    pub fn open(target: &Target, until: Instant, cancel: Arc<AtomicBool>) -> Result<Self> {
        let link = Link::open(target, until, cancel)?;
        let mut read = link.clone();
        read.deadline = None;
        let (tx, replies) = mpsc::sync_channel(32);
        let reader = thread::Builder::new().spawn(move || {
            let mut parser = wire::Reader::new(BufReader::new(read));
            loop {
                match parser.next() {
                    Ok(Event::Ignore) => continue,
                    reply => {
                        let stop = reply.is_err();
                        if tx.try_send(reply).is_err() || stop {
                            return;
                        }
                    }
                }
            }
        })?;
        let mut publisher = Self {
            link,
            reader: Some(reader),
            replies,
            stream: 0,
            media: Vec::new(),
        };
        publisher.start(target, until)?;
        publisher.link.deadline = None;
        Ok(publisher)
    }

    fn start(&mut self, target: &Target, until: Instant) -> Result<()> {
        let connect = [
            ("app", Text(&target.app)),
            ("tcUrl", Text(&target.server)),
            ("type", Text("nonprivate")),
            ("fpad", Boolean(false)),
            ("flashVer", Text("FMLE/3.0 (compatible; Selecta)")),
        ];
        self.link.send(&wire::chunks(
            2,
            1,
            0,
            0,
            &(wire::CHUNK as u32).to_be_bytes(),
        ))?;
        self.command(0, &[Text("connect"), Number(1.), Object(&connect)])?;
        self.expect(until, |e| *e == Event::Connected)?;
        for (name, transaction) in [("releaseStream", 2.), ("FCPublish", 3.)] {
            self.command(
                0,
                &[Text(name), Number(transaction), Null, Text(&target.key)],
            )?;
        }
        self.command(0, &[Text("createStream"), Number(4.), Null])?;
        let Event::Stream(id) = self.expect(until, |e| matches!(e, Event::Stream(_)))? else {
            return Err(Fault::Invalid);
        };
        self.stream = id;
        self.command(
            id,
            &[
                Text("publish"),
                Number(5.),
                Null,
                Text(&target.key),
                Text("live"),
            ],
        )?;
        self.expect(until, |e| *e == Event::Publishing)?;
        Ok(())
    }

    fn command(&self, id: u32, fields: &[Amf<'_>]) -> Result<()> {
        let packet = Zeroizing::new(wire::chunks(3, 20, id, 0, &wire::amf(fields)));
        self.link.send(&packet)
    }

    fn expect(&self, until: Instant, accepted: impl Fn(&Event) -> bool) -> Result<Event> {
        loop {
            let left = until
                .checked_duration_since(Instant::now())
                .ok_or(Fault::Closed)?;
            let event = self
                .replies
                .recv_timeout(left)
                .map_err(|_| Fault::Closed)??;
            if accepted(&event) {
                return Ok(event);
            }
            self.respond(event)?;
        }
    }

    fn respond(&self, event: Event) -> Result<()> {
        let mut pong = [0, 7, 0, 0, 0, 0];
        match event {
            Event::Ping(value) => {
                pong[2..].copy_from_slice(&value);
                self.link.send(&wire::chunks(2, 4, 0, 0, &pong))
            }
            Event::Ack(count) => self
                .link
                .send(&wire::chunks(2, 3, 0, 0, &count.to_be_bytes())),
            _ => Ok(()),
        }
    }

    pub fn poll(&self) -> Result<()> {
        for _ in 0..32 {
            match self.replies.try_recv() {
                Ok(event) => self.respond(event?)?,
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => return Err(Fault::Closed),
            }
        }
        Ok(())
    }

    pub fn write(&mut self, kind: u8, time: u32, body: &[u8]) -> crate::Result<()> {
        // The browser supplies the AAC/AVC prefixes. Preserve every byte,
        // including codec changes, with a single reusable RTMP packet buffer.
        let channel = if kind == 8 { 5 } else { 6 };
        wire::write_chunks(&mut self.media, channel, kind, self.stream, time, &[], body);
        self.link.send(&self.media).map_err(Fault::message)
    }

    pub fn stop(self) -> Result<()> {
        self.command(
            0,
            &[
                Text("deleteStream"),
                Number(0.),
                Null,
                Number(self.stream.into()),
            ],
        )
    }
}
