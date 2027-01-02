use super::*;
mod aiff;
mod convert;
mod decoder;
pub use decoder::{decode, decode_bounded_while, decode_deck, decode_while};
use decoder::{decode_frames, decode_into, decode_probe};
/// Maximum decoded duration at the shared room sample rate.
pub const MAX_FRAMES: usize = 90 * 60 * RATE as usize;
mod edit_list;
mod folders;
mod headers;
use headers::stream_layout;
pub use headers::{AudioHeader, header};
mod mp3;
pub(crate) mod packets;
pub use packets::decoding;
mod padding;
pub mod recording;
mod tags;
use tags::read_entry;
mod artwork;
mod ufid;
use anyhow::{Result, anyhow, bail, ensure};
pub use artwork::{COVER_LIMIT, embedded_cover};
pub use folders::{Folder, available_file, available_folder, music_folder};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
#[cfg(not(target_arch = "wasm32"))]
use std::sync::LazyLock;
use std::{
    borrow::Cow,
    fs::File,
    io::{Cursor, Read, Seek},
    ops::Range,
    path::{Path, PathBuf},
    sync::Arc,
};
use symphonia::core::{
    codecs::{CODEC_TYPE_ALAC, CODEC_TYPE_OPUS, CodecParameters, DecoderOptions},
    errors::Error,
    formats::FormatOptions,
    formats::{FormatReader, Track},
    io::{MediaSource, MediaSourceStream},
    meta::MetadataOptions,
    probe::Hint,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Id(pub [u8; 32]);
impl TryFrom<String> for Id {
    type Error = hex::FromHexError;
    fn try_from(s: String) -> Result<Self, Self::Error> {
        let mut id = Self::default();
        hex::decode_to_slice(s, &mut id.0)?;
        Ok(id)
    }
}
impl From<Id> for String {
    fn from(id: Id) -> String {
        hex::encode(id.0)
    }
}
impl std::fmt::Display for Id {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", hex::encode(self.0))
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct Marks {
    pub bpm: f64,
    pub grid: f64,
    pub cue: f64,
    pub drop: f64,
}
impl Default for Marks {
    fn default() -> Self {
        Self {
            bpm: 120.,
            grid: 0.,
            cue: 0.,
            drop: 0.,
        }
    }
}
impl Marks {
    /// A grid may lead the first available sample by up to 8 ms. Keep
    /// that virtual beat for counting, clipping only its playable position.
    pub(crate) const OPENING_SLACK: f64 = 0.008 * HZ;

    pub fn validate(&self, len: usize) -> Result<()> {
        ensure!((30.0..=360.).contains(&self.bpm), "BPM must be 30 to 360");
        ensure!(
            [self.cue, self.drop, self.grid]
                .iter()
                .all(|x| (0.0..len as f64).contains(x)),
            "Mark is outside this edit"
        );
        Ok(())
    }
    pub fn snap(&self, frame: f64) -> f64 {
        let b = beat(self.bpm);
        let at = self.grid + ((frame - self.grid) / b).round() * b;
        if (-Self::OPENING_SLACK..0.).contains(&at) {
            0.
        } else {
            at
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub id: Id,
    pub path: PathBuf,
    pub title: String,
    pub artist: String,
    pub key: String,
    pub marks: Marks,
    pub tagged: bool,
    /// A measured, linked or chosen downbeat, including an explicit zero.
    /// A BPM tag alone gives no evidence for the first downbeat.
    #[serde(default)]
    pub has_grid: bool,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub meta: std::collections::BTreeMap<String, String>,
}
impl Entry {
    pub fn label(&self) -> String {
        format!("{} / {}", self.artist, self.title)
    }
    /// The first beat is known: measured, linked or chosen.
    pub fn gridded(&self) -> bool {
        self.has_grid || self.marks.grid != 0.
    }
    /// Without one the BPM in `marks` is only the default.
    pub fn has_tempo(&self) -> bool {
        self.tagged || self.gridded()
    }
    /// A measured grid may go here. A tempo the DJ typed stays as it is.
    pub fn takes_grid(&self) -> bool {
        !self.gridded()
            && self
                .meta
                .get(Self::GRID_TRIED)
                .is_none_or(|how| how != "off")
    }
    /// Retry earlier inconclusive measurements once with the revised detector.
    pub fn wants_grid(&self) -> bool {
        let pending = match self.meta.get(Self::GRID_TRIED).map(String::as_str) {
            None | Some("uncertain") => true,
            // Only the 2:3 tag conflict can change in this pass. The fast
            // candidate spans 120 to 200 BPM and tags can be rounded.
            Some("uncertain-v2") => self.tagged && (79.0..=135.0).contains(&self.marks.bpm),
            _ => false,
        };
        !self.gridded() && pending && self.measurable()
    }
    /// Revisit inconclusive results from before the section check once.
    pub fn wants_key(&self) -> bool {
        self.key.trim().is_empty()
            && matches!(
                self.meta.get(Self::KEY_TRIED).map(String::as_str),
                None | Some("uncertain")
            )
            && self.measurable()
    }
    pub const GRID_TRIED: &str = "GridAnalysis";
    pub const GRID_UNCERTAIN: &str = "uncertain-v3";
    pub const KEY_TRIED: &str = "KeyAnalysis";
    /// `Clip::loudness` in LUFS, or why there is none.
    pub const LOUDNESS: &str = "Loudness";
    pub fn loudness(&self) -> Option<f32> {
        self.meta.get(Self::LOUDNESS)?.parse().ok()
    }
    pub fn wants_loudness(&self) -> bool {
        !self.meta.contains_key(Self::LOUDNESS) && self.measurable()
    }
    /// The sound is the same as in `old`.
    pub fn inherit_loudness(&mut self, old: &Entry) {
        if let Some(value) = old.meta.get(Self::LOUDNESS) {
            self.meta.insert(Self::LOUDNESS.into(), value.clone());
        }
    }
    /// Keep what was measured, or that it was tried. True when the row changed.
    pub fn keep_loudness(&mut self, found: Option<f32>) -> bool {
        let new = !self.meta.contains_key(Self::LOUDNESS);
        if new {
            let value = found.map_or("unknown".into(), |x| format!("{x:.2}"));
            self.meta.insert(Self::LOUDNESS.into(), value);
        }
        new
    }
    /// Seconds: no jingle, and no recording of a whole night.
    pub const MEASURED: (f64, f64) = (24., 1600.);
    fn measurable(&self) -> bool {
        self.meta
            .get("TotalTime")
            .and_then(|v| v.parse::<f64>().ok())
            .is_none_or(|n| n == 0. || (Self::MEASURED.0..=Self::MEASURED.1).contains(&n))
    }
}
#[derive(Debug)]
pub struct Clip {
    pub id: Id,
    mp3_trim: Option<mp3::Trim>,
    pub data: Vec<Stereo>,
    /// Overview and close-up waveforms share a bounded set of measured bins.
    /// Bytes are peak, bass, body and treble with square-root compression.
    pub peaks: Vec<[u8; 4]>,
    /// Highest and lowest point of the sound in the middle of each of those
    /// bins, as signed square roots around 128.
    pub swings: Vec<[u8; 2]>,
    /// Frames that are silent or missing because the file is damaged.
    pub lost: usize,
    pages: Option<RoomPages>,
    pub(crate) detail: detail::Store,
    loudness: std::sync::OnceLock<Option<f32>>,
}
#[cfg(not(target_arch = "wasm32"))]
type Sound = (Vec<Stereo>, Option<RoomPages>, detail::Store);
/// Windows needs 1 to 3 ms for every minute of a track to take its memory
/// back, and the last to hold one is often the sound thread.
#[cfg(not(target_arch = "wasm32"))]
static FREE: LazyLock<crossbeam_channel::Sender<Sound>> = LazyLock::new(|| {
    let (tx, rx) = crossbeam_channel::bounded(64);
    // Without this thread a track is freed where it was dropped.
    let _ = std::thread::Builder::new()
        .name("track-free".into())
        .spawn(move || rx.into_iter().for_each(drop));
    tx
});
#[cfg(not(target_arch = "wasm32"))]
impl Drop for Clip {
    fn drop(&mut self) {
        use std::mem::take;
        let _ = FREE.try_send((
            take(&mut self.data),
            self.pages.take(),
            take(&mut self.detail),
        ));
    }
}
/// What there is to draw of a `Clip`: its `peaks` and `swings`.
pub struct Picture<'a> {
    pub peaks: Cow<'a, [[u8; 4]]>,
    pub swings: Cow<'a, [[u8; 2]]>,
    /// No sound of a room track is missing any more.
    pub whole: bool,
}
/// Bins in one part of a waveform sent ahead of its sound.
const WAVE_BINS: usize = 8000;
enum PictureSource<'a> {
    Local(&'a Clip),
    Room(&'a RoomPages, usize),
}
impl Clip {
    pub fn new(id: Id, data: Vec<Stereo>) -> Self {
        Self::analyze(id, data, None, &|| true).expect("uninterrupted analysis")
    }
    /// What `with_wave` takes: the waveform, then the loudness.
    pub fn measured_wave(&self) -> Vec<u8> {
        let mut wave = self.wave();
        let loudness = self.find_loudness(None).unwrap_or(f32::NAN);
        wave.extend(loudness.to_le_bytes());
        wave
    }
    /// A decoded clip with its `measured_wave` from where it was decoded (the
    /// browser decodes in a Worker and hands both to the audio thread).
    pub fn with_wave(id: Id, data: Vec<Stereo>, wave: &[u8]) -> Result<Self> {
        let bins = data.len().div_ceil(Self::peak_stride(data.len()));
        let (wave, loudness) = wave
            .split_last_chunk()
            .filter(|(wave, _)| wave.len() == 6 * bins)
            .ok_or_else(|| anyhow!("Waveform does not match the audio"))?;
        let loudness = f32::from_le_bytes(*loudness);
        let (peaks, swings) = wave.split_at(4 * bins);
        Ok(Self {
            id,
            data,
            peaks: peaks.as_chunks().0.to_vec(),
            swings: swings.as_chunks().0.to_vec(),
            mp3_trim: None,
            lost: 0,
            pages: None,
            detail: Default::default(),
            loudness: Some(loudness).filter(|x| x.is_finite()).into(),
        })
    }
    pub fn peak_stride(frames: usize) -> usize {
        frames.div_ceil(64000).max(120)
    }
    fn analyze(
        id: Id,
        data: Vec<Stereo>,
        mp3_trim: Option<mp3::Trim>,
        current: &dyn Fn() -> bool,
    ) -> Result<Self> {
        // Start the thread here, never on the sound thread.
        #[cfg(not(target_arch = "wasm32"))]
        LazyLock::force(&FREE);
        let stride = Self::peak_stride(data.len());
        let peaks = Self::bands(&data, stride, current)?;
        let swings = Self::swings(&data, stride);
        Ok(Self {
            id,
            data,
            peaks,
            swings,
            mp3_trim,
            lost: 0,
            pages: None,
            detail: Default::default(),
            loudness: Default::default(),
        })
    }
    /// Local copies (including an adopted track) and exact pictures sent by
    /// another computer can lend their bins. Only a room outline needs filling.
    fn picture_source(&self) -> PictureSource<'_> {
        let Some(p) = &self.pages else {
            return PictureSource::Local(self);
        };
        if let Some(own) = p.own.get() {
            return own.picture_source();
        }
        let n = p.frames.div_ceil(Self::peak_stride(p.frames));
        if self.peaks.len() == n && self.swings.len() == n {
            PictureSource::Local(self)
        } else {
            PictureSource::Room(p, n)
        }
    }

    /// A room track shows its supplier's outline where the sound is not here yet.
    pub fn picture(&self) -> Picture<'_> {
        match self.picture_source() {
            PictureSource::Local(clip) => Picture {
                peaks: (&clip.peaks).into(),
                swings: (&clip.swings).into(),
                whole: true,
            },
            PictureSource::Room(p, n) => {
                let mut peaks = vec![[0; 4]; n];
                let mut swings = vec![[0; 2]; n];
                let whole = self.draw_pages(p, &mut peaks, &mut swings);
                Picture {
                    peaks: peaks.into(),
                    swings: swings.into(),
                    whole,
                }
            }
        }
    }
    /// Write measured pages and the remaining outline directly into the final
    /// buffer. A worker may install a page during the copy. Report only the
    /// measurements actually included in this picture.
    fn draw_pages(&self, p: &RoomPages, peaks: &mut [[u8; 4]], swings: &mut [[u8; 2]]) -> bool {
        let stride = Self::peak_stride(p.frames);
        let n = peaks.len();
        let mut whole = true;
        let mut first = 0;
        for (i, page) in p.bins.iter().enumerate() {
            let end = (((i + 1) * PAGE).div_ceil(stride)).min(n);
            if let Some((a, b)) = page.get() {
                peaks[first..end].copy_from_slice(a);
                swings[first..end].copy_from_slice(b);
                first = end;
            }
            while first < end {
                let part = first / WAVE_BINS;
                let stop = ((part + 1) * WAVE_BINS).min(end);
                // The supplier's own waveform, where it came ahead of the sound.
                if let Some((a, b)) = p.sent[part].get() {
                    let from = first % WAVE_BINS;
                    let to = from + stop - first;
                    peaks[first..stop].copy_from_slice(&a[from..to]);
                    swings[first..stop].copy_from_slice(&b[from..to]);
                } else {
                    whole = false;
                    self.draw_outline(first..stop, peaks, swings);
                }
                first = stop;
            }
        }
        whole
    }
    /// Expand each preview bin as a run. Its group can straddle a page
    /// boundary, or contain one fewer sample than its neighbour.
    fn draw_outline(&self, bins: Range<usize>, peaks: &mut [[u8; 4]], swings: &mut [[u8; 2]]) {
        let n = peaks.len();
        let count = self.peaks.len().max(1);
        let mut first = bins.start;
        let mut group = first * count / n;
        while first < bins.end {
            let stop = ((group + 1) * n).div_ceil(count).min(bins.end);
            let peak = self.peaks.get(group).copied().unwrap_or_default();
            let reach = (u16::from(peak[0]) * 127 / 255) as u8;
            peaks[first..stop].fill(peak);
            swings[first..stop].fill([128 + reach, 128 - reach]);
            first = stop;
            group += 1;
        }
    }
    /// `picture` as the window reads it. Four bytes for each bin, then two for
    /// each bin, and one more at the end while sound is still on its way.
    pub fn wave(&self) -> Vec<u8> {
        match self.picture_source() {
            PictureSource::Local(clip) => {
                [clip.peaks.as_flattened(), clip.swings.as_flattened()].concat()
            }
            PictureSource::Room(p, n) => {
                let mut out = vec![0; 6 * n + 1];
                let (peaks, swings) = out.split_at_mut(4 * n);
                if self.draw_pages(p, peaks.as_chunks_mut().0, swings.as_chunks_mut().0) {
                    out.pop();
                }
                out
            }
        }
    }
    /// Optional desktop view for a zoomed waveform. Keep the analysis bins,
    /// controller displays and transfer format independent of screen detail.
    /// Compute off the audio thread and cap the extra trace at 1,024,000 bytes.
    pub fn display_wave(&self) -> Vec<u8> {
        if let Some(pages) = &self.pages {
            if let Some(own) = pages.own.get() {
                return own.display_wave();
            }
            let mut out = self.wave();
            // The waveform can be complete before the sound. This computer's
            // own copy may still bring the finer trace, so ask again.
            if out.len().is_multiple_of(6) && pages.pages.iter().any(|p| p.get().is_none()) {
                out.push(1);
            }
            return out;
        }
        if self.data.is_empty() || self.peaks.is_empty() {
            return self.wave();
        }
        let stride = self.data.len().div_ceil(512_000).max(36);
        let mut out =
            Vec::with_capacity(8 + self.peaks.len() * 6 + 2 * self.data.len().div_ceil(stride));
        out.extend(b"SWV\x01");
        out.extend((self.peaks.len() as u32).to_le_bytes());
        out.extend_from_slice(self.peaks.as_flattened());
        out.extend_from_slice(self.swings.as_flattened());
        for samples in self.data.chunks(stride) {
            out.extend(Self::extremes(samples));
        }
        out
    }
    /// As far up as down, for an outline without the sound.
    pub fn even_swings(peaks: &[[u8; 4]]) -> Vec<[u8; 2]> {
        peaks
            .iter()
            .map(|p| (u16::from(p[0]) * 127 / 255) as u8)
            .map(|reach| [128 + reach, 128 - reach])
            .collect()
    }
    /// Re-analyze only the visible part of a long file for close editing.
    pub fn window_peaks(&self, start: usize, end: usize) -> Result<Vec<[u8; 4]>> {
        ensure!(
            start < end && end <= self.data.len(),
            "Choose a local section of the track"
        );
        let n = end - start;
        if n > RATE as usize * 32 {
            let stride = Self::peak_stride(self.data.len());
            let bins = &self.peaks[start / stride..end.div_ceil(stride)];
            let step = bins.len().div_ceil(2400);
            return Ok(bins
                .chunks(step)
                .map(|part| {
                    std::array::from_fn(|i| {
                        if i == 0 {
                            return part.iter().map(|b| b[0]).max().unwrap_or_default();
                        }
                        // Packed bands are square roots of RMS. Combine power,
                        // keeping a single brief hit from filling a long bin.
                        let power = part.iter().map(|b| f64::from(b[i]).powi(4)).sum::<f64>();
                        (power / part.len() as f64).sqrt().sqrt().round() as u8
                    })
                })
                .collect());
        }
        Self::bands(&self.data[start..end], n.div_ceil(2000), &|| true)
    }
    fn extremes(samples: &[Stereo]) -> [u8; 2] {
        let pack = |x: f32| (128. + (x / 2.).abs().sqrt().copysign(x) * 127.).round() as u8;
        let (mut top, mut bottom) = (f32::MIN, f32::MAX);
        for [l, r] in samples {
            top = top.max(l + r);
            bottom = bottom.min(l + r);
        }
        [pack(top), pack(bottom)]
    }
    pub(crate) fn swings(data: &[Stereo], stride: usize) -> Vec<[u8; 2]> {
        // Rekordbox's RGB columns look like about 1.75 ms of sound each. The
        // whole bin would fill the gaps between hits and bass cycles.
        const GLIMPSE: usize = 84;
        data.chunks(stride)
            .map(|chunk| {
                let skip = chunk.len().saturating_sub(GLIMPSE) / 2;
                Self::extremes(&chunk[skip..chunk.len().min(skip + GLIMPSE)])
            })
            .collect()
    }
    pub(crate) fn bands(
        data: &[Stereo],
        stride: usize,
        current: &dyn Fn() -> bool,
    ) -> Result<Vec<[u8; 4]>> {
        let mut low = [0f32; 2];
        let mut body = [0f32; 2];
        let mut peaks = Vec::with_capacity(data.len().div_ceil(stride));
        for chunk in data.chunks(stride) {
            ensure!(current(), "Selection changed");
            let mut peak = 0.0f32;
            let mut energy = [0.0f32; 3];
            for sample in chunk {
                for (i, &x) in sample.iter().enumerate() {
                    low[i] += 0.020727342 * (x - low[i]);
                    body[i] += 0.2502384 * (x - body[i]);
                    peak = peak.max(x.abs());
                    energy[0] += low[i].powi(2);
                    energy[1] += (body[i] - low[i]).powi(2);
                    energy[2] += (x - body[i]).powi(2);
                }
            }
            let pack = |x: f32| (x.sqrt() * 255.).round() as u8;
            let e = energy.map(|x| pack((x / (2 * chunk.len()) as f32).sqrt()));
            peaks.push([pack(peak), e[0], e[1], e[2]]);
        }
        Ok(peaks)
    }
}

fn source(
    path: &Path,
    current: &dyn Fn() -> bool,
) -> Result<(Id, symphonia::core::probe::ProbeResult)> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    loop {
        ensure!(current(), "Selection changed");
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    file.rewind()?;
    Ok((Id(hash.finalize().into()), probe_file(file, path)?))
}

fn probe_file(file: File, path: &Path) -> Result<symphonia::core::probe::ProbeResult> {
    probe_source(Box::new(file), path)
}
pub(crate) fn probe_source(
    source: Box<dyn MediaSource>,
    path: &Path,
) -> Result<symphonia::core::probe::ProbeResult> {
    probe_with_art_limit(source, path, 2_000_000)
}

fn probe_with_art_limit(
    source: Box<dyn MediaSource>,
    path: &Path,
    image_bytes: usize,
) -> Result<symphonia::core::probe::ProbeResult> {
    let mut hint = Hint::new();
    if let Some(s) = path.extension().and_then(|s| s.to_str()) {
        hint.with_extension(s);
    }
    let src = MediaSourceStream::new(source, Default::default());
    let probe = symphonia::default::get_probe().format(
        &hint,
        src,
        &FormatOptions {
            enable_gapless: true,
            ..Default::default()
        },
        &MetadataOptions {
            limit_visual_bytes: symphonia::core::meta::Limit::Maximum(image_bytes),
            ..Default::default()
        },
    );
    probe.map_err(|e| match e {
        // Nothing in the file looks like audio, or it stops in its header.
        Error::Unsupported("core (probe): no suitable format reader found") => {
            anyhow!(packets::DAMAGED)
        }
        Error::IoError(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
            anyhow!(packets::DAMAGED)
        }
        e => e.into(),
    })
}

fn audio_track(format: &dyn FormatReader) -> Result<&Track> {
    format
        .tracks()
        .iter()
        .find(|track| {
            let codec = track.codec_params.codec;
            codec == CODEC_TYPE_OPUS || symphonia::default::get_codecs().get_codec(codec).is_some()
        })
        .ok_or_else(|| anyhow!("No supported audio stream"))
}
pub fn music_file(path: &Path) -> bool {
    // Both resource forks and the download worker's staging files retain
    // the track extension. Neither belongs in a collection scan.
    if path.file_name().is_some_and(|n| {
        let name = n.to_string_lossy();
        name.starts_with("._") || name.starts_with(".selecta-receiving-")
    }) {
        return false;
    }
    path.extension().is_some_and(|s| {
        matches!(
            s.to_string_lossy().to_ascii_lowercase().as_str(),
            "wav"
                | "wave"
                | "flac"
                | "mp3"
                | "mp2"
                | "mp1"
                | "mpa"
                | "aif"
                | "aiff"
                | "aifc"
                | "m4a"
                | "m4b"
                | "aac"
                | "alac"
                | "ogg"
                | "oga"
                | "opus"
                | "caf"
                | "mka"
                | "mkv"
                | "webm"
                | "mp4"
        )
    })
}
/// Read only the container and tags. Treat this as a search hint until a
/// cancellable full scan has bound it to exact bytes.
pub fn inspect_tags(path: &Path) -> Result<Entry> {
    read_entry(
        path,
        Id::default(),
        probe_file(File::open(path)?, path)?,
        size(path),
    )
}

pub fn scan_while(path: &Path, current: &dyn Fn() -> bool) -> Result<Entry> {
    let (id, probe) = source(path, current)?;
    read_entry(path, id, probe, size(path))
}

pub fn scan(path: &Path) -> Result<Entry> {
    scan_while(path, &|| true)
}

/// Check filenames and tags before hashing a whole file in a large mixed
/// folder. The provisional, unidentified entry never reaches the library.
/// Recheck the predicate against the final file in case the path changed.
pub fn scan_matching(
    path: &Path,
    matches: impl Fn(&Entry) -> bool,
    current: &dyn Fn() -> bool,
) -> Result<Option<Entry>> {
    ensure!(current(), "Selection changed");
    if !matches(&inspect_tags(path)?) {
        return Ok(None);
    }
    let (id, probe) = source(path, current)?;
    let entry = read_entry(path, id, probe, size(path))?;
    ensure!(current(), "Selection changed");
    Ok(matches(&entry).then_some(entry))
}

fn size(path: &Path) -> Option<u64> {
    path.metadata().ok().map(|m| m.len())
}
/// The browser reads a picked file into memory. These formats need nothing
/// but the bytes: AIFF, M4A and Opus reread the file for their framing.
fn in_memory(name: &Path) -> Result<()> {
    let ext = name.extension().unwrap_or_default().to_string_lossy();
    ensure!(
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "wav" | "wave" | "flac" | "mp3"
        ),
        "Use WAV, FLAC or MP3 files"
    );
    Ok(())
}
/// `scan` for a file read into memory: the same edit ID (SHA-256 of the
/// bytes), tags and fields. `name` is the file's name or relative path.
pub fn scan_bytes(name: &Path, bytes: Vec<u8>) -> Result<Entry> {
    in_memory(name)?;
    let id = Id(Sha256::digest(&bytes).into());
    let size = Some(bytes.len() as u64);
    read_entry(
        name,
        id,
        probe_source(Box::new(Cursor::new(bytes)), name)?,
        size,
    )
}
/// `decode_while` for a file read into memory: the same samples and peaks.
pub fn decode_bytes(
    entry: &Entry,
    bytes: Vec<u8>,
    current: &dyn Fn() -> bool,
) -> Result<Arc<Clip>> {
    in_memory(&entry.path)?;
    ensure!(current(), "Selection changed");
    let id = Id(Sha256::digest(&bytes).into());
    let probe = probe_source(Box::new(Cursor::new(bytes)), &entry.path)?;
    let full = decode_probe(
        entry,
        id,
        probe,
        convert::Convert::bounded(MAX_FRAMES),
        current,
    )?;
    full.clip(entry.id, current)
}

/// Check the hash, packet stream, duration and marks without retaining a copy
/// of the recording in memory or generating waveforms. A damaged file fails:
/// a download can be fetched again.
pub fn verified_frames_while(entry: &Entry, current: &dyn Fn() -> bool) -> Result<usize> {
    let audio = decode_frames(entry, 0..0, current)?;
    ensure!(audio.lost == 0, packets::DAMAGED);
    Ok(audio.frames)
}

/// The same check for the owner's own copy, which plays as it is.
pub fn playable_frames(entry: &Entry) -> Result<usize> {
    Ok(decode_frames(entry, 0..0, &|| true)?.frames)
}

/// Short audio for a private comparison. The caller cannot submit it as
/// the original recording to the mixer or share it in the room.
#[derive(Clone)]
pub struct FileExcerpt {
    pub(crate) clip: Arc<Clip>,
    start: u32,
    frames: usize,
}

impl FileExcerpt {
    pub(crate) const LIMIT: u32 = 12 * RATE;

    pub fn decode(entry: &Entry, start: u32, current: &dyn Fn() -> bool) -> Result<Self> {
        ensure!(
            (start as usize) < MAX_FRAMES,
            "Choose a point inside this recording"
        );
        let end = start.saturating_add(Self::LIMIT);
        let audio = decode_frames(entry, start as usize..end as usize, current)?;
        ensure!(
            !audio.data.is_empty(),
            "Choose a point inside this recording"
        );
        let cut = SampleCut {
            source: entry.id,
            start,
            end: end.min(audio.frames as u32),
        };
        Ok(Self {
            clip: Arc::new(Clip {
                id: cut.id(),
                mp3_trim: None,
                data: audio.data,
                peaks: Vec::new(),
                swings: Vec::new(),
                lost: 0,
                pages: None,
                detail: Default::default(),
                loudness: Default::default(),
            }),
            start,
            frames: audio.frames,
        })
    }

    pub fn start(&self) -> u32 {
        self.start
    }

    pub fn frames(&self) -> usize {
        self.frames
    }
}

struct Decoded {
    mp3_trim: Option<mp3::Trim>,
    pub data: Vec<Stereo>,
    pub frames: usize,
    lost: usize,
}
impl Decoded {
    fn clip(self, id: Id, current: &dyn Fn() -> bool) -> Result<Arc<Clip>> {
        let mut clip = Clip::analyze(id, self.data, self.mp3_trim, current)?;
        clip.lost = self.lost;
        Ok(Arc::new(clip))
    }
}

#[inline]
pub fn sample(raw: &[Stereo], pos: f64) -> Stereo {
    let index = pos as usize;
    if index >= raw.len() || pos < 0. {
        return [0.; 2];
    }
    let a = raw[index];
    let b = raw[(index + 1).min(raw.len() - 1)];
    let f = (pos - index as f64) as f32;
    [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]
}

// A page is one quarter second on the mix clock. A remote clip advertises its
// true duration even when only the pages surrounding the playhead have arrived.
// Once published, samples never move or change beneath a running DSP reader.
pub const PAGE: usize = RATE as usize / 4;
type PageBins = (Vec<[u8; 4]>, Vec<[u8; 2]>);
#[derive(Debug)]
struct RoomPages {
    frames: usize,
    pages: Vec<std::sync::OnceLock<Box<[Stereo]>>>,
    /// This computer's own decode of the same audio. See `adopt`.
    own: std::sync::OnceLock<Arc<Clip>>,
    /// `peaks` and `swings` of the bins that start in each page.
    bins: Vec<std::sync::OnceLock<PageBins>>,
    /// The supplier's `peaks` and `swings`, `WAVE_BINS` at a time.
    sent: Vec<std::sync::OnceLock<PageBins>>,
    misses: std::sync::atomic::AtomicU64,
}
impl Clip {
    /// In LUFS, once `find_loudness` ran. Never measures, so any thread may ask.
    pub fn loudness(&self) -> Option<f32> {
        self.loudness.get().copied().flatten()
    }
    /// Take the loudness this recording is known to have, or measure it.
    pub fn find_loudness(&self, known: Option<f32>) -> Option<f32> {
        *self
            .loudness
            .get_or_init(|| known.or_else(|| loudness::measure(&self.data)))
    }
    /// How many parts the waveform of a track this long travels in.
    pub fn wave_parts(frames: usize) -> usize {
        Self::bins(frames).div_ceil(WAVE_BINS)
    }
    fn bins(frames: usize) -> usize {
        frames.div_ceil(Self::peak_stride(frames))
    }
    /// The part that shows this frame.
    pub fn wave_part_at(frames: usize, at: usize) -> usize {
        at.min(frames.saturating_sub(1)) / Self::peak_stride(frames) / WAVE_BINS
    }
    /// One part of the finished waveform, if this computer has all of it.
    pub fn wave_part(&self, part: usize) -> Option<Vec<u8>> {
        let picture = self.picture();
        let from = part.checked_mul(WAVE_BINS)?;
        let to = (from + WAVE_BINS).min(picture.peaks.len());
        (picture.whole && from < to).then(|| {
            let peaks = picture.peaks[from..to].as_flattened();
            [peaks, picture.swings[from..to].as_flattened()].concat()
        })
    }
    /// A part of the supplier's waveform arrived.
    pub fn publish_wave(&self, part: usize, bytes: &[u8]) -> Result<()> {
        let p = self
            .pages
            .as_ref()
            .ok_or_else(|| anyhow!("Cannot change a local track"))?;
        let from = part.saturating_mul(WAVE_BINS);
        let count = Self::bins(p.frames).saturating_sub(from).min(WAVE_BINS);
        ensure!(
            count > 0 && bytes.len() == 6 * count,
            "Invalid waveform part"
        );
        let (peaks, swings) = bytes.split_at(4 * count);
        // A reconnect can bring the same part again.
        let _ = p.sent[part].set((peaks.as_chunks().0.into(), swings.as_chunks().0.into()));
        Ok(())
    }
    pub fn paged(id: Id, frames: usize, peaks: Vec<[u8; 4]>) -> Result<Self> {
        ensure!((1..=MAX_FRAMES).contains(&frames), "Invalid room duration");
        #[cfg(not(target_arch = "wasm32"))]
        LazyLock::force(&FREE);
        Ok(Self {
            id,
            data: vec![],
            mp3_trim: None,
            peaks,
            swings: Vec::new(),
            lost: 0,
            detail: Default::default(),
            loudness: Default::default(),
            pages: Some(RoomPages {
                frames,
                pages: (0..frames.div_ceil(PAGE))
                    .map(|_| Default::default())
                    .collect(),
                own: Default::default(),
                bins: (0..frames.div_ceil(PAGE))
                    .map(|_| Default::default())
                    .collect(),
                sent: (0..Self::wave_parts(frames))
                    .map(|_| Default::default())
                    .collect(),
                misses: Default::default(),
            }),
        })
    }
    pub fn frames(&self) -> usize {
        self.pages.as_ref().map_or(self.data.len(), |p| p.frames)
    }
    pub fn remote(&self) -> bool {
        self.pages.is_some()
    }
    /// Some of its audio may still be missing.
    pub fn arriving(&self) -> bool {
        self.pages.as_ref().is_some_and(|p| p.own.get().is_none())
    }
    pub fn page(&self, i: usize) -> Option<&[Stereo]> {
        if let Some(p) = &self.pages {
            let sent = p.pages.get(i)?.get().map(AsRef::as_ref);
            return sent.or_else(|| p.own.get()?.page(i));
        }
        let start = i.checked_mul(PAGE)?;
        (start < self.data.len()).then(|| &self.data[start..(start + PAGE).min(self.data.len())])
    }
    pub fn publish(&self, i: usize, data: Box<[Stereo]>) -> Result<()> {
        let p = self
            .pages
            .as_ref()
            .ok_or_else(|| anyhow!("Cannot change a local track"))?;
        ensure!(
            i < p.pages.len()
                && data.len() == (p.frames - i * PAGE).min(PAGE)
                && data.iter().flatten().all(|x| x.is_finite()),
            "Invalid audio page"
        );
        p.pages[i]
            .set(data)
            .map_err(|_| anyhow!("Page already installed"))
    }
    /// Whether every page that arrived has the same samples in `own`, to the
    /// bit.
    pub fn agrees(&self, own: &Clip) -> bool {
        self.pages.as_ref().is_some_and(|p| {
            p.pages.iter().enumerate().all(|(i, sent)| {
                let (Some(sent), Some(own)) = (sent.get(), own.page(i)) else {
                    return sent.get().is_none();
                };
                let same = |(a, b): (&f32, &f32)| a.to_bits() == b.to_bits();
                sent.len() == own.len() && sent.iter().flatten().zip(own.iter().flatten()).all(same)
            })
        })
    }
    /// Page `i` has arrived: measure what `picture` can now draw. Listeners
    /// only draw the outline and skip this.
    pub fn measure(&self, i: usize) {
        let Some(p) = &self.pages else { return };
        for near in i.saturating_sub(1)..=(i + 1).min(p.pages.len() - 1) {
            self.measure_page(p, near);
        }
    }
    /// Once a page and its neighbours are here, its bins come out exactly as
    /// from the whole file: the band filters forget sound older than the run-up.
    fn measure_page(&self, p: &RoomPages, i: usize) {
        const RUN_UP: usize = 2048;
        let around = i.saturating_sub(1)..=(i + 1).min(p.pages.len() - 1);
        if p.bins[i].get().is_some()
            || p.sent.iter().all(|part| part.get().is_some())
            || around.into_iter().any(|n| self.page(n).is_none())
        {
            return;
        }
        let stride = Self::peak_stride(p.frames);
        let bin = |page: usize| (page * PAGE).div_ceil(stride);
        let skip = RUN_UP.div_ceil(stride).min(bin(i));
        let sound: Vec<_> = ((bin(i) - skip) * stride..(bin(i + 1) * stride).min(p.frames))
            .map(|n| self.frame(n))
            .collect();
        let peaks = Self::bands(&sound, stride, &|| true).expect("uninterrupted analysis");
        let swings = Self::swings(&sound, stride);
        let _ = p.bins[i].set((peaks[skip..].to_vec(), swings[skip..].to_vec()));
    }
    /// Fill every page still missing from a local decode. The caller has
    /// proved with `fingerprint` or `agrees` that both hold the same samples.
    pub fn adopt(&self, own: Arc<Clip>) -> Result<()> {
        let p = self
            .pages
            .as_ref()
            .ok_or_else(|| anyhow!("Cannot change a local track"))?;
        ensure!(
            !own.remote() && own.data.len() == p.frames,
            "Not the same track"
        );
        p.own.set(own).map_err(|_| anyhow!("Already installed"))
    }
    /// One hash over every decoded sample, exact to the bit. Two builds that
    /// decode a file differently get different hashes.
    pub fn fingerprint(&self, current: &dyn Fn() -> bool) -> Result<Id> {
        ensure!(!self.data.is_empty(), "Choose a local track");
        let mut hash = Sha256::new();
        let mut bytes = Vec::with_capacity(PAGE * 8);
        for part in self.data.chunks(PAGE) {
            ensure!(current(), "Selection changed");
            bytes.clear();
            for x in part.iter().flatten() {
                ensure!(x.is_finite(), "Invalid audio samples");
                bytes.extend(x.to_le_bytes());
            }
            hash.update(&bytes);
        }
        Ok(Id(hash.finalize().into()))
    }
    pub fn misses(&self) -> u64 {
        self.pages
            .as_ref()
            .map_or(0, |p| p.misses.load(std::sync::atomic::Ordering::Relaxed))
    }
    #[inline]
    pub fn frame(&self, i: usize) -> Stereo {
        let Some(p) = &self.pages else {
            return self.data.get(i).copied().unwrap_or_default();
        };
        if i >= p.frames {
            return [0.; 2];
        }
        if let Some(page) = p.pages[i / PAGE].get() {
            return page[i % PAGE];
        }
        if let Some(own) = p.own.get() {
            return own.data[i];
        }
        p.misses.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        [0.; 2]
    }
    #[inline]
    pub fn sample(&self, pos: f64) -> Stereo {
        if self.pages.is_none() {
            return sample(&self.data, pos);
        }
        let index = pos as usize;
        if index >= self.frames() || pos < 0. {
            return [0.; 2];
        }
        let a = self.frame(index);
        let f = (pos - index as f64) as f32;
        if index + 1 == self.frames() || f == 0. {
            return a;
        }
        let b = self.frame(index + 1);
        [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]
    }
}
