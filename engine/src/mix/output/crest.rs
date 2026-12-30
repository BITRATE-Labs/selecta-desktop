//! A soft-clipped attack can leave two adjacent samples near the ceiling.
//! Their reconstructed peak can be higher than either of them. Use the
//! incoming slope and then the pair, without delaying the master or
//! feeding a brief correction back into the slow gain controller.
use super::*;

const MAX_CUT: f32 = 0.12;
const RELEASE: f32 = 0.01; // At most 12 frames (0.25 ms at 48 kHz).
const MAX_RISE: f32 = 0.32;

pub(super) struct Limits {
    trigger: f32,
    depth: f32,
}

impl Limits {
    pub(super) fn new(ceiling: f32) -> Self {
        Self {
            // Keep steady material transparent, even with a high ceiling.
            trigger: (ceiling + 0.05).max(0.90),
            // Fade out the extra protection as the user reserves more room.
            depth: (ceiling - std::f32::consts::FRAC_1_SQRT_2).clamp(0., MAX_CUT),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
pub(super) struct Guard {
    previous: Stereo,
    rise: Stereo,
    cut: f32,
}

impl Guard {
    pub(super) fn idle(&self) -> bool {
        self.previous == [0.; 2] && self.rise == [0.; 2] && self.cut == 0.
    }

    pub(super) fn valid(&self) -> bool {
        (0. ..=MAX_CUT).contains(&self.cut)
            && self.rise.iter().all(|x| (0. ..=MAX_RISE).contains(x))
            && self.previous.iter().all(|x| x.abs() <= 1.)
    }

    #[inline]
    pub(super) fn gain(&mut self, frame: Stereo, limits: &Limits) -> f32 {
        let previous = self.previous;
        self.previous = frame;
        if self.cut == 0. && peak(frame) < limits.trigger - MAX_RISE {
            return 1.;
        }
        // Repeated subtraction of 0.01 can otherwise leave a tiny remainder.
        let mut cut = if self.cut <= RELEASE + f32::EPSILON {
            0.
        } else {
            self.cut - RELEASE
        };
        for (i, (a, b)) in previous.into_iter().zip(frame).enumerate() {
            // Extrapolate a fraction of the incoming step. Cap its influence
            // so a polarity reversal alone cannot attenuate quiet samples.
            let projected = (b + 0.35 * (b - a)).abs().min(b.abs() + MAX_RISE);
            let rise = (projected - limits.trigger).max(0.);
            // A lone spike gets at most 0.4 dB of extra attenuation. Only
            // commit more if the SAME side stays high for a second sample.
            let pair = ((a + b).abs() * 0.5 - 0.64) * 1.3;
            cut = cut.max(rise.min(0.045)).max((self.rise[i] * 1.5).min(pair));
            self.rise[i] = rise;
        }
        self.cut = cut.min(limits.depth);
        if self.cut == 0. {
            self.rise = [0.; 2];
        }
        1. - self.cut
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_normal_tones_and_releases_a_pair_within_twelve_frames() {
        let limits = Limits::new(linear(-1.5));
        let mut guard = Guard::default();
        for hz in [55., 997., 3000.] {
            for i in 0..4800 {
                let s = (i as f32 * hz * std::f32::consts::TAU / RATE as f32).sin() * linear(-1.5);
                assert_eq!(guard.gain([s, -s], &limits), 1.);
            }
        }
        guard.gain([0.; 2], &limits);
        let first = guard.gain([0.84, 0.1], &limits);
        let mut other = guard;
        let second = guard.gain([0.84, 0.1], &limits);
        assert!(second < first && first < 1.);
        assert_eq!(other.gain([0.1, 0.84], &limits), first);
        for _ in 0..12 {
            guard.gain([0.; 2], &limits);
        }
        assert!(guard.idle());
    }

    #[test]
    fn checkpoints_keep_an_attack_but_bypass_resets_it() {
        let mut p = Processors::default();
        let limits = Limits::new(linear(-1.5));
        p.crest.gain([0.84, 0.], &limits);
        let text = serde_json::to_string(&p.checkpoint()).unwrap();
        let mut saved: Processors = serde_json::from_str(&text).unwrap();
        assert!(saved.valid());
        assert_eq!(
            p.crest.gain([0.84, 0.], &limits),
            saved.crest.gain([0.84, 0.], &limits)
        );
        saved.crest.previous[1] = f32::INFINITY;
        assert!(!saved.valid());
        let mut board = Board {
            output: MasterBus::performance(),
            ..Board::default()
        };
        board.output.limiter = false;
        p.prepare(&board, &Phones::default());
        assert!(p.crest.idle());
        let legacy: Processors = serde_json::from_str(&serde_json::to_string(&p).unwrap()).unwrap();
        assert!(legacy.valid() && legacy.crest.idle());
    }
}
