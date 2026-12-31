//! Keep the whole profile book private to this Windows sign-in. Only the
//! public fields of a profile go back to the settings window.
use super::*;
use crate::{
    broadcast::{Service, Target, valid_key},
    protected::dpapi,
};
use std::{io::Write, path::Path};
use zeroize::{Zeroize, Zeroizing};

#[cfg(test)]
mod tests;

// The names date from when VRCDN was the only service. A new one would lose
// the keys people have saved.
const FILE: &str = "vrcdn.dat";
const CONTEXT: &str = "Selecta VRCDN profiles v1";
const MISSING: &str = "This profile is no longer saved. Choose another one.";
const UNAVAILABLE: &str = "Can't open streaming profiles. Use the Windows account that saved them.";

#[derive(Default, Deserialize, Serialize)]
pub(super) struct Book {
    last: u32,
    #[serde(default)]
    revision: u32,
    profiles: Vec<Saved>,
    #[serde(default)]
    performance: Performance,
}

// Only the encrypted profile book retains this preference. Loading it opens
// no sender, even when the last mode was Performance.
#[derive(Default, Deserialize, Serialize)]
struct Performance {
    selected: Option<u32>,
    mode: Mode,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    #[default]
    Ask,
    Always,
    Off,
}

#[derive(Deserialize, Serialize)]
struct Saved {
    profile: Profile,
    /// One for each of the profile's outputs, in the same order.
    #[serde(alias = "key", deserialize_with = "one_or_more")]
    keys: Vec<String>,
}
impl Drop for Saved {
    fn drop(&mut self) {
        self.keys.zeroize();
    }
}

// Profiles from 0.8.7 and earlier hold a single VRCDN key.
fn one_or_more<'de, D: serde::Deserializer<'de>>(data: D) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Keys {
        One(String),
        More(Vec<String>),
    }
    Ok(match Keys::deserialize(data)? {
        Keys::One(key) => vec![key],
        Keys::More(keys) => keys,
    })
}
fn only_vrcdn() -> Vec<Output> {
    vec![Output {
        service: Service::Vrcdn,
        server: None,
    }]
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
struct Output {
    service: Service,
    /// Only for a service without a public address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    server: Option<String>,
}

fn default_fps() -> u32 {
    30
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Profile {
    pub id: u32,
    name: String,
    pub venue: String,
    pub kbps: u32,
    #[serde(default = "default_fps")]
    pub fps: u32,
    #[serde(default = "only_vrcdn")]
    outputs: Vec<Output>,
}
impl Profile {
    /// All destinations share one encoder, so the strictest one decides.
    pub fn keyframe_ms(&self) -> u32 {
        let each = self.outputs.iter().map(|o| o.service.keyframe_ms());
        each.min().unwrap_or(1000)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditOutput {
    service: Service,
    server: Option<String>,
    key: Option<String>,
}
impl Drop for EditOutput {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    id: Option<u32>,
    name: String,
    venue: String,
    kbps: u32,
    #[serde(default = "default_fps")]
    fps: u32,
    outputs: Vec<EditOutput>,
}
impl Book {
    pub(super) fn open(root: &Path) -> Result<Self> {
        let path = root.join(FILE);
        if !path.try_exists()? {
            return Ok(Self::default());
        }
        let data = dpapi(&fs::read(path)?, CONTEXT, false).map_err(|_| anyhow!(UNAVAILABLE))?;
        serde_json::from_slice(&data).map_err(|_| anyhow!(UNAVAILABLE))
    }
    fn write(&mut self, root: &Path) -> Result<()> {
        self.revision = self
            .revision
            .checked_add(1)
            .context("Too many profile edits.")?;
        let data = Zeroizing::new(serde_json::to_vec(self)?);
        let sealed = dpapi(&data, CONTEXT, true)?;
        let mut tmp = tempfile::NamedTempFile::new_in(root)?;
        tmp.write_all(&sealed)?;
        tmp.as_file().sync_all()?;
        tmp.persist(root.join(FILE))?;
        Ok(())
    }
    pub(super) fn list(&self) -> Value {
        json!(self.profiles.iter().map(|p| &p.profile).collect::<Vec<_>>())
    }
    pub(super) fn performance(&self) -> Value {
        let preferred = self
            .performance
            .selected
            .and_then(|id| self.profile(id).ok());
        let profile = preferred
            .or_else(|| self.profiles.first())
            .map(|entry| &entry.profile);
        let mode = if preferred.is_none() && self.performance.mode == Mode::Always {
            Mode::Ask
        } else {
            self.performance.mode
        };
        json!({"profile":profile, "mode":mode, "revision":self.revision})
    }

    // A name and layout can be unchanged even after replacing a key.
    pub(super) fn reviewed(&self, request: &Value) -> Result<()> {
        ensure!(
            request["revision"] == self.revision,
            "The stream profile changed. Review it again in Visuals."
        );
        Ok(())
    }

    pub(super) fn choose(&mut self, root: &Path, request: &Value) -> Result<Value> {
        let id = field(request, "id")?;
        self.profile(id)?;
        let mode: Mode = field(request, "mode")?;
        ensure!(
            mode != Mode::Always || request["confirm"] == true,
            "Confirm automatic streaming in Performance mode."
        );
        if mode == Mode::Always {
            self.reviewed(request)?;
        }
        self.performance = Performance {
            selected: Some(id),
            mode,
        };
        self.write(root)?;
        Ok(self.performance())
    }

    pub(super) fn automatic(&self, id: u32) -> bool {
        self.performance.selected == Some(id) && self.performance.mode == Mode::Always
    }

    fn profile(&self, id: u32) -> Result<&Saved> {
        self.profiles
            .iter()
            .find(|p| p.profile.id == id)
            .context(MISSING)
    }
    pub(super) fn take(mut self, id: u32) -> Result<(Profile, Vec<Target>)> {
        let entry = self
            .profiles
            .iter_mut()
            .find(|p| p.profile.id == id)
            .context(MISSING)?;
        let profile = entry.profile.clone();
        ensure!(profile.outputs.len() == entry.keys.len(), UNAVAILABLE);
        let targets = std::iter::zip(&profile.outputs, &mut entry.keys)
            .map(|(output, key)| {
                Ok(Target {
                    service: output.service,
                    address: output
                        .service
                        .address(output.server.as_deref())
                        .context(UNAVAILABLE)?,
                    key: std::mem::take(key).into(),
                })
            })
            .collect::<Result<_>>()?;
        Ok((profile, targets))
    }
    fn validate(&self, edit: &Edit, name: &str) -> Result<()> {
        ensure!(
            (1..=48).contains(&name.chars().count()) && !name.chars().any(char::is_control),
            "Choose a name up to 48 characters long."
        );
        ensure!(
            !self.profiles.iter().any(|p| Some(p.profile.id) != edit.id
                && p.profile.name.to_lowercase() == name.to_lowercase()),
            "A profile already has that name."
        );
        ensure!(
            visuals_status::VENUES.contains(&edit.venue.as_str())
                && crate::broadcast::video_size(edit.kbps).is_some()
                && (edit.kbps != 5000 || edit.venue == "orbit"),
            "Choose a layout and stream quality."
        );
        ensure!(
            crate::broadcast::valid_fps(edit.fps),
            "Choose a supported frame rate."
        );
        Ok(())
    }

    /// A saved key stays with the address it was saved for. Anything else
    /// needs the key again, so an edit can't send it somewhere new.
    fn destination(&self, id: Option<u32>, edit: &EditOutput) -> Result<(Output, String)> {
        let name = edit.service.name();
        let address = edit
            .service
            .address(edit.server.as_deref())
            .context("Enter an address like rtmps://server/app.")?;
        let output = Output {
            service: edit.service,
            server: edit.server.as_ref().map(|_| address.url),
        };
        let key = match (edit.key.as_deref(), id) {
            (Some(key), _) => Some(key).filter(|k| valid_key(k)),
            (None, Some(id)) => {
                let saved = self.profile(id)?;
                std::iter::zip(&saved.profile.outputs, &saved.keys)
                    .find(|(o, _)| **o == output)
                    .map(|(_, key)| key.as_str())
            }
            _ => None,
        };
        let key = key.with_context(|| format!("Enter just the {name} stream key."))?;
        Ok((output, key.to_owned()))
    }

    pub(super) fn save(&mut self, root: &Path, value: Value) -> Result<u32> {
        let edit: Edit =
            serde_json::from_value(value).map_err(|_| anyhow!("Check the streaming profile."))?;
        let name = edit.name.trim();
        self.validate(&edit, name)?;
        let mut outputs = Vec::new();
        let mut keys = Zeroizing::new(Vec::new());
        for output in &edit.outputs {
            let (output, key) = self.destination(edit.id, output)?;
            ensure!(
                !outputs.contains(&output),
                "This profile already has that destination."
            );
            outputs.push(output);
            keys.push(key);
        }
        ensure!(!outputs.is_empty(), "Choose a service.");
        ensure!(
            keys.iter().all(|key| key != name),
            "Give the profile a separate name."
        );
        let id = match edit.id {
            Some(id) => id,
            None => self
                .last
                .checked_add(1)
                .context("No more profiles available.")?,
        };
        let new = Saved {
            profile: Profile {
                id,
                name: name.to_owned(),
                venue: edit.venue,
                kbps: edit.kbps,
                fps: edit.fps,
                outputs,
            },
            keys: std::mem::take(&mut *keys),
        };
        if let Some(id) = edit.id {
            *self
                .profiles
                .iter_mut()
                .find(|p| p.profile.id == id)
                .context(MISSING)? = new;
        } else {
            self.last = id;
            self.profiles.push(new);
        }
        // Even a key-only edit changes where the program may be sent.
        self.performance.selected = Some(id);
        if self.performance.mode != Mode::Off {
            self.performance.mode = Mode::Ask;
        }
        self.write(root)?;
        Ok(id)
    }
    pub(super) fn forget(&mut self, root: &Path, id: u32) -> Result<()> {
        self.profile(id)?;
        self.profiles.retain(|p| p.profile.id != id);
        if self.performance.selected == Some(id) {
            self.performance.selected = None;
            if self.performance.mode == Mode::Always {
                self.performance.mode = Mode::Ask;
            }
        }
        self.write(root)
    }
}
