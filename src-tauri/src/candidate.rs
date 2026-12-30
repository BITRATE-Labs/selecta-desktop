//! Interactive first runs share the normal app and setup flow. Only the
//! test launcher supplies the root. Never reuse a profile for a fresh run.
use anyhow::{Context, Result, ensure};
use std::{ffi::OsString, fs, path::Path, sync::OnceLock};

static ACTIVE: OnceLock<()> = OnceLock::new();

pub fn active() -> bool {
    ACTIVE.get().is_some()
}

pub fn initialize(args: &[OsString]) -> Result<()> {
    let [_, flag, folder, action] = args else {
        return Ok(());
    };
    if flag != "--lab" || !(action == "candidate" || action == "candidate-resume") {
        return Ok(());
    }
    ensure!(
        std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none(),
        "A WebView2 override would reuse browser data."
    );
    prepare(Path::new(folder), action == "candidate-resume")?;
    ACTIVE.set(()).ok();
    Ok(())
}

fn prepare(root: &Path, resume: bool) -> Result<()> {
    ensure!(root.is_absolute(), "Choose an absolute candidate folder.");
    let isolated = root.join(".isolated");
    let marker = root.join(".candidate");
    if resume {
        // Only profile switching, after closing the previous window.
        ensure!(
            isolated.is_file() && marker.is_file(),
            "This is not a candidate profile."
        );
    } else {
        fs::create_dir(root).context("Create a new folder for each candidate run")?;
        fs::write(isolated, [])?;
        fs::write(marker, [])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_run_refuses_existing_data_even_before_logging() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("Data");
        assert!(prepare(&root, true).is_err());
        prepare(&root, false)?;
        fs::write(root.join("settings.json"), "keep")?;
        assert!(prepare(&root, false).is_err());
        prepare(&root, true)?;
        assert_eq!(fs::read_to_string(root.join("settings.json"))?, "keep");
        fs::remove_file(root.join(".isolated"))?;
        assert!(prepare(&root, true).is_err());
        assert!(prepare(dir.path(), false).is_err());
        assert!(!dir.path().join(".isolated").exists());
        Ok(())
    }
}
