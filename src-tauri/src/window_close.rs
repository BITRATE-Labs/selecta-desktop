//! Keep decisions in the window process that owns the tray prompt. A
//! cancelled close leaves the original desk and update controls usable.
use crate::{
    Desk, clock_guard, profiles,
    tray::{self, Answer, Step},
    updates,
};
use selecta_room::logs;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::Manager;

fn confirmed(app: &tauri::AppHandle, desk: &Desk, step: Step) -> bool {
    if step == Step::Ask {
        return false;
    }
    // The room warning comes last, so its answer is always final.
    if selecta_room::stage::keeping_time_for_others() {
        return clock_guard::confirm(app);
    }
    if step != Step::Confirm {
        return true;
    }
    let Some(remember) = clock_guard::confirm_close(app) else {
        return false;
    };
    if remember && !desk.preferences.get().keep_in_tray {
        desk.preferences
            .change(selecta_desk::preferences::Choice::ConfirmClose, false);
    }
    true
}

/// Some(true) keeps the tray, Some(false) quits and None stays in the window.
fn decide(app: &tauri::AppHandle, desk: &Desk, shown: &mut Vec<&'static str>) -> Option<bool> {
    // The agent API names what it cuts off. It never leaves the tray icon.
    if desk.agent_quitting() {
        return Some(false);
    }
    let answer = desk.closing.lock().take();
    let active = desk.active();
    let mut prefs = desk.preferences.get();
    if crate::candidate::active() {
        // A separate tray process would otherwise open the installed profile.
        prefs.keep_in_tray = false;
    }
    let mut step = tray::plan(desk.updates.restarting(), &prefs, &active, shown, answer);
    if step == Step::Ask && !(desk.window_answers() && tray::ask(app, &active)) {
        // A window that cannot show the prompt can still be closed.
        step = Step::Confirm;
    }
    *shown = active;
    if !confirmed(app, desk, step) {
        desk.updates.keep_running();
        return None;
    }
    let keep = step == Step::Leave { tray: true };
    if keep && answer == Some(Answer::Tray { silence: true }) {
        desk.preferences
            .change(selecta_desk::preferences::Choice::TrayAsk, false);
    }
    Some(keep)
}

// Hold both handoff locks across the events that stop devices, save the
// profile and finally start a new process.
struct Shutdown {
    window_lock: Option<fs::File>,
    tray_lock: Option<fs::File>,
    profiles: Arc<profiles::Profiles>,
    desk: Arc<Desk>,
    stay: bool,
    saved: bool,
    shown: Vec<&'static str>,
}

impl Shutdown {
    fn allow_close(&mut self, app: &tauri::AppHandle) -> bool {
        if let Some(allow) = self.profiles.closing(&self.desk, app) {
            self.desk.updates.keep_running();
            self.stay = false;
            return allow;
        }
        if !self.desk.qa.is_empty() {
            return true;
        }
        if self.desk.updates.restarting()
            && let Err(error) = self.desk.check_update_restart()
        {
            self.desk.updates.keep_running();
            self.desk.warn(error.to_string());
            return false;
        }
        let Some(stay) = decide(app, &self.desk, &mut self.shown) else {
            return false;
        };
        self.stay = stay;
        true
    }

    fn stop(&mut self, app: &tauri::AppHandle) {
        crate::invite::leaving();
        self.stay &= !tray::shutting_down();
        if self.stay {
            self.tray_lock = tray::hold(&self.profiles.base).ok();
        }
        let desk = &self.desk;
        desk.leave_computers();
        desk.stop_beatport();
        desk.cancel_grids();
        desk.headset.stop();
        desk.stop_stage();
        desk.midi.shutdown(desk);
        desk.leave_selecta();
        self.saved = profiles::finish(desk, self.profiles.restarting());
        if let Some(w) = app.get_webview_window("main") {
            if desk.qa.is_empty() {
                crate::placement::keep(&w, &desk.root);
            }
            let _ = w.hide();
        }
    }

    fn finish(&mut self, program: &Path) {
        if self.profiles.restarting() && !tray::shutting_down() {
            if let Err(e) = self
                .profiles
                .restart(&self.desk, self.window_lock.take(), self.saved)
            {
                logs::line(&format!("Opening profile failed. {e:#}"));
                rfd::MessageDialog::new()
                    .set_title("Selecta")
                    .set_description(e.to_string())
                    .show();
            }
            return;
        }
        drop(self.window_lock.take());
        match self.desk.updates.relaunch() {
            Ok(true) => logs::line("updates restart: opening the staged version"),
            Ok(false) if self.stay && !tray::shutting_down() => {
                drop(self.tray_lock.take());
                if let Err(e) = updates::open_tray(program) {
                    logs::line(&format!("tray: could not start. {e}"));
                }
            }
            Ok(false) => {}
            Err(e) => logs::line(&format!("updates restart failed. {e:#}")),
        }
    }
}

pub(crate) fn run(
    app: tauri::App,
    program: PathBuf,
    profiles: Arc<profiles::Profiles>,
    window_lock: Option<fs::File>,
) {
    let mut held = Some((profiles, window_lock));
    let mut closing = None;
    app.run(move |app, event| {
        // The first event comes once the window and its desk are there.
        let closing = closing.get_or_insert_with(|| {
            let (profiles, window_lock) = held.take().expect("one shutdown");
            Shutdown {
                desk: app.state::<Arc<Desk>>().inner().clone(),
                profiles,
                window_lock,
                tray_lock: None,
                stay: false,
                saved: false,
                shown: vec![],
            }
        });
        match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } if label == "main" => {
                if !closing.allow_close(app) {
                    api.prevent_close();
                }
            }
            tauri::RunEvent::ExitRequested { .. } => closing.stop(app),
            tauri::RunEvent::Exit => closing.finish(&program),
            _ => {}
        }
    });
}
