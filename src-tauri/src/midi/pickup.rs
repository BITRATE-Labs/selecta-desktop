//! Controller takeover is local. Never put physical positions into the room,
//! the recording journal or the saved controller preferences.
use super::{Gesture, Midi, learn};
use anyhow::{Result, ensure};
use selecta_engine::{Board, LocalControls};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    fs,
    path::Path,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Mode {
    #[default]
    Instant,
    Catch,
}

#[derive(Default, Clone, Deserialize, Serialize)]
pub(super) struct Preferences {
    mode: Mode,
    overrides: BTreeMap<String, Mode>,
}
impl Preferences {
    fn catch(&self, key: &str) -> bool {
        self.overrides.get(key).copied().unwrap_or(self.mode) == Mode::Catch
    }
}

pub(crate) fn board_axis(name: &str, side: usize, board: &Board) -> Option<f64> {
    let d = &board.decks[side];
    Some(match name {
        "pitch" => (d.pitch / d.range + 1.) / 2.,
        "trim" => f64::from(d.trim) / 2.,
        "high" => f64::from(d.high) / 2.,
        "mid" => f64::from(d.mid) / 2.,
        "low" => f64::from(d.low) / 2.,
        "color" => (f64::from(d.color) + 1.) / 2.,
        "fader" => f64::from(d.fader),
        "cross" => (f64::from(board.cross) + 1.) / 2.,
        "master" => f64::from(board.master) / 1.5,
        "samplelevel" => f64::from(board.sampler.level),
        "beatdepth" => f64::from(board.beat_fx.depth),
        _ => return None,
    })
}
pub(crate) fn local_axis(name: &str, local: &LocalControls) -> Option<f64> {
    Some(match name {
        "booth" => f64::from(local.booth),
        "michigh" => f64::from(local.mic_high) / 2.,
        "miclow" => f64::from(local.mic_low) / 2.,
        "miclevel" => f64::from(local.mic_level) / 1.5,
        _ => return None,
    })
}

const TOLERANCE: f64 = 1. / 127.;
#[derive(Default)]
struct Position {
    port: String,
    value: f64,
    target: f64,
    waiting: bool,
    // A room can echo earlier values while a fader is still moving.
    pending: VecDeque<(Instant, f64)>,
}
impl Position {
    fn tracks(&self, target: f64, now: Instant) -> bool {
        (self.value - target).abs() <= TOLERANCE
            || self
                .pending
                .iter()
                .rev()
                .take_while(|(at, _)| now.duration_since(*at) < Duration::from_millis(400))
                .any(|(_, v)| (v - target).abs() <= TOLERANCE)
    }
}

#[derive(Default)]
pub(super) struct Pickup {
    pub(super) preferences: Preferences,
    positions: BTreeMap<String, Position>,
    dump: Option<Instant>,
}
impl Pickup {
    pub(super) fn read(path: &Path) -> Self {
        let preferences = fs::read(path.with_file_name("midi-pickup.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            preferences,
            ..Self::default()
        }
    }
    pub(super) fn begin_dump(&mut self) {
        self.positions.clear();
        self.dump = Some(Instant::now());
    }
    pub(super) fn sampler_changed(&mut self) {
        self.positions.retain(|key, _| {
            !matches!(
                key.as_str(),
                "d.fader" | "d.low" | "d.mid" | "d.high" | "d.trim" | "d.color" | "mix.samplelevel"
            )
        });
    }
    fn take(
        &mut self,
        port: &str,
        key: &str,
        value: f64,
        target: f64,
        held: bool,
        now: Instant,
    ) -> bool {
        let catch = self.preferences.catch(key);
        let dump = self
            .dump
            .is_some_and(|at| now.duration_since(at) < Duration::from_millis(100));
        let pos = self.positions.entry(key.to_owned()).or_default();
        let first = pos.port != port;
        if first {
            *pos = Position {
                port: port.to_owned(),
                value,
                target,
                waiting: true,
                ..Position::default()
            };
        }
        let same = (target - pos.target).abs() < 1e-6;
        let acquired = !pos.waiting && pos.tracks(target, now);
        let near = (value - target).abs() <= TOLERANCE;
        let crossed = (pos.value - target) * (value - target) <= 0.;
        // An initial report and a burst of power-on positions are observations,
        // never a sweep. A software edit cannot cross a stationary knob either.
        let caught = value != pos.value
            && (near || (same && (crossed || (pos.value - target).abs() <= TOLERANCE)));
        // The engine already owns pitch takeover after Sync releases.
        let take = !catch || (!dump && (held || (!first && (acquired || caught))));
        if !take || !catch {
            pos.pending.clear();
        } else {
            if pos.pending.len() >= 64 {
                pos.pending.pop_front();
            }
            pos.pending
                .push_back((now, if acquired { pos.value } else { target }));
        }
        pos.target = target;
        pos.value = value;
        pos.waiting = !take && !near;
        take
    }
}

fn axis(key: &str) -> bool {
    key == "mix.miclevel" || learn::shape(key) == Some("axis")
}
impl Midi {
    pub(crate) fn configure_pickup(&self, value: &Value) -> Result<()> {
        let preferences: Preferences = serde_json::from_value(value.clone())?;
        ensure!(
            preferences.overrides.keys().all(|key| axis(key)),
            "Unknown MIDI axis"
        );
        let _write = self.writer.lock();
        let path = self.path.with_file_name("midi-pickup.json");
        fs::write(
            path.with_extension("tmp"),
            serde_json::to_vec_pretty(&preferences)?,
        )?;
        fs::rename(path.with_extension("tmp"), path)?;
        let mut state = self.pickup.lock();
        let previous = std::mem::replace(&mut state.preferences, preferences);
        let Pickup {
            preferences,
            positions,
            ..
        } = &mut *state;
        for (key, p) in positions {
            if previous.catch(key) != preferences.catch(key) {
                p.pending.clear();
                p.waiting = true;
            }
        }
        Ok(())
    }
    pub(crate) fn clear_positions(&self) {
        self.pickup.lock().positions.clear();
    }
    pub(crate) fn take_axis(&self, port: &str, g: &Gesture, target: f64, held: bool) -> bool {
        self.pickup
            .lock()
            .take(port, &g.target, g.value, target, held, Instant::now())
    }
    fn targets(&self) -> BTreeSet<String> {
        let ports = self.ports.lock().clone();
        let state = self.state.lock();
        let mut keys = BTreeSet::new();
        for (key, binding) in &state.controls {
            if axis(key) && ports.iter().any(|p| p.id == binding.key.port) {
                keys.insert(key.clone());
            }
        }
        for (port, decoder) in &state.flx {
            for (key, &(status, number)) in learn::defaults(decoder.model()) {
                if axis(key)
                    && !state.controls.contains_key(key)
                    && !state.controls.values().any(|b| {
                        b.key.port == *port && b.key.status == status && b.key.number == number
                    })
                {
                    if decoder.sampler() && key.starts_with("d.") {
                        if key == "d.fader" && !state.controls.contains_key("mix.samplelevel") {
                            keys.insert("mix.samplelevel".to_owned());
                        }
                        if key != "d.pitch" {
                            continue;
                        }
                    }
                    keys.insert(key.clone());
                }
            }
        }
        keys
    }
    pub(crate) fn telemetry(&self, result: &mut Value, board: &Board, local: &LocalControls) {
        let keys = self.targets();
        if keys.is_empty() {
            return;
        }
        let mut values = serde_json::Map::new();
        let pickup = self.pickup.lock();
        let now = Instant::now();
        for (key, p) in &pickup.positions {
            if !keys.contains(key) {
                continue;
            }
            let Some((deck, name)) = key.split_once('.') else {
                continue;
            };
            let side = super::deck_side(deck).unwrap_or(0);
            let target = match name {
                "phones" => result["view"]["phones"]["level"].as_f64(),
                "blend" => result["view"]["phones"]["blend"].as_f64(),
                _ => board_axis(name, side, board).or_else(|| local_axis(name, local)),
            };
            let waiting = pickup.preferences.catch(key)
                && (p.waiting || target.is_some_and(|x| !p.tracks(x, now)));
            values.insert(key.clone(), json!({"value":p.value,"waiting":waiting}));
        }
        drop(pickup);
        result["midi_targets"] = json!(keys);
        result["midi_positions"] = Value::Object(values);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catch_survives_startup_dump_and_honours_overrides_and_engine_pitch() {
        let mut p = Pickup::default();
        let now = Instant::now();
        assert!(p.take("deck", "a.low", 0.1, 0.5, false, now));
        p.preferences.mode = Mode::Catch;
        p.preferences
            .overrides
            .insert("mix.master".into(), Mode::Instant);
        p.begin_dump();
        let at = p.dump.unwrap();
        assert!(!p.take("deck", "a.low", 0.1, 0.5, false, at));
        assert!(!p.take("deck", "a.low", 0.9, 0.5, false, at));
        assert!(p.take("deck", "mix.master", 0.8, 0.1, false, at));
        let after = at + Duration::from_millis(120);
        assert!(!p.take("deck", "a.low", 0.89, 0.5, false, after));
        assert!(p.take("deck", "a.low", 0.4, 0.5, false, after));
        // The first accepted request is still in flight.
        assert!(p.take("deck", "a.low", 0.3, 0.5, false, after));
        assert!(p.take("deck", "a.low", 0.2, 0.4, false, after));
        assert!(!p.take("deck", "a.low", 0.1, 0.8, false, after));
        assert!(!p.take("second", "a.low", 0.9, 0.8, false, after));
        assert!(p.take("deck", "a.pitch", 0.1, 0.5, true, after));
    }

    #[test]
    fn learned_fader_pickup_tracks_deck_eight_independently_of_deck_one() {
        let midi = Midi::new(
            std::env::temp_dir()
                .join(rand::random::<u64>().to_string())
                .join("midi.json"),
        );
        midi.test_ports();
        midi.state.lock().controls.insert(
            "h.fader".into(),
            learn::Binding {
                key: super::super::Key {
                    port: "lab-spare".into(),
                    status: 0xb0,
                    number: 16,
                },
                reverse: false,
            },
        );
        let mut board = Board::default();
        board.decks[0].fader = 0.;
        board.decks[7].fader = 0.5;
        {
            let mut p = midi.pickup.lock();
            p.preferences.mode = Mode::Catch;
            let now = Instant::now();
            assert!(!p.take("lab-spare", "h.fader", 0.3, 0.5, false, now));
            assert!(p.take("lab-spare", "h.fader", 0.5, 0.5, false, now));
        }
        let mut result = json!({});
        midi.telemetry(&mut result, &board, &LocalControls::default());
        assert_eq!(result["midi_positions"]["h.fader"]["waiting"], false);
        board.decks[7].fader = 0.8;
        midi.telemetry(&mut result, &board, &LocalControls::default());
        assert_eq!(result["midi_positions"]["h.fader"]["waiting"], true);
    }

    #[test]
    fn connected_targets_follow_learned_remaps_and_persist_only_preferences() -> Result<()> {
        let root = std::env::temp_dir().join(format!("selecta-pickup-{}", rand::random::<u64>()));
        fs::create_dir(&root)?;
        let path = root.join("midi.json");
        let m = Midi::new(path.clone());
        m.configure_pickup(&json!({"mode":"instant","overrides":{"a.low":"catch"}}))?;
        assert!(
            m.configure_pickup(&json!({"mode":"catch","overrides":{"mix.mastercue":"instant"}}))
                .is_err()
        );
        let next = Midi::new(path);
        assert!(next.pickup.lock().preferences.catch("a.low"));
        assert!(!next.pickup.lock().preferences.catch("a.high"));
        assert!(next.targets().is_empty());
        next.test_ports();
        assert!(next.targets().contains("a.low"));
        next.state.lock().controls.insert(
            "a.high".into(),
            learn::Binding {
                key: super::super::Key {
                    port: "lab-flx".into(),
                    status: 0xb0,
                    number: 15,
                },
                reverse: false,
            },
        );
        assert!(!next.targets().contains("a.low"));
        assert!(next.targets().contains("a.high"));
        let mut six = super::super::Model::Flx6.decoder();
        six.layer(&[0x93, 13, 127]);
        next.state.lock().flx.insert("lab-flx".into(), six);
        let keys = next.targets();
        assert!(keys.contains("mix.samplelevel") && keys.contains("d.pitch"));
        assert!(!keys.contains("d.fader") && !keys.contains("d.trim"));
        fs::remove_file(root.join("midi-pickup.json"))?;
        fs::remove_dir(root)?;
        Ok(())
    }
}
