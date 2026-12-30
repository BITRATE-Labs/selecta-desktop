//! The installation owns the launcher and the single window lock. Each
//! profile owns its Desk and WebView for their entire lifetimes.
use super::{Desk, desk::setup_library::LibraryTarget};
use anyhow::{Context, Result, bail, ensure};
use parking_lot::Mutex;
use selecta_room::profiles::Book;
use serde_json::Value;
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
};
use tauri::Manager;

mod storage;

struct Switch {
    to: String,
    tracks: Value,
    // Creation already writes the catalog before publishing the new profile.
    copied_at: Option<u64>,
}
struct Session {
    book: Book,
    requested: Option<Switch>,
    closing: bool,
}
pub(crate) struct Profiles {
    pub(crate) base: PathBuf,
    session: Mutex<Session>,
}

pub(crate) fn is_rehearsal(qa: &str, root: &Path) -> Result<bool> {
    if qa != "profiles-one" {
        return Ok(false);
    }
    ensure!(
        root.join(".isolated").is_file(),
        "Profile tests need a separate rehearsal folder."
    );
    Ok(true)
}

pub(crate) fn active(base: &Path) -> Result<PathBuf> {
    let book = Book::open(base)?;
    book.prepare()?;
    Ok(book.root())
}

impl Profiles {
    pub(crate) fn open(base: PathBuf) -> Result<Arc<Self>> {
        let book = Book::open(&base)?;
        book.prepare()?;
        Ok(Arc::new(Self {
            base,
            session: Mutex::new(Session {
                book,
                requested: None,
                closing: false,
            }),
        }))
    }
    pub(crate) fn root(&self) -> PathBuf {
        self.session.lock().book.root()
    }

    pub(crate) fn command(
        &self,
        desk: &Desk,
        req: &Value,
        app: &tauri::AppHandle,
    ) -> Result<Value> {
        ensure!(
            req.get("agentRequest").is_none(),
            "Open Profiles in Selecta."
        );
        match req["action"].as_str() {
            Some("list") => return Ok(self.session.lock().book.list()),
            Some("seed") => return storage::read(&desk.root),
            Some("installed") => return storage::installed(&desk.root),
            Some("switch" | "create" | "duplicate") => {}
            _ => bail!("Choose a profile action."),
        }
        ensure!(
            desk.qa.is_empty() || is_rehearsal(&desk.qa, &self.base)?,
            "Profile switching is unavailable in a rehearsal."
        );
        let window = app
            .get_webview_window("main")
            .context("Close the window and try again.")?;
        let result = self.request(desk, req)?;
        if let Err(e) = window.close() {
            self.session.lock().requested = None;
            return Err(e.into());
        }
        Ok(result)
    }

    fn request(&self, desk: &Desk, req: &Value) -> Result<Value> {
        let mut session = self
            .session
            .try_lock()
            .context("Saving a profile. Please wait.")?;
        ensure!(
            session.requested.is_none(),
            "Switching profiles. Please wait."
        );
        desk.check_profile_switch()?;
        desk.flush_library()?;
        desk.save_setup()?;
        let tracks = storage::tracks(req)?;
        let (to, copied_at) = if req["action"] == "switch" {
            (session.switch_to(req)?, None)
        } else {
            let revision = desk.profile_revision();
            (session.create(desk, req, &tracks)?, Some(revision))
        };
        session.requested = Some(Switch {
            to,
            tracks,
            copied_at,
        });
        Ok(session.book.list())
    }

    /// Recheck at the native close event. A controller could have started a
    /// deck after the dialog opened or while a large library was copied.
    pub(crate) fn closing(&self, desk: &Desk, app: &tauri::AppHandle) -> Option<bool> {
        let Some(mut session) = self.session.try_lock() else {
            return Some(false);
        };
        session.requested.as_ref()?;
        if let Err(error) = desk.check_profile_switch() {
            session.requested = None;
            if let Some(window) = app.get_webview_window("main") {
                let detail = Value::String(error.to_string());
                let _ = window.eval(format!(
                    "window.dispatchEvent(new CustomEvent('profiles-blocked',{{detail:{detail}}}))"
                ));
            }
            return Some(false);
        }
        session.closing = true;
        Some(true)
    }

    pub(crate) fn restarting(&self) -> bool {
        self.session.lock().closing
    }

    /// Called on Exit only, once the old desk has saved successfully. Never
    /// forward a previous invite, agent grant or recording command.
    pub(crate) fn restart(&self, desk: &Desk, lock: Option<fs::File>, saved: bool) -> Result<()> {
        let mut s = self.session.lock();
        let switch = s.requested.take().context("No profile selected.")?;
        let before = s.book.current().to_owned();
        let exe = env::current_exe()?;
        let mut launch = Command::new(&exe);
        if crate::candidate::active() {
            launch.arg("--lab").arg(&self.base).arg("candidate-resume");
        } else if is_rehearsal(&desk.qa, &self.base)? {
            launch.arg("--lab").arg(&self.base).arg("profiles-one");
        } else {
            launch.arg("--profile-resume");
        }
        if let Some(dir) = exe.parent() {
            launch.current_dir(dir);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            launch.creation_flags(0x08000000);
        }
        let selection = if saved {
            switch.commit(&mut s.book, desk)
        } else {
            Err(anyhow::anyhow!(
                "The last changes could not be saved. Keeping the current profile."
            ))
        };
        drop(lock);
        if let Err(error) = launch.spawn() {
            if selection.is_ok() {
                s.book.select(&before)?;
            }
            return Err(error).context("Reopen Selecta to continue.");
        }
        selection
    }
}

impl Switch {
    fn commit(self, book: &mut Book, desk: &Desk) -> Result<()> {
        book.select_with(&self.to, |root| {
            // Exactly one running desk owns the local track pool. Refresh
            // it after the final save, before exposing the new selection.
            if self.copied_at != Some(desk.profile_revision()) {
                desk.sync_profile_library(root, LibraryTarget::Existing)?;
                storage::refresh(root, &self.tracks)?;
            }
            Ok(())
        })
    }
}

impl Session {
    fn switch_to(&self, req: &Value) -> Result<String> {
        let id = req["id"].as_str().context("Choose a profile.")?;
        ensure!(id != self.book.current(), "This profile is already open.");
        let list = self.book.list();
        ensure!(
            list["items"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item["id"] == id)),
            "Choose an existing profile."
        );
        Ok(id.to_owned())
    }

    fn create(&mut self, desk: &Desk, req: &Value, tracks: &Value) -> Result<String> {
        let name = req["name"].as_str().context("Name this profile.")?;
        let playlists = req["playlists"] == true;
        self.book.create(name, |root| {
            let mode = if req["action"] == "duplicate" {
                desk.copy_setup(root)?;
                LibraryTarget::Duplicate { playlists }
            } else {
                LibraryTarget::New
            };
            desk.sync_profile_library(root, mode)?;
            storage::initial(root, req, tracks, playlists)
        })
    }
}

pub(crate) fn finish(desk: &Desk, switching: bool) -> bool {
    let mut saved = true;
    let mut check = |task: &str, result: Result<()>| {
        if let Err(error) = result {
            selecta_room::logs::line(&format!("{task} failed. {error:#}"));
            saved = false;
        }
    };
    check("Closing the session", desk.finish().map(drop));
    check("Saving the library", desk.flush_library());
    if switching {
        check("Saving profile settings", desk.save_setup());
    } else {
        desk.flush_preferences();
    }
    saved
}

pub(crate) fn has_seed(root: &Path) -> bool {
    storage::pending(root)
}
