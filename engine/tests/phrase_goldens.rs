//! Read-only, local fixtures. No recordings or machine-specific paths in source.
use selecta_engine::{Clip, HZ, Id, Marks, decode, phrases, rhythm, scan};
use serde::Deserialize;
use std::path::PathBuf;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    file: PathBuf,
    id: Id,
    bpm: f64,
    grid: f64,
    tolerance_ms: f64,
    // Check every boundary within the reviewed section, including extras.
    range_seconds: [f64; 2],
    expected: Vec<(f64, Option<phrases::Kind>)>,
}

#[test]
#[ignore = "set SELECTA_PHRASE_CASES to a local reviewed JSON manifest"]
fn reviewed_sections() -> anyhow::Result<()> {
    let cases: Vec<Case> =
        serde_json::from_slice(&std::fs::read(std::env::var("SELECTA_PHRASE_CASES")?)?)?;
    assert!(!cases.is_empty());
    for case in cases {
        let entry = scan(&case.file)?;
        assert_eq!(entry.id, case.id, "different edit of {}", entry.title);
        let clip = decode(&entry)?;
        let n = clip.data.len();
        let stride = Clip::peak_stride(n);
        let saved = Marks {
            bpm: case.bpm,
            grid: case.grid,
            ..Default::default()
        };
        let analysis = rhythm::detect(&clip.peaks, stride, n).expect("no detected grid");
        let cues = rhythm::cues_for_grid(&clip.peaks, stride, n, saved, false)
            .expect("invalid saved grid");
        let [start, end] = case.range_seconds;
        assert!(start >= 0. && start < end && end <= n as f64 / HZ);
        assert!(case.tolerance_ms > 0. && case.tolerance_ms < 30000. / case.bpm);
        assert!(!case.expected.is_empty());
        for (mode, grid, suggestions) in [
            ("detected", analysis.grid_for(saved), analysis.cues),
            ("saved", saved.for_phrase_analysis(), cues),
        ] {
            let points = phrases::resolve(&grid, n as u64, &suggestions, &[], &[]);
            let times: Vec<_> = points.iter().map(|p| (p.at as f64 / HZ, p.kind)).collect();
            println!("{} {mode}: {times:?}", entry.title);
            let actual: Vec<_> = times
                .into_iter()
                .filter(|(at, _)| (start..end).contains(at))
                .collect();
            assert_eq!(
                actual.len(),
                case.expected.len(),
                "{} {mode}: {actual:?}",
                entry.title
            );
            for ((at, kind), (want, label)) in actual.iter().zip(&case.expected) {
                assert!((start..end).contains(want));
                assert!(
                    (at - want).abs() * 1000. <= case.tolerance_ms
                        && label.is_none_or(|k| k == *kind),
                    "{} {mode}: expected {want:.3}s {label:?}, got {at:.3}s {kind:?}",
                    entry.title
                );
            }
        }
    }
    Ok(())
}
