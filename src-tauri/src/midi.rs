//! Manual overrides take precedence over documented controller bindings.
mod bench;
#[cfg(test)]
mod browser;
mod ddj;
mod denon;
pub mod feedback;
pub mod flx10;
mod flx4;
mod flx6;
mod kontrol;
mod numark;
mod profile;
#[cfg(test)]
mod tests_ddj;
#[cfg(test)]
mod tests_denon;
#[cfg(test)]
mod tests_numark;
#[cfg(test)]
mod tests_xdj_az;
mod xdj_az;
pub(crate) use profile::Model;
mod assignments;
mod learn;
mod ports;
mod routing;
mod runtime;
mod sweep;
#[cfg(test)]
mod tests_flx6;
mod trace;
mod upgrade;
pub(crate) use runtime::Setting;
pub use runtime::{Nav, Preferences};
#[cfg(test)]
mod tests_flx;
use crate::Desk;
use anyhow::{Context, Result};

use parking_lot::Mutex;
use selecta_desk::preferences::{Profile, Saved};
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
pub(crate) use learn::actions;
pub use packet::{Gesture, Key};
pub(crate) use pickup::{board_axis, local_axis};
#[derive(Default, Serialize)]
pub struct Mapping {
    pub controls: BTreeMap<String, learn::Binding>,
    #[serde(skip_serializing_if = "Option::is_none")]
    upgrade: Option<upgrade::Review>,
    routing: routing::Routing,
    learn: Option<learn::Session>,
    #[serde(skip)]
    suppressed: HashSet<Key>,
    #[serde(skip)]
    down: HashSet<Key>,
    #[serde(skip)]
    flx: HashMap<String, profile::Decoder>,
}
impl Mapping {
    /// What this message does to the mix. Nothing during MIDI Learn.
    fn parse(&mut self, port: &str, msg: &[u8]) -> Option<Gesture> {
        let gesture = self.read(port, msg, true)?;
        self.learn.is_none().then_some(gesture)
    }
    /// Follow the controller, whether or not it has the mix. `offer` lets MIDI
    /// Learn propose this message as a new input.
    fn read(&mut self, port: &str, msg: &[u8], offer: bool) -> Option<Gesture> {
        let gesture = self.decode(port, msg, offer)?;
        // A hand still resting on a wheel would bend or seek the deck.
        let resting = !self.suppressed.is_empty()
            && gesture.target.split_once('.').is_some_and(|(deck, name)| {
                let touch = format!("{deck}.touch");
                matches!(name, "wheel" | "scan" | "beatwheel" | "bend")
                    && self
                        .suppressed
                        .iter()
                        .any(|k| self.target(k) == Some(touch.clone()))
            });
        (!resting).then_some(gesture)
    }
    fn target(&self, key: &Key) -> Option<String> {
        if let Some((target, _)) = self.controls.iter().find(|(_, b)| b.key == *key) {
            return Some(self.routing.target(learn::pads::split(target)?.0, false));
        }
        let wire = flx10::Wire::plain(key.number, 127);
        Some(
            self.routing
                .target(&self.flx.get(&key.port)?.native(key, &wire)?.target, true),
        )
    }
    // A physical pad carries its mode and page on the wire. Learn replaces
    // the routed action, so retain those bits for pad-to-pad bindings only.
    fn pad_bank(&self, key: &Key) -> Option<(u8, u8)> {
        let wire = flx10::Wire::plain(key.number, 127);
        let pad = self.flx.get(&key.port)?.native(key, &wire)?;
        Self::is_pad(&pad.target).then_some(pad.bank).flatten()
    }
    fn is_pad(target: &str) -> bool {
        let Some((_, action)) = target.split_once('.') else {
            return false;
        };
        ["padhold", "shiftpad", "pad"].iter().any(|p| {
            action
                .strip_prefix(p)
                .is_some_and(|n| matches!(n.as_bytes(), [b'1'..=b'8']))
        })
    }
    fn overridden(&self, native: &str) -> bool {
        self.replaced(native, None)
    }
    fn replaced(&self, native: &str, bank: Option<(u8, u8)>) -> bool {
        if self.controls.is_empty() {
            return false;
        }
        let covers = |target: &str| self.bound(target, bank);
        if covers(&self.routing.target(native, true)) {
            return true;
        }
        let Some((letter, action)) = native.split_once('.') else {
            return false;
        };
        let Some(p) = self.routing.physical(letter, true) else {
            return false;
        };
        let side = if p % 2 == 0 { "left" } else { "right" };
        self.routing.active[p % 2] == p && covers(&format!("{side}.{action}"))
    }
    /// The controller joins or leaves the mix here. Buttons that are down do
    /// nothing more until they are let go. Switches and layers are not held.
    fn boundary(&mut self) {
        let held = |k: &&Key| {
            if let Some((target, _)) = self.controls.iter().find(|(_, b)| b.key == **k) {
                return learn::shape(target) != Some("axis");
            }
            let model = self.flx.get(&k.port).map(profile::Decoder::model);
            k.status < 0xb0 && !model.is_some_and(|m| m.continuous(k))
        };
        self.suppressed = self.down.iter().filter(held).cloned().collect();
        // Half of a 14-bit message never meets a half from the other side.
        for decoder in self.flx.values_mut() {
            decoder.reset();
        }
    }
    fn learned_gesture(
        &self,
        target: &str,
        binding: &learn::Binding,
        wire: &flx10::Wire,
        old: bool,
        down: bool,
    ) -> Option<Gesture> {
        let shape = learn::shape(target)?;
        let button = shape != "axis";
        let (target, bank) = self.pad_address(target, binding)?;
        if button && (old == down || (!down && shape != "hold" && bank.is_none())) {
            return None;
        }
        let mut g = Gesture {
            other: None,
            target: target.to_owned(),
            value: if binding.reverse && !button {
                1. - wire.amount
            } else {
                wire.amount
            },
            down,
            bank,
            fine: wire.fine,
        };
        self.routing.route(&mut g, false);
        // Unlinking one deck overrides its side only for this action.
        // Removing the fixed assignment restores the shared control.
        if (target.starts_with("left.") || target.starts_with("right."))
            && (self.bound(&g.target, g.bank)
                || learn::alias(&g.target).is_some_and(|name| self.bound(&name, g.bank)))
        {
            return None;
        }
        Some(g)
    }

    fn decode(&mut self, port: &str, msg: &[u8], offer: bool) -> Option<Gesture> {
        let packet::Event { k, wire, old, down } = packet::decode(
            self.flx.get_mut(port),
            &mut self.down,
            port,
            msg,
            Instant::now(),
        )?;
        if self.suppressed.contains(&k) {
            // A layer change can drop the release. A new press counts again.
            if !down || !old {
                self.suppressed.remove(&k);
            }
            if !down || old {
                return None;
            }
        }
        if offer {
            self.observe(&k, &wire, old);
        }
        if let Some((target, binding)) = self.controls.iter().find(|(_, b)| b.key == k) {
            return self.learned_gesture(target, binding, &wire, old, down);
        }
        let decoder = self.flx.get(port)?;
        let model = decoder.model();
        let mut g = packet::native(decoder, &k, &wire, old, down)?;
        self.routing.resolve_layer(&mut g);
        // Fader Start is a different message from the fader's position.
        // The FLX4 doesn't distinguish channel and crossfader starts. On an
        // FLX6 the same physical strip also controls the sampler level.
        let fader_start = g.target.rsplit_once('.').is_some_and(|(deck, action)| {
            matches!(action, "faderplay" | "fadercue" | "fadersync")
                && (self.overridden(&format!("{deck}.fader"))
                    || model == Model::Flx4 && self.controls.contains_key("mix.cross"))
        });
        let sample_fader = model == Model::Flx6
            && (k.status, k.number) == (0xb3, 19)
            && g.target == "mix.samplelevel"
            && self.overridden("d.fader");
        if fader_start
            || sample_fader
            || self.replaced(&g.target, g.bank.filter(|_| Self::is_pad(&g.target)))
            || g.target
                .split_once(".pad")
                .is_some_and(|(side, slot)| self.replaced(&format!("{side}.padhold{slot}"), g.bank))
        {
            return None;
        }
        self.routing.route(&mut g, true);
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
    preferences: Profile,
    settings: Mutex<Preferences>,
    pickup: Mutex<pickup::Pickup>,
    runtime: Mutex<runtime::Status>,
    check: Mutex<Option<bench::Check>>,
    trace: Mutex<trace::Monitor>,
    /// When a controller screen last asked for news.
    asked: Mutex<Instant>,
    /// A new session starts with its own mixer. The controller's positions
    /// from before went into the old one, so they are asked for again.
    unread: std::sync::atomic::AtomicBool,
    guard: Mutex<()>,
    navigation: Mutex<VecDeque<(Instant, Nav)>>,
    // Serializes dispatch and marks the earliest callback allowed in this mode.
    serial: Mutex<Instant>,
}
impl Midi {
    pub(crate) fn import_preferences(root: &std::path::Path, saved: &mut Saved) {
        let legacy = |name: &str| {
            saved
                .first()
                .then(|| fs::read(root.join(name)).ok())
                .flatten()
        };
        let settings = legacy("controller.json");
        let pickup = legacy("midi-pickup.json");
        saved.import::<Preferences>("midi.", settings.as_deref());
        saved.import::<pickup::Preferences>("pickup.", pickup.as_deref());
    }
    #[cfg(test)]
    pub fn new(path: PathBuf) -> Self {
        let preferences = crate::desk::preferences::open(path.parent().unwrap()).unwrap();
        Self::using(path, preferences)
    }
    pub(crate) fn using(path: PathBuf, preferences: Profile) -> Self {
        let controls = fs::read(&path)
            .ok()
            .and_then(|x| serde_json::from_slice(&x).ok())
            .unwrap_or_default();
        let settings = preferences.section::<Preferences>("midi.");
        let pickup = preferences.section::<pickup::Preferences>("pickup.");
        let mut mapping = Mapping {
            controls,
            ..Default::default()
        };
        mapping.restore(&path);
        // Without native profiles a pinned port would only show a waiting
        // notice. Leave the file for a build that has them.
        let patch = fs::read(path.with_file_name("controller-ports.json"))
            .ok()
            .filter(|_| crate::flags::on(crate::flags::Flag::Flx))
            .and_then(|x| serde_json::from_slice(&x).ok())
            .unwrap_or_default();
        Self {
            writer: Mutex::default(),
            pickup: Mutex::new(pickup::Pickup::new(pickup)),
            preferences,
            patch: Mutex::new(patch),
            path,
            state: Mutex::new(mapping),
            ports: Mutex::new(vec![]),
            open: Mutex::default(),
            out: Mutex::default(),
            settings: Mutex::new(settings),
            runtime: Mutex::default(),
            check: Mutex::default(),
            trace: Mutex::default(),
            asked: Mutex::new(Instant::now()),
            unread: false.into(),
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
