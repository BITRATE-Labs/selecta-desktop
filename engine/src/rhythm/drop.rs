//! A two-bar comparison can miss the start of a sustained groove.
use super::{Kind, PhraseGrid, Pulse, Suggestion, bar_mean, energy};

/// Reconsider only a neutral marker already on a well-supported phrase.
/// Keep every boundary, including the timing of any delayed bass entry.
pub(super) fn recover(beats: &[Pulse], grid: &PhraseGrid, chosen: &mut [(usize, Suggestion)]) {
    if grid.confidence <= 0.08 || chosen.iter().any(|(_, c)| c.kind == Kind::Drop) {
        return;
    }
    for (bar, cue) in chosen {
        if cue.kind == Kind::Change && *bar % 16 == grid.phase && sustained_entry(beats, *bar) {
            cue.kind = Kind::Drop;
        }
    }
}

fn sustained_entry(beats: &[Pulse], i: usize) -> bool {
    if i < 8 || i + 8 > beats.len() / 4 {
        return false;
    }
    // A fill that promptly goes quiet is not a new section.
    if energy(beats, i, i + 4).min(energy(beats, i + 4, i + 8)) < 1.35 {
        return false;
    }
    let lift = |feature| bar_mean(beats, i, i + 8, feature) - bar_mean(beats, i - 8, i, feature);
    let bass = lift(|p| p.feature[0]);
    // Short bursts of bass during a build can fool the local fill check.
    if bass > 0.32 && energy(beats, i, i + 2) - energy(beats, i - 2, i) > 0.36 {
        return true;
    }
    // If the build was already loud, listen for the drums settling onto
    // the beat in both halves, with more bass and treble underneath.
    let drums = |from, to| bar_mean(beats, from, to, |p| (p.hit[1] + p.hit[2]) * 0.5);
    bass > 0.09
        && lift(|p| p.feature[2]) > 0.15
        && drums(i, i + 4).min(drums(i + 4, i + 8)) > (drums(i - 8, i) + 0.32).max(1.05)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn section() -> Vec<Pulse> {
        vec![
            Pulse {
                feature: [1.05, 1., 1., 0., 0., 0.],
                hit: [0.7; 3],
            };
            32 * 4
        ]
    }

    fn marker(at: usize, kind: Kind) -> (usize, Suggestion) {
        (
            at,
            Suggestion {
                at: at as u64 * 1000,
                kind,
                bass_at: None,
            },
        )
    }

    #[test]
    fn bass_during_a_build_does_not_hide_the_sustained_entry() {
        let mut beats = section();
        for p in &mut beats[8 * 4..16 * 4] {
            p.feature[0] = 0.35;
        }
        for p in &mut beats[11 * 4..14 * 4] {
            p.feature[0] = 1.15;
        }
        assert!(super::super::same_groove(&beats, 16));
        let grid = PhraseGrid::new(&beats, Some(0));
        let mut chosen = [marker(16, Kind::Change)];
        recover(&beats, &grid, &mut chosen);
        assert_eq!(chosen[0], marker(16, Kind::Drop));
        // Losing energy again after a fill disqualifies the change.
        beats[20 * 4..].fill(Pulse::default());
        assert!(!sustained_entry(&beats, 16));
    }

    #[test]
    fn a_loud_build_requires_sustained_drums_and_a_full_band_lift() {
        let mut beats = section();
        for p in &mut beats[16 * 4..] {
            p.feature[0] += 0.12;
            p.feature[2] += 0.2;
        }
        assert!(!sustained_entry(&beats, 16));
        for p in &mut beats[16 * 4..] {
            p.hit = [1.2; 3];
        }
        assert!(sustained_entry(&beats, 16));
        let grid = PhraseGrid::new(&beats, Some(0));
        let mut choices = [marker(16, Kind::Change), marker(24, Kind::Drop)];
        recover(&beats, &grid, &mut choices);
        assert_eq!(choices[0].1.kind, Kind::Change);
        recover(&beats, &PhraseGrid::new(&beats, Some(2)), &mut choices[..1]);
        assert_eq!(choices[0].1.kind, Kind::Change);
        let mut neutral = [marker(16, Kind::Break)];
        recover(&beats, &grid, &mut neutral);
        assert_eq!(neutral[0].1.kind, Kind::Break);
        recover(&beats, &grid, &mut choices[..1]);
        assert_eq!(choices[0].1.kind, Kind::Drop);
    }
}
