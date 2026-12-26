//! Local, frame-exact excerpts of the master. The reader owns its file handle
//! and its upper bound. Later writes cannot move either selection edge.
use super::*;
use std::io::{Seek, SeekFrom};

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Curve {
    Linear,
    Smooth,
    EqualPower,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Selection {
    pub start: u32,
    pub end: u32,
    pub fade_in: u32,
    pub fade_out: u32,
    pub curve: Curve,
}
impl Selection {
    fn validate(self, frames: u32) -> Result<()> {
        ensure!(
            self.start < self.end && self.end <= frames,
            "Choose a range inside the recording"
        );
        let n = self.end - self.start;
        ensure!(
            self.fade_in <= n && self.fade_out <= n && self.fade_in <= n - self.fade_out,
            "The fades must fit inside the clip"
        );
        Ok(())
    }
    fn fade(self, at: u32) -> f32 {
        let edge = |n: u32, len: u32| {
            if n >= len {
                1.
            } else {
                n as f32 / len.saturating_sub(1).max(1) as f32
            }
        };
        let t = edge(at - self.start, self.fade_in).min(edge(self.end - 1 - at, self.fade_out));
        match self.curve {
            Curve::Linear => t,
            Curve::Smooth => t * t * (3. - 2. * t),
            Curve::EqualPower => (t * std::f32::consts::FRAC_PI_2).sin(),
        }
    }
}

const FORMAT: hound::WavSpec = hound::WavSpec {
    channels: 2,
    sample_rate: RATE,
    bits_per_sample: 32,
    sample_format: hound::SampleFormat::Float,
};
type Piece = hound::WavReader<BufReader<File>>;

/// The stereo mix across its WAV files. A file that is gone, or audio that
/// ends before the take does, reads as silence: silent files may have been
/// deleted by hand, and a live take keeps its last silence to itself.
pub struct RecordingAudio {
    parts: Vec<(Option<Piece>, u32)>,
    frames: u32,
}
impl RecordingAudio {
    pub fn open(file: File, frames: u64) -> Result<Self> {
        Self::join(vec![Some(Self::piece(file)?)], frames)
    }
    pub fn from_path(path: &Path, frames: u64) -> Result<Self> {
        // Each file is full to within one block of the writer.
        let full = PIECE_FRAMES - (8 * BLOCK) as u64;
        let mut parts = Vec::new();
        let mut saved = 0;
        for n in 1.. {
            let path = if n == 1 {
                path.to_owned()
            } else {
                path.with_file_name(format!("master-{n}.wav"))
            };
            parts.push(match File::open(path) {
                Ok(file) => {
                    let piece = Self::piece(file)?;
                    saved += u64::from(piece.duration());
                    Some(piece)
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    if n >= frames.div_ceil(full) {
                        break;
                    }
                    None
                }
                Err(e) => return Err(e.into()),
            });
            if saved >= frames {
                break;
            }
        }
        Self::join(parts, frames)
    }
    fn piece(file: File) -> Result<Piece> {
        let reader = hound::WavReader::new(BufReader::with_capacity(128 * 1024, file))?;
        ensure!(
            reader.spec() == FORMAT,
            "The stereo mix is missing or incomplete"
        );
        Ok(reader)
    }
    fn join(mut parts: Vec<Option<Piece>>, frames: u64) -> Result<Self> {
        let frames = u32::try_from(frames)?;
        parts.truncate(parts.iter().rposition(Option::is_some).map_or(0, |i| i + 1));
        ensure!(
            frames > 0 && !parts.is_empty(),
            "The stereo mix is missing or incomplete"
        );
        let saved: u64 = parts.iter().flatten().map(|p| p.duration() as u64).sum();
        let gone = parts.iter().filter(|p| p.is_none()).count() as u64;
        // Files gone from between the others share what is missing. Anything
        // more than a full file each was at the end.
        let each = u64::from(frames)
            .saturating_sub(saved)
            .checked_div(gone)
            .map_or(0, |n| n.min(PIECE_FRAMES)) as u32;
        let parts = parts
            .into_iter()
            .map(|p| {
                let n = p.as_ref().map_or(each, Piece::duration);
                (p, n)
            })
            .collect();
        Ok(Self { parts, frames })
    }
    /// Where the last saved file ends. Only silence follows.
    pub fn saved(&self) -> u32 {
        let end = self
            .parts
            .iter()
            .fold(0u32, |sum, (_, n)| sum.saturating_add(*n));
        end.min(self.frames)
    }
    pub fn frames(&self) -> u32 {
        self.frames
    }
    /// Use a separate offline player and an anonymous temporary file for
    /// replay-only sets. Never seek the live player or touch its source files.
    pub fn render(
        history: Arc<History>,
        clips: HashMap<Id, Arc<Clip>>,
        mut file: File,
    ) -> Result<Self> {
        let frames = history.info.frames;
        let mut player = Player::new(history, clips);
        ensure!(
            player.complete(),
            "Restore the exact tracks to clip this replay"
        );
        player.playing = true;
        {
            let mut writer = hound::WavWriter::new(BufWriter::new(&mut file), FORMAT)?;
            let mut buf = [Output::default(); BLOCK];
            while player.cursor < frames {
                let n = (frames - player.cursor).min(BLOCK as u64) as usize;
                let before = player.cursor;
                player.render(&mut buf[..n]);
                ensure!(
                    player.cursor == before + n as u64,
                    "The replay stopped before the end"
                );
                for f in &buf[..n] {
                    for x in f.master {
                        writer.write_sample(x)?;
                    }
                }
            }
            writer.finalize()?;
        }
        file.seek(SeekFrom::Start(0))?;
        Self::open(file, frames)
    }
    pub(super) fn scan(
        &mut self,
        start: u32,
        end: u32,
        mut visit: impl FnMut(u32, Stereo) -> Result<()>,
    ) -> Result<()> {
        ensure!(
            start < end && end <= self.frames,
            "The recording selection has changed"
        );
        let mut offset = 0u32;
        for (reader, frames) in &mut self.parts {
            if offset >= end {
                break;
            }
            let next = offset.saturating_add(*frames);
            if start < next {
                let Some(reader) = reader else {
                    for n in start.max(offset)..end.min(next) {
                        visit(n, [0.; 2])?;
                    }
                    offset = next;
                    continue;
                };
                reader.seek(start.saturating_sub(offset))?;
                let mut samples = reader.samples::<f32>();
                for n in start.max(offset)..end.min(next) {
                    let s = [
                        samples.next().context("Missing left sample")??,
                        samples.next().context("Missing right sample")??,
                    ];
                    ensure!(
                        s.iter().all(|x| x.is_finite()),
                        "Invalid sample in the master"
                    );
                    visit(n, s)?;
                }
            }
            offset = next;
        }
        for n in start.max(offset)..end {
            visit(n, [0.; 2])?;
        }
        Ok(())
    }
    pub fn wave(&mut self, start: u32, end: u32) -> Result<Vec<[u8; 4]>> {
        ensure!(
            start < end && end <= self.frames,
            "Choose a section of this recording"
        );
        let stride = ((end - start) as usize).div_ceil(2000);
        let mut result = Vec::with_capacity(2000);
        let mut samples = Vec::with_capacity(stride * 16);
        self.scan(start, end, |n, frame| {
            samples.push(frame);
            if samples.len() == stride * 16 || n + 1 == end {
                result.extend(Clip::bands(&samples, stride, &|| true)?);
                samples.clear();
            }
            Ok(())
        })?;
        Ok(result)
    }
    pub fn preview(
        &mut self,
        sel: Selection,
        tail: bool,
        phones: bool,
        ticket: u64,
    ) -> Result<Audition> {
        sel.validate(self.frames)?;
        let n = (sel.end - sel.start).min(12 * RATE);
        let start = if tail { sel.end - n } else { sel.start };
        let mut pcm = Vec::with_capacity(n as usize);
        self.scan(start, start + n, |at, s| {
            pcm.push(s.map(|v| v * sel.fade(at)));
            Ok(())
        })?;
        let source = Arc::new(Clip::new(Id([0x31; 32]), pcm));
        let mut a = Audition::new(
            source.clone(),
            SampleCut {
                source: source.id,
                start: 0,
                end: n,
            },
            phones,
        )?;
        a.kind = ListenSource::Excerpt {
            ticket,
            offset: start,
        };
        Ok(a)
    }
    /// Copy a captured set without changing gain, adding fades or quantizing.
    /// The caller stages the result in a disposable directory until verified.
    pub fn write_master(&mut self, start: u32, end: u32, path: &Path) -> Result<()> {
        ensure!(
            start < end && end <= self.frames,
            "Choose a range inside the recording"
        );
        let frames = end - start;
        ensure!(
            frames <= (u32::MAX - 60) / 8,
            "Trim the set below the 4 GiB WAV limit (about 3 hours 6 minutes)"
        );
        let file = File::create_new(path)?;
        let mut writer =
            hound::WavWriter::new(BufWriter::with_capacity(128 * 1024, &file), FORMAT)?;
        self.scan(start, end, |_, pair| {
            writer.write_sample(pair[0])?;
            writer.write_sample(pair[1])?;
            Ok(())
        })?;
        writer.finalize()?;
        file.sync_all()?;
        drop(file);
        let mut check = hound::WavReader::open(path)?;
        ensure!(
            check.spec() == FORMAT && check.duration() == frames,
            "Exported WAV does not match the chosen range"
        );
        for sample in check.samples::<f32>() {
            ensure!(sample?.is_finite(), "Invalid sample in the exported WAV");
        }
        Ok(())
    }
    /// Shareable stereo PCM. Attenuate only a selection that exceeds full
    /// scale after fades. Never change the original float master.
    pub fn write(&mut self, sel: Selection, file: &mut File) -> Result<f32> {
        sel.validate(self.frames)?;
        let mut peak = 1f32;
        self.scan(sel.start, sel.end, |at, s| {
            peak = peak.max(s[0].abs().max(s[1].abs()) * sel.fade(at));
            Ok(())
        })?;
        let mut w = hound::WavWriter::new(
            BufWriter::new(file),
            hound::WavSpec {
                channels: 2,
                sample_rate: RATE,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )?;
        self.scan(sel.start, sel.end, |at, s| {
            let gain = sel.fade(at) / peak;
            for v in s {
                w.write_sample((v * gain * 32767.).round() as i16)?;
            }
            Ok(())
        })?;
        w.finalize()?;
        Ok(20. * peak.log10())
    }
}

pub fn recording_grid(b: &Board, at: u64) -> Option<Marks> {
    let i = b
        .tempo_master
        .filter(|&i| i < DECKS && b.decks[i].playing)
        .or_else(|| b.decks.iter().position(|d| d.playing && d.ready()))?;
    let d = b.decks[i];
    let speed = b.base_speed(i);
    let bpm = b.bpm(i);
    if !(30. ..=360.).contains(&bpm) || speed <= 0. {
        return None;
    }
    // Anchor the bar to the recording's sample clock, including pitch/sync.
    // This is one local grid around the chosen moment, not a tempo map.
    let origin = at as f64 + (d.marks.grid - d.pos) / speed;
    Some(Marks {
        bpm,
        grid: origin.rem_euclid(64. * beat(bpm)),
        ..Marks::default()
    })
}

impl Player {
    pub fn excerpt_sources(&self) -> (Arc<History>, HashMap<Id, Arc<Clip>>) {
        (self.history.clone(), self.clips.clone())
    }
}
impl Audition {
    pub fn excerpt_ticket(&self) -> Option<u64> {
        match self.kind {
            ListenSource::Excerpt { ticket, .. } => Some(ticket),
            _ => None,
        }
    }
}
