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

/// None keeps the app open. Only a confirmed quit can save the checkbox.
pub fn confirm_close(app: &tauri::AppHandle) -> Option<bool> {
    ask_close(app.get_webview_window("main")?.hwnd().ok()?.0)
}
pub(crate) fn ask_close(parent: *mut std::ffi::c_void) -> Option<bool> {
    use windows_sys::Win32::UI::{
        Controls::{
            TASKDIALOG_BUTTON, TASKDIALOGCONFIG, TDCBF_CANCEL_BUTTON,
            TDF_ALLOW_DIALOG_CANCELLATION, TDF_POSITION_RELATIVE_TO_WINDOW, TaskDialogIndirect,
        },
        WindowsAndMessaging::IDCANCEL,
    };
    let _told = crate::dialogs::telling(crate::dialogs::Said {
        title: "Selecta",
        text: "Close Selecta? Playback stops and any recording is saved. Loaded decks will be cleared.",
        button: ("Close Selecta", 100),
    });
    let quit = TASKDIALOG_BUTTON {
        nButtonID: 100,
        pszButtonText: windows_sys::w!("Close Selecta"),
    };
    let config = TASKDIALOGCONFIG {
        cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: parent,
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW,
        dwCommonButtons: TDCBF_CANCEL_BUTTON,
        pszWindowTitle: windows_sys::w!("Selecta"),
        pszMainInstruction: windows_sys::w!("Close Selecta?"),
        pszContent: windows_sys::w!(
            "Playback stops and any recording is saved. Loaded decks will be cleared."
        ),
        cButtons: 1,
        pButtons: &quit,
        nDefaultButton: IDCANCEL,
        pszVerificationText: windows_sys::w!("Don't show this again"),
        ..Default::default()
    };
    let (mut answer, mut checked) = (0, 0);
    // SAFETY: the synchronous dialog borrows a live parent, button and output
    // slots for this call. All text is static, NUL-terminated UTF-16.
    let result =
        unsafe { TaskDialogIndirect(&config, &mut answer, std::ptr::null_mut(), &mut checked) };
    if result < 0 {
        // Keep closing possible if Windows cannot create a task dialog.
        let answer = unsafe {
            MessageBoxW(
                parent,
                windows_sys::w!("Close Selecta?"),
                windows_sys::w!("Selecta"),
                MB_YESNO | MB_DEFBUTTON2,
            )
        };
        return (answer == IDYES).then_some(false);
    }
    (answer == 100).then_some(checked != 0)
}
