//! Stream a single, explicitly confirmed range of the saved stereo mix.
//! No source files, captions, cues, paths or automatic track credits.
use super::*;
use excerpt::{Curve, RecordingAudio, Selection};
use std::io::{self, Cursor, Read};

const HEADER: u32 = 44;
const FRAME: u32 = 8;
const MAX_BYTES: u32 = 4_000_000_000;
const UNSURE: &str =
    "The upload was interrupted. Check your uploads on SoundCloud before trying again.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Draft {
    start: u32,
    end: u32,
    title: String,
    rights: bool,
    confirm: bool,
}

impl Draft {
    pub fn check(&self, frames: u64) -> Result<()> {
        ensure!(
            self.confirm && self.rights,
            "Confirm that you have permission to upload this set."
        );
        ensure!(
            !self.title.is_empty()
                && self.title.trim() == self.title
                && self.title.encode_utf16().count() <= 100
                && !self.title.chars().any(char::is_control),
            "Enter a SoundCloud title of up to 100 characters."
        );
        ensure!(
            self.start < self.end && u64::from(self.end) <= frames,
            "Choose a range within this recording."
        );
        ensure!(
            self.end - self.start <= (MAX_BYTES - HEADER) / FRAME,
            "The stereo WAV exceeds 4 GB. Save a shorter range in Review."
        );
        Ok(())
    }

    fn selection(&self) -> Selection {
        Selection {
            start: self.start,
            end: self.end,
            curve: Curve::Linear,
            fade_in: 0,
            fade_out: 0,
        }
    }
}

/// WinHTTP pulls the body in blocks. Decode just one block of the chosen
/// range at a time, even when it crosses two master WAVs.
struct Samples {
    audio: RecordingAudio,
    selection: Selection,
    at: u32,
    samples: Vec<Stereo>,
    pending: Cursor<Vec<u8>>,
}

impl Read for Samples {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        if self.pending.position() as usize == self.pending.get_ref().len()
            && self.at < self.selection.end
        {
            let end = self.at.saturating_add(16384).min(self.selection.end);
            self.samples.clear();
            self.audio
                .read(self.selection, 1., self.at..end, &mut self.samples)
                .map_err(|_| io::Error::other("Couldn’t read the saved master."))?;
            self.pending.set_position(0);
            let bytes = self.pending.get_mut();
            bytes.clear();
            for sample in self.samples.iter().flatten() {
                bytes.extend(sample.to_le_bytes());
            }
            self.at = end;
        }
        self.pending.read(output)
    }
}

fn multipart(
    audio: RecordingAudio,
    draft: &Draft,
    boundary: &str,
) -> Result<(impl Read + use<>, u32)> {
    draft.check(u64::from(audio.frames()))?;
    ensure!(
        audio.saved() >= draft.end,
        "The saved master ends before the selected range. Check the recording files."
    );
    let mut first = Vec::new();
    for (name, value) in [
        ("title", draft.title.as_str()),
        ("sharing", "private"),
        ("downloadable", "false"),
    ] {
        first.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"track[{name}]\"\r\n\r\n{value}\r\n").as_bytes());
    }
    first.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"track[asset_data]\"; filename=\"Set.wav\"\r\nContent-Type: audio/wav\r\n\r\n").as_bytes());
    // Stereo IEEE float, little endian, same sample rate and gain as master.wav.
    let size = (draft.end - draft.start) * FRAME;
    first.extend(b"RIFF");
    first.extend((size + HEADER - 8).to_le_bytes());
    first.extend(b"WAVEfmt \x10\0\0\0\x03\0\x02\0");
    first.extend(RATE.to_le_bytes());
    first.extend((RATE * FRAME).to_le_bytes());
    first.extend(b"\x08\0\x20\0data");
    first.extend(size.to_le_bytes());
    let samples = Samples {
        audio,
        selection: draft.selection(),
        at: draft.start,
        samples: Vec::new(),
        pending: Cursor::default(),
    };
    let last = format!("\r\n--{boundary}--\r\n").into_bytes();
    let size = size + u32::try_from(first.len() + last.len())?;
    Ok((
        Cursor::new(first).chain(samples).chain(Cursor::new(last)),
        size,
    ))
}

#[derive(Serialize, Default)]
struct Progress {
    total: u32,
    sent: u32,
    cancelled: bool,
}
static STATUS: Mutex<Option<Progress>> = Mutex::new(None);

pub(super) fn progress(cancel: bool) -> Value {
    let mut active = STATUS.lock();
    if cancel
        && let Some(state) = active.as_mut()
        && (state.total == 0 || state.sent < state.total)
    {
        state.cancelled = true;
    }
    json!(*active)
}

pub(super) struct Transfer;

impl Transfer {
    /// The account guard serializes transfers and account changes.
    pub fn begin() -> Self {
        *STATUS.lock() = Some(Progress::default());
        Self
    }

    pub fn send(
        &self,
        owner: &api::Account,
        token: &str,
        audio: RecordingAudio,
        draft: &Draft,
    ) -> Result<api::Track> {
        let boundary = format!("Selecta{:032x}", rand::random::<u128>());
        let (stream, size) = multipart(audio, draft, &boundary)?;
        let cancelled = "Upload cancelled.";
        {
            let mut active = STATUS.lock();
            let state = active.as_mut().context(cancelled)?;
            ensure!(!state.cancelled, cancelled);
            state.total = size;
        }
        let reply = crate::https::soundcloud_upload(token, &boundary, &mut Meter(stream), size);
        let (status, bytes) = reply.map_err(|_| {
            if STATUS.lock().as_ref().is_some_and(|s| s.cancelled) {
                anyhow!(cancelled)
            } else {
                anyhow!(UNSURE)
            }
        })?;
        api::receipt(owner, status, &bytes)
    }
}

impl Drop for Transfer {
    fn drop(&mut self) {
        *STATUS.lock() = None;
    }
}

struct Meter<R>(R);
impl<R: Read> Read for Meter<R> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let count = self.0.read(bytes)?;
        let mut active = STATUS.lock();
        match active.as_mut() {
            Some(state) if !state.cancelled => {
                state.sent += count as u32;
                Ok(count)
            }
            _ => Err(io::Error::other("Upload cancelled.")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Seek, Write};

    fn draft() -> Draft {
        Draft {
            start: 1,
            end: 3,
            title: "Set number 2".to_string(),
            rights: true,
            confirm: true,
        }
    }

    #[test]
    fn explicit_authorization_and_size_checks_precede_reading_audio() {
        assert!(draft().check(4).is_ok());
        for bad in [
            Draft {
                start: 3,
                ..draft()
            },
            Draft { end: 5, ..draft() },
            Draft {
                title: "Extra\r\nfield".into(),
                ..draft()
            },
            Draft {
                title: " ".into(),
                ..draft()
            },
            Draft {
                rights: false,
                ..draft()
            },
            Draft {
                confirm: false,
                ..draft()
            },
        ] {
            assert!(bad.check(4).is_err());
        }
        assert!(
            Draft {
                end: 500_000_001,
                ..draft()
            }
            .check(u64::MAX)
            .is_err()
        );
    }

    #[test]
    fn multipart_has_only_the_selected_audio_and_deliberate_private_fields() -> Result<()> {
        let mut file = tempfile::tempfile()?;
        file.write_all(b"RIFF\x44\0\0\0WAVEfmt \x10\0\0\0\x03\0\x02\0")?;
        file.write_all(&RATE.to_le_bytes())?;
        file.write_all(&(RATE * FRAME).to_le_bytes())?;
        file.write_all(b"\x08\0\x20\0data\x20\0\0\0")?;
        for sample in [2f32, -2., 0.5, -0.5, 1., -1., 0., 0.] {
            file.write_all(&sample.to_le_bytes())?;
        }
        file.rewind()?;
        let audio = RecordingAudio::open(file, 4)?;
        let (mut stream, size) = multipart(audio, &draft(), "Boundary")?;
        let mut bytes = Vec::new();
        // The body must also work for reads smaller than a single audio frame.
        let mut chunk = [0u8; 3];
        loop {
            let n = stream.read(&mut chunk)?;
            if n == 0 {
                break;
            }
            bytes.extend(&chunk[..n]);
        }
        assert_eq!(bytes.len(), size as usize);
        let start = bytes.windows(4).position(|s| s == b"RIFF").unwrap();
        let head = std::str::from_utf8(&bytes[..start])?;
        assert_eq!(head.matches("Content-Disposition:").count(), 4);
        assert!(head.contains("track[sharing]\"\r\n\r\nprivate\r\n"));
        assert!(head.contains("track[downloadable]\"\r\n\r\nfalse\r\n"));
        assert!(head.contains("track[title]\"\r\n\r\nSet number 2\r\n"));
        assert!(head.contains("track[asset_data]\"; filename=\"Set.wav\""));
        assert_eq!(
            &bytes[start + 44..start + 60],
            [0.5f32, -0.5, 1., -1.].map(f32::to_le_bytes).concat()
        );
        assert_eq!(&bytes[start + 60..], b"\r\n--Boundary--\r\n");
        let mut saved = tempfile::tempfile()?;
        saved.write_all(&bytes[start..start + 60])?;
        saved.rewind()?;
        assert_eq!(RecordingAudio::open(saved, 2)?.saved(), 2);
        Ok(())
    }

    #[test]
    fn cancellation_stops_before_the_next_block_and_drops_status() {
        let transfer = Transfer::begin();
        STATUS.lock().as_mut().unwrap().total = 8;
        let mut stream = Meter(Cursor::new(b"abcdefgh"));
        stream.read_exact(&mut [0; 4]).unwrap();
        assert_eq!(progress(false)["sent"], 4);
        assert_eq!(progress(true)["cancelled"], true);
        assert!(stream.read_exact(&mut [0; 4]).is_err());
        drop(transfer);
        assert!(progress(false).is_null());
    }
}
