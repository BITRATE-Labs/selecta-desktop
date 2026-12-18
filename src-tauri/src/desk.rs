mod catalog;
mod clips;
mod cuts;
mod diagnostics;
mod hardware;
mod input;
mod monitor;
pub(crate) mod motion;
mod obs;
mod preferences;
mod preload;
mod session;
mod stems;
mod tracklist;
use crate::{
    audio::{self, Audio, Route, Source},
    midi::{Gesture, Midi},
    usage::{Metric, Usage},
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use catalog::{Bank, Catalog, Importing, Pads, Plays};
use parking_lot::Mutex;
use selecta_engine::{take::*, *};
use selecta_room::{Faults, Library, Session};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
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
enum Mode {
    Active(Session),
    Review(String, Arc<Mutex<Player>>),
}
#[derive(Deserialize)]
struct ReviewConsent {
    shared: bool,
    decks: [(Id, u64, u32); DECKS],
}
impl Mode {
    fn check_review(&self, consent: Option<&ReviewConsent>) -> Result<()> {
        let Some(intent) = consent else {
            return self.replaceable();
        };
        let session = self.session()?;
        let shared = session.status.lock().role != Actor::Solo;
        let live = session.live.lock();
        ensure!(live.recorder.is_none(), "Stop recording first");
        ensure!(
            intent.shared == shared
                && intent.decks == live.mix.board.decks.map(|d| (d.id, d.rev, d.starts)),
            "The decks changed. Choose the recording again."
        );
        Ok(())
    }
    fn session(&self) -> Result<&Session> {
        if let Self::Active(s) = self {
            Ok(s)
        } else {
            bail!("Review is read-only. Return to practice first")
        }
    }
    fn review(&self) -> Result<&Arc<Mutex<Player>>> {
        if let Self::Review(_, p) = self {
            Ok(p)
        } else {
            bail!("Open a recording first")
        }
    }
    fn replaceable(&self) -> Result<()> {
        if let Self::Active(s) = self {
            let l = s.live.lock();
            ensure!(l.recorder.is_none(), "Stop recording first");
            ensure!(
                l.mix.board.decks.iter().all(|d| !d.playing),
                "Pause all playing decks before switching sessions"
            );
        }
        Ok(())
    }
}

pub struct Desk {
    pub root: PathBuf,
    pub app_dir: PathBuf,
    pub headset: crate::headset::Monitor,
    pub qa: String,
    diagnostic_preview: Mutex<Option<diagnostics::Preview>>,
    activity: input::Activity,
    usage: Usage,
    pub(crate) updates: crate::updates::Updates,
    services: crate::services::Services,
    mode: Mutex<Mode>,
    lib: Library,
    demo_ids: Vec<Id>,
    practice_ids: Vec<Id>,
    route: Route,
    audio: Audio,
    pub midi: Arc<Midi>,
    data: Mutex<Data>,
    error: Mutex<String>,
    screens: Mutex<VecDeque<(u64, Screen)>>,
    serial: AtomicU64,
    room_attempt: AtomicU64,
    files: Mutex<()>,
    _writer: fs::File,
    pads: Mutex<Pads>,
    preferences: preferences::Profile,
    stems: stems::Jobs,
    preload: preload::Queue,
    obs: Mutex<Option<obs::Link>>,
    rack: Mutex<cuts::Rack>,
    clip: Mutex<Option<Arc<clips::SelectionSource>>>,
    plays: Plays,
    #[cfg(windows)]
    pub drops: Arc<crate::explorer::Drops>,
    importing: Mutex<Importing>,
    grid_jobs: Mutex<catalog::grids::Queue>,
    discovery: crate::exchange::Discovery,
    native: catalog::rekordbox::Source,
    beatport: catalog::beatport::Runtime,
    generation: AtomicU64,
}
fn field<T: DeserializeOwned>(v: &Value, name: &str) -> Result<T> {
    serde_json::from_value(
        v.get(name)
            .with_context(|| format!("Missing {name}"))?
            .clone(),
    )
    .map_err(Into::into)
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

// Changes stay local. Update only the touched control, even between two paints.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Monitor {
    Eq { band: usize, value: f32 },
    Graphic { enabled: bool },
    Equalizer { band: usize, point: EqPoint },
    ResetEq,
    Cue { side: usize },
    Master,
    Sample,
    Blend { value: f32 },
    Level { value: f32 },
}
impl Monitor {
    fn apply(&self, h: &mut Phones) -> Result<()> {
        match *self {
            Self::Eq { band, value } => h.eq.set(band, value)?,
            Self::Graphic { enabled } => h.eq.graphic = enabled,
            Self::Equalizer { band, point } => h.eq.set_point(band, point)?,
            Self::ResetEq => h.eq = Tone::default(),
            Self::Cue { side } => {
                let c = h.cue.get_mut(side).context("Unknown headphone channel")?;
                *c = !*c;
            }
            Self::Master => h.master = !h.master,
            Self::Sample => h.sampler = !h.sampler,
            Self::Blend { value } => h.blend = value.clamp(0., 1.),
            Self::Level { value } => h.level = value.clamp(0., 1.),
        }
        Ok(())
    }
}
impl Desk {
    pub fn new(root: PathBuf, app_dir: PathBuf, qa: String) -> Result<Arc<Self>> {
        fs::create_dir_all(root.join("Takes"))?;
        fs::create_dir_all(root.join("Exports"))?;
        let writer = selecta_room::playlists::writer(&root)?;
        let mut data: Data = if root.join("collection.json").exists() {
            serde_json::from_slice(&fs::read(root.join("collection.json"))?)?
        } else {
            Data::default()
        };
        let lib = Library::default();
        for e in data.entries.drain(..) {
            lib.entries.write().insert(e.id, e);
        }
        let mut error = String::new();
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
        let preferences = preferences::Profile::open(&root)?;
        let session = Session::solo(lib.clone(), preferences.get().offline());
        let plays = Plays::open(&root)?;
        session.live.lock().on_air = Some(plays.tx.clone());
        let route = Arc::new(Mutex::new(Source::Live(session.live.clone())));
        let audio = Audio::new(route.clone(), &qa, preferences.get().speakers);
        let midi = Arc::new(Midi::new(root.join("midi.json")));
        let desk = Arc::new(Self {
            headset: Default::default(),
            rack: Mutex::new(cuts::Rack::new(&data.samples)),
            clip: Mutex::new(None),
            updates: crate::updates::Updates::new(&root, &qa, &app_dir),
            diagnostic_preview: Mutex::new(None),
            activity: input::Activity::default(),
            usage: Usage::new(&root, &app_dir, !qa.is_empty()),
            services: crate::services::Services::new(&root, &qa),
            stems: stems::Jobs::new(&app_dir),
            preload: Default::default(),
            obs: Mutex::default(),
            root,
            plays,
            pads: Mutex::new(preferences.get().pads()),
            preferences,
            #[cfg(windows)]
            drops: Arc::default(),
            importing: Mutex::default(),
            grid_jobs: Mutex::default(),
            discovery,
            native: Default::default(),
            beatport: Default::default(),
            generation: AtomicU64::new(0),
            app_dir,
            qa,
            mode: Mutex::new(Mode::Active(session)),
            lib,
            demo_ids,
            practice_ids,
            route,
            audio,
            midi,
            data: Mutex::new(data),
            error: Mutex::new(error),
            screens: Mutex::new(VecDeque::new()),
            serial: AtomicU64::new(1),
            room_attempt: AtomicU64::new(0),
            files: Mutex::new(()),
            _writer: writer,
        });
        desk.prepare_samples();
        desk.stem_workers()?;
        Ok(desk)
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
    pub fn warn(&self, s: String) {
        *self.error.lock() = s;
    }
    fn save(&self) -> Result<()> {
        let _serialize = self.files.lock();
        let bytes = self.collection_bytes(&mut self.data.lock())?;
        self.store_collection(bytes)
    }
    fn collection_bytes(&self, data: &mut Data) -> Result<Vec<u8>> {
        data.entries = self.lib.list();
        let bytes = serde_json::to_vec_pretty(&*data);
        data.entries.clear();
        Ok(bytes?)
    }
    fn store_collection(&self, bytes: Vec<u8>) -> Result<()> {
        let tmp = self.root.join("collection.tmp");
        fs::write(&tmp, bytes)?;
        fs::rename(tmp, self.root.join("collection.json"))?;
        Ok(())
    }
    fn take_dir(&self, key: &str) -> Result<PathBuf> {
        if key == "example" && !self.qa.is_empty() && !self.demo_ids.is_empty() {
            Ok(self.app_dir.join("Example"))
        } else {
            Ok(self.root.join("Takes").join(simple(key)?))
        }
    }
    fn takes(&self) -> Result<Value> {
        let mut names = Vec::new();
        if !self.demo_ids.is_empty() && self.app_dir.join("Example/take.json").is_file() {
            names.push("example".to_owned());
        }
        for p in fs::read_dir(self.root.join("Takes"))? {
            let p = p?;
            if p.file_type()?.is_dir() {
                names.push(p.file_name().to_string_lossy().into_owned())
            }
        }
        names.sort_by(|a, b| b.cmp(a));
        let mut result = vec![];
        for key in names {
            let Ok(dir) = self.take_dir(&key) else {
                continue;
            };
            if let Ok(v) = fs::read(dir.join("take.json"))
                && let Ok(info) = serde_json::from_slice::<Info>(&v)
            {
                let data = self.data.lock();
                let favorite = data.favorites.get(&key).copied();
                let flags: Vec<_> = data
                    .moments
                    .get(&key)
                    .into_iter()
                    .flatten()
                    .filter(|p| p.flagged && p.at <= info.frames)
                    .map(|p| p.at)
                    .collect();
                result.push(
                    json!({"name":key,"info":info,"favorite":favorite,"flags":flags,"folder":dir}),
                )
            }
        }
        result.sort_by_key(|r| r["favorite"].is_null());
        Ok(Value::Array(result))
    }
    fn practice(&self, mode: &mut Mode, session: Session) {
        session.live.lock().mix.phones.eq = self.preferences.get().monitor;
        *self.native.pending.lock() = [None; DECKS];
        self.screens.lock().clear();
        {
            let mut p = self.pads.lock();
            p.owners = [0; DECKS];
            p.dual = [false; 2];
            p.layer_key = [false; 2];
            p.repeats = [None; DECKS];
            p.shift = [false; DECKS];
            p.quant = [false; DECKS];
            p.beat_blocked = false;
        }
        self.midi.drain(false);
        session.live.lock().on_air = Some(self.plays.tx.clone());
        self.obs.lock().take();
        *self.route.lock() = Source::Live(session.live.clone());
        *mode = Mode::Active(session);
    }
    fn start(&self, s: &Session, replay: bool, wav: bool) -> Result<String> {
        ensure!(
            self.audio.status.lock().running,
            "Open a working audio output first"
        );
        ensure!(
            !replay || !self.audio.armed(),
            "Replay needs local files. Disconnect external inputs or choose Master WAV only"
        );
        let status = s.status.lock().clone();
        ensure!(status.online, "Wait for the private connection");
        ensure!(s.live.lock().recorder.is_none(), "Already recording");
        let key = format!(
            "take-{}-{:04x}",
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis(),
            rand::random::<u16>()
        );
        let mut rec = Recorder::prepare(self.take_dir(&key)?, replay, wav, status.role)?;
        let mut live = s.live.lock();
        rec.attach(&live.mix);
        if let Some(group) = &status.group {
            group.remember(&mut rec, live.mix.frame);
        }
        let clock = counter_ms();
        self.screens.lock().clear();
        live.recorder = Some(rec);
        drop(live);
        if !self.qa.is_empty() {
            fs::write(
                self.root.join(format!("{}-clock.txt", self.qa)),
                clock.to_string(),
            )?;
        }
        Ok(key)
    }
    pub fn finish(&self) -> Result<Option<String>> {
        let rec = match &*self.mode.lock() {
            Mode::Active(s) => {
                let mut live = s.live.lock();
                live.at_boundary();
                live.recorder.take()
            }
            _ => None,
        };
        if let Some(rec) = rec {
            let key = rec.root.file_name().unwrap().to_string_lossy().into_owned();
            rec.close()?;
            self.usage.capture(Metric::TakeSaved);
            return Ok(Some(key));
        }
        Ok(None)
    }
    fn review_open(&self, key: &str, consent: Option<ReviewConsent>) -> Result<Value> {
        // The current session plays until the history, exact clips and player
        // are ready and we know the same session is still ours.
        let previous = {
            let mode = self.mode.lock();
            mode.check_review(consent.as_ref())?;
            mode.session().ok().map(|s| Arc::downgrade(&s.live))
        };
        let root = self.take_dir(key)?;
        let history = Arc::new(History::open(&root)?);
        let mut clips = HashMap::new();
        for ev in &history.events {
            for d in ev.board.decks {
                if d.ready()
                    && !clips.contains_key(&d.id)
                    && let Ok(c) = self.lib.load(d.id)
                {
                    clips.insert(d.id, c);
                }
            }
        }
        let samples: std::collections::HashSet<_> =
            history.sample_cuts().map(|cut| cut.source).collect();
        for id in samples {
            if let std::collections::hash_map::Entry::Vacant(slot) = clips.entry(id)
                && let Ok(c) = self.lib.load(id)
            {
                slot.insert(c);
            }
        }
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
            mode.check_review(consent.as_ref())?;
            if let Some(old) = previous {
                ensure!(
                    old.upgrade().is_some_and(|prior| mode
                        .session()
                        .is_ok_and(|s| Arc::ptr_eq(&s.live, &prior))),
                    "The session changed. Open the recording again."
                );
            }
            ensure!(
                !self.audio.armed(),
                "Disconnect external inputs before opening a replay"
            );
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
        let token = self.serial.fetch_add(1, Ordering::Relaxed);
        let mode = self.mode.lock();
        let mut result = match &*mode {
            Mode::Active(s) => {
                let (view, record, wait, drop, planned) = {
                    let mut live = s.live.lock();
                    let mix = &mut live.mix;
                    let b = mix.board;
                    let v = Screen {
                        at: mix.frame,
                        sampled: mix.frame,
                        board: b,
                        phones: mix.phones,
                        levels: std::mem::take(&mut mix.levels),
                    };
                    let leader = usize::from(b.decks[1].playing && !b.decks[0].playing);
                    let wait = b.wait_bars(leader);
                    let drop = std::array::from_fn::<_, DECKS, _>(|i| b.until_drop(i));
                    let plan = mix.forecast().2;
                    let rec = live
                        .recorder
                        .as_ref()
                        .map(|r| (v.at - r.origin, r.replay, r.wav, r.failed, r.backlog()));
                    (v, rec, wait, drop, plan)
                };
                if record.is_some_and(|r| r.1) {
                    let mut q = self.screens.lock();
                    q.push_back((token, view));
                    if q.len() > 32 {
                        q.pop_front();
                    }
                }
                let room = s.status.lock().clone();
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
                {
                    let mut p = self.pads.lock();
                    for l in 0..2 {
                        if p.dual[l]
                            && [l, l + 2].into_iter().any(|n| {
                                let d = planned.decks[n];
                                (d.id, d.rev) != p.links[n]
                                    || !d.ready()
                                    || d.owner.is_some_and(|a| a != room.role)
                            })
                        {
                            p.dual[l] = false;
                            p.repeats[l] = None;
                            p.repeats[l + 2] = None;
                        }
                    }
                }
                let (late, audition, cue_preview) = {
                    let l = s.live.lock();
                    (
                        l.mix.late,
                        l.audition
                            .as_ref()
                            .filter(|a| a.file_ticket().is_none())
                            .and_then(Audition::position),
                        l.audition.as_ref().and_then(Audition::cue_token),
                    )
                };
                let mut result = json!({"token":token,"view":view,"record":record,"wait":wait,"drop":drop,"room":room,"plan":planned,"late":late,"audition":audition,"cue_preview":cue_preview});
                if let Some(link) = self.obs.lock().as_ref() {
                    result["obs"] = link.status();
                }
                if room.group.is_none() && room.role == Actor::Solo {
                    result["samples"] = self.rack.lock().labels();
                    result["stems"] = self.stems.view(&view.board);
                }
                result
            }
            Mode::Review(key, p) => {
                let (cursor, playing, seeks, inspect) = {
                    let p = p.lock();
                    (p.cursor, p.playing, p.seeks, p.history.inspect(p.cursor))
                };
                let v = inspect.displayed.unwrap_or(Screen {
                    at: 0,
                    sampled: 0,
                    board: inspect.sound,
                    phones: inspect.row.phones,
                    levels: inspect.row.levels,
                });
                json!({"token":token,"view":v,"review":{"key":key,"cursor":cursor,"playing":playing,"seeks":seeks,"inspect":inspect}})
            }
        };
        drop(mode);
        self.panel(&mut result);
        result["deck_settings"] = json!(self.preferences.get());
        if let Some(e) = self.preferences.error() {
            self.warn(e);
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
        result["audio"]["local"] = json!(*self.audio.local.lock());
        result["warning"] = json!(std::mem::take(&mut *self.error.lock()));
        result["learning"] = self.midi.focus();
        if navigation {
            result["navigation"] = json!(self.midi.drain(result["review"].is_null()));
        }
        result
    }
    fn shown(&self, token: u64, board: Board, phones: Phones) {
        if let Mode::Active(s) = &*self.mode.lock() {
            let mut q = self.screens.lock();
            while q.front().is_some_and(|(i, _)| *i < token) {
                q.pop_front();
            }
            if q.front().is_some_and(|(i, _)| *i == token) {
                let (_, mut view) = q.pop_front().unwrap();
                drop(q);
                let mut live = s.live.lock();
                view.at = live.mix.frame;
                view.board = board;
                view.phones = phones;
                if let Some(r) = &mut live.recorder {
                    r.screen(view)
                }
            }
        }
    }
    fn control(&self, m: Change) -> Result<()> {
        self.control_in(m, None)
    }
    // A second double-click can arrive before React paints the first load.
    // Resolve free slots here, with the same lock as local and native picks.
    // Explicit destinations and approved private shares never move.
    fn first_free_deck(&self, s: &Session) -> Result<(usize, u64)> {
        let role = s.status.lock().role;
        let (live, plan) = {
            let live = s.live.lock();
            (live.mix.board, live.mix.forecast().2)
        };
        let checking = *self.native.pending.lock();
        (0..DECKS)
            .find(|&i| {
                let d = plan.decks[i];
                checking[i].is_none()
                    && d.id == Id::default()
                    && live.decks[i].id == Id::default()
                    && d.owner.is_none_or(|owner| owner == role)
                    && !d.playing
                    && !d.holding
                    && !d.jog.moving()
                    && (!self.audio.input_enabled(i) || self.audio.local.lock().input[i] != 1)
            })
            .map(|i| (i, plan.decks[i].rev))
            .context("All decks are occupied")
    }
    fn control_in(&self, mut m: Change, approval: Option<(&str, Id)>) -> Result<()> {
        if m.op == Op::Play
            && let Some(probe) = &self.audio.probe
        {
            probe.lock().pressed();
        }
        let mode = self.mode.lock();
        let s = mode.session()?;
        if m.op == Op::Select && m.empty_only && approval.is_none() {
            ensure!(m.side < DECKS, "Unknown deck");
            m.side = self.first_free_deck(s)?.0;
        }
        self.submit_control(s, m, approval)
    }
    fn submit_control(
        &self,
        s: &Session,
        mut m: Change,
        approval: Option<(&str, Id)>,
    ) -> Result<()> {
        m = input::tag(m);
        ensure!(m.side < DECKS, "Unknown deck");
        ensure!(
            m.op != Op::DetailedParts,
            "Change stem quality from the deck"
        );
        if m.op == Op::Unload {
            ensure!(
                s.status.lock().role == Actor::Solo,
                "Eject is available in solo mode"
            );
            ensure!(
                self.native.pending.lock()[m.side].is_none(),
                "Wait for this selection to finish"
            );
            // Permission is for this explicit eject only. Loads, doubles,
            // MIDI and other peers still cannot replace a playing track.
            if !self.preferences.get().live_eject {
                m.value = 0.;
            }
            let current = s.planned().decks[m.side];
            ensure!(
                !current.playing || m.value == 1.,
                "Pause this deck before ejecting"
            );
        }
        let mut claim_grid = false;
        if m.op == Op::Select {
            // Browser rows can be one library refresh behind. Resolve the
            // exact edit under the mode lock shared with the idle worker.
            // A saved pair or an explicitly supplied grid is authoritative.
            if m.marks.is_none() {
                let entry = self.lib.lookup(m.id)?;
                m.marks = Some(entry.marks);
                claim_grid = !entry.tagged && s.status.lock().role == Actor::Solo;
            }
            if m.empty_only {
                ensure!(
                    self.native.pending.lock()[m.side].is_none()
                        && (!self.audio.input_enabled(m.side)
                            || self.audio.local.lock().input[m.side] != 1),
                    "This deck is occupied"
                );
            }
            self.native.pending.lock()[m.side] = None;
            m.load = self.preferences.get().load(m.side);
        }
        if m.op == Op::Sample {
            self.resolve_sample(s, &mut m)?;
            // Only an assigned pad can start a new voice. Existing recordings
            // can still render legacy events without a sample descriptor.
            if m.value > 0. && m.cut.is_none() {
                return Ok(());
            }
        }
        // Channel controls persist across a load. A just-painted old track
        // can still own the DOM callback when the new edit is already ready.
        // Attach continuous channel gestures at input time, before issuing a
        // ticket. Never rebind transport, another DJ's channel or a late packet.
        if matches!(
            m.op,
            Op::Fader | Op::Trim | Op::High | Op::Mid | Op::Low | Op::Color
        ) && !m.next_beat
            && m.partner.is_none()
        {
            let current = s.planned().decks[m.side];
            if current.rev > m.rev && current.owner == Some(s.status.lock().role) {
                m = m.on(&current);
            }
        }
        if m.op == Op::Select {
            let status = s.status.lock();
            if let Some((invite, id)) = approval {
                ensure!(
                    status.group.is_some() && invite == status.invite && id == m.id,
                    "The room or track changed. Choose it again to share."
                );
            } else if status.group.is_some() {
                drop(status);
                ensure!(
                    !self.data.lock().catalog.protected(m.id),
                    "This edit is private. Choose it in the library and confirm before sharing"
                );
            }
        }
        if m.op == Op::BeatTarget && m.value == MIC as f64 {
            ensure!(
                self.audio.mic_enabled(),
                "Assign a local microphone in Audio first"
            );
        }
        if m.op.linkable() && self.pads.lock().dual[m.side & 1] {
            let board = s.planned();
            let mut p = self.pads.lock();
            if p.dual[m.side & 1] {
                if [m.side, m.side ^ 2].iter().any(|&n| {
                    let d = board.decks[n];
                    (d.id, d.rev) != p.links[n]
                        || !d.ready()
                        || (self.audio.input_enabled(n) && self.audio.local.lock().input[n] == 1)
                }) {
                    p.dual[m.side & 1] = false;
                    p.repeats[m.side] = None;
                    p.repeats[m.side ^ 2] = None;
                    bail!(
                        "Dual control released. Check both tracks and input switches before trying again"
                    );
                }
                m = m.paired(&board.decks[m.side ^ 2]);
            }
        }
        if matches!(
            m.op,
            Op::Play
                | Op::Split
                | Op::CopyDeck
                | Op::CueOn
                | Op::Seek
                | Op::Jump
                | Op::BeatJump
                | Op::CueLoop
                | Op::ReturnCue
                | Op::Keyboard
                | Op::Wheel
                | Op::Scrub
                | Op::ScrubTo
                | Op::Touch
        ) {
            {
                let pending = self.native.pending.lock();
                ensure!(
                    pending[m.side].is_none()
                        && (m.partner.is_none() || pending[m.partner_side()].is_none()),
                    "Checking the selected file. Press again when it is ready."
                );
            }
            let sounding = s.live.lock().mix.board;
            let current = sounding.decks[m.side];
            if let Some(partner) = m.partner {
                let j = m.partner_side();
                let other = sounding.decks[j];
                if m.replaces_partner() {
                    for n in [m.side, j] {
                        ensure!(
                            !self.audio.input_enabled(n) || self.audio.local.lock().input[n] != 1,
                            "Switch deck {} to a computer input first",
                            n + 1
                        );
                    }
                }
                ensure!(
                    other.rev == partner.rev
                        && other.id == partner.id
                        && (other.ready() || m.replaces_partner()),
                    "Check the other layer and press again"
                );
            }
            ensure!(
                (current.ready()
                    || (m.op == Op::Seek && !current.playing && s.status.lock().group.is_some()))
                    && current.rev == m.rev
                    && current.id == m.id,
                "Edit not ready. Press again once loaded"
            );
            ensure!(
                self.audio.status.lock().running,
                "Open a working audio output first"
            );
        }
        if m.op.output_setting() && s.status.lock().role == Actor::Solo {
            let mut planned = s.planned();
            planned.apply(Actor::Solo, m)?;
            s.request(m)?;
            self.preferences.output(planned.output);
            Ok(())
        } else if matches!(m.op, Op::Sync | Op::Lock | Op::Assign) {
            // Don't remember a stale press or a gesture on somebody else's deck.
            let mut planned = s.planned();
            planned.apply(s.status.lock().role, m)?;
            s.request(m)?;
            self.preferences.record(m);
            Ok(())
        } else {
            s.request(m)?;
            if claim_grid {
                self.grid_jobs.lock().claim(m.id);
            }
            Ok(())
        }
    }
    fn pair(v: &Value) -> Result<[usize; 2]> {
        let pair = if v.get("pair").is_some() {
            field(v, "pair")?
        } else {
            [0, 1]
        };
        ensure!(
            pair[0] != pair[1] && pair.iter().all(|&i| i < DECKS),
            "Select two different decks"
        );
        Ok(pair)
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
    fn edit(&self, v: &Value) -> Result<()> {
        let id: Id = field(v, "id")?;
        let marks: Marks = field(v, "marks")?;
        let side: usize = field(v, "side")?;
        {
            let mode = self.mode.lock();
            let s = mode.session()?;
            ensure!(side < DECKS, "Invalid side");
            let d = s.planned().decks[side];
            ensure!(
                d.id == id && d.ready() && v.get("rev").is_none_or(|r| r.as_u64() == Some(d.rev)),
                "Load this edit first"
            );
            let status = s.status.lock().clone();
            ensure!(
                status.online && (d.owner.is_none() || d.owner == Some(status.role)),
                "Take ownership of the deck first"
            );
            marks.validate(d.length)?;
            let mut change = Change::new(side, Op::Grid, 0.).on(&d);
            change.marks = Some(marks);
            s.request(input::tag(change))?;
        }
        {
            // Keep the same lock order as a simultaneous export refresh.
            let mut data = self.data.lock();
            let mut entries = self.lib.entries.write();
            let e = entries.get_mut(&id).context("Missing file")?;
            let before = e.clone();
            e.has_grid |=
                !before.tagged || before.marks.bpm != marks.bpm || before.marks.grid != marks.grid;
            e.marks = marks;
            e.tagged = true;
            if let Ok(title) = field::<String>(v, "title") {
                e.title = title;
            }
            if let Ok(artist) = field::<String>(v, "artist") {
                e.artist = artist;
            }
            if let Ok(key) = field::<String>(v, "key") {
                e.key = key;
            }
            data.catalog
                .local
                .entry(id)
                .or_default()
                .remember(&before, e);
        }
        self.save()
    }
    pub fn dispatch(self: &Arc<Self>, v: Value) -> Result<Value> {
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
        if matches!(
            cmd,
            "review"
                | "join"
                | "host"
                | "room"
                | "offline"
                | "start"
                | "control"
                | "dual"
                | "pad"
                | "sample_edit"
                | "sample_listen"
                | "cue_listen"
                | "recall"
                | "audio"
                | "local_audio"
                | "devices"
                | "midi_patch"
                | "learn"
                | "unbind"
                | "midi_options"
        ) {
            ensure!(!self.midi.checking(), "Finish checking controls first");
        }
        match cmd {
            "prepare_local" => self.queue_local(&v)?,
            "cover" => {
                let row = self.lib.lookup(field::<Id>(&v, "id")?)?;
                let image = embedded_cover(&row.path).and_then(|data| crate::art::data_url(&data));
                return Ok(image.map_or(Value::Null, Value::String));
            }
            "obs" => return self.obs(&v),
            "clip_open" | "clip_close" | "clip_preview" | "clip_stop" | "clip_wave"
            | "clip_save" => return self.clip_request(cmd, &v),
            "spectrum" => {
                let phones = v["phones"] == true;
                let mut block = spectrum::buffer();
                let route = self.route.lock().clone();
                match route {
                    Source::Live(l) => l.lock().spectrum.read(phones, &mut block),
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
                    l.recorder.is_none() && l.mix.board.decks.iter().all(|d| !d.playing)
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
            "usage_settings" => return Ok(self.usage.settings()),
            "usage_set" => self.usage.configure(field(&v, "choice")?)?,
            "snapshot" => return Ok(self.snapshot(v["navigation"] == true)),
            "shown" => self.shown(
                field(&v, "token")?,
                field(&v, "board")?,
                field(&v, "phones")?,
            ),
            "library" => return Ok(self.collection()),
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
            "deck_setting" => {
                let option = field(&v, "setting")?;
                let on = field(&v, "on")?;
                self.preferences.change(option, on);
            }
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
                let rooms = selecta_room::stage::public_rooms()?;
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
            // Help → Privacy. A fixed page; the guide isn't shipped because
            // older updaters accept only the existing guide names.
            "privacy_page" => {
                crate::https::open_in_browser(&url::Url::parse(
                    "https://github.com/BITRATE-Labs/selecta-desktop/blob/main/docs/Privacy.md",
                )?)?;
                return Ok(Value::Null);
            }
            "beatport" => return self.beatport_request(&v),
            "privacy" | "previews" | "xml" | "cancel_xml" | "cancel_import" | "playlist"
            | "cues" | "pads" | "bank" | "pad" => {
                return self.library_request(cmd, &v);
            }
            #[cfg(windows)]
            "drop_files" => {
                return self.add_files(self.drops.take(&field::<String>(&v, "ticket")?)?);
            }
            "import" => return self.add_folder(&v),
            "control" => {
                let approval = v["allowRoom"]
                    .as_str()
                    .zip(field::<Id>(&v, "allowEdit").ok());
                self.control_in(field(&v, "change")?, approval)?
            }
            "phones" => {
                let monitor: Monitor = serde_json::from_value(v)?;
                let eq = {
                    let mode = self.mode.lock();
                    let mut live = mode.session()?.live.lock();
                    monitor.apply(&mut live.mix.phones)?;
                    live.mix.phones.eq
                };
                if matches!(
                    monitor,
                    Monitor::Eq { .. }
                        | Monitor::ResetEq
                        | Monitor::Equalizer { .. }
                        | Monitor::Graphic { .. }
                ) {
                    self.preferences.monitor(eq);
                }
            }
            "edit" => self.edit(&v)?,
            "link" => self.link(Self::pair(&v)?)?,
            "recall" => self.recall(field(&v, "n")?, Self::pair(&v)?)?,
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
                    let live = mode.session()?.live.lock();
                    let rec = live.recorder.as_ref().context("Start recording first")?;
                    ensure!(!rec.failed, "The recording has stopped");
                    let key = rec
                        .root
                        .file_name()
                        .and_then(|n| n.to_str())
                        .context("Missing recording name")?;
                    (key.to_owned(), rec.accepted_frames())
                };
                self.data.lock().set_flag(&key, at, true);
                self.save()?;
                return Ok(json!(at));
            }
            "takes" => return self.takes(),
            "review" => {
                return self.review_open(
                    field::<String>(&v, "key")?.as_str(),
                    serde_json::from_value(v["consent"].clone())?,
                );
            }
            "listen" | "seek" => {
                let mode = self.mode.lock();
                let Mode::Review(key, player) = &*mode else {
                    bail!("Open a recording first")
                };
                if let Some(for_key) = v["key"].as_str() {
                    ensure!(key == for_key, "The recording changed");
                }
                let mut p = player.lock();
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
                } else if playing && p.cursor >= p.history.info.frames {
                    p.seek(0);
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
            "tracklist_sources" | "tracklist_preview" | "tracklist_save" | "tracklist_copy" => {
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
            "offline" | "host" | "room" | "join" => {
                let mut mode = self.mode.lock();
                if cmd == "offline" && v["endShared"] == true {
                    let session = mode.session()?;
                    ensure!(session.status.lock().role != Actor::Solo, "No shared set");
                    ensure!(
                        session.live.lock().recorder.is_none(),
                        "Stop recording first"
                    );
                } else {
                    mode.replaceable()?;
                }
                ensure!(
                    cmd == "offline" || !self.audio.armed(),
                    "Disconnect local line and mic inputs before starting a shared session"
                );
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
                        mode.replaceable()?;
                        ensure!(
                            !self.audio.armed(),
                            "Disconnect local line and mic inputs first"
                        );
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
                self.practice(&mut mode, session);
            }
            "asio_drivers" => return Ok(json!(self.audio.drivers()?)),
            "asio_inspect" => return Ok(json!(self.audio.inspect(field(&v, "name")?)?)),
            "audio" => {
                let c: audio::Choice = field(&v, "choice")?;
                ensure!(c.pair <= 32, "Invalid channel pair");
                let mode = self.mode.lock();
                if c.armed() {
                    let s = mode.session()?;
                    ensure!(
                        s.status.lock().role == Actor::Solo,
                        "Use external audio only during offline practice"
                    );
                    ensure!(
                        s.live.lock().recorder.as_ref().is_none_or(|r| !r.replay),
                        "Finish the replay before connecting external inputs"
                    );
                }
                self.audio.change(c)?;
                if !self.audio.mic_enabled()
                    && let Ok(s) = mode.session()
                    && s.planned().beat_fx.target == MIC
                {
                    s.request(Change::new(0, Op::BeatOn, 0.))?;
                    s.request(Change::new(0, Op::BeatTarget, DECKS as f64))?;
                }
            }
            "speakers" => {
                let value = field::<f32>(&v, "value")?;
                ensure!((0.0..=1.0).contains(&value), "Invalid speaker level");
                self.audio.local.lock().speakers = value;
                self.preferences.speakers(value);
            }
            "local_audio" => {
                let mode = self.mode.lock();
                mode.session()?;
                self.audio.local_control(
                    &field::<String>(&v, "name")?,
                    field(&v, "side")?,
                    field(&v, "value")?,
                )?;
            }
            "qa_bus" if self.qa.starts_with("flx10") => {
                return Ok(json!(self.audio.status.lock().simulated));
            }
            "devices" => self
                .midi
                .connect(Arc::downgrade(self), field(&v, "enable")?)?,
            "dual" => self.dual(field(&v, "side")?)?,
            "midi" => return Ok(self.midi.report()),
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
            "midi_view" => {
                self.mode.lock().session()?;
                let mut p = self.pads.lock();
                if let Some(classic) = v["classic"].as_bool() {
                    p.classic = classic
                }
                if let Some(i) = v["side"].as_u64() {
                    ensure!(i < DECKS as u64, "Unknown deck");
                    p.quant[i as usize] = field(&v, "quant")?;
                }
                if v["reset"] == true {
                    p.quant = [false; DECKS]
                }
            }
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
