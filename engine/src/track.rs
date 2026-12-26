use super::*;
mod aiff;
mod convert;
/// Maximum decoded duration at the shared room sample rate.
pub const MAX_FRAMES: usize = 90 * 60 * RATE as usize;
mod edit_list;
mod folders;
mod mp3;
mod padding;
pub mod recording;
use anyhow::{Result, anyhow, bail, ensure};
pub use folders::{Folder, available_file, available_folder, music_folder};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Cursor, Read, Seek},
    ops::Range,
    path::{Path, PathBuf},
    sync::Arc,
};
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{CODEC_TYPE_ALAC, CODEC_TYPE_OPUS, CodecParameters, DecoderOptions},
    errors::Error,
    formats::FormatOptions,
    formats::{FormatReader, Track},
    io::{MediaSource, MediaSourceStream},
    meta::{MetadataOptions, StandardTagKey},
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
    #[serde(default, skip_serializing_if = "zero_offset")]
    pub bar_offset: u8,
    #[serde(default, skip_serializing_if = "zero_offset")]
    pub phrase_offset: u8,
    pub bpm: f64,
    pub grid: f64,
    pub cue: f64,
    pub drop: f64,
}
fn zero_offset(n: &u8) -> bool {
    *n == 0
}
impl Default for Marks {
    fn default() -> Self {
        Self {
            bar_offset: 0,
            phrase_offset: 0,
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

    /// On grids without a chosen phrase origin, the first stored downbeat
    /// can be bar two because bar one fell just before the file. Rewind one
    /// bar modulo the 16-bar phrase without moving any later grid lines.
    pub fn for_phrase_analysis(mut self) -> Self {
        let opening = self.grid - 4. * beat(self.bpm);
        if self.bar_offset == 0
            && self.phrase_offset == 0
            && (-Self::OPENING_SLACK..0.).contains(&opening)
        {
            self.bar_offset = 3;
            self.phrase_offset = 3;
        }
        self
    }

    pub fn validate(&self, len: usize) -> Result<()> {
        ensure!(
            self.bar_offset < 4 && self.phrase_offset < 4,
            "Phrase offsets must be 0 to 3"
        );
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

#[derive(Debug, Clone, Serialize, Deserialize)]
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
    /// bins, as signed square roots around 128. Empty when this computer did
    /// not measure the audio.
    pub swings: Vec<[u8; 2]>,
    pages: Option<RoomPages>,
    pub(crate) detail: detail::Store,
}
impl Clip {
    pub fn new(id: Id, data: Vec<Stereo>) -> Self {
        Self::analyze(id, data, None, &|| true).expect("uninterrupted analysis")
    }
    /// A decoded clip with the peaks measured where it was decoded (the
    /// browser decodes in a Worker and hands both to the audio thread).
    pub fn with_peaks(id: Id, data: Vec<Stereo>, peaks: Vec<[u8; 4]>) -> Result<Self> {
        ensure!(
            peaks.len() == data.len().div_ceil(Self::peak_stride(data.len())),
            "Waveform does not match the audio"
        );
        Ok(Self {
            id,
            data,
            peaks,
            swings: Vec::new(),
            mp3_trim: None,
            pages: None,
            detail: Default::default(),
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
        let stride = Self::peak_stride(data.len());
        let peaks = Self::bands(&data, stride, current)?;
        let swings = Self::swings(&data, stride);
        Ok(Self {
            id,
            data,
            peaks,
            swings,
            mp3_trim,
            pages: None,
            detail: Default::default(),
        })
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
    pub(crate) fn swings(data: &[Stereo], stride: usize) -> Vec<[u8; 2]> {
        // Rekordbox's RGB columns look like about 1.75 ms of sound each. The
        // whole bin would fill the gaps between hits and bass cycles.
        const GLIMPSE: usize = 84;
        let pack = |x: f32| (128. + (x / 2.).abs().sqrt().copysign(x) * 127.).round() as u8;
        data.chunks(stride)
            .map(|chunk| {
                let skip = chunk.len().saturating_sub(GLIMPSE) / 2;
                let (mut top, mut bottom) = (f32::MIN, f32::MAX);
                for [l, r] in &chunk[skip..chunk.len().min(skip + GLIMPSE)] {
                    top = top.max(l + r);
                    bottom = bottom.min(l + r);
                }
                [pack(top), pack(bottom)]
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
            limit_visual_bytes: symphonia::core::meta::Limit::Maximum(2_000_000),
            ..Default::default()
        },
    )?;
    Ok(probe)
}

/// Read the local tag only on a deck's request. Pictures never go into
/// shared track metadata, audio pages, snapshot updates or recordings.
pub fn embedded_cover(path: &Path) -> Option<Box<[u8]>> {
    use symphonia::core::meta::{MetadataRevision, StandardVisualKey};
    if !available_file(path) {
        return None;
    }
    let mut front = None;
    let mut fallback = None;
    let mut inspect = |revision: &MetadataRevision| {
        for v in revision.visuals() {
            if v.data.is_empty()
                || v.data.len() > 2_000_000
                || v.dimensions
                    .is_some_and(|size| size.width > 8192 || size.height > 8192)
            {
                continue;
            }
            let slot = match v.usage {
                Some(StandardVisualKey::FrontCover) => &mut front,
                None | Some(StandardVisualKey::Illustration) => &mut fallback,
                _ => continue,
            };
            slot.get_or_insert_with(|| v.data.clone());
        }
    };
    if let Some(revision) = aiff::Form::read(path, true).ok()?.id3 {
        inspect(&revision);
    }
    if let Ok(mut probe) = probe_file(File::open(path).ok()?, path) {
        if let Some(meta) = probe.metadata.get()
            && let Some(revision) = meta.current()
        {
            inspect(revision);
        }
        if let Some(revision) = probe.format.metadata().current() {
            inspect(revision);
        }
    }
    front.or(fallback)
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

/// The read-only inventory uses the same container, tag and codec checks
/// as the collection. It never adds an entry or computes an edit ID.
pub struct AudioHeader {
    pub codec: &'static str,
    pub rate: u32,
    pub channels: usize,
    pub bits: u32,
    pub tempo: bool,
    pub key: bool,
    pub seconds: f64,
}
// Some containers omit the layout and bit depth from the generic header.
// Use the codec's own ALACSpecificConfig or OpusHead, including when ranking
// copies. A missing field must never turn a stereo lossless file into mono.
fn stream_layout(cp: &CodecParameters) -> (Option<usize>, Option<u32>) {
    let mut channels = cp.channels.map(|ch| ch.count());
    let mut bits = cp.bits_per_sample;
    if let Some(extra) = cp.extra_data.as_deref() {
        if cp.codec == CODEC_TYPE_ALAC && matches!(extra.len(), 24 | 48) && extra[4] == 0 {
            if (1..=8).contains(&extra[9]) {
                channels = Some(usize::from(extra[9]));
            }
            if (1..=32).contains(&extra[5]) {
                bits = Some(u32::from(extra[5]));
            }
        } else if cp.codec == CODEC_TYPE_OPUS
            && extra.starts_with(b"OpusHead")
            && let Some(&count) = extra.get(9)
        {
            channels = Some(usize::from(count));
        }
    }
    (channels, bits)
}

#[test]
fn apple_lossless_reports_the_encoded_channels_and_depth() {
    let mut cp = CodecParameters::new();
    cp.codec = CODEC_TYPE_ALAC;
    for (size, channels, bits) in [(24, 2, 16), (48, 1, 24)] {
        let mut config = vec![0; size];
        config[5] = bits;
        config[9] = channels;
        cp.extra_data = Some(config.into_boxed_slice());
        assert_eq!(
            stream_layout(&cp),
            (Some(channels.into()), Some(bits.into()))
        );
    }
    cp.extra_data = Some(vec![0; 9].into_boxed_slice());
    assert_eq!(stream_layout(&cp), (None, None));
}

pub fn header(path: &Path) -> Result<AudioHeader> {
    let probe = probe_file(File::open(path)?, path)?;
    let cp = &audio_track(&*probe.format)?.codec_params;
    let codec = if cp.codec == CODEC_TYPE_OPUS {
        "opus"
    } else {
        let desc = symphonia::default::get_codecs()
            .get_codec(cp.codec)
            .ok_or_else(|| anyhow!("Unknown audio"))?;
        let _decoder = symphonia::default::get_codecs().make(cp, &DecoderOptions::default())?;
        desc.short_name
    };
    let rate = cp.sample_rate.unwrap_or_default();
    let (channels, bits) = stream_layout(cp);
    let entry = read_entry(path, Id::default(), probe, size(path))?;
    Ok(AudioHeader {
        codec,
        rate,
        channels: channels.unwrap_or_default(),
        bits: bits.unwrap_or_default(),
        tempo: entry.tagged,
        key: !entry.key.is_empty(),
        seconds: entry
            .meta
            .get("TotalTime")
            .and_then(|n| n.parse().ok())
            .unwrap_or(0.),
    })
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
    Ok(Arc::new(Clip::analyze(
        entry.id,
        full.data,
        full.mp3_trim,
        current,
    )?))
}
fn read_entry(
    path: &Path,
    id: Id,
    mut probe: symphonia::core::probe::ProbeResult,
    size: Option<u64>,
) -> Result<Entry> {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let (artist, title) = stem.split_once(" - ").unwrap_or(("", &stem));
    let mut entry = Entry {
        id,
        path: path.into(),
        title: title.into(),
        artist: artist.into(),
        key: String::new(),
        marks: Marks::default(),
        tagged: false,
        has_grid: false,
        meta: Default::default(),
    };
    let form = aiff::Form::read(path, true)?;
    if let Some(name) = form.name {
        entry.title = name;
    }
    if let Some(artist) = form.author {
        entry.artist = artist;
    }
    let fields = &mut entry.meta;
    {
        let t = audio_track(&*probe.format)?;
        let cp = &t.codec_params;
        if let Some(codec) = symphonia::default::get_codecs().get_codec(cp.codec) {
            fields.insert("AudioCodec".into(), codec.short_name.into());
        } else if cp.codec == CODEC_TYPE_OPUS {
            fields.insert("AudioCodec".into(), "opus".into());
        }
        let (channels, bits) = stream_layout(cp);
        if let Some(bits) = bits {
            fields.insert("BitsPerSample".into(), bits.to_string());
        }
        if let Some(ch) = channels {
            fields.insert("Channels".into(), ch.to_string());
        }
        if let Some(rate) = cp.sample_rate {
            fields.insert("SampleRate".into(), rate.to_string());
            if let Some(n) = form.frames.or(cp.n_frames).filter(|_| rate > 0) {
                let seconds = n as f64 / rate as f64;
                fields.insert("TotalTime".into(), seconds.to_string());
                if let Some(bytes) = size
                    && seconds > 0.
                {
                    fields.insert(
                        "BitRate".into(),
                        ((bytes as f64 * 0.008 / seconds).round() as u64).to_string(),
                    );
                }
            }
        }
    }
    if let Some(bytes) = size {
        fields.insert("Size".into(), bytes.to_string());
    }
    if let Some(ext) = path.extension() {
        fields.insert("Kind".into(), ext.to_string_lossy().to_uppercase());
    }
    let mut apply = |tags: &[symphonia::core::meta::Tag]| {
        for tag in tags {
            let s = tag.value.to_string().trim_matches('\0').trim().to_owned();
            if s.is_empty() {
                continue;
            }
            let key = tag.key.to_ascii_lowercase();
            let key = key.strip_prefix("txxx:").unwrap_or(&key).trim();
            use StandardTagKey as Tag;
            match key {
                "isrc" | "tsrc" => {
                    fields.insert("ISRC".into(), s.clone());
                }
                "beatport_track_id" | "beatporttrackid" | "beatport_trackid" | "beatport id"
                | "beatport track id" | "beatport_id" | "beatportid" => {
                    if (1..=10).contains(&s.len())
                        && !s.starts_with('0')
                        && s.bytes().all(|b| b.is_ascii_digit())
                    {
                        fields.insert("BeatportTag".into(), s.clone());
                    }
                }
                "url" | "www" | "woas" | "woaf" | "track_url" | "beatport_url"
                | "beatport_track_url"
                    if s.starts_with("https://www.beatport.com/track/")
                        || s.starts_with("https://beatport.com/track/") =>
                {
                    // Drop any query or fragment before saving public track metadata.
                    if let Some(id) = s
                        .split(['?', '#'])
                        .next()
                        .and_then(|v| v.trim_end_matches('/').rsplit('/').next())
                        && (1..=10).contains(&id.len())
                        && !id.starts_with('0')
                        && id.bytes().all(|b| b.is_ascii_digit())
                    {
                        fields.insert("BeatportTag".into(), id.into());
                    }
                }
                _ => (),
            }
            let field = match tag.std_key {
                Some(Tag::Album) => "Album",
                Some(Tag::Genre) => "Genre",
                Some(Tag::Label) => "Label",
                Some(Tag::Comment) => "Comments",
                Some(Tag::TrackNumber) => "TrackNumber",
                Some(Tag::DiscNumber) => "DiscNumber",
                Some(Tag::Composer) => "Composer",
                Some(Tag::Remixer) => "Remixer",
                Some(Tag::ContentGroup) => "Grouping",
                Some(Tag::Rating) => "Rating",
                Some(Tag::ReleaseDate) => {
                    // Keep the release day for library filters, independently
                    // of the recording year or a partial year-only tag.
                    if let Some(day) = s.get(..10)
                        && day.bytes().enumerate().all(|(i, b)| match i {
                            4 | 7 => b == b'-',
                            _ => b.is_ascii_digit(),
                        })
                    {
                        fields.insert("ReleaseDate".into(), day.to_owned());
                    }
                    "Year"
                }
                Some(Tag::Date) => "Year",
                _ => "",
            };
            if !field.is_empty() {
                fields.insert(
                    field.into(),
                    if field == "Year" {
                        s.chars().take(4).collect()
                    } else {
                        s
                    },
                );
                continue;
            }
            match tag.std_key {
                Some(StandardTagKey::Artist) => entry.artist = s,
                Some(StandardTagKey::TrackTitle) => entry.title = s,
                Some(StandardTagKey::Bpm) => {
                    if let Ok(n) = s.parse::<f64>()
                        && (30.0..=360.).contains(&n)
                    {
                        entry.marks.bpm = n;
                        entry.tagged = true
                    }
                }
                _ => match key {
                    "bpm" | "tbpm" | "tempo" => {
                        if let Ok(n) = s.parse::<f64>()
                            && (30.0..=360.).contains(&n)
                        {
                            entry.marks.bpm = n;
                            entry.tagged = true
                        }
                    }
                    "artist" | "tpe1" => entry.artist = s,
                    "title" | "tit2" => entry.title = s,
                    "initialkey" | "tkey" | "key" | "initial key" => entry.key = s,
                    _ => (),
                },
            }
        }
    };
    if let Some(meta) = probe.metadata.get()
        && let Some(r) = meta.current()
    {
        apply(r.tags())
    }
    if let Some(r) = probe.format.metadata().current() {
        apply(r.tags())
    }
    if let Some(r) = form.id3 {
        apply(r.tags())
    }
    Ok(entry)
}

/// Decode and hash the local edit before publishing it. Remote clients can
/// then fetch validated pages in any order around the requested playhead.
pub fn decode(entry: &Entry) -> Result<Arc<Clip>> {
    decode_while(entry, &|| true)
}
/// Stop superseded requests during hashing, decoding or waveform measurement.
/// A cancelled load never supplies a partial clip to the mixer or room.
pub fn decode_while(entry: &Entry, current: &dyn Fn() -> bool) -> Result<Arc<Clip>> {
    decode_bounded_while(entry, MAX_FRAMES, current)
}
/// The same decoder and exact-file check with a lower whole-track limit for
/// speculative loads. Never publish a partial edit as a ready track.
pub fn decode_bounded_while(
    entry: &Entry,
    limit: usize,
    current: &dyn Fn() -> bool,
) -> Result<Arc<Clip>> {
    ensure!((1..=MAX_FRAMES).contains(&limit), "Invalid preload budget");
    let full = decode_into(entry, convert::Convert::bounded(limit), current)?;
    Ok(Arc::new(Clip::analyze(
        entry.id,
        full.data,
        full.mp3_trim,
        current,
    )?))
}

/// Check the hash, packet stream, duration and marks without retaining a copy
/// of the recording in memory or generating waveforms.
pub fn verified_frames_while(entry: &Entry, current: &dyn Fn() -> bool) -> Result<usize> {
    Ok(decode_frames(entry, 0..0, current)?.frames)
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
                pages: None,
                detail: Default::default(),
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
}

fn decode_frames(entry: &Entry, keep: Range<usize>, current: &dyn Fn() -> bool) -> Result<Decoded> {
    decode_into(entry, convert::Convert::new(keep), current)
}

fn decode_into(
    entry: &Entry,
    raw: convert::Convert<'_>,
    current: &dyn Fn() -> bool,
) -> Result<Decoded> {
    ensure!(current(), "Selection changed");
    let (id, probe) = source(&entry.path, current)?;
    decode_probe(entry, id, probe, raw, current)
}

fn decode_probe(
    entry: &Entry,
    id: Id,
    probe: symphonia::core::probe::ProbeResult,
    mut raw: convert::Convert<'_>,
    current: &dyn Fn() -> bool,
) -> Result<Decoded> {
    ensure!(
        id == entry.id,
        "File changed. Re-import this folder to select the new edit"
    );
    let mut format = probe.format;
    let track = audio_track(&*format)?;
    let track_id = track.id;
    let is_mp3 = track.codec_params.codec == symphonia::core::codecs::CODEC_TYPE_MP3;
    let mut mp3_trim = None;
    if track.codec_params.codec == CODEC_TYPE_OPUS {
        let params = track.codec_params.clone();
        return decode_opus(entry, format, track_id, &params, raw, current);
    }
    let edit = track.codec_params.codec == symphonia::core::codecs::CODEC_TYPE_AAC
        && entry.path.extension().is_some_and(|s| {
            matches!(
                s.to_string_lossy().to_ascii_lowercase().as_str(),
                "m4a" | "mp4" | "m4b"
            )
        });
    let mut codec =
        symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default())?;
    let declared = aiff::Form::read(&entry.path, false)?
        .frames
        .map(|n| n as usize);
    let expected = declared
        .or(track.codec_params.n_frames.map(|n| n as usize))
        .unwrap_or(0);
    let mut rate = 0;
    let mut consumed = 0usize;
    let mut window = 0..declared.unwrap_or(usize::MAX);
    let mut packet_pcm = Vec::new();
    loop {
        ensure!(current(), "Selection changed");
        if consumed >= window.end {
            break;
        }
        let packet = match format.next_packet() {
            Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            x => x?,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let buf = codec.decode(&packet)?;
        let spec = *buf.spec();
        let channels = spec.channels.count();
        ensure!(matches!(channels, 1 | 2), "Use mono or stereo audio");
        ensure!(
            spec.rate >= 8000 && (rate == 0 || rate == spec.rate),
            "Unsupported sample-rate change"
        );
        if rate == 0 {
            rate = spec.rate;
            if is_mp3 {
                mp3_trim = mp3::Trim::new(packet.trim_start(), packet.block_dur(), rate);
            }
            if edit && let Some(range) = edit_list::range(&entry.path, rate, usize::MAX) {
                window = range;
            }
            raw.reserve(rate, expected.min(window.len()))?;
        }
        let mut samples = SampleBuffer::<f32>::new(buf.capacity() as u64, spec);
        samples.copy_interleaved_ref(buf);
        let count = (samples.samples().len() / channels).min(window.end.saturating_sub(consumed));
        let skip = window.start.saturating_sub(consumed).min(count);
        consumed += count;
        packet_pcm.clear();
        for x in samples.samples()[skip * channels..count * channels].chunks_exact(channels) {
            let s = [x[0], x[channels - 1]];
            if !s[0].is_finite() || !s[1].is_finite() {
                bail!("Invalid sample")
            }
            packet_pcm.push(s);
        }
        raw.append(&packet_pcm)?;
    }
    ensure!(
        declared.is_none_or(|n| n == consumed),
        "Incomplete AIFF audio"
    );
    let mut audio = raw.finish()?;
    audio.mp3_trim = mp3_trim;
    entry.marks.validate(audio.frames)?;
    ensure!(current(), "Selection changed");
    Ok(audio)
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
#[derive(Debug)]
struct RoomPages {
    frames: usize,
    pages: Vec<std::sync::OnceLock<Box<[Stereo]>>>,
    /// This computer's own decode of the same audio. See `adopt`.
    own: std::sync::OnceLock<Arc<Clip>>,
    misses: std::sync::atomic::AtomicU64,
}
impl Clip {
    pub fn paged(id: Id, frames: usize, peaks: Vec<[u8; 4]>) -> Result<Self> {
        ensure!((1..=MAX_FRAMES).contains(&frames), "Invalid room duration");
        Ok(Self {
            id,
            data: vec![],
            mp3_trim: None,
            peaks,
            swings: Vec::new(),
            detail: Default::default(),
            pages: Some(RoomPages {
                frames,
                pages: (0..frames.div_ceil(PAGE))
                    .map(|_| Default::default())
                    .collect(),
                own: Default::default(),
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
    /// Fill every page still missing from a local decode. The caller has
    /// proved with `fingerprint` that both hold the same samples.
    pub fn adopt(&self, own: Arc<Clip>) -> Result<()> {
        let p = self
            .pages
            .as_ref()
            .ok_or_else(|| anyhow!("Cannot change a local track"))?;
        ensure!(
            !own.remote() && own.id == self.id && own.data.len() == p.frames,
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

// Symphonia demuxes the audio track even when the first stream is video.
// Honor the container trim or the identification header's pre-skip once.
fn decode_opus(
    entry: &Entry,
    mut format: Box<dyn FormatReader>,
    track_id: u32,
    cp: &CodecParameters,
    mut raw: convert::Convert<'_>,
    current: &dyn Fn() -> bool,
) -> Result<Decoded> {
    let head = cp
        .extra_data
        .as_deref()
        .filter(|b| b.starts_with(b"OpusHead") && b.len() >= 19);
    let channels = head.map_or_else(|| cp.channels.map_or(0, |c| c.count()), |h| h[9] as usize);
    ensure!(
        matches!(channels, 1 | 2) && head.is_none_or(|h| h[18] == 0),
        "Use a mono or stereo Opus stream"
    );
    let mut skip = head.map_or_else(
        || cp.delay.unwrap_or_default() as usize,
        |h| u16::from_le_bytes([h[10], h[11]]) as usize,
    );
    let gain = head.map_or(1., |h| {
        10f32.powf(i16::from_le_bytes([h[16], h[17]]) as f32 / (20. * 256.))
    });
    let mut decoder =
        opus_decoder::OpusDecoder::new(RATE, channels).map_err(|e| anyhow!("Opus setup: {e:?}"))?;
    let mut buffer = vec![0.; decoder.max_frame_size_per_channel() * channels];
    let start = raw.start();
    raw.reserve(RATE, 0)?;
    let mut packet_pcm = Vec::new();
    let mut final_trim = 0;
    loop {
        ensure!(current(), "Selection changed");
        let packet = match format.next_packet() {
            Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            x => x?,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let n = decoder
            .decode_float(packet.buf(), &mut buffer, false)
            .map_err(|e| anyhow!("Invalid Opus packet: {e:?}"))?;
        let lo = skip.max(packet.trim_start() as usize).min(n);
        skip = skip.saturating_sub(lo);
        final_trim = packet.trim_end();
        let hi = n.saturating_sub(final_trim as usize).max(lo);
        packet_pcm.clear();
        for x in buffer[lo * channels..hi * channels].chunks_exact(channels) {
            let v = [x[0] * gain, x[channels - 1] * gain];
            ensure!(v.iter().all(|x| x.is_finite()), "Invalid Opus sample");
            packet_pcm.push(v)
        }
        raw.append(&packet_pcm)?;
    }
    let mut audio = raw.finish()?;
    if final_trim == 0
        && let Some(trim) = padding::tail(&entry.path, track_id)
    {
        audio.frames = audio.frames.saturating_sub(trim);
        audio.data.truncate(audio.frames.saturating_sub(start));
    }
    entry.marks.validate(audio.frames)?;
    ensure!(current(), "Selection changed");
    Ok(audio)
}
