//! Resolve track-local observations and DJ decisions in source frames.
use crate::{Marks, beat, rhythm};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Intro,
    Build,
    Hype,
    Drop,
    Break,
    Outro,
    #[serde(alias = "change")]
    Phrase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    Estimated,
    Detected,
    Imported,
    Manual,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PhraseMarker {
    pub at: u64,
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bass_at: Option<u64>,
    pub origin: Origin,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Anchor {
    pub at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<Kind>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PhraseOverride {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original: Option<Anchor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement: Option<PhraseMarker>,
}

impl PhraseMarker {
    pub fn validate(&self, length: u64) -> Result<()> {
        ensure!(self.at < length, "Phrase marker outside track");
        if let Some(at) = self.bass_at {
            ensure!(
                self.kind == Kind::Drop && self.at < at && at < length,
                "Invalid bass entrance"
            );
        }
        Ok(())
    }
}

impl PhraseOverride {
    pub fn validate(&self, length: u64) -> Result<()> {
        ensure!(
            self.original.is_some() || self.replacement.is_some(),
            "Empty phrase edit"
        );
        if let Some(anchor) = self.original {
            ensure!(anchor.at < length, "Original phrase outside track");
        }
        if let Some(marker) = self.replacement {
            ensure!(
                marker.origin == Origin::Manual,
                "Phrase edits must be manual"
            );
            marker.validate(length)?;
        }
        Ok(())
    }
}

pub fn primary_drop(markers: &[PhraseMarker], chosen: Option<u64>) -> Option<u64> {
    let drops = markers
        .iter()
        .filter(|p| p.kind == Kind::Drop && p.origin != Origin::Estimated)
        .map(|p| p.at);
    chosen
        .filter(|at| drops.clone().any(|x| x == *at))
        .or_else(|| drops.min())
}

fn label(name: &str) -> Option<Kind> {
    match name {
        "intro" => Some(Kind::Intro),
        "build" => Some(Kind::Build),
        "hype" => Some(Kind::Hype),
        "drop" => Some(Kind::Drop),
        "break" => Some(Kind::Break),
        "outro" => Some(Kind::Outro),
        "phrase" => Some(Kind::Phrase),
        _ => None,
    }
}

type Points = BTreeMap<u64, PhraseMarker>;

fn nearby(at: u64, radius: u64) -> std::ops::RangeInclusive<u64> {
    at.saturating_sub(radius)..=at.saturating_add(radius)
}

fn refine(points: &mut Points, at: u64, kind: Kind, origin: Origin, radius: u64) {
    let mut bass_at = None;
    while let Some((&frame, p)) = points.range(nearby(at, radius)).next() {
        if kind == Kind::Drop {
            bass_at = bass_at.or(p.bass_at.filter(|bass| *bass > at));
        }
        points.remove(&frame);
    }
    points.insert(
        at,
        PhraseMarker {
            at,
            kind,
            bass_at,
            origin,
        },
    );
}

pub fn resolve(
    marks: &Marks,
    length: u64,
    suggestions: &[rhythm::Suggestion],
    labels: &[(u64, &str)],
    overrides: &[PhraseOverride],
) -> Vec<PhraseMarker> {
    resolve_with_review(marks, true, length, suggestions, labels, overrides).0
}

fn detected(marks: &Marks, length: u64, suggestions: &[rhythm::Suggestion], radius: u64) -> Points {
    let mut points = Points::new();
    for s in suggestions.iter().filter(|s| s.at < length) {
        let kind = match s.kind {
            rhythm::Kind::Intro => Kind::Intro,
            rhythm::Kind::Change => Kind::Phrase,
            rhythm::Kind::Drop => Kind::Drop,
            rhythm::Kind::Break => Kind::Break,
        };
        let bass_at = s
            .bass_at
            .filter(|&at| kind == Kind::Drop && at > s.at && at < length);
        points.insert(
            s.at,
            PhraseMarker {
                at: s.at,
                kind,
                bass_at,
                origin: Origin::Detected,
            },
        );
    }
    if marks.drop > 0. && marks.drop.round() < length as f64 {
        refine(
            &mut points,
            marks.drop.round() as u64,
            Kind::Drop,
            Origin::Manual,
            radius,
        );
    }
    points
}

fn import_labels(
    points: &mut Points,
    length: u64,
    labels: &[(u64, &str)],
    grid: Option<f64>,
    radius: u64,
) {
    let sorted: BTreeMap<_, _> = labels
        .iter()
        .copied()
        .filter(|(at, name)| *at < length && !name.trim().is_empty())
        .collect();
    for (at, raw) in sorted {
        let name = raw
            .trim()
            .trim_end_matches(|c: char| c.is_ascii_digit())
            .trim_end()
            .to_ascii_lowercase();
        if name == "bass" {
            if let Some(beat) = grid
                && let Some((_, p)) = points.range_mut(..at).next_back()
                && p.kind == Kind::Drop
                && (at - p.at) as f64 <= 32. * beat
            {
                p.bass_at = Some(at);
            }
        } else if let Some(kind) = label(&name) {
            refine(points, at, kind, Origin::Imported, radius);
        }
    }
}

impl Anchor {
    // Prefer an exact, typed match. An untyped anchor is ambiguous even
    // at its old frame when more than one observation is within reach.
    fn removal(self, points: &Points, radius: u64) -> Option<u64> {
        let compatible = |p: &PhraseMarker| {
            self.kind
                .is_none_or(|k| k == p.kind || (k == Kind::Hype && p.kind == Kind::Phrase))
        };
        if self.kind.is_some() && points.get(&self.at).is_some_and(compatible) {
            return Some(self.at);
        }
        let mut candidates = points
            .range(nearby(self.at, radius))
            .filter(|(_, p)| compatible(p))
            .map(|(&frame, _)| frame);
        // With no measured match, still suppress a dismissed estimate.
        let first = candidates.next().unwrap_or(self.at);
        candidates.next().is_none().then_some(first)
    }
}

fn combine(
    mut points: Points,
    removed: &[u64],
    manual: Vec<PhraseMarker>,
    radius: u64,
) -> Vec<PhraseMarker> {
    for at in removed {
        points.remove(at);
    }
    for p in &manual {
        while let Some((&frame, _)) = points.range(nearby(p.at, radius)).next() {
            points.remove(&frame);
        }
    }
    if manual.is_empty() {
        return points.into_values().collect();
    }
    let mut observations: Vec<_> = points.into_values().chain(manual).collect();
    observations.sort_by_key(|p| p.at);
    observations
}

fn opening(grid: f64, beat: f64, observed: Option<&PhraseMarker>) -> f64 {
    let step = 64. * beat;
    // Keep a slightly negative first phrase in the count. Only its output
    // position is clipped so the following phrases retain the grid phase.
    let first = |at: f64| (at + Marks::OPENING_SLACK).rem_euclid(step) - Marks::OPENING_SLACK;
    let mut next = first(grid);
    // The first stored downbeat can be bar two, because bar one fell just
    // before the file.
    if (-Marks::OPENING_SLACK..0.).contains(&(next - 4. * beat)) {
        next -= 4. * beat;
    }
    // Count back from a first observation no whole or half phrase in.
    if let Some(p) = observed
        && ((p.at as f64 - next) / beat + 4.).rem_euclid(32.) > 8.
    {
        next = first(p.at as f64);
    }
    next
}

fn estimates(
    grid: f64,
    beat: f64,
    length: u64,
    observations: Vec<PhraseMarker>,
    removed: &[u64],
) -> Vec<PhraseMarker> {
    let step = 64. * beat;
    let radius = beat.floor() as u64;
    let mut next = opening(grid, beat, observations.first());
    let mut rows = Vec::new();
    // Estimates advance in time, so dismissed frames that are already
    // behind the matching window never need to be checked again.
    let mut dismissed = removed.iter().copied().peekable();
    let mut fill = |rows: &mut Vec<PhraseMarker>, next: &mut f64, end: f64| {
        while *next < end {
            let at = next.round().max(0.) as u64;
            let start = at.saturating_sub(radius);
            while dismissed.next_if(|&frame| frame < start).is_some() {}
            if at < length && dismissed.peek().is_none_or(|x| x.abs_diff(at) > radius) {
                rows.push(PhraseMarker {
                    at,
                    kind: Kind::Phrase,
                    origin: Origin::Estimated,
                    bass_at: None,
                });
            }
            *next += step;
        }
    };
    for p in observations {
        fill(&mut rows, &mut next, p.at as f64 - 4. * beat - 1.);
        if p.kind == Kind::Drop
            && let Some(last) = rows.last_mut()
            && last.kind == Kind::Phrase
            && last.origin != Origin::Manual
            && ((p.at - last.at) as f64 / beat - 32.).abs() <= 4.
        {
            last.kind = Kind::Hype;
            last.origin = Origin::Estimated;
        }
        rows.push(p);
        next = p.at as f64 + step;
    }
    fill(&mut rows, &mut next, length as f64);
    rows
}

/// Labels come from visible saved cues. Return ambiguous anchors for review
/// without guessing which of several nearby observations should disappear.
pub fn resolve_with_review(
    marks: &Marks,
    has_grid: bool,
    length: u64,
    suggestions: &[rhythm::Suggestion],
    labels: &[(u64, &str)],
    overrides: &[PhraseOverride],
) -> (Vec<PhraseMarker>, Vec<Anchor>) {
    let beat = beat(marks.bpm);
    let grid =
        (has_grid && beat.is_finite() && beat >= 1. && marks.grid.is_finite()).then_some(beat);
    let radius = grid.map_or(0, |b| b.floor() as u64);
    let mut points = detected(marks, length, suggestions, radius);
    import_labels(&mut points, length, labels, grid, radius);

    // Match every original against the same observations, before inserting
    // replacements. Two edits can never consume each other's new positions.
    let mut review = Vec::new();
    let mut removed = Vec::new();
    let mut manual = Vec::new();
    for edit in overrides.iter().filter(|e| e.validate(length).is_ok()) {
        if let Some(anchor) = edit.original {
            match anchor.removal(&points, radius) {
                Some(at) => removed.push(at),
                None => review.push(anchor),
            }
        }
        manual.extend(edit.replacement);
    }
    removed.sort_unstable();
    removed.dedup();
    let observations = combine(points, &removed, manual, radius);
    let rows = match grid {
        Some(beat) => estimates(marks.grid, beat, length, observations, &removed),
        None => observations,
    };
    (rows, review)
}

#[cfg(test)]
mod tests {
    use super::*;

    const B: u64 = 24_000;
    const LENGTH: u64 = 384 * B;

    fn drop_at(at: u64) -> rhythm::Suggestion {
        rhythm::Suggestion {
            at,
            kind: rhythm::Kind::Drop,
            bass_at: Some(at + 13 * B / 2),
        }
    }

    fn manual(at: u64, kind: Kind) -> PhraseMarker {
        PhraseMarker {
            at,
            kind,
            bass_at: None,
            origin: Origin::Manual,
        }
    }

    #[test]
    fn ordinary_phrases_run_across_the_track_without_inventing_a_drop() {
        let rows = resolve(&Marks::default(), LENGTH, &[], &[], &[]);
        assert_eq!(rows.len(), 6);
        for (i, p) in rows.iter().enumerate() {
            assert_eq!(
                (p.at, p.kind, p.origin),
                (64 * i as u64 * B, Kind::Phrase, Origin::Estimated)
            );
        }
        let edit = PhraseOverride {
            original: None,
            replacement: Some(manual(0, Kind::Drop)),
        };
        let (ungridded, _) =
            resolve_with_review(&Marks::default(), false, LENGTH, &[], &[], &[edit]);
        assert_eq!(ungridded, [manual(0, Kind::Drop)]);
    }

    #[test]
    fn lights_out_counts_the_truncated_opening_bar_before_the_first_drop() {
        // 5X, Lights Out (Original Mix). The saved reference is 0.831 ms
        // short of one bar. Only the opening beat is outside the file.
        let marks = Marks {
            grid: 66_167.,
            bpm: 174.,
            ..Marks::default()
        };
        let step = beat(marks.bpm);
        let frame = |n: f64| (marks.grid + (n - 4.) * step).round() as u64;
        let first = drop_at(frame(128.));
        let rows = resolve(&marks, LENGTH, &[first], &[], &[]);
        assert_eq!(rows[0].at, 0);
        assert_eq!(rows[1].at, frame(64.));
        assert_eq!(rows[2].at, first.at);
        assert_eq!(rows[2].kind, Kind::Drop);
        assert_eq!(marks.snap(0.), 0.);
        assert_eq!(marks.snap(marks.grid), marks.grid);
    }

    #[test]
    fn opening_slack_is_bounded_and_does_not_move_pickups_or_manual_offsets() {
        let marks = Marks {
            grid: 4. * B as f64 - 384.,
            ..Marks::default()
        };
        assert_eq!(marks.snap(0.), 0.);
        assert_eq!(resolve(&marks, LENGTH, &[], &[], &[])[0].at, 0);
        for grid in [marks.grid - 1., 4. * B as f64, 240., 8. * B as f64 - 20.] {
            let other = Marks { grid, ..marks };
            let rows = resolve(&other, LENGTH, &[], &[], &[]);
            assert_eq!(rows[0].at, grid as u64);
        }
        assert_eq!(
            Marks {
                grid: marks.grid - 1.,
                ..marks
            }
            .snap(0.),
            -385.
        );
        assert_eq!(
            Marks {
                grid: 240.,
                ..marks
            }
            .snap(0.),
            240.
        );
    }

    #[test]
    fn an_opening_of_odd_length_counts_back_from_the_first_boundary() {
        let rows = |at: u64| {
            resolve(&Marks::default(), LENGTH, &[drop_at(at * B)], &[], &[])
                .iter()
                .map(|p| p.at / B)
                .collect::<Vec<_>>()
        };
        assert_eq!(rows(152), [24, 88, 152, 216, 280, 344]);
        // A half phrase before the drop is a build, one bar is a pickup.
        assert_eq!(rows(160), [0, 64, 128, 160, 224, 288, 352]);
        assert_eq!(rows(132), [0, 64, 132, 196, 260, 324]);
    }

    #[test]
    fn manual_edits_win_over_suggestions_and_removed_phrases_stay_removed() {
        let edits = [
            PhraseOverride {
                original: Some(Anchor {
                    at: 64 * B,
                    kind: None,
                }),
                replacement: None,
            },
            PhraseOverride {
                original: None,
                replacement: Some(manual(128 * B, Kind::Build)),
            },
            PhraseOverride {
                original: None,
                replacement: Some(manual(192 * B, Kind::Drop)),
            },
        ];
        let rows = resolve(
            &Marks::default(),
            LENGTH,
            &[drop_at(64 * B), drop_at(128 * B)],
            &[(128 * B, "drop")],
            &edits,
        );
        assert!(!rows.iter().any(|p| p.at == 64 * B));
        assert_eq!(rows[1], manual(128 * B, Kind::Build));
        assert_eq!(primary_drop(&rows, None), Some(192 * B));
    }

    #[test]
    fn detected_changes_can_be_hype_but_a_confirmed_phrase_is_preserved() {
        let change = rhythm::Suggestion {
            at: 128 * B,
            kind: rhythm::Kind::Change,
            bass_at: None,
        };
        let suggestions = [change, drop_at(160 * B)];
        let rows = resolve(&Marks::default(), LENGTH, &suggestions, &[], &[]);
        assert_eq!(rows[2].kind, Kind::Hype);
        let confirmed = manual(change.at, Kind::Phrase);
        let edit = PhraseOverride {
            original: Some(Anchor {
                at: change.at,
                kind: Some(Kind::Hype),
            }),
            replacement: Some(confirmed),
        };
        let rows = resolve(&Marks::default(), LENGTH, &suggestions, &[], &[edit]);
        assert_eq!(rows[2], confirmed);
    }

    #[test]
    fn validates_saved_decisions_and_reads_legacy_change() {
        let edit: PhraseOverride =
            serde_json::from_str(r#"{"original":{"at":0,"kind":"change"}}"#).unwrap();
        assert_eq!(edit.original.unwrap().kind, Some(Kind::Phrase));
        assert!(edit.validate(LENGTH).is_ok());
        assert!(edit.validate(0).is_err());
        let mut marker = manual(0, Kind::Drop);
        for at in [0, LENGTH] {
            marker.bass_at = Some(at);
            assert!(marker.validate(LENGTH).is_err());
        }
        marker.bass_at = Some(1);
        marker.kind = Kind::Build;
        assert!(marker.validate(LENGTH).is_err());
    }

    #[test]
    fn counts_gaps_from_each_observation_and_marks_short_builds() {
        let change = rhythm::Suggestion {
            at: 188 * B,
            kind: rhythm::Kind::Change,
            bass_at: None,
        };
        let rows = resolve(
            &Marks::default(),
            LENGTH,
            &[drop_at(160 * B), change],
            &[],
            &[],
        );
        assert_eq!(
            rows.iter().map(|p| p.at / B).collect::<Vec<_>>(),
            [0, 64, 128, 160, 188, 252, 316, 380]
        );
        assert_eq!(
            (rows[2].kind, rows[2].origin),
            (Kind::Hype, Origin::Estimated)
        );
        assert_eq!(
            (rows[4].kind, rows[4].origin),
            (Kind::Phrase, Origin::Detected)
        );
        assert_eq!(rows[3].bass_at, Some(166 * B + B / 2));
        assert_eq!(primary_drop(&rows, Some(0)), Some(160 * B));
    }

    #[test]
    fn fractional_grid_keeps_zero_and_allows_one_bar_of_slack() {
        for bpm in [174., 175., 176.] {
            let beat = beat(bpm);
            let frame = |n: u64| (n as f64 * beat).round() as u64;
            let marks = Marks {
                bpm,
                grid: frame(64) as f64,
                drop: frame(128) as f64,
                ..Marks::default()
            };
            let rows = resolve(&marks, frame(300), &[], &[(frame(196), "Break")], &[]);
            assert_eq!(
                rows.iter()
                    .map(|p| (p.at as f64 / beat).round() as u64)
                    .collect::<Vec<_>>(),
                [0, 64, 128, 196, 260]
            );
        }
    }

    #[test]
    fn only_explicit_labels_refine_drop_and_link_bass() {
        let marks = Marks {
            drop: (64 * B) as f64,
            ..Marks::default()
        };
        let labels = [
            (64 * B + 1, " DROP 2 "),
            (5 * B, "drop idea"),
            (98 * B, "bass"),
        ];
        let rows = resolve(&marks, LENGTH, &[drop_at(64 * B)], &labels, &[]);
        assert_eq!(rows.iter().filter(|p| p.kind == Kind::Drop).count(), 1);
        assert_eq!(rows[1].origin, Origin::Imported);
        assert_eq!(rows[1].at, 64 * B + 1);
        assert_eq!(rows[1].bass_at, Some(70 * B + B / 2));
        let rows = resolve(&marks, LENGTH, &[], &[(68 * B, "Bass1")], &[]);
        assert_eq!(rows[1].bass_at, Some(68 * B));
    }

    #[test]
    fn moved_drop_stays_fixed_after_reanalysis_without_merging_manual_neighbors() {
        let moved = PhraseMarker {
            bass_at: Some(13 * B / 2),
            ..manual(0, Kind::Drop)
        };
        let edits = [
            PhraseOverride {
                original: Some(Anchor {
                    at: 64 * B,
                    kind: Some(Kind::Drop),
                }),
                replacement: Some(moved),
            },
            PhraseOverride {
                original: None,
                replacement: Some(manual(8 * B, Kind::Build)),
            },
            PhraseOverride {
                original: None,
                replacement: Some(manual(8 * B + 1, Kind::Phrase)),
            },
        ];
        let rows = resolve(
            &Marks {
                grid: 37.,
                ..Marks::default()
            },
            LENGTH,
            &[drop_at(64 * B + 2)],
            &[],
            &edits,
        );
        assert_eq!(rows[0], moved);
        assert_eq!(rows[1].at + 1, rows[2].at);
        assert_eq!(rows.iter().filter(|p| p.kind == Kind::Drop).count(), 1);
        assert_eq!(primary_drop(&rows, None), Some(0));
    }

    #[test]
    fn dismissed_estimates_use_inclusive_windows_even_for_unsorted_duplicate_edits() {
        let edits = [321 * B, 63 * B, 129 * B + 1, 191 * B, 63 * B].map(|at| PhraseOverride {
            original: Some(Anchor { at, kind: None }),
            replacement: None,
        });
        let rows = resolve(&Marks::default(), LENGTH, &[], &[], &edits);
        assert_eq!(
            rows.iter().map(|p| p.at).collect::<Vec<_>>(),
            [0, 128 * B, 256 * B]
        );
    }

    #[test]
    fn only_a_typed_exact_match_disambiguates_neighboring_drops() {
        let at = 64 * B;
        let edits = [Some(Kind::Drop), None].map(|kind| PhraseOverride {
            original: Some(Anchor { at, kind }),
            replacement: None,
        });
        let suggestions = [drop_at(at), drop_at(at + 1)];
        let (rows, review) =
            resolve_with_review(&Marks::default(), true, LENGTH, &suggestions, &[], &edits);
        assert_eq!(review, [Anchor { at, kind: None }]);
        assert_eq!(primary_drop(&rows, None), Some(at + 1));
    }

    #[test]
    fn ambiguous_removals_are_reported_and_dismissed_estimates_stay_gone() {
        let anchor = Anchor {
            at: 64 * B,
            kind: None,
        };
        let edits = [PhraseOverride {
            original: Some(anchor),
            replacement: None,
        }];
        let (rows, review) = resolve_with_review(
            &Marks::default(),
            true,
            LENGTH,
            &[drop_at(anchor.at - 1), drop_at(anchor.at + 1)],
            &[],
            &edits,
        );
        assert_eq!(review, [anchor]);
        assert_eq!(rows.iter().filter(|p| p.kind == Kind::Drop).count(), 2);
        let rows = resolve(&Marks::default(), LENGTH, &[], &[], &edits);
        assert!(!rows.iter().any(|p| p.at == anchor.at));
        assert_eq!(primary_drop(&rows, None), None);
    }

    #[derive(Deserialize)]
    struct Case {
        name: String,
        bpm: f64,
        grid: f64,
        length: u64,
        drop: f64,
        detected: Vec<(String, u64)>,
        labels: Vec<(u64, String)>,
        #[serde(default)]
        edits: Option<Vec<PhraseOverride>>,
        #[serde(default)]
        before: Vec<PhraseMarker>,
        #[serde(default)]
        saved: Vec<PhraseOverride>,
        #[serde(default)]
        after: Vec<PhraseMarker>,
        #[serde(default)]
        undone: Vec<PhraseOverride>,
    }

    // The window writes the edits and this file decides what they mean. Both
    // read the same cases: Tests/marker-moves.test.mjs is the other half.
    #[test]
    fn a_moved_drop_leaves_no_start_behind_and_undo_restores_every_marker() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../Tests/marker-move-cases.json")).unwrap();
        for case in cases {
            let suggestions: Vec<_> = case
                .detected
                .iter()
                .map(|(kind, at)| rhythm::Suggestion {
                    at: *at,
                    kind: match kind.as_str() {
                        "drop" => rhythm::Kind::Drop,
                        "break" => rhythm::Kind::Break,
                        _ => rhythm::Kind::Change,
                    },
                    bass_at: None,
                })
                .collect();
            let labels: Vec<_> = case
                .labels
                .iter()
                .map(|(at, n)| (*at, n.as_str()))
                .collect();
            let rows = |edits: Option<&[PhraseOverride]>| {
                let marks = Marks {
                    bpm: case.bpm,
                    grid: case.grid,
                    // As in desk/src/catalog.rs: a chosen drop only counts
                    // until the first edit.
                    drop: if edits.is_some() { 0. } else { case.drop },
                    ..Marks::default()
                };
                resolve(
                    &marks,
                    case.length,
                    &suggestions,
                    &labels,
                    edits.unwrap_or_default(),
                )
            };
            let before = rows(case.edits.as_deref());
            if std::env::var_os("SELECTA_PRINT").is_some() {
                println!(
                    "ROWS {}",
                    serde_json::json!({"name":case.name,"before":before,"after":rows(Some(&case.saved))})
                );
                continue;
            }
            assert_eq!(before, case.before, "before: {}", case.name);
            assert_eq!(rows(Some(&case.saved)), case.after, "after: {}", case.name);
            assert_eq!(rows(Some(&case.undone)), case.before, "undo: {}", case.name);
        }
    }
}
