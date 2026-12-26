use super::*;
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, SeekFrom, Write};
use tempfile::NamedTempFile;

const CHUNK: usize = 32 * 1024;
const MAX_BYTES: u64 = 1024 * 1024 * 1024;

pub(super) fn preview(desk: &Desk, id: Id) -> Result<Vec<u8>> {
    let entry = catalogue::entry(desk, id).context("Recording unavailable")?;
    let clip = desk
        .lib
        .load(id)
        .map_err(|_| anyhow!("Preview unavailable"))?;
    let bytes = downsample(&clip, entry.marks.cue as usize);
    ensure!(
        !bytes.is_empty() && desk.data.lock().catalog.visible_edit(id),
        "Preview unavailable"
    );
    Ok(bytes)
}

fn downsample(clip: &Clip, cue: usize) -> Vec<u8> {
    // 5.5 seconds at 8 kHz leaves space for base64 and the room envelope.
    clip.data
        .get(cue..)
        .unwrap_or_default()
        .chunks(RATE as usize / 8000)
        .take(44_000)
        .map(|group| {
            let mono = group.iter().map(|[l, r]| l + r).sum::<f32>() / (2 * group.len()) as f32;
            (128. + mono * 128.).round() as u8
        })
        .collect()
}

// A path may be replaced between requests. Bind every block to the exact
// edit once, then check the outgoing bytes even if timestamps did not change.
fn block_hashes(file: &mut fs::File, id: Id, total: u64) -> Result<Arc<Vec<Id>>> {
    type Index = VecDeque<(Id, u64, Arc<Vec<Id>>)>;
    static RECENT: Mutex<Index> = Mutex::new(VecDeque::new());
    if let Some((_, _, hashes)) = RECENT
        .lock()
        .iter()
        .find(|(key, len, _)| *key == id && *len == total)
    {
        return Ok(hashes.clone());
    }
    let mut digest = Sha256::new();
    let mut hashes = Vec::new();
    let mut buf = vec![0; CHUNK];
    for offset in (0..total).step_by(CHUNK) {
        let block = &mut buf[..(total - offset).min(CHUNK as u64) as usize];
        file.read_exact(block)?;
        digest.update(&*block);
        hashes.push(Id(Sha256::digest(block).into()));
    }
    ensure!(
        Id(digest.finalize().into()) == id,
        "Local recording changed"
    );
    let hashes = Arc::new(hashes);
    let mut recent = RECENT.lock();
    recent.truncate(7);
    recent.push_front((id, total, hashes.clone()));
    Ok(hashes)
}

pub(super) fn read(desk: &Desk, id: Id, offset: u64) -> Result<(Vec<u8>, String, u64)> {
    let entry = catalogue::entry(desk, id).context("Recording unavailable")?;
    let ext = entry
        .path
        .extension()
        .and_then(|s| s.to_str())
        .context("Missing audio format")?
        .to_ascii_lowercase();
    let mut file = fs::File::open(entry.path)?;
    let total = file.metadata()?.len();
    ensure!(
        total <= MAX_BYTES && offset < total && offset.is_multiple_of(CHUNK as u64),
        "Invalid download range"
    );
    let hashes = block_hashes(&mut file, id, total)?;
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = vec![0; (total - offset).min(CHUNK as u64) as usize];
    file.read_exact(&mut bytes)?;
    ensure!(
        Id(Sha256::digest(&bytes).into()) == hashes[offset as usize / CHUNK],
        "Local recording changed"
    );
    ensure!(
        desk.data.lock().catalog.visible_edit(id),
        "This track is private"
    );
    Ok((bytes, ext, total))
}

pub(super) struct Download {
    id: Id,
    file: Option<NamedTempFile>,
    received: u64,
    format: Option<(String, u64)>,
}

impl Download {
    pub(super) fn new(desk: &Desk, id: Id) -> Result<Self> {
        let dir = desk.root.join("Downloads");
        fs::create_dir_all(&dir)?;
        ensure!(available_folder(&dir), "Invalid download folder");
        Ok(Self {
            id,
            file: Some(NamedTempFile::new_in(dir)?),
            received: 0,
            format: None,
        })
    }

    pub(super) fn append(
        &mut self,
        offset: u64,
        bytes: &[u8],
        ext: &str,
        total: u64,
    ) -> Result<Option<PathBuf>> {
        ensure!(
            offset == self.received
                && total <= MAX_BYTES
                && offset < total
                && !bytes.is_empty()
                && bytes.len() <= CHUNK
                && bytes.len() as u64 <= total - offset,
            "Invalid audio chunk"
        );
        ensure!(
            ext.len() <= 4
                && ext.bytes().all(|c| c.is_ascii_alphanumeric())
                && music_file(&PathBuf::from(format!("edit.{ext}"))),
            "Invalid audio format"
        );
        let (format, size) = self.format.get_or_insert_with(|| (ext.to_owned(), total));
        ensure!(format == ext && *size == total, "Download details changed");
        let file = self.file.as_mut().context("Download closed")?;
        file.write_all(bytes)?;
        self.received += bytes.len() as u64;
        if self.received < total {
            return Ok(None);
        }
        let file = self.file.take().context("Download closed")?;
        file.as_file().sync_all()?;
        ensure!(
            scan(file.path())?.id == self.id,
            "Downloaded recording does not match"
        );
        let dest = file.path().with_file_name(format!("{}.{ext}", self.id));
        if let Err(err) = file.persist_noclobber(&dest) {
            ensure!(
                err.error.kind() == std::io::ErrorKind::AlreadyExists
                    && available_file(&dest)
                    && scan(&dest)?.id == self.id,
                "Unable to save recording"
            );
        }
        Ok(Some(dest))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_mixes_channels_at_the_cue_and_fits_the_room_message() {
        let mut data = vec![[1., 1.]; RATE as usize * 6];
        data[6..12].fill([-1., 1.]);
        data[12..18].fill([-1., -1.]);
        let clip = Clip::new(Id::default(), data);
        let bytes = downsample(&clip, 6);
        assert_eq!(bytes.len(), 44_000);
        assert_eq!(&bytes[..3], &[128, 0, 255]);
        assert!(downsample(&clip, clip.data.len()).is_empty());
    }

    #[test]
    fn download_rejects_stale_sources_and_publishes_only_the_exact_edit() -> Result<()> {
        let root = tempfile::tempdir()?;
        let desk = Desk::new(
            root.path().join("Data"),
            root.path().into(),
            "sharing".into(),
        )?;
        let path = root.path().join("original.WAV");
        let mut wav = b"RIFF".to_vec();
        wav.extend((36 + RATE * 2).to_le_bytes());
        wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
        wav.extend(RATE.to_le_bytes());
        wav.extend((RATE * 2).to_le_bytes());
        wav.extend(b"\x02\0\x10\0data");
        wav.extend((RATE * 2).to_le_bytes());
        wav.resize(44 + RATE as usize * 2, 0);
        fs::write(&path, &wav)?;
        let entry = scan(&path)?;
        let id = entry.id;
        desk.lib.entries.write().insert(id, entry);
        let mut download = Download::new(&desk, id)?;
        assert!(read(&desk, id, u64::MAX).is_err());
        assert_eq!(preview(&desk, id)?, vec![128; 8000]);
        let (chunk, ext, total) = read(&desk, id, 0)?;
        assert_eq!(ext, "wav");
        assert_eq!(chunk.len(), 32768);
        for ext in ["../wav", "a/b", "exe", ".wav", ""] {
            assert!(download.append(0, &chunk, ext, total).is_err());
        }
        assert!(download.append(0, &[], &ext, total).is_err());
        assert!(download.append(0, &wav, &ext, total).is_err());
        assert!(download.append(0, &chunk, &ext, u64::MAX).is_err());
        assert!(download.append(0, &chunk, &ext, total)?.is_none());
        assert!(download.append(0, &chunk, &ext, total).is_err());
        let mut offset = chunk.len() as u64;
        assert!(download.append(offset, &chunk, "mp3", total).is_err());
        assert!(download.append(offset, &chunk, &ext, total + 1).is_err());
        let dest = desk.root.join("Downloads").join(format!("{id}.wav"));
        assert!(!dest.exists());
        desk.data.lock().catalog = serde_json::from_value(json!({"private_tracks":[id]}))?;
        assert!(read(&desk, id, offset).is_err());
        assert!(preview(&desk, id).is_err());
        desk.data.lock().catalog = Default::default();
        fs::write(&path, vec![7; wav.len()])?;
        assert!(read(&desk, id, offset).is_err());
        fs::write(&path, &wav)?;
        loop {
            let (part, ext, total) = read(&desk, id, offset)?;
            if let Some(saved) = download.append(offset, &part, &ext, total)? {
                assert_eq!(saved, dest);
                break;
            }
            offset += part.len() as u64;
        }
        assert_eq!(fs::read(&dest)?, wav);
        let mut bad = Download::new(&desk, Id([5; 32]))?;
        assert!(bad.append(0, b"bogus", "mp3", 5).is_err());
        drop(bad);
        let mut other = Download::new(&desk, Id([4; 32]))?;
        for (i, part) in wav.chunks(CHUNK).enumerate() {
            let offset = (i * CHUNK) as u64;
            let saved = other.append(offset, part, "wav", total);
            if offset + part.len() as u64 == total {
                assert!(saved.is_err());
            } else {
                assert!(saved?.is_none());
            }
        }
        assert_eq!(fs::read_dir(desk.root.join("Downloads"))?.count(), 1);
        Ok(())
    }
}
