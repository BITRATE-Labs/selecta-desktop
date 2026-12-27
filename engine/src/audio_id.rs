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
use std::{io::Read, path::Path};
use symphonia::core::{
    audio::AudioBufferRef,
    codecs::{CODEC_TYPE_MP3, DecoderOptions},
    formats::FormatOptions,
    io::MediaSourceStream,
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

// ponytail: the whole file sits in memory, one at a time. Stream it if
// recordings near this limit become common.
const MAX_FILE: u64 = 1024 * 1024 * 1024;

pub fn audio_facts(path: &Path) -> Result<AudioFacts> {
    identify(read(path, &|| true)?, &|| true)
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
    let bytes = read(path, current)?;
    let copy =
        (!matches!(bytes.get(..4), Some(b"RIFF" | b"FORM" | b"fLaC"))).then(|| bytes.clone());
    let facts = identify(bytes, current)?;
    ensure!(facts.file_sha == edit.to_string(), "This file has changed");
    // The PCM hash covers every sample, so it fixes the length too.
    let (start, frames) = match copy {
        Some(bytes) => mp3_range(bytes, current)?,
        None => (0, 0),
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

fn read(path: &Path, current: &dyn Fn() -> bool) -> Result<Vec<u8>> {
    let size = path.metadata()?.len();
    ensure!(size <= MAX_FILE, "This file is larger than 1 GiB");
    let mut file = std::fs::File::open(path)?.take(MAX_FILE);
    let mut bytes = Vec::with_capacity(size as usize);
    while file.by_ref().take(CHUNK as u64).read_to_end(&mut bytes)? > 0 {
        ensure!(current(), STOPPED);
    }
    Ok(bytes)
}

const CHUNK: usize = 1 << 20;
const STOPPED: &str = "Stopped reading this file";
fn update(hash: &mut Sha256, bytes: &[u8], current: &dyn Fn() -> bool) -> Result<()> {
    for part in bytes.chunks(CHUNK) {
        ensure!(current(), STOPPED);
        hash.update(part);
    }
    Ok(())
}

/// Samples the player skips at the start, and those it plays. Reads packet
/// headers without decoding.
fn mp3_range(bytes: Vec<u8>, current: &dyn Fn() -> bool) -> Result<(u64, u64)> {
    let source = Box::new(std::io::Cursor::new(bytes));
    let format = crate::track::probe_source(source, Path::new("audio.mp3"))?.format;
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

fn identify(bytes: Vec<u8>, current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    let mut whole = Sha256::new();
    update(&mut whole, &bytes, current)?;
    let file_sha = hex::encode(whole.finalize());
    ensure!(bytes.len() >= 12, "This file is too short to be music");
    let mut facts = match (&bytes[..4], &bytes[8..12]) {
        (b"RIFF", b"WAVE") => wav(&bytes, current)?,
        (b"FORM", b"AIFF" | b"AIFC") => aiff(&bytes, current)?,
        (b"fLaC", _) => flac(bytes, current)?,
        _ if bytes.starts_with(b"ID3") || (bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0) => {
            mp3(&bytes, current)?
        }
        // AAC and ALAC files are left out: a wrong name would be permanent.
        _ => bail!("Selecta can add WAV, AIFF, FLAC and MP3 files"),
    };
    facts.file_sha = file_sha;
    Ok(facts)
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
/// Both containers pad an odd chunk without counting the pad byte.
fn chunks(bytes: &[u8], little: bool) -> impl Iterator<Item = (&[u8], &[u8])> {
    let mut at = 12;
    std::iter::from_fn(move || {
        let head = bytes.get(at..at + 8)?;
        let raw = head[4..].try_into().unwrap();
        let size = if little {
            u32::from_le_bytes(raw)
        } else {
            u32::from_be_bytes(raw)
        } as usize;
        let start = at + 8;
        at = start + size + size % 2;
        Some((
            &head[..4],
            &bytes[start..start.saturating_add(size).min(bytes.len())],
        ))
    })
}

/// Hash integer samples in the canonical form. `raw` holds whole samples in a
/// container of `spec.width()` bytes, with any spare low bits at zero.
fn canonical(
    hash: &mut Sha256,
    raw: &[u8],
    spec: &Pcm,
    big: bool,
    unsigned: bool,
    current: &dyn Fn() -> bool,
) -> Result<()> {
    let width = spec.width();
    let shift = width as u32 * 8 - spec.bits;
    if !(big && width > 1) && !unsigned && shift == 0 {
        return update(hash, raw, current);
    }
    ensure!(!unsigned || width == 1, "Unsupported sample format");
    let mut out = Vec::with_capacity(1 << 20);
    for part in raw.chunks((1 << 20) / width * width) {
        ensure!(current(), STOPPED);
        out.clear();
        for sample in part.chunks_exact(width) {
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
    }
    Ok(())
}

fn wav(bytes: &[u8], current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    let (mut fmt, mut data) = (None, None);
    for (id, body) in chunks(bytes, true) {
        match id {
            b"fmt " => fmt = Some(body),
            b"data" => data = Some(body),
            _ => {}
        }
        if fmt.is_some() && data.is_some() {
            break;
        }
    }
    let fmt = fmt.context("This WAV file has no format")?;
    let data = data.context("This WAV file has no audio")?;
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
    let data = &data[..data.len() - data.len() % frame];
    let frames = (data.len() / frame) as u64;
    ensure!(frames > 0, "This WAV file has no audio");
    let mut hash = domain(if float { "pcmFloat" } else { "pcm" });
    if float {
        update(&mut hash, data, current)?;
    } else {
        // 24 bits in a 32-bit container is the same master as packed 24-bit.
        let spare = held - spec.width();
        let narrow: Vec<u8>;
        let samples = if spare == 0 {
            data
        } else {
            ensure!(
                data.chunks_exact(held)
                    .all(|s| s[..spare].iter().all(|b| *b == 0)),
                "This file's samples don't match its stated bit depth"
            );
            narrow = data
                .chunks_exact(held)
                .flat_map(|s| s[spare..].iter().copied())
                .collect();
            &narrow
        };
        // WAV is unsigned below nine bits and signed above.
        canonical(&mut hash, samples, &spec, false, spec.bits <= 8, current)?;
    }
    Ok(spec.facts("wav", float, hash, frames))
}

fn aiff(bytes: &[u8], current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    let (mut comm, mut sound) = (None, None);
    for (id, body) in chunks(bytes, false) {
        match id {
            b"COMM" => comm = Some(body),
            b"SSND" => sound = Some(body),
            _ => {}
        }
        if comm.is_some() && sound.is_some() {
            break;
        }
    }
    let comm = comm.context("This AIFF file has no format")?;
    let sound = sound.context("This AIFF file has no audio")?;
    let little = match (&bytes[8..12], comm.get(18..22)) {
        // Common macOS exports store little-endian samples in an AIFF file.
        (b"AIFC", Some(b"sowt")) => true,
        (b"AIFC", Some(b"NONE") | None) | (b"AIFF", _) => false,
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
    let offset = u32::from_be_bytes(number(sound, 0)?) as usize;
    let sound = sound
        .get(8usize.saturating_add(offset)..)
        .filter(|s| !s.is_empty())
        .context("This AIFF file is incomplete")?;
    let frame = spec.width() * spec.channels as usize;
    let frames = (u32::from_be_bytes(number(comm, 2)?) as usize).min(sound.len() / frame);
    ensure!(frames > 0, "This AIFF file has no audio");
    let mut hash = domain("pcm");
    canonical(
        &mut hash,
        &sound[..frames * frame],
        &spec,
        !little,
        false,
        current,
    )?;
    Ok(spec.facts("aiff", false, hash, frames as u64))
}

fn flac(bytes: Vec<u8>, current: &dyn Fn() -> bool) -> Result<AudioFacts> {
    let stream = MediaSourceStream::new(Box::new(std::io::Cursor::new(bytes)), Default::default());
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
fn mp3(bytes: &[u8], current: &dyn Fn() -> bool) -> Result<AudioFacts> {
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
        // Not masked, to match the website on a malformed size.
        let size = bytes[6..10]
            .iter()
            .fold(0usize, |n, b| (n << 7) | usize::from(*b));
        at = 10 + size + if bytes[5] & 0x10 != 0 { 10 } else { 0 };
        ensure!(
            bytes.get(at..at + 4) != Some(b"fLaC"),
            "Remove the ID3 tag from this FLAC file first"
        );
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
    update(&mut hash, audio, current)?;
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
        super::identify(bytes, &|| true)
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
