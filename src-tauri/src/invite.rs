//! Windows URL activation. A checked room code or a fixed account wake-up.
//! A second launch hands off to the existing profile without opening its audio devices.
use anyhow::{Result, ensure};
use std::{fs, io::Write, path::Path, time::Duration};

const RETURN: &str = "selecta://account/connected";
const INBOX: &str = "incoming-room";
const ACCOUNT: &str = "incoming-account";

#[derive(Debug, PartialEq)]
pub enum Activation {
    Room(String),
    Account,
}
impl Activation {
    pub fn uri(&self) -> String {
        match self {
            Self::Room(code) => format!("selecta://join/{code}"),
            Self::Account => RETURN.into(),
        }
    }
    pub fn fragment(&self) -> String {
        match self {
            Self::Room(code) => format!("join={code}"),
            Self::Account => "account".into(),
        }
    }
    fn inbox(&self) -> (&'static str, &str) {
        match self {
            Self::Room(code) => (INBOX, code),
            Self::Account => (ACCOUNT, ""),
        }
    }
}

fn parse(uri: &str) -> Option<Activation> {
    if uri == RETURN {
        return Some(Activation::Account);
    }
    let code = uri.strip_prefix("selecta://join/")?.to_ascii_uppercase();
    if code.len() == 6 && code.bytes().all(|c| c.is_ascii_alphanumeric()) {
        return Some(Activation::Room(code));
    }
    let raw = code.replace('-', "");
    (raw.len() == 20
        && raw
            .bytes()
            .all(|c| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&c)))
    .then_some(Activation::Room(raw))
}

pub fn argument() -> Result<Option<Activation>> {
    arguments(std::env::args_os().skip(1))
}

fn arguments(mut args: impl Iterator<Item = std::ffi::OsString>) -> Result<Option<Activation>> {
    if args.next().is_none_or(|a| a != "--invite") {
        return Ok(None);
    }
    let code = args.next().and_then(|s| parse(s.to_str()?));
    ensure!(
        code.is_some() && args.next().is_none(),
        "Invalid Selecta link"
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

pub fn claim(root: &Path, target: Option<&Activation>) -> Result<Option<fs::File>> {
    let lock = lock_file(root, "window.lock")?;
    match crate::tray::take_over(root, &lock)? {
        Ok(()) => {
            let _ = fs::remove_file(root.join(INBOX));
            let _ = fs::remove_file(root.join(ACCOUNT));
            Ok(Some(lock))
        }
        Err(fs::TryLockError::WouldBlock) if let Some(target) = target => {
            let (name, text) = target.inbox();
            let mut temp = tempfile::NamedTempFile::new_in(root)?;
            temp.write_all(text.as_bytes())?;
            let pending = root.join(name);
            temp.persist(&pending)?;
            for _ in 0..100 {
                std::thread::sleep(Duration::from_millis(100));
                if !pending.try_exists()? {
                    return Ok(None);
                }
            }
            let _ = fs::remove_file(pending);
            anyhow::bail!("Selecta is busy. Open the link again.")
        }
        Err(fs::TryLockError::WouldBlock) => anyhow::bail!("Selecta is already running."),
        Err(fs::TryLockError::Error(e)) => Err(e.into()),
    }
}

pub fn listen(window: tauri::WebviewWindow, root: std::path::PathBuf) -> Result<()> {
    let pending = root.join(INBOX);
    let account = root.join(ACCOUNT);
    std::thread::Builder::new()
        .name("room-invite".into())
        .spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(500));
                // Wake the existing sign-in without replacing a room invitation or
                // accepting any account information from the launching process.
                if account.is_file() && fs::remove_file(&account).is_ok() {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                    let _ =
                        window.eval("window.dispatchEvent(new Event('selecta-account-return'))");
                }
                if !pending.is_file() {
                    continue;
                }
                if let Ok(text) = fs::read_to_string(&pending)
                    && let Some(Activation::Room(code)) = parse(&format!("selecta://join/{text}"))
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
    fn account_return_accepts_no_data_and_cannot_be_a_room() {
        let args = |v: &[&str]| arguments(v.iter().map(std::ffi::OsString::from));
        let target = args(&["--invite", RETURN]).unwrap().unwrap();
        assert_eq!(target, Activation::Account);
        assert_eq!(target.uri(), RETURN);
        assert_eq!(target.fragment(), "account");
        assert_eq!(target.inbox(), (ACCOUNT, ""));
        assert!(args(&["--invite", RETURN, "--tray"]).is_err());
        for tail in ["?code=x", "#x", "/", "/more", "%00", "'"] {
            assert!(args(&["--invite", &format!("{RETURN}{tail}")]).is_err());
        }
    }
    #[test]
    fn only_room_codes_can_reach_the_room() {
        assert_eq!(
            parse("selecta://join/8ewy2u"),
            Some(Activation::Room("8EWY2U".into()))
        );
        assert_eq!(
            parse("selecta://join/ABCD-1234-EFGH-5678-WXYZ"),
            Some(Activation::Room("ABCD1234EFGH5678WXYZ".into()))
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
