//! The launcher owns the base folder and its process locks. Default keeps
//! its original files there. Other desks use directories named only by ID.
use anyhow::{Context, Result, ensure};
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{BufReader, ErrorKind, Write},
    path::{Path, PathBuf},
};

const DEFAULT: &str = "default";
const FOLDER: &str = "Profiles";
const INDEX: &str = "profiles.json";
const LIMIT: usize = 32;

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Profile {
    id: String,
    name: String,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Index {
    version: u32,
    #[serde(default)]
    revision: u64,
    current: String,
    items: Vec<Profile>,
}

fn new_id() -> Result<String> {
    let mut bytes = [0; 16];
    OsRng.try_fill_bytes(&mut bytes)?;
    Ok(hex::encode(bytes))
}

fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn check_name(name: &str) -> Result<()> {
    ensure!(
        (1..=48).contains(&name.chars().count()) && name.trim() == name,
        "Use a profile name between 1 and 48 characters"
    );
    ensure!(
        !matches!(name, "." | "..")
            && !name
                .chars()
                .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c)),
        "Choose a profile name without path characters"
    );
    Ok(())
}

// symlink_metadata also reports dangling links. Windows junctions can
// redirect a directory even when is_symlink() is false.
fn present(path: &Path, directory: bool) -> Result<bool> {
    let info = match fs::symlink_metadata(path) {
        Ok(info) => info,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure!(
            info.file_attributes() & 0x400 == 0,
            "Profile storage cannot use a reparse point"
        );
    }
    ensure!(
        if directory {
            info.is_dir()
        } else {
            info.is_file()
        },
        "Unexpected file or link in profile storage"
    );
    Ok(true)
}

fn check_child(base: &Path, target: &Path) -> Result<()> {
    ensure!(
        present(base, true)? && present(&base.join(FOLDER), true)? && present(target, true)?,
        "Missing profile folder"
    );
    Ok(())
}

fn explicit_target(root: &Path) -> Result<PathBuf> {
    // Check the supplied parent before resolving aliases. A junction at
    // Profiles would otherwise make a managed child look standalone.
    if let Some(parent) = root.parent()
        && parent
            .file_name()
            .is_some_and(|s| s.eq_ignore_ascii_case(FOLDER))
        && let Some(base) = parent.parent()
    {
        present(base, true)?;
        present(parent, true)?;
    }
    if present(root, true)? {
        Ok(root.canonicalize()?)
    } else {
        Ok(root.to_path_buf())
    }
}

impl Index {
    fn first() -> Self {
        Self {
            version: 1,
            revision: 0,
            current: DEFAULT.into(),
            items: vec![Profile {
                id: DEFAULT.into(),
                name: "Default".into(),
            }],
        }
    }

    fn check(&self, base: &Path) -> Result<()> {
        ensure!(
            self.version == 1 && (1..=LIMIT).contains(&self.items.len()),
            "Unsupported profile list"
        );
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for (i, Profile { id, name }) in self.items.iter().enumerate() {
            check_name(name)?;
            ensure!(
                ids.insert(id) && names.insert(name.to_lowercase()),
                "Duplicate profile"
            );
            if i == 0 {
                ensure!(
                    id == DEFAULT && name == "Default",
                    "Missing Default profile"
                );
            } else {
                ensure!(valid_id(id), "Invalid profile ID");
                ensure!(
                    present(&base.join(FOLDER).join(id), true)?,
                    "Missing profile folder"
                );
            }
        }
        ensure!(ids.contains(&self.current), "Missing selected profile");
        Ok(())
    }

    fn save(&self, base: &Path) -> Result<()> {
        #[cfg(unix)]
        let directory = File::open(base)?;
        let tmp = base.join(format!("profiles-{}.tmp", new_id()?));
        let mut file = File::create_new(&tmp)?;
        let write = || -> Result<()> {
            file.write_all(&serde_json::to_vec_pretty(self)?)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp, base.join(INDEX))?;
            // A successful rename has already published the new index.
            // A later sync error must not trigger removal of its new child.
            #[cfg(unix)]
            if directory.sync_all().is_err() {
                crate::log("Could not sync the profile directory".into());
            }
            Ok(())
        };
        let result = write();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result.context("Could not save the profile list")
    }
}

/// A snapshot. A tool can hold its selected root for a whole invocation.
#[derive(Clone)]
pub struct Book {
    base: PathBuf,
    index: Index,
}

impl Book {
    /// A standalone MCP directory is independent. If the caller names an
    /// installation's Default or one of its children, pin that selection.
    pub fn explicit(root: &Path) -> Result<Self> {
        let target = explicit_target(root)?;
        let base = if let Some(parent) = target.parent()
            && parent.file_name().is_some_and(|s| s == FOLDER)
            && let Some(base) = parent.parent()
            && (target
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(valid_id)
                || base.join(INDEX).try_exists()?)
        {
            base
        } else {
            target.as_path()
        };
        let book = Self::open(base)?;
        ensure!(book.root() == target, "This Selecta profile is not active");
        Ok(book)
    }

    pub fn open(base: &Path) -> Result<Self> {
        present(base, true)?;
        let folder = present(&base.join(FOLDER), true)?;
        let path = base.join(INDEX);
        let index = if present(&path, false)? {
            let file = File::open(path)?;
            ensure!(
                file.metadata()?.len() <= 32 * 1024,
                "Profile list is too large"
            );
            let index: Index =
                serde_json::from_reader(BufReader::new(file)).context("Invalid profile list")?;
            index.check(base)?;
            index
        } else {
            ensure!(!folder, "The profile list is missing");
            Index::first()
        };
        Ok(Self {
            base: base.into(),
            index,
        })
    }

    pub fn current(&self) -> &str {
        &self.index.current
    }

    /// Changes on every switch, including switching away and back.
    pub fn revision(&self) -> u64 {
        self.index.revision
    }

    pub fn base(&self) -> &Path {
        &self.base
    }

    pub fn check_current(&self) -> Result<()> {
        let now = Self::open(&self.base)?;
        ensure!(
            self.current() == now.current() && self.revision() == now.revision(),
            "The active Selecta profile changed. Reopen the tool and try again"
        );
        Ok(())
    }

    pub fn root(&self) -> PathBuf {
        if self.current() == DEFAULT {
            self.base.clone()
        } else {
            self.base.join(FOLDER).join(self.current())
        }
    }

    pub fn list(&self) -> Value {
        json!({"current":self.current(),"items":self.index.items})
    }

    /// Also cover a portable copy marked isolated after profiles were made.
    /// Never clear isolation that was set on a child independently.
    pub fn prepare(&self) -> Result<()> {
        if self.current() == DEFAULT {
            present(&self.base, true)?;
        } else {
            check_child(&self.base, &self.root())?;
        }
        self.isolate(&self.root())
    }

    fn isolate(&self, target: &Path) -> Result<()> {
        let marker = target.join(".isolated");
        if !present(&marker, false)? && present(&self.base.join(".isolated"), false)? {
            File::create_new(marker)?.sync_all()?;
        }
        Ok(())
    }

    /// Lock the installation before the collection. Offline edits hold
    /// this through readback, switches through transfer and publication.
    pub fn writer(&self) -> Result<File> {
        fs::create_dir_all(&self.base)?;
        present(&self.base, true)?;
        let path = self.base.join("profiles.lock");
        present(&path, false)?;
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)?;
        file.try_lock().context("The profile list is busy")?;
        ensure!(
            Self::open(&self.base)?.index == self.index,
            "The profile list changed. Try again"
        );
        Ok(file)
    }

    pub fn select(&mut self, id: &str) -> Result<()> {
        self.select_with(id, |_| Ok(()))
    }

    pub fn select_with(
        &mut self,
        id: &str,
        prepare: impl FnOnce(&Path) -> Result<()>,
    ) -> Result<()> {
        ensure!(
            self.index.items.iter().any(|p| p.id == id),
            "Unknown profile"
        );
        let _writer = self.writer()?;
        if self.current() != id {
            let mut next = self.clone();
            next.index.current = id.into();
            next.index.revision = self
                .revision()
                .checked_add(1)
                .context("Too many profile switches")?;
            prepare(&next.root())?;
            next.prepare()?;
            next.index.save(&self.base)?;
            self.index = next.index;
        }
        Ok(())
    }

    pub fn create(&mut self, name: &str, init: impl FnOnce(&Path) -> Result<()>) -> Result<String> {
        let name = name.trim();
        check_name(name)?;
        ensure!(
            self.index.items.len() < LIMIT,
            "You can keep up to {LIMIT} profiles"
        );
        let key = name.to_lowercase();
        ensure!(
            !self
                .index
                .items
                .iter()
                .any(|p| p.name.to_lowercase() == key),
            "That profile name is in use"
        );
        let _writer = self.writer()?;
        // Establish Default first. A crash during initialization must never
        // leave a Profiles folder with no record of the previous selection.
        if !present(&self.base.join(INDEX), false)? {
            self.index.save(&self.base)?;
        }
        let folder = self.base.join(FOLDER);
        if !present(&folder, true)? {
            fs::create_dir(&folder)?;
        }
        let id = new_id()?;
        let target = folder.join(&id);
        fs::create_dir(&target)?;
        let mut next = self.index.clone();
        next.items.push(Profile {
            id: id.clone(),
            name: name.into(),
        });
        let register = || -> Result<()> {
            init(&target)?;
            check_child(&self.base, &target)?;
            self.isolate(&target)?;
            next.save(&self.base)
        };
        if let Err(e) = register() {
            if check_child(&self.base, &target).is_ok() {
                let _ = fs::remove_dir_all(&target);
            }
            return Err(e);
        }
        self.index = next;
        Ok(id)
    }
}

#[cfg(test)]
mod tests;
