//! DeviceSQL layout: https://djl-analysis.deepsymmetry.org/rekordbox-export-analysis/exports.html
use super::*;
use std::io::{Seek, SeekFrom};

fn word(bytes: &[u8], at: usize) -> Result<u16> {
    let pair = bytes
        .get(at..at + 2)
        .context("Truncated Device Library row")?;
    Ok(u16::from_le_bytes(pair.try_into()?))
}

fn int(bytes: &[u8], at: usize) -> Result<u32> {
    let data = bytes
        .get(at..at + 4)
        .context("Truncated Device Library field")?;
    Ok(u32::from_le_bytes(data.try_into()?))
}

fn string(row: &[u8], at: usize) -> Result<String> {
    let data = row
        .get(at..)
        .context("Invalid Device Library text offset")?;
    let kind = *data.first().context("Missing Device Library text")?;
    let (start, end) = match kind {
        0x40 | 0x90 => (4, word(data, 1)? as usize),
        n if n & 1 == 1 => (1, (n >> 1) as usize),
        _ => bail!("Unsupported Device Library string type"),
    };
    let body = data
        .get(start..end)
        .context("Truncated Device Library text")?;
    if kind == 0x90 {
        ensure!(
            body.len().is_multiple_of(2),
            "Invalid Device Library UTF-16"
        );
        Ok(String::from_utf16(
            &body
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| u16::from_le_bytes([p[0], p[1]]))
                .collect::<Vec<_>>(),
        )?)
    } else {
        Ok(std::str::from_utf8(body)?.to_owned())
    }
}

// Deleted offsets are arbitrary. Use only live offsets, in physical order,
// to confine string reads to the current row and exclude the page footer.
fn rows(page: &[u8], mut visit: impl FnMut(&[u8]) -> Result<()>) -> Result<()> {
    if page[27] & 0x40 != 0 {
        return Ok(());
    }
    let count = usize::from(word(page, 24)? & 0x1fff);
    let footer = count * 2 + count.div_ceil(16) * 4;
    ensure!(
        footer + 40 <= page.len(),
        "Invalid Device Library row count"
    );
    let end = page.len() - footer;
    let mut starts = Vec::new();
    for slot in 0..count {
        let base = page.len() - 36 * (slot / 16);
        if word(page, base - 4)? & (1 << (slot % 16)) != 0 {
            let at = 40 + usize::from(word(page, base - 6 - 2 * (slot % 16))?);
            ensure!(at < end, "Invalid Device Library row offset");
            starts.push(at);
        }
    }
    starts.sort_unstable();
    starts.push(end);
    for span in starts.windows(2) {
        visit(&page[span[0]..span[1]])?;
    }
    Ok(())
}

type Names = HashMap<(u32, u32), String>;

fn lookup(kind: u32, row: &[u8], names: &mut Names) -> Result<()> {
    let (id, at) = match kind {
        2 | 3 => {
            let (id, near) = if kind == 2 { (4, 9) } else { (12, 21) };
            let offset = if word(row, 0)? & 4 != 0 {
                word(row, near + 1)? as usize
            } else {
                *row.get(near).context("Missing Device Library name")? as usize
            };
            (id, offset)
        }
        5 => (0, 8),
        _ => (0, 4),
    };
    names.insert((kind, int(row, id)?), string(row, at)?);
    Ok(())
}

fn numeric_fields(row: &[u8], fields: &mut Fields) -> Result<()> {
    for (key, value) in [
        ("TotalTime", u32::from(word(row, 84)?)),
        ("Year", u32::from(word(row, 80)?)),
        ("PlayCount", u32::from(word(row, 78)?)),
        ("Size", int(row, 16)?),
        ("BitRate", int(row, 48)?),
        ("TrackNumber", int(row, 52)?),
        ("Rating", u32::from(row[89])),
        ("SampleRate", int(row, 8)?),
        ("BitsPerSample", u32::from(word(row, 82)?)),
        ("Colour", u32::from(row[88])),
    ] {
        if value > 0 {
            fields.insert(key.into(), value.to_string());
        }
    }
    Ok(())
}

fn track(row: &[u8], names: &Names, library: &mut Library) -> Result<()> {
    ensure!(row.len() >= 136, "Truncated Device Library track");
    let text = |slot: usize| -> Result<String> {
        let at = word(row, 94 + slot * 2)?;
        if at == 0 {
            return Ok(String::new());
        }
        ensure!(at >= 136, "Invalid Device Library track text offset");
        string(row, at as usize)
    };
    let mut fields = Fields::new();
    for (key, slot) in [
        ("Name", 17),
        ("Comments", 16),
        ("Mix", 12),
        ("DateAdded", 10),
        ("ReleaseDate", 11),
    ] {
        let value = text(slot)?;
        if !value.is_empty() {
            fields.insert(key.into(), value);
        }
    }
    for (key, kind, at) in [
        ("Artist", 2, 68),
        ("Album", 3, 64),
        ("Genre", 1, 60),
        ("Label", 4, 40),
        ("Tonality", 5, 32),
        ("Remixer", 2, 44),
        ("Composer", 2, 12),
    ] {
        if let Some(name) = names.get(&(kind, int(row, at)?)) {
            fields.insert(key.into(), name.clone());
        }
    }
    numeric_fields(row, &mut fields)?;
    library.track(int(row, 72)?, &text(20)?, int(row, 56)?, fields)
}

pub(super) fn load(
    mut file: fs::File,
    library: &mut Library,
    progress: &mut impl FnMut(usize, usize) -> Result<()>,
) -> Result<()> {
    let len = file.metadata()?.len();
    let mut header = [0; 28];
    file.read_exact(&mut header)
        .context("Incomplete Device Library header")?;
    let size = int(&header, 4)? as usize;
    let tables = int(&header, 8)? as usize;
    ensure!(
        int(&header, 0)? == 0
            && (512..=65536).contains(&size)
            && size.is_power_of_two()
            && len.is_multiple_of(size as u64)
            && tables <= (size - 28) / 16,
        "Invalid Device Library header"
    );
    let mut directory = vec![0; tables * 16];
    file.read_exact(&mut directory)?;
    let mut chains = BTreeMap::new();
    for entry in directory.as_chunks::<16>().0 {
        let kind = int(entry, 0)?;
        if matches!(kind, 0..=5 | 7 | 8) {
            ensure!(
                chains
                    .insert(kind, (int(entry, 8)?, int(entry, 12)?))
                    .is_none(),
                "Duplicate Device Library table"
            );
        }
    }
    ensure!(chains.contains_key(&0), "Device Library has no track table");
    let mut page = vec![0; size];
    let mut visited = HashSet::new();
    let mut names = Names::new();
    // Read lookup tables before resolving tracks, regardless of disk order.
    for kind in [1, 2, 3, 4, 5, 0, 7, 8] {
        let Some(&(mut current, last)) = chains.get(&kind) else {
            continue;
        };
        if current == 0 && last == 0 {
            continue;
        }
        loop {
            if visited.len().is_multiple_of(16) {
                progress(visited.len(), (len / size as u64) as usize)?;
            }
            let offset = u64::from(current) * size as u64;
            ensure!(
                current != 0 && offset < len && visited.insert(current),
                "Invalid or circular Device Library page chain"
            );
            file.seek(SeekFrom::Start(offset))?;
            file.read_exact(&mut page)?;
            ensure!(
                int(&page, 4)? == current && int(&page, 8)? == kind,
                "Wrong Device Library page"
            );
            rows(&page, |row| {
                library.count_row()?;
                match kind {
                    0 => track(row, &names, library),
                    7 => library.node(
                        int(row, 0)?,
                        int(row, 12)?,
                        int(row, 8)?,
                        int(row, 16)? != 0,
                        string(row, 20)?,
                    ),
                    8 => {
                        library.entry(int(row, 8)?, int(row, 0)?, int(row, 4)?);
                        Ok(())
                    }
                    _ => lookup(kind, row, &mut names),
                }
            })?;
            if current == last {
                break;
            }
            current = int(&page, 12)?;
        }
    }
    Ok(())
}
