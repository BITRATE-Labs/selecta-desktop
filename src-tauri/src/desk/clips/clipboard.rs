//! The only data put on the clipboard is a single local file drop. Use the
//! real app window as owner. A lab run validates the native DROPFILES handle
//! without reading or changing any Windows clipboard.
use anyhow::{Result, bail, ensure};
use std::{os::windows::ffi::OsStrExt, path::Path, ptr};
use windows_sys::Win32::{
    Foundation::{GlobalFree, HGLOBAL, HWND},
    System::{
        DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData},
        Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
    },
    UI::Shell::DragQueryFileW,
};

struct DropData(HGLOBAL);
impl Drop for DropData {
    fn drop(&mut self) {
        // SAFETY: only the failure or isolated validation path still owns this handle.
        if !self.0.is_null() {
            unsafe {
                GlobalFree(self.0);
            }
        }
    }
}
pub(super) fn copy(path: &Path, window: isize, lab: bool) -> Result<()> {
    ensure!(path.is_absolute() && window != 0, "No clip window");
    let file: Vec<u16> = path.as_os_str().encode_wide().collect();
    ensure!(!file.contains(&0), "Invalid clip path");
    // DROPFILES has five 32-bit fields followed by a double-NUL terminated
    // UTF-16 list. pFiles=20 and fWide=TRUE.
    let header = [20u32, 0, 0, 0, 1];
    let mut words = file.clone();
    words.extend([0u16, 0]);
    // SAFETY: the allocation fits header + UTF-16 payload. We unlock the
    // handle before shell validation and give ownership to Windows only on success.
    unsafe {
        let mut data = DropData(GlobalAlloc(GMEM_MOVEABLE, 20 + words.len() * 2));
        ensure!(!data.0.is_null(), "Could not reserve a file drop");
        let p = GlobalLock(data.0).cast::<u8>();
        ensure!(!p.is_null(), "Could not prepare the clip");
        ptr::copy_nonoverlapping(header.as_ptr().cast::<u8>(), p, 20);
        ptr::copy_nonoverlapping(words.as_ptr().cast::<u8>(), p.add(20), words.len() * 2);
        GlobalUnlock(data.0);
        let mut readback = vec![0u16; file.len() + 1];
        let n = DragQueryFileW(data.0, 0, readback.as_mut_ptr(), readback.len() as u32);
        ensure!(
            n as usize == file.len() && readback[..file.len()] == file,
            "Could not prepare a file for pasting"
        );
        if lab {
            return Ok(());
        }
        for _ in 0..6 {
            if OpenClipboard(window as HWND) != 0 {
                let copied = EmptyClipboard() != 0 && !SetClipboardData(15, data.0).is_null();
                if copied {
                    data.0 = ptr::null_mut();
                }
                CloseClipboard();
                ensure!(
                    copied,
                    "File saved. Windows couldn't copy it. Try Copy file."
                );
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(18));
        }
    }
    bail!("File saved. The clipboard is busy. Try Copy file.")
}
