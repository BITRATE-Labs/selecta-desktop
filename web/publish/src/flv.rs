//! Accept only the narrow FLV subset written by web/src/encode-flv.ts.
//! A WebSocket message can contain many tags, or part of just one tag.
use crate::Result;

const HEADER: &[u8] = b"FLV\x01\x05\x00\x00\x00\x09\x00\x00\x00\x00";
const MAX_TAG: usize = 4 * 1024 * 1024;
const INVALID: &str = "Expected an H.264 and stereo AAC broadcast.";

#[derive(Default)]
pub struct Flv {
    pending: Vec<u8>,
    header: bool,
    streams: Tracks,
    live: bool,
}

#[derive(Default)]
struct Tracks {
    audio_config: bool,
    video_config: bool,
    audio: bool,
    keyframe: bool,
    last: u32,
}

impl Tracks {
    fn accept(&mut self, kind: u8, time: u32, body: &[u8]) -> Result<()> {
        if time < self.last {
            return Err(INVALID);
        }
        self.last = time;
        match (kind, body) {
            (8, [0xaf, 0, 0x11, flags, ..]) if flags & 0xf8 == 0x90 => self.audio_config = true,
            (8, [0xaf, 1, _, ..]) if self.audio_config => self.audio = true,
            (9, [0x17, 0, 0, 0, 0, 1, ..]) if body.len() >= 12 => {
                self.video_config = true;
                self.keyframe = false;
            }
            (9, [0x17, 1, 0, 0, 0, _, ..]) if self.video_config => self.keyframe = true,
            (9, [0x27, 1, 0, 0, 0, _, ..]) if self.keyframe => {}
            _ => return Err(INVALID),
        }
        Ok(())
    }
}

impl Flv {
    pub fn feed(
        &mut self,
        bytes: &[u8],
        mut emit: impl FnMut(u8, u32, &[u8]) -> Result<()>,
    ) -> Result<bool> {
        if bytes.is_empty() {
            return Err(INVALID);
        }
        // Most messages already hold complete tags. Only buffer fragmented input.
        let buffered = !self.pending.is_empty();
        let mut tail = if buffered {
            self.pending.extend_from_slice(bytes);
            self.pending.as_slice()
        } else {
            bytes
        };
        if !self.header && tail.len() >= HEADER.len() {
            tail = tail.strip_prefix(HEADER).ok_or(INVALID)?;
            self.header = true;
        }
        while self.header && tail.len() >= 11 {
            let Some(tag) = Tag::parse(tail)? else { break };
            self.streams.accept(tag.kind, tag.time, tag.body)?;
            emit(tag.kind, tag.time, tag.body)?;
            tail = &tail[tag.body.len() + 15..];
        }
        if buffered {
            self.pending.drain(..self.pending.len() - tail.len());
        } else {
            self.pending
                .extend_from_slice(&bytes[bytes.len() - tail.len()..]);
        }
        let started = !self.live && self.streams.keyframe && self.streams.audio;
        self.live |= started;
        Ok(started)
    }

    pub fn complete(&self) -> bool {
        self.pending.is_empty()
    }
}

struct Tag<'a> {
    kind: u8,
    time: u32,
    body: &'a [u8],
}

impl<'a> Tag<'a> {
    fn parse(bytes: &'a [u8]) -> Result<Option<Self>> {
        let size = u32::from_be_bytes([0, bytes[1], bytes[2], bytes[3]]) as usize;
        if !matches!(bytes[0], 8 | 9) || size > MAX_TAG || bytes[8..11] != [0, 0, 0] {
            return Err(INVALID);
        }
        if bytes.len() < size + 15 {
            return Ok(None);
        }
        if bytes[11 + size..15 + size] != (11 + size as u32).to_be_bytes() {
            return Err(INVALID);
        }
        Ok(Some(Self {
            kind: bytes[0],
            time: u32::from_be_bytes([bytes[7], bytes[4], bytes[5], bytes[6]]),
            body: &bytes[11..11 + size],
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag(kind: u8, time: u32, body: &[u8]) -> Vec<u8> {
        let [ext, a, b, c] = time.to_be_bytes();
        let mut bytes = vec![kind, 0, 0, body.len() as u8, a, b, c, ext, 0, 0, 0];
        bytes.extend(body);
        bytes.extend((bytes.len() as u32).to_be_bytes());
        bytes
    }

    #[test]
    fn fragmentation_preserves_headers_media_and_extended_timestamps() {
        let tags = [
            tag(9, 0, &[0x17, 0, 0, 0, 0, 1, 77, 0, 31, 255, 225, 0]),
            tag(8, 0, &[0xaf, 0, 0x11, 0x90]),
            tag(9, 0, &[0x17, 1, 0, 0, 0, 0, 0, 0, 1, 0x65]),
            tag(8, 0x1010203, &[0xaf, 1, 42]),
        ];
        let bytes = [HEADER, &tags.concat()].concat();
        for width in 1..=bytes.len() {
            let mut parser = Flv::default();
            let mut seen = Vec::new();
            let mut started = 0;
            for part in bytes.chunks(width) {
                let live = parser
                    .feed(part, |k, t, b| {
                        seen.push(tag(k, t, b));
                        Ok(())
                    })
                    .unwrap();
                started += usize::from(live);
            }
            assert_eq!(seen, tags);
            assert_eq!(started, 1);
            assert!(parser.complete());
        }
    }

    #[test]
    fn rejects_script_tags_declared_oversize_bad_trailer_and_unconfigured_media() {
        let mut trailer = tag(8, 0, &[0xaf, 0, 0x11, 0x90]);
        *trailer.last_mut().unwrap() = 0;
        for invalid in [
            tag(18, 0, &[0]),
            vec![8, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0],
            trailer,
            tag(8, 0, &[0xaf, 1, 9]),
            tag(9, 0, &[0x27, 1, 0, 0, 0, 9]),
        ] {
            let mut parser = Flv::default();
            let bytes = [HEADER, &invalid].concat();
            assert!(parser.feed(&bytes, |_, _, _| panic!()).is_err());
        }
    }
}
