//! Beatport writes a track's number as `track-1234567` in the ID3 tag's UFID
//! frame. The tag reader drops that frame. Its owner text varies too much to
//! mean anything, so only this exact form counts.
use std::io::{Read, Seek, SeekFrom};

pub(super) fn valid_number(id: &str) -> bool {
    (1..=10).contains(&id.len()) && !id.starts_with('0') && id.bytes().all(|b| b.is_ascii_digit())
}

fn size(bytes: &[u8], bits: u32) -> u32 {
    bytes.iter().fold(0u32, |n, v| n << bits | u32::from(*v))
}

fn tag_header(src: &mut impl Read) -> Option<(u32, u32)> {
    let mut head = [0; 10];
    src.read_exact(&mut head).ok()?;
    // Versions 2.3 and 2.4 without unsynchronised or extended
    // headers. Read those too if files with them turn up.
    if &head[..3] != b"ID3" || !matches!(head[3], 3 | 4) || head[5] & 0xc0 != 0 {
        return None;
    }
    let bits = if head[3] == 4 { 7 } else { 8 };
    Some((bits, size(&head[6..], 7)))
}

pub(super) fn number(mut src: impl Read + Seek) -> Option<String> {
    let (bits, mut left) = tag_header(&mut src)?;
    let mut head = [0; 10];
    while left > 10 {
        src.read_exact(&mut head).ok()?;
        let len = size(&head[4..8], bits);
        left = left.checked_sub(len.checked_add(10)?)?;
        if len == 0 {
            return None;
        }
        if &head[..4] != b"UFID" || len > 256 {
            src.seek(SeekFrom::Current(i64::from(len))).ok()?;
            continue;
        }
        let mut frame = vec![0; len as usize];
        src.read_exact(&mut frame).ok()?;
        let id = frame.splitn(2, |b| *b == 0).nth(1)?;
        let id = std::str::from_utf8(id).ok()?.trim_matches('\0');
        if let Some(n) = id.strip_prefix("track-")
            && valid_number(n)
        {
            return Some(n.into());
        }
    }
    None
}

/// The file is named after its Beatport number: `1234567_Title`.
pub(super) fn in_name(stem: &str) -> bool {
    let start = stem.trim_start_matches('[').bytes().take(5);
    start.filter(u8::is_ascii_digit).count() == 5
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    fn tag(version: u8, frames: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let mut body = vec![];
        for (name, data) in frames {
            body.extend_from_slice(*name);
            let n = data.len() as u32;
            body.extend_from_slice(&if version == 4 {
                [0, 0, (n >> 7) as u8, (n & 127) as u8]
            } else {
                n.to_be_bytes()
            });
            body.extend_from_slice(&[0, 0]);
            body.extend_from_slice(data);
        }
        body.resize(body.len() + 64, 0);
        let n = body.len();
        let mut out = b"ID3".to_vec();
        out.extend_from_slice(&[version, 0, 0, 0, 0, (n >> 7) as u8, (n & 127) as u8]);
        out.extend(body);
        out
    }
    #[test]
    fn a_number_in_the_file_name_wins() {
        assert!(in_name("7000123_Tone") && in_name("[7000123] Tone"));
        assert!(!in_name("03. Tone") && !in_name("2026-04-01 Tone") && !in_name("Tone"));
    }
    #[test]
    fn a_track_number_is_read_whoever_owns_the_frame() {
        let art = [1; 300];
        for version in [3, 4] {
            for owner in ["http://www.beatport.com", "", "someone"] {
                let id = [owner.as_bytes(), b"\0track-7000123"].concat();
                let bytes = tag(version, &[(b"APIC", &art), (b"UFID", &id)]);
                assert_eq!(number(Cursor::new(&bytes)).as_deref(), Some("7000123"));
                assert_eq!(number(Cursor::new(&bytes[..bytes.len() - 80])), None);
            }
        }
        for other in [
            "7000123",
            "track-",
            "track-07",
            "track-7x",
            "track-70001234567",
        ] {
            let id = [b"o\0", other.as_bytes()].concat();
            assert_eq!(number(Cursor::new(tag(3, &[(b"UFID", &id)]))), None);
        }
        assert_eq!(number(Cursor::new(b"RIFF")), None);
    }
}
