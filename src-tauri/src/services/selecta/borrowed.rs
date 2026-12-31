//! A friend's track for one load. Its parts go to a file that Windows removes
//! when it is closed, also after a crash, so any format and length can play and
//! nothing stays behind.
use super::*;
use std::{
    fs::{File, OpenOptions},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

/// The same limit that `desktopPlayer` names to the service.
const LARGEST: u64 = 4 << 30;
const PART: usize = 4 << 20;
const TRIES: u32 = 4;

pub struct Borrowed {
    path: PathBuf,
    file: File,
}
impl Borrowed {
    fn new(ext: &str) -> Result<Self> {
        const DELETE_ON_CLOSE: u32 = 0x0400_0000;
        const GENERIC_WRITE_AND_DELETE: u32 = 0x4000_0000 | 0x0001_0000;
        let name = format!("selecta-friend-{:032x}.{ext}", rand::random::<u128>());
        let path = std::env::temp_dir().join(name);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .access_mode(GENERIC_WRITE_AND_DELETE)
            .custom_flags(DELETE_ON_CLOSE)
            .open(&path)
            .context("No room for this track. Free some disk space.")?;
        Ok(Self { path, file })
    }
    pub fn path(&self) -> &Path {
        &self.path
    }
}

/// A busy service or a dropped connection gets another try. A refusal is final.
fn passing(e: &anyhow::Error) -> bool {
    e.downcast_ref::<Refusal>()
        .is_none_or(|r| matches!(r.status, 408 | 429 | 500..))
}
fn retried<T>(mut ask: impl FnMut() -> Result<T>) -> Result<T> {
    let mut wait = Duration::from_millis(if cfg!(test) { 1 } else { 400 });
    for _ in 1..TRIES {
        match ask() {
            Err(e) if passing(&e) => thread::sleep(wait),
            done => return done,
        }
        wait *= 3;
    }
    ask()
}

impl Session {
    pub(in crate::services) fn friend_audio(&self, target: &Value) -> Result<Borrowed> {
        let (connection, rev) = self.connected()?;
        let Connection::Member(client) = connection.as_ref() else {
            bail!("Test profiles stay offline")
        };
        ensure!(target.is_object(), "Choose a friend’s track");
        let mut body = target.clone();
        body["index"] = json!(0);
        let info = self.site.api.join("api/friends/vault/info")?;
        let info = retried(|| self.call(client, rev, &info, Some(&body)))?;
        let ext = text(&info, "ext")?;
        ensure!(
            selecta_engine::track::music_file(Path::new(&format!("Friend.{ext}"))),
            "Selecta can’t open this kind of file"
        );
        let size = info["sizeBytes"]
            .as_u64()
            .filter(|n| (1..=LARGEST).contains(n))
            .context("This track is over 4 GB")?;
        let chunk = info["chunkSizeBytes"]
            .as_u64()
            .filter(|n| (1..=1024 * 1024).contains(n))
            .context("Invalid audio format")?;
        let url = self.site.api.join("api/friends/vault/play")?;
        let mut out = Borrowed::new(ext)?;
        let mut done = 0;
        while done < size {
            body["index"] = json!(done / chunk);
            let bytes = retried(|| {
                let (status, bytes) = self.site.send(&url, Some(&body), Some(&client.key), PART)?;
                ensure!(self.state.lock().rev == rev, "The Selecta account changed.");
                if status != 200 {
                    return Err(Refusal::read(status, &bytes).into());
                }
                let next = done + bytes.len() as u64;
                ensure!(
                    !bytes.is_empty()
                        && (next == size || next < size && next.is_multiple_of(chunk)),
                    "Friend playback was interrupted."
                );
                Ok(bytes)
            })?;
            out.file
                .write_all(&bytes)
                .context("No room for this track. Free some disk space.")?;
            done += bytes.len() as u64;
        }
        out.file.flush()?;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_borrowed_file_opens_by_name_and_is_gone_once_closed() -> Result<()> {
        let mut out = Borrowed::new("aiff")?;
        out.file.write_all(b"audio")?;
        let path = out.path().to_owned();
        assert_eq!(std::fs::read(&path)?, b"audio");
        drop(out);
        assert!(!path.exists());
        Ok(())
    }
    #[test]
    fn a_dropped_part_is_asked_again_and_a_refusal_is_not() {
        let mut asked = 0;
        let mut answer = |status: u32, good: u32| {
            asked = 0;
            let done = retried(|| {
                asked += 1;
                if asked == good {
                    return Ok(());
                }
                match status {
                    0 => bail!("Connection lost"),
                    n => Err(Refusal::read(n, b"").into()),
                }
            });
            (done.is_ok(), asked)
        };
        assert_eq!(answer(0, 3), (true, 3));
        assert_eq!(answer(503, 4), (true, 4));
        assert_eq!(answer(0, 9), (false, 4));
        assert_eq!(answer(404, 2), (false, 1));
    }
}
