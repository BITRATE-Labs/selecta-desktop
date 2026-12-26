//! ID3v2.3/v2.4 GEOB in MP3 or RIFF/AIFF chunks, native FLAC comments and
//! MP4 free-form items.
//! Seek over audio and art rather than scanning the entire track for strings.
use super::{Context, Path, Result, base64, be32, ensure, take};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
};

const LIMIT: usize = 16 * 1024 * 1024;
const MIME: &[u8] = b"application/octet-stream\0\0";

#[derive(Default)]
pub(super) struct Tags {
    pub modern: Option<Vec<u8>>,
    pub older: Option<Vec<u8>>,
    pub grid: Option<Vec<u8>>,
    pub damaged: bool,
}

impl Tags {
    /// FLAC and MP4 wrap the same object in base64. An unreadable one must
    /// not take the others with it.
    fn text(&mut self, raw: &[u8], name: &[u8]) {
        let read = base64(raw, false).and_then(|data| self.object(&data, Some(name)));
        self.damaged |= read.is_err();
    }

    fn object(&mut self, bytes: &[u8], expected: Option<&[u8]>) -> Result<()> {
        let Some(data) = bytes.strip_prefix(MIME) else {
            return Ok(());
        };
        let n = data
            .iter()
            .take(64)
            .position(|b| *b == 0)
            .context("Invalid GEOB description")?;
        let (name, body) = data.split_at(n);
        if expected.is_some_and(|n| n != name) {
            return Ok(());
        }
        let target = match name {
            b"Serato Markers2" => &mut self.modern,
            b"Serato Markers_" => &mut self.older,
            b"Serato BeatGrid" => &mut self.grid,
            _ => return Ok(()),
        };
        ensure!(body.len() <= 2 * 1024 * 1024, "Oversized marker data");
        target.get_or_insert_with(|| body[1..].to_vec());
        Ok(())
    }
}

fn synchsafe(size: &[u8]) -> Result<usize> {
    ensure!(
        size.len() == 4 && size.iter().all(|n| *n < 128),
        "Invalid ID3 frame size"
    );
    Ok(size.iter().fold(0usize, |a, &b| (a << 7) + usize::from(b)))
}

fn block(file: &mut File, n: usize) -> Result<Vec<u8>> {
    ensure!(n <= LIMIT, "Oversized metadata");
    let mut data = vec![0; n];
    file.read_exact(&mut data)?;
    Ok(data)
}

fn id3(file: &mut File, available: u64, tags: &mut Tags) -> Result<()> {
    ensure!(available >= 10, "Incomplete ID3 header");
    let mut header = [0; 10];
    file.read_exact(&mut header)?;
    if &header[..3] != b"ID3" || !matches!(header[3], 3 | 4) {
        return Ok(());
    }
    // Do not guess offsets in unsynchronized, extended or encrypted data.
    ensure!(header[5] & 0xc0 == 0, "Unsupported ID3 flags");
    let len = synchsafe(&header[6..10])?;
    ensure!(
        len as u64 <= available - 10,
        "ID3 data extends beyond its enclosing audio chunk"
    );
    let bytes = block(file, len)?;
    let mut data = bytes.as_slice();
    let mut frames = 0usize;
    while data.first().is_some_and(|v| *v != 0) {
        frames += 1;
        ensure!(frames <= 8192, "Too many ID3 frames");
        let head = take(&mut data, 10)?;
        let size = if header[3] == 4 {
            synchsafe(&head[4..8])?
        } else {
            be32(&head[4..8])? as usize
        };
        let frame = take(&mut data, size)?;
        if &head[..4] == b"GEOB" && head[9] == 0 && matches!(frame.first(), Some(0 | 3)) {
            tags.object(&frame[1..], None)?;
        }
    }
    Ok(())
}

fn chunked(file: &mut File, len: u64, wave: bool, tags: &mut Tags) -> Result<()> {
    let mut head = [0; 12];
    file.read_exact(&mut head)?;
    let value = |bytes: [u8; 4]| {
        u64::from(if wave {
            u32::from_le_bytes(bytes)
        } else {
            u32::from_be_bytes(bytes)
        })
    };
    let end = 8 + value(head[4..8].try_into()?);
    ensure!(end <= len, "Invalid chunk file length");
    let mut pos = 12;
    for _ in 0..4096 {
        if pos + 8 > end {
            break;
        }
        file.seek(SeekFrom::Start(pos))?;
        file.read_exact(&mut head[..8])?;
        let size = value(head[4..8].try_into()?);
        ensure!(pos + 8 + size <= end, "Invalid audio chunk length");
        if head[..4].eq_ignore_ascii_case(b"id3 ") {
            id3(file, size, tags)?;
        }
        pos += 8 + size + (size % 2);
    }
    Ok(())
}

fn comments(mut data: &[u8], tags: &mut Tags) -> Result<()> {
    fn length(data: &mut &[u8]) -> Result<usize> {
        Ok(u32::from_le_bytes(take(data, 4)?.try_into()?) as usize)
    }
    let vendor = length(&mut data)?;
    take(&mut data, vendor)?;
    let count = length(&mut data)?;
    ensure!(count <= 65_536, "Too many Vorbis comments");
    for _ in 0..count {
        let size = length(&mut data)?;
        let field = take(&mut data, size)?;
        let Some(split) = field.iter().position(|b| *b == b'=') else {
            continue;
        };
        let label = &field[..split];
        let expected: &[u8] = if label.eq_ignore_ascii_case(b"SERATO_MARKERS_V2") {
            b"Serato Markers2"
        } else if label.eq_ignore_ascii_case(b"SERATO_BEATGRID") {
            b"Serato BeatGrid"
        } else {
            continue;
        };
        tags.text(&field[split + 1..], expected);
    }
    Ok(())
}

fn flac(file: &mut File, len: u64, tags: &mut Tags) -> Result<()> {
    file.seek(SeekFrom::Start(4))?;
    let mut pos = 4;
    for _ in 0..512 {
        let mut head = [0; 4];
        file.read_exact(&mut head)?;
        let size = u32::from_be_bytes(head) & 0x00ff_ffff;
        pos += 4 + u64::from(size);
        ensure!(pos <= len, "Invalid FLAC metadata size");
        if head[0] & 127 == 4 {
            comments(&block(file, size as usize)?, tags)?;
        }
        if head[0] & 128 != 0 {
            break;
        }
        file.seek(SeekFrom::Start(pos))?;
    }
    Ok(())
}

type Body = std::ops::Range<u64>;

/// The body of the first MP4 box with this name.
fn child(file: &mut File, within: Body, name: &[u8; 4]) -> Result<Option<Body>> {
    let mut pos = within.start;
    for _ in 0..4096 {
        if pos + 8 > within.end {
            break;
        }
        file.seek(SeekFrom::Start(pos))?;
        let mut head = [0; 16];
        file.read_exact(&mut head[..8])?;
        let mut start = pos + 8;
        let size = match be32(&head[..4])? {
            0 => within.end - pos,
            1 => {
                file.read_exact(&mut head[8..])?;
                start += 8;
                u64::from_be_bytes(head[8..].try_into()?)
            }
            n => n.into(),
        };
        let end = pos.checked_add(size).filter(|end| *end <= within.end);
        let end = end.filter(|end| *end >= start).context("Invalid MP4 box")?;
        if &head[4..8] == name {
            return Ok(Some(start..end));
        }
        pos = end;
    }
    Ok(None)
}

fn mp4(file: &mut File, len: u64, tags: &mut Tags) -> Result<()> {
    let mut at = 0..len;
    for name in [b"moov", b"udta", b"meta", b"ilst"] {
        let Some(mut body) = child(file, at, name)? else {
            return Ok(());
        };
        if name == b"meta" {
            // A version number comes first, except in QuickTime files.
            file.seek(SeekFrom::Start(body.start))?;
            let mut head = [0; 8];
            file.read_exact(&mut head)?;
            if &head[4..] != b"hdlr" {
                body.start += 4;
            }
        }
        at = body;
    }
    for _ in 0..4096 {
        let Some(item) = child(file, at.clone(), b"----")? else {
            break;
        };
        at.start = item.end;
        let mut part = |name, skip: usize| -> Result<Vec<u8>> {
            let body = child(file, item.clone(), name)?.context("Incomplete MP4 item")?;
            file.seek(SeekFrom::Start(body.start))?;
            let data = block(file, usize::try_from(body.end - body.start)?)?;
            Ok(data.get(skip..).unwrap_or_default().to_vec())
        };
        if part(b"mean", 4)? != b"com.serato.dj" {
            continue;
        }
        let expected: &[u8] = match part(b"name", 4)?.as_slice() {
            b"markersv2" => b"Serato Markers2",
            b"markers" => b"Serato Markers_",
            b"beatgrid" => b"Serato BeatGrid",
            _ => continue,
        };
        tags.text(&part(b"data", 8)?, expected);
    }
    Ok(())
}

pub(super) fn read(path: &Path) -> Result<Tags> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let mut head = [0; 12];
    file.read_exact(&mut head)?;
    file.rewind()?;
    let mut tags = Tags::default();
    if &head[..3] == b"ID3" {
        id3(&mut file, len, &mut tags)?;
    } else if &head[..4] == b"RIFF" && &head[8..] == b"WAVE" {
        chunked(&mut file, len, true, &mut tags)?;
    } else if &head[..4] == b"FORM" && matches!(&head[8..], b"AIFF" | b"AIFC") {
        chunked(&mut file, len, false, &mut tags)?;
    } else if &head[..4] == b"fLaC" {
        flac(&mut file, len, &mut tags)?;
    } else if &head[4..8] == b"ftyp" {
        mp4(&mut file, len, &mut tags)?;
    }
    Ok(tags)
}
