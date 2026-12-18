use base64::{Engine, engine::general_purpose::STANDARD};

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
