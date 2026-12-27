//! Serato's embedded timing data is optional. A malformed marker never
//! disables an otherwise playable file or falls back to a similarly named one.
mod tags;
use super::{Exported, Fields, Path};
use crate::exchange::Cue;
use anyhow::{Context, Result, ensure};
use base64::{
    Engine,
    alphabet::STANDARD,
    engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig},
};
use selecta_desk::catalog::{CueStyle, Ink, Symbol};
use selecta_engine::{Entry, HZ, RATE};
use std::collections::BTreeMap;

// Serato leaves out the padding and does not always clear the unused bits.
const BASE64: GeneralPurpose = GeneralPurpose::new(
    &STANDARD,
    GeneralPurposeConfig::new()
        .with_decode_allow_trailing_bits(true)
        .with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

type Points = BTreeMap<(bool, u8), Point>;
#[derive(Default)]
struct Point {
    start: u32,
    end: Option<u32>,
    color: u32,
    name: String,
}

fn take<'a>(data: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (head, tail) = data.split_at_checked(n).context("Incomplete marker")?;
    *data = tail;
    Ok(head)
}

/// One character past a whole group holds too few bits for a byte. Serato
/// adds one after the grid in FLAC and MP4 files. In a list of marks it
/// starts the final byte instead.
fn base64(raw: &[u8], short_tail: bool) -> Result<Vec<u8>> {
    ensure!(raw.len() <= 2 * 1024 * 1024, "Large marker");
    let mut text = raw
        .iter()
        .copied()
        .filter(|v| !matches!(v, b'\r' | b'\n'))
        .collect::<Vec<_>>();
    if text.len() % 4 == 1 {
        if short_tail {
            text.push(b'A');
        } else {
            text.pop();
        }
    }
    Ok(BASE64.decode(text)?)
}

fn be32(bytes: &[u8]) -> Result<u32> {
    Ok(u32::from_be_bytes(bytes.try_into()?))
}

fn mark(kind: &[u8], value: &[u8]) -> Option<((bool, u8), Point)> {
    let (is_loop, offset, color) = match kind {
        b"CUE\0" => (false, 12, 7),
        b"LOOP\0" => (true, 20, 15),
        _ => return None,
    };
    if value.len() <= offset || value[0] != 0 || value[1] >= if is_loop { 9 } else { 8 } {
        return None;
    }
    let label = value[offset..].split(|b| *b == 0).next()?;
    let point = Point {
        start: be32(&value[2..6]).ok()?,
        end: if is_loop {
            Some(be32(&value[6..10]).ok()?)
        } else {
            None
        },
        color: be32(&value[color - 1..color + 3]).ok()? & 0xff_ffff,
        name: String::from_utf8_lossy(label).chars().take(128).collect(),
    };
    // Other programs fill unused pads with a black cue at the very start.
    (is_loop || point.start != 0 || point.color != 0).then_some(((is_loop, value[1]), point))
}

/// The marks that could be read, and whether the whole tag could.
fn markers2(raw: &[u8]) -> Result<(Points, bool)> {
    let raw = raw
        .strip_prefix(&[1, 1])
        .context("Unrecognized Markers2 version")?;
    let end = raw.iter().position(|b| *b == 0).unwrap_or(raw.len());
    let decoded = base64(&raw[..end], true)?;
    let mut data = decoded
        .strip_prefix(&[1, 1])
        .context("Unrecognized marker version")?;
    let mut points = Points::new();
    let mut total = 0usize;
    while !data.is_empty() && data[0] != 0 {
        total += 1;
        ensure!(total <= 1024, "Too many markers");
        let mut entry = || -> Result<(&[u8], &[u8])> {
            let n = data
                .iter()
                .take(64)
                .position(|b| *b == 0)
                .context("Missing marker type")?;
            let kind = take(&mut data, n + 1)?;
            let size = be32(take(&mut data, 4)?)? as usize;
            Ok((kind, take(&mut data, size)?))
        };
        // Nothing after a broken length can be trusted.
        let Ok((kind, value)) = entry() else {
            return Ok((points, false));
        };
        if let Some((address, point)) = mark(kind, value) {
            points.entry(address).or_insert(point);
        }
    }
    Ok((points, true))
}

/// The older list of five cues and nine loops. MP4 files hold plain numbers.
fn legacy(raw: &[u8], points: &mut Points) -> Result<()> {
    ensure!(
        raw.starts_with(&[2, 5, 0, 0, 0, 14]) && matches!(raw.len(), 276 | 277 | 318),
        "Unknown Markers_ layout"
    );
    let packed = raw.len() == 318;
    let unpack =
        |bits: &[u8]| bits.iter().fold(0u32, |v, b| (v << 7) | u32::from(b & 127)) & 0xff_ffff;
    let size = if packed { 22 } else { 19 };
    for (i, block) in raw[6..6 + 14 * size].chunks_exact(size).enumerate() {
        let is_loop = i >= 5;
        let slot = if is_loop { i - 5 } else { i } as u8;
        let address = (is_loop, slot);
        let kind = if is_loop { 3 } else { 1 };
        let time = |at: usize| {
            if packed {
                (block[at] == 0).then(|| unpack(&block[at + 1..at + 5]))
            } else {
                let start = at / 5 * 4;
                be32(&block[start..start + 4])
                    .ok()
                    .filter(|n| *n != u32::MAX)
            }
        };
        let (found, color) = if packed {
            (block[20], unpack(&block[16..20]))
        } else {
            (block[17], be32(&block[13..17])? & 0xff_ffff)
        };
        let Some(start) = time(0) else {
            points.remove(&address);
            continue;
        };
        let end = time(5);
        let filler = !is_loop && start == 0 && color == 0;
        if found != kind || filler || is_loop && end.is_none() {
            continue;
        }
        // Older records own positions for the first five cues and nine loops.
        // The second tag supplies their names and the remaining hot cues.
        let point = points.entry(address).or_default();
        point.start = start;
        point.color = color;
        point.end = end.filter(|_| is_loop);
    }
    Ok(())
}

fn frames(ms: u32) -> u64 {
    (u64::from(ms) * u64::from(RATE) + 500) / 1000
}

/// The nearest of the colors Selecta has. Works on the saved values, whose
/// hue is close to the one Serato shows.
pub(super) fn ink(rgb: u32) -> Option<Ink> {
    let [_, r, g, b] = rgb.to_be_bytes().map(f64::from);
    let high = r.max(g).max(b);
    let spread = high - r.min(g).min(b);
    if spread < 32.0 {
        return (high > 160.0).then_some(Ink::Light);
    }
    let hue = if high == r {
        (g - b) / spread
    } else if high == g {
        2.0 + (b - r) / spread
    } else {
        4.0 + (r - g) / spread
    };
    Some(match (hue * 60.0).rem_euclid(360.0) as u32 {
        0..12 | 346.. => Ink::Red,
        12..46 => Ink::Orange,
        46..72 => Ink::Gold,
        72..170 => Ink::Mint,
        170..230 => Ink::Sky,
        230..292 => Ink::Violet,
        _ => Ink::Pink,
    })
}

/// Selecta plays one steady grid. A song that changes tempo gets the tempo
/// of its longest steady part, with the first beat of that part.
fn grid(bytes: &[u8], duration: f64) -> Option<Fields> {
    let count = u32::from_be_bytes(bytes.strip_prefix(&[1, 0])?.get(..4)?.try_into().ok()?);
    let marks = bytes.get(6..6 + usize::try_from(count).ok()?.checked_mul(8)?)?;
    let marks: Vec<(f64, [u8; 4])> = marks
        .as_chunks::<8>()
        .0
        .iter()
        .map(|m| {
            let at = f32::from_be_bytes([m[0], m[1], m[2], m[3]]);
            (f64::from(at), [m[4], m[5], m[6], m[7]])
        })
        .collect();
    // Start, end and beats of each part whose tempo stays within one percent.
    let mut parts: Vec<(f64, f64, f64)> = Vec::new();
    for (i, (at, value)) in marks.iter().enumerate() {
        let (end, beats) = match marks.get(i + 1) {
            Some((next, _)) => (*next, f64::from(u32::from_be_bytes(*value))),
            // The last mark has a tempo and runs to the end.
            None => {
                let bpm = f64::from(f32::from_be_bytes(*value));
                (duration, bpm * (duration - at) / 60.0)
            }
        };
        let rate = beats * 60.0 / (end - at);
        if !(30.0..=360.0).contains(&rate) || end <= *at {
            continue;
        }
        match parts.last_mut() {
            Some((start, last, sum))
                if *last == *at && (rate / (*sum * 60.0 / (*last - *start)) - 1.0).abs() < 0.01 =>
            {
                *last = end;
                *sum += beats;
            }
            _ => parts.push((*at, end, beats)),
        }
    }
    let (start, end, beats) = parts
        .into_iter()
        .max_by(|a, b| (a.1 - a.0).total_cmp(&(b.1 - b.0)))?;
    let bpm = if marks.len() == 1 {
        f64::from(f32::from_be_bytes(marks[0].1))
    } else {
        beats * 60.0 / (end - start)
    };
    // A first mark can sit before the audio. Stay on the same downbeats.
    let start = if start < 0.0 {
        start.rem_euclid(240.0 / bpm)
    } else {
        start
    };
    (start < duration).then(|| {
        Fields::from([
            ("Inizio".into(), start.to_string()),
            ("Bpm".into(), bpm.to_string()),
            ("Battito".into(), "1".into()),
        ])
    })
}

fn install(tags: tags::Tags, duration: f64, item: &mut Exported) {
    if let Some(data) = tags.grid {
        if let Some(anchor) = grid(&data, duration) {
            item.tempos.push(anchor);
        } else {
            item.fields
                .insert("SeratoGrid".into(), "Check this grid manually".into());
        }
    }
    let modern = tags.modern.as_deref().map(markers2);
    let mut whole = !tags.damaged && !matches!(modern, Some(Err(_) | Ok((_, false))));
    let mut points = modern
        .and_then(Result::ok)
        .map(|(points, _)| points)
        .unwrap_or_default();
    if let Some(data) = tags.older {
        whole &= legacy(&data, &mut points).is_ok();
    }
    if !whole {
        item.fields.insert(
            "SeratoMarkers".into(),
            "Could not verify all embedded marks".into(),
        );
    }
    let limit = (duration * HZ).round() as u64;
    for ((is_loop, index), point) in points {
        let at = frames(point.start);
        let end = point.end.map(frames);
        if at >= limit || end.is_some_and(|n| n <= at || n > limit) {
            item.fields.insert(
                "SeratoMarkers".into(),
                "A mark outside the playable range was skipped".into(),
            );
            continue;
        }
        let kind = if is_loop { "loop" } else { "cue" };
        let key = format!("serato:{kind}:{index}");
        let mut marker = Fields::from([
            ("SeratoKey".into(), key.clone()),
            ("StartMs".into(), point.start.to_string()),
            ("Color".into(), format!("#{:06x}", point.color)),
        ]);
        if let Some(ms) = point.end {
            marker.insert("EndMs".into(), ms.to_string());
        }
        item.markers.push(marker);
        // Serato shows every saved loop in the same blue, whatever is saved.
        let ink = if is_loop {
            Some(Ink::Sky)
        } else {
            ink(point.color)
        };
        item.cues.push(Cue {
            key,
            at,
            end,
            name: point.name,
            slot: (!is_loop).then_some(usize::from(index)),
            kind: kind.into(),
            art: ink.map(|ink| CueStyle {
                ink,
                icon: if is_loop { Symbol::Loop } else { Symbol::Mark },
            }),
            ..Default::default()
        });
    }
}

pub(super) fn attach(path: &Path, entry: &Entry, item: &mut Exported) {
    let Some(duration) = entry
        .meta
        .get("TotalTime")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|n| n.is_finite() && *n > 0.0)
    else {
        return;
    };
    match tags::read(path) {
        Ok(tags) => install(tags, duration, item),
        Err(_) => {
            item.fields.insert(
                "SeratoMarkers".into(),
                "Could not verify all embedded marks".into(),
            );
        }
    }
}
