//! A FORM may carry labels, artwork or markers after SSND. Use COMM for the
//! exact frame count and seek past sample data when looking for metadata.
use super::*;
use anyhow::Context;
use std::io::{Cursor, SeekFrom};
use symphonia::core::meta::{MetadataReader, MetadataRevision};
use symphonia_metadata::id3v2::Id3v2Reader;
pub(super) fn id3_picture_tag(buf: Vec<u8>) -> Option<MetadataRevision> {
    let mut input = MediaSourceStream::new(Box::new(Cursor::new(buf)), Default::default());
    Id3v2Reader::new(&MetadataOptions::default())
        .read_all(&mut input)
        .ok()
}
#[derive(Default)]
pub(super) struct Form {
    pub frames: Option<u64>,
    pub name: Option<String>,
    pub author: Option<String>,
    pub id3: Option<MetadataRevision>,
    pub beatport: Option<String>,
}
impl Form {
    pub fn read(path: &Path, read_tags: bool) -> Result<Self> {
        let mut form = Self::default();
        let ext = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        if !matches!(ext.as_str(), "aiff" | "aif" | "aifc") {
            return Ok(form);
        }
        let mut file = File::open(path)?;
        let mut start = [0; 12];
        file.read_exact(&mut start)?;
        if &start[..4] != b"FORM" || !matches!(&start[8..], b"AIFF" | b"AIFC") {
            return Ok(form);
        }
        let size = file
            .metadata()?
            .len()
            .min(8 + u64::from(u32::from_be_bytes(start[4..8].try_into()?)));
        let mut pos = 12;
        let mut sound = None;
        let mut frame_bytes = None;
        while pos + 8 <= size {
            file.seek(SeekFrom::Start(pos))?;
            let mut header = [0; 8];
            file.read_exact(&mut header)?;
            let len = u64::from(u32::from_be_bytes(header[4..].try_into()?));
            let end = pos + 8 + len;
            if end > size {
                break;
            }
            match &header[..4] {
                b"COMM" if len >= 18 => {
                    let mut comm = [0; 22];
                    file.read_exact(&mut comm[..len.min(22) as usize])?;
                    let channels = u16::from_be_bytes(comm[..2].try_into()?);
                    let bits = u16::from_be_bytes(comm[6..8].try_into()?);
                    let frames = u32::from_be_bytes(comm[2..6].try_into()?);
                    ensure!(frames > 0, "Empty AIFF");
                    form.frames = Some(u64::from(frames));
                    if &start[8..] == b"AIFF"
                        || matches!(
                            &comm[18..],
                            b"NONE" | b"sowt" | b"twos" | b"fl32" | b"FL32" | b"fl64" | b"FL64"
                        )
                    {
                        frame_bytes = Some(u64::from(bits.div_ceil(8)) * u64::from(channels))
                    }
                }
                b"SSND" if len >= 8 => {
                    let mut offset = [0; 4];
                    file.read_exact(&mut offset)?;
                    let offset = u64::from(u32::from_be_bytes(offset));
                    ensure!(offset <= len - 8, "Invalid AIFF sample offset");
                    sound = Some(len - 8 - offset);
                }
                kind @ (b"AUTH" | b"NAME") if read_tags && len <= 16384 => {
                    let mut buf = vec![0; len as usize];
                    file.read_exact(&mut buf)?;
                    let text = String::from_utf8_lossy(&buf)
                        .trim_matches('\0')
                        .trim()
                        .to_owned();
                    if !text.is_empty() {
                        if kind == b"NAME" {
                            form.name = Some(text)
                        } else {
                            form.author = Some(text)
                        }
                    }
                }
                b"ID3 " | b"id3 " if read_tags && len <= 16 * 1024 * 1024 => {
                    let mut buf = vec![0; len as usize];
                    file.read_exact(&mut buf)?;
                    form.beatport = ufid::number(Cursor::new(&buf));
                    form.id3 = id3_picture_tag(buf);
                }
                _ => (),
            }
            pos = end + (len & 1);
        }
        let frames = form.frames.context("Missing AIFF common chunk")?;
        let sound = sound.context("Missing or truncated AIFF sound data")?;
        if let Some(block) = frame_bytes {
            ensure!(
                block > 0 && frames * block <= sound,
                "AIFF sample data ends before the declared length"
            )
        }
        Ok(form)
    }
}
