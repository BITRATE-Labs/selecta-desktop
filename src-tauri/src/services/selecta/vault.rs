//! Selecta's authorized Group file format. The API gives a per-object grant.
//! Verify the whole encrypted object and every chunk, then check the raw edit.
//! Only a completed, verified file can move into the local music collection.
use super::*;
use aes_gcm::{Aes256Gcm, KeyInit, aead::AeadInPlace};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, Write};
use tempfile::NamedTempFile;
use zeroize::Zeroize;

const CHUNK: usize = 1_048_576;
pub(super) const MAX_TRACK: usize = 1024 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Access {
    url: Option<String>,
    filename: String,
    file_sha: String,
    blob_secret: String,
    key_version: u32,
    size_bytes: usize,
    chunk_tags: Vec<String>,
    chunk_size_bytes: usize,
    ciphertext_sha: String,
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
    pub fn storage(&self, service: &Url) -> Result<Url> {
        let address = self.url.as_deref().context("Shared audio is unavailable")?;
        ensure!(
            address.len() <= 8192 && address.starts_with("https://"),
            "Invalid audio location"
        );
        let url = Url::parse(address).map_err(|_| anyhow::anyhow!("Invalid audio location"))?;
        let name = service
            .host_str()
            .and_then(|h| h.strip_suffix(".convex.site"))
            .context("Invalid Selecta service")?;
        ensure!(
            url.host_str() == Some(format!("{name}.convex.cloud").as_str())
                && url.port_or_known_default() == Some(443)
                && url.path().starts_with("/api/storage/")
                && url.username().is_empty()
                && url.password().is_none()
                && url.fragment().is_none(),
            "Unsupported Selecta storage location"
        );
        Ok(url)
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
        let secret = Zeroizing::new(digest(&self.blob_secret)?);
        let label =
            |purpose: &str| format!("selecta/blob-{purpose}/v{}", self.key_version).into_bytes();
        let key = Zeroizing::new(expand(&secret[..], &label("key")));
        let cipher = Aes256Gcm::new_from_slice(&key[..]).expect("256-bit key");
        let mut output = tempfile::Builder::new()
            .prefix("audio-")
            .suffix(&format!(".{ext}"))
            .tempfile_in(dir)?;
        let mut hash = Sha256::new();
        for (n, tag) in self.chunk_tags.iter().enumerate() {
            ensure!(current(), "Transfer stopped");
            let chunk = &mut buf[..(size - CHUNK * n).min(CHUNK)];
            source.read_exact(chunk)?;
            let suffix = [(CHUNK as u64).to_be_bytes(), (n as u64).to_be_bytes()].concat();
            let mut iv = [0; 12];
            iv.copy_from_slice(
                &expand(&secret[..], &[label("nonce"), suffix.clone()].concat())[..12],
            );
            let aad = [
                label("aad"),
                suffix,
                (self.chunk_tags.len() as u64).to_be_bytes().to_vec(),
            ]
            .concat();
            let mut auth = [0; 16];
            hex::decode_to_slice(tag, &mut auth)?;
            cipher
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
