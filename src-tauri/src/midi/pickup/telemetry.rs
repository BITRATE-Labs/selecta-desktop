//! Only connected, active axes have a position on the desk.
use super::*;
use crate::midi::{Mapping, deck_side};

/// MIDI Learn can replace a factory binding by its target or its physical address.
fn available(state: &Mapping, port: &str, key: &str, status: u8, number: u8) -> bool {
    axis(key)
        && !state.overridden(key)
        && !state
            .controls
            .values()
            .any(|b| b.key.port == port && b.key.status == status && b.key.number == number)
}

/// The sampler borrows channel four's fader and leaves the pitch control alone.
fn routed<'a>(state: &Mapping, key: &'a str, sampler: bool) -> Option<&'a str> {
    if !sampler || !key.starts_with("d.") || key == "d.pitch" {
        return Some(key);
    }
    (key == "d.fader" && !state.controls.contains_key("mix.samplelevel"))
        .then_some("mix.samplelevel")
}

impl Position {
    fn reading(&mut self, target: Option<f64>, now: Instant, zero: bool, catch: bool) -> Value {
        let waiting =
            zero || (catch && (self.waiting || target.is_some_and(|x| !self.tracks(x, now))));
        let moving = !waiting && target.is_some_and(|x| self.moving(x, now));
        // Report the actual rule, including temporary handoffs and room
        // overrides. A caught control can be lined up without being Instant.
        let pickup = if zero {
            "zero"
        } else if catch {
            "catch"
        } else {
            "instant"
        };
        json!({"value":self.value,"waiting":waiting,"moving":moving,"pickup":pickup})
    }
}

impl Midi {
    pub(crate) fn has_channel_fader(&self, side: usize) -> bool {
        let deck = char::from(b'a' + side as u8);
        !self.aside() && self.targets().contains(&format!("{deck}.fader"))
    }

    pub(super) fn targets(&self) -> BTreeSet<String> {
        let ports = self.ports.lock().clone();
        let state = self.state.lock();
        let mut keys = BTreeSet::new();
        for (key, binding) in &state.controls {
            if axis(key) && ports.iter().any(|p| p.id == binding.key.port) {
                keys.insert(state.routing.target(key, false));
            }
        }
        for (port, decoder) in &state.flx {
            for (key, &(status, number)) in learn::defaults(decoder.model()) {
                if available(&state, port, key, status, number)
                    && let Some(target) = routed(&state, key, decoder.sampler())
                {
                    keys.insert(state.routing.target(target, true));
                }
            }
        }
        keys
    }
    pub(crate) fn telemetry(&self, result: &mut Value, board: &Board, local: &LocalControls) {
        {
            let state = self.state.lock();
            if !state.flx.is_empty()
                || state
                    .controls
                    .keys()
                    .any(|k| k.starts_with("left.") || k.starts_with("right."))
            {
                result["midi_sides"] = json!(state.routing.selected());
                result["midi_layout"] = json!(state.routing.layout);
                result["midi_channels"] = json!(
                    state
                        .routing
                        .channels(state.flx.values().next().map(|d| d.model()))
                );
            }
        }
        let keys = self.targets();
        if keys.is_empty() {
            return;
        }
        let mut pickup = self.pickup.lock();
        let now = pickup.clock(Instant::now());
        let values = pickup.readings(&keys, result, board, local, now);
        drop(pickup);
        result["midi_targets"] = json!(keys);
        result["midi_positions"] = Value::Object(values);
    }
}

impl Pickup {
    fn readings(
        &mut self,
        keys: &BTreeSet<String>,
        result: &Value,
        board: &Board,
        local: &LocalControls,
        now: Instant,
    ) -> serde_json::Map<String, Value> {
        let mut values = serde_json::Map::new();
        let Pickup {
            preferences,
            positions,
            zero,
            room,
            joined,
            reassigned,
            ..
        } = self;
        for (key, p) in positions {
            if !keys.contains(key) {
                continue;
            }
            let Some((deck, name)) = key.split_once('.') else {
                continue;
            };
            let side = deck_side(deck).unwrap_or(0);
            let target = match name {
                "phones" => result["view"]["phones"]["level"].as_f64(),
                "blend" => result["view"]["phones"]["blend"].as_f64(),
                _ => board_axis(name, side, board).or_else(|| local_axis(name, local)),
            };
            let catch = preferences.catch(key)
                || reassigned.contains(key)
                || (name == "pitch" && board.decks[side].held_bpm.is_some())
                || (*room && shared(key))
                || joined.as_ref().is_some_and(|j| !j.contains(key));
            values.insert(
                key.clone(),
                p.reading(target, now, zero.contains(key), catch),
            );
        }
        values
    }
}
