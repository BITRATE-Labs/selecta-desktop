//! The Selecta website's name for a recording: a hash of its audio without
//! tags, so a retagged copy keeps it. The website computes the same value from
//! uploaded bytes and refuses a different one, so nothing here may guess.
//! Lossless audio is hashed as signed little-endian PCM at its own bit depth.
use crate::{
    Id,
    track::packets::{self, Packets},
};
use anyhow::{Context, Result, bail, ensure};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::Path,
};
use symphonia::core::{
    audio::AudioBufferRef,
    codecs::{CODEC_TYPE_MP3, DecoderOptions},
    formats::FormatOptions,
    io::{MediaSource, MediaSourceStream},
    meta::MetadataOptions,
    probe::Hint,
};

/// Field names and meanings are the website's import and upload arguments.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFacts {
    pub audio_sha: String,
    pub audio_domain: &'static str,
    pub file_sha: String,
    pub format: &'static str,
    pub duration_ms: u64,
    pub sample_rate: u32,
    pub channels: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bit_depth: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitrate_kbps: Option<u32>,
}

const MAX_FILE: u64 = 4 * 1024 * 1024 * 1024;
// ponytail: an MP3 sits in memory, one at a time. Read it in blocks if
// recordings near this limit become common.
const MAX_MP3: u64 = 1024 * 1024 * 1024;

/// Stops when `current` turns false.
pub fn audio_facts(path: &Path, current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    identify(File::open(path)?, current)
}

/// Whether `sound` can name this file. AAC, ALAC and the rest stay known by
/// their exact bytes.
pub fn has_sound(path: &Path) -> bool {
    path.extension().is_some_and(|s| {
        matches!(
            s.to_string_lossy().to_ascii_lowercase().as_str(),
            "wav" | "wave" | "flac" | "mp3" | "aif" | "aiff" | "aifc"
        )
    })
}

/// Two files with the same value play the same samples from the same start at
/// the same speed, so a cue means the same moment in both. The audio hash
/// alone can't promise that: a file can state another sample rate, and an
/// MP3's encoder header decides where it starts and ends. Kept on this
/// computer. `edit` is the file expected at this path. Stops when `current`
/// turns false.
pub fn sound(path: &Path, edit: Id, current: &dyn Fn() -> bool) -> Result<String> {
    ensure!(has_sound(path), "This format has no audio name yet");
    let facts = identify(File::open(path)?, current)?;
    ensure!(facts.file_sha == edit.to_string(), "This file has changed");
    // The PCM hash covers every sample, so it fixes the length too.
    let (start, frames) = match facts.audio_domain {
        "mp3" => mp3_range(File::open(path)?, current)?,
        _ => (0, 0),
    };
    Ok(format!(
        "{}/{}/{}/{}/{start}/{frames}/{}",
        facts.audio_domain,
        facts.sample_rate,
        facts.channels,
        facts.bit_depth.unwrap_or_default(),
        facts.audio_sha
    ))
}

const CHUNK: usize = 1 << 20;
const STOPPED: &str = "Stopped reading this file";
/// Pass on `len` bytes from `at`, in blocks of whole samples of `unit` bytes.
fn blocks(
    file: &mut File,
    (at, len): (u64, u64),
    unit: usize,
    current: &dyn Fn() -> bool,
    mut each: impl FnMut(&[u8]) -> Result<()>,
) -> Result<()> {
    file.seek(SeekFrom::Start(at))?;
    let mut buf = vec![0; CHUNK / unit * unit];
    let mut left = len;
    while left > 0 {
        ensure!(current(), STOPPED);
        let part = left.min(buf.len() as u64) as usize;
        file.read_exact(&mut buf[..part])?;
        each(&buf[..part])?;
        left -= part as u64;
    }
    Ok(())
}

/// Samples the player skips at the start, and those it plays. Reads packet
/// headers without decoding.
fn mp3_range(file: File, current: &dyn Fn() -> bool) -> Result<(u64, u64)> {
    let format = crate::track::probe_source(Box::new(file), Path::new("audio.mp3"))?.format;
    let track = format
        .default_track()
        .filter(|t| t.codec_params.codec == CODEC_TYPE_MP3)
        .context("This MP3 file has no audio")?
        .clone();
    let mut packets = Packets::new(format, track.id, &track.codec_params);
    let (mut start, mut frames) = (0, 0);
    while let Some((packet, _)) = packets.next()? {
        ensure!(current(), STOPPED);
        start += u64::from(packet.trim_start());
        frames += packet.dur();
    }
    Ok((start, frames))
}

/// Where an ID3v2 tag at the start of a file ends.
fn tag_end(head: &[u8]) -> usize {
    // Not masked, to match the website on a malformed size.
    let size = head[6..10]
        .iter()
        .fold(0usize, |n, b| (n << 7) | usize::from(*b));
    10 + size + if head[5] & 0x10 != 0 { 10 } else { 0 }
}

fn identify(mut file: File, current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    let size = file.metadata()?.len();
    ensure!(size <= MAX_FILE, "This file is larger than 4 GiB");
    let mut whole = Sha256::new();
    blocks(&mut file, (0, size), 1, current, |part| {
        whole.update(part);
        Ok(())
    })?;
    ensure!(size >= 12, "This file is too short to be music");
    let mut facts = recording(file, size, current)?;
    facts.file_sha = hex::encode(whole.finalize());
    Ok(facts)
}
/// All but the name of the exact file.
fn recording(mut file: File, size: u64, current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    let head = prefix(&mut file, 0, 12)?;
    match (&head[..4], &head[8..12]) {
        (b"RIFF", b"WAVE") => wav(&mut file, size, current),
        (b"FORM", kind @ (b"AIFF" | b"AIFC")) => aiff(&mut file, size, kind == b"AIFC", current),
        (b"fLaC", _) => flac(file, 0, current),
        _ if head.starts_with(b"ID3") => {
            // Some programs put this tag in front of a FLAC file too.
            let start = tag_end(&head) as u64;
            if prefix(&mut file, start, 4)? == b"fLaC" {
                flac(file, start, current)
            } else {
                mp3(file, size, current)
            }
        }
        _ if head[0] == 0xff && head[1] & 0xe0 == 0xe0 => mp3(file, size, current),
        // AAC and ALAC files are left out: a wrong name would be permanent.
        _ => bail!("Selecta can add WAV, AIFF, FLAC and MP3 files"),
    }
}

struct Pcm {
    rate: u32,
    channels: u32,
    /// Significant bits. The container is this rounded up to whole bytes.
    bits: u32,
}
impl Pcm {
    fn width(&self) -> usize {
        self.bits.div_ceil(8) as usize
    }
    fn facts(&self, format: &'static str, float: bool, hash: Sha256, frames: u64) -> AudioFacts {
        AudioFacts {
            audio_sha: hex::encode(hash.finalize()),
            audio_domain: if float { "pcmFloat" } else { "pcm" },
            file_sha: String::new(),
            format,
            duration_ms: millis(frames, self.rate),
            sample_rate: self.rate,
            channels: self.channels,
            bit_depth: Some(self.bits),
            bitrate_kbps: None,
        }
    }
}
fn domain(name: &str) -> Sha256 {
    // The last byte is NUL, not a space.
    Sha256::new_with_prefix(format!("selecta/audio/{name}/1\0"))
}
fn millis(frames: u64, rate: u32) -> u64 {
    (frames as f64 / f64::from(rate) * 1000.).round() as u64
}
fn number<const N: usize>(bytes: &[u8], at: usize) -> Result<[u8; N]> {
    bytes
        .get(at..at + N)
        .and_then(|b| b.try_into().ok())
        .context("This audio file is incomplete")
}
/// Up to `len` bytes from `at`, fewer at the end of the file.
fn prefix(file: &mut File, at: u64, len: u64) -> Result<Vec<u8>> {
    let mut bytes = vec![];
    file.seek(SeekFrom::Start(at))?;
    file.take(len).read_to_end(&mut bytes)?;
    Ok(bytes)
}
/// Where the bodies of two named chunks start, and how much of each is there.
/// Both containers pad an odd chunk without counting the pad byte.
fn find_chunks(
    file: &mut File,
    size: u64,
    little: bool,
    wanted: [&[u8; 4]; 2],
    current: &dyn Fn() -> bool,
) -> Result<[Option<(u64, u64)>; 2]> {
    let mut found = [None; 2];
    let mut at = 12;
    file.seek(SeekFrom::Start(at))?;
    let mut file = BufReader::new(file);
    while at + 8 <= size && found.contains(&None) {
        ensure!(current(), STOPPED);
        let mut head = [0; 8];
        file.read_exact(&mut head)?;
        let raw = number(&head, 4)?;
        let length = u64::from(if little {
            u32::from_le_bytes(raw)
        } else {
            u32::from_be_bytes(raw)
        });
        let start = at + 8;
        for (slot, name) in found.iter_mut().zip(wanted) {
            if head[..4] == *name {
                *slot = Some((start, length.min(size - start)));
            }
        }
        let skip = length + length % 2;
        at = start + skip;
        file.seek_relative(skip as i64)?;
    }
    Ok(found)
}

/// Hash integer samples in the canonical form. `raw` holds whole samples in a
/// container of `spec.width()` bytes, with any spare low bits at zero.
fn canonical(hash: &mut Sha256, raw: &[u8], spec: &Pcm, big: bool, unsigned: bool) -> Result<()> {
    let width = spec.width();
    let shift = width as u32 * 8 - spec.bits;
    if !(big && width > 1) && !unsigned && shift == 0 {
        hash.update(raw);
        return Ok(());
    }
    ensure!(!unsigned || width == 1, "Unsupported sample format");
    let mut out = Vec::with_capacity(raw.len());
    for sample in raw.chunks_exact(width) {
        let mut wide = [0u8; 4];
        // Sit at the top of an i32 so the shift down keeps the sign.
        for (i, slot) in wide[4 - width..].iter_mut().enumerate() {
            *slot = sample[if big { width - 1 - i } else { i }];
        }
        if unsigned {
            wide[3] ^= 0x80;
        }
        let value = i32::from_le_bytes(wide) >> (32 - width as u32 * 8);
        ensure!(
            value & ((1i32 << shift) - 1) == 0,
            "This file's samples don't match its stated bit depth"
        );
        out.extend_from_slice(&(value >> shift).to_le_bytes()[..width]);
    }
    hash.update(&out);
    Ok(())
}

fn wav(file: &mut File, size: u64, current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    let [fmt, data] = find_chunks(file, size, true, [b"fmt ", b"data"], current)?;
    let (at, len) = fmt.context("This WAV file has no format")?;
    let fmt = &prefix(file, at, len.min(64))?;
    let (at, len) = data.context("This WAV file has no audio")?;
    let short = |at| number(fmt, at).map(u16::from_le_bytes);
    let declared = short(0)?;
    let extensible = declared == 0xfffe;
    let codec = if extensible { short(24)? } else { declared };
    let float = codec == 3;
    ensure!(float || codec == 1, "This WAV file is compressed");
    let container = u32::from(short(14)?);
    let valid = match if extensible { u32::from(short(18)?) } else { 0 } {
        n if n > 0 && n <= container => n,
        _ => container,
    };
    ensure!(
        !float || matches!(container, 32 | 64),
        "Unsupported sample format"
    );
    ensure!(
        float || (1..=32).contains(&container),
        "Unsupported sample format"
    );
    let spec = Pcm {
        rate: u32::from_le_bytes(number(fmt, 4)?),
        channels: short(2)?.into(),
        bits: if float { container } else { valid },
    };
    ensure!(
        spec.channels > 0 && spec.rate > 0,
        "This WAV file has no channels"
    );
    let held = container.div_ceil(8) as usize;
    let frame = held * spec.channels as usize;
    let frames = len / frame as u64;
    ensure!(frames > 0, "This WAV file has no audio");
    let mut hash = domain(if float { "pcmFloat" } else { "pcm" });
    // 24 bits in a 32-bit container is the same master as packed 24-bit.
    let spare = held - spec.width();
    let samples = (at, frames * frame as u64);
    blocks(file, samples, held, current, |part| {
        if float {
            hash.update(part);
            return Ok(());
        }
        let narrow: Vec<u8>;
        let part = if spare == 0 {
            part
        } else {
            ensure!(
                part.chunks_exact(held)
                    .all(|s| s[..spare].iter().all(|b| *b == 0)),
                "This file's samples don't match its stated bit depth"
            );
            narrow = part
                .chunks_exact(held)
                .flat_map(|s| s[spare..].iter().copied())
                .collect();
            &narrow
        };
        // WAV is unsigned below nine bits and signed above.
        canonical(&mut hash, part, &spec, false, spec.bits <= 8)
    })?;
    Ok(spec.facts("wav", float, hash, frames))
}

fn aiff(file: &mut File, size: u64, aifc: bool, current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    let [comm, sound] = find_chunks(file, size, false, [b"COMM", b"SSND"], current)?;
    let (at, len) = comm.context("This AIFF file has no format")?;
    let comm = &prefix(file, at, len.min(64))?;
    let (at, len) = sound.context("This AIFF file has no audio")?;
    let little = match (aifc, comm.get(18..22)) {
        // Common macOS exports store little-endian samples in an AIFF file.
        (true, Some(b"sowt")) => true,
        (true, Some(b"NONE") | None) | (false, _) => false,
        _ => bail!("This AIFF file is compressed"),
    };
    // An 80-bit float with an explicit integer bit.
    let exponent = i32::from(u16::from_be_bytes(number(comm, 8)?) & 0x7fff);
    let mantissa = u64::from_be_bytes(number(comm, 10)?);
    let rate = (mantissa as f64 * 2f64.powi(exponent - 16383 - 63)).round();
    let spec = Pcm {
        rate: rate as u32,
        channels: u16::from_be_bytes(number(comm, 0)?).into(),
        bits: u16::from_be_bytes(number(comm, 6)?).into(),
    };
    ensure!(
        spec.channels > 0 && spec.rate > 0 && (1..=32).contains(&spec.bits),
        "Unsupported sample format"
    );
    let offset = prefix(file, at, len.min(4))?;
    let skip = 8 + u64::from(u32::from_be_bytes(number(&offset, 0)?));
    ensure!(len > skip, "This AIFF file is incomplete");
    let frame = spec.width() as u64 * u64::from(spec.channels);
    let frames = u64::from(u32::from_be_bytes(number(comm, 2)?)).min((len - skip) / frame);
    ensure!(frames > 0, "This AIFF file has no audio");
    let mut hash = domain("pcm");
    let samples = (at + skip, frames * frame);
    blocks(file, samples, spec.width(), current, |part| {
        canonical(&mut hash, part, &spec, !little, false)
    })?;
    Ok(spec.facts("aiff", false, hash, frames))
}

/// A file from `start` on.
struct Tail {
    file: File,
    start: u64,
}
impl Tail {
    fn open(mut file: File, start: u64) -> Result<Self> {
        file.seek(SeekFrom::Start(start))?;
        Ok(Self { file, start })
    }
}
impl Read for Tail {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.file.read(buf)
    }
}
impl Seek for Tail {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let to = match to {
            SeekFrom::Start(n) => SeekFrom::Start(n + self.start),
            other => other,
        };
        Ok(self.file.seek(to)?.saturating_sub(self.start))
    }
}
impl MediaSource for Tail {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        Some(self.file.metadata().ok()?.len() - self.start)
    }
}

fn flac(file: File, start: u64, current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    let stream = MediaSourceStream::new(Box::new(Tail::open(file, start)?), Default::default());
    let mut hint = Hint::new();
    hint.with_extension("flac");
    let format = symphonia::default::get_probe()
        .format(
            &hint,
            stream,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )?
        .format;
    let track = format
        .default_track()
        .context("This FLAC file has no audio")?
        .clone();
    let params = track.codec_params;
    let mut stream = Packets::new(format, track.id, &params);
    let spec = Pcm {
        rate: params.sample_rate.context("Unknown sample rate")?,
        channels: params.channels.context("Unknown channels")?.count() as u32,
        bits: params.bits_per_sample.context("Unknown bit depth")?,
    };
    ensure!((4..=32).contains(&spec.bits), "Unsupported sample format");
    let width = spec.width();
    // The file carries the encoder's own checksum of this same PCM.
    let mut decoder =
        symphonia::default::get_codecs().make(&params, &DecoderOptions { verify: true })?;
    let mut hash = domain("pcm");
    let mut frames = 0u64;
    let mut out = Vec::new();
    // Silence is no part of the master, so a damaged file gets no name.
    while let Some((packet, missing)) = stream.next()? {
        ensure!(current(), STOPPED);
        ensure!(missing == 0, "This FLAC file is damaged");
        let audio = packets::decode(&mut *decoder, &packet);
        let AudioBufferRef::S32(audio) = audio.context("This FLAC file is damaged")? else {
            bail!("Unsupported sample format")
        };
        let planes = audio.planes();
        let planes = planes.planes();
        out.clear();
        for i in 0..planes.first().map_or(0, |p| p.len()) {
            for plane in planes {
                // The decoder scales each sample to 32 bits.
                let value = plane[i] >> (32 - spec.bits);
                out.extend_from_slice(&value.to_le_bytes()[..width]);
            }
        }
        frames += planes.first().map_or(0, |p| p.len()) as u64;
        hash.update(&out);
    }
    ensure!(
        frames > 0
            && params.n_frames.is_none_or(|n| n == 0 || n == frames)
            && decoder.finalize().verify_ok != Some(false),
        "This FLAC file is damaged"
    );
    Ok(spec.facts("flac", false, hash, frames))
}

struct Frame {
    rate: u32,
    kbps: u32,
    channels: u32,
    bytes: usize,
    samples: u32,
}
/// A Layer III header with a length that can be computed.
fn frame(bytes: &[u8], at: usize) -> Option<Frame> {
    const MPEG1: [u32; 16] = [
        0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
    ];
    const MPEG2: [u32; 16] = [
        0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
    ];
    let b = bytes.get(at..at + 4)?;
    if b[0] != 0xff || b[1] & 0xe0 != 0xe0 || (b[1] >> 1) & 3 != 1 {
        return None;
    }
    let version = (b[1] >> 3) & 3;
    let rate = *match version {
        0 => [11025, 12000, 8000],
        2 => [22050, 24000, 16000],
        3 => [44100, 48000, 32000],
        _ => return None,
    }
    .get(usize::from((b[2] >> 2) & 3))?;
    let one = version == 3;
    let kbps = if one { MPEG1 } else { MPEG2 }[usize::from(b[2] >> 4)];
    if kbps == 0 {
        return None;
    }
    let samples = if one { 1152 } else { 576 };
    Some(Frame {
        rate,
        kbps,
        channels: if b[3] >> 6 == 3 { 1 } else { 2 },
        bytes: (samples / 8 * kbps * 1000 / rate) as usize + usize::from((b[2] >> 1) & 1),
        samples,
    })
}
/// Sample rate and channels. Every frame of one MP3 shares them.
pub(crate) fn mp3_kind(packet: &[u8]) -> Option<(u32, u32)> {
    frame(packet, 0).map(|f| (f.rate, f.channels))
}
/// The frames alone. Tags at either end and the encoder's Xing, Info or VBRI
/// frame change when someone edits a tag.
fn mp3(mut file: File, size: u64, current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    ensure!(size <= MAX_MP3, "This MP3 file is larger than 1 GiB");
    let mut bytes = Vec::with_capacity(size as usize);
    blocks(&mut file, (0, size), 1, current, |part| {
        bytes.extend_from_slice(part);
        Ok(())
    })?;
    let bytes = &bytes[..];
    let mut end = bytes.len();
    if end >= 128 && &bytes[end - 128..end - 125] == b"TAG" {
        end -= 128;
    }
    if end >= 32 && &bytes[end - 32..end - 24] == b"APETAGEX" {
        let size = u32::from_le_bytes(number(bytes, end - 20)?) as usize;
        if size > 0 && size <= end {
            end -= size;
        }
    }
    let mut at = 0;
    if bytes.starts_with(b"ID3") {
        at = tag_end(bytes);
    }
    while at < end && frame(bytes, at).is_none() {
        at += 1;
    }
    let first = frame(bytes, at).context("This MP3 file has no audio")?;
    let window = bytes
        .get(at + 4..(at + first.bytes).min(at + 68).min(bytes.len()))
        .unwrap_or_default();
    if window
        .windows(4)
        .any(|w| matches!(w, b"Xing" | b"Info" | b"VBRI"))
    {
        at += first.bytes;
    }
    let audio = bytes
        .get(at..end)
        .filter(|a| !a.is_empty())
        .context("This MP3 file has no audio")?;
    let mut hash = domain("mp3");
    for part in audio.chunks(CHUNK) {
        ensure!(current(), STOPPED);
        hash.update(part);
    }
    let (mut at, mut count, mut samples, mut rates) = (0, 0u64, 0u64, 0u64);
    while at < audio.len() {
        let Some(f) = frame(audio, at) else {
            at += 1;
            continue;
        };
        count += 1;
        samples += u64::from(f.samples);
        rates += u64::from(f.kbps);
        at += f.bytes;
    }
    Ok(AudioFacts {
        audio_sha: hex::encode(hash.finalize()),
        audio_domain: "mp3",
        file_sha: String::new(),
        format: "mp3",
        duration_ms: millis(samples, first.rate),
        sample_rate: first.rate,
        channels: first.channels,
        bit_depth: None,
        bitrate_kbps: Some(if count == 0 {
            first.kbps
        } else {
            (rates as f64 / count as f64).round() as u32
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn identify(bytes: Vec<u8>) -> Result<AudioFacts> {
        let name = format!("selecta-name-{:?}", std::thread::current().id());
        let path = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        std::fs::write(&path, bytes)?;
        let facts = audio_facts(&path, &|| true);
        std::fs::remove_file(path)?;
        facts
    }
    fn named(name: &str, bytes: &[u8]) -> String {
        let mut hash = domain(name);
        hash.update(bytes);
        hex::encode(hash.finalize())
    }
    /// Longer than one block, in sample sizes that don't divide it.
    #[test]
    fn a_long_recording_has_the_name_of_all_its_samples() {
        let packed: Vec<u8> = (0..3_000_003u32).map(|n| (n * 7 / 5) as u8).collect();
        let wide = |spare: &[u8]| -> Vec<u8> {
            let samples = packed.as_chunks::<3>().0.iter();
            samples.flat_map(|s| [spare, s].concat()).collect()
        };
        let big: Vec<u8> = packed
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|s| [s[2], s[1], s[0]])
            .collect();
        // Whole stereo frames only.
        let name = named("pcm", &packed[..3_000_000]);
        for file in [
            wave(1, 24, 24, &packed),
            wave(0xfffe, 32, 24, &wide(&[0])),
            form(b"AIFF", 24, b"", &big),
            form(b"AIFC", 24, b"sowt", &packed),
        ] {
            assert_eq!(identify(file).unwrap().audio_sha, name);
        }
        let mut dirty = wide(&[0]);
        let last = dirty.len() - 8;
        dirty[last] = 1;
        assert!(identify(wave(0xfffe, 32, 24, &dirty)).is_err());
        let float = identify(wave(3, 32, 32, &packed)).unwrap();
        assert_eq!(float.audio_sha, named("pcmFloat", &packed[..3_000_000]));
        // The data chunk can say more than an interrupted recorder wrote.
        let mut cut = wave(1, 24, 24, &packed);
        cut.truncate(cut.len() - 1_000_001);
        let held = cut.len() - (wave(1, 24, 24, &[]).len());
        let name = named("pcm", &packed[..held / 6 * 6]);
        assert_eq!(identify(cut).unwrap().audio_sha, name);
    }
    // Expected values come from the website's own `identify` on these bytes.
    fn chunk(id: &[u8], body: &[u8], big: bool) -> Vec<u8> {
        let n = body.len() as u32;
        let size = if big {
            n.to_be_bytes()
        } else {
            n.to_le_bytes()
        };
        [id, &size, body, &[0][..body.len() % 2]].concat()
    }
    fn samples() -> Vec<i32> {
        (0..2000i32).map(|i| (i * 7919) % 65536 - 32768).collect()
    }
    fn wave(tag: u16, bits: u16, valid: u16, data: &[u8]) -> Vec<u8> {
        let block = 2 * bits.div_ceil(8);
        let mut fmt = [tag, 2].map(u16::to_le_bytes).concat();
        fmt.extend(48000u32.to_le_bytes());
        fmt.extend((48000 * u32::from(block)).to_le_bytes());
        fmt.extend([block, bits].map(u16::to_le_bytes).concat());
        if tag == 0xfffe {
            fmt.extend([22, valid, 3, 0, 1].map(u16::to_le_bytes).concat());
            fmt.extend([0; 14]);
        }
        let body = [
            b"WAVE".to_vec(),
            chunk(b"LIST", b"odd", false),
            chunk(b"fmt ", &fmt, false),
            chunk(b"data", data, false),
        ]
        .concat();
        chunk(b"RIFF", &body, false)
    }
    fn form(kind: &[u8; 4], bits: u16, codec: &[u8], data: &[u8]) -> Vec<u8> {
        let frames = data.len() as u32 / 2 / u32::from(bits / 8);
        let mut comm = 2u16.to_be_bytes().to_vec();
        comm.extend(frames.to_be_bytes());
        comm.extend(bits.to_be_bytes());
        // 48000 as an 80-bit float.
        comm.extend([0x40, 0x0e, 0xbb, 0x80, 0, 0, 0, 0, 0, 0]);
        comm.extend(codec);
        let sound = [&[0; 8], data].concat();
        let body = [
            kind.to_vec(),
            chunk(b"COMM", &comm, true),
            chunk(b"SSND", &sound, true),
        ]
        .concat();
        chunk(b"FORM", &body, true)
    }
    #[test]
    fn one_master_keeps_one_name_in_every_lossless_container() {
        let pcm = samples();
        let little: Vec<u8> = pcm.iter().flat_map(|s| (*s as i16).to_le_bytes()).collect();
        let big: Vec<u8> = pcm.iter().flat_map(|s| (*s as i16).to_be_bytes()).collect();
        let wav = identify(wave(1, 16, 16, &little)).unwrap();
        assert_eq!(wav.audio_sha, WAV16);
        assert_eq!(
            (
                wav.duration_ms,
                wav.sample_rate,
                wav.channels,
                wav.bit_depth
            ),
            (21, 48000, 2, Some(16))
        );
        for other in [
            form(b"AIFF", 16, b"", &big),
            form(b"AIFC", 16, b"sowt", &little),
        ] {
            assert_eq!(identify(other).unwrap().audio_sha, WAV16);
        }
        // 24 bits left-justified in 32, then 20 in 24.
        let wide: Vec<u8> = pcm.iter().flat_map(|s| (s << 16).to_le_bytes()).collect();
        assert_eq!(
            identify(wave(0xfffe, 32, 24, &wide)).unwrap().audio_sha,
            WAV24
        );
        let twenty: Vec<u8> = pcm
            .iter()
            .flat_map(|s| (s << 4).to_le_bytes()[..3].to_vec())
            .collect();
        assert_eq!(
            identify(wave(0xfffe, 24, 20, &twenty)).unwrap().audio_sha,
            WAV20
        );
        let mut dirty = twenty;
        dirty[0] |= 1;
        assert!(identify(wave(0xfffe, 24, 20, &dirty)).is_err());
        let bytes: Vec<u8> = pcm.iter().map(|s| (s >> 8) as u8).collect();
        assert_eq!(identify(wave(1, 8, 8, &bytes)).unwrap().audio_sha, WAV8);
        let float: Vec<u8> = pcm
            .iter()
            .flat_map(|s| (*s as f32 / 32768.).to_le_bytes())
            .collect();
        let float = identify(wave(3, 32, 32, &float)).unwrap();
        assert_eq!(
            (float.audio_sha.as_str(), float.audio_domain),
            (FLOAT, "pcmFloat")
        );
        assert!(identify(wave(6, 8, 8, &bytes)).is_err());
        assert!(identify(form(b"AIFC", 16, b"ulaw", &big)).is_err());
        assert!(identify(b"\0\0\0\x20ftypM4A \0\0\0\0".to_vec()).is_err());
    }
    /// Interrupted recordings hold no samples. They are not one recording.
    #[test]
    fn a_file_without_samples_has_no_name() {
        assert!(identify(wave(1, 16, 16, &[])).is_err());
        assert!(identify(form(b"AIFF", 16, b"", &[])).is_err());
        assert!(identify(form(b"AIFF", 16, b"", &[0])).is_err());
    }
    #[test]
    fn retagging_an_mp3_keeps_its_name() {
        // Two silent 128 kbit/s frames, the first an encoder's Info frame.
        let mut frame = vec![0xff, 0xfb, 0x90, 0x00];
        frame.resize(417, 0);
        let mut info = frame.clone();
        info[36..40].copy_from_slice(b"Info");
        let bare = identify([&frame[..], &frame].concat()).unwrap();
        assert_eq!(bare.audio_sha, MP3);
        assert_eq!((bare.duration_ms, bare.bitrate_kbps), (52, Some(128)));
        let mut tail = b"TAG".to_vec();
        tail.resize(128, b'x');
        let tagged = [
            b"ID3\x03\0\0\0\0\0\x05title",
            &info[..],
            &frame,
            &frame,
            &tail,
        ]
        .concat();
        let tagged = identify(tagged).unwrap();
        assert_eq!(tagged.audio_sha, MP3);
        assert_ne!(tagged.file_sha, bare.file_sha);
    }
    /// The same frames can start and end elsewhere, and the same samples can
    /// play at another speed. Neither may pass for the same sound.
    #[test]
    fn a_sound_also_needs_the_same_speed_start_and_length() {
        let dir = std::env::temp_dir().join(format!("selecta-sound-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let sound = |name: &str, bytes: Vec<u8>| {
            let path = dir.join(name);
            std::fs::write(&path, &bytes).unwrap();
            let edit = Id(Sha256::digest(&bytes).into());
            super::sound(&path, edit, &|| true)
        };
        let little: Vec<u8> = samples()
            .iter()
            .flat_map(|s| (*s as i16).to_le_bytes())
            .collect();
        let bytes = wave(1, 16, 16, &little);
        let plain = sound("a.wav", bytes.clone()).unwrap();
        let mut tagged = bytes.clone();
        tagged.extend(chunk(b"id3 ", b"new title", false));
        assert_eq!(sound("b.wav", tagged).unwrap(), plain);
        // The rate sits after the RIFF, LIST and fmt headers.
        let at = bytes.windows(4).position(|w| w == 48000u32.to_le_bytes());
        let mut fast = bytes.clone();
        fast[at.unwrap()..][..4].copy_from_slice(&44100u32.to_le_bytes());
        assert_eq!(identify(fast.clone()).unwrap().audio_sha, WAV16);
        assert_ne!(sound("c.wav", fast).unwrap(), plain);

        let mut frame = vec![0xff, 0xfb, 0x90, 0x00];
        frame.resize(417, 0);
        let headed = |delay: u32, padding: u32| {
            let mut info = frame.clone();
            info[36..40].copy_from_slice(b"Info");
            info[43] = 1; // The frame count follows.
            info[47] = 8;
            info[48..53].copy_from_slice(b"Lavf6");
            info[69..72].copy_from_slice(&((delay << 12) | padding).to_be_bytes()[1..]);
            [info, frame.repeat(8)].concat()
        };
        let mp3 = sound("a.mp3", headed(576, 700)).unwrap();
        let tag = b"ID3\x03\0\0\0\0\0\x05title".to_vec();
        let retagged = [tag, headed(576, 700)].concat();
        assert_eq!(sound("b.mp3", retagged).unwrap(), mp3);
        for other in [headed(1105, 700), headed(576, 100), frame.repeat(8)] {
            assert_eq!(
                identify(other.clone()).unwrap().audio_sha,
                identify(headed(576, 700)).unwrap().audio_sha
            );
            assert_ne!(sound("c.mp3", other).unwrap(), mp3);
        }

        let path = dir.join("a.wav");
        let edit = Id(Sha256::digest(&bytes).into());
        assert!(super::sound(&path, Id::default(), &|| true).is_err());
        assert!(super::sound(&path, edit, &|| false).is_err());
        let m4a = b"\0\0\0\x20ftypM4A \0\0\0\0".to_vec();
        assert!(sound("a.m4a", m4a).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
    const WAV16: &str = "f96179e28faf1d7079da10617dae7857d1c1a8007ae1a03bdd0755700cc47ea5";
    const WAV24: &str = "5b7ed4a21d6211679cab999872aa68fa3a18ebd104669521d260f5bcc211901f";
    const WAV20: &str = "d3e446d9fccccdbd95dc5a85624af2ae5373e2d603f87f5f50e3ce64e9689f54";
    const WAV8: &str = "010018ae1e90ac62e4913579f5aa30c5dc0e13681935656f6d8d31b3b575b9cb";
    const FLOAT: &str = "886ae626d9103c9fcf19287f7f3a413746298d98428e417d66a364c145c6487b";
    const MP3: &str = "fb5058478461b1a4c488f0aa02293c3e76243032b3c4acfb0438fd0959e7a619";
}
