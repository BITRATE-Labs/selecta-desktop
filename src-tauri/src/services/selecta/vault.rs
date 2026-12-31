//! Selecta's encrypted file format, both ways. The API gives a per-object
//! grant. Verify the whole encrypted object and every chunk, then check the raw
//! edit. Only a completed, verified file can move into the local collection.
use super::*;
use aes_gcm::{Aes256Gcm, KeyInit, aead::AeadInPlace};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    io::{self, Read, Seek, Write},
    ops::Range,
};
use tempfile::NamedTempFile;
use zeroize::Zeroize;

pub(super) const CHUNK: usize = 1_048_576;
pub(super) const MAX_TRACK: usize = 4 * 1024 * 1024 * 1024;
/// The most one request to storage may hold.
const MAX_PART: usize = 64 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Access {
    url: Option<String>,
    /// A large file is stored in parts of this size, in this order.
    part_size_bytes: Option<usize>,
    #[serde(default)]
    part_urls: Vec<String>,
    pub(super) filename: String,
    pub(super) file_sha: String,
    blob_secret: String,
    key_version: u32,
    pub(super) size_bytes: usize,
    chunk_tags: Vec<String>,
    chunk_size_bytes: usize,
    pub(super) ciphertext_sha: String,
}
impl Drop for Access {
    fn drop(&mut self) {
        self.blob_secret.zeroize();
        self.url.zeroize();
        self.part_urls.zeroize();
    }
}
pub(super) fn digest(s: &str) -> Result<[u8; 32]> {
    let mut bytes = [0; 32];
    hex::decode_to_slice(s, &mut bytes).map_err(|_| anyhow::anyhow!("Invalid file identity"))?;
    ensure!(bytes != [0; 32], "Missing file identity");
    Ok(bytes)
}
fn expand(secret: &[u8], info: &[u8]) -> [u8; 32] {
    let mut mac =
        <Hmac<Sha256> as Mac>::new_from_slice(secret).expect("HMAC accepts fixed-length keys");
    mac.update(info);
    mac.update(&[1]);
    mac.finalize().into_bytes().into()
}
/// The key and per-chunk values for one file. They follow from the file's own
/// secret, so sealing the same bytes again gives the same object.
struct Chunks {
    secret: Zeroizing<[u8; 32]>,
    version: u32,
    count: usize,
    cipher: Aes256Gcm,
}
impl Chunks {
    fn new(secret: &str, version: u32, count: usize) -> Result<Self> {
        let secret = Zeroizing::new(digest(secret)?);
        let key = Zeroizing::new(expand(&secret[..], &label("key", version)));
        Ok(Self {
            cipher: Aes256Gcm::new_from_slice(&key[..]).expect("256-bit key"),
            secret,
            version,
            count,
        })
    }
    fn at(&self, n: usize) -> ([u8; 12], Vec<u8>) {
        let place = [(CHUNK as u64).to_be_bytes(), (n as u64).to_be_bytes()].concat();
        let mut iv = [0; 12];
        let nonce = [label("nonce", self.version), place.clone()].concat();
        iv.copy_from_slice(&expand(&self.secret[..], &nonce)[..12]);
        let count = (self.count as u64).to_be_bytes().to_vec();
        (iv, [label("aad", self.version), place, count].concat())
    }
}
fn label(purpose: &str, version: u32) -> Vec<u8> {
    format!("selecta/blob-{purpose}/v{version}").into_bytes()
}

/// The size of the parts the service stores a file in.
pub(super) fn part_size(bytes: usize) -> Result<usize> {
    ensure!(
        (CHUNK..=MAX_PART).contains(&bytes) && bytes.is_multiple_of(CHUNK),
        "Selecta stores files in a newer way. Update this app."
    );
    Ok(bytes)
}
/// Names a sealed file: the hash of its bytes, or of its parts' hashes. The
/// service gets those from its storage and never has to read the parts back.
struct Whole {
    part: Option<usize>,
    size: usize,
    hash: Sha256,
    filled: usize,
    parts: Vec<[u8; 32]>,
}
impl Whole {
    fn new(size: usize, part: Option<usize>) -> Self {
        Self {
            part,
            size,
            hash: Sha256::new(),
            filled: 0,
            parts: vec![],
        }
    }
    /// `chunk` never crosses the end of a part.
    fn add(&mut self, chunk: &[u8]) {
        self.hash.update(chunk);
        self.filled += chunk.len();
        if self.part == Some(self.filled) {
            self.end_part();
        }
    }
    fn end_part(&mut self) {
        self.parts.push(self.hash.finalize_reset().into());
        self.filled = 0;
    }
    fn finish(mut self) -> ([u8; 32], Vec<[u8; 32]>) {
        let Some(part) = self.part else {
            return (self.hash.finalize().into(), vec![]);
        };
        if self.filled > 0 {
            self.end_part();
        }
        let mut all = Sha256::new_with_prefix(b"selecta/parts/v1");
        all.update((part as u64).to_be_bytes());
        all.update((self.size as u64).to_be_bytes());
        for hash in &self.parts {
            all.update(hash);
        }
        (all.finalize().into(), self.parts)
    }
}

/// How the service wants one file sealed.
pub(super) struct Recipe<'a> {
    pub size: usize,
    pub part: Option<usize>,
    pub secret: &'a str,
    pub version: u32,
}
/// What the service has to be told about a sealed file.
pub(super) struct Sealed {
    pub ciphertext_sha: String,
    pub chunk_tags: Vec<String>,
    /// The hash of each part. Empty for a file stored whole.
    pub parts: Vec<String>,
}
/// Encrypt one exact edit into `out`. The key belongs to these bytes alone, so
/// nothing sealed may be sent unless the whole file still has that identity.
pub(super) fn seal(
    source: &mut dyn Read,
    out: &mut fs::File,
    expected: [u8; 32],
    recipe: &Recipe,
    current: &dyn Fn() -> bool,
) -> Result<Sealed> {
    let size = recipe.size;
    ensure!(
        recipe.version > 0 && (1..=MAX_TRACK).contains(&size),
        "Choose a track up to 4 GiB"
    );
    let chunks = Chunks::new(recipe.secret, recipe.version, size.div_ceil(CHUNK))?;
    let (mut plain, mut ciphertext) = (Sha256::new(), Whole::new(size, recipe.part));
    let mut buf = Zeroizing::new(vec![0u8; CHUNK]);
    let mut chunk_tags = Vec::with_capacity(chunks.count);
    for n in 0..chunks.count {
        ensure!(current(), "Transfer stopped");
        let chunk = &mut buf[..(size - CHUNK * n).min(CHUNK)];
        source.read_exact(chunk)?;
        plain.update(&*chunk);
        let (iv, aad) = chunks.at(n);
        let tag = chunks
            .cipher
            .encrypt_in_place_detached(&iv.into(), &aad, chunk)
            .map_err(|_| anyhow::anyhow!("Couldn’t encrypt this file"))?;
        chunk_tags.push(hex::encode(tag));
        ciphertext.add(chunk);
        out.write_all(chunk)?;
    }
    ensure!(
        source.read(&mut [0])? == 0 && <[u8; 32]>::from(plain.finalize()) == expected,
        "This file changed on disk"
    );
    out.rewind()?;
    let (whole, parts) = ciphertext.finish();
    Ok(Sealed {
        ciphertext_sha: hex::encode(whole),
        chunk_tags,
        parts: parts.iter().map(hex::encode).collect(),
    })
}

/// Counts bytes on their way through and stops when `step` says so.
pub(super) struct Flow<'a, T> {
    pub file: T,
    pub step: &'a dyn Fn(usize) -> bool,
}
impl<T> Flow<'_, T> {
    fn pass(&self, bytes: usize) -> io::Result<()> {
        if (self.step)(bytes) {
            Ok(())
        } else {
            Err(io::Error::other("Transfer stopped"))
        }
    }
}
impl<T: Write> Write for Flow<'_, T> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.pass(0)?;
        let n = self.file.write(buf)?;
        self.pass(n)?;
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}
impl<T: Read> Read for Flow<'_, T> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.pass(0)?;
        let n = self.file.read(buf)?;
        self.pass(n)?;
        Ok(n)
    }
}
/// A storage address carries its own permission. The member key never goes
/// there, and nothing is sent to or read from anywhere else.
pub(super) fn storage(address: Option<&str>, cloud: &str) -> Result<Url> {
    let address = address.context("Shared audio is unavailable")?;
    ensure!(address.len() <= 8192, "Invalid audio location");
    let url = Url::parse(address).map_err(|_| anyhow::anyhow!("Invalid audio location"))?;
    ensure!(
        url.origin() == Url::parse(cloud)?.origin()
            && url.path().starts_with("/api/storage/")
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none(),
        "Unsupported Selecta storage location"
    );
    Ok(url)
}

impl Access {
    pub fn check(&self, expected: &[u8; 32], bytes: usize) -> Result<String> {
        ensure!(
            self.key_version > 0 && self.chunk_size_bytes == CHUNK,
            "Unsupported Selecta file format"
        );
        ensure!(
            (1..=MAX_TRACK).contains(&bytes)
                && self.size_bytes == bytes
                && self.chunk_tags.len() == bytes.div_ceil(CHUNK)
                && digest(&self.file_sha)? == *expected,
            "The shared edit changed. Open the playlist again."
        );
        ensure!(
            self.chunk_tags
                .iter()
                .all(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())),
            "Incomplete file verification data"
        );
        if let Some(part) = self.part_size_bytes {
            // None at all means that the file is unavailable.
            ensure!(
                self.part_urls.is_empty()
                    || self.part_urls.len() == bytes.div_ceil(part_size(part)?),
                "Incomplete file verification data"
            );
        }
        let ext = Path::new(&self.filename)
            .extension()
            .and_then(|s| s.to_str())
            .context("Missing file format")?
            .to_ascii_lowercase();
        ensure!(
            ext.len() <= 6
                && ext.bytes().all(|b| b.is_ascii_alphanumeric())
                && selecta_engine::music_file(Path::new(&format!("track.{ext}"))),
            "Unsupported shared audio format"
        );
        Ok(ext)
    }
    /// The object that holds the byte `at`, and which bytes it holds.
    pub fn piece(&self, cloud: &str, at: usize) -> Result<(Url, Range<usize>)> {
        let Some(part) = self.part_size_bytes else {
            return Ok((storage(self.url.as_deref(), cloud)?, 0..self.size_bytes));
        };
        let start = at / part * part;
        let url = self.part_urls.get(at / part).map(String::as_str);
        Ok((
            storage(url, cloud)?,
            start..(start + part).min(self.size_bytes),
        ))
    }
    pub fn open(
        &self,
        source: &mut fs::File,
        dir: &Path,
        expected: [u8; 32],
        size: usize,
        current: &dyn Fn() -> bool,
    ) -> Result<NamedTempFile> {
        let ext = self.check(&expected, size)?;
        ensure!(
            source.metadata()?.len() == size as u64,
            "Incomplete audio download"
        );
        source.rewind()?;
        let mut ciphertext = Whole::new(size, self.part_size_bytes);
        let mut buf = Zeroizing::new(vec![0u8; CHUNK]);
        for n in 0..self.chunk_tags.len() {
            ensure!(current(), "Transfer stopped");
            let part = &mut buf[..(size - n * CHUNK).min(CHUNK)];
            source.read_exact(part)?;
            ciphertext.add(part);
        }
        ensure!(
            ciphertext.finish().0 == digest(&self.ciphertext_sha)?,
            "The downloaded file is damaged"
        );
        source.rewind()?;
        let chunks = Chunks::new(&self.blob_secret, self.key_version, self.chunk_tags.len())?;
        let mut output = tempfile::Builder::new()
            .prefix("audio-")
            .suffix(&format!(".{ext}"))
            .tempfile_in(dir)?;
        let mut hash = Sha256::new();
        for (n, tag) in self.chunk_tags.iter().enumerate() {
            ensure!(current(), "Transfer stopped");
            let chunk = &mut buf[..(size - CHUNK * n).min(CHUNK)];
            source.read_exact(chunk)?;
            let (iv, aad) = chunks.at(n);
            let mut auth = [0; 16];
            hex::decode_to_slice(tag, &mut auth)?;
            chunks
                .cipher
                .decrypt_in_place_detached(&iv.into(), &aad, chunk, &auth.into())
                .map_err(|_| anyhow::anyhow!("The shared audio did not pass verification"))?;
            hash.update(&*chunk);
            output.write_all(chunk)?;
        }
        ensure!(
            <[u8; 32]>::from(hash.finalize()) == expected,
            "Selecta returned a different edit"
        );
        output.as_file().sync_all()?;
        Ok(output)
    }
}
#[cfg(test)]
mod tests;
