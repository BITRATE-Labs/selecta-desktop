//! Aggregate output callback sizes and spacing, without inspecting any samples.
//! These observations cannot measure a controller's physical latency.
use super::*;
use serde_json::{Value, json};
use std::sync::atomic::AtomicU64;
#[derive(Default)]
pub(super) struct Pulse {
    blocks: AtomicU64,
    frames: AtomicU64,
    last: AtomicU64,
    widest_us: AtomicU64,
}
impl Pulse {
    pub(super) fn observer(self: &Arc<Self>) -> impl FnMut(usize) + Send + 'static + use<> {
        let owner = self.clone();
        let mut last = None;
        move |frames| {
            let now = Instant::now();
            if let Some(then) = last.replace(now) {
                owner.widest_us.fetch_max(
                    now.duration_since(then).as_micros() as u64,
                    Ordering::Relaxed,
                );
            }
            owner.last.store(frames as u64, Ordering::Relaxed);
            owner.frames.fetch_add(frames as u64, Ordering::Relaxed);
            owner.blocks.fetch_add(1, Ordering::Relaxed);
        }
    }
}
impl Audio {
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
        let mut sample = p.observer();
        for size in [80, 240, 480, 128] {
            sample(size);
        }
        assert_eq!(p.blocks.load(Ordering::Relaxed), 4);
        assert_eq!(p.frames.load(Ordering::Relaxed), 928);
        assert_eq!(p.last.load(Ordering::Relaxed), 128);
    }
}
