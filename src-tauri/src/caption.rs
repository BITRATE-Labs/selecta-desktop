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
    /// Answers to the tray prompt. `true` stops asking when idle.
    KeepInTray(bool),
    Quit,
}

#[tauri::command]
pub fn caption(window: WebviewWindow, action: Action) -> Result<bool, String> {
    use Action::*;
    let result = match action {
        // The lab locates only its own windows by PID and rehearsal title.
        RoomTitle(_)
            if window
                .title()
                .is_ok_and(|title| title.ends_with(" | isolated rehearsal")) =>
        {
            return Ok(true);
        }
        RoomTitle(name) => {
            let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
            let base = concat!("Selecta ", env!("CARGO_PKG_VERSION"));
            let title = if name.is_empty() {
                base.to_owned()
            } else {
                format!("{name} | {base}")
            };
            window.set_title(&title)
        }
        Maximized => return window.is_maximized().map_err(|e| e.to_string()),
        Minimized => return window.is_minimized().map_err(|e| e.to_string()),
        Minimize => window.minimize(),
        Toggle => {
            if window.is_maximized().map_err(|e| e.to_string())? {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }
        Drag => window.start_dragging(),
        // Go through CloseRequested, including the clock guard and recording flush.
        Close => window.close(),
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

#[cfg(windows)]
pub fn behind_desktop_work(window: &WebviewWindow) -> tauri::Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos,
    };
    // The handle belongs to the just-created rehearsal window. Keep normal
    // application windows and keyboard focus above an automated run.
    unsafe {
        SetWindowPos(
            window.hwnd()?.0,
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
