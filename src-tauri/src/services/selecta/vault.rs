//! Selecta's encrypted file format, both ways. The API gives a per-object
//! grant. Verify the whole encrypted object and every chunk, then check the raw
//! edit. Only a completed, verified file can move into the local collection.
use super::*;
use aes_gcm::{Aes256Gcm, KeyInit, aead::AeadInPlace};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::io::{self, Read, Seek, Write};
use tempfile::NamedTempFile;
use zeroize::Zeroize;

pub(super) const CHUNK: usize = 1_048_576;
pub(super) const MAX_TRACK: usize = 1024 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Access {
    url: Option<String>,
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

/// What the service has to be told about a sealed file.
pub(super) struct Sealed {
    pub ciphertext_sha: String,
    pub chunk_tags: Vec<String>,
}
/// Encrypt one exact edit into `out`. The key belongs to these bytes alone, so
/// nothing sealed may be sent unless the whole file still has that identity.
pub(super) fn seal(
    source: &mut dyn Read,
    out: &mut fs::File,
    expected: [u8; 32],
    size: usize,
    secret: &str,
    version: u32,
    current: &dyn Fn() -> bool,
) -> Result<Sealed> {
    ensure!(
        version > 0 && (1..=MAX_TRACK).contains(&size),
        "Choose a track up to 1 GiB"
    );
    let chunks = Chunks::new(secret, version, size.div_ceil(CHUNK))?;
    let (mut plain, mut ciphertext) = (Sha256::new(), Sha256::new());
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
        ciphertext.update(&*chunk);
        out.write_all(chunk)?;
    }
    ensure!(
        source.read(&mut [0])? == 0 && <[u8; 32]>::from(plain.finalize()) == expected,
        "This file changed on disk"
    );
    out.rewind()?;
    Ok(Sealed {
        ciphertext_sha: hex::encode(ciphertext.finalize()),
        chunk_tags,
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
    pub fn storage(&self, cloud: &str) -> Result<Url> {
        storage(self.url.as_deref(), cloud)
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
        let mut ciphertext = Sha256::new();
        let mut buf = Zeroizing::new(vec![0u8; CHUNK]);
        for n in 0..self.chunk_tags.len() {
            ensure!(current(), "Transfer stopped");
            let part = &mut buf[..(size - n * CHUNK).min(CHUNK)];
            source.read_exact(part)?;
            ciphertext.update(&*part);
        }
        ensure!(
            <[u8; 32]>::from(ciphertext.finalize()) == digest(&self.ciphertext_sha)?,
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
