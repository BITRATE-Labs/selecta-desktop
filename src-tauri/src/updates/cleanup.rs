//! Removes program folders that no start can open any more. Setup follows the
//! same rules in Scripts/Windows/Cleanup.nsh.
use super::*;
use manifest::linked;
use std::time::SystemTime;

/// Windows' own entry for the installed copy. Setup writes it.
const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Selecta";

/// The size of a folder. Refuses a link, and anything named Data, however deep.
fn plain(folder: &Path) -> Result<u64> {
    regular_directory(folder)?;
    let mut size = 0;
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let meta = entry.metadata()?;
        ensure!(
            !linked(&meta) && !entry.file_name().eq_ignore_ascii_case("Data"),
            "It holds a link or a Data folder"
        );
        size += if meta.is_dir() {
            plain(&entry.path())?
        } else {
            meta.len()
        };
    }
    Ok(size)
}

/// Delete one folder. The marker that makes it ours goes last, so a folder
/// with a file Windows still holds is known again at the next start.
fn remove(folder: &Path, marker: &str) -> Result<()> {
    let marker = folder.join(marker);
    ensure!(marker.is_file(), "It is not from Selecta");
    plain(folder)?;
    let mut held = Ok(());
    for entry in fs::read_dir(folder)? {
        let path = entry?.path();
        if path != marker {
            held = held.and(if path.is_dir() {
                fs::remove_dir_all(&path)
            } else {
                fs::remove_file(&path)
            });
        }
    }
    held?;
    fs::remove_file(&marker)?;
    Ok(fs::remove_dir(folder)?)
}

/// Delete the marked folders directly in `parent` whose name is `ours`.
pub(super) fn sweep(parent: &Path, marker: &str, ours: impl Fn(&str, SystemTime) -> bool) {
    for entry in fs::read_dir(parent).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if entry
            .metadata()
            .and_then(|m| m.created())
            .is_ok_and(|made| ours(&name, made))
            && let Err(e) = remove(&entry.path(), marker)
        {
            crate::logs::line(&format!("updates: {name} stays. {e:#}"));
        }
    }
}

/// The installed copy also has a list entry, and folders beside it that setup
/// left. A portable copy has neither.
pub(super) fn installed(base: &Path) {
    beside(base);
    if let Err(e) = register(KEY, base, selecta_room::version::APP) {
        crate::logs::line(&format!("updates: the list of apps stays. {e:#}"));
    }
}
pub(super) fn beside(base: &Path) {
    let (Some(parent), Some(name)) = (base.parent(), base.file_name().and_then(|n| n.to_str()))
    else {
        return;
    };
    let kinds = [format!("{name}.before-"), format!("{name}.next-")];
    sweep(parent, "Selecta.install", |found, _| {
        kinds.iter().any(|kind| found.starts_with(kind))
    });
}

/// Show the version that runs in Windows' list of apps.
pub(super) fn register(key: &str, base: &Path, version: &str) -> Result<()> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    let entry = winreg::RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(key, KEY_READ | KEY_WRITE)?;
    let location: String = entry.get_value("InstallLocation")?;
    ensure!(
        base.as_os_str().eq_ignore_ascii_case(&location),
        "Windows lists another copy"
    );
    entry.set_value("DisplayVersion", &version)?;
    let size = u32::try_from(plain(base)?.div_ceil(1024))?;
    Ok(entry.set_value("EstimatedSize", &size)?)
}
