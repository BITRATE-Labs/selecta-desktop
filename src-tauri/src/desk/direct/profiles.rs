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
    profiles: Vec<Saved>,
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

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Profile {
    pub id: u32,
    name: String,
    pub venue: String,
    pub kbps: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    id: Option<u32>,
    name: String,
    venue: String,
    kbps: u32,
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
    fn write(&self, root: &Path) -> Result<()> {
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
    pub(super) fn save(&mut self, root: &Path, value: Value) -> Result<u32> {
        let edit: Edit =
            serde_json::from_value(value).map_err(|_| anyhow!("Check the streaming profile."))?;
        let key = Zeroizing::new(edit.key);
        let name = edit.name.trim();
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
        self.write(root)?;
        Ok(id)
    }
    pub(super) fn forget(&mut self, root: &Path, id: u32) -> Result<()> {
        self.profile(id)?;
        self.profiles.retain(|p| p.profile.id != id);
        self.write(root)
    }
}
