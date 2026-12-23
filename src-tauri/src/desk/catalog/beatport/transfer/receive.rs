use super::*;
use beatport::TrackInfo;
use std::io::{Read, Write};
use url::Url;

const MAX: usize = 1024 * 1024 * 1024;

fn media(loc: &str) -> Result<Url> {
    let url = Url::parse(loc).context("Beatport returned an invalid file address.")?;
    let host = url.host_str().unwrap_or("");
    ensure!(
        url.scheme() == "https"
            && url.port().is_none()
            && !loc.contains('\\')
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && [
                "beatport.com",
                "beatport.net",
                "bptcdn.com",
                "bp-cdn.com",
                "cloudfront.net"
            ]
            .into_iter()
            .any(|domain| host == domain
                || host.strip_suffix(domain).is_some_and(|s| s.ends_with('.'))),
        "Beatport returned an unrecognized delivery address. No file was written."
    );
    Ok(url)
}
fn extension(data: &Value, lab: bool) -> Result<(&'static str, &'static str)> {
    ensure!(
        data["is_downloadable"] != false && data["stream_only"] != true && data["drm"] != true,
        "This source is available for streaming only. Choose a local file."
    );
    match data["stream_quality"].as_str() {
        Some(".flac") => Ok(("flac", "FLAC")),
        Some(".256k.aac.mp4") => Ok(("m4a", "AAC 256")),
        Some(".128k.aac.mp4") => Ok(("m4a", "AAC 128")),
        Some("generated-wav") if lab => Ok(("wav", "WAV")),
        _ => bail!("Beatport didn’t offer this track as an audio file. Try a local copy."),
    }
}
fn clean_label(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars().filter(|c| !c.is_control()) {
        if out.encode_utf16().count() + c.len_utf16() > 96 {
            break;
        }
        out.push(if "\\/:*?\"<>|".contains(c) { ' ' } else { c });
    }
    out.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_end_matches([' ', '.'])
        .to_owned()
}
struct Sink<'a> {
    desk: &'a Desk,
    job: &'a Job,
    file: &'a mut fs::File,
    total: usize,
}
impl Write for Sink<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if !self.desk.current_bp_job(self.job) {
            return Err(std::io::Error::other("Download cancelled"));
        }
        if self.total.saturating_add(buf.len()) > MAX {
            return Err(std::io::Error::other("Download exceeds one gigabyte."));
        }
        let n = self.file.write(buf)?;
        self.total += n;
        self.desk.beatport.task.lock().bytes = self.total;
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.file.flush()
    }
}
fn label(row: &mut Entry, info: &TrackInfo, quality: &str) {
    row.title = info.title.clone();
    row.artist = info.artist.clone();
    if !info.key.is_empty() {
        row.key = info.key.clone()
    }
    if info.bpm >= 30. {
        row.marks.bpm = info.bpm;
        row.tagged = true
    }
    for (name, val) in [
        ("BeatportTag", &info.id),
        ("Label", &info.label),
        ("ISRC", &info.isrc),
        ("BeatportReleaseDate", &info.release_date),
        ("BeatportGenre", &info.genre),
    ] {
        if !val.is_empty() {
            row.meta.insert(name.into(), val.clone());
        }
    }
    row.meta.insert("BeatportQuality".into(), quality.into());
}
impl Desk {
    pub(super) fn obtain(&self, job: &Job, folder: &Path) -> Result<Entry> {
        let track = &job.id;
        let info = self.bp_info(track, job.epoch)?;
        ensure!(
            info.seconds > 0.,
            "This track has no reliable duration. Choose a local copy."
        );
        ensure!(self.current_bp_job(job), "Download cancelled");
        // Keep only validated catalog metadata with a failed job so the
        // DJ can find a local copy even if the catalog panel was closed.
        {
            let mut task = self.beatport.task.lock();
            task.title = info.title.clone();
            task.recording = Some(info.clone());
        }
        let data = self.bp_get(
            &format!("/catalog/tracks/{track}/download/?quality={}", job.quality),
            job.epoch,
        )?;
        let (ext, quality) = extension(&data, self.bp_lab())?;
        for field in [&data["track_id"], &data["track"]["id"]] {
            if !field.is_null() {
                ensure!(
                    field.as_str() == Some(track.as_str())
                        || field.as_u64().is_some_and(|n| n.to_string() == *track),
                    "Beatport returned a file for a different track."
                );
            }
        }
        let source = media(
            data["location"]
                .as_str()
                .context("Beatport didn’t return a download for this track.")?,
        )?;
        ensure!(self.current_bp_job(job), "Download cancelled");
        fs::create_dir_all(folder).context("Couldn’t create the download folder.")?;
        let mut temp = tempfile::Builder::new()
            .prefix(".selecta-receiving-")
            .suffix(&format!(".{ext}"))
            .tempfile_in(folder)?;
        let mut sink = Sink {
            desk: self,
            job,
            file: temp.as_file_mut(),
            total: 0,
        };
        if self.bp_lab() {
            let file = self
                .root
                .join("Fixtures/Beatport")
                .join(format!("{track}.{ext}"));
            let mut file = fs::File::open(file).context("Missing generated audio")?;
            let mut block = [0; 32768];
            loop {
                let n = file.read(&mut block)?;
                if n == 0 {
                    break;
                }
                sink.write_all(&block[..n])?;
                if data["test_delay"] == true {
                    std::thread::sleep(std::time::Duration::from_millis(70))
                }
            }
        } else {
            ensure!(self.bp_available(), "This profile is offline");
            // Only the metadata request carries the grant. Signed file addresses
            // are short-lived, kept in Rust and never included in diagnostics.
            let status = crate::https::request(&source, None, None, MAX, &mut sink)?;
            store::api_status(status)?;
        }
        sink.flush()?;
        ensure!(sink.total > 0, "The download was empty.");
        if let Some(size) = data["size_bytes"].as_u64() {
            ensure!(size == sink.total as u64, "The download stopped early.");
        }
        temp.as_file().sync_all()?;
        ensure!(self.current_bp_job(job), "Download cancelled");
        self.beatport.task.lock().checking = true;
        let mut head = [0u8; 12];
        fs::File::open(temp.path())?
            .read_exact(&mut head)
            .context("The audio file is incomplete.")?;
        ensure!(
            match ext {
                "flac" => head.starts_with(b"fLaC") || head.starts_with(b"ID3"),
                "m4a" => &head[4..8] == b"ftyp",
                "wav" if self.bp_lab() => head.starts_with(b"RIFF") && &head[8..] == b"WAVE",
                _ => false,
            },
            "The file format differs from what Beatport offered."
        );
        if ext != "wav" {
            let header = selecta_engine::track::header(temp.path())
                .context("This download isn’t a supported audio recording.")?;
            let expected = if ext == "flac" { "flac" } else { "aac" };
            ensure!(
                header.codec.eq_ignore_ascii_case(expected),
                "The audio codec differs from what Beatport offered."
            );
        }
        let mut row =
            scan(temp.path()).context("This download isn’t a supported audio recording.")?;
        beatport::check_download_tags(&info, &row)?;
        if let Some(s) = row
            .meta
            .get("TotalTime")
            .and_then(|s| s.parse::<f64>().ok())
        {
            ensure!(
                (s - info.seconds).abs() <= 1.5,
                "The file is a different length from this edit."
            )
        }
        let frames = verified_frames_while(&row, &|| self.current_bp_job(job))?;
        ensure!(
            (frames as f64 / 48000. - info.seconds).abs() <= 1.5,
            "The file ends early or is a different edit."
        );
        ensure!(self.current_bp_job(job), "Download cancelled");
        label(&mut row, &info, quality);
        let name = clean_label(&format!("{} - {}", info.artist, info.title));
        let canonical = folder.join(format!("{track}_{name}.{ext}"));
        if canonical.try_exists()? {
            ensure!(
                scan(&canonical)?.id == row.id,
                "Another file uses this name. Review your existing copy before downloading."
            );
        } else {
            ensure!(self.current_bp_job(job), "Download cancelled");
            temp.persist_noclobber(&canonical)
                .context("Couldn’t save the verified download. The original is unchanged.")?;
        }
        row.path = canonical;
        Ok(row)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_redirect_target_or_subscription_playlist_is_treated_as_a_track() {
        assert!(media("https://delivery.beatport.com/audio?t=temporary").is_ok());
        for url in [
            "http://cdn.beatport.com/",
            "https://cdn.beatport.com.evil.test",
            "https://notbeatport.com/",
            "https://127.0.0.1",
            "https://abc@www.beatport.com/",
            "file:///D:/test",
        ] {
            assert!(media(url).is_err());
        }
        assert!(extension(&json!({"stream_quality":".flac","stream_only":true}), false).is_err());
        assert!(extension(&json!({"stream_quality":"generated-wav"}), false).is_err());
        assert!(extension(&json!({"stream_quality":"medium-hls"}), false).is_err());
        assert_eq!(
            extension(&json!({"stream_quality":".256k.aac.mp4"}), false).unwrap(),
            ("m4a", "AAC 256")
        );
        assert_eq!(clean_label("Example / mix. "), "Example mix");
    }
}
