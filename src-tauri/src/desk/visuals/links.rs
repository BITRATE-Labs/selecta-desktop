//! Room identities are session data. Never copy a grant into a saved layout.
use super::{Store, visuals_status::VENUES};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

#[derive(Default)]
pub(super) struct Links {
    room: String,
    code: String,
    legacy: Option<bool>,
    layers: [Option<(u64, u64)>; 2],
}

fn layers(layout: &Value) -> impl Iterator<Item = (usize, &Value)> {
    layout["zones"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter(|(_, z)| {
            z["content"] == "room-code"
                && z["bypassed"] != true
                && z["opacity"].as_f64() != Some(0.)
        })
}

fn valid(room: &str, code: &str) -> bool {
    room.len() == 64
        && room
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        && code.len() == 6
        && code
            .bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_uppercase())
        && u64::from_str_radix(&room[..10], 16)
            .map(|n| n % 36u64.pow(6))
            .ok()
            == u64::from_str_radix(code, 36).ok()
}

impl Links {
    fn any(&self) -> bool {
        self.legacy.is_some() || self.layers.iter().any(Option::is_some)
    }

    /// An automatic shader change can preserve an existing grant. Hiding, moving,
    /// inserting or changing a link always requires the DJ's next explicit Take.
    pub(super) fn taken(&mut self, venue: &str, previous: &Value, next: &Value) {
        if venue == "simple"
            && (next["layout"]["streamPreset"] != true || layers(&next["layout"]).next().is_some())
        {
            self.legacy = None;
        }
        let Some(i) = VENUES.iter().position(|&v| v == venue) else {
            return;
        };
        if let Some((first, last)) = self.layers[i] {
            self.layers[i] = (previous["revision"] == last
                && layers(&previous["layout"]).eq(layers(&next["layout"])))
            .then_some((first, last + 1));
        }
    }

    fn set(&mut self, programs: &Value, request: &Value) -> Result<()> {
        let index = request
            .get("venue")
            .map(|v| {
                VENUES
                    .iter()
                    .position(|&name| v == name)
                    .context("Unknown venue")
            })
            .transpose()?;
        let room = request["room"].as_str().unwrap_or_default();
        let code = request["code"].as_str().unwrap_or_default();
        if let Some(i) = index {
            self.layers[i] = None;
        } else {
            self.legacy = None;
        }
        if room.is_empty() {
            if !self.any() {
                *self = Self::default();
            }
            return Ok(());
        }
        ensure!(valid(room, code), "Invalid public listener code");
        if self.room != room {
            *self = Self {
                room: room.into(),
                code: code.into(),
                ..Self::default()
            };
        }
        if let Some(i) = index {
            let current = &programs[VENUES[i]];
            let revision = request["revision"]
                .as_u64()
                .context("Take the layout first")?;
            ensure!(
                current["revision"] == revision && layers(&current["layout"]).next().is_some(),
                "Room layer changed. Try Take again."
            );
            self.layers[i] = Some((revision, revision));
        } else {
            let layout = &programs["simple"]["layout"];
            ensure!(
                layout["streamPreset"] == true && layers(layout).next().is_none(),
                "Take the Stream layout first"
            );
            self.legacy = Some(request["join"] == true);
        }
        Ok(())
    }

    fn write(&self, state: &mut Value) {
        if let Some(join) = self.legacy {
            state["listenerCode"] = json!(self.code);
            if join {
                state["listenerJoin"] = json!(true);
            }
        }
        for (i, grant) in self.layers.iter().enumerate() {
            if let Some((first, last)) = grant {
                state["roomLayers"][VENUES[i]] =
                    json!({"code":self.code,"first":first,"last":last});
            }
        }
    }
}

impl Store {
    pub(super) fn grant_link(&self, request: &Value) -> Result<Value> {
        ensure!(
            request.get("agentRequest").is_none(),
            "Only the DJ can show a room code."
        );
        let _writer = self.writer.lock();
        let programs = self.published()?.lock().clone();
        self.listener.lock().set(&programs, request)?;
        Ok(Value::Null)
    }

    // A missing status lock withholds the code for this frame. An actual change
    // of room, listing or connection also retires the grant for future frames.
    pub(in crate::desk) fn write_links(
        &self,
        state: &mut Value,
        listing: impl FnOnce() -> Option<Option<String>>,
    ) {
        if let Some(packet) = state.as_object_mut() {
            for key in ["listenerCode", "listenerJoin", "roomLayers"] {
                packet.remove(key);
            }
        } else {
            return;
        }
        if !self.listener.lock().any() {
            return;
        }
        let Some(room) = listing() else { return };
        let mut links = self.listener.lock();
        if room.as_ref() == Some(&links.room) {
            links.write(state);
        } else {
            *links = Links::default();
        }
    }
}
