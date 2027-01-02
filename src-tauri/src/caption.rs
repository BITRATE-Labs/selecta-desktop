//! Only the main webview can request operations on its own window.
use crate::{desk::Desk, tray::Answer};
use std::sync::Arc;
use tauri::{Manager, WebviewWindow};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    RoomTitle(String),
    Maximized,
    Minimized,
    Minimize,
    Toggle,
    Drag,
    Move,
    Size,
    Close,
    /// Flash the taskbar button until the window comes to the front. Silent.
    Attention,
    /// Answers to the tray prompt. `true` stops asking when idle.
    KeepInTray(bool),
    Quit,
}

fn rehearsal(window: &WebviewWindow) -> bool {
    window
        .title()
        .is_ok_and(|title| title.ends_with(" | isolated rehearsal"))
}

fn room_title(name: &str) -> String {
    let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
    let base = concat!("Selecta ", env!("CARGO_PKG_VERSION"));
    if name.is_empty() {
        base.to_owned()
    } else {
        format!("{name} | {base}")
    }
}

fn toggle(window: &WebviewWindow) -> tauri::Result<()> {
    let result = if window.is_maximized()? {
        window.unmaximize()
    } else {
        window.maximize()
    };
    #[cfg(windows)]
    if rehearsal(window) {
        let _ = behind_desktop_work(window);
    }
    result
}

// Async, like every command: a synchronous one runs inside a WebView2 event on
// the window's thread, and no reply or picture arrives until it returns.
#[tauri::command]
pub async fn caption(window: WebviewWindow, action: Action) -> Result<bool, String> {
    use Action::*;
    let result = match action {
        // The lab locates only its own windows by PID and rehearsal title.
        RoomTitle(_) if rehearsal(&window) => return Ok(true),
        RoomTitle(name) => window.set_title(&room_title(&name)),
        Maximized => return window.is_maximized().map_err(|e| e.to_string()),
        Minimized => return window.is_minimized().map_err(|e| e.to_string()),
        Minimize => window.minimize(),
        Toggle => toggle(&window),
        Drag => window.start_dragging(),
        // Go through CloseRequested, including the clock guard and recording flush.
        Attention => window.request_user_attention(Some(tauri::UserAttentionType::Informational)),
        Close => window.close().inspect_err(|_| {
            window.state::<Arc<Desk>>().updates.keep_running();
        }),
        KeepInTray(_) | Quit => {
            // The same CloseRequested path. It reads this answer once.
            *window.state::<Arc<Desk>>().closing.lock() = Some(match action {
                KeepInTray(silence) => Answer::Tray { silence },
                _ => Answer::Quit,
            });
            window.close()
        }
        #[cfg(windows)]
        Move => system_command(
            &window,
            windows_sys::Win32::UI::WindowsAndMessaging::SC_MOVE,
        ),
        #[cfg(windows)]
        Size => system_command(
            &window,
            windows_sys::Win32::UI::WindowsAndMessaging::SC_SIZE,
        ),
        #[cfg(not(windows))]
        Move | Size => Ok(()),
    };
    result.map(|_| false).map_err(|e| e.to_string())
}

/// Move and Size from the window menu. Posted, so Windows runs its loop from the
/// window's own messages, where replies go on.
#[cfg(windows)]
fn system_command(window: &WebviewWindow, command: u32) -> tauri::Result<()> {
    use windows_sys::Win32::UI::{
        Input::KeyboardAndMouse::SetFocus,
        Shell::SetWindowSubclass,
        WindowsAndMessaging::{PostMessageW, WM_SYSCOMMAND},
    };
    let handle = window.hwnd()?.0 as isize;
    window.run_on_main_thread(move || {
        let handle = handle as _;
        // SAFETY: on the window's own thread. All of it fails harmlessly for a
        // window that has since closed.
        unsafe {
            SetWindowSubclass(handle, Some(keys_for_loop), 1, 0);
            SetFocus(handle);
            PostMessageW(handle, WM_SYSCOMMAND, command as usize, 0);
        }
    })
}

/// The loop reads arrow keys, Enter and Escape from this window, so it has the
/// focus until the loop ends and not the page.
#[cfg(windows)]
unsafe extern "system" fn keys_for_loop(
    window: windows_sys::Win32::Foundation::HWND,
    message: u32,
    w: usize,
    l: isize,
    id: usize,
    _: usize,
) -> isize {
    use windows_sys::Win32::UI::{
        Input::KeyboardAndMouse::GetFocus,
        Shell::{DefSubclassProc, RemoveWindowSubclass},
        WindowsAndMessaging::{SendMessageW, WM_SETFOCUS, WM_SYSCOMMAND},
    };
    // The WebView's own handler would give the focus straight back to the page.
    if message == WM_SETFOCUS {
        return 0;
    }
    // SAFETY: Windows calls this on the window's thread with its own arguments.
    unsafe {
        let result = DefSubclassProc(window, message, w, l);
        if message == WM_SYSCOMMAND {
            // The loop is over. Now that handler may have it.
            RemoveWindowSubclass(window, Some(keys_for_loop), id);
            if GetFocus() == window {
                SendMessageW(window, WM_SETFOCUS, 0, 0);
            }
        }
        result
    }
}

#[cfg(windows)]
pub fn taskbar_icon(window: &WebviewWindow) -> tauri::Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GWLP_HINSTANCE, GetWindowLongPtrW, ICON_BIG, IDI_APPLICATION, LoadIconW, SendMessageW,
        WM_SETICON,
    };
    let hwnd = window.hwnd()?.0;
    // Tauri sets the small icon. The large icon for Alt+Tab and the taskbar
    // is the shared icon resource in our own executable (tauri-winres 32512).
    unsafe {
        let module = GetWindowLongPtrW(hwnd, GWLP_HINSTANCE) as *mut std::ffi::c_void;
        if !module.is_null() {
            let icon = LoadIconW(module, IDI_APPLICATION);
            if !icon.is_null() {
                SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon as isize);
            }
        }
    }
    Ok(())
}

/// Keeps every window of this thread from taking the focus. Tauri activates a
/// window whenever it shows or maximizes it, whatever its styles say.
#[cfg(windows)]
pub fn refuse_focus() {
    use windows_sys::Win32::{
        System::Threading::GetCurrentThreadId,
        UI::WindowsAndMessaging::{CallNextHookEx, HCBT_ACTIVATE, SetWindowsHookExW, WH_CBT},
    };
    unsafe extern "system" fn hook(code: i32, w: usize, l: isize) -> isize {
        if code == HCBT_ACTIVATE as i32 {
            return 1;
        }
        unsafe { CallNextHookEx(std::ptr::null_mut(), code, w, l) }
    }
    // Nobody else's focus is there, and a move or a size needs it.
    #[cfg(test)]
    if crate::window_thread::hidden() {
        return;
    }
    // Lives as long as the rehearsal's window thread.
    unsafe {
        SetWindowsHookExW(
            WH_CBT,
            Some(hook),
            std::ptr::null_mut(),
            GetCurrentThreadId(),
        )
    };
}

#[cfg(windows)]
pub fn behind_desktop_work(window: &WebviewWindow) -> tauri::Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetWindowLongPtrW, HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SetWindowLongPtrW, SetWindowPos, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };
    window.set_skip_taskbar(true)?;
    let hwnd = window.hwnd()?.0;
    // The handle belongs to the just-created rehearsal window. Keep normal
    // application windows and keyboard focus above an automated run, and the
    // run out of Alt+Tab and the taskbar. It stays visible, so it draws as usual.
    // Tauri resets these styles when it shows or maximizes a window: call this last.
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & !(WS_EX_APPWINDOW as isize);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | WS_EX_TOOLWINDOW as isize);
        SetWindowPos(
            hwnd,
            HWND_BOTTOM,
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_ignore_controls_and_limit_names_by_character() {
        let base = concat!("Selecta ", env!("CARGO_PKG_VERSION"));
        assert_eq!(room_title("\r\n"), base);
        assert_eq!(room_title("A\tB"), format!("AB | {base}"));
        let long = "\u{e9}".repeat(42);
        assert_eq!(
            room_title(&long),
            format!("{} | {base}", "\u{e9}".repeat(40))
        );
    }
}
