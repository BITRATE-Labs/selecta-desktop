mod agent;
pub(crate) use agent::handoff as agent_handoff;
pub(crate) mod camera;
mod catalog;
mod changes;
mod clips;
mod comeback;
mod commands;
mod computers;
mod cuts;
mod diagnostics;
mod direct;
mod discord;
pub(crate) use discord::built_in as discord_built_in;
mod hardware;
mod health;
mod loopback;
mod microphone;
mod monitor;
mod obs;
mod obs_control;
mod open;
pub(crate) mod preferences;
mod preload;
mod review_sources;
mod session;
mod setup_copy;
mod setup_guard;
pub(crate) mod setup_library;
mod sharing;
mod stage;
mod stems;
mod takes;
mod tracklist;
mod updating;
mod visuals;
mod visuals_status;
use crate::{
    audio::{self, Audio, Route, Source},
    midi::{Gesture, Midi},
    usage::{Metric, Usage},
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use catalog::{Catalog, Importing, Plays};
use changes::Named;
use parking_lot::{Mutex, MutexGuard};
pub(crate) use selecta_desk::motion;
use selecta_desk::{
    Bank, Core, FINISH_RECORDING, Mode, Monitor, Pads, Platform, ReviewConsent, ShareOnce, field,
    input,
};
use selecta_engine::{take::*, *};
use selecta_room::{Faults, Library, LiveMutex, MAX_AHEAD, Session};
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
pub(crate) use takes::packing::run as pack_recordings;

fn stop_worker(stop: &AtomicBool, task: &mut Option<std::thread::JoinHandle<()>>) {
    stop.store(true, Ordering::Release);
    if let Some(worker) = task.take() {
        let _ = worker.join();
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Data {
    entries: Vec<Entry>,
    #[serde(default)]
    catalog: Catalog,
    #[serde(default)]
    samples: [Option<cuts::Saved>; 16],
    // Round-trip earlier saves without exposing or acting on these marks.
    #[serde(default, rename = "links")]
    retired_pairs: Vec<Value>,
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
fn listed_room(status: &selecta_room::Status) -> Option<&selecta_room::stage::View> {
    status.group.as_ref().filter(|g| {
        status.online
            && g.ended.is_none()
            && g.settings.listed == "Listed"
            && g.settings
                .listing
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
    })
}

pub struct Desk {
    discord: discord::Presence,
    /// For a press that finishes on another thread. The tray has none.
    me: std::sync::OnceLock<std::sync::Weak<Self>>,
    /// Tells the window of a controller's Play or Pause at once.
    pub on_transport: std::sync::OnceLock<Box<dyn Fn(Value) + Send + Sync>>,
    core: Core,
    computers: computers::Computers,
    sharing: Mutex<sharing::Sharing>,
    pub root: PathBuf,
    pub app_dir: PathBuf,
    pub headset: crate::headset::Monitor,
    voice_keys: crate::voice_key::VoiceKeys,
    pub qa: String,
    diagnostic_preview: Mutex<Option<diagnostics::Preview>>,
    usage: Usage,
    pub(crate) updates: crate::updates::Updates,
    services: crate::services::Services,
    route: Route,
    audio: Audio,
    pub midi: Arc<Midi>,
    data: Mutex<Data>,
    room_attempt: AtomicU64,
    startup_claimed: AtomicBool,
    /// What was on the decks when Selecta last ended, until they are back.
    left_behind: Mutex<Option<Board>>,
    files: Mutex<()>,
    review_read: Mutex<()>,
    unsaved: AtomicBool,
    saver: crossbeam_channel::Sender<()>,
    #[cfg(test)]
    disk: Mutex<()>,
    _writer: fs::File,
    stems: stems::Jobs,
    recordings: takes::Recordings,
    packing: Arc<takes::packing::Packing>,
    preload: preload::Queue,
    health: health::Health,
    obs: Mutex<Option<obs::Link>>,
    direct: Mutex<Option<direct::Active>>,
    obs_control: Mutex<obs_control::Control>,
    visuals: visuals::Store,
    visuals_status: Mutex<visuals_status::Judge>,
    camera: Arc<camera::Camera>,
    /// Who draws the picture and what is sent, as last seen.
    visuals_output: Mutex<Value>,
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
    vault: Mutex<catalog::vault::Vault>,
    // A stopped transfer may still be unwinding. Do not let it make a request
    // with the next account's key.
    account_work: parking_lot::RwLock<()>,
    sounds: catalog::sounds::Sounds,
    alike: catalog::alike::Alike,
    generation: changes::Changes,
    profile_revision: AtomicU64,
    /// The window's phrase and section starts for each loaded deck.
    phrase_lines: Mutex<[selecta_desk::catalog::PhraseLines; DECKS]>,
    /// Those that only gave a linked row the identity of its file.
    opened: AtomicU64,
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
    pub(crate) fn leave_selecta(&self) {
        self.discord.close();
        self.services.close();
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
    pub(crate) fn profile_revision(&self) -> u64 {
        self.profile_revision.load(Ordering::Acquire)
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
        self.queue_save();
    }
    /// The same for a change that says what it was.
    fn save_named(&self, held: &Data, what: Named) {
        self.named(held, what);
        self.queue_save();
    }
    fn queue_save(&self) {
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
        // read_library moves entries into the live map. Borrow them for
        // this write instead of copying every path, tag and title per edit.
        // Exhaustive destructuring keeps new fields visible at this boundary.
        #[derive(Serialize)]
        struct Saved<'a> {
            entries: Vec<&'a Entry>,
            catalog: &'a Catalog,
            samples: &'a [Option<cuts::Saved>; 16],
            links: &'a [Value],
            favorites: &'a HashMap<String, u64>,
            moments: &'a HashMap<String, Vec<Moment>>,
        }
        let library = self.lib.entries.read();
        let mut entries: Vec<_> = library.values().collect();
        entries.sort_by_cached_key(|e| e.label().to_lowercase());
        data.catalog.mark_for_older();
        let Data {
            entries: _,
            catalog,
            samples,
            retired_pairs,
            favorites,
            moments,
        } = data;
        let bytes = serde_json::to_vec(&Saved {
            entries,
            catalog,
            samples,
            links: retired_pairs,
            favorites,
            moments,
        });
        data.catalog.unmark_for_older();
        Ok(bytes?)
    }
    fn store_collection(&self, data: &mut MutexGuard<Data>) -> Result<()> {
        self.settle_privacy(data);
        let before = data.catalog.settle()?;
        if let Err(error) = self.write_collection(data, false) {
            before.put_back(&mut data.catalog);
            return Err(error);
        }
        Ok(())
    }
    /// The caller holds `files`, so saves stay in order. Controller input needs
    /// `data`, so it is unlocked during the disk write and locked again after.
    fn write_collection(&self, data: &mut MutexGuard<Data>, verify: bool) -> Result<()> {
        let position = data.catalog.writer.position();
        let result = self.collection_bytes(data).and_then(|bytes| {
            MutexGuard::unlocked(data, || {
                #[cfg(test)]
                let _disk = self.disk.lock();
                selecta_room::playlists::save(&self.root, &bytes, verify)
            })
        });
        if result.is_err() {
            data.catalog.writer.restart();
        } else {
            self.profile_revision.fetch_add(1, Ordering::Release);
            self.computer_saved(position);
        }
        result
    }
    fn practice(&self, mode: &mut Mode, session: Session) {
        *self.native.pending.lock() = [None; DECKS];
        self.midi.drain(false);
        // It opens to nobody new by itself.
        self.audio.mic_off();
        session.live.lock().on_air = Some(self.plays.tx.clone());
        if let Some(link) = self.obs.lock().as_ref() {
            link.follow(&session.live);
        }
        if let Some(link) = self.direct.lock().as_mut() {
            link.follow(&session.live);
        }
        *self.route.lock() = Source::Live(session.live.clone());
        self.core.enter(mode, session);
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
            room |= s.status.lock().with_people();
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
        if self.direct.try_lock().is_none_or(|o| o.is_some()) {
            found.push("a stream is running");
        } else if self.obs.try_lock().is_none_or(|o| o.is_some())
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
    fn review_open(
        &self,
        key: &str,
        consent: Option<ReviewConsent>,
        listen_first: bool,
    ) -> Result<Value> {
        // The current session plays until the history, exact clips and player
        // are ready and we know the same session is still ours. Its recording
        // goes on until then too, unless it is the one to open.
        let root = self.take_dir(key)?;
        let (previous, current) = {
            let mode = self.mode.lock();
            mode.check_review(consent.as_ref(), &root)?;
            ensure!(
                self.direct.lock().is_none(),
                "Stop the stream before opening a recording."
            );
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
        let (favorite, moments) = {
            let data = self.data.lock();
            (data.favorites.get(key).copied(), data.points(key))
        };
        let (p, missing_parts, missing_sources) =
            self.prepare_review(&root, favorite, listen_first)?;
        let history = p.history.clone();
        let master = p.from_master();
        let complete = p.complete();
        let player = Arc::new(Mutex::new(p));
        {
            let mut mode = self.mode.lock();
            mode.check_review(consent.as_ref(), &root)?;
            ensure!(
                self.direct.lock().is_none(),
                "Stop the stream before opening a recording."
            );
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
            let phones = match &*mode {
                Mode::Active(s) => {
                    let mut live = s.live.lock();
                    saving.1 = takes::detach(&mut live);
                    live.mix.phones.level
                }
                Mode::Review(_, current) => current.lock().preview_phones,
            };
            player.lock().preview_phones = phones;
            self.obs.lock().take();
            *self.route.lock() = Source::Review(player.clone());
            self.midi.drain(false);
            *self.pads.lock() = Pads::default();
            *mode = Mode::Review(key.to_string(), player);
        }
        self.usage.capture(Metric::ReviewOpened);
        let mut result = json!({"name":key,"info":history.info,"favorite":favorite,"moments":moments,
            "complete":complete,"master":master,"streamed":master,"missing_parts":missing_parts});
        review_sources::describe_timeline(&mut result, &history, missing_sources);
        Ok(result)
    }
    fn snapshot(&self, navigation: bool) -> Value {
        let (mut result, active) = self.view();
        result["preloading"] = self.preload.busy().into();
        let mut local = *self.audio.local.lock();
        if let Some((room, board)) = active {
            local.mic = self.mic_mode(&room, &board);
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
            self.midi.follow_room(&room);
            self.midi.telemetry(&mut result, &board, &local);
        }
        self.panel(&mut result, navigation);
        self.settings(&mut result);
        self.recordings_view(&mut result);
        if let Some(health) = self.health.view() {
            result["health"] = health;
        }
        if self.headset.status().active {
            result["headset"] = json!(true);
        }
        result["audio"] = json!(self.audio.status.lock().clone());
        self.clip_status(&mut result["audio"]);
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
        result["audio"]["local"] = json!(local);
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
            if let Some(ticket) = self.midi.profile_offer() {
                result["controller_review"] = json!(ticket);
            }
            result["navigation"] = json!(self.midi.drain(result["review"].is_null()));
            result["press"] = json!(self.press.lock().take());
        }
        result
    }
    /// The hand on its way to Play or Cue when the deck started by itself.
    /// It meant to start the music, and would stop it.
    fn pressed_by_habit(&self, m: &Change) -> bool {
        matches!(m.op, Op::Pause | Op::ReturnCue)
            && self.pads.lock().went_on.get(m.side).is_some_and(|on| {
                on.is_some_and(|(id, at)| id == m.id && at.elapsed().as_secs() < 1)
            })
    }
    fn control(&self, m: Change) -> Result<()> {
        if self.pressed_by_habit(&m) {
            return Ok(());
        }
        self.core.control(self, m)
    }
    fn control_in(&self, m: Change, approval: Option<ShareOnce<'_>>) -> Result<()> {
        if self.pressed_by_habit(&m) {
            return Ok(());
        }
        self.core.control_in(self, m, approval)
    }
    fn first_free_deck(&self, s: &Session) -> Result<(usize, u64)> {
        self.core.first_free_deck(self, s)
    }
    fn submit_control(
        &self,
        s: &Session,
        m: Change,
        approval: Option<ShareOnce<'_>>,
    ) -> Result<()> {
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
            if v["library"] == true || v["automatic"] == true {
                ensure!(
                    e.marks == field::<Marks>(v, "from")?,
                    "The grid changed. Reopen this track"
                );
            }
            let before = e.clone();
            edit.apply(e, data.catalog.local.entry(id).or_default(), v);
            before
        };
        let aligned = v["alignLinked"].is_boolean();
        let result = if aligned {
            data.catalog.apply_cue_grid(id);
            self.store_with_samples(&mut data)
        } else {
            self.write_collection(&mut data, verify)
        };
        if let Err(error) = result {
            self.lib.entries.write().insert(id, before);
            if let Some(notes) = old_notes {
                data.catalog.local.insert(id, notes);
            } else {
                data.catalog.local.remove(&id);
            }
            if aligned {
                data.catalog.apply_cue_grid(id);
            }
            return Err(error);
        }
        // Another name moves the track in every list and can match other files.
        // Linked cues belong to their source, not to the file.
        let renamed = (self.lib.entries.read().get(&id))
            .is_none_or(|e| (&e.title, &e.artist) != (&before.title, &before.artist));
        if aligned || renamed {
            self.generation.fetch_add(1, Ordering::Relaxed);
        } else {
            self.named(&data, Named::Tracks(vec![id]));
        }
        Ok(())
    }
    /// A cue or drop mark set from the controller.
    fn mark_soon(&self, v: &Value) -> Result<()> {
        let edit = self.regrid(v)?;
        let id = edit.id;
        let mut data = self.data.lock();
        {
            let mut entries = self.lib.entries.write();
            let e = entries.get_mut(&id).context("Missing file")?;
            edit.apply(e, data.catalog.local.entry(id).or_default(), v);
        }
        self.save_named(&data, Named::Tracks(vec![id]));
        Ok(())
    }
    pub fn dispatch(self: &Arc<Self>, v: Value) -> Result<Value> {
        // Setting and room changes, kept for agents' `/events`.
        let noted = agent::noted(&v).then(|| v.clone());
        let result = changes::asked(|| self.dispatch_input(v));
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
        input::from(source, || self.command(v))
    }
}

impl std::ops::Deref for Desk {
    type Target = Core;
    fn deref(&self) -> &Core {
        &self.core
    }
}
impl Platform for Desk {
    fn has_channel_fader(&self, side: usize) -> bool {
        self.midi.has_channel_fader(side)
    }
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
    fn starts(&self, side: usize, playing: bool) {
        if let Some(tell) = self.on_transport.get() {
            tell(json!({"sides":[side],"playing":playing}));
        }
    }
    fn noted(&self, m: &Change) {
        self.pickup_noted(m);
        if m.input == InputSource::Midi
            && matches!(m.op, Op::Play | Op::Pause)
            && let Some(tell) = self.on_transport.get()
        {
            let partner = m.partner.map(|_| m.partner_side());
            let sides: Vec<_> = std::iter::once(m.side).chain(partner).collect();
            tell(json!({"sides":sides,"playing":m.op == Op::Play}));
        }
        self.agent.note(m);
    }
}

#[cfg(test)]
mod fixtures;
#[cfg(test)]
mod review_start_tests;
#[cfg(test)]
mod review_tests;
