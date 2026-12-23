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

pub struct RecordingAudio {
    parts: Vec<hound::WavReader<BufReader<File>>>,
    frames: u32,
}
impl RecordingAudio {
    pub fn open(file: File, frames: u64) -> Result<Self> {
        Self::read_parts(file, frames, None)
    }
    pub fn from_path(path: &Path, frames: u64) -> Result<Self> {
        Self::read_parts(File::open(path)?, frames, Some(path))
    }
    fn read_parts(mut file: File, frames: u64, path: Option<&Path>) -> Result<Self> {
        let frames = u32::try_from(frames)?;
        let mut parts = Vec::new();
        let mut remaining = frames;
        loop {
            let reader = hound::WavReader::new(BufReader::with_capacity(128 * 1024, file))?;
            let spec = reader.spec();
            ensure!(
                spec.sample_rate == RATE
                    && spec.channels == 2
                    && spec.bits_per_sample == 32
                    && spec.sample_format == hound::SampleFormat::Float
                    && frames > 0
                    && reader.duration() > 0,
                "The stereo mix is missing or incomplete"
            );
            remaining = remaining.saturating_sub(reader.duration());
            parts.push(reader);
            if remaining == 0 {
                break;
            }
            file = File::open(
                path.context("Incomplete master")?
                    .with_file_name(format!("master-{}.wav", parts.len() + 1)),
            )?;
        }
        Ok(Self { parts, frames })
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
            let mut writer = hound::WavWriter::new(
                BufWriter::new(&mut file),
                hound::WavSpec {
                    channels: 2,
                    sample_rate: RATE,
                    bits_per_sample: 32,
                    sample_format: hound::SampleFormat::Float,
                },
            )?;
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
        for reader in &mut self.parts {
            if offset >= end {
                break;
            }
            let next = offset.saturating_add(reader.duration());
            if start < next {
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
        let mut writer = hound::WavWriter::new(
            BufWriter::with_capacity(128 * 1024, &file),
            self.parts[0].spec(),
        )?;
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
            check.spec() == self.parts[0].spec() && check.duration() == frames,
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
