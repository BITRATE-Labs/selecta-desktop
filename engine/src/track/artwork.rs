//! Read pictures separately. Never add image data to the shared catalogue,
//! position snapshots or the audio decoding path.
use super::*;
use std::io::SeekFrom;
use symphonia::core::meta::{MetadataRevision, StandardVisualKey};

/// Encoded input only. Callers must also limit decoded bytes and output size.
pub const COVER_LIMIT: usize = 16 * 1024 * 1024;

#[derive(Default)]
struct Choice {
    front: Option<Box<[u8]>>,
    fallback: Option<Box<[u8]>>,
}

impl Choice {
    fn inspect(&mut self, revision: &MetadataRevision) {
        for v in revision.visuals() {
            if v.data.is_empty()
                || v.data.len() > COVER_LIMIT
                || v.dimensions
                    .is_some_and(|size| size.width > 8192 || size.height > 8192)
            {
                continue;
            }
            match v.usage {
                Some(StandardVisualKey::FrontCover) => {
                    self.front = Some(v.data.clone());
                    return;
                }
                None | Some(StandardVisualKey::Illustration) if self.fallback.is_none() => {
                    self.fallback = Some(v.data.clone());
                }
                _ => {}
            }
        }
    }
}

fn wave_size(file: &mut File) -> Option<u64> {
    let mut start = [0; 12];
    file.read_exact(&mut start).ok()?;
    if &start[..4] != b"RIFF" || &start[8..] != b"WAVE" {
        return None;
    }
    let declared = u32::from_le_bytes(start[4..8].try_into().ok()?);
    Some(file.metadata().ok()?.len().min(8 + u64::from(declared)))
}

// WAV files often put their ID3 chunk after the audio. Seek over samples and
// account for the padding byte after odd-sized RIFF chunks.
fn wave_tag(mut file: File) -> Option<MetadataRevision> {
    let size = wave_size(&mut file)?;
    let mut offset = 12;
    for _ in 0..4096 {
        if offset + 8 > size {
            break;
        }
        file.seek(SeekFrom::Start(offset)).ok()?;
        let mut chunk = [0; 8];
        file.read_exact(&mut chunk).ok()?;
        let bytes = u64::from(u32::from_le_bytes(chunk[4..].try_into().ok()?));
        offset += 8 + bytes;
        if offset > size {
            break;
        }
        if chunk[..4].eq_ignore_ascii_case(b"id3 ") && (10..=COVER_LIMIT as u64).contains(&bytes) {
            let mut data = vec![0; bytes as usize];
            file.read_exact(&mut data).ok()?;
            if let Some(tag) = aiff::id3_picture_tag(data)
                && !tag.visuals().is_empty()
            {
                return Some(tag);
            }
        }
        offset += bytes & 1;
    }
    None
}

fn probe_tags(art: &mut Choice, path: &Path, file: File) {
    let Ok(mut probe) = probe_with_art_limit(Box::new(file), path, COVER_LIMIT) else {
        return;
    };
    if let Some(meta) = probe.metadata.get()
        && let Some(revision) = meta.current()
    {
        art.inspect(revision);
    }
    if art.front.is_none()
        && let Some(revision) = probe.format.metadata().current()
    {
        art.inspect(revision);
    }
}

pub fn embedded_cover(path: &Path) -> Option<Box<[u8]>> {
    if !available_file(path) {
        return None;
    }
    let mut art = Choice::default();
    let file = File::open(path).ok()?;
    if path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("wav") || s.eq_ignore_ascii_case("wave"))
    {
        if let Some(tag) = wave_tag(file) {
            art.inspect(&tag);
        }
    } else {
        if let Some(tag) = aiff::Form::read(path, true).ok()?.id3 {
            art.inspect(&tag);
        }
        if art.front.is_none() {
            probe_tags(&mut art, path, file);
        }
    }
    art.front.or(art.fallback)
}
