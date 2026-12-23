//! Manual overrides take precedence over documented controller bindings.
mod bench;
#[cfg(test)]
mod browser;
pub mod feedback;
pub mod flx10;
mod flx4;
mod flx6;
mod profile;
use profile::Model;
mod learn;
#[cfg(test)]
mod tests_flx6;
pub(crate) use learn::shape;
mod ports;
mod runtime;
mod sweep;
mod trace;
pub(crate) use runtime::Setting;
pub use runtime::{Nav, Preferences};
#[cfg(test)]
mod tests_flx;
use crate::Desk;
use anyhow::{Context, Result};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fs,
    path::PathBuf,
    time::Instant,
};

pub(crate) fn deck_side(side: &str) -> Option<usize> {
    let [byte] = side.as_bytes() else { return None };
    let index = byte.checked_sub(b'a')? as usize;
    (index < selecta_engine::DECKS).then_some(index)
}

mod packet;
mod pickup;
pub use packet::{Gesture, Key};
pub(crate) use pickup::{board_axis, local_axis};
#[derive(Default, Serialize)]
pub struct Mapping {
    pub controls: BTreeMap<String, learn::Binding>,
    learn: Option<learn::Session>,
    #[serde(skip)]
    suppressed: HashSet<Key>,
    #[serde(skip)]
    down: HashSet<Key>,
    #[serde(skip)]
    flx: HashMap<String, profile::Decoder>,
}
impl Mapping {
    fn parse(&mut self, port: &str, msg: &[u8]) -> Option<Gesture> {
        let packet::Event { k, wire, old, down } = packet::decode(
            self.flx.get_mut(port),
            &mut self.down,
            port,
            msg,
            Instant::now(),
        )?;
        if self.suppressed.contains(&k) {
            if !down {
                self.suppressed.remove(&k);
            }
            return None;
        }
        if self.learn.is_some() {
            self.observe(k, &wire, old);
            return None;
        }
        if let Some((target, binding)) = self.controls.iter().find(|(_, b)| b.key == k) {
            let shape = learn::shape(target)?;
            let button = shape != "axis";
            if button && (old == down || (!down && shape != "hold")) {
                return None;
            }
            return Some(Gesture {
                target: target.clone(),
                value: if binding.reverse && !button {
                    1. - wire.amount
                } else {
                    wire.amount
                },
                down,
                bank: None,
                fine: wire.fine,
            });
        }
        let decoder = self.flx.get(port)?;
        let model = decoder.model();
        let g = packet::native(decoder, &k, &wire, old, down)?;
        // Fader Start is a different message from the fader's position.
        // The FLX4 doesn't distinguish channel and crossfader starts. On an
        // FLX6 the same physical strip also controls the sampler level.
        let fader_start = g.target.rsplit_once('.').is_some_and(|(deck, action)| {
            matches!(action, "faderplay" | "fadercue" | "fadersync")
                && (self.controls.contains_key(&format!("{deck}.fader"))
                    || model == Model::Flx4 && self.controls.contains_key("mix.cross"))
        });
        let sample_fader = model == Model::Flx6
            && (k.status, k.number) == (0xb3, 19)
            && g.target == "mix.samplelevel"
            && self.controls.contains_key("d.fader");
        if fader_start
            || sample_fader
            || self.controls.contains_key(&g.target)
            || g.target.split_once(".pad").is_some_and(|(side, slot)| {
                self.controls.contains_key(&format!("{side}.padhold{slot}"))
            })
        {
            return None;
        }
        Some(g)
    }
}
// MIDI CC has two samples either side of the midpoint. Both central values
// must be a real dry detent, and each end must reach full travel.
pub fn bipolar(v: f64) -> f64 {
    let n = v.clamp(0., 1.) * 127.;
    if n < 63. {
        (n - 63.) / 63.
    } else if n > 64. {
        (n - 64.) / 63.
    } else {
        0.
    }
}
#[derive(Debug, Serialize, Deserialize, Clone, Eq, PartialEq)]
pub struct Port {
    pub id: String,
    pub label: String,
}
pub struct Midi {
    path: PathBuf,
    writer: Mutex<()>,
    pub state: Mutex<Mapping>,
    pub ports: Mutex<Vec<Port>>,
    patch: Mutex<ports::Patch>,
    open: Mutex<runtime::Links>,
    out: Mutex<runtime::Output>,
    settings: Mutex<Preferences>,
    pickup: Mutex<pickup::Pickup>,
    runtime: Mutex<runtime::Status>,
    check: Mutex<Option<bench::Check>>,
    trace: Mutex<trace::Monitor>,
    guard: Mutex<()>,
    navigation: Mutex<VecDeque<(Instant, Nav)>>,
    // Serializes dispatch and marks the earliest callback allowed in this mode.
    serial: Mutex<Instant>,
}
impl Midi {
    pub fn new(path: PathBuf) -> Self {
        let controls = fs::read(&path)
            .ok()
            .and_then(|x| serde_json::from_slice(&x).ok())
            .unwrap_or_default();
        let settings = fs::read(path.with_file_name("controller.json"))
            .ok()
            .and_then(|x| serde_json::from_slice(&x).ok())
            .unwrap_or_default();
        // Without native profiles a pinned port would only show a waiting
        // notice. Leave the file for a build that has them.
        let patch = fs::read(path.with_file_name("controller-ports.json"))
            .ok()
            .filter(|_| crate::flags::on(crate::flags::Flag::Flx))
            .and_then(|x| serde_json::from_slice(&x).ok())
            .unwrap_or_default();
        Self {
            writer: Mutex::default(),
            pickup: Mutex::new(pickup::Pickup::read(&path)),
            patch: Mutex::new(patch),
            path,
            state: Mutex::new(Mapping {
                controls,
                ..Default::default()
            }),
            ports: Mutex::new(vec![]),
            open: Mutex::default(),
            out: Mutex::default(),
            settings: Mutex::new(settings),
            runtime: Mutex::default(),
            check: Mutex::default(),
            trace: Mutex::default(),
            guard: Mutex::default(),
            navigation: Mutex::default(),
            serial: Mutex::new(Instant::now()),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pad_note_release_and_pressure_do_not_jump_a_second_time() {
        let mut input = Mapping {
            learn: Some(learn::Session::fixture("c.pad8", "keys")),
            ..Default::default()
        };
        assert!(input.parse("keys", &[0x91, 51, 117]).is_none());
        input.accept_fixture();
        assert!(input.parse("keys", &[0x81, 51, 127]).is_none());
        assert!(input.parse("new", &[0x91, 51, 75]).is_none());
        assert_eq!(
            input.parse("keys", &[0x91, 51, 117]).unwrap().target,
            "c.pad8"
        );
        assert!(input.parse("keys", &[0x91, 51, 112]).is_none());
        assert!(input.parse("keys", &[0x91, 51, 0]).is_none());
        assert!(input.parse("keys", &[0x91, 51, 125]).is_some());
    }

    #[test]
    fn override_survives_restart_and_preserves_neighbors() {
        let mut m = Mapping::default();
        for (target, dev, n) in [
            ("a.fader", "left", 7),
            ("a.low", "left", 8),
            ("a.fader", "rescue", 7),
        ] {
            m.learn = Some(learn::Session::fixture(target, dev));
            if dev == "rescue" {
                assert!(m.parse("left", &[176, 7, 99]).is_none());
            }
            assert!(m.parse(dev, &[176, n, 8]).is_none());
            m.accept_fixture();
        }
        let bytes = serde_json::to_vec(&m.controls).unwrap();
        let mut after = Mapping {
            controls: serde_json::from_slice(&bytes).unwrap(),
            ..Default::default()
        };
        assert!(after.parse("left", &[176, 7, 60]).is_none());
        assert_eq!(
            after.parse("rescue", &[176, 7, 64]).unwrap().target,
            "a.fader"
        );
        assert_eq!(after.parse("left", &[176, 8, 64]).unwrap().target, "a.low");
        assert_eq!(bipolar(63. / 127.), 0.);
        assert_eq!(bipolar(64. / 127.), 0.);
        assert_eq!(bipolar(0.), -1.);
        assert_eq!(bipolar(1.), 1.);
        after.learn = Some(learn::Session::fixture("mix.fxspace", "left"));
        after.parse("left", &[144, 33, 127]);
        after.accept_fixture();
        assert!(after.parse("left", &[128, 33, 0]).is_none());
        assert_eq!(
            after.parse("left", &[144, 33, 100]).unwrap().target,
            "mix.fxspace"
        );
        assert!(after.parse("left", &[144, 33, 100]).is_none());
        assert!(after.parse("left", &[128, 33, 0]).is_none());
        after.learn = Some(learn::Session::fixture("b.hold", "rescue"));
        after.parse("rescue", &[144, 34, 127]);
        after.accept_fixture();
        after.parse("rescue", &[128, 34, 40]);
        assert!(after.parse("rescue", &[144, 34, 90]).unwrap().down);
        assert!(after.parse("rescue", &[144, 34, 90]).is_none());
        assert!(!after.parse("rescue", &[128, 34, 40]).unwrap().down);
    }
}
