//! Common order for speculative room audio and local stem preparation.
//! Callers protect the live playhead, requested moves and loops first.
//! Inputs and outputs are source frames, independent of either page size.
use crate::{Marks, beat};

pub type Hints = [Option<usize>; 8];

/// The client can see saved mixes, edited sections and personal cues. A
/// clock without those hints still knows the accepted grid and drop.
pub fn landmarks(marks: Marks, frames: usize, hints: Hints) -> impl Iterator<Item = usize> {
    let drop = (marks.drop > 0. && marks.drop < frames as f64).then_some(marks.drop as usize);
    let approach = drop.and_then(|at| {
        if !(30.0..=360.).contains(&marks.bpm) || !marks.grid.is_finite() {
            return None;
        }
        let step = beat(marks.bpm);
        let origin =
            marks.grid + (4. * marks.bar_offset as f64 + 16. * marks.phrase_offset as f64) * step;
        let partial = ((at as f64 - origin) / step).rem_euclid(64.);
        // Match Track Anatomy's 32-beat hype before the first drop.
        let lead = if (partial - 32.).abs() <= 4. {
            64. + partial
        } else {
            64.
        };
        let start = (at as f64 - lead * step).round();
        (start >= 0.).then_some(start as usize)
    });
    let mut seen = [usize::MAX; 12];
    let mut n = 0;
    hints
        .into_iter()
        .chain([drop, approach, Some(0), Some(marks.cue as usize)])
        .flatten()
        .filter(move |&frame| {
            if frame >= frames || seen[..n].contains(&frame) {
                return false;
            }
            seen[n] = frame;
            n += 1;
            true
        })
}

#[cfg(test)]
mod tests;
