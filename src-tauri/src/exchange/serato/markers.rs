//! Serato's embedded timing data is optional. A malformed marker never
//! disables an otherwise playable file or falls back to a similarly named one.
mod tags;
use super::{Exported, Fields, Path};
use crate::exchange::Cue;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD_PAD_INDIFFERENT};
use selecta_engine::{Entry, HZ, RATE};
use std::collections::BTreeMap;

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

fn base64(raw: &[u8], short_tail: bool) -> Result<Vec<u8>> {
    ensure!(raw.len() <= 2 * 1024 * 1024, "Large marker");
    let mut text = raw
        .iter()
        .copied()
        .filter(|v| !matches!(v, b'\r' | b'\n'))
        .collect::<Vec<_>>();
    if short_tail && text.len() % 4 == 1 {
        text.push(b'A');
    }
    Ok(STANDARD_PAD_INDIFFERENT.decode(text)?)
}

fn be32(bytes: &[u8]) -> Result<u32> {
    Ok(u32::from_be_bytes(bytes.try_into()?))
}

fn markers2(raw: &[u8]) -> Result<Points> {
    let raw = raw
        .strip_prefix(&[1, 1])
        .context("Unrecognized Markers2 version")?;
    let end = raw.iter().position(|b| *b == 0).unwrap_or(raw.len());
    ensure!(raw[end..].iter().all(|b| *b == 0), "Bad marker padding");
    let decoded = base64(&raw[..end], true)?;
    let mut data = decoded
        .strip_prefix(&[1, 1])
        .context("Unrecognized marker version")?;
    let mut points = Points::new();
    let mut total = 0usize;
    while !data.is_empty() && data[0] != 0 {
        total += 1;
        ensure!(total <= 1024, "Too many markers");
        let n = data
            .iter()
            .take(64)
            .position(|b| *b == 0)
            .context("Missing marker type")?;
        let kind = take(&mut data, n + 1)?;
        let size = be32(take(&mut data, 4)?)? as usize;
        let value = take(&mut data, size)?;
        let (is_loop, offset, color) = match kind {
            b"CUE\0" => (false, 12, 7),
            b"LOOP\0" => (true, 20, 15),
            _ => continue,
        };
        ensure!(size > offset && value[0] == 0, "Malformed marker");
        let slot = value[1];
        if slot >= if is_loop { 9 } else { 8 } {
            continue;
        }
        let label = value[offset..]
            .strip_suffix(&[0])
            .context("Missing marker label terminator")?;
        ensure!(!label.contains(&0), "Invalid marker name");
        let point = Point {
            start: be32(&value[2..6])?,
            end: if is_loop {
                Some(be32(&value[6..10])?)
            } else {
                None
            },
            color: be32(&value[color - 1..color + 3])? & 0xff_ffff,
            name: std::str::from_utf8(label)?.chars().take(128).collect(),
        };
        ensure!(
            points.insert((is_loop, slot), point).is_none(),
            "Duplicate Serato marker"
        );
    }
    ensure!(data.iter().all(|b| *b == 0), "Malformed marker tail");
    Ok(points)
}

fn legacy(raw: &[u8], points: &mut Points) -> Result<()> {
    ensure!(
        raw.len() == 318 && raw.starts_with(&[2, 5, 0, 0, 0, 14]),
        "Unknown Markers_ layout"
    );
    let unpack =
        |bits: &[u8]| bits.iter().fold(0u32, |v, b| (v << 7) | u32::from(b & 127)) & 0xff_ffff;
    for (i, block) in raw[6..314].as_chunks::<22>().0.iter().enumerate() {
        let is_loop = i >= 5;
        let slot = if is_loop { i - 5 } else { i } as u8;
        let address = (is_loop, slot);
        if block[0] == 127 {
            points.remove(&address);
            continue;
        }
        ensure!(
            block[0] == 0 && block[20] == if is_loop { 3 } else { 1 },
            "Invalid legacy marker"
        );
        ensure!(!is_loop || block[5] == 0, "Legacy loop has no end");
        // Older records own positions for the first five cues and nine loops.
        // The second tag supplies their names and the remaining hot cues.
        let point = points.entry(address).or_default();
        point.start = unpack(&block[1..5]);
        point.color = unpack(&block[16..20]);
        point.end = is_loop.then(|| unpack(&block[6..10]));
    }
    Ok(())
}

fn frames(ms: u32) -> u64 {
    (u64::from(ms) * u64::from(RATE) + 500) / 1000
}

fn grid(bytes: &[u8], duration: f64) -> Option<Fields> {
    if bytes.len() != 15 || bytes[..6] != [1, 0, 0, 0, 0, 1] {
        return None;
    }
    let start = f32::from_be_bytes(bytes[6..10].try_into().ok()?) as f64;
    let bpm = f32::from_be_bytes(bytes[10..14].try_into().ok()?) as f64;
    if !(0.0..duration).contains(&start) || !(30.0..=360.0).contains(&bpm) {
        return None;
    }
    Some(Fields::from([
        ("Inizio".into(), start.to_string()),
        ("Bpm".into(), bpm.to_string()),
        ("Battito".into(), "1".into()),
    ]))
}

fn install(tags: tags::Tags, duration: f64, item: &mut Exported) -> Result<()> {
    if let Some(data) = tags.grid {
        if let Some(anchor) = grid(&data, duration) {
            item.tempos.push(anchor);
        } else {
            item.fields
                .insert("SeratoGrid".into(), "Check this grid manually".into());
        }
    }
    let mut points = tags
        .modern
        .as_deref()
        .map(markers2)
        .transpose()?
        .unwrap_or_default();
    if let Some(data) = tags.older {
        legacy(&data, &mut points)?;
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
        item.cues.push(Cue {
            key,
            at,
            end,
            name: point.name,
            slot: (!is_loop).then_some(usize::from(index)),
            kind: kind.into(),
        });
    }
    Ok(())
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
    if tags::read(path)
        .and_then(|tags| install(tags, duration, item))
        .is_err()
    {
        item.fields.insert(
            "SeratoMarkers".into(),
            "Could not verify all embedded marks".into(),
        );
    }
}
