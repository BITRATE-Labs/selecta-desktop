//! Windows dialogs this process has open, for agents: message boxes, task
//! dialogs and file pickers. They run outside the WebView, and a modal one
//! on the window thread stops it answering, so they are read and answered
//! here with ordinary window messages from any thread.
use anyhow::{Result, ensure};
use std::{
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM},
    System::Threading::GetCurrentProcessId,
    UI::{Controls::TDM_CLICK_BUTTON, WindowsAndMessaging::*},
};

/// What a task dialog says, and its command button. Windows draws the text
/// itself, so it cannot be read back from the window.
pub struct Said {
    pub title: &'static str,
    pub text: &'static str,
    pub button: (&'static str, i32),
}
static SAID: Mutex<Option<Said>> = Mutex::new(None);
/// Describes a task dialog for as long as it is open.
pub struct Telling;
pub fn telling(said: Said) -> Telling {
    *SAID.lock().unwrap_or_else(|e| e.into_inner()) = Some(said);
    Telling
}
impl Drop for Telling {
    fn drop(&mut self) {
        *SAID.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

#[derive(Debug, Default, Clone)]
pub struct Dialog {
    window: isize,
    pub title: String,
    pub text: String,
    /// Label and control.
    buttons: Vec<(String, isize)>,
    /// Asks for a password: never read or answered for an agent.
    pub secret: bool,
}
impl Dialog {
    pub fn labels(&self) -> Vec<&str> {
        self.buttons.iter().map(|(name, _)| name.as_str()).collect()
    }
    /// Press the button with this label and wait for the dialog to close.
    pub fn answer(&self, label: &str, within: Duration) -> Result<()> {
        ensure!(
            self.press(label),
            "No button \"{label}\". This dialog has: {}",
            self.labels().join(", ")
        );
        let end = Instant::now() + within;
        // SAFETY: a query that accepts any handle.
        while unsafe { IsWindow(self.window as HWND) } != 0 {
            ensure!(
                Instant::now() < end,
                "Pressed \"{label}\", but the dialog is still open. Read GET /dialog again"
            );
            thread::sleep(Duration::from_millis(10));
        }
        Ok(())
    }
    /// False when there is no such button.
    fn press(&self, label: &str) -> bool {
        let Some((_, control)) = self
            .buttons
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(label))
        else {
            return false;
        };
        let said = SAID.lock().unwrap_or_else(|e| e.into_inner());
        let command = said
            .as_ref()
            .filter(|s| s.title == self.title && s.button.0.eq_ignore_ascii_case(label))
            .map(|s| s.button.1);
        // SAFETY: posting to a window that has since closed fails harmlessly.
        unsafe {
            let sent = match command {
                Some(id) => {
                    PostMessageW(self.window as HWND, TDM_CLICK_BUTTON as u32, id as usize, 0)
                }
                None => PostMessageW(*control as HWND, BM_CLICK, 0, 0),
            };
            sent != 0
        }
    }
}

fn text(window: HWND) -> String {
    let mut buf = [0u16; 2048];
    // SAFETY: the buffer outlives the call and its length is passed.
    let n = unsafe { GetWindowTextW(window, buf.as_mut_ptr(), buf.len() as i32) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}
fn class(window: HWND) -> String {
    let mut buf = [0u16; 64];
    // SAFETY: as above.
    let n = unsafe { GetClassNameW(window, buf.as_mut_ptr(), buf.len() as i32) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

unsafe extern "system" fn control(window: HWND, out: LPARAM) -> i32 {
    // SAFETY: `out` is the Dialog `top` passes for this synchronous call.
    let dialog = unsafe { &mut *(out as *mut Dialog) };
    // SAFETY: plain queries on a window handle from the enumeration.
    let (shown, style) = unsafe {
        (
            IsWindowVisible(window) != 0,
            GetWindowLongPtrW(window, GWL_STYLE) as i32,
        )
    };
    if !shown {
        return 1;
    }
    match class(window).as_str() {
        "Edit" if style & ES_PASSWORD != 0 => dialog.secret = true,
        "Static" => {
            let line = text(window);
            if !line.trim().is_empty() {
                if !dialog.text.is_empty() {
                    dialog.text.push('\n');
                }
                dialog.text.push_str(line.trim());
            }
        }
        // Push buttons only, not checkboxes, radio buttons or group boxes.
        "Button"
            if style as u32 & WS_DISABLED == 0
                && matches!(style & BS_TYPEMASK, BS_PUSHBUTTON | BS_DEFPUSHBUTTON) =>
        {
            let name = text(window).replace('&', "");
            if !name.trim().is_empty() {
                dialog
                    .buttons
                    .push((name.trim().to_owned(), window as isize));
            }
        }
        _ => {}
    }
    1
}
unsafe extern "system" fn top(window: HWND, out: LPARAM) -> i32 {
    // SAFETY: `out` is the list `open` passes for this synchronous call.
    let list = unsafe { &mut *(out as *mut Vec<Dialog>) };
    let mut pid = 0;
    // SAFETY: plain queries on a window handle from the enumeration.
    unsafe { GetWindowThreadProcessId(window, &raw mut pid) };
    if pid == unsafe { GetCurrentProcessId() }
        && unsafe { IsWindowVisible(window) } != 0
        && class(window) == "#32770"
    {
        let mut dialog = Dialog {
            window: window as isize,
            title: text(window),
            ..Default::default()
        };
        // SAFETY: the callback borrows `dialog` only during the call.
        unsafe { EnumChildWindows(window, Some(control), &raw mut dialog as LPARAM) };
        if let Some(said) = &*SAID.lock().unwrap_or_else(|e| e.into_inner())
            && said.title == dialog.title
            && dialog.text.is_empty()
        {
            dialog.text = said.text.into();
        }
        list.push(dialog);
    }
    1
}
/// Every open dialog, frontmost first.
pub fn open() -> Vec<Dialog> {
    let mut list = vec![];
    // SAFETY: the callback borrows `list` only during the call.
    unsafe { EnumWindows(Some(top), &raw mut list as LPARAM) };
    list
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{ptr::null, ptr::null_mut, sync::mpsc};
    use windows_sys::{Win32::System::StationsAndDesktops::*, w};

    const SOON: Duration = Duration::from_secs(5);

    /// Runs on its own hidden desktop: nothing shows or takes focus.
    fn hidden(desktop: isize) {
        assert!(unsafe { SetThreadDesktop(desktop as HDESK) } != 0);
    }
    fn first(label: &str) -> Dialog {
        for _ in 0..1200 {
            if let Some(d) = open()
                .into_iter()
                .find(|d| d.labels().iter().any(|l| l.eq_ignore_ascii_case(label)))
            {
                return d;
            }
            thread::sleep(Duration::from_millis(25));
        }
        panic!("no dialog with {label}: {:?}", open());
    }

    #[test]
    fn reads_and_answers_the_close_questions_without_a_pointer() {
        let name: Vec<u16> = format!("SelectaDialogs-{}\0", std::process::id())
            .encode_utf16()
            .collect();
        let desktop = unsafe {
            CreateDesktopW(
                name.as_ptr(),
                null(),
                null(),
                0,
                DESKTOP_CREATEWINDOW
                    | DESKTOP_READOBJECTS
                    | DESKTOP_WRITEOBJECTS
                    | DESKTOP_ENUMERATE,
                null(),
            )
        } as isize;
        assert!(desktop != 0);
        thread::spawn(move || {
            hidden(desktop);
            for (press, want) in [("Cancel", None), ("Close Selecta", Some(false))] {
                let (tx, rx) = mpsc::channel();
                thread::spawn(move || {
                    hidden(desktop);
                    let _ = tx.send(crate::clock_guard::ask_close(null_mut()));
                });
                let d = first("Cancel");
                assert_eq!(d.title, "Selecta");
                assert!(
                    d.text
                        .contains("This will stop playback of all tracks and clear the decks."),
                    "{d:?}"
                );
                assert_eq!(d.labels().len(), 2, "{d:?}");
                assert!(d.answer("Nothing", SOON).is_err());
                d.answer(press, SOON).unwrap();
                assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), want);
            }
            for (press, want) in [("No", IDNO), ("yes", IDYES)] {
                let (tx, rx) = mpsc::channel();
                thread::spawn(move || {
                    hidden(desktop);
                    let _ = tx.send(unsafe {
                        let style = MB_YESNO | MB_HELP;
                        MessageBoxW(null_mut(), w!("Quit?"), w!("Room"), style)
                    });
                });
                let d = first("No");
                assert_eq!((d.title.as_str(), d.text.as_str()), ("Room", "Quit?"));
                // Help leaves the question open, so it is not an answer.
                let open = d.answer("Help", Duration::from_millis(200));
                assert!(open.unwrap_err().to_string().contains("still open"));
                d.answer(press, SOON).unwrap();
                // SAFETY: a query that accepts any handle.
                assert!(unsafe { IsWindow(d.window as HWND) } == 0, "answered early");
                assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), want);
            }
        })
        .join()
        .unwrap();
        unsafe { CloseDesktop(desktop as HDESK) };
    }
}
