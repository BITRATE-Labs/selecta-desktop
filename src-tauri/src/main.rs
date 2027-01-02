#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod analytics;
mod art;
mod audio;
#[cfg(windows)]
pub mod broadcast;
mod candidate;
mod caption;
mod clock_guard;
mod desk;
#[cfg(windows)]
mod desktop_input;
mod dialogs;
mod display;
mod exchange;
#[cfg(windows)]
mod explorer;
mod flags;
mod headset;
mod https;
mod invite;
mod midi;
mod oauth;
mod placement;
mod profiles;
mod protected;
mod services;
mod soundcloud;
mod startup;
mod startup_window;
mod tray;
mod updates;
mod usage;
mod voice_key;
mod window_close;
#[cfg(all(test, windows))]
mod window_thread;
use desk::Desk;
use selecta_room::logs;
use serde_json::Value;
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::Manager;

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
    detailed: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    let desk = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        desk.prepare_display_edit(id);
        desk.waveform_with_detail(id, detailed.unwrap_or(false))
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
        desk.prepare_display_edit(query.id);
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
    let mut view = state.motion();
    if let Some(view) = &mut view {
        view.load = state.sound_load();
    }
    Ok(view)
}

/// One picture of the DJ's webcam from the window, as raw JPEG bytes.
#[tauri::command]
async fn camera_frame(
    state: tauri::State<'_, Arc<Desk>>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(jpeg) = request.body() else {
        return Err("Send a camera picture".into());
    };
    state.camera_picture(jpeg).map_err(|e| e.to_string())
}

#[tauri::command]
async fn headset_pixels(
    state: tauri::State<'_, Arc<Desk>>,
    last: u64,
) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(state.headset.pixels(last)))
}

#[tauri::command]
async fn stage_shown(
    state: tauri::State<'_, Arc<Desk>>,
    window: tauri::WebviewWindow,
    venue: String,
    rate: u32,
    first: bool,
    lease: Option<u64>,
) -> Result<String, String> {
    let said = state.stage_shown(&window, &venue, rate, first, lease);
    said.map_err(|e| e.to_string())
}

async fn blocking_request(
    action: impl FnOnce() -> Result<Value, String> + Send + 'static,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(action)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn request(
    state: tauri::State<'_, Arc<Desk>>,
    req: Value,
    app: tauri::AppHandle,
) -> Result<tauri::ipc::Response, String> {
    let text = if req["cmd"] == "library" {
        let desk = state.inner().clone();
        tauri::async_runtime::spawn_blocking(move || desk.library_text(&req))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("{e:#}"))?
    } else {
        answer(state, req, app).await?.to_string()
    };
    Ok(tauri::ipc::Response::new(text))
}

async fn answer(
    state: tauri::State<'_, Arc<Desk>>,
    req: Value,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    if req["cmd"] == "log" {
        if req["action"] == "frames" {
            state.window_frames(&req);
            return Ok(Value::Null);
        }
        if req["action"] == "started" {
            startup::page(&req);
            return Ok(Value::Null);
        }
        return logs::command(&req);
    }
    // Input and readbacks only touch memory and nonblocking queues. Keep
    // them out of the file/decode worker pool when other jobs are in flight.
    if matches!(
        req["cmd"].as_str(),
        Some("control" | "phones" | "snapshot" | "shown" | "qa_arm" | "qa_read")
    ) {
        return state.dispatch(req).map_err(|e| format!("{e:#}"));
    }
    let desk = state.inner().clone();
    if req["cmd"] == "profiles" {
        let profiles = app.state::<Arc<profiles::Profiles>>().inner().clone();
        return blocking_request(move || {
            profiles
                .command(&desk, &req, &app)
                .map_err(|e| format!("{e:#}"))
        })
        .await;
    }
    if req["cmd"] == "broadcast" {
        // Native window only. Neither the agent dispatcher nor Stage handles keys.
        return tauri::async_runtime::spawn_blocking(move || {
            desk.broadcast(req).map_err(|e| e.to_string())
        })
        .await
        .map_err(|_| "The streaming request stopped.".to_owned())?;
    }
    if !desk.qa.is_empty()
        && let Some(result) = trial_request(&desk, &req, &app)?
    {
        return Ok(result);
    }
    if req["cmd"] == "diagnostics" {
        let display = if req["action"] == "performance" {
            None
        } else {
            display::metrics(&app).ok()
        };
        return blocking_request(move || {
            desk.diagnostics(&req, display).map_err(|e| e.to_string())
        })
        .await;
    }
    if req["cmd"] == "display" {
        return display::metrics(&app).map_err(|e| format!("{e:#}"));
    }
    if req["cmd"] == "stage" {
        // The stage page ships inside the app. Serve it from the same assets.
        let resolver = app.asset_resolver();
        let assets = Arc::new(move |path: &str| {
            let a = resolver.get(path.to_owned())?;
            Some((a.bytes, a.mime_type))
        });
        return desk.stage(&req, assets, app).map_err(|e| format!("{e:#}"));
    }
    file_request(desk, req, app).await
}

async fn file_request(desk: Arc<Desk>, req: Value, app: tauri::AppHandle) -> Result<Value, String> {
    if req["cmd"] == "clip_copy" {
        let window = app
            .get_webview_window("main")
            .ok_or("No clip window")?
            .hwnd()
            .map_err(|e| e.to_string())?
            .0 as isize;
        return blocking_request(move || {
            desk.copy_excerpt(&req, window)
                .map_err(|e| format!("{e:#}"))
        })
        .await;
    }
    if req["cmd"] == "pick_native" {
        let ticket = desk.reserve_native(&req).map_err(|e| e.to_string())?;
        return blocking_request(move || desk.pick_native(&req, ticket).map_err(|e| e.to_string()))
            .await;
    }
    if req["cmd"] == "pick_computer" {
        let ticket = desk.reserve_computer(&req).map_err(|e| e.to_string())?;
        return blocking_request(move || {
            desk.pick_computer(&req, ticket).map_err(|e| e.to_string())
        })
        .await;
    }
    blocking_request(move || desk.dispatch(req).map_err(|e| format!("{e:#}"))).await
}

fn trial_request(
    desk: &Desk,
    req: &Value,
    app: &tauri::AppHandle,
) -> Result<Option<Value>, String> {
    if req["cmd"] == "qa_screen" && startup_window::display_trial(&desk.qa) {
        return display::preview(app, req)
            .map(Some)
            .map_err(|e| format!("{e:#}"));
    }
    match req["cmd"].as_str() {
        Some("qa_guard") if desk.qa.starts_with("roles-") => Ok(Some(Value::Bool(
            selecta_room::stage::keeping_time_for_others(),
        ))),
        Some("qa_result") => {
            let result = serde_json::to_vec_pretty(&req["result"]).map_err(|e| e.to_string())?;
            fs::write(desk.root.join(format!("{}.json", desk.qa)), result)
                .map_err(|e| e.to_string())?;
            Ok(Some(Value::Null))
        }
        Some("qa_exit") => {
            app.exit(0);
            Ok(Some(Value::Null))
        }
        _ => Ok(None),
    }
}

/// The programs every package has beside Selecta.exe.
const HELPERS: [&str; 4] = [
    "SelectaClock.exe",
    "SelectaTool.exe",
    "LibraryReader.exe",
    "StemEngine/SelectaParts.exe",
];
/// Whether to go on. Selecta.exe copied out on its own stops here and leaves no
/// Data folder. A copy with a library still opens, because most of it works.
fn check_files() -> bool {
    let Ok(exe) = env::current_exe() else {
        return true;
    };
    let dir = exe.parent().unwrap();
    if HELPERS.iter().all(|name| dir.join(name).is_file()) {
        return true;
    }
    rfd::MessageDialog::new()
        .set_title("Selecta")
        .set_description(missing_files(dir))
        .show();
    selecta_room::version::data_dir(dir).exists()
}
#[test]
fn every_package_has_the_helpers() {
    let list = include_str!("../../Scripts/Verify.ps1");
    for name in HELPERS {
        assert!(list.contains(&format!("'{name}'")), "{name}");
    }
}
pub(crate) fn missing_files(dir: &Path) -> &'static str {
    if selecta_room::version::installed(dir) {
        "Selecta is missing files. Run the installer again."
    } else {
        "Selecta is missing files. Unzip the whole folder and open it from there."
    }
}

fn startup_root(
    app_dir: &Path,
    args: &[std::ffi::OsString],
) -> anyhow::Result<Option<(PathBuf, String)>> {
    let (root, qa) = if args.len() == 4 && args[1] == "--lab" {
        let scenario = args[3].to_string_lossy().to_string();
        if candidate::active() {
            // An empty scenario keeps the first-run UI, real audio and
            // the normal profile picker. No lab fixtures or test driver.
            return Ok(Some((PathBuf::from(&args[2]), String::new())));
        }
        if scenario == "update-channel" {
            updates::report_channel(&PathBuf::from(&args[2]))?;
            return Ok(None);
        }
        anyhow::ensure!(
            matches!(
                scenario.as_str(),
                "fresh"
                    | "profiles-one"
                    | "look"
                    | "meters-one"
                    | "libraries-one"
                    | "libraries-restart"
                    | "replay-one"
                    | "drops-one"
                    | "internet-one"
                    | "internet-two"
                    | "internet-voice"
                    | "computers"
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
                    | "beatport-signin"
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
        let root = match updates::launch(app_dir)? {
            updates::Launch::Local(root) => root,
            updates::Launch::Forwarded => return Ok(None),
        };
        (root, String::new())
    };
    Ok(Some((root, qa)))
}

fn report_startup_warning(desk: &Desk, w: &tauri::WebviewWindow) {
    // A controller or library notice can replace the first in-app message.
    if desk.qa.is_empty()
        && let Some(text) = desk.take_warning().as_str().filter(|s| !s.is_empty())
    {
        logs::line(text);
        // The desk goes on behind it.
        let message = rfd::MessageDialog::new()
            .set_title("Selecta")
            .set_description(text)
            .set_parent(w);
        std::thread::spawn(move || message.show());
    }
}

fn start_agent_handoff(desk: &Arc<Desk>) -> anyhow::Result<()> {
    let weak = Arc::downgrade(desk);
    std::thread::Builder::new()
        .name("agent-handoff".into())
        .spawn(move || {
            while let Some(desk) = weak.upgrade() {
                desk.agent_handoff();
                desk.watch_recording();
                desk.watch_packing();
                drop(desk);
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
        })?;
    // An exercise reads its recordings as they were written.
    if desk.qa.is_empty() {
        let weak = Arc::downgrade(desk);
        std::thread::Builder::new()
            .name("take-packer".into())
            .spawn(move || desk::pack_recordings(weak))?;
    }
    Ok(())
}

struct LaunchProfile {
    root: PathBuf,
    profiles: Arc<profiles::Profiles>,
    window_lock: Option<fs::File>,
}

// Return None after handing the request off to an existing instance.
fn claim_window(
    root: PathBuf,
    qa: &str,
    initial: Option<&invite::Activation>,
    args: &[String],
) -> anyhow::Result<Option<LaunchProfile>> {
    if qa.is_empty()
        && !candidate::active()
        && desk::agent_handoff(
            &selecta_room::profiles::Book::open(&root)?.root(),
            args,
            invite::running(&root)? && !selecta_room::playlists::in_tray(&root),
        )?
    {
        return Ok(None);
    }
    let isolated = !qa.is_empty() && !profiles::is_rehearsal(qa, &root)?;
    let window_lock = if isolated {
        None
    } else {
        let Some(lock) = invite::claim(&root, initial)? else {
            return Ok(None);
        };
        Some(lock)
    };
    // Resolve the active profile only after taking the installation lock.
    let profiles = profiles::Profiles::open(root.clone())?;
    let root = if isolated { root } else { profiles.root() };
    Ok(Some(LaunchProfile {
        root,
        profiles,
        window_lock,
    }))
}

fn launch(args: &[std::ffi::OsString]) -> anyhow::Result<()> {
    let exe = env::current_exe()?;
    let app_dir = exe.parent().unwrap().to_path_buf();
    let Some((root, qa)) = startup_root(&app_dir, args)? else {
        startup::mark("passed on");
        startup::report("launcher");
        return Ok(());
    };
    startup::mark("checked");
    if tray::requested(args) {
        return tray::run(root, app_dir);
    }
    let initial = invite::argument()?;
    let inbox = root.clone();
    // `--agent-access` sets the remembered agent level, also for a window
    // that is already open.
    let launch_args: Vec<String> = args
        .iter()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let Some(LaunchProfile {
        root,
        profiles,
        window_lock,
    }) = claim_window(root, &qa, initial.as_ref(), &launch_args)?
    else {
        return Ok(());
    };
    startup::mark("claimed");
    flags::init(&root);
    let data = root.join("WebView");
    fs::create_dir_all(&data)?;
    let program = app_dir.clone();
    let commands: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![
        caption::caption,
        request,
        headset_pixels,
        stage_shown,
        transport_view,
        library_index,
        waveform,
        part_window,
        camera_frame
    ];
    let builder = tauri::Builder::default();
    #[cfg(test)]
    let builder = builder.any_thread();
    let builder = builder
        .manage(profiles.clone())
        .invoke_handler(move |invoke| {
            // Beatport's sign-in page has a window too. Tauri already refuses
            // it for having no capability; this doesn't depend on that.
            let view = invoke.message.webview_ref();
            if view.label() != "main" {
                invoke.resolver.reject("Not available");
                return true;
            }
            wait_for_desk(view);
            commands(invoke)
        })
        .setup(move |app| {
            startup::mark("app");
            // Windows makes the window while the library is read.
            let (handle, dir, scenario) = (app.handle().clone(), app_dir.clone(), qa.clone());
            let top = root.clone();
            let making = std::thread::Builder::new()
                .name("desk".into())
                .spawn(move || {
                    let desk = Desk::new(top, dir, scenario)?;
                    handle.manage(desk.clone());
                    startup::mark("desk");
                    anyhow::Ok(desk)
                })?;
            let w = startup_window::open(app, data, &root, &qa, initial)?;
            startup::mark("window");
            let ready = making
                .join()
                .unwrap_or_else(|_| Err(anyhow::anyhow!("The desk stopped while it opened")))
                .and_then(|desk| {
                    startup_window::connect(&w, app, &desk)?;
                    open_desk(&desk, &w, &app_dir, &launch_args, inbox)
                });
            if let Err(e) = ready {
                could_not_start(&e);
                std::process::exit(1);
            }
            Ok(())
        });
    let app = builder.build(context())?;
    window_close::run(app, program, profiles, window_lock);
    Ok(())
}

/// The page can ask before the library is read. Commands need the desk.
fn wait_for_desk(view: &tauri::Webview) {
    for _ in 0..2000 {
        if view.try_state::<Arc<Desk>>().is_some() {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

/// What works beside the window for as long as it is open.
fn open_desk(
    desk: &Arc<Desk>,
    w: &tauri::WebviewWindow,
    app_dir: &Path,
    launch_args: &[String],
    inbox: PathBuf,
) -> anyhow::Result<()> {
    let trial = !desk.qa.is_empty() || candidate::active();
    let shown = w.clone();
    let _ = desk.on_transport.set(Box::new(move |press| {
        let _ = shown.eval(format!(
            "window.dispatchEvent(new CustomEvent('desk-press',{{detail:{press}}}))"
        ));
    }));
    report_startup_warning(desk, w);
    desk.agent_start(launch_args)?;
    if desk.qa.is_empty() {
        invite::listen(w.clone(), inbox)?;
        placement::follow(w.clone(), desk.root.clone())?;
    }
    if !trial {
        tray::refresh_startup(app_dir);
        start_agent_handoff(desk)?;
        let closing = w.clone();
        desk.on_quit(move || {
            let _ = closing.close();
        });
        updates::started(app_dir)?;
    }
    desk.start_music_index()?;
    desk.start_bp_sync()?;
    midi::Midi::start(desk);
    #[cfg(all(test, windows))]
    window_thread::drive(w);
    Ok(())
}
/// One copy of the embedded window assets, shared with the tray.
pub(crate) fn context() -> tauri::Context {
    tauri::generate_context!()
}
#[test]
#[ignore = "requires a private desktop and a local stream receiver, see Tests/desk-stream.py"]
fn rehearse_desk_stream() {
    let root = PathBuf::from(env::var_os("SELECTA_DESK_STREAM_LAB").expect("missing test root"));
    assert!(root.is_absolute() && root.join("Input").is_dir());
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    launch(&[
        env::current_exe().unwrap().into_os_string(),
        "--lab".into(),
        root.into_os_string(),
        "look".into(),
    ])
    .unwrap();
}

/// A shortcut, the Start menu or a link while the window is open. An update
/// that waits for the next start keeps waiting.
fn hand_over(args: &[std::ffi::OsString]) -> anyhow::Result<bool> {
    // A link that cannot be read is reported further on.
    let (true, Ok(target), Ok(exe)) = (
        args.len() == 1 || args[1] == "--invite",
        invite::argument(),
        env::current_exe(),
    ) else {
        return Ok(false);
    };
    let root = selecta_room::version::data_dir(exe.parent().unwrap());
    invite::handed_over(&root, target.as_ref())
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
    let args: Vec<_> = env::args_os().collect();
    let tray = tray::requested(&args);
    let lab = args.get(1).is_some_and(|a| a == "--lab");
    match hand_over(&args) {
        Ok(false) => {}
        Ok(true) => return,
        Err(error) => {
            rfd::MessageDialog::new()
                .set_title("Selecta")
                .set_description(format!("{error:#}"))
                .show();
            return;
        }
    }
    if flags::release() && !tray && !lab && !check_files() {
        return;
    }
    // logs::start creates files, so reserve the fresh root first.
    if let Err(error) = candidate::initialize(&args) {
        rfd::MessageDialog::new()
            .set_title("Selecta candidate")
            .set_description(format!("{error:#}"))
            .show();
        std::process::exit(1);
    }
    logs::start(tray);
    startup::mark("log");
    if let Err(e) = launch(&args) {
        could_not_start(&e);
    }
}

fn could_not_start(e: &anyhow::Error) {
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
