//! Input provenance belongs to the synchronous command that accepted the gesture.
//! Nothing here runs in an audio callback or keeps raw input, names or positions.
use super::*;
use crate::midi::shape;
pub(super) use selecta_desk::input::{from, source, tag};
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

#[derive(Default)]
pub(super) struct Activity {
    active: AtomicBool,
    counts: Mutex<BTreeMap<(String, InputSource), Count>>,
}

struct Count {
    total: u32,
    last: Option<Instant>,
}

impl Activity {
    pub(super) fn enabled(&self) -> bool {
        self.active.load(Ordering::Relaxed)
    }

    pub(super) fn enable(&self, on: bool) {
        let mut counts = self.counts.lock();
        self.active.store(on, Ordering::Relaxed);
        if !on {
            for count in counts.values_mut() {
                count.last = None;
            }
        }
    }

    pub(super) fn clear(&self) {
        let mut counts = self.counts.lock();
        self.active.store(false, Ordering::Relaxed);
        counts.clear();
    }

    pub(super) fn snapshot(&self) -> Value {
        let counts = self.counts.lock();
        let hits: Vec<_> = counts.iter().map(|((target,input), count)|
            json!({"control":target,"input":input,"count":count.total})
        ).collect();
        json!({"active":self.enabled(),"hits":hits})
    }

    pub(super) fn note(&self, target: &str, input: InputSource, down: bool) {
        if !self.enabled() || input == InputSource::Unknown {
            return;
        }
        self.record(target, input, down, Instant::now());
    }
    fn record(&self, target: &str, input: InputSource, down: bool, now: Instant) {
        // The same finite vocabulary is used by the on-screen controls and MIDI Learn.
        let Some(kind) = shape(target) else { return };
        if kind != "axis" && !down {
            return;
        }
        let mut counts = self.counts.lock();
        if !self.enabled() {
            return;
        }
        let count = counts.entry((target.to_owned(), input)).or_insert(Count {
            total: 0,
            last: None,
        });
        // A fader sweep is one gesture even when a controller sends hundreds of CCs.
        if kind != "axis"
            || count
                .last
                .is_none_or(|t| now.saturating_duration_since(t) >= Duration::from_millis(250))
        {
            count.total = count.total.saturating_add(1);
        }
        count.last = Some(now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_gestures_without_coordinates_releases_or_free_text() {
        let c = Activity::default();
        let t = Instant::now();
        let midi =
            |name, ms, down| c.record(name, InputSource::Midi, down, t + Duration::from_millis(ms));
        midi("a.fader", 0, true);
        assert_eq!(c.snapshot()["hits"], json!([]));
        c.enable(true);
        for n in 0..128 {
            midi("a.fader", n, n != 0)
        }
        midi("a.fader", 377, false);
        midi("a.hold", 500, true);
        midi("a.hold", 510, false);
        midi("private.file", 520, true);
        c.note("a.fader", InputSource::Touch, true);
        let hits = c.snapshot()["hits"].clone();
        assert_eq!(hits.as_array().unwrap().len(), 3);
        assert_eq!(
            hits[0],
            json!({"control":"a.fader","input":"touch","count":1})
        );
        assert_eq!(
            hits[1],
            json!({"control":"a.fader","input":"midi","count":2})
        );
        assert_eq!(hits[2]["count"], 1);
        c.enable(false);
        midi("a.hold", 600, true);
        assert_eq!(c.snapshot()["hits"], hits);
        c.clear();
        assert_eq!(c.snapshot(), json!({"active":false,"hits":[]}));
    }
}
