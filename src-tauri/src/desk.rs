mod agent;
pub(crate) use agent::handoff as agent_handoff;
mod catalog;
mod clips;
mod computers;
mod cuts;
mod diagnostics;
mod hardware;
mod health;
mod input;
mod microphone;
mod monitor;
mod obs;
mod obs_control;
mod preferences;
mod preload;
mod session;
mod sharing;
mod stage;
mod stems;
mod takes;
mod tracklist;
mod visuals;
mod visuals_status;
use crate::{
    audio::{self, Audio, Route, Source},
    midi::{Gesture, Midi},
    usage::{Metric, Usage},
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use catalog::{Catalog, Importing, Plays};
use parking_lot::{Mutex, MutexGuard};
pub(crate) use selecta_desk::motion;
use selecta_desk::{
    Bank, Core, FINISH_RECORDING, Mode, Monitor, Pads, Platform, ReviewConsent, field,
};
use selecta_engine::{take::*, *};
use selecta_room::{Faults, Library, Session};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Serialize, Deserialize)]
struct Link {
    ids: [Id; 2],
    marks: [Marks; 2],
}
#[derive(Default, Serialize, Deserialize)]
struct Data {
    entries: Vec<Entry>,
    #[serde(default)]
    catalog: Catalog,
    #[serde(default)]
    samples: [Option<cuts::Saved>; 16],
    links: Vec<Link>,
    // The last favorite also lets profiles with a single bookmark reopen it.
    favorites: HashMap<String, u64>,
    #[serde(default)]
    moments: HashMap<String, Vec<Moment>>,
}
#[derive(Clone, Serialize, Deserialize, Debug, Default, PartialEq)]
struct Moment {
    at: u64,
    favorite: bool,
    note: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    flagged: bool,
}
impl Data {
    fn flags(&self, key: &str, frames: u64) -> Vec<u64> {
        self.moments
            .get(key)
            .into_iter()
            .flatten()
            .filter(|p| p.flagged && p.at <= frames)
            .map(|p| p.at)
            .collect()
    }
    fn points(&self, key: &str) -> Vec<Moment> {
        let mut points = self.moments.get(key).cloned().unwrap_or_default();
        if let Some(&at) = self.favorites.get(key)
            && !points.iter().any(|p| p.at == at)
        {
            points.push(Moment {
                at,
                favorite: true,
                note: String::new(),
                flagged: false,
            });
            points.sort_by_key(|m| m.at);
        }
        points
    }
    fn set_flag(&mut self, key: &str, at: u64, flagged: bool) -> Vec<Moment> {
        let mut points = self.points(key);
        if let Some(point) = points.iter_mut().find(|p| p.at == at) {
            point.flagged = flagged;
        } else if flagged {
            points.push(Moment {
                at,
                flagged,
                ..Moment::default()
            });
        }
        points.retain(|p| p.favorite || p.flagged || !p.note.is_empty());
        points.sort_by_key(|p| p.at);
        self.moments.insert(key.to_owned(), points.clone());
        points
    }
    fn annotate(
        &mut self,
        key: &str,
        at: u64,
        note: Option<&str>,
        favorite: Option<bool>,
    ) -> Result<Vec<Moment>> {
        ensure!(
            note.is_some() != favorite.is_some(),
            "Choose a note or a favorite"
        );
        let mut moments = self.points(key);
        let mut point = moments
            .iter()
            .find(|p| p.at == at)
            .cloned()
            .unwrap_or(Moment {
                at,
                ..Moment::default()
            });
        if let Some(text) = note {
            ensure!(text.chars().count() <= 400, "Use up to 400 characters");
            point.note = text.trim().to_owned();
        }
        if let Some(star) = favorite {
            point.favorite = star;
        }
        moments.retain(|p| p.at != at);
        if point.favorite || point.flagged || !point.note.is_empty() {
            moments.push(point);
        }
        moments.sort_by_key(|p| p.at);
        if favorite == Some(true) {
            self.favorites.insert(key.to_string(), at);
        } else if self.favorites.get(key) == Some(&at) && favorite == Some(false) {
            if let Some(p) = moments.iter().rev().find(|p| p.favorite) {
                self.favorites.insert(key.to_string(), p.at);
            } else {
                self.favorites.remove(key);
            }
        }
        self.moments.insert(key.to_owned(), moments.clone());
        Ok(moments)
    }
}
pub struct Desk {
    /// For a press that finishes on another thread. The tray has none.
    me: std::sync::OnceLock<std::sync::Weak<Self>>,
    core: Core,
    computers: computers::Computers,
    sharing: Mutex<sharing::Sharing>,
    pub root: PathBuf,
    pub app_dir: PathBuf,
    pub headset: crate::headset::Monitor,
    voice_keys: crate::voice_key::VoiceKeys,
    pub qa: String,
    diagnostic_preview: Mutex<Option<diagnostics::Preview>>,
    activity: input::Activity,
    usage: Usage,
    pub(crate) updates: crate::updates::Updates,
    services: crate::services::Services,
    route: Route,
    audio: Audio,
    pub midi: Arc<Midi>,
    data: Mutex<Data>,
    room_attempt: AtomicU64,
    startup_claimed: AtomicBool,
    files: Mutex<()>,
    unsaved: AtomicBool,
    saver: crossbeam_channel::Sender<()>,
    #[cfg(test)]
    disk: Mutex<()>,
    _writer: fs::File,
    stems: stems::Jobs,
    recordings: takes::Recordings,
    preload: preload::Queue,
    health: health::Health,
    obs: Mutex<Option<obs::Link>>,
    obs_control: Mutex<obs_control::Control>,
    visuals: visuals::Store,
    visuals_status: Mutex<visuals_status::Judge>,
    stage: Mutex<Option<stage::Link>>,
    agent: agent::Agent,
    /// The answer to the tray prompt, for the close it starts.
    pub closing: Mutex<Option<crate::tray::Answer>>,
    start_with_windows: std::sync::atomic::AtomicBool,
    rack: Mutex<cuts::Rack>,
    clip: Mutex<Option<Arc<clips::SelectionSource>>>,
    set_clip: Mutex<Option<Arc<clips::SelectionSource>>>,
    plays: Plays,
    #[cfg(windows)]
    pub drops: Arc<crate::explorer::Drops>,
    playlist_review: Mutex<Option<catalog::single::Review>>,
    importing: Mutex<Importing>,
    grid_jobs: Mutex<catalog::grids::Queue>,
    discovery: crate::exchange::Discovery,
    native: catalog::rekordbox::Source,
    beatport: catalog::beatport::Runtime,
    sounds: catalog::sounds::Sounds,
    generation: AtomicU64,
    last_placement: Mutex<Option<(u64, String)>>,
}
// QueryPerformanceCounter spans processes. The isolated recorder reads the
// same counter via Python's perf_counter_ns on Windows.
fn counter_ms() -> f64 {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn QueryPerformanceCounter(value: *mut i64) -> i32;
        fn QueryPerformanceFrequency(value: *mut i64) -> i32;
    }
    let (mut n, mut hz) = (0i64, 0i64);
    // SAFETY: both pointers refer to aligned, writable 64-bit stack values.
    unsafe {
        QueryPerformanceFrequency(&mut hz);
        QueryPerformanceCounter(&mut n);
    }
    n as f64 * 1000. / hz as f64
}
fn simple(name: &str) -> Result<&str> {
    ensure!(
        !name.is_empty()
            && name
                .bytes()
                .all(|x| x.is_ascii_alphanumeric() || x == b'-' || x == b'_'),
        "Invalid recording name"
    );
    Ok(name)
}

impl Desk {
    pub fn new(root: PathBuf, app_dir: PathBuf, qa: String) -> Result<Arc<Self>> {
        Self::open(root, app_dir, qa, false)
    }
    /// `tray` holds the library only: no audio device, analysis, stems,
    /// sampler or usage events.
    pub fn open(root: PathBuf, app_dir: PathBuf, qa: String, tray: bool) -> Result<Arc<Self>> {
        fs::create_dir_all(root.join("Takes"))?;
        fs::create_dir_all(root.join("Exports"))?;
        // A closing window or tray may hold the library a moment longer.
        let writer = crate::tray::patiently(|| selecta_room::playlists::writer(&root))?;
        // The tray never repairs a damaged library: the next window does, and
        // tells the DJ.
        let (data, mut error) = selecta_room::playlists::open::<Data>(&root, !tray)?;
        let mut data = data.unwrap_or_default();
        let lib = Library::default();
        for e in data.entries.drain(..) {
            lib.entries.write().insert(e.id, e);
        }
        data.catalog.unmark_for_older();
        data.catalog.drop_leftovers();
        // An earlier version may have let a tag edit lift a mark.
        data.catalog.settle_privacy(&lib.entries.read(), &[]);
        // The tray leaves this to the next window, which can tell the DJ.
        if !tray {
            let told = data.catalog.adopt_older(&lib.entries.read());
            error = format!("{error} {told}").trim().into();
        }
        let mut discovery = crate::exchange::discover(&app_dir, &root, !qa.is_empty());
        let personal = qa.is_empty()
            || qa.starts_with("auto-")
            || qa.starts_with("beatport-")
            || qa.starts_with("updates-")
            || qa.starts_with("pointers-")
            || qa.starts_with("internet-")
            || qa == "meters-one"
            || qa.starts_with("libraries-")
            || qa == "replay-one"
            || qa == "drops-one";
        discovery.personal = personal;
        if qa.starts_with("auto-") || qa.starts_with("beatport-") {
            discovery.database = root.join("Imports/master.db").is_file();
        }
        let demo_ids = if personal {
            vec![]
        } else {
            lib.demos(&app_dir.join("Crate")).unwrap_or_else(|e| {
                error = format!("Demo crate unavailable. {e}");
                vec![]
            })
        };
        let practice_ids = if personal {
            vec![]
        } else {
            lib.studies(&app_dir.join("Crate")).unwrap_or_else(|e| {
                error = format!("Practice playlists unavailable. {e}");
                vec![]
            })
        };
        if qa == "host" {
            let mut entries = lib.entries.write();
            let id = entries
                .values()
                .find(|t| t.title == demo::TITLES[1])
                .context("No challenge edit")?
                .id;
            let name = entries.remove(&id).unwrap().title;
            entries
                .values_mut()
                .find(|t| t.title == demo::TITLES[2])
                .context("No alternate edit")?
                .title = name;
        }
        let preferences = preferences::open(&root)?;
        let session = Session::solo(lib.clone(), preferences.get().offline());
        let plays = Plays::open(&root)?;
        plays.follow(data.catalog.replaced());
        session.live.lock().on_air = Some(plays.tx.clone());
        let route = Arc::new(Mutex::new(Source::Live(session.live.clone())));
        let audio = Audio::new(
            route.clone(),
            if tray { audio::TRAY } else { &qa },
            preferences.get().speakers,
            microphone::saved(&root),
        );
        let midi = Arc::new(Midi::new(root.join("midi.json")));
        let (saver, saves) = crossbeam_channel::bounded(1);
        let desk = Arc::new(Self {
            me: Default::default(),
            computers: Default::default(),
            sharing: Default::default(),
            headset: Default::default(),
            voice_keys: Default::default(),
            rack: Mutex::new(cuts::Rack::new(&data.samples)),
            clip: Mutex::new(None),
            set_clip: Mutex::new(None),
            updates: crate::updates::Updates::new(&root, &qa, &app_dir),
            diagnostic_preview: Mutex::new(None),
            activity: input::Activity::default(),
            usage: Usage::new(&root, &app_dir, tray || !qa.is_empty()),
            services: crate::services::Services::new(&root, &qa),
            stems: stems::Jobs::new(&app_dir),
            recordings: takes::Recordings::open(&root),
            preload: Default::default(),
            health: Default::default(),
            obs: Mutex::default(),
            obs_control: Mutex::default(),
            visuals: visuals::Store::open(&root),
            visuals_status: Mutex::default(),
            stage: Mutex::default(),
            agent: Default::default(),
            closing: Mutex::default(),
            start_with_windows: std::sync::atomic::AtomicBool::new(
                qa.is_empty() && crate::tray::starts_with_windows(&app_dir),
            ),
            sounds: catalog::sounds::Sounds::open(&root, &lib),
            root,
            plays,
            #[cfg(windows)]
            drops: Arc::default(),
            playlist_review: Mutex::default(),
            importing: Mutex::default(),
            grid_jobs: Mutex::default(),
            discovery,
            native: Default::default(),
            beatport: Default::default(),
            generation: AtomicU64::new(0),
            last_placement: Mutex::new(None),
            startup_claimed: AtomicBool::new(
                !cfg!(windows)
                    || !qa.is_empty()
                    || std::env::args_os().len() != 1
                    || selecta_room::version::portable_base(&app_dir)
                        .join("Versions/starting.json")
                        .try_exists()
                        .unwrap_or(true),
            ),
            app_dir,
            qa,
            core: Core::new(lib, session, preferences, demo_ids, practice_ids, error),
            route,
            audio,
            midi,
            data: Mutex::new(data),
            room_attempt: AtomicU64::new(0),
            files: Mutex::new(()),
            unsaved: AtomicBool::new(false),
            saver,
            #[cfg(test)]
            disk: Mutex::new(()),
            _writer: writer,
        });
        if tray {
            return Ok(desk);
        }
        let weak = Arc::downgrade(&desk);
        desk.lib
            .use_own_copies(move |e| weak.upgrade().is_some_and(|desk| desk.may_own_copy(e)));
        let weak = Arc::downgrade(&desk);
        let _ = desk.me.set(weak.clone());
        std::thread::Builder::new()
            .name("library-saves".into())
            .spawn(move || {
                while saves.recv().is_ok() {
                    let Some(desk) = weak.upgrade() else { break };
                    if let Err(e) = desk.flush_library() {
                        desk.warn(format!("Could not save your library. {e}"));
                    }
                }
            })?;
        desk.prepare_samples();
        desk.stem_workers()?;
        desk.watch_health()?;
        if desk.qa.is_empty() {
            desk.resume_keys();
            if let Err(e) = desk.start_computers() {
                desk.warn(format!("{e}"));
            }
        }
        Ok(desk)
    }
    /// Playing this DJ's own copy of a friend's track tells the room that it
    /// is here. Never for a private one, and never wake a network drive or
    /// fetch from a cloud folder for it.
    fn may_own_copy(&self, e: &Entry) -> bool {
        preload::local_file(&e.path) && !self.data.lock().catalog.protected(e.id)
    }
    pub(crate) fn flx_fixture(&self) -> bool {
        self.qa.starts_with("mapping-")
            || self.qa == "diagnostics-one"
            || self.qa.starts_with("flx10")
            || self.qa.starts_with("flx-models")
            || self.qa.contains("-flx10-")
            || self.qa.starts_with("cuts-")
    }
    pub fn flush_preferences(&self) {
        self.preferences.flush();
    }
    fn save(&self) -> Result<()> {
        let _serialize = self.files.lock();
        self.store_collection(&mut self.data.lock())
    }
    /// Change the library and save it. Taking `files` first keeps the change
    /// out of the way of another save that may have to roll back.
    fn change<T>(&self, edit: impl FnOnce(&mut Data) -> Result<T>) -> Result<T> {
        let _serialize = self.files.lock();
        let mut data = self.data.lock();
        let result = edit(&mut data)?;
        self.store_collection(&mut data)?;
        Ok(result)
    }
    /// Save an edit made on the MIDI thread, which must never wait for a disk.
    fn save_soon(&self) {
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.unsaved.store(true, Ordering::Release);
        // A full queue already holds a save that will include this edit.
        let _ = self.saver.try_send(());
    }
    /// Finish the saves left by `save_soon`. A failed one is tried again later.
    pub fn flush_library(&self) -> Result<()> {
        let _serialize = self.files.lock();
        if !self.unsaved.swap(false, Ordering::AcqRel) {
            return Ok(());
        }
        // Cues and marks only: no track can have come in, so privacy holds.
        let result = self.write_collection(&mut self.data.lock(), false);
        if result.is_err() {
            self.unsaved.store(true, Ordering::Release);
        }
        result
    }
    fn collection_bytes(&self, data: &mut Data) -> Result<Vec<u8>> {
        data.entries = self.lib.list();
        data.catalog.mark_for_older();
        // A single playlist drop rewrites this whole file while the DJ may be recording.
        let bytes = serde_json::to_vec(&*data);
        data.catalog.unmark_for_older();
        data.entries.clear();
        Ok(bytes?)
    }
    fn store_collection(&self, data: &mut MutexGuard<Data>) -> Result<()> {
        self.settle_privacy(data);
        self.write_collection(data, false)
    }
    /// The caller holds `files`, so saves stay in order. Controller input needs
    /// `data`, so it is unlocked during the disk write and locked again after.
    fn write_collection(&self, data: &mut MutexGuard<Data>, verify: bool) -> Result<()> {
        let bytes = self.collection_bytes(data)?;
        MutexGuard::unlocked(data, || {
            #[cfg(test)]
            let _disk = self.disk.lock();
            selecta_room::playlists::save(&self.root, &bytes, verify)
        })
    }
    fn take_dir(&self, key: &str) -> Result<PathBuf> {
        if key == "example" && !self.qa.is_empty() && !self.demo_ids.is_empty() {
            Ok(self.app_dir.join("Example"))
        } else {
            // A recording stays where it was made, in this or an earlier folder.
            let key = simple(key)?;
            let folders = self.take_folders();
            Ok(folders
                .iter()
                .map(|f| f.join(key))
                .find(|d| d.is_dir())
                .unwrap_or_else(|| folders[0].join(key)))
        }
    }
    fn takes(&self) -> Result<Value> {
        let open = self
            .mode
            .lock()
            .session()
            .ok()
            .and_then(|s| s.live.lock().recorder.as_ref().map(|r| r.root.clone()));
        let mut names = Vec::new();
        if !self.demo_ids.is_empty() && self.app_dir.join("Example/take.json").is_file() {
            names.push("example".to_owned());
        }
        for folder in self.take_folders() {
            let Ok(list) = fs::read_dir(folder) else {
                continue;
            };
            for p in list {
                let p = p?;
                if p.file_type()?.is_dir() {
                    names.push(p.file_name().to_string_lossy().into_owned())
                }
            }
        }
        names.sort_by(|a, b| b.cmp(a));
        names.dedup();
        let mut result = vec![];
        for key in names {
            let Ok(dir) = self.take_dir(&key) else {
                continue;
            };
            if open.as_ref() == Some(&dir) {
                continue;
            }
            if let Ok(info) = takes::listed(&dir) {
                let data = self.data.lock();
                let favorite = data.favorites.get(&key).copied();
                let flags = data.flags(&key, info.frames);
                result.push(
                    json!({"name":key,"info":info,"favorite":favorite,"flags":flags,"folder":dir}),
                )
            }
        }
        result.sort_by_key(|r| r["favorite"].is_null());
        Ok(Value::Array(result))
    }
    fn practice(&self, mode: &mut Mode, session: Session) {
        *self.native.pending.lock() = [None; DECKS];
        self.midi.drain(false);
        if session.status.lock().role != Actor::Solo {
            self.audio.close_mic();
        }
        session.live.lock().on_air = Some(self.plays.tx.clone());
        if let Some(link) = self.obs.lock().as_ref() {
            link.follow(&session.live);
        }
        *self.route.lock() = Source::Live(session.live.clone());
        self.core.enter(mode, session);
    }
    fn start(&self, s: &Session, replay: bool, wav: bool) -> Result<String> {
        self.prepare_recording(s, replay, wav, false)
    }
    fn prepare_recording(
        &self,
        s: &Session,
        replay: bool,
        wav: bool,
        automatic: bool,
    ) -> Result<String> {
        ensure!(s.live.lock().recorder.is_none(), "Already recording");
        let (key, mut rec) = self.new_recorder(s, replay, wav, automatic)?;
        let mut live = s.live.lock();
        ensure!(live.recorder.is_none(), "Already recording");
        live.armed = None;
        if automatic {
            rec.origin = live.mix.frame;
            rec.notes.origin = rec.origin;
        } else {
            rec.attach(&live.mix);
        }
        if let Some(group) = &s.status.lock().group {
            group.remember(&mut rec, live.mix.frame);
        }
        let clock = counter_ms();
        self.screens.lock().clear();
        if automatic {
            live.armed = Some(rec);
        } else {
            live.recorder = Some(rec);
        }
        drop(live);
        if !self.qa.is_empty() {
            fs::write(
                self.root.join(format!("{}-clock.txt", self.qa)),
                clock.to_string(),
            )?;
        }
        Ok(key)
    }
    /// Files and buffers for a recording that has not started. Dropping it
    /// removes them again if it is automatic.
    fn new_recorder(
        &self,
        s: &Session,
        replay: bool,
        wav: bool,
        automatic: bool,
    ) -> Result<(String, Recorder)> {
        ensure!(
            self.audio.status.lock().mixing(),
            "Open a working audio output first"
        );
        // A replay can't contain a live input. Only the WAV can.
        if replay {
            self.audio
                .inputs_off()
                .map_err(|e| anyhow!("{e}. A Replay can't contain them"))?;
        }
        let (online, role) = {
            let status = s.status.lock();
            (status.online, status.role)
        };
        ensure!(online, "Wait for the private connection");
        self.check_take_folder(automatic)?;
        let key = format!(
            "take-{}-{:04x}",
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis(),
            rand::random::<u16>()
        );
        let rec = Recorder::prepare_session(self.take_dir(&key)?, replay, wav, role, automatic)?;
        Ok((key, rec))
    }
    /// What closing would interrupt, for the tray prompt.
    pub fn active(&self) -> Vec<&'static str> {
        let mut found = vec![];
        let mut room = selecta_room::stage::keeping_time_for_others();
        // Runs on the window thread: a busy lock counts as active, never waits.
        let mode = self
            .mode
            .try_lock_for(std::time::Duration::from_millis(100));
        room |= mode.is_none();
        if let Some(Ok(s)) = mode.as_ref().map(|m| m.session()) {
            room |= s.status.lock().role != Actor::Solo;
            let live = s.live.lock();
            if live.mix.board.decks.iter().any(|d| d.playing) {
                found.push("a deck is playing");
            }
            // Selecta's own recording never asks: closing saves it.
            if live.recorder.as_ref().is_some_and(|r| !r.automatic) {
                found.push("a recording is running");
            }
        }
        if self.audio.input_live() {
            found.push("a microphone or line input is on");
        }
        if room {
            found.push("you are in a room");
        }
        if self.obs.try_lock().is_none_or(|o| o.is_some())
            || self.stage.try_lock().is_none_or(|s| s.is_some())
        {
            found.push("OBS output is on");
        }
        found
    }
    /// Whether the window is reading the desk, so it can show the prompt.
    pub fn window_answers(&self) -> bool {
        self.agent.window_answers()
    }
    pub fn finish(&self) -> Result<Option<String>> {
        let rec = match &*self.mode.lock() {
            Mode::Active(s) => takes::detach(&mut s.live.lock()),
            _ => None,
        };
        if let Some(rec) = rec {
            let key = rec.root.file_name().unwrap().to_string_lossy().into_owned();
            // An automatic recording without a sound is not kept.
            if rec.close()?.frames > 0 {
                self.usage.capture(Metric::TakeSaved);
                return Ok(Some(key));
            }
        }
        Ok(None)
    }
    fn review_open(&self, key: &str, consent: Option<ReviewConsent>) -> Result<Value> {
        // The current session plays until the history, exact clips and player
        // are ready and we know the same session is still ours. Its recording
        // goes on until then too, unless it is the one to open.
        let root = self.take_dir(key)?;
        let (previous, current) = {
            let mode = self.mode.lock();
            mode.check_review(consent.as_ref(), &root)?;
            let live = mode.session().ok().map(|s| &s.live);
            (
                live.map(Arc::downgrade),
                live.is_some_and(|l| l.lock().recorder.as_ref().is_some_and(|r| r.root == root)),
            )
        };
        if current {
            self.finish()?;
        }
        let mut saving = takes::Saving(self, None);
        let history = Arc::new(History::open(&root)?);
        // Missing sources must only be tried once, even if a deck was
        // present for thousands of automation events.
        let sources: std::collections::HashSet<_> = history
            .events
            .iter()
            .flat_map(|e| e.board.decks.iter().filter(|d| d.ready()).map(|d| d.id))
            .chain(history.sample_cuts().map(|cut| cut.source))
            .collect();
        let clips: HashMap<_, _> = sources
            .into_iter()
            .filter_map(|id| self.lib.load(id).ok().map(|clip| (id, clip)))
            .collect();
        let missing_parts = !stems::restore_history(&self.root, &history, &clips);
        let mut p = Player::new(history.clone(), clips);
        if !p.complete()
            && history.info.wav
            && let Err(e) = p.use_master(&root.join("master.wav"))
        {
            self.warn(format!("Could not open the recorded master ({e})"));
        }
        let master = p.from_master();
        let (favorite, moments) = {
            let data = self.data.lock();
            (data.favorites.get(key).copied(), data.points(key))
        };
        let focus = favorite
            .or_else(|| {
                history
                    .entries
                    .iter()
                    .find(|e| e.side == 1)
                    .map(|e| e.start)
            })
            .unwrap_or(0);
        p.seek(focus);
        let complete = p.complete();
        let player = Arc::new(Mutex::new(p));
        {
            let mut mode = self.mode.lock();
            mode.check_review(consent.as_ref(), &root)?;
            if let Some(old) = previous {
                ensure!(
                    old.upgrade().is_some_and(|prior| mode
                        .session()
                        .is_ok_and(|s| Arc::ptr_eq(&s.live, &prior))),
                    "The session changed. Open the recording again."
                );
            }
            // A review plays no inputs. The mic must not come back by itself.
            self.audio.close_mic();
            if let Ok(s) = mode.session() {
                saving.1 = takes::detach(&mut s.live.lock());
            }
            self.obs.lock().take();
            *self.route.lock() = Source::Review(player.clone());
            self.midi.drain(false);
            *self.pads.lock() = Pads::default();
            *mode = Mode::Review(key.to_string(), player);
        }
        self.usage.capture(Metric::ReviewOpened);
        let events: Vec<_> = history
            .events
            .iter()
            .map(|e| {
                let part_eq = e.board.decks.get(e.change.side).is_some_and(|d| d.part_eq);
                json!({"at":e.at,"seq":e.seq,"who":e.who,"change":e.change,"partEq":part_eq})
            })
            .collect();
        Ok(
            json!({"name":key,"info":history.info,"favorite":favorite,"moments":moments,"events":events,"passages":history.entries,"complete":complete,"notes":history.notes,"master":master,"missing_parts":missing_parts}),
        )
    }
    fn snapshot(&self, navigation: bool) -> Value {
        let (mut result, active) = self.view();
        if let Some((room, board)) = active {
            crate::logs::changed(
                "room",
                &format!(
                    "room: {:?} {} · reconnects {} · {}",
                    room.role,
                    if room.online { "online" } else { "offline" },
                    room.reconnects,
                    room.message
                ),
            );
            for (i, e) in room.loading_error.iter().enumerate() {
                // The id is a content hash. Never the title or the path.
                let text = e.as_ref().map(|(id, _, why)| {
                    format!(
                        "deck {i}: track {} failed to load. {why}",
                        &id.to_string()[..10]
                    )
                });
                crate::logs::changed(&format!("load {i}"), &text.unwrap_or_default());
            }
            if room.online
                && let Some(g) = room.group.as_ref()
            {
                self.usage
                    .live(g.timing.generation, g.timing.leader == Some(room.role))
            }
            if let Some(link) = self.obs.lock().as_ref() {
                result["obs"] = link.status();
            }
            if room.group.is_none() && room.role == Actor::Solo {
                result["samples"] = self.rack.lock().labels();
            }
            result["stems"] = self.stems.view(&board);
            let local = *self.audio.local.lock();
            self.midi.follow_room(&room);
            self.midi.telemetry(&mut result, &board, &local);
        }
        self.panel(&mut result);
        self.settings(&mut result);
        self.recordings_view(&mut result);
        if let Some(health) = self.health.view() {
            result["health"] = health;
        }
        if self.headset.status().active {
            result["headset"] = json!(true);
        }
        result["audio"] = json!(self.audio.status.lock().clone());
        crate::logs::changed(
            "audio",
            &format!(
                "audio: {} · {} outputs · {}",
                result["audio"]["detail"].as_str().unwrap_or_default(),
                result["audio"]["devices"].as_array().map_or(0, Vec::len),
                result["audio"]["error"].as_str().unwrap_or_default()
            ),
        );
        result["audio"]["desktop"] = self.audio.status.lock().desktop.view();
        result["audio"]["local"] = json!(*self.audio.local.lock());
        result["audio"]["mic_mode"] = json!(self.audio.saved_mic().mode);
        result["audio"]["mic_peak"] = json!(self.audio.mic_peak());
        result["warning"] = self.take_warning();
        result["learning"] = self.midi.focus();
        result["controller"] = json!(self.midi.model());
        result["controller_aside"] = json!(self.midi.aside());
        // Also records that the window is alive, with agent control off.
        let pending = navigation.then(|| self.agent.pending_id()).flatten();
        if self.agent.enabled() {
            result["agent_enabled"] = json!(true);
            if let Some(id) = pending {
                result["agent_request"] = json!(id);
            }
        }
        if let Some(flashes) = self.agent.flashes() {
            result["agent_flash"] = flashes;
        }
        // Settings and rooms changed by anyone: the window re-reads.
        result["settings_rev"] = json!(self.agent.revision());
        result["start_with_windows"] = json!(self.start_with_windows.load(Ordering::Relaxed));
        if navigation {
            result["navigation"] = json!(self.midi.drain(result["review"].is_null()));
        }
        result
    }
    fn control(&self, m: Change) -> Result<()> {
        self.core.control(self, m)
    }
    fn control_in(&self, m: Change, approval: Option<(&str, Id)>) -> Result<()> {
        self.core.control_in(self, m, approval)
    }
    fn first_free_deck(&self, s: &Session) -> Result<(usize, u64)> {
        self.core.first_free_deck(self, s)
    }
    fn submit_control(&self, s: &Session, m: Change, approval: Option<(&str, Id)>) -> Result<()> {
        self.core.submit_control(self, s, m, approval)
    }
    fn pad(
        &self,
        i: usize,
        slot: usize,
        expected: Option<(Id, u64, Bank, u8)>,
        down: bool,
        shift: bool,
    ) -> Result<()> {
        self.core.pad(self, i, slot, expected, down, shift)
    }
    fn link(&self, sides: [usize; 2]) -> Result<()> {
        let b = self.mode.lock().session()?.live.lock().mix.board;
        ensure!(sides.iter().all(|&i| b.decks[i].ready()), "Load both edits");
        let ids = sides.map(|i| b.decks[i].id);
        let marks = sides.map(|i| b.decks[i].marks);
        {
            let mut data = self.data.lock();
            data.links.retain(|x| x.ids != ids);
            data.links.push(Link { ids, marks });
        }
        self.save()
    }
    fn recall(&self, n: usize, sides: [usize; 2]) -> Result<()> {
        let pair = self
            .data
            .lock()
            .links
            .get(n)
            .context("Missing pair")?
            .clone();
        let mode = self.mode.lock();
        let s = mode.session()?;
        ensure!(
            s.status.lock().role == Actor::Solo,
            "Recall a saved pair in offline practice"
        );
        let b = s.planned();
        ensure!(
            sides.iter().all(|&i| !b.decks[i].playing),
            "Pause the selected decks first"
        );
        for (i, side) in sides.into_iter().enumerate() {
            self.submit_control(s, Change::select(side, pair.ids[i], pair.marks[i], 0), None)?;
        }
        Ok(())
    }
    // The grid and any resnapped markers must land in one collection revision.
    // Roll back both catalogue fields if the replacement file cannot be saved.
    fn edit(&self, v: &Value) -> Result<()> {
        let edit = self.regrid(v)?;
        let id = edit.id;
        let verify = edit.phrases.is_some();
        let _serialize = self.files.lock();
        let mut data = self.data.lock();
        let old_notes = data.catalog.local.get(&id).cloned();
        let before = {
            let mut entries = self.lib.entries.write();
            let e = entries.get_mut(&id).context("Missing file")?;
            let before = e.clone();
            edit.apply(e, data.catalog.local.entry(id).or_default(), v);
            before
        };
        if let Err(error) = self.write_collection(&mut data, verify) {
            self.lib.entries.write().insert(id, before);
            if let Some(notes) = old_notes {
                data.catalog.local.insert(id, notes);
            } else {
                data.catalog.local.remove(&id);
            }
            return Err(error);
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }
    /// A cue or drop mark set from the controller.
    fn mark_soon(&self, v: &Value) -> Result<()> {
        let edit = self.regrid(v)?;
        {
            let mut data = self.data.lock();
            let mut entries = self.lib.entries.write();
            let id = edit.id;
            let e = entries.get_mut(&id).context("Missing file")?;
            edit.apply(e, data.catalog.local.entry(id).or_default(), v);
        }
        self.save_soon();
        Ok(())
    }
    pub fn dispatch(self: &Arc<Self>, v: Value) -> Result<Value> {
        // Setting and room changes, kept for agents' `/events`.
        let noted = agent::noted(&v).then(|| v.clone());
        let result = self.dispatch_input(v);
        if result.is_ok()
            && let Some(v) = noted
        {
            self.agent.note_command(&v);
        }
        result
    }
    fn dispatch_input(self: &Arc<Self>, v: Value) -> Result<Value> {
        let source = input::source(&v);
        if source == InputSource::Unknown {
            return self.command(v);
        }
        let target = self
            .activity
            .enabled()
            .then(|| v["gesture"].as_str().map(str::to_owned))
            .flatten();
        let down = v["down"] != false && v["change"]["op"] != "cue_off";
        let result = input::from(source, || self.command(v));
        if result.is_ok()
            && let Some(target) = target
        {
            self.activity.note(&target, source, down);
        }
        result
    }
    fn command(self: &Arc<Self>, v: Value) -> Result<Value> {
        let cmd = v["cmd"].as_str().context("Missing command")?;
        // The rest of the desk stays with the DJ during a control check.
        if matches!(
            cmd,
            "devices" | "midi_patch" | "midi_options" | "learn" | "unbind"
        ) {
            ensure!(!self.midi.checking(), "Finish checking controls first");
        }
        match cmd {
            // The window reads this all through a call. It takes no desk lock,
            // so letting go of Talk never waits for a file or a device.
            "voice_key" => {
                // Rehearsals never look at the real keyboard.
                if let Some(key) = v.get("key") {
                    let key = key.as_str().filter(|_| !Midi::isolated(self));
                    self.voice_keys.set(key, v["anywhere"] == true)?;
                }
                return Ok(self.voice_keys.view());
            }
            "sharing" => return self.sharing.lock().request(self, &v),
            "computers" => return self.computers_request(&v),
            "buffer_hints" => {
                let side = field(&v, "side")?;
                let id = field(&v, "id")?;
                let rev = field(&v, "rev")?;
                let mut positions: Vec<usize> = field(&v, "positions")?;
                ensure!(
                    side < DECKS && positions.len() <= 8,
                    "Invalid audio positions"
                );
                if v["share"] == true {
                    self.mode
                        .lock()
                        .session()?
                        .buffer_hints(side, id, rev, &positions);
                }
                if let Some(frame) = v["pending"].as_u64() {
                    positions.insert(0, frame as usize);
                }
                self.stems.set_hints(side, id, rev, &positions);
            }
            "prepare_local" => self.queue_local(&v)?,
            "cover" => {
                let row = self.lib.lookup(field::<Id>(&v, "id")?)?;
                let image = embedded_cover(&row.path).and_then(|data| crate::art::data_url(&data));
                return Ok(image.map_or(Value::Null, Value::String));
            }
            "obs" => return self.obs(&v),
            "obs_control" => return self.obs_control(&v),
            "visuals" => {
                self.agent.check_action(&v)?;
                ensure!(
                    crate::flags::on(crate::flags::Flag::Stage),
                    "Stage is unavailable"
                );
                return self.visuals.command(&self.root, &v);
            }
            "agent" => return self.agent(&v),
            "agent_bridge" => return self.agent.bridge(&v),
            "clip_open" | "clip_close" | "clip_preview" | "clip_stop" | "clip_wave"
            | "clip_save" => return self.clip_request(cmd, &v),
            "spectrum" => {
                let phones = v["phones"] == true;
                let mut block = spectrum::buffer();
                let route = self.route.lock().clone();
                match route {
                    Source::Live(l) if phones || v["speakers"] == true => {
                        l.lock().monitor_spectrum.read(phones, &mut block)
                    }
                    Source::Live(l) => l.lock().spectrum.read(false, &mut block),
                    Source::Review(r) => r.lock().spectrum.read(phones, &mut block),
                }
                return Ok(json!(spectrum::measure(&block)));
            }
            "stems" => self.stem_request(&v)?,
            "headset" => self.headset.configure(
                self,
                field(&v, "options")?,
                field(&v, "preview")?,
                v["show"].as_bool(),
                v["recenter"] == true,
            )?,
            "headset_state" => return Ok(json!(self.headset.status())),
            "cue_listen" | "cue_stop" => return self.cue_preview(cmd, &v),
            "drop_open" | "drop_listen" | "drop_stop" | "drop_mix" | "drop_status" => {
                return self.drop_command(cmd, &v);
            }
            "sample_open" | "sample_wave" | "sample_edit" | "sample_listen" | "sample_stop" => {
                return self.sample_command(cmd, &v);
            }
            "updates" => {
                let result = self.updates.handle(&v, || {
                    let mode = self.mode.lock();
                    let Ok(s) = mode.session() else { return false };
                    if s.status.lock().role != Actor::Solo
                        || selecta_room::stage::keeping_time_for_others()
                    {
                        return false;
                    }
                    let l = s.live.lock();
                    l.mix.board.decks.iter().all(|d| !d.playing)
                });
                let action = v["action"].as_str().unwrap_or("status");
                if action != "status" {
                    crate::logs::line(&match &result {
                        Ok(s) => format!(
                            "updates {action}: available {} · pending {}",
                            s["update"]["build"], s["pending"]
                        ),
                        Err(e) => format!("updates {action} failed. {e:#}"),
                    });
                }
                return result;
            }
            "selecta_analytics" => {
                return crate::analytics::request(&v, self.usage.network_available());
            }
            "open_friends" => {
                let link = crate::https::friend_link(v["action"].as_str(), v["code"].as_str())?;
                crate::https::open_in_browser(&link)?;
                return Ok(Value::Null);
            }
            "usage_settings" => return Ok(self.usage.settings()),
            "usage_set" => self.usage.configure(field(&v, "choice")?)?,
            "snapshot" => return Ok(self.snapshot(v["navigation"] == true)),
            "record_phrases" => {
                let side: usize = field(&v, "side")?;
                let id: Id = field(&v, "id")?;
                let rev: u64 = field(&v, "rev")?;
                let markers: Vec<phrases::PhraseMarker> = field(&v, "markers")?;
                let primary = phrases::primary_drop(&markers, field(&v, "primary")?);
                let mode = self.mode.lock();
                let Mode::Active(session) = &*mode else {
                    return Ok(Value::Null);
                };
                let mut live = session.live.lock();
                let deck = *live.mix.board.decks.get(side).context("Invalid deck")?;
                if deck.ready()
                    && (deck.id, deck.rev) == (id, rev)
                    && let Some(rec) = &mut live.recorder
                {
                    for marker in &markers {
                        marker.validate(deck.length as u64)?;
                    }
                    rec.record_phrases(side, &deck, markers, primary);
                }
            }
            "shown" => self.shown(
                field(&v, "token")?,
                field(&v, "board")?,
                field(&v, "phones")?,
            ),
            "library" => {
                if let Some(delta) = v["since"]
                    .as_u64()
                    .and_then(|since| self.playlist_delta(since))
                {
                    return Ok(delta);
                }
                return Ok(self.collection());
            }
            "analysis" => return self.analyze_loaded(&v),
            "cancel_grids" => {
                self.cancel_grids();
                return Ok(Value::Null);
            }
            "native_resolve" => return self.resolve_native(&v),
            "selecta" | "vrdex" | "vrdex_picture" | "vrdex_sets" => {
                return self.services.handle(cmd, &v);
            }
            "selecta_apply" => return self.apply_selecta(&v),
            "selecta_download" => return self.get_group_file(&v),
            "deck_setting" if v["setting"] == "start_with_windows" => {
                ensure!(self.qa.is_empty(), "Not available in a rehearsal");
                let on = field(&v, "on")?;
                crate::tray::start_with_windows(&self.app_dir, on)?;
                self.start_with_windows.store(on, Ordering::Relaxed);
            }
            "deck_setting" => {
                self.preferences.deck_setting(&v)?;
            }
            "stem_cache" => return self.stem_cache(&v),
            "build" => return Ok(json!(selecta_room::version::Build::default())),
            "features" => return Ok(crate::flags::report(&self.root)),
            "feature_set" => {
                crate::flags::set(&self.root, &field::<String>(&v, "name")?, field(&v, "on")?)?
            }
            "pointer" => {
                if let Some(mode) = self.mode.try_lock()
                    && let Ok(s) = mode.session()
                {
                    s.pointer(field(&v, "point")?);
                }
                return Ok(Value::Null);
            }
            "preview" | "manage" | "lead" | "react" => self.room_request(cmd, &v)?,
            // The public room list. Join one with {"cmd":"join","invite":room.invite}.
            "public_rooms" => {
                let rooms = match v.get("code") {
                    None | Some(Value::Null) => selecta_room::stage::public_rooms()?,
                    Some(code) => selecta_room::stage::lookup_listener(
                        code.as_str().context("Invalid listener code")?,
                    )?,
                };
                return Ok(json!(
                    rooms
                        .iter()
                        .map(|r| {
                            let mut v = json!(r);
                            v["invite"] = json!(r.invite());
                            v["problem"] = json!(r.problem());
                            v
                        })
                        .collect::<Vec<_>>()
                ));
            }
            // Help â†’ Privacy. A fixed page; the guide isn't shipped because
            // older updaters accept only the existing guide names.
            "privacy_page" => {
                crate::https::open_in_browser(&url::Url::parse(
                    "https://github.com/BITRATE-Labs/selecta-desktop/blob/main/docs/Privacy.md",
                )?)?;
                return Ok(Value::Null);
            }
            "soundcloud_upload_page" => {
                if self.qa.is_empty() {
                    crate::https::open_in_browser(&url::Url::parse(
                        crate::https::SOUNDCLOUD_UPLOAD,
                    )?)?;
                }
                return Ok(Value::Null);
            }
            "beatport" => return self.beatport_request(&v),
            "privacy" | "previews" | "xml" | "cancel_xml" | "cancel_import" | "playlist"
            | "cues" | "pads" | "bank" | "pad" => {
                return self.library_request(cmd, &v);
            }
            #[cfg(windows)]
            "drop_files" => {
                let mut paths = self.drops.take(&field::<String>(&v, "ticket")?)?;
                if v["playlist"] == true {
                    ensure!(
                        self.qa.is_empty() && paths.len() == 1,
                        "Drop one playlist at a time"
                    );
                    return self.preview_playlist(paths.remove(0));
                }
                return self.add_files(paths);
            }
            "soundcloud_playlists" => return self.soundcloud_lists(&v),
            "playlist_export" => return self.export_playlist(&v),
            "playlist_pick" => {
                ensure!(
                    self.qa.is_empty(),
                    "Choose a playlist outside the test session"
                );
                self.mode.lock().session()?;
                let Some(path) = rfd::FileDialog::new()
                    .set_title("Import a playlist")
                    .add_filter("Playlists", &["selecta", "xml", "m3u", "m3u8"])
                    .pick_file()
                else {
                    return Ok(Value::Null);
                };
                return self.preview_playlist(path);
            }
            "reference_file" => return self.link_reference(&v),
            "soundcloud_connect" => {
                crate::soundcloud::connect()?;
                return Ok(Value::Null);
            }
            "soundcloud_search" => {
                let id: String = field(&v, "id")?;
                ensure!(
                    id.starts_with("ref:soundcloud:"),
                    "Choose a SoundCloud track"
                );
                let query = {
                    let data = self.data.lock();
                    let label = data.catalog.reference_search(&id)?;
                    ensure!(!label.trim().is_empty(), "No track name available");
                    label
                };
                let mut url = url::Url::parse("https://soundcloud.com/search/sounds")?;
                url.query_pairs_mut().append_pair("q", &query);
                if self.qa.is_empty() {
                    crate::https::open_in_browser(&url)?;
                }
                return Ok(Value::Null);
            }
            "playlist_accept" => return self.accept_playlist(&v),
            "import" => return self.add_folder(&v),
            "control" => {
                let approval = v["allowRoom"]
                    .as_str()
                    .zip(field::<Id>(&v, "allowEdit").ok());
                let change = field(&v, "change")?;
                self.smart_load(&v, || self.control_in(change, approval))?
            }
            "phones" => self.phones(v)?,
            "edit" => self.edit(&v)?,
            "link" => self.link(Core::pair(&v)?)?,
            "recall" => self.recall(field(&v, "n")?, Core::pair(&v)?)?,
            "arm_recording" => {
                if !self.qa.is_empty() {
                    return Ok(Value::Null);
                }
                let mode = self.mode.lock();
                let s = mode.session()?;
                let replay = field(&v, "replay")?;
                let wav = field(&v, "wav")?;
                {
                    let live = s.live.lock();
                    if live.recorder.is_some()
                        || live
                            .armed
                            .as_ref()
                            .is_some_and(|r| r.wav == wav && r.replay == replay)
                    {
                        return Ok(Value::Null);
                    }
                }
                self.prepare_recording(s, replay, wav, true)?;
            }
            "disarm_recording" => {
                let rec = {
                    let mode = self.mode.lock();
                    let mut live = mode.session()?.live.lock();
                    live.armed = None;
                    if live.recorder.as_ref().is_some_and(|r| r.automatic) {
                        live.at_boundary();
                        live.recorder.take()
                    } else {
                        None
                    }
                };
                if let Some(rec) = rec {
                    rec.close()?;
                }
            }
            "start" => {
                let mode = self.mode.lock();
                return Ok(json!(self.start(
                    mode.session()?,
                    field(&v, "replay")?,
                    field(&v, "wav")?
                )?));
            }
            "stop" => return Ok(json!(self.finish()?)),
            "record_flag" => {
                // Sample the recorder's own clock. No disk access, serialization
                // or UI timing estimate while holding the live mixer lock.
                let (key, at) = {
                    let mode = self.mode.lock();
                    let mut live = mode.session()?.live.lock();
                    let rec = live.recorder.as_mut().context("Start recording first")?;
                    ensure!(!rec.failed, "The recording has stopped");
                    let key = rec
                        .root
                        .file_name()
                        .and_then(|n| n.to_str())
                        .context("Missing recording name")?;
                    (key.to_owned(), rec.flag())
                };
                self.data.lock().set_flag(&key, at, true);
                self.save()?;
                return Ok(json!(at));
            }
            "takes" => return self.takes(),
            "recordings" => {
                if v["action"] == "passages" {
                    return self.recorded_passages(&v);
                }
                self.recordings(&v)?
            }
            "review" => {
                return self.review_open(
                    field::<String>(&v, "key")?.as_str(),
                    serde_json::from_value(v["consent"].clone())?,
                );
            }
            "listen" | "seek" | "review_range" => {
                let mode = self.mode.lock();
                let Mode::Review(key, player) = &*mode else {
                    bail!("Open a recording first")
                };
                if let Some(for_key) = v["key"].as_str() {
                    ensure!(key == for_key, "The recording changed");
                }
                let mut p = player.lock();
                if cmd == "review_range" {
                    let start: u64 = field(&v, "start")?;
                    let end: u64 = field(&v, "end")?;
                    ensure!(
                        start < end && end <= p.history.info.frames,
                        "Invalid set range"
                    );
                    p.set_range =
                        (start != 0 || end != p.history.info.frames).then_some(start..end);
                    if !p.playing && v["focus"].as_bool() == Some(true) {
                        p.seek(start);
                    }
                    return Ok(Value::Null);
                }
                // An explicit pause is idempotent. A drag finishes in one step
                // so playback can never restart at the old position first.
                let playing = v["playing"].as_bool().unwrap_or_else(|| {
                    if cmd == "listen" {
                        !p.playing
                    } else {
                        p.playing
                    }
                });
                if playing && !p.playing {
                    ensure!(
                        p.complete(),
                        "Import all the exact edits to hear this recording"
                    );
                }
                if cmd == "seek" {
                    p.seek(field(&v, "at")?);
                } else if playing
                    && (p.cursor >= p.history.info.frames
                        || p.set_range.as_ref().is_some_and(|r| r.end == p.cursor))
                {
                    let start = p.set_range.as_ref().map_or(0, |r| r.start);
                    p.seek(start);
                }
                p.playing = playing;
            }
            "moment" => {
                let key = field::<String>(&v, "key")?;
                let at = field::<u64>(&v, "at")?;
                let mode = self.mode.lock();
                let Mode::Review(name, player) = &*mode else {
                    bail!("Open the recording first")
                };
                ensure!(
                    *name == key && at <= player.lock().history.info.frames,
                    "Choose a point in this recording"
                );
                let points = if let Some(flag) = v["flagged"].as_bool() {
                    self.data.lock().set_flag(name, at, flag)
                } else {
                    self.data.lock().annotate(
                        name,
                        at,
                        v["note"].as_str(),
                        v["favorite"].as_bool(),
                    )?
                };
                drop(mode);
                self.save()?;
                return Ok(json!(points));
            }
            "tracklist_sources" | "tracklist_preview" | "tracklist_save" | "tracklist_copy"
            | "tracklist_package" => {
                return self.tracklist(cmd, &v);
            }
            "export" => {
                let (key, history) = {
                    let mode = self.mode.lock();
                    let Mode::Review(key, p) = &*mode else {
                        bail!("Open a replay first")
                    };
                    (key.clone(), p.lock().history.clone())
                };
                let path = self.root.join("Exports").join(format!("{key}.csv"));
                history.export(&path)?;
                return Ok(json!(path));
            }
            "retry" => {
                let mut mode = self.mode.lock();
                let mut live = mode.review()?.lock().retry()?;
                live.mix.board.output = self.preferences.get().output;
                let s = Session::solo(self.lib.clone(), live);
                let key = self.start(&s, true, field(&v, "wav")?)?;
                self.practice(&mut mode, s);
                return Ok(json!(key));
            }
            "cancel_room" => {
                let _ = self.room_attempt.compare_exchange(
                    field(&v, "attempt")?,
                    0,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                );
            }
            "room" if v["startupCheck"] == true => {
                return Ok(json!(
                    if self.startup_claimed.swap(true, Ordering::AcqRel) {
                        "skip"
                    } else if session::previous_clock(&self.root) {
                        "previous"
                    } else {
                        "ready"
                    }
                ));
            }
            "offline" | "host" | "room" | "join" => {
                let mut saving = takes::Saving(self, None);
                let mut mode = self.mode.lock();
                let startup = cmd == "room" && v["startup"] == true;
                if startup {
                    self.startup_idle(mode.session()?)?;
                }
                if cmd == "offline" && v["endShared"] == true {
                    let session = mode.session()?;
                    ensure!(session.status.lock().role != Actor::Solo, "No shared set");
                } else if matches!(cmd, "room" | "join") {
                    mode.room_switch(&v)?;
                } else {
                    mode.replaceable()?;
                }
                if cmd != "offline" {
                    self.audio.inputs_off()?;
                }
                let mut faults = Faults::default();
                if self.qa.starts_with("cuts-")
                    || self.qa.starts_with("rates-")
                    || self.qa.starts_with("duet-")
                    || self.qa.starts_with("flip-")
                    || self.qa.starts_with("quad-")
                    || self.qa.starts_with("set")
                {
                    faults.delay = std::time::Duration::from_millis(if self.qa.ends_with("host") {
                        13
                    } else {
                        47
                    });
                }
                if matches!(self.qa.as_str(), "host" | "friend") {
                    faults.delay =
                        std::time::Duration::from_millis(if self.qa == "host" { 13 } else { 47 });
                    faults.slow = self
                        .lib
                        .list()
                        .iter()
                        .find(|t| t.path.ends_with("Selecta Lab - Thread the Rain.wav"))
                        .map(|e| e.id);
                }
                let local_trial = !self.qa.is_empty() && !self.qa.starts_with("internet-");
                ensure!(local_trial || cmd != "host", "Create a room with a code");
                let session = match cmd {
                    "room" | "join" if !local_trial => {
                        let current = mode.session()?;
                        ensure!(
                            current.status.lock().role == Actor::Solo,
                            "Leave the current room first"
                        );
                        let previous = current.live.clone();
                        let attempt: u64 = field(&v, "attempt")?;
                        ensure!(attempt != 0, "Try opening the room again");
                        self.room_attempt.store(attempt, Ordering::Release);
                        // Don't disconnect an offline mixer or lock the device
                        // while DNS, TLS or a room admission is pending.
                        drop(mode);
                        let pending = self.coded_room(cmd, &v, attempt, faults)?;
                        mode = self.mode.lock();
                        ensure!(
                            Arc::ptr_eq(&previous, &mode.session()?.live),
                            "Your session changed. Try again"
                        );
                        mode.room_switch(&v)?;
                        if startup {
                            self.startup_idle(mode.session()?)?;
                        }
                        self.audio.inputs_off()?;
                        ensure!(
                            self.room_attempt
                                .compare_exchange(attempt, 0, Ordering::AcqRel, Ordering::Acquire)
                                .is_ok(),
                            "Cancelled"
                        );
                        pending
                    }
                    // Offline regression runs keep their traffic on loopback.
                    "host" => {
                        Session::host(self.lib.clone(), std::net::Ipv4Addr::LOCALHOST, 0, faults)?
                    }
                    "room" => {
                        let playout = if v.get("playout").is_some() {
                            field(&v, "playout")?
                        } else {
                            Playout::Standard
                        };
                        let bootstrap =
                            self.launch_clock(Some(std::net::Ipv4Addr::LOCALHOST), playout)?;
                        self.shared_session(&v, &bootstrap, faults)?
                    }
                    "join" => {
                        let invite = field::<String>(&v, "invite")?;
                        let invite = invite.trim();
                        if invite.starts_with("selecta1/127.0.0.1:") {
                            Session::join(self.lib.clone(), invite, faults)?
                        } else {
                            ensure!(
                                invite.starts_with("selecta2/127.0.0.1:"),
                                "Only loopback rooms are available in this test profile"
                            );
                            self.shared_session(&v, invite, faults)?
                        }
                    }
                    _ => Session::solo(self.lib.clone(), self.preferences.get().offline()),
                };
                if session.status.lock().group.is_some() {
                    self.usage.enter(cmd == "room")
                }
                let carry =
                    if cmd == "room" && v["bringTracks"] == true && !v["replaceDecks"].is_null() {
                        mode.room_switch(&v)?;
                        Some(mode.session()?.planned().decks)
                    } else {
                        None
                    };
                if let Ok(s) = mode.session() {
                    saving.1 = takes::detach(&mut s.live.lock());
                }
                self.practice(&mut mode, session);
                if startup {
                    return Ok(json!(mode.session()?.status.lock().invite));
                }
                if let Some(decks) = carry {
                    let room = mode.session()?;
                    for (side, d) in decks.into_iter().enumerate() {
                        if d.ready()
                            && let Err(e) = self.submit_control(
                                room,
                                Change::select(side, d.id, d.marks, 0),
                                None,
                            )
                        {
                            self.warn(format!("Deck {} could not load: {e}", side + 1));
                        }
                    }
                }
            }
            "desktop_cue_level" => self
                .audio
                .status
                .lock()
                .desktop
                .level(field(&v, "level")?)?,
            "desktop_cue" => self
                .audio
                .desktop_cue(field(&v, "device")?, field(&v, "level")?)?,
            "audio_devices" => self.audio.refresh()?,
            "asio_drivers" => return Ok(json!(self.audio.drivers()?)),
            "asio_inspect" => return Ok(json!(self.audio.inspect(field(&v, "name")?)?)),
            "audio" => {
                let c: audio::Choice = field(&v, "choice")?;
                ensure!(c.pair <= 32, "Invalid channel pair");
                // Another mic on the same outputs leaves them playing.
                if v["choice"]["microphone"].is_string() && self.audio.only_mic_changes(&c) {
                    self.choose_mic(&c.microphone)?;
                    return Ok(Value::Null);
                }
                let wired = c.wired();
                let mut saving = takes::Saving(self, None);
                // Output-only driver checks can take seconds. Keep transport
                // available while the existing device is still playing.
                // Inputs that are armed now would come back after a failed switch,
                // so no room or replay may start meanwhile.
                let mode = (wired || self.audio.armed()).then(|| self.mode.lock());
                if let Some(mode) = &mode
                    && wired
                {
                    let s = mode.session()?;
                    ensure!(
                        s.status.lock().role == Actor::Solo,
                        "Use external audio only during offline practice"
                    );
                    // A replay can't contain a live input. The next recording can.
                    ensure!(
                        s.live
                            .lock()
                            .recorder
                            .as_ref()
                            .is_none_or(|r| r.automatic || !r.replay),
                        FINISH_RECORDING
                    );
                }
                let unless = v["unless"].as_str();
                let strict = unless == Some("busy");
                self.audio.change(c, || {
                    if unless.is_none() {
                        return Ok(());
                    }
                    if let Some(mode) = &mode {
                        return self.interruptible(mode.session()?, strict);
                    }
                    // Audio access is held here, and others take it after the mode.
                    let mode = self
                        .mode
                        .try_lock_for(std::time::Duration::from_secs(1))
                        .context("Selecta is busy. Audio unchanged.")?;
                    self.interruptible(mode.session()?, strict)
                })?;
                let mode = mode.unwrap_or_else(|| self.mode.lock());
                // Only now: a refused or failed change keeps the recording whole.
                // The mic opens muted. A line already selected on the mixer can
                // reach the last few milliseconds of this recording's WAV.
                if wired && let Ok(s) = mode.session() {
                    let mut live = s.live.lock();
                    if live.recorder.as_ref().is_some_and(|r| r.replay) {
                        saving.1 = takes::detach(&mut live);
                    }
                }
                drop(mode);
                self.end_mic_effect()?;
            }
            "speakers" => {
                let value = field::<f32>(&v, "value")?;
                ensure!((0.0..=1.0).contains(&value), "Invalid speaker level");
                self.audio.local.lock().speakers = value;
                self.preferences.speakers(value);
            }
            "local_audio" => {
                let name = field::<String>(&v, "name")?;
                let value: f64 = field(&v, "value")?;
                if matches!(name.as_str(), "mic" | "miccue") && value > 0. {
                    let press = self.audio.press(name == "miccue");
                    self.mic_live(&name, value, press)?;
                    return Ok(Value::Null);
                }
                let mode = self.mode.lock();
                mode.session()?;
                self.audio.local_control(&name, field(&v, "side")?, value)?;
            }
            "qa_bus" if self.qa.starts_with("flx10") => {
                return Ok(json!(self.audio.status.lock().simulated));
            }
            "devices" => self
                .midi
                .connect(Arc::downgrade(self), field(&v, "enable")?)?,
            "dual" => self.dual(field(&v, "side")?)?,
            "midi" => return Ok(self.midi.report()),
            "midi_pickup" => self.midi.configure_pickup(&v)?,
            "midi_ports" => return self.midi.port_report(self),
            "midi_patch" => self.midi.choose_ports(self, field(&v, "patch")?)?,
            "midi_check" => {
                return self.midi.check_action(
                    self,
                    v["action"].as_str().unwrap_or("stop"),
                    v["side"].as_u64().map(|i| i as usize),
                );
            }
            "calibrate" => self
                .midi
                .calibrate(self, v["action"].as_str().unwrap_or("cancel"))?,
            "midi_options" => {
                let change = field(&v, "settings")?;
                self.midi.configure(self, change)?;
                if matches!(change, crate::midi::Setting::Remaining(_)) {
                    self.pads.lock().time = [None; DECKS];
                }
            }
            "midi_view" => self.pad_view(&v)?,
            "qa_midi" if self.flx_fixture() => {
                self.midi.test_message(
                    self,
                    v["port"].as_str().unwrap_or("lab-flx"),
                    field(&v, "packets")?,
                )?;
            }
            "qa_release" if self.qa.starts_with("flx10") => self.release_hardware(),
            "qa_lights" if self.flx_fixture() => {
                return Ok(json!(self.midi.test_packets(self.feedback_panel())));
            }
            "binding" => return self.midi.binding(self, &v),
            "qa_workload" if self.qa == "motion-one" => {
                return Ok(json!(self.root.join("synthetic-load").is_file()));
            }
            "qa_blocks" if self.qa == "motion-one" => return Ok(json!(self.audio.lab_blocks()?)),
            "qa_device" if self.qa.starts_with("rates-") => {
                return Ok(json!(
                    self.audio.capture_device(&self.root, field(&v, "start")?)?
                ));
            }
            "qa_phase"
                if self.qa.starts_with("auto-")
                    || self.qa.starts_with("beatport-")
                    || self.qa.starts_with("set-pass-")
                    || self.qa.starts_with("tempo-")
                    || self.qa == "tracklist-one"
                    || self.qa.starts_with("rates-")
                    || self.qa.starts_with("faders-")
                    || self.qa.starts_with("monitor-")
                    || self.qa.starts_with("displays-")
                    || self.qa == "tools-one"
                    || self.qa.starts_with("resize-")
                    || self.qa.starts_with("mapping-")
                    || self.qa == "diagnostics-one"
                    || self.qa.starts_with("pointers-")
                    || self.qa.starts_with("internet-")
                    || self.qa == "meters-one"
                    || self.qa.starts_with("libraries-")
                    || self.qa == "replay-one"
                    || self.qa == "drops-one"
                    || self.qa.starts_with("updates-")
                    || self.qa.starts_with("group-")
                    || self.qa.starts_with("connections-")
                    || self.qa.starts_with("cuts-")
                    || self.qa.starts_with("circle-")
                    || self.qa.starts_with("roles-") =>
            {
                let phase: String = field(&v, "phase")?;
                ensure!(
                    !phase.is_empty()
                        && phase.len() <= 50
                        && phase
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-'),
                    "Invalid test phase"
                );
                let path = self
                    .root
                    .parent()
                    .context("No trial root")?
                    .join(format!("event-{phase}"));
                if v["set"] == true {
                    fs::write(&path, [])?;
                }
                return Ok(json!(path.is_file()));
            }
            "qa_room_code" if self.qa.starts_with("internet-") => {
                // The lab passes the ephemeral code once between two owned
                // profiles. No system clipboard, logs or persistent receipt.
                let path = self
                    .root
                    .parent()
                    .context("No trial root")?
                    .join("handover.tmp");
                if self.qa == "internet-one" {
                    let mode = self.mode.lock();
                    let session = mode.session()?;
                    let state = session.status.lock();
                    ensure!(
                        state.online && state.invite.len() == 24 && !state.invite.contains('/'),
                        "No room code"
                    );
                    use std::io::Write;
                    fs::File::create_new(path)?.write_all(state.invite.as_bytes())?;
                } else if path.is_file() {
                    let code = fs::read_to_string(&path)?;
                    if code.len() == 24 && !code.contains('/') {
                        fs::remove_file(&path)?;
                        return Ok(json!(code));
                    }
                }
                return Ok(Value::Null);
            }
            "qa_code" if self.qa.starts_with("circle-") || self.qa.starts_with("roles-") => {
                let path =
                    self.root
                        .parent()
                        .context("No trial root")?
                        .join(if self.qa == "roles-five" {
                            "new-invite"
                        } else {
                            "handshake"
                        });
                if !path.is_file() {
                    return Ok(Value::Null);
                }
                let code = fs::read_to_string(path)?;
                if !code.starts_with("selecta2/127.0.0.1:") {
                    return Ok(Value::Null);
                }
                return Ok(json!(code));
            }
            "qa_invite"
                if self.qa.ends_with("host")
                    || matches!(self.qa.as_str(), "circle-one" | "roles-one" | "roles-two") =>
            {
                let mode = self.mode.lock();
                let code = mode.session()?.status.lock().invite.clone();
                ensure!(
                    code.starts_with("selecta1/127.0.0.1:")
                        || code.starts_with("selecta2/127.0.0.1:"),
                    "Only loopback in test mode"
                );
                let path =
                    self.root
                        .parent()
                        .context("No trial root")?
                        .join(if self.qa == "roles-two" {
                            "new-invite"
                        } else {
                            "handshake"
                        });
                use std::io::Write;
                fs::File::create_new(path)?.write_all(code.as_bytes())?;
            }
            "qa_join" if self.qa.ends_with("friend") => {
                let code = fs::read_to_string(
                    self.root
                        .parent()
                        .context("No trial root")?
                        .join("handshake"),
                )?;
                ensure!(
                    code.starts_with("selecta1/127.0.0.1:")
                        || code.starts_with("selecta2/127.0.0.1:"),
                    "Only loopback in test mode"
                );
                return self.dispatch(json!({"cmd":"join","invite":code,"name":"Friend"}));
            }
            "qa_duplicate" if self.qa == "friend" || self.qa == "circle-two" => {
                let mode = self.mode.lock();
                let s = mode.session()?;
                s.submit(s.change(1, Op::Play, 1.), None, true)?;
            }
            "qa_cut"
                if matches!(
                    self.qa.as_str(),
                    "friend" | "duet-flx10-parts-friend" | "circle-four" | "internet-two"
                ) =>
            {
                self.mode.lock().session()?.interrupt()
            }
            "qa_arm" | "qa_read" if self.qa == "response" => {
                let mut measure = self
                    .audio
                    .probe
                    .as_ref()
                    .context("No isolated observer")?
                    .lock();
                ensure!(measure.peak == 0., "Cue reached the master");
                if cmd == "qa_arm" {
                    return Ok(json!(measure.arm()));
                } else {
                    return Ok(json!(measure.result));
                }
            }
            "qa_room_delay" if self.qa == "setroompilot-beat-recovery-host" => {
                let delay = v["ms"].as_u64().context("Missing delay")?;
                ensure!(matches!(delay, 185 | 245), "Unknown rehearsal delay");
                self.mode
                    .lock()
                    .session()?
                    .delay_receiver(std::time::Duration::from_millis(delay))?;
            }
            "qa_stall" if !self.qa.is_empty() => {
                let mode = self.mode.lock();
                let s = mode.session()?;
                let mut live = s.live.lock();
                live.recorder.as_mut().context("No recorder")?.stall_writer(
                    std::time::Duration::from_millis(v["ms"].as_u64().unwrap_or(950).min(20_000)),
                );
            }
            _ => return Err(anyhow!("Unknown operation")),
        }
        Ok(Value::Null)
    }
}

impl std::ops::Deref for Desk {
    type Target = Core;
    fn deref(&self) -> &Core {
        &self.core
    }
}
impl Platform for Desk {
    fn copying(&self, side: usize) -> bool {
        self.native.pending.lock()[side].is_none() && self.awaits_copy(side)
    }
    fn checking(&self, side: usize) -> bool {
        self.native.pending.lock()[side].is_some() || self.awaits_copy(side)
    }
    fn settle(&self, side: usize) {
        self.native.pending.lock()[side] = None;
        self.drop_copy(side);
    }
    fn line(&self, side: usize) -> bool {
        self.audio.input_enabled(side) && self.audio.local.lock().input[side] == 1
    }
    fn running(&self) -> bool {
        self.audio.status.lock().mixing()
    }
    fn mic(&self) -> bool {
        self.audio.mic_enabled()
    }
    fn private(&self, id: Id) -> bool {
        self.data.lock().catalog.protected(id)
    }
    fn sample(&self, s: &Session, m: &mut Change) -> Result<()> {
        self.resolve_sample(s, m)
    }
    fn claim_grid(&self, id: Id) {
        self.grid_jobs.lock().claim(id);
    }
    fn pressed(&self) {
        if let Some(probe) = &self.audio.probe {
            probe.lock().pressed();
        }
    }
    fn jumps(&self) -> [[i16; 8]; 2] {
        self.data.lock().catalog.jumps()
    }
    fn hot_cue(&self, i: usize, d: &Deck, pad: usize, shift: bool) -> Result<Option<Change>> {
        self.hot_pad(i, d, pad, shift)
    }
    fn noted(&self, m: &Change) {
        self.pickup_noted(m);
        self.agent.note(m);
    }
}

#[cfg(test)]
mod review_tests {
    use super::*;

    #[test]
    fn a_flag_survives_restart_and_never_overwrites_a_note_or_star() {
        let mut data = Data::default();
        data.annotate("mix", 48000, Some("bass"), None).unwrap();
        data.annotate("mix", 48000, None, Some(true)).unwrap();
        data.set_flag("mix", 48000, true);
        data.set_flag("mix", 48000, true);
        data.set_flag("mix", 0, true);
        let mut restored: Data =
            serde_json::from_slice(&serde_json::to_vec(&data).unwrap()).unwrap();
        assert_eq!(restored.flags("mix", 47999), vec![0]);
        assert_eq!(restored.flags("mix", 48000), vec![0, 48000]);
        assert!(restored.flags("other", 48000).is_empty());
        let points = restored.points("mix");
        assert_eq!(points.len(), 2);
        assert!(points.iter().all(|p| p.flagged));
        assert_eq!(points[0].at, 0);
        restored.set_flag("mix", 0, false);
        let a = restored.set_flag("mix", 48000, false);
        assert_eq!(a.len(), 1);
        assert!(a[0].favorite && !a[0].flagged);
        assert_eq!(a[0].note, "bass");
    }

    #[test]
    fn annotations_preserve_old_favorites_and_remove_only_the_chosen_point() {
        let mut data = Data::default();
        data.favorites.insert("one".into(), 240);
        assert!(data.points("one")[0].favorite);
        data.annotate("one", 120, Some(" Bass here "), None)
            .unwrap();
        data.annotate("one", 120, None, Some(true)).unwrap();
        let mut data: Data = serde_json::from_slice(&serde_json::to_vec(&data).unwrap()).unwrap();
        assert_eq!(data.favorites["one"], 120);
        let a = data.points("one");
        assert_eq!(a.len(), 2);
        assert_eq!(a[0].note, "Bass here");
        assert!(a.iter().all(|m| m.favorite));
        assert!(
            data.annotate("one", 120, Some(&"y".repeat(401)), None)
                .is_err()
        );
        assert_eq!(data.points("one"), a);
        let b = data.annotate("one", 120, None, Some(false)).unwrap();
        assert_eq!(data.favorites["one"], 240);
        assert_eq!(b[0].note, "Bass here");
        assert!(!b[0].favorite);
        assert!(data.points("two").is_empty());
        let c = data.annotate("one", 120, Some(""), None).unwrap();
        assert_eq!(c.len(), 1);
        data.annotate("one", 240, None, Some(false)).unwrap();
        assert!(data.favorites.is_empty());
        assert!(data.points("one").is_empty());
    }
}
