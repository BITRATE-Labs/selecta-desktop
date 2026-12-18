//! Read Windows display preferences without modifying the OS. Only the
//! isolated display rehearsal may resize its own window or set lab zoom.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, PhysicalSize};
use windows::UI::ViewManagement::UISettings;

pub fn metrics(app: &AppHandle) -> Result<Value> {
    let w = app.get_webview_window("main").context("Display closed")?;
    let scale = w.scale_factor()?;
    let text = UISettings::new()
        .and_then(|s| s.TextScaleFactor())
        .ok()
        .filter(|n| n.is_finite() && *n >= 1. && *n <= 2.25);
    let pixels = w.inner_size()?;
    Ok(json!({"scale":scale,"text":text,"width":pixels.width,"height":pixels.height}))
}

pub fn preview(app: &AppHandle, request: &Value) -> Result<Value> {
    let width = request["width"].as_u64().context("Test width")?;
    let height = request["height"].as_u64().context("Test height")?;
    let scale = request["scale"].as_f64().context("Test scale")?;
    ensure!(
        (960..=7680).contains(&width)
            && (480..=4320).contains(&height)
            && (1.0..=5.0).contains(&scale),
        "Invalid display test"
    );
    let w = app
        .get_webview_window("main")
        .context("Test window closed")?;
    if w.is_maximized()? {
        w.unmaximize()?;
    }
    w.set_size(PhysicalSize::new(width as u32, height as u32))?;
    w.set_zoom(scale / w.scale_factor()?)?;
    metrics(app)
}
