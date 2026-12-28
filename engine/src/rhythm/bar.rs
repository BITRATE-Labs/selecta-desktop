//! Score the bar on the same beats with and without unusually loud accents.
//! A repeating fill can otherwise dominate both votes for the first beat.
use super::{HZ, Pulse, boundary, choose, contrast};

struct Vote {
    score: [f32; 4],
    layers: [f32; 64],
}

impl Vote {
    fn new() -> Self {
        Self {
            score: [0.; 4],
            layers: [0.; 64],
        }
    }

    fn add(&mut self, i: usize, edge: f32, local: f32) {
        self.score[i % 4] += 0.3 * edge * edge;
        let prominence = (edge - 0.3 * local).max(0.);
        self.layers[i % 64] += prominence.powi(2);
    }

    fn winner(mut self, rhythm: [f32; 4], opening: Option<usize>) -> (usize, f32) {
        for (i, score) in self.score.iter_mut().enumerate() {
            let repeat = self.layers[i..]
                .iter()
                .step_by(4)
                .copied()
                .fold(0., f32::max);
            *score += rhythm[i] + 0.33 * repeat;
        }
        if let Some(first) = opening {
            self.score[first] += 0.065 * self.score.into_iter().fold(0., f32::max);
        }
        choose(self.score)
    }
}

fn opening(beats: &[Pulse], start: f64) -> Option<usize> {
    let attack = |b: &Pulse| b.hit.iter().sum::<f32>();
    if start.abs() < 0.065 * HZ && attack(beats.first()?) > 0.25 {
        return Some(0);
    }
    // An opening cut may have leading silence. Require a quiet lead-in,
    // a definite attack and at least another beat of sound. A weak or
    // isolated pickup has no say in the count.
    let level = |b: &Pulse| b.feature[..3].iter().sum::<f32>();
    let at = beats.iter().take(32).position(|b| level(b) > 0.12)?;
    (at >= 2
        && attack(&beats[at]) > 2.
        && level(&beats[at]) > 0.5
        && level(beats.get(at + 1)?) > 0.5)
        .then_some(at % 4)
}

pub(super) fn first_in_bar(beats: &[Pulse], start: f64) -> (usize, f32) {
    let mut rhythm = [0.; 4];
    let mut avg = [0.; 4];
    let mut full = Vote::new();
    let mut bounded = Vote::new();
    for (i, b) in beats.iter().enumerate() {
        let n = i % 4;
        let kick = b.hit[0] + 0.4 * b.feature[0];
        let snare = b.hit[1] + 0.45 * b.hit[2];
        let edge = boundary(beats, i);
        avg[n] += kick + edge * 0.15;
        let local = contrast(beats, i, 1);
        full.add(i, edge, local);
        bounded.add(i, edge.min(3.), local);
        rhythm[n] += kick + 0.24 * snare;
        rhythm[(n + 3) % 4] += 0.26 * snare;
        rhythm[(n + 1) % 4] += 0.26 * snare;
    }
    for i in 0..4 {
        rhythm[i] += 0.2 * avg[(i + 2) % 4];
    }
    let first = opening(beats, start);
    let regular = bounded.winner(rhythm, first);
    let accent = full.winner(rhythm, first);
    // Let large transitions increase confidence only if the rhythm still
    // supports that beat after limiting their influence.
    if regular.0 == accent.0 {
        accent
    } else {
        regular
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_loud_repeating_fill_does_not_end_the_bar_a_beat_late() {
        let mut beats = vec![Pulse::default(); 64 * 4];
        for (i, beat) in beats.iter_mut().enumerate() {
            beat.feature[0] = if i / 32 % 2 == 0 { 0.3 } else { 1.4 };
            if i % 4 == 0 {
                beat.hit[0] = 1.5;
            }
            // An isolated crash one beat into each new section.
            if i % 32 == 1 {
                beat.hit[2] = 12.;
            }
        }
        assert_eq!(first_in_bar(&beats, 0.2 * HZ).0, 0);
    }

    #[test]
    fn a_pickup_needs_sustained_sound_to_count_as_the_opening() {
        let mut beats = vec![Pulse::default(); 12];
        beats[6].feature[0] = 1.;
        beats[6].hit[0] = 3.;
        assert_eq!(opening(&beats, 0.), None);
        beats[7].feature[1] = 1.;
        assert_eq!(opening(&beats, 0.), Some(2));
        beats[6].hit[0] = 0.1;
        assert_eq!(opening(&beats, 0.), None);
        assert_eq!(opening(&[], 0.), None);
    }
}
