//! A second launch brings the open window forward, with a room code or a fixed
//! account wake-up from a Windows link. It opens nothing itself.
use anyhow::{Result, ensure};
use std::{
    fs,
    io::Write,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

const RETURN: &str = "selecta://account/connected";
const INBOX: &str = "incoming-room";
const ACCOUNT: &str = "incoming-account";
/// A launch that only wants the window. The tray leaves for it too.
pub const OPEN: &str = "incoming-open";
/// This window is on its way out and answers no more launches.
static LEAVING: AtomicBool = AtomicBool::new(false);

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

/// The window may take the focus from the program the DJ is in, which Windows
/// allows only to a program the DJ just started.
fn allow_focus() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};
    // SAFETY: passes on this process's own right to the foreground.
    unsafe { AllowSetForegroundWindow(ASFW_ANY) };
}

/// Whether an open window took this launch. Runs before anything else reads,
/// checks or starts a program.
pub fn handed_over(root: &Path, target: Option<&Activation>) -> Result<bool> {
    // Neither file nor folder is made here.
    if !root.join("window.lock").is_file()
        || !running(root)?
        || selecta_room::playlists::in_tray(root)
    {
        return Ok(false);
    }
    Ok(claim(root, target)?.is_none())
}

/// Lock the window's place, or None once the window that has it took over.
pub fn claim(root: &Path, target: Option<&Activation>) -> Result<Option<fs::File>> {
    let lock = lock_file(root, "window.lock")?;
    let (name, text) = target.map_or((OPEN, ""), Activation::inbox);
    let pending = root.join(name);
    let mut asked = false;
    for _ in 0..200 {
        match crate::tray::take_over(root, &lock)? {
            Ok(()) => {
                for name in [INBOX, ACCOUNT, OPEN] {
                    let _ = fs::remove_file(root.join(name));
                }
                return Ok(Some(lock));
            }
            Err(fs::TryLockError::Error(e)) => return Err(e.into()),
            Err(fs::TryLockError::WouldBlock) if !asked => {
                allow_focus();
                let mut temp = tempfile::NamedTempFile::new_in(root)?;
                temp.write_all(text.as_bytes())?;
                temp.persist(&pending)?;
                asked = true;
            }
            Err(fs::TryLockError::WouldBlock) if !pending.try_exists()? => return Ok(None),
            // A window that is closing leaves the request and then the lock.
            Err(fs::TryLockError::WouldBlock) => {}
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = fs::remove_file(pending);
    anyhow::bail!("Selecta is busy. Try again.")
}

pub fn leaving() {
    LEAVING.store(true, Ordering::Release);
}
pub fn left() -> bool {
    LEAVING.load(Ordering::Acquire)
}

pub fn listen(window: tauri::WebviewWindow, root: std::path::PathBuf) -> Result<()> {
    let pending = root.join(INBOX);
    let account = root.join(ACCOUNT);
    let open = root.join(OPEN);
    std::thread::Builder::new()
        .name("room-invite".into())
        .spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(100));
                if left() {
                    return;
                }
                if open.is_file() && fs::remove_file(&open).is_ok() {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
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
    fn a_launch_goes_to_the_open_window_or_takes_the_place_it_leaves() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Data");
        assert!(!handed_over(&root, None).unwrap());
        assert!(!root.exists(), "looking for a window leaves nothing behind");
        let window = claim(&root, None).unwrap().unwrap();
        let answer = |name: &'static str| {
            let file = root.join(name);
            std::thread::spawn(move || {
                while fs::remove_file(&file).is_err() {
                    std::thread::sleep(Duration::from_millis(5));
                }
            })
        };
        for (target, name) in [
            (None, OPEN),
            (Some(Activation::Room("ABC123".into())), INBOX),
            (Some(Activation::Account), ACCOUNT),
        ] {
            let taken = answer(name);
            assert!(handed_over(&root, target.as_ref()).unwrap());
            taken.join().unwrap();
        }
        // The window closes without an answer.
        let closing = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            drop(window);
        });
        assert!(!handed_over(&root, None).unwrap());
        closing.join().unwrap();
        assert!(!root.join(OPEN).exists());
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
