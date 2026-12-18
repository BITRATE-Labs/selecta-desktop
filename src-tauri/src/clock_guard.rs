//! Confirm a close that would stop the room. Use a native, parented dialog so
//! the answer doesn't depend on a responsive WebView. No mixer or room locks.
use tauri::Manager;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO, MessageBoxW,
};

pub fn confirm(app: &tauri::AppHandle) -> bool {
    let Some(parent) = app.get_webview_window("main").and_then(|w| w.hwnd().ok()) else {
        return false;
    };
    // SAFETY: the parent is the window making this request. Both strings are
    // static, nul-terminated UTF-16. No or dismissing the dialog keeps it open.
    let answer = unsafe {
        MessageBoxW(
            parent.0,
            windows_sys::w!(
                "This computer is keeping the room in time. Quitting now will stop the mix for the other DJs.\n\nChoose No to stay open. Pass leadership in B2B, or ask someone in the room to choose Lead here if you’ve already left.\n\nQuit and disconnect everyone?"
            ),
            windows_sys::w!("Selecta · Room still running"),
            MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING,
        )
    };
    answer == IDYES
}
