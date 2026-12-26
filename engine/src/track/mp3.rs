use super::*;

/// Gapless trim observed on the first decoded MP3 packet, in source samples.
#[derive(Debug, Copy, Clone)]
pub(super) struct Trim {
    samples: u32,
    block: u32,
    rate: u32,
}

impl Trim {
    pub(super) fn new(samples: u32, block: u64, rate: u32) -> Option<Self> {
        // A fully trimmed packet may be followed by more trim. Do not guess.
        (matches!(block, 576 | 1152) && samples > 0 && u64::from(samples) < block && rate > 0)
            .then_some(Self {
                samples,
                block: block as u32,
                rate,
            })
    }

    fn shift(self, marks: Marks, draft: &rhythm::Analysis) -> Option<i32> {
        if !draft.recommended || draft.bpm != marks.bpm {
            return None;
        }
        // Compare equivalent downbeats. A one-beat disagreement is a different issue.
        let bar = 4. * beat(marks.bpm);
        let delta = draft.grid as f64 - marks.grid;
        let ms = (delta - (delta / bar).round() * bar) * 1000. / HZ;
        // Some imported timelines also count the MPEG header frame. Only
        // report the measured difference when it agrees with one of these.
        [self.samples, self.samples + self.block]
            .into_iter()
            .any(|n| (ms + f64::from(n) * 1000. / f64::from(self.rate)).abs() <= 5.)
            .then_some(ms.round() as i32)
    }
}

impl Clip {
    /// Explanation for grid review only. Never shift audio, cues or saved grids.
    pub fn mp3_grid_shift_ms(&self, marks: Marks, draft: &rhythm::Analysis) -> Option<i32> {
        self.mp3_trim?.shift(marks, draft)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mp3_delay_needs_matching_tempo_downbeat_and_decoded_trim() {
        let marks = Marks {
            bpm: 174.,
            grid: HZ,
            ..Default::default()
        };
        let mut draft = rhythm::Analysis {
            bpm: 174.,
            grid: 0,
            recommended: true,
            bar_offset: 0,
            phrase_offset: 0,
            pulse: 0.,
            downbeat: 0.,
            phrasing: 0.,
            cues: vec![],
        };
        let trim = Trim::new(1105, 1152, 44100).unwrap();
        let at = |ms: f64| (marks.grid + 4. * beat(marks.bpm) + ms * HZ / 1000.).round() as u64;
        for ms in [-25, -53] {
            draft.grid = at(f64::from(ms));
            assert_eq!(trim.shift(marks, &draft), Some(ms));
        }
        for ms in [-170., -36., 0., 25., 53.] {
            draft.grid = at(ms);
            assert_eq!(trim.shift(marks, &draft), None);
        }
        draft.grid = at(-25.) + beat(marks.bpm).round() as u64;
        assert_eq!(trim.shift(marks, &draft), None);
        draft.grid = at(-25.);
        draft.bpm = 174.01;
        assert_eq!(trim.shift(marks, &draft), None);
        draft.bpm = 174.;
        draft.recommended = false;
        assert_eq!(trim.shift(marks, &draft), None);
        assert!(Trim::new(0, 1152, 44100).is_none());
        assert!(Trim::new(1152, 1152, 44100).is_none());
    }
}
