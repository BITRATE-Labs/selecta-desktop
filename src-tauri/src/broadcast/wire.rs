//! Publish-only RTMP framing. Peer replies are interpreted here and never
//! copied into errors, status, or logs.
use super::rtmp::{Fault, Result};
use std::{collections::HashMap, io::Read};
use zeroize::Zeroizing;

pub(super) const CHUNK: usize = 4096;

pub(super) enum Amf<'a> {
    Number(f64),
    Text(&'a str),
    Boolean(bool),
    Null,
    Object(&'a [(&'a str, Amf<'a>)]),
}
fn string(out: &mut Vec<u8>, s: &str) {
    out.extend((s.len() as u16).to_be_bytes());
    out.extend(s.as_bytes());
}
impl Amf<'_> {
    fn append(&self, out: &mut Vec<u8>) {
        match self {
            Self::Number(n) => {
                out.push(0);
                out.extend(n.to_be_bytes());
            }
            Self::Boolean(b) => out.extend([1, u8::from(*b)]),
            Self::Text(s) => {
                out.push(2);
                string(out, s);
            }
            Self::Null => out.push(5),
            Self::Object(fields) => {
                out.push(3);
                for (name, item) in *fields {
                    string(out, name);
                    item.append(out);
                }
                out.extend([0, 0, 9]);
            }
        }
    }
}
pub(super) fn amf(items: &[Amf<'_>]) -> Zeroizing<Vec<u8>> {
    // Reserve enough for the longest allowed key before writing it.
    let mut out = Zeroizing::new(Vec::with_capacity(2304));
    for item in items {
        item.append(&mut out);
    }
    out
}

// Use a full header for each new message. Continuations repeat the extended
// timestamp too, including the first one at 4 h 39 min.
pub(super) fn chunks(csid: u8, kind: u8, stream: u32, ts: u32, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    write_chunks(&mut out, csid, kind, stream, ts, &[], body);
    out
}

/// A media tag has a short fixed prefix and a potentially large payload.
/// Write both directly into the outgoing chunks without joining them first.
pub(super) fn write_chunks(
    out: &mut Vec<u8>,
    csid: u8,
    kind: u8,
    stream: u32,
    ts: u32,
    prefix: &[u8],
    body: &[u8],
) {
    assert!(prefix.len() <= CHUNK);
    let len = prefix.len() + body.len();
    out.clear();
    out.reserve(len + len / CHUNK * 5 + 16);
    out.push(csid);
    out.extend_from_slice(&ts.min(0xff_ffff).to_be_bytes()[1..]);
    out.extend_from_slice(&(len as u32).to_be_bytes()[1..]);
    out.push(kind);
    out.extend_from_slice(&stream.to_le_bytes());
    if len == 0 {
        return;
    }
    let extended = ts >= 0xff_ffff;
    if extended {
        out.extend_from_slice(&ts.to_be_bytes());
    }
    let first = body.len().min(CHUNK - prefix.len());
    out.extend_from_slice(prefix);
    out.extend_from_slice(&body[..first]);
    for part in body[first..].chunks(CHUNK) {
        out.push(0xc0 | csid);
        if extended {
            out.extend_from_slice(&ts.to_be_bytes());
        }
        out.extend_from_slice(part);
    }
}

#[derive(Debug, PartialEq)]
pub(super) enum Event {
    Connected,
    Stream(u32),
    Publishing,
    Ping([u8; 4]),
    Ack(u32),
    Ignore,
}

struct Fields<'a>(&'a [u8]);
impl<'a> Fields<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (data, rest) = self.0.split_at_checked(n).ok_or(Fault::Invalid)?;
        self.0 = rest;
        Ok(data)
    }
    fn bytes<const N: usize>(&mut self) -> Result<[u8; N]> {
        self.take(N)?.try_into().map_err(|_| Fault::Invalid)
    }
    fn text(&mut self) -> Result<&'a [u8]> {
        let count = u16::from_be_bytes(self.bytes()?);
        self.take(count.into())
    }
    fn number(&mut self) -> Result<f64> {
        if self.bytes()? != [0] {
            return Err(Fault::Invalid);
        }
        Ok(f64::from_be_bytes(self.bytes()?))
    }
    fn value(&mut self, depth: usize) -> Result<Option<&'a [u8]>> {
        if depth > 8 {
            return Err(Fault::Invalid);
        }
        let [kind] = self.bytes()?;
        match kind {
            3 | 8 => return self.object(depth, kind == 8),
            10 => {
                let len = u32::from_be_bytes(self.bytes()?);
                for _ in 0..len {
                    self.value(depth + 1)?;
                }
            }
            _ => self.skip_scalar(kind)?,
        }
        Ok(None)
    }

    fn skip_scalar(&mut self, kind: u8) -> Result<()> {
        let len = match kind {
            0 => 8,
            1 => 1,
            2 => usize::from(u16::from_be_bytes(self.bytes()?)),
            5 | 6 => 0,
            11 => 10,
            12 => u32::from_be_bytes(self.bytes()?) as usize,
            _ => return Err(Fault::Invalid),
        };
        self.take(len)?;
        Ok(())
    }

    // Only the code property of a status object is significant. In
    // particular a description echoing the client name is never an answer.
    fn object(&mut self, depth: usize, associative: bool) -> Result<Option<&'a [u8]>> {
        let mut code = None;
        if associative {
            self.take(4)?;
        }
        while !self.0.starts_with(&[0, 0, 9]) {
            let name = self.text()?;
            if name == b"code" && self.0.starts_with(&[2]) {
                self.take(1)?;
                code = Some(self.text()?);
            } else {
                self.value(depth + 1)?;
            }
        }
        self.take(3)?;
        Ok(code)
    }

    fn created_stream(&mut self) -> Result<Event> {
        self.value(0)?;
        let stream = self.number()?;
        if !(1. ..=u32::MAX as f64).contains(&stream) || stream.fract() != 0. {
            return Err(Fault::Invalid);
        }
        Ok(Event::Stream(stream as u32))
    }

    fn publish_status(&mut self) -> Result<Event> {
        self.value(0)?;
        match self.value(0)? {
            Some(b"NetStream.Publish.Start") => Ok(Event::Publishing),
            Some(
                b"NetStream.Publish.BadName"
                | b"NetStream.Publish.Denied"
                | b"NetStream.Publish.Failed"
                | b"NetConnection.Connect.Rejected"
                | b"NetStream.Failed",
            ) => Err(Fault::Refused),
            Some(b"NetStream.Unpublish.Success" | b"NetConnection.Connect.Closed") => {
                Err(Fault::Closed)
            }
            _ => Ok(Event::Ignore),
        }
    }
}
fn command(bytes: &[u8]) -> Result<Event> {
    let mut fields = Fields(bytes);
    if fields.bytes()? != [2] {
        return Err(Fault::Invalid);
    }
    let name = fields.text()?;
    if !matches!(name, b"_result" | b"_error" | b"onStatus") {
        return Ok(Event::Ignore);
    }
    let transaction = fields.number()?;
    match name {
        // releaseStream and FCPublish are optional.
        b"_error" if transaction == 2. || transaction == 3. => Ok(Event::Ignore),
        b"_error" => Err(Fault::Refused),
        b"_result" if transaction == 1. => Ok(Event::Connected),
        b"_result" if transaction == 4. => fields.created_stream(),
        b"onStatus" => fields.publish_status(),
        _ => Ok(Event::Ignore),
    }
}

#[derive(Default)]
struct Head {
    len: usize,
    kind: u8,
    body: Vec<u8>,
    long: bool,
}
pub(super) struct Reader<R> {
    io: R,
    chunk: usize,
    heads: HashMap<u32, Head>,
    received: u64,
    acknowledged: u64,
    window: u32,
    /// The time of the last whole timestamp, for the tests' receiver.
    #[cfg(test)]
    pub at: u32,
}
impl<R: Read> Reader<R> {
    pub fn new(io: R) -> Self {
        Self {
            io,
            chunk: 128,
            heads: HashMap::new(),
            received: 0,
            acknowledged: 0,
            window: 0,
            #[cfg(test)]
            at: 0,
        }
    }
    fn take<const N: usize>(&mut self) -> Result<[u8; N]> {
        let mut bytes = [0; N];
        self.io.read_exact(&mut bytes)?;
        self.received += N as u64;
        Ok(bytes)
    }
    fn chunk_header(&mut self) -> Result<(u32, Head, u8)> {
        let [first] = self.take()?;
        let fmt = first >> 6;
        let csid = match first & 63 {
            0 => 64 + u32::from(self.take::<1>()?[0]),
            1 => 64 + u32::from(u16::from_le_bytes(self.take()?)),
            id => id.into(),
        };
        let head = match self.heads.remove(&csid) {
            Some(h) if fmt == 3 || h.body.is_empty() => h,
            None if fmt == 0 && self.heads.len() < 16 => Head::default(),
            _ => return Err(Fault::Invalid),
        };
        Ok((csid, head, fmt))
    }

    fn update_header(&mut self, head: &mut Head, fmt: u8) -> Result<()> {
        if fmt < 3 {
            let [a, b, c] = self.take()?;
            head.long = [a, b, c] == [255; 3];
            #[cfg(test)]
            {
                self.at = u32::from_be_bytes([0, a, b, c]);
            }
        }
        if fmt < 2 {
            let [a, b, c, kind] = self.take()?;
            head.len = u32::from_be_bytes([0, a, b, c]) as usize;
            head.kind = kind;
        }
        if fmt == 0 {
            self.take::<4>()?;
        }
        if head.long {
            self.take::<4>()?;
        }
        if head.len > 64 * 1024 {
            return Err(Fault::Invalid);
        }
        Ok(())
    }

    fn read_chunk(&mut self) -> Result<Option<(u8, Vec<u8>)>> {
        let (csid, mut head, fmt) = self.chunk_header()?;
        self.update_header(&mut head, fmt)?;
        let from = head.body.len();
        head.body.resize(head.len.min(from + self.chunk), 0);
        self.io.read_exact(&mut head.body[from..])?;
        self.received += (head.body.len() - from) as u64;
        let done =
            (head.body.len() == head.len).then(|| (head.kind, std::mem::take(&mut head.body)));
        self.heads.insert(csid, head);
        Ok(done)
    }

    pub(super) fn message(&mut self) -> Result<(u8, Vec<u8>)> {
        loop {
            let Some((kind, bytes)) = self.read_chunk()? else {
                continue;
            };
            match kind {
                1 => {
                    let size = u32::from_be_bytes(bytes.try_into().map_err(|_| Fault::Invalid)?);
                    if !(1..=0x7fff_ffff).contains(&size) {
                        return Err(Fault::Invalid);
                    }
                    self.chunk = size as usize;
                }
                2 => {
                    let aborted = u32::from_be_bytes(bytes.try_into().map_err(|_| Fault::Invalid)?);
                    self.heads.remove(&aborted);
                }
                _ => return Ok((kind, bytes)),
            }
        }
    }
    pub fn next(&mut self) -> Result<Event> {
        if self.window != 0 && self.received - self.acknowledged >= u64::from(self.window) {
            self.acknowledged = self.received;
            return Ok(Event::Ack(self.received as u32));
        }
        let (kind, bytes) = self.message()?;
        match kind {
            4 if bytes.starts_with(&[0, 6]) => Ok(Event::Ping(
                bytes[2..].try_into().map_err(|_| Fault::Invalid)?,
            )),
            5 => {
                self.window = u32::from_be_bytes(bytes.try_into().map_err(|_| Fault::Invalid)?);
                Ok(Event::Ignore)
            }
            17 if bytes.starts_with(&[0]) => command(&bytes[1..]),
            20 => command(&bytes),
            _ => Ok(Event::Ignore),
        }
    }
}
