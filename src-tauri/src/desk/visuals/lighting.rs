//! Lighting runs only while a desk is actively sending. Never save the
//! authorization in a show, layout or copied profile.
use super::*;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

const EXPIRY: Duration = Duration::from_secs(3);

// Use the encoder's selector counts so an invalid choice never reaches Stage.
static PATCH: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../src/dmx-profile.json"))
        .expect("valid lighting profile")
});
static CHANNELS: LazyLock<Vec<(String, u64)>> = LazyLock::new(|| {
    PATCH["controls"]
        .as_array()
        .expect("lighting controls")
        .iter()
        .map(|row| {
            let key = row["key"].as_str().expect("control key").to_owned();
            let count = row["options"].as_array().map_or(256, |o| o.len() as u64);
            (key, count)
        })
        .collect()
});

fn valid_overrides(value: &Value) -> bool {
    let Some(text) = value.as_str() else {
        return false;
    };
    let ext = &PATCH["extension"];
    let channels = ext["channelsPerRow"].as_u64().unwrap() * ext["dataRows"].as_u64().unwrap();
    let bytes = text.as_bytes();
    let hex = |s: &[u8]| s.iter().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    (5..=3 + 2 * channels as usize).contains(&bytes.len())
        && bytes.len() % 2 == 1
        && hex(&bytes[..3])
        && !bytes.starts_with(b"000")
        && !bytes.ends_with(b"--")
        && bytes[3..]
            .as_chunks::<2>()
            .0
            .iter()
            .all(|s| s == b"--" || hex(s))
}

#[derive(Default)]
pub(super) struct Link(Mutex<Option<(Instant, Arc<Value>)>>);

impl Link {
    pub(super) fn current(&self) -> Option<Arc<Value>> {
        self.at(Instant::now())
    }

    fn at(&self, now: Instant) -> Option<Arc<Value>> {
        let state = self.0.lock();
        let (until, controls) = state.as_ref()?;
        (now < *until).then(|| controls.clone())
    }

    pub(super) fn update(&self, state: &Value) -> Result<Value> {
        let mut pending = self.0.lock();
        *pending = None;
        if !state.is_null() {
            let extra = state.get("overrides");
            ensure!(
                state["enabled"] == true
                    && state.as_object().is_some_and(
                        |o| o.len() == CHANNELS.len() + 1 + usize::from(extra.is_some())
                    )
                    && extra.is_none_or(valid_overrides)
                    && CHANNELS
                        .iter()
                        .all(|(key, count)| state[key].as_u64().is_some_and(|n| n < *count)),
                "Invalid lighting data."
            );
            *pending = Some((Instant::now() + EXPIRY, Arc::new(state.clone())));
        }
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optional_controls_are_bounded_and_canonical() {
        let link = Link::default();
        let mut state = PATCH["defaults"].clone();
        state["enabled"] = json!(true);
        state["overrides"] = json!(format!("fff{}00", "--".repeat(359)));
        link.update(&state).unwrap();
        assert_eq!(link.current().as_deref(), Some(&state));
        for bad in [
            json!(null),
            json!("000aa"),
            json!("001a"),
            json!("001aa--"),
            json!("0010-"),
            json!("001AA"),
            json!("00𝟙1"),
            json!(format!("fff{}00", "--".repeat(360))),
        ] {
            state["overrides"] = bad;
            assert!(link.update(&state).is_err());
            assert!(link.current().is_none());
        }
    }

    #[test]
    fn sending_expires_and_never_survives_a_restart() {
        let root = tempfile::tempdir().unwrap();
        let desk = Store::open(root.path());
        let state = json!({"enabled":true,"room":1,"motion":2,"split":0,"theme":1,
                           "beats":2,"roomLevel":155,"laserLevel":0});
        let send = |data: &Value| desk.command(root.path(), &json!({"action":"dmx","state":data}));
        assert!(desk.dmx().is_none());
        send(&state).unwrap();
        assert_eq!(desk.dmx().as_deref(), Some(&state));
        assert!(desk.lighting.at(Instant::now() + EXPIRY).is_none());
        assert!(Store::open(root.path()).dmx().is_none());
        send(&Value::Null).unwrap();
        assert!(desk.dmx().is_none());
        for (key, value) in [
            ("room", json!(3)),
            ("theme", json!(6)),
            ("roomLevel", json!(256)),
            ("split", json!(-1)),
            ("extra", json!("x")),
        ] {
            send(&state).unwrap();
            let mut bad = state.clone();
            bad[key] = value;
            assert!(send(&bad).is_err());
            assert!(desk.dmx().is_none());
        }
    }
}
