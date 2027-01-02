//! The window opens where it was, also after a crash. In display units, which
//! Windows turns into pixels again on the same screen.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

const FILE: &str = "window.json";

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub at: (f64, f64),
    pub size: (f64, f64),
    pub maximized: bool,
}

pub fn saved(root: &Path) -> Option<Place> {
    serde_json::from_slice(&fs::read(root.join(FILE)).ok()?).ok()
}

fn now(w: &tauri::WebviewWindow, last: Option<Place>) -> tauri::Result<Option<Place>> {
    if w.is_minimized()? {
        return Ok(last);
    }
    let maximized = w.is_maximized()?;
    // A full screen says nothing about the window it came from.
    if let (true, Some(last)) = (maximized, last) {
        return Ok(Some(Place { maximized, ..last }));
    }
    let scale = w.scale_factor()?;
    let (at, size) = (w.outer_position()?, w.inner_size()?);
    let units = |x: f64, y: f64| (x / scale, y / scale);
    Ok(Some(Place {
        at: units(at.x.into(), at.y.into()),
        size: units(size.width.into(), size.height.into()),
        maximized,
    }))
}

pub fn keep(w: &tauri::WebviewWindow, root: &Path) {
    let last = saved(root);
    if let Ok(Some(place)) = now(w, last)
        && last != Some(place)
        && let Ok(bytes) = serde_json::to_vec(&place)
    {
        let _ = fs::write(root.join(FILE), bytes);
    }
}

pub fn follow(w: tauri::WebviewWindow, root: PathBuf) -> std::io::Result<()> {
    std::thread::Builder::new()
        .name("window-place".into())
        .spawn(move || {
            while !crate::invite::left() {
                keep(&w, &root);
                std::thread::sleep(Duration::from_secs(2));
            }
        })
        .map(drop)
}
