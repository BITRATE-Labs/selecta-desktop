//! Construct the main window and attach native input before showing a rehearsal.
use crate::{Desk, placement};
#[cfg(windows)]
use crate::{caption, desk, explorer};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub(super) fn display_trial(qa: &str) -> bool {
    matches!(
        qa,
        "displays-one"
            | "beatport-one"
            | "faders-one"
            | "tools-one"
            | "resize-one"
            | "resize-review"
            | "motion-one"
            | "set-pass-one"
            | "set-pass-review"
            | "tempo-one"
            | "tempo-art"
            | "tempo-review"
            | "tracklist-one"
            | "mapping-one"
            | "mapping-review"
    )
}

fn open_setup(qa: &str, root: &Path) -> bool {
    (qa.is_empty() || qa == "profiles-one") && crate::profiles::has_seed(root)
}

fn sizes(qa: &str) -> (bool, bool) {
    (qa == "small", display_trial(qa) || qa == "look")
}

pub(super) fn open(
    app: &tauri::App,
    data: PathBuf,
    root: &Path,
    qa: &str,
    initial: Option<crate::invite::Activation>,
) -> tauri::Result<WebviewWindow> {
    let trial = !qa.is_empty();
    let file_lab = qa == "drops-one";
    let scrub_lab = qa == "replay-one";
    let (small, resize_lab) = sizes(qa);
    #[cfg(windows)]
    if trial {
        caption::refuse_focus();
    }
    // Leave editing, accessibility and application bindings to the desk.
    let frame = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .browser_accelerator_keys(false)
        .devtools(false)
        .general_autofill_enabled(false);
    #[cfg(windows)]
    let frame = frame.initialization_script(explorer::script(app));
    let frame = if open_setup(qa, root) {
        frame.initialization_script(
            "if(window === window.top) window.__SELECTA_WINDOW_SETUP__ = true",
        )
    } else {
        frame
    };
    let frame = if let Some(target) = initial {
        let fragment = target.fragment();
        frame.initialization_script(format!(
            "if(window===window.top) history.replaceState(null,'','#{fragment}')"
        ))
    } else {
        frame
    };
    let block = format!("{}({file_lab},{scrub_lab});", include_str!("lab-input.js"));
    // Nobody else's input is there, and the menus need the test's own.
    #[cfg(all(test, windows))]
    let block = if crate::window_thread::hidden() {
        String::new()
    } else {
        block
    };
    let frame = if trial {
        frame.initialization_script(block)
                    .additional_browser_args("--disable-features=msEdgeSidebarV2,msWebOOUI,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-background-networking --disable-renderer-backgrounding --disable-background-timer-throttling --no-first-run")
    } else {
        frame.additional_browser_args("--disable-features=msEdgeSidebarV2,msWebOOUI --disable-background-networking --disable-renderer-backgrounding --disable-background-timer-throttling --no-first-run")
    };
    let (width, height) = if small { (1010., 650.) } else { (1360., 900.) };
    // Half, and a quarter, of a 1920 x 1080 screen at 125%.
    let saved = qa.is_empty().then(|| placement::saved(root)).flatten();
    let (width, height) = saved.map_or((width, height), |p| p.size);
    let (min_width, min_height) = if resize_lab {
        (420., 300.)
    } else {
        (760., 400.)
    };
    let w = frame
        .data_directory(data)
        .decorations(false)
        .shadow(true)
        .title(format!(
            concat!("Selecta ", env!("CARGO_PKG_VERSION"), "{}"),
            if crate::candidate::active() {
                " | Candidate"
            } else if trial {
                " | isolated rehearsal"
            } else {
                ""
            }
        ))
        .inner_size(width, height)
        .min_inner_size(min_width, min_height)
        // The page's own colour (style.css), so nothing flashes when it arrives.
        .background_color(tauri::window::Color(9, 11, 15, 255))
        .disable_drag_drop_handler()
        .maximized(saved.is_some_and(|p| p.maximized));
    let w = match saved {
        Some(p) => w.position(p.at.0, p.at.1),
        None => w.center(),
    };
    let w = w
        .focused(!trial)
        // A rehearsal window appears once it can stay out of Alt+Tab.
        .visible(!trial)
        .build()?;
    if !trial && saved.is_none() {
        place(&w, small, resize_lab, false)?;
    }
    Ok(w)
}

/// Native input and the rest that needs the desk, before a rehearsal is shown.
pub(super) fn connect(w: &WebviewWindow, app: &tauri::App, desk: &Arc<Desk>) -> tauri::Result<()> {
    #[cfg(windows)]
    attach(w, desk)?;
    desk.beatport_window(app.handle());
    if !desk.qa.is_empty() {
        let (small, resize_lab) = sizes(&desk.qa);
        place(w, small, resize_lab, true)?;
    }
    Ok(())
}

#[cfg(windows)]
fn attach(w: &WebviewWindow, desk: &Arc<Desk>) -> tauri::Result<()> {
    caption::taskbar_icon(w)?;
    crate::desktop_input::attach(w, !desk.qa.is_empty())?;
    explorer::attach(w, desk.drops.clone())?;
    desk::camera::attach(w, desk)?;
    explorer::allow_microphone(w)?;
    explorer::watch_processes(w)
}

fn place(w: &WebviewWindow, small: bool, resize_lab: bool, trial: bool) -> tauri::Result<()> {
    if let Some(monitor) = w.current_monitor()? {
        let area = monitor.work_area();
        let dpi = monitor.scale_factor();
        if !small
            && !resize_lab
            && (area.size.width as f64 / dpi < 1390. || area.size.height as f64 / dpi < 955.)
        {
            w.maximize()?
        }
    }
    if trial {
        w.show()?
    }
    #[cfg(windows)]
    if trial {
        caption::behind_desktop_work(w)?;
    }
    Ok(())
}
