//! Pure packet sequencer for FLX10 E1 M22. No MIDI, audio, sleeps or OS calls.
//! Poll it on the feedback worker only while a stopped, offline check owns the
//! selected FLX10 output. Call cancel before closing, changing ports or restoring
//! normal paint. Failed sends must stop the run and be reported as incomplete.
use anyhow::Result;
use serde::Serialize;
use std::time::{Duration, Instant};

const ORDER: [u8; 4] = [3, 1, 2, 4];
pub const INTERVAL: Duration = Duration::from_millis(25);
pub const RESET: [[u8; 3]; 4] = [[0xb2, 2, 0], [0xb0, 2, 0], [0xb1, 2, 0], [0xb3, 2, 0]];

#[derive(Debug, Default)]
struct Sweep {
    index: usize,
    due: Duration,
}

#[derive(Debug, PartialEq)]
enum Step {
    Wait(Duration),
    Sample([u8; 3]),
    Clear([[u8; 3]; 4]),
    Finished,
}

impl Sweep {
    pub fn cancel(&mut self) -> Step {
        if self.index > 132 {
            return Step::Finished;
        }
        self.index = 133;
        Step::Clear(RESET)
    }

    /// Elapsed time is monotonic since the user's explicit start.
    /// A delayed poll never releases multiple old values in a burst.
    pub fn poll(&mut self, elapsed: Duration) -> Step {
        if self.index > 132 {
            return Step::Finished;
        }
        if elapsed < self.due {
            return Step::Wait(self.due - elapsed);
        }
        if self.index == 132 {
            return self.cancel();
        }
        let strip = ORDER[self.index / 33];
        let t = self.index % 33;
        let value = 8 * t.min(32 - t);
        self.index += 1;
        self.due = elapsed + INTERVAL;
        Step::Sample([0xb0 | (strip - 1), 2, value.min(127) as u8])
    }
}

#[derive(Clone, Copy, Default, Serialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum State {
    #[default]
    Idle,
    Running,
    Sent,
    Interrupted,
}
#[derive(Default, Clone, Copy, Serialize)]
pub(super) struct Report {
    pub state: State,
    pub samples: u16,
}

#[derive(Default)]
pub(super) struct Runner {
    active: Option<(Instant, Sweep)>,
    pub report: Report,
}

impl Runner {
    pub fn start(&mut self, now: Instant) {
        self.active = Some((now, Sweep::default()));
        self.report = Report {
            state: State::Running,
            samples: 0,
        };
    }
    pub fn active(&self) -> bool {
        self.active.is_some()
    }
    pub fn cancel(
        &mut self,
        external: [bool; selecta_engine::DECKS],
        mut send: impl FnMut([u8; 3]) -> Result<()>,
    ) {
        if self.active.take().is_some() {
            self.report.state = State::Interrupted;
            for packet in RESET {
                if !external[(packet[0] & 3) as usize] {
                    let _ = send(packet);
                }
            }
        }
    }
    pub fn tick(
        &mut self,
        now: Instant,
        mut send: impl FnMut([u8; 3]) -> Result<()>,
    ) -> Result<Option<Duration>> {
        let Some((start, sweep)) = &mut self.active else {
            return Ok(None);
        };
        match sweep.poll(now.saturating_duration_since(*start)) {
            Step::Wait(delay) => Ok(Some(delay)),
            Step::Sample(packet) => {
                send(packet)?;
                self.report.samples += 1;
                Ok(Some(INTERVAL))
            }
            Step::Clear(packets) => {
                for packet in packets {
                    send(packet)?;
                }
                self.report.state = State::Sent;
                self.active = None;
                Ok(Some(INTERVAL))
            }
            Step::Finished => Ok(None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn submissions_are_counted_only_after_the_driver_accepts_them() {
        let now = Instant::now();
        let mut run = Runner::default();
        run.start(now);
        let mut bytes = Vec::new();
        for n in 0..=132 {
            let t = now + INTERVAL * n;
            run.tick(t, |packet| {
                bytes.push(packet);
                Ok(())
            })
            .unwrap();
        }
        assert_eq!(bytes.len(), 136);
        assert_eq!(run.report.samples, 132);
        assert_eq!(run.report.state, State::Sent);
        assert!(!run.active());
        run.start(now);
        assert!(run.tick(now, |_| anyhow::bail!("disconnected")).is_err());
        assert_eq!(run.report.samples, 0);
        let mut clear = Vec::new();
        run.cancel(std::array::from_fn(|i| i == 1), |p| {
            clear.push(p);
            Ok(())
        });
        assert_eq!(clear, [[0xb2, 2, 0], [0xb0, 2, 0], [0xb3, 2, 0]]);
        assert_eq!(run.report.state, State::Interrupted);
        assert!(!run.active());
        assert!(
            run.tick(now + Duration::from_secs(9), |_| panic!(
                "replayed a cancelled sweep"
            ))
            .unwrap()
            .is_none()
        );
    }

    #[test]
    fn all_samples_match_the_supplied_winmm_words_and_clock() {
        let mut sweep = Sweep::default();
        let mut tick = Duration::ZERO;
        for ch in [3u32, 1, 2, 4] {
            for t in 0..=32_i32 {
                let level = (8 * (16 - (t - 16).abs())).min(127) as u32;
                let word = 0x2b0 + ch - 1 + (level << 16);
                let [s, n, v, _] = word.to_le_bytes();
                assert_eq!(sweep.poll(tick), Step::Sample([s, n, v]));
                assert_eq!(sweep.poll(tick), Step::Wait(Duration::from_millis(25)));
                tick += Duration::from_millis(25);
            }
        }
        assert_eq!(tick, Duration::from_millis(3300));
        assert_eq!(sweep.poll(tick), Step::Clear(RESET));
        assert_eq!(sweep.poll(tick), Step::Finished);
    }

    #[test]
    fn delayed_ticks_never_burst_and_cancellation_is_terminal() {
        let mut sweep = Sweep::default();
        assert_eq!(sweep.poll(Duration::ZERO), Step::Sample([0xb2, 2, 0]));
        let late = Duration::from_millis(250);
        assert_eq!(sweep.poll(late), Step::Sample([0xb2, 2, 8]));
        assert_eq!(sweep.poll(late), Step::Wait(INTERVAL));
        assert_eq!(sweep.cancel(), Step::Clear(RESET));
        assert_eq!(sweep.cancel(), Step::Finished);
        assert_eq!(sweep.poll(late + INTERVAL), Step::Finished);
    }
}
