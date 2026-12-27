//! Aggregate output callback sizes, spacing and duration, without inspecting any samples.
//! These observations cannot measure a controller's physical latency.
use super::*;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU32, AtomicU64};
#[derive(Default)]
pub(super) struct Pulse {
    blocks: AtomicU64,
    frames: AtomicU64,
    last: AtomicU64,
    widest_us: AtomicU64,
    /// Since the last reading: the largest share of a block's own time that
    /// filling it took, in thousandths, and the widest spacing.
    load: AtomicU32,
    gap_us: AtomicU64,
}
impl Pulse {
    /// Call once per block, when it is filled, with the time the device
    /// asked for it. Waiting for the mixer counts: the device waits too.
    pub(super) fn observer(
        self: &Arc<Self>,
        hz: u32,
    ) -> impl FnMut(usize, Instant) + Send + 'static + use<> {
        let owner = self.clone();
        let mut last = None;
        move |frames, asked| {
            if let Some(then) = last.replace(asked) {
                let gap = asked.duration_since(then).as_micros() as u64;
                owner.widest_us.fetch_max(gap, Ordering::Relaxed);
                owner.gap_us.fetch_max(gap, Ordering::Relaxed);
            }
            let spent = asked.elapsed().as_micros() as u64 * u64::from(hz);
            owner.load.fetch_max(
                (spent / (frames.max(1) as u64 * 1000)).min(u64::from(u32::MAX)) as u32,
                Ordering::Relaxed,
            );
            owner.last.store(frames as u64, Ordering::Relaxed);
            owner.frames.fetch_add(frames as u64, Ordering::Relaxed);
            owner.blocks.fetch_add(1, Ordering::Relaxed);
        }
    }
}
/// What the output did since the last reading. Only the health check takes it.
#[derive(Clone, Default)]
pub struct Beat {
    /// Changes when an output opens.
    pub device: usize,
    pub running: bool,
    pub asio: bool,
    /// 1 is a whole block's time. Above it the device got its sound late.
    pub load: f32,
    pub gap_ms: u64,
    pub block: u64,
    pub overloads: u64,
}
impl Audio {
    pub fn beat(&self) -> Beat {
        let s = self.status.lock();
        Beat {
            device: Arc::as_ptr(&s.pulse) as usize,
            running: s.running,
            asio: s.choice.asio.is_some(),
            load: s.pulse.load.swap(0, Ordering::Relaxed) as f32 / 1000.,
            gap_ms: s.pulse.gap_us.swap(0, Ordering::Relaxed) / 1000,
            block: s.pulse.last.load(Ordering::Relaxed),
            overloads: s.overloads,
        }
    }
    pub fn diagnostic(&self) -> Value {
        let s = self.status.lock().clone();
        let find = |name: &str| s.devices.iter().find(|d| d.name == name);
        let (driver, rate, channels, inputs, aux) = if let Some(p) = &s.choice.asio {
            (
                "ASIO",
                Some(p.device.rate),
                Some(p.device.outputs.len()),
                p.count_in(),
                None,
            )
        } else if self.isolated {
            ("Virtual", Some(RATE), Some(4), 0, None)
        } else {
            let main = find(&s.choice.main);
            (
                "WASAPI",
                main.map(|d| d.rate),
                main.map(|d| d.channels),
                0,
                find(&s.choice.phones).map(|d| d.rate),
            )
        };
        let pulse = s.pulse;
        json!({
            "driver":driver,"simulated":self.isolated,"engine_hz":RATE,"output_hz":rate,
            "cue_device_hz":aux,"channels":channels,"inputs":inputs,"running":s.running,
            "cue_isolated":s.running&&s.separate,"error":!s.error.is_empty(),"overloads":s.overloads,
            "callbacks":pulse.blocks.load(Ordering::Relaxed),
            "output_frames":pulse.frames.load(Ordering::Relaxed),
            "last_block_frames":pulse.last.load(Ordering::Relaxed),
            "longest_interval_us":pulse.widest_us.load(Ordering::Relaxed)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn measures_output_callbacks_without_their_contents() {
        let p = Arc::new(Pulse::default());
        let mut sample = p.observer(RATE);
        for size in [80, 240, 480, 128] {
            sample(size, Instant::now());
        }
        assert_eq!(p.blocks.load(Ordering::Relaxed), 4);
        assert_eq!(p.frames.load(Ordering::Relaxed), 928);
        assert_eq!(p.last.load(Ordering::Relaxed), 128);
    }
    #[test]
    fn a_slow_block_is_a_share_of_its_own_time() {
        let p = Arc::new(Pulse::default());
        let mut sample = p.observer(RATE);
        // 7.5 ms of the 10 ms that 480 frames last.
        let next = Instant::now();
        let first = next - Duration::from_micros(7500);
        // Each 10 us is one thousandth of the block. Bound the clock read
        // inside the observer even if this thread was suspended mid-sample.
        let earliest = first.elapsed().as_micros() / 10;
        sample(480, first);
        sample(480, next);
        let latest = first.elapsed().as_micros() / 10;
        let load = u128::from(p.load.swap(0, Ordering::Relaxed));
        assert!(
            (earliest..=latest).contains(&load),
            "{load} outside {earliest}..={latest}"
        );
        assert_eq!(p.gap_us.load(Ordering::Relaxed), 7500);
        sample(96, Instant::now() - Duration::from_millis(3));
        assert!(p.load.load(Ordering::Relaxed) >= 1500);
        let mut sample = p.observer(44_100);
        let start = Instant::now();
        for _ in 0..1_000_000 {
            sample(480, start);
        }
        println!("{} ns per block", start.elapsed().as_nanos() / 1_000_000);
    }
}
