//! Local controller profiles. Only the deck order is saved. A port identity
//! is used to reject edits left open across a device change.
use super::{
    Desk, Gesture, Mapping, Midi, Model, deck_side,
    routing::{Handoff, Layout, Routing},
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::Path, time::Instant};

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct Device {
    model: Model,
    port: String,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    device: Option<Device>,
    layout: Layout,
}

fn profiles(path: &Path) -> Result<Vec<Saved>> {
    match fs::read(path.with_file_name("controller-decks.json")) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.into()),
    }
}

impl Mapping {
    fn device(&self) -> Option<Device> {
        self.flx.iter().next().map(|(port, d)| Device {
            model: d.model(),
            port: port.clone(),
        })
    }
    fn assignment_device(&self, v: &Value) -> Result<Option<Device>> {
        let device = self.device();
        if v.get("device").is_some() || matches!(v["action"].as_str(), Some("assign" | "reset")) {
            ensure!(
                v.get("device") == Some(&json!(device)),
                "The controller changed. Reopen deck assignments."
            );
        }
        Ok(device)
    }

    pub(super) fn controller(&self) -> Value {
        json!(self.device())
    }
    pub(super) fn restore(&mut self, path: &Path) {
        let device = self.device();
        let layout = profiles(path)
            .unwrap_or_default()
            .into_iter()
            .find(|p| p.device == device && p.layout.validate().is_ok())
            .map(|p| p.layout)
            .unwrap_or_else(|| Layout::factory(device.map(|d| d.model)));
        self.routing = Routing::new(layout);
        self.check_profile(path);
    }
    fn store(&self, path: &Path, layout: &Layout) -> Result<()> {
        let device = self.device();
        let mut saved = profiles(path).context("Could not read controller deck assignments")?;
        saved.retain(|p| p.device != device);
        if *layout != Layout::factory(device.as_ref().map(|d| d.model)) {
            saved.push(Saved {
                device,
                layout: layout.clone(),
            });
        }
        let path = path.with_file_name("controller-decks.json");
        let temp = path.with_extension("tmp");
        fs::write(&temp, serde_json::to_vec_pretty(&saved)?)?;
        fs::rename(temp, path)?;
        Ok(())
    }
    /// Ignore the second half of an old hold or high resolution message.
    /// Other hands can keep playing the opposite side.
    fn handoff(&mut self, next: Routing, h: &mut Handoff) -> u8 {
        let channels = self.flx.values().next().map_or(2, |d| d.model().decks());
        h.strips(&self.routing, &next, channels);
        if h.release != 0 {
            let mut held = vec![];
            for k in &self.down {
                if let Some(target) = self.target(k)
                    && let Some((side, name)) = target.split_once('.')
                    && !matches!(name, "layer" | "leave" | "layerkey")
                    && deck_side(side).is_some_and(|i| h.release & (1 << i) != 0)
                    && !self
                        .flx
                        .get(&k.port)
                        .is_some_and(|d| d.model().continuous(k))
                    && (k.status < 0xb0 || super::learn::shape(&target) == Some("hold"))
                {
                    held.push(k.clone());
                }
            }
            self.suppressed.extend(held);
            for decoder in self.flx.values_mut() {
                decoder.reset();
            }
        }
        self.routing = next;
        h.pickup
    }
}
impl Midi {
    pub(crate) fn channels(&self) -> [usize; 4] {
        self.state.lock().routing.slots
    }
    /// The caller serializes with MIDI input, including the native layer
    /// indicators that can arrive between two Deck Select button edges.
    fn apply_route(&self, desk: &Desk, next: Routing, mut handoff: Handoff) {
        let selected = next.selected();
        let mut state = self.state.lock();
        let mut follow = Vec::new();
        for target in state.controls.keys() {
            if (target.starts_with("left.") || target.starts_with("right."))
                && super::learn::shape(target) == Some("axis")
            {
                let key = next.target(target, false);
                if key != state.routing.target(target, false) {
                    follow.push(key);
                }
            }
        }
        let pickup = state.handoff(next, &mut handoff);
        drop(state);
        if handoff.release != 0 {
            self.navigation.lock().retain(|(_, n)| {
                !matches!(n.op.as_str(), "load" | "swap") || handoff.release & (1 << n.side) == 0
            });
            desk.release_channels(handoff.release, selected, handoff.moved != 0);
        }
        if pickup != 0 || !follow.is_empty() {
            let mut p = self.pickup.lock();
            p.reassign(pickup);
            for key in follow {
                p.reassign_key(key);
            }
            drop(p);
            self.out.lock().lights.invalidate();
        }
    }
    fn select_deck(&self, desk: &Desk, side: usize, number: Option<usize>) -> Result<()> {
        let mut next = self.state.lock().routing.clone();
        let h = next.select(side, number)?;
        self.apply_route(desk, next, h);
        Ok(())
    }
    fn save_assignment(
        &self,
        desk: &Desk,
        mut next: Routing,
        model: Option<Model>,
        v: &Value,
    ) -> Result<()> {
        let h = if v["action"] == "reset" {
            next.reset(model)
        } else {
            let layout: Layout = serde_json::from_value(v["layout"].clone())?;
            layout.validate()?;
            next.assign(layout)
        };
        let _write = self.writer.lock();
        self.state.lock().store(&self.path, &next.layout)?;
        self.apply_route(desk, next, h);
        Ok(())
    }

    fn follow_load(
        &self,
        desk: &Desk,
        mut next: Routing,
        model: Option<Model>,
        v: &Value,
    ) -> Result<()> {
        if let Some(h) = next.follow(
            model,
            serde_json::from_value(v["side"].clone())?,
            serde_json::from_value(v["deck"].clone())?,
            serde_json::from_value(v["from"].clone())?,
        ) {
            self.apply_route(desk, next, h);
        }
        Ok(())
    }

    pub(crate) fn assign_decks(&self, desk: &Desk, v: &Value) -> Result<Value> {
        let mut since = self.serial.lock();
        ensure!(
            !self.aside(),
            "Finish the current controller check or MIDI Learn first"
        );
        let state = self.state.lock();
        let mut next = state.routing.clone();
        let device = state.assignment_device(v)?;
        drop(state);
        match v["action"].as_str() {
            Some("room") => {
                let slots = serde_json::from_value(v["slots"].clone())?;
                let h = next.follow_room(device.map(|d| d.model), slots)?;
                self.apply_route(desk, next, h);
            }
            Some("assign" | "reset") => {
                self.save_assignment(desk, next, device.map(|d| d.model), v)?
            }
            Some("follow") => self.follow_load(desk, next, device.map(|d| d.model), v)?,
            Some("select" | "next") => {
                let side = serde_json::from_value(v["side"].clone())?;
                let number = if v["action"] == "select" {
                    Some(serde_json::from_value(v["deck"].clone())?)
                } else {
                    None
                };
                self.select_deck(desk, side, number)?;
            }
            _ => bail!("Unknown controller assignment action"),
        }
        *since = Instant::now();
        Ok(json!(self.state.lock().routing))
    }
    pub(super) fn deck_select(&self, desk: &Desk, g: &Gesture) -> Result<bool> {
        let Some((side, name)) = g.target.split_once('.') else {
            return Ok(false);
        };
        if matches!(name, "nextleft" | "nextright") {
            if g.down {
                self.select_deck(desk, usize::from(name == "nextright"), None)?;
            }
            return Ok(true);
        }
        if side == "mix" {
            for (hand, prefix) in ["selectleft", "selectright"].iter().enumerate() {
                if let Some(number) = name.strip_prefix(prefix) {
                    if g.down {
                        self.select_deck(desk, hand, Some(number.parse()?))?;
                    }
                    return Ok(true);
                }
            }
        }
        if !matches!(name, "layer" | "leave" | "layerkey") {
            return Ok(false);
        }
        let p = deck_side(side)
            .filter(|p| *p < 4)
            .context("Unknown physical channel")?;
        let mut next = self.state.lock().routing.clone();
        if name == "layerkey" {
            desk.set_layer_key(p & 1, [next.slots[p], next.slots[p ^ 2]], g.down);
        } else if name == "layer" {
            let h = next.layer(p);
            if h.release == 0 {
                desk.pads.lock().layer[next.slots[p]] = true;
            }
            self.apply_route(desk, next, h);
        } else if next.active[p & 1] == p {
            desk.release_channels(1 << next.slots[p], next.selected(), false);
            desk.pads.lock().layer[next.slots[p]] = false;
        }
        Ok(true)
    }
}
