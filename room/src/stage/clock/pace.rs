//! How fast tracks leave for one person. The room's timing shares the way with
//! them. Once pages fill it, every answer to a ping comes later, however much
//! single answers wander. Tracks then slow down, before the timing is late.
use super::*;

/// Bytes a second. Slices this far apart are what one person ever gets.
const FASTEST: f64 = media::SLICE as f64 / 0.0025;
/// A page then takes most of a second, and nothing else can pass it. After
/// three seconds without a message the other end gives up.
const SLOWEST: f64 = 120_000.;
/// Before anything is known: 8 Mbit/s.
const FIRST: f64 = 1_000_000.;
/// Answers looked at together: 0.8 seconds.
const GROUP: u32 = 8;
/// The shortest of them may be this much longer than the path takes when it
/// is free, in ms.
const QUEUE: u32 = 40;
/// Another path can be longer for good. Forget the shortest after a while.
const MEMORY: u64 = 30 * RATE as u64;
/// Groups, each at most 0.7 times as fast as the one before it.
const PATIENCE: u32 = 3;

pub(super) struct Pace {
    speed: f64,
    /// The shortest answer in this stretch and the one before it.
    free: [u32; 2],
    since: u64,
    low: u32,
    answers: u32,
    /// Bytes that had arrived when the last group was over, and when.
    group: (u64, u64),
    /// The last speed that was too fast, or infinite.
    ceiling: f64,
    /// Slowed down this often in a row, from this speed and these answers.
    slower: (u32, f64, u32),
}
impl Default for Pace {
    fn default() -> Self {
        Self {
            speed: FIRST,
            free: [u32::MAX; 2],
            since: 0,
            low: u32::MAX,
            answers: 0,
            group: (0, 0),
            ceiling: f64::INFINITY,
            slower: (0, FIRST, 0),
        }
    }
}
impl Pace {
    pub fn speed(&self) -> f64 {
        self.speed
    }
    /// One answer took `ms`. `bytes` of tracks have arrived in all.
    pub fn answer(&mut self, ms: u32, now: u64, bytes: u64) {
        if now >= self.since + MEMORY {
            self.since = now;
            self.free = [self.free[1], u32::MAX];
        }
        self.free[1] = self.free[1].min(ms);
        self.low = self.low.min(ms);
        self.answers += 1;
        if self.answers < GROUP {
            return;
        }
        let free = self.free[0].min(self.free[1]);
        let queue = self.low - free;
        let (before, at) = std::mem::replace(&mut self.group, (bytes, now));
        let seconds = now.saturating_sub(at).max(1) as f64 / HZ;
        let arrived = (bytes - before) as f64 / seconds;
        let low = std::mem::replace(&mut self.low, u32::MAX);
        self.answers = 0;
        if queue > QUEUE {
            self.ceiling = self.speed;
            if self.slower.0 == 0 {
                self.slower = (0, self.speed, low);
            }
            self.slower.0 += 1;
            if self.slower.0 > PATIENCE && low * 4 > self.slower.2 * 3 {
                // The answers stay late without the tracks. The path itself
                // has become longer.
                self.free = [low; 2];
                self.speed = self.slower.1 * 0.5;
                self.slower.0 = 0;
                return;
            }
            let part = if queue > 3 * QUEUE { 0.5 } else { 0.7 };
            self.speed = (self.speed * part).max(SLOWEST);
            return;
        }
        self.slower.0 = 0;
        if arrived > self.speed * 0.6 {
            // Soon close to what was too fast, then carefully past it.
            let more = if self.speed * 1.2 < self.ceiling * 0.85 {
                1.2
            } else {
                1.02
            };
            self.speed = (self.speed * more).min(FASTEST);
        }
    }
    /// Pages handed over at once, for a path that takes `ms` there and back.
    /// What waits here can't give way to a jump, so a slow path gets few.
    pub fn pages(&self, ms: u32) -> usize {
        let page = (PAGE * size_of::<Stereo>()) as f64;
        (self.speed * (f64::from(ms) / 1000. + 0.25) / page).ceil() as usize
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A path that takes `line` bytes a second, with answers that wander.
    fn run(line: f64, wander: u32, seconds: u32) -> (Pace, Vec<f64>) {
        let (mut p, mut queued, mut bytes) = (Pace::default(), 0f64, 0f64);
        let mut late = vec![];
        for i in 0..seconds * 10 {
            let through = (queued + p.speed() * 0.1).min(line * 0.1);
            queued = (queued + p.speed() * 0.1 - through).min(1_000_000.);
            bytes += through;
            let queue = queued / line * 1000.;
            late.push(queue);
            let ms = 90 + queue as u32 + i * 7919 % (wander + 1);
            p.answer(ms, u64::from(i) * 4800, bytes as u64);
        }
        (p, late)
    }

    #[test]
    fn a_track_never_fills_the_path_for_long() {
        for line in [600_000., 1_200_000., 2_400_000.] {
            for wander in [0, 30, 80] {
                let (p, late) = run(line, wander, 60);
                let steady = &late[50..];
                let mean = steady.iter().sum::<f64>() / steady.len() as f64;
                let used = p.speed() / line;
                assert!(mean < 40., "{line} {wander}: {mean} ms late");
                assert!((0.4..1.3).contains(&used), "{line} {wander}: {used}");
            }
        }
    }

    #[test]
    fn jitter_alone_slows_nothing() {
        let (p, late) = run(20_000_000., 80, 30);
        assert_eq!(p.speed(), FASTEST);
        assert!(late.iter().all(|ms| *ms == 0.));
    }

    #[test]
    fn a_longer_path_is_the_usual_one_after_seconds() {
        let mut p = Pace::default();
        let mut bytes = 0;
        for i in 0..200u64 {
            bytes += (p.speed() * 0.1) as u64;
            p.answer(if i < 100 { 30 } else { 180 }, i * 4800, bytes);
        }
        assert!(p.speed() > FIRST * 0.5, "{}", p.speed());
    }
}
