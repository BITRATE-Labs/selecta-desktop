//! Ordered control messages place a lower bound on the next possible move.
//! Never let the audio thread run beyond it. When the link stalls, all deck
//! clocks hold together. No network work or allocation in the callback.
use super::*;

// Both the room clock and the device renderer use these 48 kHz intervals.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub enum Playout {
    #[default]
    Standard,
    Short,
    Extra,
    Internet,
}
impl Playout {
    pub const fn frames(self) -> u64 {
        match self {
            Self::Standard => 960,
            Self::Short => 576,
            Self::Extra => 1920,
            // Twelve 8 ms intervals. Even after transit this covers a
            // six-interval arrival gap and an extra device callback.
            Self::Internet => 4608,
        }
    }
    /// A timing report has already spent roughly half a round trip on
    /// the network. Hold it for the remaining part of the common delay.
    /// Keep at least 56 ms of confirmed sound for path jitter.
    pub fn transit(self, round_trip_ms: u64) -> u64 {
        if self == Self::Internet {
            round_trip_ms.min(80) * 24
        } else {
            0
        }
    }
    pub const fn pulse(self) -> u64 {
        match self {
            Self::Standard | Self::Extra => 192,
            Self::Short => 96,
            Self::Internet => 384,
        }
    }
}

/// First interruptions since connecting. Kept in fixed storage by the callback.
#[derive(Default, Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ClockWait {
    pub frame: u64,
    pub through: u64,
    pub frames: u64,
    pub deck_mask: u8,
    pub recording: bool,
    /// First confirmation following this gap, in the sender's frame units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_through: Option<u64>,
    /// Wall time between consuming the two confirmations on this client.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pulse_interval_us: Option<u64>,
}
#[derive(Default, Debug)]
pub struct RoomClock {
    pub through: u64,
    pub target: u64,
    pub held: u64,
    pub gaps: u64,
    pub during_play: u64,
    /// Confirmed mixer frames processed after the device already emitted
    /// silence. These count as an interruption even when the WAV is intact.
    pub recovered: u64,
    pub waits: [ClockWait; 16],
    pub running: bool,
    primed: bool,
    short: bool,
    smoothed: f64,
    speed: f64,
    hold_at: u64,
    recent_hold: u64,
    recovery_left: u64,
}
impl RoomClock {
    pub fn waiting() -> Self {
        Self {
            speed: 1.,
            ..Self::default()
        }
    }
    pub fn start(&mut self, through: u64, target: u64) {
        self.through = through;
        self.target = target;
        self.speed = 1.;
        self.primed = false;
        self.short = false;
        self.recent_hold = 0;
        self.recovery_left = 0;
        self.running = true;
        self.smoothed = target as f64;
    }
    /// Compare the leader's scheduling interval with local delivery. This
    /// runs on the control thread, outside the device callback. Never fill
    /// the following interval a second time while the callback is waiting.
    pub fn confirm(&mut self, through: u64, elapsed: std::time::Duration) {
        if self.short
            && let Some(wait) = self.waits.get_mut(self.gaps as usize - 1)
            && wait.through == self.through
            && wait.frames != 0
            && wait.next_through.is_none()
            && through > wait.through
        {
            wait.next_through = Some(through);
            wait.pulse_interval_us = Some(elapsed.as_micros().min(u64::MAX as u128) as u64);
        }
        self.through = through;
    }
    pub(super) fn can_render(&mut self, frame: u64, n: usize) -> bool {
        let ahead = self.through.saturating_sub(frame);
        if !self.running {
            return false;
        }
        if !self.primed {
            if ahead < self.target {
                return false;
            }
            self.primed = true;
        }
        if ahead < n as u64 {
            self.held += n as u64;
            if !self.short {
                self.gaps += 1;
                self.hold_at = frame;
                self.recent_hold = 0;
                self.recovery_left = 0;
            }
            self.recent_hold += n as u64;
            self.short = true;
            return false;
        }
        self.short = false;
        // Only the device sample-rate converter follows quartz drift.
        // The mixer and every recorder keep exactly the same 48 kHz frames.
        // A device running fast can drain a 12 ms buffer before a 3 ms
        // deadband responds. Follow sustained drift sooner in short mode.
        let (average_s, deadband, settle_s) = if self.target == Playout::Short.frames() {
            (0.4, 48., 2.5)
        } else if self.target >= Playout::Extra.frames() {
            // A 20 ms device period observes every fifth 4 ms report.
            // Average for longer to keep the quantized arrival phase out of
            // the rate estimate. The larger reserve allows a slower response.
            (3., 72., 12.)
        } else {
            (0.8, 144., 5.)
        };
        self.smoothed += (ahead as f64 - self.smoothed) * (n as f64 / (HZ * average_s)).min(1.);
        let diff = self.smoothed - self.target as f64;
        let outside = diff.signum() * (diff.abs() - deadband).max(0.);
        self.speed = 1. + (outside / (HZ * settle_s)).clamp(-0.003, 0.003);
        true
    }
    pub(super) fn note_wait(&mut self, mix: &Mixer, n: usize, recording: bool) {
        if !self.running || !self.primed || !self.short {
            return;
        }
        let mask = mix
            .board
            .decks
            .iter()
            .enumerate()
            .fold(0, |m, (i, d)| m | (u8::from(d.sounding()) << i));
        if mask != 0 {
            self.during_play += n as u64
        }
        if let Some(wait) = self.waits.get_mut(self.gaps as usize - 1) {
            if wait.frames == 0 {
                *wait = ClockWait {
                    frame: mix.frame,
                    through: self.through,
                    deck_mask: mask,
                    recording,
                    ..ClockWait::default()
                }
            }
            wait.frames += n as u64;
        }
    }
    pub fn ratio(&self) -> f64 {
        self.speed
    }
    fn recovery_chunk(&mut self, frame: u64) -> usize {
        let ahead = self.through.saturating_sub(frame);
        let extra = ahead.saturating_sub(self.target);
        // Only use an actual, recent device wait to explain a large backlog.
        // No action on ordinary jitter, an unprimed clock, a long disconnect,
        // or a large timestamp change without a matching device interruption.
        if !self.running
            || !self.primed
            || ahead > 24_000
            || frame.saturating_sub(self.hold_at) > 24_000
        {
            self.recovery_left = 0;
            self.recent_hold = 0;
            return 0;
        }
        if self.recovery_left == 0 {
            if ahead < 4_800.max(self.target + 2_880)
                || self.recent_hold > 24_000
                || extra > self.recent_hold + self.target / 2
            {
                return 0;
            }
            // Ordered messages can arrive in more than one batch. Only spend
            // the part this batch has actually confirmed. Remaining frames
            // still expire at the original hold, even after a second pulse.
            self.recovery_left = extra.min(self.recent_hold);
            self.recent_hold -= self.recovery_left;
        }
        self.recovery_left = self.recovery_left.min(extra);
        let frames = self.recovery_left.min(240);
        self.recovery_left -= frames;
        self.recovered += frames;
        if frames > 0 {
            self.smoothed = self.target as f64;
            self.speed = 1.;
        }
        frames as usize
    }
}

impl Live {
    /// Room control thread only. Render the already ordered interval once,
    /// including controls, DSP and recording. A late block must never be sent
    /// to the device a second time. The caller releases the lock between chunks.
    pub fn recover_confirmed_chunk(&mut self) -> usize {
        let Some(clock) = self.clock.as_mut() else {
            return 0;
        };
        let n = clock.recovery_chunk(self.mix.frame);
        if n != 0 {
            if let Some(recorder) = &mut self.recorder {
                recorder.note_recovery(n);
            }
            self.render(&mut [Output::default(); 240][..n]);
        }
        n
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn online_reserve_accounts_for_the_path_without_losing_beat_order() {
        let mode = Playout::Internet;
        for rtt in [0u64, 16, 38, 55, 73, 80, 165, u64::MAX] {
            let flight = mode.transit(rtt);
            let reserve = mode.frames() - flight;
            assert!(reserve >= Playout::Extra.frames());
            let mut c = RoomClock::waiting();
            c.start(0, reserve);
            let mut frame = 0;
            let mut first = None;
            for at in (0..48000u64).step_by(48) {
                let through = at.saturating_sub(flight) / mode.pulse() * mode.pulse();
                c.confirm(through, std::time::Duration::from_millis(1));
                if c.can_render(frame, 48) {
                    frame += 48;
                    first.get_or_insert(at);
                    assert!(frame <= through);
                }
            }
            assert!(first.unwrap().abs_diff(mode.frames()) <= mode.pulse());
            assert_eq!(c.gaps, 0);
        }
        assert_eq!(Playout::Extra.transit(80), 0);
    }
    #[test]
    fn internet_reserve_survives_six_intervals_between_confirmations() {
        // One measured gap was 45.24 ms. With 8 ms pulses, hold five
        // successive reports so the interval to the next one is 48 ms.
        // Move the gap across all phases of a 5 ms output callback.
        let mode = Playout::Internet;
        let reserve = mode.frames() - mode.transit(105);
        for first_lost in 21..61 {
            let mut c = RoomClock::waiting();
            c.start(reserve, reserve);
            let mut frame = 0;
            for ms in (0..700u64).step_by(5) {
                let i = ms * 48 / mode.pulse();
                if !(first_lost..first_lost + 5).contains(&i) {
                    c.confirm(
                        reserve + i * mode.pulse(),
                        std::time::Duration::from_millis(5),
                    );
                }
                assert!(
                    c.can_render(frame, 240),
                    "device held at {ms} ms, loss at pulse {first_lost}"
                );
                frame += 240;
                assert!(frame <= c.through);
            }
        }
    }

    #[test]
    fn extra_playout_covers_a_delayed_confirmation_without_guessing() {
        // 5 ms callbacks. Move a 32 ms delivery interruption across every
        // offset in the cycle of 4 ms pulses and 5 ms device periods.
        for mode in [Playout::Standard, Playout::Extra] {
            for offset in 0..20 {
                let mut c = RoomClock::waiting();
                let first = mode.frames();
                c.start(first, first);
                let mut rendered = 0;
                for ms in (0..500).step_by(5) {
                    let blocked_at = 200 + offset;
                    let allowed = if (blocked_at..blocked_at + 32).contains(&ms) {
                        blocked_at * 48 - 1
                    } else {
                        ms * 48
                    };
                    let t = first + allowed / mode.pulse() * mode.pulse();
                    if t > c.through {
                        c.confirm(t, std::time::Duration::from_millis(5));
                    }
                    if c.can_render(rendered, 240) {
                        rendered += 240;
                        assert!(rendered <= c.through);
                    }
                }
                assert_eq!(rendered + c.held, 24000);
                if mode == Playout::Extra {
                    assert_eq!(c.gaps, 0, "offset {offset}");
                } else {
                    assert!(c.held > 0, "control case must expose the stall");
                }
            }
        }
    }

    #[test]
    fn twenty_minutes_of_device_drift_keep_a_shared_clock() {
        for (mode, block) in [
            (Playout::Extra, 192),
            (Playout::Extra, 240),
            (Playout::Extra, 384),
            (Playout::Extra, 512),
            (Playout::Extra, 768),
            (Playout::Extra, 960),
            (Playout::Extra, 1024),
            (Playout::Standard, 240),
            (Playout::Standard, 480),
            (Playout::Standard, 512),
            (Playout::Short, 96),
            (Playout::Short, 128),
            (Playout::Short, 192),
            (Playout::Short, 240),
            (Playout::Short, 256),
            (Playout::Short, 320),
        ] {
            let (target, pulse) = (mode.frames(), mode.pulse());
            for ppm in [-500., -125., 0., 125., 500.] {
                let mut c = RoomClock::waiting();
                c.start(target, target);
                let mut cursor = 0.0f64;
                let mut elapsed = 0.0f64;
                let mut worst = 0.0f64;
                for k in 0..57_600_000 / block {
                    let now = elapsed as u64;
                    // Each room clock mode with an additional 0 to 2 ms delivery lag.
                    let delay = if k == 0 { 0 } else { (k * 31) % 97 };
                    c.through = target + now.saturating_sub(delay) / pulse * pulse;
                    let pos = cursor as u64;
                    let n = block as f64 * c.ratio();
                    assert!(
                        c.can_render(pos, (cursor + n) as usize - pos as usize),
                        "{mode:?}, {block} frames, {ppm} ppm at {k}"
                    );
                    if elapsed >= 120. * HZ {
                        worst = worst.max((c.ratio() - (1. - ppm / 1e6)).abs());
                    }
                    cursor += n;
                    elapsed += block as f64 / (1. + ppm / 1e6);
                    assert!((elapsed - cursor).abs() < 600., "{ppm} ppm at {k}");
                }
                assert_eq!(c.gaps, 0);
                let delta = (c.ratio() - (1. - ppm / 1e6)).abs();
                assert!(
                    delta < 0.00008,
                    "{mode:?} {block} {ppm} ppm ended at {delta}"
                );
                if mode == Playout::Extra {
                    assert!(worst < 0.00008, "{mode:?} {block} {ppm} ppm peak {worst}");
                }
            }
        }
    }
    #[test]
    fn split_confirmations_spend_a_matching_wait_at_most_once() {
        let mut clock = RoomClock::waiting();
        clock.start(960, 960);
        assert!(clock.can_render(0, 960));
        assert!(!clock.can_render(960, 10_800));
        let mut frame = 960;
        for (confirmed, expected) in [(6_720, 4_800), (12_720, 10_800), (18_720, 10_800)] {
            clock.confirm(confirmed, std::time::Duration::from_millis(120));
            loop {
                let chunk = clock.recovery_chunk(frame);
                if chunk == 0 {
                    break;
                }
                frame += chunk as u64;
                assert!(frame + 960 <= confirmed);
            }
            assert_eq!(clock.recovered, expected);
        }
    }
    #[test]
    fn no_recovery_for_a_small_wait_unearned_leap_or_stale_credit() {
        for (held, ahead, frame) in [
            (720, 1680, 960),
            (0, 9000, 960),
            (7_920, 26_000, 960),
            (7_920, 8_880, 26_000),
            (960, 9_840, 960),
        ] {
            let mut clock = RoomClock::waiting();
            clock.start(960, 960);
            assert!(clock.can_render(0, 960));
            if held != 0 {
                assert!(!clock.can_render(960, held));
            }
            clock.confirm(frame + ahead, std::time::Duration::from_millis(180));
            assert_eq!(clock.recovery_chunk(frame), 0);
            assert_eq!(clock.recovered, 0);
        }
    }
    #[test]
    fn late_watermark_never_lets_a_single_deck_run_ahead() {
        let mut l = Live {
            clock: Some(RoomClock::waiting()),
            ..Default::default()
        };
        let mut buf = [Output::default(); 96];
        l.clock.as_mut().unwrap().start(480, 480);
        for _ in 0..5 {
            l.render(&mut buf)
        }
        assert_eq!(l.mix.frame, 480);
        l.mix.board.decks[1].playing = true;
        l.mix.board.decks[1].length = 1000;
        for _ in 0..10 {
            l.render(&mut buf)
        }
        assert_eq!(l.mix.frame, 480);
        assert_eq!(l.mix.board.decks[1].pos, 0.);
        assert_eq!(l.clock.as_ref().unwrap().gaps, 1);
        assert_eq!(l.clock.as_ref().unwrap().held, 960);
        let c = l.clock.as_ref().unwrap();
        assert_eq!(c.during_play, 960);
        assert_eq!(c.waits[0].frame, 480);
        assert_eq!(c.waits[0].deck_mask, 2);
        assert_eq!(c.waits[0].frames, 960);
        let clock = l.clock.as_mut().unwrap();
        clock.confirm(576, std::time::Duration::from_micros(28260));
        clock.confirm(576, std::time::Duration::from_millis(4));
        assert_eq!(clock.waits[0].next_through, Some(576));
        assert_eq!(clock.waits[0].pulse_interval_us, Some(28260));
        l.render(&mut buf);
        assert_eq!(l.mix.board.decks[1].pos, 96.);
    }
}
