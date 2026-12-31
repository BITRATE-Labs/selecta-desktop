//! Audition MIDI messages in isolation. A wire is identified by its input, channel,
//! message family and control number. Only a reviewed assignment can reach disk.
use super::{Desk, Key, Mapping, Midi, Model, flx10};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    sync::{
        OnceLock,
        atomic::{AtomicU32, Ordering},
    },
    time::Instant,
};

pub(super) mod pads;

fn deck_selector(model: Model, key: &Key) -> bool {
    let address = (key.status, key.number);
    if let Model::Denon(kind) = model {
        kind.selector(key.status, key.number)
    } else if let Model::Kontrol(kind) = model {
        kind.selector(key.status, key.number)
    } else if let Model::Numark(kind) = model {
        kind.selector(key.status, key.number)
    } else if model == Model::XdjAz {
        matches!(address, (0x90..=0x93, 21) | (0xb0..=0xb3, 100))
    } else {
        model.decks() == 4 && matches!(address, (0x90..=0x93, 60) | (0x92 | 0x93, 114))
    }
}

type Controls = BTreeMap<String, Binding>;
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Binding {
    #[serde(flatten)]
    pub key: Key,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reverse: bool,
    /// This assignment was made or kept with this profile already installed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) profile: Option<Model>,
}

/// Every action of `deck`, `mix` or `visuals`, and how it is played.
pub(crate) fn actions(group: &str) -> Option<&'static serde_json::Map<String, Value>> {
    static ACTIONS: OnceLock<Value> = OnceLock::new();
    let list = ACTIONS.get_or_init(|| {
        serde_json::from_str(include_str!("../../../src/midi-actions.json")).expect("MIDI actions")
    });
    list.get(group)?.as_object()
}
pub(crate) fn shape(target: &str) -> Option<&'static str> {
    let (base, _) = pads::split(target)?;
    let (side, action) = base.split_once('.')?;
    let group = match side {
        "mix" => "mix",
        "visuals" => "visuals",
        "left" | "right" => "deck",
        _ if super::deck_side(side).is_some_and(|i| i < 4 || action != "dual") => "deck",
        _ => return None,
    };
    actions(group)?.get(action)?.as_str()
}
pub(super) fn alias(target: &str) -> Option<String> {
    let (deck, action) = target.split_once('.')?;
    let (other, id) = if let Some(id) = action.strip_prefix("padhold") {
        ("pad", id)
    } else {
        ("padhold", action.strip_prefix("pad")?)
    };
    Some(format!("{deck}.{other}{id}"))
}
pub(super) fn matches_action(a: &str, b: &str) -> bool {
    a == b || alias(a).is_some_and(|v| v == b)
}
pub(super) fn ticket() -> u32 {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}
#[derive(Clone, Debug, Serialize)]
struct Candidate {
    key: Key,
    target: String,
    fine: bool,
    value: f64,
    conflict: Option<String>,
    factory: bool,
}
#[derive(Clone, Debug, Serialize)]
pub struct Session {
    ticket: u32,
    target: String,
    source: String,
    candidate: Option<Candidate>,
    notice: &'static str,
    listening: bool,
}
impl Session {
    fn listens_to(&self, port: &str) -> bool {
        self.listening && (self.source.is_empty() || self.source == port)
    }

    fn new(target: &str, source: &str) -> Self {
        Self {
            ticket: ticket(),
            target: target.into(),
            source: source.into(),
            candidate: None,
            notice: "",
            listening: !target.is_empty(),
        }
    }
    fn selected(&self, action: &str) -> &str {
        if action == "assign"
            && let Some(c) = &self.candidate
        {
            return &c.target;
        }
        &self.target
    }
    pub(super) fn interrupted(&mut self) {
        self.ticket = ticket();
        self.candidate = None;
        self.listening = false;
        self.notice = "The MIDI connection changed. Select a control to listen again.";
    }
    fn accepts(&mut self, key: &Key, wire: &flx10::Wire, old: bool) -> bool {
        if let Some(c) = self.candidate.as_mut() {
            if c.key == *key {
                c.value = wire.amount;
            }
            return false;
        }
        let axis = shape(&self.target) == Some("axis");
        match key.status & 0xf0 {
            0x90 if wire.raw == 0 || old => return false,
            0x90 if axis => {
                self.notice = "That was a button. Move a knob, fader or pitch wheel.";
                return false;
            }
            0xe0 if !axis => {
                self.notice = "That was a pitch wheel. Press a button or pad.";
                return false;
            }
            0xb0 if !axis && wire.amount == 0. => return false,
            _ => (),
        }
        true
    }

    #[cfg(test)]
    pub(in crate::midi) fn fixture(target: &str, source: &str) -> Self {
        Self::new(target, source)
    }
}

// Build the reference labels from the same decoder that runs the hardware.
// Use one primary address per action. Pads can have extra addresses by bank.
pub(super) fn defaults(model: Model) -> &'static BTreeMap<String, (u8, u8)> {
    type Controls = OnceLock<BTreeMap<String, (u8, u8)>>;
    static FOUR: Controls = OnceLock::new();
    static SIX: Controls = OnceLock::new();
    static TEN: Controls = OnceLock::new();
    static TWO: Controls = OnceLock::new();
    static GRV6: Controls = OnceLock::new();
    static DDJ400: Controls = OnceLock::new();
    static DDJ1000: Controls = OnceLock::new();
    static XDJAZ: Controls = OnceLock::new();
    static DENON: [Controls; 7] = [const { OnceLock::new() }; 7];
    static KONTROL: [Controls; 2] = [const { OnceLock::new() }; 2];
    static NUMARK: [Controls; 8] = [const { OnceLock::new() }; 8];
    let cache = match model {
        Model::Flx4 => &FOUR,
        Model::Flx6 => &SIX,
        Model::Flx10 => &TEN,
        Model::Flx2 => &TWO,
        Model::Grv6 => &GRV6,
        Model::Ddj400 => &DDJ400,
        Model::Ddj1000 => &DDJ1000,
        Model::XdjAz => &XDJAZ,
        Model::Denon(kind) => &DENON[kind as usize],
        Model::Kontrol(kind) => &KONTROL[kind as usize],
        Model::Numark(kind) => &NUMARK[kind as usize],
    };
    cache.get_or_init(|| {
        let mut map = BTreeMap::new();
        for status in (0x90..=0x9f).chain(0xb0..=0xbf).chain(0xe0..=0xe3) {
            for number in 0..128 {
                let key = Key {
                    port: String::new(),
                    status,
                    number,
                };
                if let Some(g) = model.native(&key, &flx10::Wire::plain(number, 127)) {
                    if Mapping::is_pad(&g.target)
                        && let Some(bank) = g.bank
                    {
                        map.entry(pads::qualified(&g.target, bank))
                            .or_insert((status, number));
                    }
                    map.entry(g.target).or_insert((status, number));
                }
            }
        }
        map
    })
}
impl Mapping {
    pub(super) fn observe(&mut self, key: &Key, wire: &flx10::Wire, old: bool) {
        let Some(m) = self.learn.as_mut() else { return };
        if !m.listens_to(&key.port) {
            return;
        }
        if self
            .flx
            .get(&key.port)
            .is_some_and(|d| deck_selector(d.model(), key))
        {
            m.notice =
                "Deck Select follows the order in Deck assignments. Choose another button here.";
            return;
        }
        let (base, _) = pads::split(&m.target).expect("validated control");
        let pad = Self::is_pad(base);
        let native = self.flx.get(&key.port).and_then(|d| d.native(key, wire));
        // Some mixer buttons use CC instead of notes and only decode on
        // press. Check the address on release too, before learning a level.
        if m.candidate.is_none()
            && key.status & 0xf0 == 0xb0
            && shape(&m.target) == Some("axis")
            && self
                .flx
                .get(&key.port)
                .and_then(|d| d.native(key, &flx10::Wire::plain(key.number, 127)))
                .is_some_and(|g| !super::pickup::axis(&g.target))
        {
            m.notice = "Move a knob or fader to set this level.";
            return;
        }
        // A DJ may switch modes after arming Learn. Wait for the actual pad.
        if pad
            && m.candidate.is_none()
            && native.as_ref().is_some_and(|g| {
                g.target.split_once('.').is_some_and(|(_, action)| {
                    action.starts_with("bank") || matches!(action, "page" | "pageflip")
                })
            })
        {
            m.notice = "Press a pad in the selected mode.";
            return;
        }
        if !m.accepts(key, wire, old) {
            return;
        }
        let (base, explicit) = pads::split(&m.target).expect("validated control");
        let detected = native
            .as_ref()
            .filter(|g| Self::is_pad(&g.target))
            .and_then(|g| g.bank);
        let target = match (pad, explicit.or(detected)) {
            (true, Some(bank)) => pads::qualified(base, bank),
            _ => m.target.clone(),
        };
        let existing = self.controls.iter().find(|(_, b)| b.key == *key);
        let factory = existing.is_none() && self.flx.contains_key(&key.port);
        let conflict = existing
            .map(|(name, b)| self.stored_target(name, b))
            .or_else(|| {
                let physical = native?;
                let routed = self.routing.target(&physical.target, true);
                let routed = detected
                    .map(|bank| pads::qualified(&routed, bank))
                    .unwrap_or(routed);
                if self.controls.iter().any(|(k, b)| {
                    matches_action(
                        &self.routing.target(&self.stored_target(k, b), false),
                        &routed,
                    )
                }) {
                    return None;
                }
                Some(routed)
            })
            .filter(|other| {
                !matches_action(other, &target)
                    && !(factory && matches_action(other, &self.routing.target(&target, false)))
            });
        let m = self.learn.as_mut().expect("learning");
        m.notice = "";
        m.candidate = Some(Candidate {
            key: key.clone(),
            target,
            value: wire.amount,
            fine: wire.fine,
            conflict,
            factory,
        });
    }
    fn proposed(&self, action: &str, reverse: bool, replace: bool) -> Result<Controls> {
        let m = self.learn.as_ref().context("Open MIDI Learn first")?;
        let target = m.selected(action);
        let kind = shape(target).context("Choose a control")?;
        let mut next = self.controls.clone();
        let existing = next
            .iter()
            .find(|(k, b)| matches_action(&self.stored_target(k, b), target))
            .map(|(k, _)| k.clone());
        if action == "remove" {
            next.remove(&existing.context("This control has no custom binding")?);
            return Ok(next);
        }
        ensure!(
            !reverse || kind == "axis",
            "Only continuous inputs have a direction"
        );
        if action == "edit" {
            next.get_mut(&existing.context("Assign an input first")?)
                .unwrap()
                .reverse = reverse;
            return Ok(next);
        }
        ensure!(action == "assign", "Unknown binding change");
        let c = m
            .candidate
            .as_ref()
            .context("Move or press a control first")?;
        ensure!(
            c.conflict.is_none() || replace,
            "Review the existing action before moving this input"
        );
        if let Some(current) = existing {
            next.remove(&current);
        }
        next.retain(|_, b| b.key != c.key);
        next.insert(
            target.to_owned(),
            Binding {
                key: c.key.clone(),
                reverse,
                profile: self.flx.get(&c.key.port).map(|d| d.model()),
            },
        );
        Ok(next)
    }
    #[cfg(test)]
    pub(super) fn accept_fixture(&mut self) {
        self.controls = self.proposed("assign", false, false).unwrap();
        self.learn = None;
    }
}
impl Midi {
    pub fn focus(&self) -> Value {
        let m = self.state.lock();
        let chosen = m
            .learn
            .as_ref()
            .filter(|s| s.listening)
            .map(|s| (&s.target, &s.source));
        json!(chosen)
    }
    fn binding_state(&self, detail: bool) -> Value {
        let ports = self.ports.lock().clone();
        let state = self.state.lock();
        let mut result = json!({"session":state.learn, "ports":ports});
        if detail {
            result["bindings"] = json!(
                state
                    .controls
                    .iter()
                    .map(|(name, b)| (state.stored_target(name, b), b))
                    .collect::<BTreeMap<_, _>>()
            );
            result["flx"] = json!(state.flx.keys().collect::<Vec<_>>());
            let model = state.flx.values().next().map(|d| d.model());
            result["model"] = json!(model);
            result["factory"] = json!(
                model
                    .map(|m| defaults(m)
                        .iter()
                        .map(|(k, v)| (state.routing.target(k, true), v))
                        .collect::<BTreeMap<_, _>>())
                    .unwrap_or_default()
            );
            result["selected"] = json!(state.routing.selected());
            result["layout"] = json!(state.routing.layout);
        }
        result
    }
    pub fn binding(&self, desk: &Desk, v: &Value) -> Result<Value> {
        let action = v["action"].as_str().unwrap_or("status");
        *self.asked.lock() = Instant::now();
        if action == "status" {
            return Ok(self.binding_state(false));
        }
        if action == "inspect" {
            return Ok(self.binding_state(true));
        }
        if matches!(action, "keep_profile" | "use_profile") {
            return self.choose_profile(desk, v);
        }
        let mut serial = self.serial.lock();
        if action == "open" {
            ensure!(
                !self.measuring() && !self.checking(),
                "Finish the current controller check first"
            );
            self.set_aside(desk);
            self.state.lock().learn = Some(Session::new("", ""));
        } else if action == "close" {
            if self.state.lock().learn.is_some() {
                self.give_back(desk);
            }
        } else {
            let previous = self
                .state
                .lock()
                .learn
                .clone()
                .context("Open MIDI Learn first")?;
            ensure!(
                v["ticket"].as_u64() == Some(u64::from(previous.ticket)),
                "The selection changed. Check the highlighted control."
            );
            let port = v["port"].as_str().unwrap_or("");
            let connected = |id: &str| self.ports.lock().iter().any(|p| p.id == id);
            match action {
                "select" | "point" => {
                    let target = v["target"].as_str().unwrap_or("");
                    let port = if action == "point" {
                        ensure!(!target.is_empty(), "Choose a MIDI target");
                        ensure!(
                            previous.candidate.is_none(),
                            "Finish the pending binding first"
                        );
                        &previous.source
                    } else {
                        port
                    };
                    ensure!(
                        target.is_empty() || shape(target).is_some(),
                        "Unknown MIDI control"
                    );
                    ensure!(
                        port.is_empty() || connected(port),
                        "Choose a connected input"
                    );
                    let mut session = Session::new(target, port);
                    if v["listen"] == false {
                        session.listening = false;
                    }
                    let mut m = self.state.lock();
                    // A tap on another control also invalidates half a 14-bit message.
                    for decoder in m.flx.values_mut() {
                        decoder.reset();
                    }
                    m.learn = Some(session);
                }
                "assign" | "edit" | "remove" => {
                    if action == "assign" {
                        let key = &previous
                            .candidate
                            .as_ref()
                            .context("Move a control first")?
                            .key;
                        ensure!(
                            connected(&key.port),
                            "Controller disconnected. Choose the input again."
                        );
                    }
                    let next = self.state.lock().proposed(
                        action,
                        v["reverse"] == true,
                        v["replace"] == true,
                    )?;
                    let temp = self.path.with_extension("tmp");
                    fs::write(&temp, serde_json::to_vec_pretty(&next)?)?;
                    fs::rename(temp, &self.path)?;
                    let mut selected = Session::new(previous.selected(action), &previous.source);
                    selected.listening = false;
                    let mut m = self.state.lock();
                    // Another knob or fader has this control now.
                    let mut pickup = self.pickup.lock();
                    for (target, binding) in m.controls.iter().chain(&next) {
                        if m.controls.get(target) != next.get(target) {
                            pickup.forget(&m.routing.target(target, false));
                            let wire = flx10::Wire::plain(binding.key.number, 127);
                            let native = m.flx.get(&binding.key.port);
                            if let Some(g) = native.and_then(|d| d.native(&binding.key, &wire)) {
                                pickup.forget(&m.routing.target(&g.target, true));
                            }
                        }
                    }
                    drop(pickup);
                    m.controls = next;
                    m.check_profile(&self.path);
                    m.learn = Some(selected);
                }
                _ => bail!("Unknown MIDI Learn action"),
            }
        }
        *serial = Instant::now();
        drop(serial);
        Ok(self.binding_state(action != "point"))
    }
}
#[cfg(test)]
mod tests;
