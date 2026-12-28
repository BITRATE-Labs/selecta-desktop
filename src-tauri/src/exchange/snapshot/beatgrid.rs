//! Read the beats of an optional DAT analysis file for an exact source
//! row. Limit both the file read and the number of sections visited. A bad
//! grid must never prevent normal audio loading. See ORIGINS.md for PQTZ.
use super::*;
use selecta_desk::catalog::CueGrid;
use std::io::{Seek, SeekFrom};

fn be32(bytes: &[u8]) -> u32 {
    u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}
#[derive(Debug, PartialEq)]
struct First {
    beat: u16,
    hundredths: u16,
    millis: u32,
    times: Vec<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Pin {
    original: u64,
    beat: u32,
}

/// Remember the actual PQTZ beat number of an on-grid hot cue, memory
/// point or loop. Always project from the source, never from a prior edit.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Timing {
    first: u64,
    bpm: f64,
    pins: BTreeMap<String, (Pin, Option<Pin>)>,
}

impl First {
    fn anchors(&self, cues: &[Cue]) -> Option<Box<Timing>> {
        let pin = |original: u64| {
            let n = self
                .times
                .partition_point(|&ms| u64::from(ms) * 48 < original);
            let beat = [n, n.saturating_sub(1)].into_iter().find(|&i| {
                self.times
                    .get(i)
                    .is_some_and(|&ms| (u64::from(ms) * 48).abs_diff(original) <= 48 * 5)
            })? as u32;
            Some(Pin { original, beat })
        };
        let mut pins = BTreeMap::new();
        for cue in cues.iter().filter(|c| c.key.starts_with("rb-cue-")) {
            let Some(start) = pin(cue.at) else { continue };
            let end = if let Some(at) = cue.end {
                let Some(end) = pin(at).filter(|p| p.beat > start.beat) else {
                    continue;
                };
                Some(end)
            } else {
                None
            };
            pins.insert(cue.key.clone(), (start, end));
        }
        (!pins.is_empty()).then(|| {
            Box::new(Timing {
                first: u64::from(self.millis) * 48,
                bpm: f64::from(self.hundredths) / 100.,
                pins,
            })
        })
    }
}

pub type Positions = BTreeMap<String, (u64, Option<u64>)>;
impl Timing {
    pub fn project(&self, target: Option<CueGrid>) -> Positions {
        let mut positions = BTreeMap::new();
        let origin = if let Some(grid) = target {
            // An unrelated tempo or half/double interpretation needs a DJ's
            // judgment. Compare beat phase, independent of bar numbering.
            if !(0.98..=1.02).contains(&(grid.bpm / self.bpm)) {
                return positions;
            }
            let step = beat(grid.bpm);
            grid.grid + ((self.first as f64 - grid.grid) / step).round() * step
        } else {
            0.
        };
        let project = |pin: &Pin| {
            let Some(grid) = target else {
                return Some(pin.original);
            };
            let at = (origin + f64::from(pin.beat) * beat(grid.bpm)).round();
            (at >= 0. && at <= grid.length as f64).then_some(at as u64)
        };
        for (key, (first, last)) in &self.pins {
            let Some(at) = project(first) else { continue };
            if target.is_some_and(|grid| at >= grid.length) {
                continue;
            }
            let end = if let Some(last) = last {
                let Some(end) = project(last).filter(|end| *end > at) else {
                    continue;
                };
                Some(end)
            } else {
                None
            };
            positions.insert(key.clone(), (at, end));
        }
        positions
    }

    pub fn apply(&self, cues: &mut [Cue], target: Option<CueGrid>) {
        let projected = self.positions(target);
        for cue in cues {
            if let Some(times) = projected.get(&cue.key) {
                (cue.at, cue.end) = *times;
            }
        }
    }
    /// Always start from source positions. A new projection can leave out
    /// a beat at either edge of the file or reject the tempo entirely.
    pub fn positions(&self, target: Option<CueGrid>) -> Positions {
        let mut positions = self.project(None);
        if target.is_some() {
            positions.extend(self.project(target));
        }
        positions
    }
}

fn timeline(mut file: impl Read, count: u32, millis: u32, hundredths: u16) -> Option<Vec<u32>> {
    // Bound memory even if the optional table is damaged. A variable or
    // incomplete clock is still usable as a first beat, never for retiming.
    if count > 131_072 {
        return None;
    }
    let mut data = vec![0u8; (count as usize - 1) * 8];
    file.read_exact(&mut data).ok()?;
    let mut times = vec![millis];
    let step = 6_000_000. / f64::from(hundredths);
    for beat in data.as_chunks::<8>().0 {
        let ms = be32(&beat[4..]);
        let delta = ms.checked_sub(*times.last()?)?;
        if !(1..=4).contains(&u16::from_be_bytes([beat[0], beat[1]]))
            || (f64::from(delta) - step).abs() > 1. + step * 0.02
        {
            return None;
        }
        times.push(ms);
    }
    Some(times)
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
                .then(|| First {
                    beat,
                    hundredths,
                    millis,
                    times: timeline(file, count, millis, hundredths).unwrap_or_default(),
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

pub fn apply(
    db: &Path,
    index: &Index,
    key: &str,
    item: &Exported,
    entry: &mut Entry,
) -> Option<Exported> {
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
        return None;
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
        if origin == "rekordbox" {
            row.cue_grid = a.anchors(&row.cues);
        }
        // Keep the resolved timing in the linked row. A later local grid
        // edit must not become the only copy of the imported downbeat.
        return Some(row);
    }
    None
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
    fn adopting_a_grid_follows_verified_beats_and_leaves_free_cues_in_place() {
        // An eighth of a second late at the beginning. By beat 800 the
        // tempos disagree by several beats. The free cue isn't on a beat.
        let mut bytes = fixture();
        bytes[8..12].copy_from_slice(&(56u32 + 800 * 8).to_be_bytes());
        bytes[32..36].copy_from_slice(&(32u32 + 800 * 8).to_be_bytes());
        bytes[44..48].copy_from_slice(&801u32.to_be_bytes());
        bytes.truncate(48);
        for n in 0..=800u32 {
            bytes.extend_from_slice(&(1 + (n % 4) as u16).to_be_bytes());
            bytes.extend_from_slice(&12000u16.to_be_bytes());
            bytes.extend_from_slice(&(125 + n * 500).to_be_bytes());
        }
        let source = first(Cursor::new(bytes)).unwrap();
        let cue = |id: u32, ms: u64, end: Option<u64>| Cue {
            key: format!("rb-cue-{id}"),
            at: ms * 48,
            end: end.map(|t| t * 48),
            ..Default::default()
        };
        let mut cues = vec![
            cue(1, 125, None),
            cue(2, 400125, None),
            cue(3, 1124, Some(3125)),
            cue(4, 750, None),
            cue(5, 1625, Some(2010)),
            cue(6, 420125, None),
        ];
        let original = cues.clone();
        let timing = source.anchors(&cues).unwrap();
        let target = selecta_desk::catalog::CueGrid {
            bpm: 121.,
            grid: 0.,
            length: 48000 * 420,
        };
        let aligned = timing.project(Some(target));
        assert_eq!(aligned.len(), 3);
        timing.apply(&mut cues, Some(target));
        assert_eq!(cues[0].at, 0);
        assert_eq!(cues[1].at, (800. * beat(121.)).round() as u64);
        assert_eq!(cues[2].at, (2. * beat(121.)).round() as u64);
        assert_eq!(cues[2].end, Some((6. * beat(121.)).round() as u64));
        assert_eq!(cues[3..], original[3..]);
        assert!(
            timing
                .project(Some(selecta_desk::catalog::CueGrid {
                    bpm: 172.,
                    ..target
                }))
                .is_empty()
        );
        let once = cues.clone();
        timing.apply(
            &mut cues,
            Some(CueGrid {
                bpm: 172.,
                ..target
            }),
        );
        assert_eq!(cues, original);
        timing.apply(&mut cues, Some(target));
        assert_eq!(cues, once);
        timing.apply(&mut cues, None);
        assert_eq!(cues, original);
    }

    #[test]
    fn optional_grid_is_bounded_and_retains_phase() {
        let bytes = fixture();
        assert_eq!(
            first(Cursor::new(&bytes)),
            Some(First {
                beat: 2,
                hundredths: 17400,
                millis: 158,
                times: vec![158]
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
