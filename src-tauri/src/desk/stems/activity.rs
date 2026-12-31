//! Processor time of the active stem helpers as a share of the system.
//! The queue already checks them every 100 ms. Sample there, never
//! in a snapshot, an audio callback or a new timer.
use super::*;
use std::time::Instant;

const INTERVAL: Duration = Duration::from_millis(480);

#[derive(Default)]
pub(super) struct Meter {
    worker: Weak<Mutex<Child>>,
    at: Option<Instant>,
    last: Option<[u64; 3]>,
    percent: Option<u8>,
}

impl Meter {
    // The process stays warm between sections. Start a fresh measurement
    // window so time spent waiting for input never counts as inference.
    pub fn begin(&mut self, worker: &Weak<Mutex<Child>>) {
        self.begin_at(worker, Instant::now(), read(worker));
    }

    fn begin_at(&mut self, worker: &Weak<Mutex<Child>>, now: Instant, times: Option<[u64; 3]>) {
        let recent = self.worker.ptr_eq(worker)
            && self.at.is_some_and(|at| now.duration_since(at) < INTERVAL);
        let last = times.filter(|t| t[1] != 0);
        *self = Self {
            worker: worker.clone(),
            at: times.map(|_| now),
            last,
            percent: self.percent.filter(|_| recent && last.is_some()),
        };
    }

    pub fn sample(&mut self, worker: &Weak<Mutex<Child>>) {
        let age = self.at.map(|at| at.elapsed());
        if !self.worker.ptr_eq(worker) || age.is_some_and(|d| d > Duration::from_secs(2)) {
            self.begin(worker);
            return;
        }
        if age.is_some_and(|d| d < INTERVAL) {
            return;
        }
        if let Some(times) = read(worker) {
            self.at = Some(Instant::now());
            self.observe(times);
        }
    }

    fn observe(&mut self, now: [u64; 3]) {
        let before = self.last.take();
        self.last = (now[1] != 0).then_some(now);
        self.percent = before.and_then(|prev| {
            let total = now[1].checked_sub(prev[1])?;
            let used = now[2].checked_sub(prev[2])?;
            (total > 0).then(|| (100. * used as f64 / total as f64).round().min(100.) as u8)
        });
    }
}

/// The helpers together. No number while the first reading is on its way.
pub(super) fn view<'a>(meters: impl Iterator<Item = &'a Meter>) -> Value {
    let (mut sum, mut measuring) = (None, false);
    for m in meters {
        measuring |= m.percent.is_none() && m.last.is_some();
        sum = m.percent.map(|p| p + sum.unwrap_or(0)).or(sum);
    }
    if sum.is_none() && measuring {
        json!({})
    } else {
        json!({"cpu": sum})
    }
}

fn read(worker: &Weak<Mutex<Child>>) -> Option<[u64; 3]> {
    let child = worker.upgrade()?;
    let child = child.try_lock()?;
    Some(health::worker_times(&child))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_warm_worker_excludes_idle_time_between_sections() {
        let mut meter = Meter::default();
        let worker = Weak::new();
        let at = Instant::now();
        meter.begin_at(&worker, at, Some([0, 1000, 100]));
        meter.observe([0, 2000, 170]);
        assert_eq!(view([&meter].into_iter()), json!({"cpu":7}));
        meter.begin_at(
            &worker,
            at + Duration::from_millis(140),
            Some([0, 2100, 170]),
        );
        assert_eq!(view([&meter].into_iter()), json!({"cpu":7}));
        meter.observe([0, 3100, 220]);
        assert_eq!(view([&meter].into_iter()), json!({"cpu":5}));
        meter.begin_at(&worker, at + Duration::from_secs(1), Some([0, 12000, 220]));
        assert_eq!(view([&meter].into_iter()), json!({}));
        meter.observe([0, 13000, 300]);
        assert_eq!(view([&meter].into_iter()), json!({"cpu":8}));
        meter.begin_at(&worker, at + Duration::from_millis(1100), None);
        assert_eq!(view([&meter].into_iter()), json!({"cpu":null}));
    }

    #[test]
    fn cpu_uses_only_the_helper_and_distinguishes_idle_from_unknown() {
        let mut meter = Meter::default();
        meter.observe([100, 500, 23]);
        assert_eq!(view([&meter].into_iter()), json!({}));
        meter.observe([200, 1500, 104]);
        assert_eq!(view([&meter].into_iter()), json!({"cpu":8}));
        meter.observe([210, 2500, 104]);
        assert_eq!(view([&meter].into_iter()), json!({"cpu":0}));
        meter.observe([0; 3]);
        assert_eq!(view([&meter].into_iter()), json!({"cpu":null}));
        meter.observe([400, 3500, 124]);
        assert_eq!(view([&meter].into_iter()), json!({}));
        meter.observe([500, 4600, 1]);
        assert_eq!(view([&meter].into_iter()), json!({}));
    }
}
