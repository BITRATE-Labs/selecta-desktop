//! Map absolute MIDI travel before pickup. Room changes and recorded moves
//! already carry the resulting mixer value, so playback never maps them again.
use super::{Gesture, Preferences, axis};

fn centered(target: &str) -> bool {
    matches!(
        target.split_once('.').map(|(_, name)| name),
        Some(
            "trim"
                | "high"
                | "mid"
                | "low"
                | "color"
                | "pitch"
                | "cross"
                | "blend"
                | "miclow"
                | "michigh"
        )
    )
}

pub(super) fn valid(target: &str, points: &[u8; 5]) -> bool {
    axis(target)
        && points[0] > 0
        && points[4] < 100
        && points.windows(2).all(|ab| ab[0] < ab[1])
        && (!centered(target) || points[2] == 50)
}

fn response(points: &[u8; 5], value: f64) -> f64 {
    let mut from = (0., 0.);
    for (x, y) in [0.1, 0.25, 0.5, 0.75, 0.9, 1.]
        .into_iter()
        .zip(points.iter().map(|&v| f64::from(v) * 0.01).chain([1.]))
    {
        if value == x {
            return y;
        }
        if value < x {
            return from.1 + (y - from.1) * ((value - from.0) / (x - from.0));
        }
        from = (x, y);
    }
    value
}

impl Preferences {
    pub(in crate::midi) fn shape_input(&self, g: &mut Gesture) {
        let Some(points) = self.curves.get(&g.target) else {
            return;
        };
        // Keep both MIDI codes around a hardware detent neutral. Retain the
        // detail of the interpolation instead of rounding back to 7 bits.
        let range = if g.fine { 16383. } else { 127. };
        g.value = if centered(&g.target) && ((g.value - 0.5) * range).abs() <= 0.500001 {
            0.5
        } else {
            response(points, g.value)
        };
        g.fine = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::midi::Midi;
    use serde_json::json;
    use std::time::Instant;

    #[test]
    fn curves_preserve_closed_open_and_hardware_center() {
        let cut = [44, 48, 50, 52, 56];
        let mut preferences = Preferences::default();
        preferences.curves.insert("mix.cross".into(), cut);
        assert!(valid("mix.cross", &cut));
        for fine in [false, true] {
            let range: i32 = if fine { 16383 } else { 127 };
            let mut previous = -1.;
            for n in 0..=range {
                let mut g = Gesture {
                    target: "mix.cross".into(),
                    value: f64::from(n) / f64::from(range),
                    down: true,
                    bank: None,
                    other: None,
                    fine,
                };
                preferences.shape_input(&mut g);
                assert!(g.value >= previous && g.value <= 1.);
                if (n * 2 - range).abs() == 1 {
                    assert_eq!(g.value, 0.5);
                }
                previous = g.value;
            }
        }
        assert_eq!(response(&cut, 0.), 0.);
        assert_eq!(response(&cut, 1.), 1.);
        assert_eq!(response(&cut, 0.1), 0.44);
        assert!((response(&cut, 0.05) - 0.22).abs() < 1e-9);
    }

    #[test]
    fn changing_a_curve_rearms_only_that_fader_and_preserves_saved_curves() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("midi.json");
        let m = Midi::new(path.clone());
        let now = Instant::now();
        for key in ["a.fader", "b.fader"] {
            assert!(m.pickup.lock().take("port", key, 0.3, 0.3, None, now));
        }
        for (key, points) in [
            ("a.play", [10, 25, 50, 75, 90]),
            ("mix.cross", [10, 25, 49, 75, 90]),
            ("mix.master", [0, 1, 2, 3, 4]),
            ("mix.master", [1, 5, 5, 6, 7]),
            ("a.low", [10, 20, 50, 75, 100]),
        ] {
            assert!(
                m.configure_pickup(&json!({"curves":{(key):points}}))
                    .is_err()
            );
        }
        m.configure_pickup(&json!({"curves":{"a.fader":[3,10,30,60,82]}}))?;
        {
            let mut p = m.pickup.lock();
            assert!(!p.take("port", "a.fader", 0.2, 0.3, None, now));
            assert!(p.take("port", "b.fader", 0.2, 0.3, None, now));
            assert!(p.take("port", "a.fader", 0.31, 0.3, None, now));
        }
        m.configure_pickup(&json!({"mode":"catch","overrides":{}}))?;
        m.preferences.flush();
        let saved = Midi::new(path);
        assert_eq!(
            saved.pickup.lock().preferences.curves["a.fader"],
            [3, 10, 30, 60, 82]
        );
        saved.configure_pickup(&json!({"curves":{}}))?;
        assert!(saved.pickup.lock().preferences.curves.is_empty());
        Ok(())
    }
}
