//! Look up the final Matroska BlockGroup's positive DiscardPadding.
//! Symphonia 0.5.5 reports the Opus header but not the final trim.
//! Read element headers only. Never look for magic bytes inside packets.
use super::*;
use std::io::{BufReader, SeekFrom};
type Input = BufReader<File>;

fn vint(f: &mut Input, id: bool) -> Option<(u64, usize)> {
    let mut byte = [0u8; 1];
    f.read_exact(&mut byte).ok()?;
    let width = byte[0].leading_zeros() as usize + 1;
    if width > if id { 4 } else { 8 } {
        return None;
    }
    let mut bytes = [0u8; 8];
    bytes[8 - width] = if id {
        byte[0]
    } else {
        byte[0] ^ (0x80 >> (width - 1))
    };
    f.read_exact(&mut bytes[9 - width..]).ok()?;
    Some((u64::from_be_bytes(bytes), width))
}
#[derive(Clone, Copy)]
struct Region {
    start: u64,
    end: u64,
}
impl Region {
    fn child(&mut self, f: &mut Input) -> Option<(u64, Self)> {
        f.seek(SeekFrom::Start(self.start)).ok()?;
        let (kind, a) = vint(f, true)?;
        let (length, b) = vint(f, false)?;
        let start = self.start.checked_add((a + b) as u64)?;
        let end = if length == (1u64 << (b * 7)) - 1 {
            if kind != 0x18538067 {
                return None;
            }
            self.end
        } else {
            start.checked_add(length)?
        };
        if start > end || end > self.end {
            return None;
        }
        self.start = end;
        Some((kind, Self { start, end }))
    }
    fn block_track(self, f: &mut Input) -> Option<u64> {
        let (who, n) = vint(f, false)?;
        (self.end - self.start >= (n + 3) as u64).then_some(who)
    }
    fn group(mut self, f: &mut Input) -> Option<(u64, u64)> {
        let mut who = None;
        let mut nanos = 0;
        for _ in 0..128 {
            if self.start == self.end {
                return Some((who?, nanos));
            }
            let (kind, el) = self.child(f)?;
            match kind {
                0xa1 => who = el.block_track(f),
                0x75a2 => {
                    let n = (el.end - el.start) as usize;
                    if !(1..=8).contains(&n) {
                        return None;
                    }
                    let mut v = [0; 8];
                    f.read_exact(&mut v[8 - n..]).ok()?;
                    if v[8 - n] & 0x80 == 0 {
                        nanos = u64::from_be_bytes(v)
                    }
                }
                _ => {}
            }
        }
        None
    }
}

pub(super) fn tail(path: &Path, track: u32) -> Option<usize> {
    if !matches!(
        path.extension()?.to_str()?.to_ascii_lowercase().as_str(),
        "webm" | "mka" | "mkv"
    ) {
        return None;
    }
    let mut f = BufReader::with_capacity(4096, File::open(path).ok()?);
    let mut top = Region {
        start: 0,
        end: f.get_ref().metadata().ok()?.len(),
    };
    if top.child(&mut f)?.0 != 0x1a45dfa3 {
        return None;
    }
    let (kind, mut segment) = top.child(&mut f)?;
    if kind != 0x18538067 {
        return None;
    }
    let mut clusters = std::collections::VecDeque::new();
    for _ in 0..65536 {
        if segment.start == segment.end {
            break;
        }
        let (kind, child) = segment.child(&mut f)?;
        if kind == 0x1f43b675 {
            if clusters.len() == 8 {
                clusters.pop_front();
            }
            clusters.push_back(child);
        }
    }
    if segment.start != segment.end {
        return None;
    }
    for mut cluster in clusters.into_iter().rev() {
        let mut last = None;
        for _ in 0..65536 {
            if cluster.start == cluster.end {
                break;
            }
            let (kind, block) = cluster.child(&mut f)?;
            let (id, nanos) = match kind {
                0xa3 => (block.block_track(&mut f)?, 0),
                0xa0 => block.group(&mut f)?,
                _ => continue,
            };
            if id == u64::from(track) {
                last = Some(nanos)
            }
        }
        if cluster.start != cluster.end {
            return None;
        }
        if let Some(n) = last {
            return (n <= 120_000_000)
                .then(|| ((n * RATE as u64 + 500_000_000) / 1_000_000_000) as usize);
        }
    }
    None
}
