//! Read the first beat of an optional DAT analysis file for an exact source
//! row. Limit both the file read and the number of sections visited. A bad
//! grid must never prevent normal audio loading. See ORIGINS.md for PQTZ.
use super::*;
use std::io::{Seek, SeekFrom};

fn be32(bytes: &[u8]) -> u32 {
    u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}
#[derive(Debug, PartialEq)]
struct First {
    beat: u16,
    hundredths: u16,
    millis: u32,
}
fn first(mut file: impl Read + Seek) -> Option<First> {
    let mut tag = [0u8; 12];
    file.read_exact(&mut tag).ok()?;
    if &tag[..4] != b"PMAI" {
        return None;
    }
    let mut cursor = be32(&tag[4..8]);
    let end = be32(&tag[8..]);
    if cursor < 12 || end > 8 * 1024 * 1024 || u64::from(end) > file.seek(SeekFrom::End(0)).ok()? {
        return None;
    }
    for _ in 0..128 {
        if cursor.checked_add(12)? > end {
            return None;
        }
        file.seek(SeekFrom::Start(u64::from(cursor))).ok()?;
        file.read_exact(&mut tag).ok()?;
        let head = be32(&tag[4..8]);
        let len = be32(&tag[8..]);
        cursor = cursor.checked_add(len)?;
        if head < 12 || head > len || cursor > end {
            return None;
        }
        if &tag[..4] == b"PQTZ" {
            if head != 24 || len < 32 {
                return None;
            }
            let mut data = [0u8; 20];
            file.read_exact(&mut data).ok()?;
            let count = be32(&data[8..]);
            if count == 0 || count > (len - head) / 8 {
                return None;
            }
            let beat = u16::from_be_bytes([data[12], data[13]]);
            let hundredths = u16::from_be_bytes([data[14], data[15]]);
            let millis = be32(&data[16..]);
            return ((1..=4).contains(&beat)
                && (3000..=36000).contains(&hundredths)
                && millis < 86_400_000)
                .then_some(First {
                    beat,
                    hundredths,
                    millis,
                });
        }
    }
    None
}
fn read_data(db: &Path, relative: &str) -> Option<First> {
    if !relative.to_ascii_lowercase().ends_with(".dat")
        || relative.contains([':', '\\'])
        || relative.split('/').any(|p| matches!(p, "" | "." | ".."))
    {
        return None;
    }
    let name = Path::new(relative)
        .file_name()?
        .to_string_lossy()
        .to_ascii_uppercase();
    if !name.starts_with("ANLZ") {
        return None;
    }
    let root = db.parent()?;
    for base in [root.join("share"), root.to_owned()] {
        let path = base.join(relative);
        if path.is_file()
            && path
                .canonicalize()
                .ok()?
                .starts_with(base.canonicalize().ok()?)
        {
            return first(fs::File::open(&path).ok()?);
        }
    }
    None
}

pub fn apply(db: &Path, index: &Index, key: &str, item: &Exported, entry: &mut Entry) {
    let read = |k: &str| index.analysis.get(k).and_then(|path| read_data(db, path));
    // An exact local beatgrid always wins. Only look for a provider grid
    // while preparing the chosen file, never for every row on startup.
    let first = read(key).map(|a| (a, 0, "rekordbox")).or_else(|| {
        if !item.tempos.is_empty() {
            return None;
        }
        index
            .provider_grids
            .get(key)?
            .iter()
            .find_map(|(source, shift)| {
                read(source).map(|a| (a, *shift, if *shift == 0 { "provider" } else { "rebased" }))
            })
    });
    let Some((a, shift, origin)) = first else {
        item.apply(entry);
        return;
    };
    let mut row = item.clone();
    let marker = Fields::from([
        ("Bpm".into(), (f64::from(a.hundredths) / 100.).to_string()),
        ("Inizio".into(), (f64::from(a.millis) / 1000.).to_string()),
        ("Battito".into(), a.beat.to_string()),
    ]);
    row.tempos.clear();
    let source = Exported {
        tempos: vec![marker],
        ..Default::default()
    };
    beatport::timing::grid(&mut row, &source, shift);
    row.apply(entry);
    if entry.has_grid && !row.tempos.is_empty() {
        entry.meta.insert("SelectaGridSource".into(), origin.into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    fn fixture() -> Vec<u8> {
        let mut bytes = Vec::new();
        for tag in [
            *b"PMAI",
            12u32.to_be_bytes(),
            56u32.to_be_bytes(),
            *b"PPTH",
            12u32.to_be_bytes(),
            12u32.to_be_bytes(),
            *b"PQTZ",
            24u32.to_be_bytes(),
            32u32.to_be_bytes(),
            [0; 4],
            [0; 4],
            1u32.to_be_bytes(),
            [0, 2, 67, 248],
            158u32.to_be_bytes(),
        ] {
            bytes.extend_from_slice(&tag)
        }
        bytes
    }
    #[test]
    fn optional_grid_is_bounded_and_retains_phase() {
        let bytes = fixture();
        assert_eq!(
            first(Cursor::new(&bytes)),
            Some(First {
                beat: 2,
                hundredths: 17400,
                millis: 158
            })
        );
        for i in 0..bytes.len() {
            assert!(first(Cursor::new(&bytes[..i])).is_none());
        }
        for i in [4, 8, 16, 20, 28, 32, 44, 48, 52] {
            let mut corrupt = bytes.clone();
            corrupt[i..i + 4].copy_from_slice(&u32::MAX.to_be_bytes());
            assert_eq!(first(Cursor::new(corrupt)), None)
        }
    }
    #[test]
    #[ignore = "requires a temporary local comparison from Scripts/Rekordbox/check_copy.py"]
    fn compare_grid_sample() -> Result<()> {
        let stage = PathBuf::from(
            std::env::var_os("SELECTA_DESKTOP_GRID_SAMPLE").context("Missing test copy")?,
        );
        let db = stage.join("master.db");
        let index =
            super::super::index_from(&fs::read(stage.join("library.json"))?, |_, _| Ok(()))?;
        let sample: HashMap<String, [u32; 3]> =
            serde_json::from_slice(&fs::read(stage.join("expected.json"))?)?;
        let mut beats = std::collections::BTreeSet::new();
        for (key, [beat, hundredths, millis]) in &sample {
            let first = read_data(&db, &index.analysis[key]).context("Missing first beat")?;
            assert_eq!(
                [
                    u32::from(first.beat),
                    u32::from(first.hundredths),
                    first.millis
                ],
                [*beat, *hundredths, *millis]
            );
            beats.insert(*beat);
        }
        ensure!(!sample.is_empty(), "No beat samples");
        println!(
            "Verified first beat, BPM and time in {} grids. Beat positions {beats:?}. {} records, {} playlists.",
            sample.len(),
            index.items.len(),
            index.lists.len()
        );
        Ok(())
    }
    #[test]
    fn analysis_is_relative_and_optional() -> Result<()> {
        let home = tempfile::tempdir()?;
        let db = home.path().join("master.db");
        fs::create_dir_all(home.path().join("share/analysis"))?;
        fs::write(home.path().join("share/analysis/ANLZ0000.DAT"), fixture())?;
        assert_eq!(read_data(&db, "analysis/ANLZ0000.DAT").unwrap().millis, 158);
        for invalid in [
            "../share/ANLZ0000.DAT",
            "C:/ANLZ.DAT",
            "/ANLZ.DAT",
            "analysis/OTHER.DAT",
            "ANLZ0000.EXT",
        ] {
            assert!(read_data(&db, invalid).is_none())
        }
        Ok(())
    }
}
