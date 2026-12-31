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
    Menu,
    ContextMenu,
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

#[tauri::command]
pub fn caption(window: WebviewWindow, action: Action) -> Result<bool, String> {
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
        Menu | ContextMenu => {
            #[cfg(windows)]
            system_menu(&window, matches!(action, ContextMenu))?;
            return Ok(false);
        }
    };
    result.map(|_| false).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn system_menu(window: &WebviewWindow, at_pointer: bool) -> Result<(), String> {
    use windows_sys::Win32::{
        Foundation::POINT,
        UI::WindowsAndMessaging::{
            EnableMenuItem, GetCursorPos, GetSystemMenu, IsZoomed, MF_BYCOMMAND, MF_ENABLED,
            MF_GRAYED, PostMessageW, SC_CLOSE, SC_MAXIMIZE, SC_MOVE, SC_RESTORE, SC_SIZE,
            SetMenuDefaultItem, TPM_RETURNCMD, TPM_RIGHTBUTTON, TrackPopupMenu, WM_SYSCOMMAND,
        },
    };
    let origin = window.inner_position().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let mut point = POINT {
        x: origin.x,
        y: origin.y + (32. * scale).round() as i32,
    };
    let handle = window.hwnd().map_err(|e| e.to_string())?.0;
    // Synchronous Tauri commands run on the window thread. The OS owns the
    // window's menu. Only dispatch the item Windows actually returned.
    unsafe {
        let menu = GetSystemMenu(handle, 0);
        if menu.is_null() {
            return Err("Windows could not open the window menu.".into());
        }
        if at_pointer {
            GetCursorPos(&mut point);
        }
        let zoomed = IsZoomed(handle) != 0;
        for (id, enabled) in [
            (SC_RESTORE, zoomed),
            (SC_SIZE, !zoomed),
            (SC_MOVE, !zoomed),
            (SC_MAXIMIZE, !zoomed),
        ] {
            EnableMenuItem(
                menu,
                id,
                MF_BYCOMMAND | if enabled { MF_ENABLED } else { MF_GRAYED },
            );
        }
        SetMenuDefaultItem(menu, SC_CLOSE, 0);
        let command = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            0,
            handle,
            std::ptr::null(),
        );
        if command > 0 {
            PostMessageW(handle, WM_SYSCOMMAND, command as usize, 0);
        }
    }
    Ok(())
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
