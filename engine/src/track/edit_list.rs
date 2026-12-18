//! A single normal-rate MP4 audio edit often skips encoder priming.
//! Read just its bounded box headers, leaving complex edits untouched.
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};
#[derive(Clone, Copy)]
struct Region {
    at: u64,
    end: u64,
}
impl Region {
    fn bytes<const N: usize>(&self, f: &mut File, i: u64) -> Option<[u8; N]> {
        let at = self.at.checked_add(i)?;
        if at.checked_add(N as u64)? > self.end {
            return None;
        }
        f.seek(SeekFrom::Start(at)).ok()?;
        let mut b = [0; N];
        f.read_exact(&mut b).ok()?;
        Some(b)
    }
    fn word(&self, f: &mut File, i: u64) -> Option<u32> {
        Some(u32::from_be_bytes(self.bytes(f, i)?))
    }
    fn child(&self, f: &mut File, kind: &[u8; 4], mut skip: usize) -> Option<Region> {
        let mut b = *self;
        for _ in 0..4096 {
            let typ = b.bytes::<4>(f, 4)?;
            let (hdr, length) = match b.word(f, 0)? {
                0 => (8, b.end - b.at),
                1 => (16, u64::from_be_bytes(b.bytes(f, 8)?)),
                n => (8, n as u64),
            };
            let end = b.at.checked_add(length)?;
            if length < hdr || end > b.end {
                return None;
            }
            if &typ == kind {
                if skip == 0 {
                    return Some(Self {
                        at: b.at + hdr,
                        end,
                    });
                }
                skip -= 1;
            }
            b.at = end;
        }
        None
    }
    fn timescale(&self, f: &mut File) -> Option<u32> {
        let pos = match self.bytes::<1>(f, 0)?[0] {
            0 => 12,
            1 => 20,
            _ => return None,
        };
        self.word(f, pos).filter(|&v| v != 0)
    }
}
pub(super) fn range(path: &Path, rate: u32, n: usize) -> Option<std::ops::Range<usize>> {
    let f = &mut File::open(path).ok()?;
    let root = Region {
        at: 0,
        end: f.metadata().ok()?.len(),
    };
    let movie = root.child(f, b"moov", 0)?;
    let clock = movie.child(f, b"mvhd", 0)?.timescale(f)?;
    for i in 0..64 {
        let tr = movie.child(f, b"trak", i)?;
        let media = tr.child(f, b"mdia", 0)?;
        if media.child(f, b"hdlr", 0)?.bytes::<4>(f, 8)? != *b"soun" {
            continue;
        }
        let units = media.child(f, b"mdhd", 0)?.timescale(f)?;
        let edit = tr.child(f, b"edts", 0)?.child(f, b"elst", 0)?;
        if edit.word(f, 4)? != 1 {
            return None;
        }
        let (dur, start, rate_at) = match edit.bytes::<1>(f, 0)?[0] {
            0 => (edit.word(f, 8)? as u64, edit.word(f, 12)? as i32 as i64, 16),
            1 => (
                u64::from_be_bytes(edit.bytes(f, 8)?),
                i64::from_be_bytes(edit.bytes(f, 16)?),
                24,
            ),
            _ => return None,
        };
        if start < 0 || dur == 0 || edit.word(f, rate_at)? != 65536 {
            return None;
        }
        let first = (start as f64 * rate as f64 / units as f64).round() as usize;
        let len = (dur as f64 * rate as f64 / clock as f64).round() as usize;
        if first >= n || len == 0 {
            return None;
        }
        return Some(first..first.saturating_add(len).min(n));
    }
    None
}
