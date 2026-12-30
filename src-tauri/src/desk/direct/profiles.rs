//! Keep the whole profile book private to this Windows sign-in. Only the
//! public fields of a profile go back to the settings window.
use super::*;
use crate::protected::dpapi;
use std::{io::Write, path::Path};
use zeroize::{Zeroize, Zeroizing};

#[cfg(test)]
mod tests;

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
    key: String,
}
impl Drop for Saved {
    fn drop(&mut self) {
        self.key.zeroize();
    }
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
    key: Option<String>,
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
    pub(super) fn take(mut self, id: u32) -> Result<(Profile, String)> {
        let entry = self
            .profiles
            .iter_mut()
            .find(|p| p.profile.id == id)
            .context(MISSING)?;
        Ok((entry.profile.clone(), std::mem::take(&mut entry.key)))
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

    pub(super) fn save(&mut self, root: &Path, value: Value) -> Result<u32> {
        let mut edit: Edit =
            serde_json::from_value(value).map_err(|_| anyhow!("Check the streaming profile."))?;
        let key = Zeroizing::new(edit.key.take());
        let name = edit.name.trim();
        self.validate(&edit, name)?;
        let secret = match (key.as_deref(), edit.id) {
            (Some(k), _) if crate::broadcast::valid_key(k) => k,
            (None, Some(id)) => &self.profile(id)?.key,
            _ => bail!("Enter just the VRCDN stream key."),
        };
        ensure!(secret != name, "Give the profile a separate name.");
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
            },
            key: secret.to_owned(),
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
