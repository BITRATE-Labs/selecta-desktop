//! The small sound load meter in the bottom bar, read four times a second.
use super::*;

pub(super) const EVERY: Duration = Duration::from_millis(250);
/// Readings behind the mark for the recent worst: ten seconds.
const HOLD: usize = 40;
/// The panel's line has the worst of each five seconds, for five minutes.
const STEP: u32 = 20;
const STEPS: usize = 60;
/// An output that just opened starts unevenly.
const SETTLE: u8 = 8;

/// Whole percent, as the screen shows it.
pub(super) fn percent(load: f32) -> u16 {
    (load * 100.).round().clamp(0., 999.) as u16
}
#[derive(Default)]
pub(super) struct Meter {
    device: usize,
    settle: u8,
    now: f32,
    recent: VecDeque<f32>,
    history: VecDeque<f32>,
    reads: u32,
}
impl Meter {
    /// What to show: the load now and its recent worst. None without sound.
    /// It rises at once and falls by halves, so a short peak can be seen.
    pub fn read(&mut self, b: &audio::Beat) -> Option<[u16; 2]> {
        if b.device != self.device {
            self.device = b.device;
            self.settle = SETTLE;
            self.now = 0.;
            self.recent.clear();
        }
        let load = if b.running && self.settle == 0 {
            b.load
        } else {
            0.
        };
        if b.running {
            self.settle = self.settle.saturating_sub(1);
        }
        self.now = load.max((self.now + load) / 2.);
        self.recent.push_back(load);
        if self.recent.len() > HOLD {
            self.recent.pop_front();
        }
        if self.reads.is_multiple_of(STEP) {
            self.history.push_back(0.);
            if self.history.len() > STEPS {
                self.history.pop_front();
            }
        }
        self.reads = self.reads.wrapping_add(1);
        if let Some(last) = self.history.back_mut() {
            *last = last.max(load);
        }
        b.running.then(|| self.shown())
    }
    pub fn shown(&self) -> [u16; 2] {
        let worst = self.recent.iter().copied().fold(0., f32::max);
        [percent(self.now), percent(worst)]
    }
    /// Oldest first.
    pub fn history(&self) -> Vec<u16> {
        self.history.iter().copied().map(percent).collect()
    }
}
