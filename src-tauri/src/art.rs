use base64::{Engine, engine::general_purpose::STANDARD};

use image::{DynamicImage, ImageDecoder, ImageReader, codecs::jpeg::JpegEncoder};
use selecta_engine::{COVER_LIMIT, embedded_cover};
use std::{io::Cursor, path::Path};

#[derive(Clone, Copy)]
pub(crate) enum Size {
    List,
    Deck,
    Stage,
}
impl Size {
    fn edge(&self) -> u32 {
        match self {
            Self::List => 64,
            Self::Deck => 256,
            Self::Stage => 768,
        }
    }
}

// Encoded size is a poor estimate of decoded size. A compressed image can
// need far more memory than a large, ordinary cover. Only one full resolution
// picture is decoded at once, outside the playback and catalogue locks.
pub(crate) fn resized(bytes: &[u8], edge: u32) -> Option<DynamicImage> {
    static DECODING: parking_lot::Mutex<()> = parking_lot::Mutex::new(());
    if bytes.is_empty() || bytes.len() > COVER_LIMIT {
        return None;
    }
    let _guard = DECODING.lock();
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 << 20);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().ok()?;
    let (w, h) = decoder.dimensions();
    if w == 0
        || h == 0
        || u64::from(w) * u64::from(h) > 24_000_000
        || decoder.total_bytes() > 96 << 20
    {
        return None;
    }
    let orientation = decoder.orientation().ok();
    let original = DynamicImage::from_decoder(decoder).ok()?;
    let mut small = if w.max(h) > edge {
        original.thumbnail(edge, edge)
    } else {
        original
    };
    if let Some(orientation) = orientation {
        small.apply_orientation(orientation);
    }
    Some(small)
}

pub(crate) fn cover(path: &Path, size: Size) -> Option<Vec<u8>> {
    let bytes = embedded_cover(path)?;
    encode(&bytes, size)
}

// A linked collection may contain a jacket for audio without image tags.
// Accept a canonical identifier only. No location comes from the webview.
pub(crate) fn linked_art(db: &Path, id: &str, size: Size) -> Option<Vec<u8>> {
    use std::io::Read;
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
    {
        return None;
    }
    let root = db.parent()?.canonicalize().ok()?;
    let folder = root.join("share/PIONEER/Artwork");
    let path = folder
        .join(&id[..3])
        .join(&id[3..])
        .join("artwork.jpg")
        .canonicalize()
        .ok()?;
    if !path.starts_with(&folder) {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > COVER_LIMIT as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(COVER_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return None;
    }
    encode(&bytes, size)
}

fn encode(bytes: &[u8], size: Size) -> Option<Vec<u8>> {
    let small = resized(bytes, size.edge())?;
    let mut output = Vec::new();
    if small.color().has_alpha() {
        small
            .write_to(&mut Cursor::new(&mut output), image::ImageFormat::Png)
            .ok()?;
    } else {
        JpegEncoder::new_with_quality(&mut output, 87)
            .encode_image(&small.to_rgb8())
            .ok()?;
    }
    Some(output)
}

// Use the file signature. Tags and API responses can claim any MIME type.
pub(crate) fn data_url(bytes: &[u8]) -> Option<String> {
    if bytes.len() > 2_000_000 {
        return None;
    }
    let magic = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "jpeg"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "webp"
    } else {
        return None;
    };
    Some(format!(
        "data:image/{magic};base64,{}",
        STANDARD.encode(bytes)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(bytes: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
        bytes.extend(tag);
        bytes.extend((data.len() as u32).to_le_bytes());
        bytes.extend(data);
        if data.len() % 2 == 1 {
            bytes.push(0);
        }
    }

    fn wav_picture(picture: &[u8]) -> Vec<u8> {
        let mut apic = b"\0image/png\0\x03\0".to_vec();
        apic.extend(picture);
        let size = apic.len() + 10;
        let mut id3 = b"ID3\x03\0\0".to_vec();
        for i in (0..4).rev() {
            id3.push(((size >> (i * 7)) & 127) as u8);
        }
        id3.extend(b"APIC");
        id3.extend((apic.len() as u32).to_be_bytes());
        id3.extend([0, 0]);
        id3.extend(apic);
        let mut wav = b"RIFF\0\0\0\0WAVE".to_vec();
        chunk(&mut wav, b"JUNK", &[0]);
        chunk(&mut wav, b"data", &[0; 8192]);
        chunk(&mut wav, b"id3 ", &id3);
        let total = (wav.len() - 8) as u32;
        wav[4..8].copy_from_slice(&total.to_le_bytes());
        wav
    }

    #[test]
    fn large_cover_after_samples_becomes_a_compact_thumbnail_and_larger_views() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("example.wav");
        let mut input = Vec::new();
        DynamicImage::new_rgb8(1024, 512)
            .write_to(&mut Cursor::new(&mut input), image::ImageFormat::Png)
            .unwrap();
        input.resize(2_400_000, 0);
        assert!(data_url(&input).is_none());
        let bytes = wav_picture(&input);
        std::fs::write(&path, &bytes).unwrap();
        for (size, width) in [(Size::List, 64), (Size::Deck, 256), (Size::Stage, 768)] {
            let raw = cover(&path, size).unwrap();
            let decoded = image::load_from_memory(&raw).unwrap();
            assert_eq!((decoded.width(), decoded.height()), (width, width / 2));
            assert!(raw.len() < 200_000 && data_url(&raw).is_some());
        }
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        std::fs::write(&path, &bytes[..bytes.len() - 8]).unwrap();
        assert!(cover(&path, Size::List).is_none());
    }

    #[test]
    fn malformed_images_and_excessive_dimensions_are_rejected_before_resizing() {
        assert!(resized(b"\x89PNG\r\n\x1a\n", 64).is_none());
        let mut bytes = Vec::new();
        DynamicImage::new_rgb8(8193, 1)
            .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png)
            .unwrap();
        assert!(resized(&bytes, 64).is_none());
    }
}
