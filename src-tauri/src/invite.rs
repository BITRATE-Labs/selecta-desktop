//! Windows URL activation. Only a room code crosses into the WebView.
//! A second launch hands off to the existing profile without opening its audio devices.
use anyhow::{Result, ensure};
use std::{fs, io::Write, path::Path, time::Duration};

fn parse(uri: &str) -> Option<String> {
    let code = uri.strip_prefix("selecta://join/")?.to_ascii_uppercase();
    if code.len() == 6 && code.bytes().all(|c| c.is_ascii_alphanumeric()) {
        return Some(code);
    }
    let raw = code.replace('-', "");
    (raw.len() == 20
        && raw
            .bytes()
            .all(|c| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&c)))
    .then_some(raw)
}

pub fn argument() -> Result<Option<String>> {
    let mut args = std::env::args_os().skip(1);
    if args.next().is_none_or(|a| a != "--invite") {
        return Ok(None);
    }
    let code = args.next().and_then(|s| parse(s.to_str()?));
    ensure!(
        code.is_some() && args.next().is_none(),
        "Invalid Selecta room link"
    );
    Ok(code)
}

pub fn lock_file(root: &Path, name: &str) -> Result<fs::File> {
    fs::create_dir_all(root)?;
    Ok(fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join(name))?)
}

/// Whether another Selecta window, or its tray icon, holds this profile now.
pub fn running(root: &Path) -> Result<bool> {
    let lock = lock_file(root, "window.lock")?;
    match lock.try_lock() {
        Ok(()) => Ok(false),
        Err(fs::TryLockError::WouldBlock) => Ok(true),
        Err(fs::TryLockError::Error(e)) => Err(e.into()),
    }
}

pub fn claim(root: &Path, code: Option<&str>) -> Result<Option<fs::File>> {
    let lock = lock_file(root, "window.lock")?;
    match crate::tray::take_over(root, &lock)? {
        Ok(()) => {
            let _ = fs::remove_file(root.join("incoming-room"));
            Ok(Some(lock))
        }
        Err(fs::TryLockError::WouldBlock) if code.is_some() => {
            let mut temp = tempfile::NamedTempFile::new_in(root)?;
            temp.write_all(code.unwrap_or_default().as_bytes())?;
            let pending = root.join("incoming-room");
            temp.persist(&pending)?;
            for _ in 0..100 {
                std::thread::sleep(Duration::from_millis(100));
                if !pending.try_exists()? {
                    return Ok(None);
                }
            }
            let _ = fs::remove_file(pending);
            anyhow::bail!("Selecta is busy. Open the invite again.")
        }
        Err(fs::TryLockError::WouldBlock) => anyhow::bail!("Selecta is already running."),
        Err(fs::TryLockError::Error(e)) => Err(e.into()),
    }
}

pub fn listen(window: tauri::WebviewWindow, root: std::path::PathBuf) -> Result<()> {
    let pending = root.join("incoming-room");
    std::thread::Builder::new()
        .name("room-invite".into())
        .spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(500));
                if !pending.is_file() {
                    continue;
                }
                if let Ok(text) = fs::read_to_string(&pending)
                    && let Some(code) = parse(&format!("selecta://join/{text}"))
                {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                    let _ = window.eval(format!("location.hash='join={code}'"));
                }
                let _ = fs::remove_file(&pending);
            }
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_room_codes_can_reach_the_desk() {
        assert_eq!(parse("selecta://join/8ewy2u").as_deref(), Some("8EWY2U"));
        assert_eq!(
            parse("selecta://join/ABCD-1234-EFGH-5678-WXYZ").as_deref(),
            Some("ABCD1234EFGH5678WXYZ")
        );
        for bad in [
            "https://join/ABC123",
            "selecta://join/ABC123?x",
            "selecta://join/ABC123'",
            "selecta://join/../ABC123",
        ] {
            assert_eq!(parse(bad), None);
        }
    }
}
