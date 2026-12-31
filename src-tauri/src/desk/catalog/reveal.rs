use super::*;
use crate::desk::sharing::catalogue::local;
use windows::{
    Win32::{
        System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize},
        UI::Shell::{Common::ITEMIDLIST, SHOpenFolderAndSelectItems, SHParseDisplayName},
    },
    core::HSTRING,
};

impl Desk {
    // Resolve the exact row without importing a linked file, playing it or
    // accepting an arbitrary path from the WebView.
    pub(super) fn reveal_path(&self, key: &str, epoch: Option<u64>) -> Result<PathBuf> {
        let path = if let Some(epoch) = epoch {
            self.native
                .by_epoch(epoch)?
                .index
                .items
                .get(key)
                .filter(|item| item.issue.is_empty())
                .and_then(|item| item.fields.get("Location"))
                .map(PathBuf::from)
        } else {
            Id::try_from(key.to_owned())
                .ok()
                .and_then(|id| self.lib.lookup(id).ok())
                .map(|entry| entry.path)
        };
        path.filter(|p| local(self, p))
            .context("This file is no longer available on this computer.")
    }

    pub(in crate::desk) fn reveal_track(&self, key: &str, epoch: Option<u64>) -> Result<Value> {
        show_in_explorer(self.reveal_path(key, epoch)?)?;
        Ok(Value::Null)
    }
}

pub(in crate::desk) fn show_in_explorer(path: PathBuf) -> Result<()> {
    // Shell extensions run in an STA. Keep them off the audio and UI threads.
    std::thread::Builder::new()
        .name("show-file".into())
        .spawn(move || {
            with_shell_item(&path, |item| unsafe {
                SHOpenFolderAndSelectItems(item, None, 0)
            })
        })?
        .join()
        .map_err(|_| anyhow!("Could not open File Explorer."))?
        .context("Could not select this file in File Explorer.")
}

fn with_shell_item(
    path: &Path,
    show: impl FnOnce(*const ITEMIDLIST) -> windows::core::Result<()>,
) -> windows::core::Result<()> {
    let name = HSTRING::from(path.as_os_str());
    let mut item = std::ptr::null_mut();
    // The shell borrows the absolute PIDL for the call. With zero children
    // it selects that item in its parent, including files with commas.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let result = SHParseDisplayName(&name, None, &mut item, 0, None).and_then(|()| {
            let result = show(item);
            CoTaskMemFree(Some(item.cast()));
            result
        });
        CoUninitialize();
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reveal_selects_the_exact_local_file_without_opening_it() -> Result<()> {
        let (root, desk) = crate::desk::agent::tests::desk("reveal");
        let id = *desk.lib.entries.read().keys().next().unwrap();
        let path = root.path().join("Été, side A.wav");
        let other = root.path().join("other").join(path.file_name().unwrap());
        std::fs::create_dir(other.parent().unwrap())?;
        super::super::tests::original(&path);
        super::super::tests::original(&other);
        desk.lib.entries.write().get_mut(&id).unwrap().path = path.clone();
        let resolved = desk.reveal_path(&id.to_string(), None)?;
        assert_eq!(resolved, path);
        assert!(desk.reveal_path(&other.to_string_lossy(), None).is_err());
        assert!(desk.reveal_path("ref:beatport:1", None).is_err());
        with_shell_item(&resolved, |item| {
            assert!(!item.is_null());
            Ok(())
        })?;
        std::fs::remove_file(&path)?;
        assert!(desk.reveal_path(&id.to_string(), None).is_err());
        Ok(())
    }
}
