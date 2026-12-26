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
/// Every DJ in a room hears these. The same rule is in `src/pickup-rules.ts`.
fn shared(key: &str) -> bool {
    matches!(key, "mix.cross" | "mix.master")
        || key.split_once('.').is_some_and(|(_, name)| {
            matches!(name, "fader" | "trim" | "high" | "mid" | "low" | "color")
        })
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
/// How long the board may still show a value the control has left: a room's
/// send interval, round trip and playout. A refused move shows after this.
const LAG: Duration = Duration::from_millis(600);
#[derive(Default)]
struct Position {
    port: String,
    value: f64,
    target: f64,
    waiting: bool,
    // Values the board can still show while accepted moves are on their way,
    // each with the time the control moved past it.
    pending: VecDeque<(Instant, f64)>,
}
impl Position {
    fn tracks(&self, target: f64, now: Instant) -> bool {
        near(self.value, target)
            || self
                .pending
                .iter()
                .any(|&(at, v)| now.duration_since(at) < LAG && near(v, target))
    }
    /// The shown board is behind this control's own moves, not against them.
    fn moving(&mut self, shown: f64, now: Instant) -> bool {
        // Values the board has passed are over. A later return to one is
        // somebody else's move.
        let passed = self.pending.iter().position(|&(_, v)| near(v, shown));
        if let Some(n) = passed.or(near(self.value, shown).then_some(self.pending.len())) {
            self.pending.drain(..n);
        }
        !self.waiting && !self.pending.is_empty() && self.tracks(shown, now)
    }
}
fn near(a: f64, b: f64) -> bool {
    (a - b).abs() <= TOLERANCE
}

#[derive(Default)]
pub(super) struct Pickup {
    pub(super) preferences: Preferences,
    positions: BTreeMap<String, Position>,
    dump: Option<Instant>,
    /// Where the controller's mic switch last said it was.
    pub(super) mic_on: bool,
    // Faders closed by a smart load wait for a physical zero in either mode
    // until the next load, an eject, a screen move or a disconnect.
    zero: BTreeSet<String>,
    /// Other DJs are in the room, so shared controls catch whatever the
    /// setting. A control still on the shared value carries on.
    room: bool,
    /// How long the room has been out of reach in all. Moves stay on their
    /// way through a stall, so their time stands still.
    stalled: Duration,
    /// Set when a controller tool ends over live music: every control catches
    /// once, whatever the setting, and these have.
    joined: Option<BTreeSet<String>>,
    /// Where everything else was left while the controller was out of the mix.
    pub(super) switches: BTreeMap<String, f64>,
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
    fn clock(&self, now: Instant) -> Instant {
        now.checked_sub(self.stalled).unwrap_or(now)
    }
    pub(super) fn begin_dump(&mut self) {
        self.positions.clear();
        self.switches.clear();
        self.dump = Some(Instant::now());
    }
    pub(super) fn dumping(&self, now: Instant) -> bool {
        self.dump
            .is_some_and(|at| now.saturating_duration_since(at) < Duration::from_millis(100))
    }
    /// The controller moved while it was out of the mix.
    pub(super) fn observe(&mut self, port: &str, g: &Gesture) {
        if !axis(&g.target) {
            self.switches.insert(g.target.clone(), g.value);
            return;
        }
        let pos = self.positions.entry(g.target.clone()).or_default();
        if pos.port != port || pos.value != g.value {
            *pos = Position {
                port: port.to_owned(),
                value: g.value,
                // Unknown: the next move may cross any value from here.
                target: f64::NAN,
                waiting: true,
                ..Position::default()
            };
        }
    }
    pub(super) fn forget(&mut self, key: &str) {
        self.positions.remove(key);
    }
    pub(super) fn lost(&mut self, ports: &[String]) {
        self.positions.retain(|_, p| !ports.contains(&p.port));
    }
    /// The controller is back. Over live music nothing it did meanwhile may
    /// jump, and true means something waits. In silence the setting applies.
    pub(super) fn rejoin(&mut self, live: bool) -> bool {
        self.joined = live.then(BTreeSet::new);
        let positions = &self.positions;
        self.zero
            .retain(|k| positions.get(k).is_none_or(|p| p.value > TOLERANCE));
        live && positions.values().any(|p| p.waiting)
    }
    fn catches(&self, key: &str) -> bool {
        self.preferences.catch(key) || (self.room && shared(key)) || self.unjoined(key)
    }
    fn unjoined(&self, key: &str) -> bool {
        self.joined.as_ref().is_some_and(|j| !j.contains(key))
    }
    /// Long enough for the whole answer. A switch flipped by hand this soon
    /// after connecting waits for the next flip.
    pub(super) fn reporting(&self, at: Instant) -> bool {
        self.dump
            .is_some_and(|then| at.saturating_duration_since(then) < Duration::from_secs(1))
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
        if self.zero.contains(key) {
            let waiting = value > TOLERANCE;
            if !waiting {
                self.zero.remove(key);
            }
            self.positions.insert(
                key.to_owned(),
                Position {
                    port: port.to_owned(),
                    value,
                    target: value,
                    waiting,
                    ..Position::default()
                },
            );
            return !waiting;
        }
        let catch = self.catches(key);
        let dump = self.dumping(now);
        let now = self.clock(now);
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
        let same = pos.target.is_nan() || (target - pos.target).abs() < 1e-6;
        let acquired = !pos.waiting && pos.tracks(target, now);
        let near = (value - target).abs() <= TOLERANCE;
        let crossed = (pos.value - target) * (value - target) <= 0.;
        // An initial report and a burst of power-on positions are observations,
        // never a sweep. A software edit cannot cross a stationary knob either.
        let caught = value != pos.value
            && (near || (same && (crossed || (pos.value - target).abs() <= TOLERANCE)));
        // The engine already owns pitch takeover after Sync releases.
        let take = !catch || (!dump && (held || (!first && (acquired || caught))));
        pos.pending
            .retain(|&(at, _)| take && now.duration_since(at) < LAG);
        if take {
            // The board's own value counts only where a move starts away from
            // it. Later ones it did not get from here are somebody else's.
            let left = if acquired || !pos.pending.is_empty() {
                pos.value
            } else {
                target
            };
            pos.pending.push_back((now, left));
        }
        pos.target = target;
        pos.value = value;
        pos.waiting = !take && !near;
        if take && let Some(joined) = &mut self.joined {
            joined.insert(key.to_owned());
        }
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
            room,
            ..
        } = &mut *state;
        for (key, p) in positions {
            // The room's rule holds whatever the setting says.
            if *room && shared(key) {
                continue;
            }
            if previous.catch(key) != preferences.catch(key) {
                p.pending.clear();
                p.waiting = true;
            }
        }
        Ok(())
    }
    pub(crate) fn follow_room(&self, room: &selecta_room::Status) {
        let mut p = self.pickup.lock();
        p.room = room.with_djs();
        p.stalled = room.stalled();
    }
    pub(crate) fn clear_positions(&self) {
        let mut p = self.pickup.lock();
        p.positions.clear();
        p.zero.clear();
    }
    pub(crate) fn catch_at_zero(&self, side: usize, on: bool) {
        let key = format!("{}.fader", char::from(b'a' + side as u8));
        let mut p = self.pickup.lock();
        // A fader already resting at zero is caught.
        let down = p.positions.get(&key).is_some_and(|x| x.value <= TOLERANCE);
        if on && !down {
            p.zero.insert(key);
        } else {
            p.zero.remove(&key);
        }
    }
    pub(crate) fn take_axis(&self, port: &str, g: &Gesture, target: f64, held: bool) -> bool {
        self.pickup
            .lock()
            .take(port, &g.target, g.value, target, held, Instant::now())
    }
    /// Fader Start follows the fader. One still waiting for its place on screen
    /// starts and cues nothing.
    pub(crate) fn fader_waits(&self, side: usize, board: &Board) -> bool {
        // The FLX4 sends the same message for its crossfader.
        let cross = self.model() == Some(super::Model::Flx4);
        let p = self.pickup.lock();
        let now = p.clock(Instant::now());
        let waits = |key: &str, shown: f64| {
            p.zero.contains(key)
                || p.catches(key)
                    && p.positions
                        .get(key)
                        .map_or(p.unjoined(key), |x| x.waiting || !x.tracks(shown, now))
        };
        let fader = format!("{}.fader", char::from(b'a' + side as u8));
        waits(&fader, f64::from(board.decks[side].fader))
            || cross && waits("mix.cross", (f64::from(board.cross) + 1.) / 2.)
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
        let mut pickup = self.pickup.lock();
        let now = pickup.clock(Instant::now());
        let Pickup {
            preferences,
            positions,
            zero,
            room,
            joined,
            ..
        } = &mut *pickup;
        for (key, p) in positions {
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
            let waiting = zero.contains(key)
                || ((preferences.catch(key)
                    || (*room && shared(key))
                    || joined.as_ref().is_some_and(|j| !j.contains(key)))
                    && (p.waiting || target.is_some_and(|x| !p.tracks(x, now))));
            let moving = !waiting && target.is_some_and(|x| p.moving(x, now));
            values.insert(
                key.clone(),
                json!({"value":p.value,"waiting":waiting,"moving":moving}),
            );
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
    fn a_room_with_other_djs_catches_every_shared_control() {
        let at = Instant::now();
        let take = |p: &mut Pickup, key: &str, value: f64, target: f64| {
            p.take("deck", key, value, target, false, at)
        };
        for key in [
            "mix.cross",
            "mix.master",
            "a.fader",
            "h.trim",
            "a.high",
            "a.mid",
            "a.low",
            "a.color",
        ] {
            let mut p = Pickup::default();
            // Even a control the DJ set to Instant by name.
            p.preferences.overrides.insert(key.into(), Mode::Instant);
            take(&mut p, key, 0.02, 0.02);
            p.room = true;
            // The room is at 0.83 and the guest's control near zero.
            assert!(!take(&mut p, key, 0.03, 0.83), "{key}");
            assert!(!take(&mut p, key, 0.5, 0.83), "{key}");
            assert!(p.positions[key].waiting, "{key}");
            assert!(take(&mut p, key, 0.84, 0.83), "{key}");
            assert!(take(&mut p, key, 0.3, 0.83), "{key}");
            // Alone again: the DJ's own setting.
            p.room = false;
            assert!(take(&mut p, key, 0.1, 0.9), "{key}");
        }
        // Only this DJ hears these.
        let mut p = Pickup {
            room: true,
            ..Pickup::default()
        };
        for key in ["mix.phones", "mix.blend", "mix.booth", "mix.miclevel"] {
            assert!(take(&mut p, key, 0.1, 0.9), "{key}");
        }
    }

    #[test]
    fn a_dj_joining_mid_sweep_does_not_drop_the_control() {
        let mut p = Pickup::default();
        let start = Instant::now();
        for ms in 0..400_u64 {
            p.room = ms >= 200;
            let board = ms.saturating_sub(60) as f64 / 500.;
            let now = start + Duration::from_millis(ms);
            let x = ms as f64 / 500.;
            assert!(p.take("deck", "mix.cross", x, board, false, now), "{ms}");
        }
    }

    /// A 1 kHz sweep there and back against a board that applies the newest
    /// accepted move every 30 ms, `lag` ms late. Returns (dropped, red marks).
    fn sweep(mode: Mode, lag: u64) -> (usize, usize) {
        let there_and_back = |ms: u64| {
            if ms > 1000 {
                (ms - 1000) as f64 / 600.
            } else {
                1. - (ms as f64 / 500. - 1.).abs()
            }
        };
        stalled_sweep(mode, lag, 0, 1500, there_and_back)
    }
    /// The same with a link that stalls for `stall` ms, 300 ms in. Everything
    /// it held up lands when it is back.
    fn stalled_sweep(
        mode: Mode,
        lag: u64,
        stall: u64,
        end: u64,
        path: impl Fn(u64) -> f64,
    ) -> (usize, usize) {
        let back = 300 + stall;
        let mut p = Pickup::default();
        p.preferences.mode = mode;
        let start = Instant::now();
        let (mut sent, mut board) = (VecDeque::new(), 0.);
        let (mut dropped, mut red) = (0, 0);
        p.take("deck", "a.fader", 0., board, false, start);
        for ms in 1..=end.max(back) + lag + 40 {
            let now = start + Duration::from_millis(ms);
            // As the room counts it, from 100 ms of silence.
            let silent = ms.min(back).saturating_sub(300);
            p.stalled = Duration::from_millis(if silent < 100 { 0 } else { silent });
            let open = !(300..back).contains(&ms);
            while open && sent.front().is_some_and(|(at, _)| *at <= ms) {
                board = sent.pop_front().unwrap().1;
            }
            let value = path(ms.min(end));
            if ms <= end {
                if p.take("deck", "a.fader", value, board, false, now) {
                    let at = ms.div_ceil(30) * 30 + lag;
                    sent.retain(|x: &(u64, f64)| x.0 != at);
                    sent.push_back((at, value));
                } else {
                    dropped += 1;
                }
            }
            let now = p.clock(now);
            let pos = p.positions.get_mut("a.fader").unwrap();
            red += usize::from(!pos.moving(board, now) && (value - board).abs() >= TOLERANCE);
        }
        assert!((board - path(end)).abs() < 1e-9 || dropped > 0);
        (dropped, red)
    }

    #[test]
    fn a_lagging_board_is_neither_a_disagreement_nor_a_dropped_move() {
        // Alone, on a local network, over the internet and across the world.
        for lag in [5, 60, 330, 500] {
            for mode in [Mode::Instant, Mode::Catch] {
                let name = if mode == Mode::Catch {
                    "catch"
                } else {
                    "instant"
                };
                assert_eq!(sweep(mode, lag), (0, 0), "{name} {lag} ms (dropped, red)");
            }
        }
    }

    // Guests ride out stalls of up to three seconds, and shared controls
    // always catch in a room. The rest of a fade must not be thrown away.
    #[test]
    fn a_fade_through_a_stalled_link_arrives_whole() {
        for lag in [5, 80, 330] {
            for stall in [90, 300, 700, 1000, 2000, 2900] {
                let got = stalled_sweep(Mode::Catch, lag, stall, 2000, |ms| ms as f64 / 2000.);
                assert_eq!(got, (0, 0), "{stall} ms, {lag} ms late (dropped, red)");
            }
        }
    }

    #[test]
    fn a_real_disagreement_shows_during_and_after_a_sweep() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let sweep = |p: &mut Pickup, from: u64, to: u64, board: &dyn Fn(f64) -> f64| {
            for ms in from..to {
                let x = ms as f64 / 1000.;
                p.take("deck", "a.fader", x, board(x), false, at(ms));
            }
        };
        let red = |p: &mut Pickup, board: f64, ms: u64| {
            let pos = p.positions.get_mut("a.fader").unwrap();
            !pos.moving(board, at(ms)) && (pos.value - board).abs() >= TOLERANCE
        };
        for mode in [Mode::Instant, Mode::Catch] {
            let new = || {
                let mut p = Pickup::default();
                p.preferences.mode = mode;
                p
            };
            // Another DJ or the mouse, off the path: at once, mid-sweep too.
            let mut p = new();
            sweep(&mut p, 0, 400, &|x| x);
            assert!(red(&mut p, 0.9, 400));
            // Back onto the path once the sweep has landed: at once.
            assert!(!red(&mut p, 0.399, 401));
            assert!(red(&mut p, 0.2, 402));
            // Every move refused: shown while the control still moves.
            let mut p = new();
            sweep(&mut p, 0, 300, &|_| 0.);
            assert!(!red(&mut p, 0., 300));
            sweep(&mut p, 300, 800, &|_| 0.);
            assert!(red(&mut p, 0., 800));
            // The last move dropped after the others landed: shown at rest.
            let mut p = new();
            sweep(&mut p, 0, 400, &|x| x);
            assert!(!red(&mut p, 0.35, 420));
            assert!(red(&mut p, 0.35, 1100));
            // Another DJ keeps riding the control and every move is refused:
            // shown all along, not hidden by a board that never rests.
            let mut p = new();
            let ride = |ms: u64| 0.9 - (ms / 30) as f64 * 0.02;
            for ms in 0..900 {
                let x = 0.2 + (ms % 100) as f64 / 1000.;
                p.take("deck", "a.fader", x, ride(ms), false, at(ms));
                assert!(ms < 60 || red(&mut p, ride(ms), ms), "hidden at {ms} ms");
            }
            // A new connection reports a position and sends nothing in Catch.
            let mut p = new();
            p.dump = Some(start);
            p.take("deck", "a.fader", 0.9, 0.1, false, start);
            assert_eq!(red(&mut p, 0.1, 1), mode == Mode::Catch);
            assert!(red(&mut p, 0.1, 700));
        }
    }

    #[test]
    fn a_layer_load_or_zero_wait_shows_right_after_a_sweep() {
        let midi = Midi::new(
            std::env::temp_dir()
                .join(rand::random::<u64>().to_string())
                .join("midi.json"),
        );
        midi.test_ports();
        let mut six = super::super::Model::Flx6.decoder();
        six.layer(&[0x93, 13, 0]);
        midi.state.lock().flx.insert("lab-flx".into(), six);
        let mut board = Board::default();
        board.decks[2].fader = 0.8;
        let send = |key: &str, value: f64, target: f64| {
            let now = Instant::now();
            let mut p = midi.pickup.lock();
            p.take("lab-flx", key, value, target, false, now)
        };
        // (waiting, moving) as the screen reads them.
        let shown = |key: &str, board: &Board| {
            let mut r = json!({});
            midi.telemetry(&mut r, board, &LocalControls::default());
            let p = &r["midi_positions"][key];
            (p["waiting"] == true, p["moving"] == true)
        };
        midi.pickup.lock().preferences.mode = Mode::Catch;
        for i in 0..=50 {
            send("a.fader", 1. - f64::from(i) / 100., 1.);
        }
        assert_eq!(shown("a.fader", &board), (false, true));
        // The same physical fader on the other layer has to catch deck C.
        assert!(!send("c.fader", 0.5, 0.8));
        assert_eq!(shown("c.fader", &board), (true, false));
        // A load or another DJ leaves the deck off the swept path.
        board.decks[0].fader = 0.2;
        assert_eq!(shown("a.fader", &board), (true, false));
        // A smart load waits for zero in either mode, whatever is in flight.
        midi.pickup.lock().preferences.mode = Mode::Instant;
        board.decks[0].fader = 0.7;
        assert_eq!(shown("a.fader", &board), (false, true));
        midi.catch_at_zero(0, true);
        assert_eq!(shown("a.fader", &board), (true, false));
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
