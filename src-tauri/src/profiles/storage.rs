//! Only the window's typed preference keys cross this boundary. Each
//! profile has its own WebView, cookies, sign-ins and permissions.
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

const SEED: &str = "window-setup.json";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Keys {
    always: Vec<String>,
    playlists: Vec<String>,
    tracks: Vec<String>,
    output_prefix: String,
    phrase_prefix: String,
    max_driver_bytes: usize,
    max_entries: usize,
    max_bytes: usize,
}

impl Keys {
    fn load() -> Result<Self> {
        Ok(serde_json::from_str(include_str!(
            "../../../src/profile-storage.json"
        ))?)
    }
    fn preference(&self, key: &str, playlists: bool) -> bool {
        if let Some(driver) = key.strip_prefix(&self.output_prefix) {
            return !driver.trim().is_empty()
                && driver.len() <= self.max_driver_bytes
                && !driver.bytes().any(|c| c.is_ascii_control());
        }
        self.always.iter().any(|k| k == key) || playlists && self.playlists.iter().any(|k| k == key)
    }
    fn track(&self, key: &str) -> bool {
        self.tracks.iter().any(|k| k == key)
            || key
                .strip_prefix(&self.phrase_prefix)
                .is_some_and(|id| id.len() == 64 && id.bytes().all(|c| c.is_ascii_hexdigit()))
    }
    fn check(&self, seed: &Value, allowed: impl Fn(&str) -> bool) -> Result<()> {
        let entries = seed.as_object().context("Missing window settings.")?;
        ensure!(
            entries.len() <= self.max_entries && serde_json::to_vec(seed)?.len() <= self.max_bytes,
            "These window preferences are too large to copy."
        );
        ensure!(
            entries.iter().all(|(k, v)| v.is_string() && allowed(k)),
            "Unsupported profile preference."
        );
        Ok(())
    }
}

pub(super) fn tracks(req: &Value) -> Result<Value> {
    let keys = Keys::load()?;
    keys.check(&req["tracks"], |k| keys.track(k))?;
    Ok(req["tracks"].clone())
}

pub(super) fn initial(root: &Path, req: &Value, tracks: &Value, playlists: bool) -> Result<()> {
    let spec = Keys::load()?;
    let prefs = if req["action"] == "duplicate" {
        spec.check(&req["storage"], |k| spec.preference(k, playlists))?;
        &req["storage"]
    } else {
        &json!({})
    };
    let mut file = fs::File::create_new(root.join(SEED))?;
    serde_json::to_writer(&mut file, &json!({"prefs":prefs,"tracks":tracks}))?;
    file.sync_all()?;
    Ok(())
}

// A previously interrupted launch may still have unconsumed preferences.
// Replace only the track subset. An empty incoming subset carries deletions.
pub(super) fn refresh(root: &Path, tracks: &Value) -> Result<()> {
    let mut seed = read(root)?;
    if seed.is_null() {
        seed = json!({"prefs":{}});
    }
    seed["tracks"] = tracks.clone();
    let mut temp = tempfile::NamedTempFile::new_in(root)?;
    temp.write_all(&serde_json::to_vec(&seed)?)?;
    temp.as_file().sync_all()?;
    temp.persist(root.join(SEED))
        .context("Could not transfer track preferences.")?;
    Ok(())
}

pub(super) fn pending(root: &Path) -> bool {
    root.join(SEED).try_exists().unwrap_or(true)
}

pub(super) fn read(root: &Path) -> Result<Value> {
    let keys = Keys::load()?;
    let path = root.join(SEED);
    let meta = match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
        other => other?,
    };
    let limit = keys.max_bytes as u64 * 2 + 128;
    ensure!(
        meta.is_file() && meta.len() <= limit,
        "Invalid window settings."
    );
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure!(
            meta.file_attributes() & 0x400 == 0,
            "Unexpected window settings link."
        );
    }
    let file = fs::File::open(path)?;
    let seed: Value = serde_json::from_reader(file.take(limit + 1))?;
    ensure!(
        seed.as_object().is_some_and(|o| o.len() == 2),
        "Invalid profile settings."
    );
    keys.check(&seed["prefs"], |k| keys.preference(k, true))?;
    keys.check(&seed["tracks"], |k| keys.track(k))?;
    Ok(seed)
}

pub(super) fn installed(root: &Path) -> Result<Value> {
    match fs::remove_file(root.join(SEED)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(Value::Null),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_keeps_window_settings_but_replaces_the_shared_pool() -> Result<()> {
        let root = tempfile::tempdir()?;
        let root = root.path();
        assert!(!pending(root));
        let prefs = json!({"selecta-room-name":"Example","selecta-setup-v1":"done","selecta.asio.output.v1.Device":"{}"});
        let req =
            json!({"action":"duplicate","storage":prefs,"tracks":{"selecta.gridReviews.v1":"{}"}});
        let pool = tracks(&req)?;
        initial(root, &req, &pool, false)?;
        assert_eq!(read(root)?["tracks"], pool);
        assert_eq!(read(root)?["prefs"], prefs);
        assert!(initial(root, &req, &pool, false).is_err());
        refresh(root, &json!({}))?;
        assert_eq!(read(root)?, json!({"prefs":prefs,"tracks":{}}));
        installed(root)?;
        assert!(!pending(root));
        assert!(read(root)?.is_null());
        installed(root)?;
        refresh(root, &pool)?;
        assert_eq!(read(root)?, json!({"prefs":{},"tracks":pool}));
        Ok(())
    }

    #[test]
    fn new_setup_does_not_inherit_window_or_login_preferences() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let req = json!({"action":"create","storage":{"selecta-room-name":"Example"},"tracks":{}});
        initial(temp.path(), &req, &tracks(&req)?, false)?;
        assert_eq!(read(temp.path())?, json!({"prefs":{},"tracks":{}}));
        Ok(())
    }

    #[test]
    fn the_scopes_are_disjoint_and_a_missing_snapshot_is_not_a_clear() -> Result<()> {
        let keys = Keys::load()?;
        for key in [
            "selecta.usage.v1",
            "selecta-voice-devices",
            "selecta.asio.output.v1.",
            "selecta-anatomy-v1:short",
            "credentials",
            "__proto__",
        ] {
            assert!(!keys.preference(key, true));
            assert!(!keys.track(key));
        }
        let key = "selecta-playlist-pins";
        assert!(!keys.preference(key, false));
        assert!(keys.preference(key, true));
        assert!(!keys.track(key));
        assert!(!keys.preference("selecta.gridReviews.v1", true));
        assert!(keys.track(&format!("selecta-anatomy-v1:{}", "a".repeat(64))));
        for req in [
            json!({}),
            json!({"tracks":{"selecta-room-name":"x"}}),
            json!({"tracks":{"selecta.gridReviews.v1":42}}),
        ] {
            assert!(tracks(&req).is_err());
        }
        assert!(
            tracks(&json!({"tracks":{"selecta.gridReviews.v1":"x".repeat(keys.max_bytes)}}))
                .is_err()
        );
        Ok(())
    }
}
