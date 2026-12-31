//! Local, frame-exact excerpts of the master. The reader owns its file handle
//! and its upper bound. Later writes cannot move either selection edge.
use super::*;
use crossbeam_channel::{Receiver, TryRecvError};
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
type Wav = hound::WavReader<BufReader<File>>;
enum Piece {
    Wav(Wav),
    Packed(Box<pack::Packed>),
}
impl Piece {
    fn duration(&self) -> u32 {
        match self {
            Self::Wav(wav) => wav.duration(),
            Self::Packed(all) => all.frames,
        }
    }
}

/// The picture of a stretch of sound, and the peak of every second.
pub(super) struct Wave {
    stride: usize,
    samples: Vec<Stereo>,
    bins: Vec<[u8; 4]>,
    loud: Vec<f32>,
    second: u32,
}
impl Wave {
    fn new(stride: usize) -> Self {
        Self {
            stride,
            samples: Vec::with_capacity(stride * 16),
            bins: Vec::with_capacity(2000),
            loud: Vec::new(),
            second: 0,
        }
    }
    /// The overview of a whole recording.
    pub fn whole(frames: u32) -> Self {
        Self::new(frames.div_ceil(2000) as usize)
    }
    pub fn push(&mut self, frame: Stereo) -> Result<()> {
        if self.second == 0 {
            self.loud.push(0.);
        }
        self.second = (self.second + 1) % RATE;
        let peak = self.loud.last_mut().unwrap();
        *peak = peak.max(frame[0].abs()).max(frame[1].abs());
        self.samples.push(frame);
        if self.samples.len() == self.stride * 16 {
            self.flush()?;
        }
        Ok(())
    }
    fn flush(&mut self) -> Result<()> {
        if !self.samples.is_empty() {
            self.bins
                .extend(Clip::bands(&self.samples, self.stride, &|| true)?);
            self.samples.clear();
        }
        Ok(())
    }
    pub fn finish(mut self) -> Result<(Vec<[u8; 4]>, Vec<f32>)> {
        self.flush()?;
        Ok((self.bins, self.loud))
    }
}

/// The stereo mix, packed or across its WAV files. A WAV file that is gone, or audio that
/// ends before the take does, reads as silence: silent files may have been
/// deleted by hand, and a live take keeps its last silence to itself.
pub struct RecordingAudio {
    parts: Vec<(Option<Piece>, u32)>,
    frames: u32,
    /// The peak of every second, known once `wave` has read it all.
    loud: Vec<f32>,
    /// A packed recording comes with its picture.
    overview: Vec<[u8; 4]>,
}
impl RecordingAudio {
    pub fn open(file: File, frames: u64) -> Result<Self> {
        Self::join(vec![Some(Self::piece(file)?)], frames)
    }
    /// `path` names the WAV file, also where it was packed since.
    pub fn from_path(path: &Path, frames: u64) -> Result<Self> {
        let packed = || -> Result<Option<Self>> {
            let [flac, exact] = ["flac", "exact"].map(|e| path.with_extension(e));
            let Some(mut all) = pack::Packed::open(&flac, &exact)? else {
                return Ok(None);
            };
            ensure!(u64::from(all.frames) == frames, "The recording is damaged");
            let overview = std::mem::take(&mut all.overview);
            let loud = std::mem::take(&mut all.loud);
            let mut audio = Self::join(vec![Some(Piece::Packed(Box::new(all)))], frames)?;
            (audio.overview, audio.loud) = (overview, loud);
            Ok(Some(audio))
        };
        if let Some(audio) = packed()? {
            return Ok(audio);
        }
        let parts = Self::wav_parts(path, frames)?;
        // It may have been packed while the files were opened.
        if parts.iter().any(Option::is_none)
            && let Some(audio) = packed()?
        {
            return Ok(audio);
        }
        Self::join(parts, frames)
    }
    /// The original, if none of it is missing and there is nothing else in it,
    /// and how many files it has.
    pub(super) fn whole_wav(path: &Path, frames: u64) -> Result<(Self, usize)> {
        let parts = Self::wav_parts(path, frames)?;
        let count = parts.len();
        let all: u64 = parts.iter().flatten().map(|p| p.duration() as u64).sum();
        let mut bytes = fs::metadata(path)?.len();
        for n in 2..=count {
            bytes +=
                fs::metadata(path.with_file_name(format!("master-{n}.wav"))).map_or(0, |m| m.len());
        }
        // Each header takes 68 bytes.
        ensure!(
            parts.iter().all(Option::is_some)
                && all == frames
                && bytes == all * 8 + 68 * count as u64,
            "The stereo mix is missing or incomplete"
        );
        Ok((Self::join(parts, frames)?, count))
    }
    fn wav_parts(path: &Path, frames: u64) -> Result<Vec<Option<Piece>>> {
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
        Ok(parts)
    }
    fn piece(file: File) -> Result<Piece> {
        let reader = hound::WavReader::new(BufReader::with_capacity(128 * 1024, file))?;
        ensure!(
            reader.spec() == FORMAT,
            "The stereo mix is missing or incomplete"
        );
        Ok(Piece::Wav(reader))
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
        Ok(Self {
            parts,
            frames,
            loud: Vec::new(),
            overview: Vec::new(),
        })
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
    /// An excerpt can fill missing pieces with silence. For playback, only
    /// trust silence where the recorded master meter also showed silence.
    pub(super) fn check_replay(&mut self, rows: &[Row]) -> Result<()> {
        let quiet = |start: u32, end: u32| {
            !rows.is_empty()
                && rows.iter().all(|r| {
                    r.at >= u64::from(end)
                        || r.at + u64::from(r.n) <= u64::from(start)
                        || r.levels.master == 0.
                })
        };
        let mut at = 0u32;
        for (piece, frames) in &mut self.parts {
            let end = at.saturating_add(*frames).min(self.frames);
            if let Some(file) = piece {
                // Check the declared end without reading the whole file.
                if end > at {
                    Self::scan_piece(file, at, end - 1..end, &mut |_, s| Self::finite(s))?;
                }
            } else {
                ensure!(quiet(at, end), "Part of the recorded master is missing");
            }
            at = end;
        }
        ensure!(
            at == self.frames || quiet(at, self.frames),
            "The recorded master ends early"
        );
        Ok(())
    }
    /// Use a separate offline player and an anonymous temporary file for
    /// replay-only sets. Never seek the live player or touch its source files.
    pub fn render(
        history: Arc<History>,
        clips: HashMap<Id, Arc<Clip>>,
        mut file: File,
    ) -> Result<Self> {
        let frames = history.info.frames;
        ensure!(
            history.has_timeline(),
            "Wait for the recording timeline to load."
        );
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
    fn scan_piece(
        reader: &mut Piece,
        offset: u32,
        range: std::ops::Range<u32>,
        visit: &mut impl FnMut(u32, Stereo) -> Result<()>,
    ) -> Result<()> {
        let reader = match reader {
            Piece::Wav(wav) => wav,
            Piece::Packed(all) => {
                let mut at = range.start;
                while at < range.end {
                    let block = all.from(at - offset)?;
                    let n = block.len().min((range.end - at) as usize);
                    for (s, n) in block[..n].iter().zip(at..) {
                        visit(n, *s)?;
                    }
                    at += n as u32;
                }
                return Ok(());
            }
        };
        reader.seek(range.start - offset)?;
        let mut samples = reader.samples::<f32>();
        for n in range {
            let s = [
                samples.next().context("Missing left sample")??,
                samples.next().context("Missing right sample")??,
            ];
            visit(n, s)?;
        }
        Ok(())
    }
    fn finite(s: Stereo) -> Result<()> {
        ensure!(
            s.iter().all(|x| x.is_finite()),
            "Invalid sample in the master"
        );
        Ok(())
    }

    pub(super) fn scan(
        &mut self,
        start: u32,
        end: u32,
        mut visit: impl FnMut(u32, Stereo) -> Result<()>,
    ) -> Result<()> {
        self.scan_any(start, end, |n, s| {
            Self::finite(s)?;
            visit(n, s)
        })
    }
    /// Also samples that nothing could play.
    fn scan_any(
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
                let range = start.max(offset)..end.min(next);
                if let Some(reader) = reader {
                    Self::scan_piece(reader, offset, range, &mut visit)?;
                } else {
                    for n in range {
                        visit(n, [0.; 2])?;
                    }
                }
            }
            offset = next;
        }
        for n in start.max(offset)..end {
            visit(n, [0.; 2])?;
        }
        Ok(())
    }
    /// Append up to `count` frames, whatever they hold.
    pub(super) fn load(&mut self, at: u32, count: usize, out: &mut Vec<Stereo>) -> Result<()> {
        let end = at.saturating_add(count as u32).min(self.frames);
        self.scan_any(at, end, |_, s| {
            out.push(s);
            Ok(())
        })
    }
    pub fn wave(&mut self, start: u32, end: u32) -> Result<Vec<[u8; 4]>> {
        if start == 0 && end == self.frames && !self.overview.is_empty() {
            return Ok(self.overview.clone());
        }
        ensure!(
            start < end && end <= self.frames,
            "Choose a section of this recording"
        );
        self.bins(start, end, (end - start).div_ceil(2000) as usize)
    }
    /// Part of a wave: one bin for every `stride` frames.
    pub fn bins(&mut self, start: u32, end: u32, stride: usize) -> Result<Vec<[u8; 4]>> {
        let mut wave = Wave::new(stride);
        self.scan(start, end, |_, frame| wave.push(frame))?;
        let (bins, loud) = wave.finish()?;
        if start == 0 && end == self.frames {
            self.loud = loud;
        }
        Ok(bins)
    }
    /// The loudest sample of the clip after its fades, or full scale. Once
    /// the overview is known, only loud seconds at an edge or in a fade are
    /// read again.
    pub fn peak(&mut self, sel: Selection) -> Result<f32> {
        sel.validate(self.frames)?;
        let full = sel.start + sel.fade_in..=sel.end - sel.fade_out;
        let mut peak = 1f32;
        for i in sel.start / RATE..=(sel.end - 1) / RATE {
            let start = i * RATE;
            let end = start.saturating_add(RATE).min(self.frames);
            if let Some(&loud) = self.loud.get(i as usize)
                && (loud <= peak || full.contains(&start) && full.contains(&end))
            {
                peak = peak.max(loud);
                continue;
            }
            self.scan(sel.start.max(start), sel.end.min(end), |at, s| {
                peak = peak.max(s[0].abs().max(s[1].abs()) * sel.fade(at));
                Ok(())
            })?;
        }
        Ok(peak)
    }
    /// Part of the clip as `write` saves it, before rounding to 16 bits.
    pub fn read(
        &mut self,
        sel: Selection,
        peak: f32,
        part: std::ops::Range<u32>,
        out: &mut Vec<Stereo>,
    ) -> Result<()> {
        self.scan(part.start, part.end, |at, s| {
            let gain = sel.fade(at) / peak;
            out.push(s.map(|v| v * gain));
            Ok(())
        })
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
    /// The whole mix as float WAV. Past the 4 GB one file can hold, the rest
    /// goes to `-2.wav` and on. Each appears under its name once complete.
    pub fn save_wav(&mut self, path: &Path) -> Result<()> {
        let name = path.file_stem().context("Missing file name")?;
        let name = name.to_string_lossy();
        // The first one last: with it, the others are there too.
        for start in (0..self.frames).step_by(PIECE_FRAMES as usize).rev() {
            let part = match start / PIECE_FRAMES as u32 {
                0 => path.to_owned(),
                n => path.with_file_name(format!("{name}-{}.wav", n + 1)),
            };
            let tmp = part.with_extension("tmp");
            let _ = fs::remove_file(&tmp);
            let end = start.saturating_add(PIECE_FRAMES as u32).min(self.frames);
            let saved = self.write_master(start, end, &tmp);
            if saved.is_err() {
                let _ = fs::remove_file(&tmp);
            }
            saved?;
            fs::rename(tmp, part)?;
        }
        Ok(())
    }
    /// Shareable stereo PCM. Attenuate only a selection that exceeds full
    /// scale after fades. Never change the original float master.
    pub fn write(&mut self, sel: Selection, file: &mut File) -> Result<f32> {
        let peak = self.peak(sel)?;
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
        .or_else(|| {
            let known = |d: &Deck| d.playing && d.ready() && !d.no_tempo;
            b.decks.iter().position(known)
        })?;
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
/// A clip on its way to the ears of this DJ only, straight from the disk.
struct Playing {
    ticket: u64,
    at: u32,
    end: u32,
    sound: Receiver<Stereo>,
    /// Preserve a short read until the window's next poll, without allocating
    /// or doing any I/O on the audio thread.
    interrupted: Option<&'static str>,
    /// Frames left until the window has to ask for the position again.
    lease: u32,
}

impl Playing {
    /// An empty queue pauses the source position. Only a closed queue or an
    /// expired lease ends this preview before its selected range runs out.
    fn sample(&mut self, filling: &mut Option<Arc<()>>) -> Stereo {
        self.lease -= 1;
        if self.lease == 0 {
            self.interrupted = Some("Preview timed out. Press Play to try again.");
            self.end = self.at;
            *filling = None;
            return [0.; 2];
        }
        match self.sound.try_recv() {
            Ok(sample) => {
                self.at += 1;
                sample
            }
            Err(TryRecvError::Empty) => [0.; 2],
            Err(TryRecvError::Disconnected) => {
                self.interrupted =
                    Some("Preview stopped. The rest of the recording could not be read.");
                self.end = self.at;
                *filling = None;
                [0.; 2]
            }
        }
    }
}

/// A local monitor after every recorder and broadcast tap. A clip never
/// takes over a playing mix or moves between outputs.
#[derive(Default)]
pub struct ClipPlayer {
    now: Option<Playing>,
    phones: bool,
    filling: Option<Arc<()>>,
    last: Stereo,
    /// What a cut off clip leaves behind, gone within 12 ms.
    rest: Stereo,
}
impl ClipPlayer {
    /// A closed or unresponsive window must not leave a monitor playing.
    const LEASE: u32 = 15 * RATE;
    /// `sound` carries the frames from `part.start` on. A worker fills it.
    /// Returns the sound it replaces, to drop once the device has the lock.
    pub fn play(
        &mut self,
        ticket: u64,
        part: std::ops::Range<u32>,
        sound: Receiver<Stereo>,
        phones: bool,
    ) -> Option<Receiver<Stereo>> {
        if self.phones != phones {
            self.cancel();
        }
        self.rest = self.last;
        self.phones = phones;
        self.filling = Some(Arc::new(()));
        let next = Playing {
            ticket,
            at: part.start,
            end: part.end,
            sound,
            interrupted: None,
            lease: Self::LEASE,
        };
        self.now.replace(next).map(|c| c.sound)
    }
    pub fn stop(&mut self, ticket: u64) -> Option<Receiver<Stereo>> {
        let over = self.now.take_if(|c| c.ticket == ticket)?;
        self.filling = None;
        self.rest = self.last;
        Some(over.sound)
    }
    /// A blocked reader can quit without dropping a full queue on the mixer.
    pub fn reader(&self) -> std::sync::Weak<()> {
        self.filling
            .as_ref()
            .map(Arc::downgrade)
            .unwrap_or_default()
    }
    /// Cut even the short stop tail before another device or source is heard.
    pub fn cancel(&mut self) {
        self.filling = None;
        if let Some(c) = &mut self.now
            && c.at < c.end
        {
            c.interrupted = Some("Preview stopped because the mix or audio output changed.");
            c.end = c.at;
        }
        self.last = [0.; 2];
        self.rest = [0.; 2];
    }
    pub fn on_main(&self) -> bool {
        !self.phones && (self.filling.is_some() || self.rest != [0.; 2])
    }
    pub fn on_phones(&self) -> bool {
        self.phones
    }
    /// A completed selection, an explicit Stop and a different ticket are quiet.
    pub fn interruption(&self, ticket: u64) -> Option<&'static str> {
        self.now
            .as_ref()
            .filter(|c| c.ticket == ticket)?
            .interrupted
    }
    /// The next frame to hear. None once the clip is over.
    pub fn position(&mut self, ticket: u64) -> Option<u32> {
        let c = self.now.as_mut().filter(|c| c.ticket == ticket)?;
        c.lease = Self::LEASE;
        (c.at < c.end).then_some(c.at)
    }
    pub fn mix(&mut self, out: &mut [Output], level: f32) {
        let mut now = self.now.as_mut().filter(|c| c.at < c.end);
        if now.is_none() && self.rest == [0.; 2] {
            self.filling = None;
            self.last = [0.; 2];
            return;
        }
        for frame in out {
            now = now.filter(|c| c.at < c.end);
            let sample = now
                .as_mut()
                .map_or([0.; 2], |c| c.sample(&mut self.filling));
            let bus = if self.phones {
                &mut frame.phones
            } else {
                &mut frame.master
            };
            for (ch, target) in bus.iter_mut().enumerate() {
                let rest = self.rest[ch] * 0.98;
                self.rest[ch] = if rest.abs() < 1e-5 { 0. } else { rest };
                let x = sample[ch] + self.rest[ch];
                self.last[ch] = x;
                *target = (*target + x * level).clamp(-1., 1.);
            }
        }
    }
}
