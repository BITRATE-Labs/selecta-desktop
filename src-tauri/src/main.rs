#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod analytics;
mod art;
mod audio;
mod caption;
mod clock_guard;
mod desk;
mod display;
mod exchange;
#[cfg(windows)]
mod explorer;
mod flags;
mod headset;
mod https;
mod invite;
mod logs;
mod midi;
mod oauth;
mod protected;
mod services;
mod soundcloud;
mod updates;
mod usage;
use desk::Desk;
use serde_json::Value;
use std::{env, fs, path::PathBuf, sync::Arc};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
async fn library_index(
    state: tauri::State<'_, Arc<Desk>>,
    epoch: u64,
) -> Result<tauri::ipc::Response, String> {
    let bytes = state.native_index(epoch).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || tauri::ipc::Response::new(bytes.as_ref().clone()))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn waveform(
    state: tauri::State<'_, Arc<Desk>>,
    id: selecta_engine::Id,
) -> Result<tauri::ipc::Response, String> {
    let desk = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        desk.waveform(id)
            .map(tauri::ipc::Response::new)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn part_window(
    state: tauri::State<'_, Arc<Desk>>,
    query: selecta_engine::detail::WaveRegion,
) -> Result<tauri::ipc::Response, String> {
    let desk = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        desk.part_window(query)
            .map(tauri::ipc::Response::new)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn transport_view(
    state: tauri::State<'_, Arc<Desk>>,
) -> Result<Option<desk::motion::Motion>, String> {
    Ok(state.motion())
}

#[tauri::command]
async fn headset_pixels(
    state: tauri::State<'_, Arc<Desk>>,
    last: u64,
) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(state.headset.pixels(last)))
}

#[tauri::command]
async fn request(
    state: tauri::State<'_, Arc<Desk>>,
    req: Value,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    if req["cmd"] == "log" {
        return logs::command(&req);
    }
    let desk = state.inner().clone();
    if req["cmd"] == "clip_copy" {
        let window = app
            .get_webview_window("main")
            .ok_or("No clip window")?
            .hwnd()
            .map_err(|e| e.to_string())?
            .0 as isize;
        return tauri::async_runtime::spawn_blocking(move || {
            desk.copy_excerpt(&req, window)
                .map_err(|e| format!("{e:#}"))
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    if req["cmd"] == "pick_native" {
        let ticket = desk.reserve_native(&req).map_err(|e| e.to_string())?;
        return tauri::async_runtime::spawn_blocking(move || {
            desk.pick_native(&req, ticket).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    if req["cmd"] == "diagnostics" {
        let display = display::metrics(&app).ok();
        return tauri::async_runtime::spawn_blocking(move || {
            desk.diagnostics(&req, display).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    if req["cmd"] == "display" {
        return display::metrics(&app).map_err(|e| format!("{e:#}"));
    }
    if req["cmd"] == "stage" {
        // The stage page ships inside the app; serve it from the same assets.
        let resolver = app.asset_resolver();
        let assets = Arc::new(move |path: &str| {
            let a = resolver.get(path.to_owned())?;
            Some((a.bytes, a.mime_type))
        });
        return desk.stage(&req, assets, app).map_err(|e| format!("{e:#}"));
    }
    if matches!(
        desk.qa.as_str(),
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
    ) && req["cmd"] == "qa_screen"
    {
        return display::preview(&app, &req).map_err(|e| format!("{e:#}"));
    }
    if !desk.qa.is_empty() {
        match req["cmd"].as_str() {
            Some("qa_guard") if desk.qa.starts_with("roles-") => {
                return Ok(Value::Bool(selecta_room::stage::keeping_time_for_others()));
            }
            Some("qa_result") => {
                let result =
                    serde_json::to_vec_pretty(&req["result"]).map_err(|e| e.to_string())?;
                fs::write(desk.root.join(format!("{}.json", desk.qa)), result)
                    .map_err(|e| e.to_string())?;
                return Ok(Value::Null);
            }
            Some("qa_exit") => {
                app.exit(0);
                return Ok(Value::Null);
            }
            _ => (),
        }
    }
    // Input and readbacks only touch memory and nonblocking queues. Keep
    // them out of the file/decode worker pool when other jobs are in flight.
    if matches!(
        req["cmd"].as_str(),
        Some("control" | "phones" | "snapshot" | "shown" | "qa_arm" | "qa_read")
    ) {
        return desk.dispatch(req).map_err(|e| format!("{e:#}"));
    }
    tauri::async_runtime::spawn_blocking(move || desk.dispatch(req).map_err(|e| format!("{e:#}")))
        .await
        .map_err(|e| e.to_string())?
}

fn launch() -> anyhow::Result<()> {
    let args: Vec<_> = env::args_os().collect();
    let exe = env::current_exe()?;
    let app_dir = exe.parent().unwrap().to_path_buf();
    let (root, qa) = if args.len() == 4 && args[1] == "--lab" {
        let scenario = args[3].to_string_lossy().to_string();
        if scenario == "update-channel" {
            return updates::report_channel(&PathBuf::from(&args[2]));
        }
        anyhow::ensure!(
            matches!(
                scenario.as_str(),
                "fresh"
                    | "look"
                    | "meters-one"
                    | "libraries-one"
                    | "libraries-restart"
                    | "replay-one"
                    | "drops-one"
                    | "internet-one"
                    | "internet-two"
                    | "pointers-host"
                    | "pointers-friend"
                    | "resume"
                    | "beatport-one"
                    | "beatport-review"
                    | "beatport-index-one"
                    | "beatport-index-review"
                    | "beatport-index-variants"
                    | "beatport-fault"
                    | "beatport-sync"
                    | "flx10"
                    | "flx10-resume"
                    | "flx10-plus"
                    | "flx10-restart"
                    | "flx-models"
                    | "flx-models-resume"
                    | "preview"
                    | "four"
                    | "restore"
                    | "small"
                    | "circle-one"
                    | "circle-two"
                    | "circle-three"
                    | "circle-four"
                    | "circle-review"
                    | "roles-one"
                    | "roles-two"
                    | "roles-three"
                    | "roles-four"
                    | "roles-five"
                    | "monitor-one"
                    | "displays-one"
                    | "faders-one"
                    | "group-one"
                    | "group-review"
                    | "group-damaged"
                    | "group-revoked"
                    | "rates-44-host"
                    | "rates-44-friend"
                    | "rates-48-host"
                    | "rates-48-friend"
                    | "tools-one"
                    | "resize-one"
                    | "resize-review"
                    | "motion-one"
                    | "set-pass-one"
                    | "set-pass-review"
                    | "tempo-one"
                    | "tempo-art"
                    | "tempo-review"
                    | "tempo-grip"
                    | "tracklist-one"
                    | "auto-drop-one"
                    | "auto-drop-review"
                    | "auto-one"
                    | "auto-review"
                    | "auto-empty"
                    | "mapping-one"
                    | "mapping-review"
                    | "diagnostics-one"
                    | "updates-one"
                    | "updates-review"
                    | "connections-one"
                    | "connections-review"
                    | "cuts-one"
                    | "cuts-review"
                    | "cuts-host"
                    | "cuts-friend"
                    | "usage-start"
                    | "usage-again"
                    | "usage-off"
                    | "quad-host"
                    | "quad-friend"
                    | "setroom20-beat-host"
                    | "setroom20-beat-friend"
                    | "setroompilot-beat-host"
                    | "setroompilot-beat-friend"
                    | "setroompilot-beat-recovery-host"
                    | "setroompilot-beat-recovery-friend"
                    | "set20-beat-solo"
                    | "setpilot-beat-solo"
                    | "setroom20-short-host"
                    | "setroom20-short-friend"
                    | "setroompilot-short-host"
                    | "setroompilot-short-friend"
                    | "setroom20-extra-host"
                    | "setroom20-extra-friend"
                    | "setroompilot-extra-host"
                    | "setroompilot-extra-friend"
                    | "setroom20-host"
                    | "setroom20-friend"
                    | "setroompilot-host"
                    | "setroompilot-friend"
                    | "set20-host"
                    | "set20-friend"
                    | "set20-solo"
                    | "setpilot-host"
                    | "setpilot-friend"
                    | "setpilot-solo"
                    | "probe"
                    | "host"
                    | "friend"
                    | "response"
                    | "controls"
                    | "instruments"
                    | "fx"
                    | "importxml"
                    | "relink"
                    | "duet-room-host"
                    | "duet-room-friend"
                    | "duet-room-beat-host"
                    | "duet-room-beat-friend"
                    | "duet-room-flx10-host"
                    | "duet-room-flx10-friend"
                    | "flip-room-host"
                    | "flip-room-friend"
                    | "flip-room-beat-host"
                    | "flip-room-beat-friend"
                    | "flip-room-flx10-host"
                    | "flip-room-flx10-friend"
                    | "duet-host"
                    | "duet-friend"
                    | "flip-host"
                    | "flip-friend"
                    | "duet-flx10-parts-host"
                    | "duet-flx10-parts-friend"
                    | "duet-flx10-host"
                    | "duet-flx10-friend"
                    | "flip-flx10-host"
                    | "flip-flx10-friend"
                    | "duet-beat-host"
                    | "duet-beat-friend"
                    | "flip-beat-host"
                    | "flip-beat-friend"
            ),
            "Unknown test"
        );
        (PathBuf::from(&args[2]), scenario)
    } else {
        let root = match updates::launch(&app_dir)? {
            updates::Launch::Local(root) => root,
            updates::Launch::Forwarded => return Ok(()),
        };
        (root, String::new())
    };
    flags::init(&root);
    let data = root.join("WebView");
    fs::create_dir_all(&data)?;
    let trial = !qa.is_empty();
    let file_lab = qa == "drops-one";
    let scrub_lab = qa == "replay-one";
    let small = qa == "small";
    let resize_lab = matches!(
        qa.as_str(),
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
            | "look"
    );
    let initial = invite::argument()?;
    let inbox = root.clone();
    let mut window_lock = if trial {
        None
    } else {
        let Some(lock) = invite::claim(&root, initial.as_deref())? else {
            return Ok(());
        };
        Some(lock)
    };
    let desk = Desk::new(root, app_dir.clone(), qa)?;
    desk.start_music_index()?;
    desk.start_bp_sync()?;
    midi::Midi::start(&desk);
    let ending = desk.clone();
    let builder=tauri::Builder::default()
        .manage(desk)
        .invoke_handler(tauri::generate_handler![caption::caption,request,headset_pixels,transport_view,library_index,waveform,part_window])
        .setup(move |app|{
            let frame=WebviewWindowBuilder::new(app,"main",WebviewUrl::default());
            #[cfg(windows)]
            let frame=frame.initialization_script(explorer::script(app));
            let frame=if let Some(code)=initial.as_ref() {
                frame.initialization_script(format!("if(window===window.top) history.replaceState(null,'','#join={code}')"))
            } else { frame };
            let frame=if trial {
                frame.initialization_script(format!("{}({file_lab},{scrub_lab});", include_str!("lab-input.js")))
                    .additional_browser_args("--disable-features=msEdgeSidebarV2,msWebOOUI,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-background-networking --disable-renderer-backgrounding --disable-background-timer-throttling --no-first-run")
            }else{
                frame.additional_browser_args("--disable-features=msEdgeSidebarV2,msWebOOUI --disable-background-networking --disable-renderer-backgrounding --disable-background-timer-throttling --no-first-run")
            };
            let w=frame.data_directory(data)
                .decorations(false)
                .shadow(true)
                .title(format!(concat!("Selecta ",env!("CARGO_PKG_VERSION"),"{}"),if trial{" | isolated rehearsal"}else{""}))
                .inner_size(if small {1010.} else {1360.},if small {650.} else {900.})
                .min_inner_size(if resize_lab {420.} else {930.},if resize_lab {300.} else {490.})
                .background_color(tauri::window::Color(12,19,28,255))
                .disable_drag_drop_handler()
                .center()
                .focused(!trial)
                .build()?;
            #[cfg(windows)]
            caption::taskbar_icon(&w)?;
            #[cfg(windows)]
            explorer::attach(&w, app.state::<Arc<Desk>>().drops.clone())?;
            #[cfg(windows)]
            if !trial {
                app.state::<Arc<Desk>>().beatport_window(w.hwnd()?.0 as isize);
            }
            if let Some(monitor)=w.current_monitor()?{
                let area=monitor.work_area();
                let dpi=monitor.scale_factor();
                if !small && !resize_lab && (area.size.width as f64/dpi<1390. || area.size.height as f64/dpi<955.) {w.maximize()?}
            }
            #[cfg(windows)]
            if trial {caption::behind_desktop_work(&w)?;}
            if !trial {
                invite::listen(w.clone(),inbox)?;
                updates::started(&app_dir)?;
            }
            Ok(())
        });
    let app = builder.build(tauri::generate_context!())?;
    app.run(move |app, event| {
        if let tauri::RunEvent::WindowEvent {
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } = &event
            && !trial
        {
            let allow = if selecta_room::stage::keeping_time_for_others() {
                clock_guard::confirm(app)
            } else if ending.updates.restarting() || !ending.preferences.get().confirm_close {
                true
            } else {
                match clock_guard::confirm_close(app) {
                    None => false,
                    Some(remember) => {
                        if remember {
                            ending
                                .preferences
                                .change(selecta_desk::preferences::Choice::ConfirmClose, false);
                        }
                        true
                    }
                }
            };
            if !allow {
                api.prevent_close();
                ending.updates.keep_running();
            }
        }
        if let tauri::RunEvent::ExitRequested { .. } = event {
            ending.stop_beatport();
            ending.cancel_grids();
            ending.headset.stop();
            ending.midi.shutdown(&ending);
            if let Err(e) = ending.finish() {
                logs::line(&format!("Closing the session failed. {e:#}"));
            }
            ending.flush_preferences();
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.hide();
            }
        }
        if let tauri::RunEvent::Exit = event {
            drop(window_lock.take());
            match ending.updates.relaunch() {
                Ok(true) => logs::line("updates restart: opening the staged version"),
                Ok(false) => {}
                Err(e) => logs::line(&format!("updates restart failed. {e:#}")),
            }
        }
    });
    Ok(())
}
fn main() {
    if env::args_os()
        .nth(1)
        .is_some_and(|s| s == "--check-asio-output")
    {
        std::process::exit(audio::probe_entry());
    }
    if let Some(op) = env::args_os().nth(1)
        && (op == "--check-channel" || op == "--verify-channel")
    {
        // Explicit, read-only operator check. Do not start the mixer or the
        // WebView, activate a build, or inherit an endpoint from the command line.
        match updates::verify_online(op == "--verify-channel") {
            Ok(report) => println!("{report}"),
            Err(error) => {
                eprintln!("Update verification failed. {error:#}");
                std::process::exit(1);
            }
        }
        return;
    }
    logs::start();
    if let Err(e) = launch() {
        let msg = format!("Could not start Selecta. {e:#}");
        logs::line(&msg);
        if let Some(folder) = env::args_os()
            .nth(2)
            .filter(|_| env::args_os().nth(1).is_some_and(|s| s == "--lab"))
        {
            let _ = fs::write(PathBuf::from(folder).join("launch-error.txt"), msg);
        } else {
            rfd::MessageDialog::new()
                .set_title("Selecta")
                .set_description(msg)
                .show();
        }
    }
}
