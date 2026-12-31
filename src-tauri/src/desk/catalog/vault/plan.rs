//! Durable transfer choices belong to one account on this computer. Restoring
//! or importing a library must never give it permission to upload.
use super::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Default)]
pub(super) struct Plan {
    whole: bool,
    paused: bool,
    /// Also sync recordings over `LONG`.
    #[serde(default)]
    long: bool,
    /// Exact files to keep once, and entries to download once.
    uploads: BTreeSet<String>,
    downloads: BTreeSet<String>,
    /// Playlist keys followed even when whole-library sync is off.
    playlists: BTreeSet<String>,
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Edit {
    whole: Option<bool>,
    paused: Option<bool>,
    long: Option<bool>,
    uploads: Vec<Id>,
    uploaded: Vec<Id>,
    downloads: Vec<String>,
    downloaded: Vec<String>,
    playlists: Vec<String>,
    unfollow: Vec<String>,
    clear: bool,
}

fn update(set: &mut BTreeSet<String>, add: Vec<String>, remove: Vec<String>) -> Result<()> {
    for id in remove {
        set.remove(&id);
    }
    for id in add {
        ensure!(
            !id.is_empty() && id.len() <= 1024 && !id.chars().any(char::is_control),
            "Invalid sync selection"
        );
        set.insert(id);
    }
    ensure!(set.len() <= 100_000, "Choose fewer items");
    Ok(())
}

/// Seconds.
const LONG: f64 = 20. * 60.;

impl Plan {
    /// A long recording goes only when somebody chose it or this setting. An
    /// unknown length is no reason to leave a file out.
    pub(super) fn leaves_out(&self, entry: &Entry) -> bool {
        let seconds = entry.meta.get("TotalTime").and_then(|s| s.parse().ok());
        !self.long
            && seconds.is_some_and(|n: f64| n > LONG)
            && !self.uploads.contains(&entry.id.to_string())
    }
    fn apply(&mut self, change: Edit) -> Result<()> {
        if change.clear {
            *self = Self::default();
        }
        if let Some(on) = change.whole {
            self.whole = on;
        }
        if let Some(on) = change.paused {
            self.paused = on;
        }
        if let Some(on) = change.long {
            self.long = on;
        }
        let names = |rows: Vec<Id>| rows.into_iter().map(|id| id.to_string()).collect();
        update(
            &mut self.uploads,
            names(change.uploads),
            names(change.uploaded),
        )?;
        update(&mut self.downloads, change.downloads, change.downloaded)?;
        update(&mut self.playlists, change.playlists, change.unfollow)
    }
}

impl Desk {
    fn plans_file(&self) -> PathBuf {
        self.root.join("Selecta").join("VaultSync.json")
    }
    fn read_plans(&self) -> Result<BTreeMap<String, Plan>> {
        match fs::File::open(self.plans_file()) {
            Ok(file) => serde_json::from_reader(std::io::BufReader::new(file))
                .context("Could not read your Vault sync choices"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e.into()),
        }
    }
    /// What this account follows, for work that goes on without the window.
    pub(super) fn followed(&self) -> Result<Plan> {
        let member = self.services.selecta_member();
        let member = member.context("Sign in to Selecta first.")?;
        let _write = self.files.lock();
        Ok(self.read_plans()?.remove(&member).unwrap_or_default())
    }
    pub(super) fn vault_plan(&self, v: &Value) -> Result<Value> {
        let member = field::<String>(v, "member")?;
        ensure!(
            self.services.selecta_member().as_ref() == Some(&member),
            "Sign in to the same Selecta account to resume sync."
        );
        let edit = v
            .get("edit")
            .map(|change| serde_json::from_value::<Edit>(change.clone()))
            .transpose()?;
        // Serialise read-modify-write along with other local data changes.
        let _write = self.files.lock();
        let mut plans = self.read_plans()?;
        let plan = plans.entry(member).or_default();
        if let Some(edit) = edit {
            let chosen = edit.uploads.clone();
            plan.apply(edit)?;
            let answer = json!(plan);
            let path = self.plans_file();
            let folder = path.parent().context("Missing folder")?;
            fs::create_dir_all(folder)?;
            let mut file = tempfile::NamedTempFile::new_in(folder)?;
            std::io::Write::write_all(&mut file, &serde_json::to_vec(&plans)?)?;
            file.as_file().sync_all()?;
            file.persist(path)?;
            // A person's own choice is tried again, even if it was refused.
            let refused = &mut self.vault.lock().refused;
            refused.retain(|id, _| !chosen.contains(id));
            Ok(answer)
        } else {
            Ok(json!(plan))
        }
    }
}
