//! Practice in the browser: the shared desk (`selecta-desk`) on the demo
//! crate and the person's own music, run by the page's AudioWorklet on the
//! audio thread. Commands arrive as the desktop's JSON requests; the mixer
//! renders between them. The session is polled, so nothing here starts a
//! thread, and nothing here decodes: a load waits until the page's Worker
//! hands its clip over (`wanted`, `clip_*`).
use anyhow::{Context, Result, bail, ensure};
use parking_lot::Mutex;
use selecta_desk::{
    Core, JUMPS, Platform, Speakers,
    catalog::{self, Local},
    field,
    grids::{Queue, missing},
    preferences::{Profile, Settings, Store},
    session,
};
use selecta_engine::{demo, rhythm, spectrum, *};
use selecta_room::{
    Faults, Library, Session,
    stage::{
        Action, PublicRoom,
        listen::{Device, Witness},
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::{cell::Cell, path::PathBuf, sync::Arc};
mod pairs;
mod sampler;
mod sharing;

pub const LATER: &str = "Not available in the browser yet";
/// Why a tab never keeps a room's time (web/PARITY.md, Hosting).
pub const HOSTING: &str = "Keeping the room's time needs Selecta for Windows.";

/// Changed settings wait here until the page saves them in IndexedDB.
#[derive(Clone, Default)]
struct Saved(Arc<Mutex<Option<Settings>>>);
impl Store for Saved {
    fn changed(&self, now: Settings) {
        *self.0.lock() = Some(now);
    }
}

/// The browser's catalogue: the person's own rows, every track's cue
/// notes and the beat jump sizes. Saved in IndexedDB as one JSON value.
#[derive(Serialize, Deserialize)]
#[serde(default)]
struct Shelf {
    samples: [Option<sampler::Pad>; 16],
    entries: Vec<Entry>,
    local: Local,
    playlists: Vec<selecta_room::playlists::List>,
    links: Vec<pairs::Link>,
    jumps: [i16; 8],
    jumps2: [i16; 8],
    /// Tracks never sent to a room without asking, as on the desktop.
    private: HashSet<Id>,
    /// Unlocked although another version of the file is private.
    unlocked: HashSet<Id>,
    /// Other paths where a track's exact file was seen.
    copies: HashMap<Id, HashSet<PathBuf>>,
    previews_off: bool,
}
impl Default for Shelf {
    fn default() -> Self {
        Self {
            samples: Default::default(),
            entries: vec![],
            local: Local::new(),
            playlists: vec![],
            links: vec![],
            jumps: JUMPS[0],
            jumps2: JUMPS[1],
            private: HashSet::new(),
            unlocked: HashSet::new(),
            copies: HashMap::new(),
            previews_off: false,
        }
    }
}
impl Shelf {
    /// A mark names one exact file. It also covers every path that file was
    /// seen at, so a tag edit can't lift it, and so on for later versions.
    /// Every question about privacy comes here.
    fn hidden(&self, lib: &Library) -> HashSet<Id> {
        let mut ids = self.private.clone();
        if ids.is_empty() {
            return ids;
        }
        let entries = lib.entries.read();
        let places = |id: &Id| {
            let now = entries.get(id).map(|e| e.path.as_path());
            let others = self.copies.get(id).into_iter().flatten();
            now.into_iter().chain(others.map(|p| p.as_path()))
        };
        let mut paths: HashSet<_> = ids.iter().flat_map(places).collect();
        loop {
            let new: Vec<_> = entries
                .keys()
                .filter(|id| !ids.contains(*id) && !self.unlocked.contains(*id))
                .filter(|id| places(id).any(|p| paths.contains(p)))
                .copied()
                .collect();
            if new.is_empty() {
                break;
            }
            paths.extend(new.iter().flat_map(places));
            ids.extend(new);
        }
        drop(entries);
        ids
    }
    fn protected(&self, lib: &Library, id: Id) -> bool {
        self.hidden(lib).contains(&id)
    }
    /// May the room preview this edit without asking?
    fn automatic(&self, lib: &Library, id: Id) -> bool {
        !self.previews_off && !self.protected(lib, id)
    }
}

/// What a check run records: every committed event and the master.
#[derive(Default)]
struct Capture {
    start: Option<u64>,
    events: Vec<Event>,
    seq: u64,
    witness: Witness,
    master: Vec<f32>,
}

pub struct Desk {
    sample_source: Option<Arc<Clip>>,
    core: Core,
    play_tx: crossbeam_channel::Sender<Id>,
    play_rx: crossbeam_channel::Receiver<Id>,
    play_counts: HashMap<Id, u64>,
    recent: VecDeque<(Id, u64)>,
    saved: Saved,
    /// Demo rows edited since the last save.
    edited: bool,
    /// Saved demo edits, applied when the demo rows arrive.
    demo_edits: Vec<Entry>,
    shelf: Mutex<Shelf>,
    /// The catalogue changed since the last save.
    dirty: Cell<bool>,
    grids: Mutex<Queue>,
    generation: u64,
    importing: Value,
    /// A clip arriving from the page, a slice per call between quanta.
    incoming: Option<Vec<Stereo>>,
    separate: bool,
    speakers: Speakers,
    block: Vec<Output>,
    audio: Vec<f32>,
    device: u64,
    capture: Option<Capture>,
    /// A room's output follows its clock, as the desktop's renderer does.
    output: Device,
    /// The attempt a join is waiting on, until the room welcomes this DJ.
    sharing: sharing::BrowserCrates,
    joining: Option<u64>,
    /// The direct-link preview can be dismissed even after admission.
    preview_attempt: Option<u64>,
    /// Socket work of a room already left: its last frames and closes.
    outbox: VecDeque<Action>,
}

/// Browser audio and catalogue.
impl Platform for Desk {
    fn running(&self) -> bool {
        true
    }
    fn private(&self, id: Id) -> bool {
        self.shelf.lock().protected(&self.core.lib, id)
    }
    fn sample(&self, s: &Session, m: &mut Change) -> Result<()> {
        self.resolve_sample(s, m)
    }
    fn claim_grid(&self, id: Id) {
        self.grids.lock().claim(id);
    }
    fn jumps(&self) -> [[i16; 8]; 2] {
        let s = self.shelf.lock();
        [s.jumps, s.jumps2]
    }
    fn hot_cue(&self, i: usize, d: &Deck, pad: usize, shift: bool) -> Result<Option<Change>> {
        let jump = catalog::hot_pad(&mut self.shelf.lock().local, &[], i, d, pad, shift)?;
        if jump.is_none() {
            self.dirty.set(true);
        }
        Ok(jump)
    }
}

/// The demo crate as the desktop generates it: the same WAV bytes give the
/// same edit IDs, and the samples are what a deck decodes from them.
pub fn study(n: usize) -> Result<(Entry, Clip)> {
    let title = demo::TITLES.get(n).context("No such demo track")?;
    let (wav, data) = demo::study(n)?;
    let id = Id(Sha256::digest(&wav).into());
    let row = demo_entry(n, title, id, wav.len(), data.len());
    drop(wav);
    Ok((row, Clip::new(id, data)))
}

/// The row `demo::generate` writes for study `n` (see the native test).
fn demo_entry(n: usize, title: &str, id: Id, bytes: usize, frames: usize) -> Entry {
    let meta = [
        ("AudioCodec", "pcm_s16le".into()),
        ("BitRate", "1536".into()),
        ("BitsPerSample", "16".into()),
        ("Channels", "2".into()),
        ("Kind", "WAV".into()),
        ("SampleRate", "48000".into()),
        ("Size", bytes.to_string()),
        ("TotalTime", (frames as f64 / HZ).to_string()),
    ];
    Entry {
        id,
        path: format!("Selecta Lab - {title}.wav").into(),
        title: (*title).into(),
        artist: "Selecta Lab".into(),
        key: "Dm".into(),
        marks: demo::marks(n),
        tagged: true,
        has_grid: true,
        meta: meta.map(|(k, v)| (k.into(), v)).into(),
    }
}

impl Desk {
    /// What the page saved last time, or empty: settings, edited demo rows
    /// and the catalogue. `demos` are the demo crate's rows, in order, if the
    /// page has them yet (`demos` request otherwise).
    pub fn open(settings: &[u8], edits: &[u8], shelf: &[u8], demos: &[u8]) -> Result<Self> {
        let lib = Library::default();
        let demo_rows: Vec<Entry> = serde_json::from_slice(demos)?;
        let mut warning = String::new();
        let mut shelf: Shelf = if shelf.is_empty() {
            Shelf::default()
        } else {
            serde_json::from_slice(shelf).unwrap_or_else(|e| {
                warning = format!("Could not read your saved library. {e}");
                Shelf::default()
            })
        };
        {
            let mut entries = lib.entries.write();
            for row in shelf.entries.drain(..) {
                entries.insert(row.id, row);
            }
        }
        let demo_edits = if edits.is_empty() {
            vec![]
        } else {
            serde_json::from_slice::<Vec<Entry>>(edits).unwrap_or_else(|e| {
                warning = format!("Could not read saved track edits. {e}");
                vec![]
            })
        };
        let value = if settings.is_empty() {
            Settings::default()
        } else {
            Settings::parse(settings).unwrap_or_else(|e| {
                warning = format!("Could not read deck preferences. {e}");
                Settings::default()
            })
        };
        let saved = Saved::default();
        let preferences = Profile::new(value, Box::new(saved.clone()));
        let session = Session::polled(lib.clone(), value.offline(), Faults::default());
        let (play_tx, play_rx) = crossbeam_channel::bounded(256);
        session.live.lock().on_air = Some(play_tx.clone());
        let core = Core::new(lib, session, preferences, vec![], vec![], warning);
        let mut desk = Self {
            sample_source: None,
            play_tx,
            play_rx,
            play_counts: HashMap::new(),
            recent: VecDeque::new(),
            separate: false,
            speakers: Speakers::new(RATE, value.speakers),
            core,
            saved,
            edited: false,
            demo_edits,
            shelf: Mutex::new(shelf),
            dirty: Cell::new(false),
            grids: Mutex::default(),
            generation: 0,
            importing: json!({"active": false, "folder": false, "completed": 0, "total": 0, "cancel": false}),
            incoming: None,
            block: Vec::new(),
            audio: Vec::new(),
            device: 0,
            capture: None,
            output: Device::new(RATE),
            sharing: Default::default(),
            joining: None,
            preview_attempt: None,
            outbox: VecDeque::new(),
        };
        desk.demos(demo_rows);
        Ok(desk)
    }

    /// The demo crate's rows, with the edits saved for them.
    fn demos(&mut self, rows: Vec<Entry>) {
        let mut entries = self.core.lib.entries.write();
        for mut row in rows {
            if let Some(edit) = self.demo_edits.iter().find(|e| e.id == row.id) {
                row = Entry {
                    path: row.path,
                    meta: row.meta,
                    ..edit.clone()
                };
            }
            self.core.demo_ids.push(row.id);
            entries.insert(row.id, row);
        }
        drop(entries);
        self.generation += 1;
    }

    fn session<T>(&self, f: impl FnOnce(&Session) -> T) -> Result<T> {
        Ok(f(self.core.mode.lock().session()?))
    }

    /// Commit queued changes (a room also steps at `now`). A check run
    /// records each committed event.
    fn pump(&mut self, now: Option<f64>) {
        let mode = self.core.mode.lock();
        let Ok(s) = mode.session() else { return };
        match now {
            Some(now) if let Some(mut room) = s.net() => room.tick(now),
            _ => s.pump(),
        }
        if let Some(c) = &mut self.capture {
            for e in s.live.lock().mix.pending() {
                if e.seq > c.seq {
                    c.seq = e.seq;
                    c.events.push(e);
                }
            }
        }
    }

    fn changed(&mut self) {
        self.dirty.set(true);
        self.generation += 1;
    }

    /// The desktop's `request` command, for the commands the browser
    /// answers, and the page's own (`add_rows`, `grid_*`, `importing`,
    /// `wanted`, `refuse`, `row`, `notice`, `demos`).
    pub fn request(&mut self, v: Value) -> Result<Value> {
        let cmd = v["cmd"].as_str().context("Missing command")?.to_owned();
        let result =
            selecta_desk::input::from(selecta_desk::input::source(&v), || self.command(&cmd, &v));
        if cmd == "edit" && result.is_ok() {
            self.edited = true;
        }
        self.pump(None);
        result
    }

    fn command(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        let core = &self.core;
        Ok(match cmd {
            "snapshot" => self.snapshot(v["navigation"] == true),
            "stop_previews" => {
                self.session(|s| s.live.lock().audition = None)?;
                Value::Null
            }
            "cue_listen" => {
                let preview: take::CuePreview = field(v, "preview")?;
                ensure!(
                    preview.separate == self.separate,
                    "Check the preview output again"
                );
                let mode = core.mode.lock();
                let session = mode.session()?;
                ensure!(
                    session.status.lock().role == Actor::Solo,
                    "Leave the room to preview auto cues"
                );
                session.live.lock().listen_to_cue(preview)?;
                Value::Null
            }
            "cue_stop" => {
                let token = field(v, "token")?;
                json!(self.session(|s| s.live.lock().stop_cue_preview(token))?)
            }
            "sample_open" | "sample_wave" | "sample_edit" | "sample_listen" | "sample_stop"
            | "sample_cached" => self.sample_command(cmd, v)?,
            "library" => self.collection(),
            "link" => {
                self.link(Core::pair(v)?)?;
                Value::Null
            }
            "recall" => {
                self.recall(field(v, "n")?, Core::pair(v)?)?;
                Value::Null
            }
            "dual" => {
                self.dual(field(v, "side")?)?;
                Value::Null
            }
            "control" => {
                core.control(self, field(v, "change")?)?;
                Value::Null
            }
            "cue_route" => {
                self.separate = field(v, "separate")?;
                Value::Null
            }
            "phones" => {
                core.phones(v.clone())?;
                Value::Null
            }
            "shown" => {
                core.shown(field(v, "token")?, field(v, "board")?, field(v, "phones")?);
                Value::Null
            }
            "buffer_hints" => {
                if v["share"] == true {
                    let positions: Vec<usize> = field(v, "positions")?;
                    core.mode.lock().session()?.buffer_hints(
                        field(v, "side")?,
                        field(v, "id")?,
                        field(v, "rev")?,
                        &positions,
                    );
                }
                Value::Null
            }
            "deck_setting" => {
                core.preferences.deck_setting(v)?;
                Value::Null
            }
            "edit" | "cues" if v["cmd"] == "edit" || v["action"] == "phrases" => {
                let edit = core.regrid(v)?;
                let id = edit.id;
                {
                    let mut shelf = self.shelf.lock();
                    let mut entries = core.lib.entries.write();
                    let e = entries.get_mut(&id).context("Missing file")?;
                    edit.apply(e, shelf.local.entry(id).or_default(), v);
                }
                self.changed();
                Value::from(true)
            }
            "cues" => {
                self.cues(v)?;
                Value::Null
            }
            "playlist" => {
                let edit: selecta_room::playlists::Edit = serde_json::from_value(v.clone())?;
                let key = edit.apply(
                    &mut self.shelf.lock().playlists,
                    &[],
                    &core.lib,
                    format!("mine-{:016x}", rand::random::<u64>()),
                )?;
                self.changed();
                if v["action"] == "create" {
                    json!({"created": key})
                } else {
                    Value::Null
                }
            }
            "pads" => {
                let mut shelf = self.shelf.lock();
                [shelf.jumps, shelf.jumps2] = catalog::jumps(v, [shelf.jumps, shelf.jumps2])?;
                drop(shelf);
                self.changed();
                Value::Null
            }
            "analysis" => self.analysis(v)?,
            "cancel_grids" => {
                self.grids.lock().cancel();
                Value::Null
            }
            "bank" => {
                core.bank(
                    field(v, "side")?,
                    field(v, "bank")?,
                    field(v, "page").unwrap_or(0),
                )?;
                Value::Null
            }
            "pad" => {
                core.pad(
                    self,
                    field(v, "side")?,
                    field(v, "slot")?,
                    Some((
                        field(v, "id")?,
                        field(v, "rev")?,
                        field(v, "bank")?,
                        field(v, "page").unwrap_or(0),
                    )),
                    field(v, "down").unwrap_or(true),
                    field(v, "shift").unwrap_or(false),
                )?;
                Value::Null
            }
            "midi_view" => {
                core.pad_view(v)?;
                Value::Null
            }
            "speakers" => {
                let value = field::<f32>(v, "value")?;
                ensure!((0.0..=1.0).contains(&value), "Invalid speaker level");
                core.preferences.speakers(value);
                Value::Null
            }
            "spectrum" => {
                let mut block = spectrum::buffer();
                self.session(|s| s.live.lock().spectrum.read(v["phones"] == true, &mut block))?;
                json!(spectrum::measure(&block))
            }
            "build" => json!(selecta_room::version::Build::default()),
            // Desktop-only panels stay hidden: stems, ASIO, FLX, SteamVR
            // and Beatport sign-in are all off.
            "features" => json!({"kind": "release", "on": {}, "list": []}),
            "add_rows" => self.add_rows(v)?,
            "importing" => {
                self.importing = v["state"].clone();
                Value::Null
            }
            "grid_next" => {
                let mut q = self.grids.lock();
                match q.pending.front() {
                    Some(id) => json!({"id": id, "epoch": q.epoch}),
                    None => {
                        *q = Queue {
                            epoch: q.epoch,
                            ..Default::default()
                        };
                        Value::Null
                    }
                }
            }
            "grid_done" => self.grid_done(v)?,
            "row" => json!(core.lib.lookup(field(v, "id")?)?),
            "demos" => {
                self.demos(field(v, "rows")?);
                Value::Null
            }
            "notice" => {
                core.warn(field(v, "text")?);
                Value::Null
            }
            "wanted" => json!(self.sample_wanted()?),
            // A check run's per-second digests so far (see `capture`).
            "proofs" => json!(
                self.capture
                    .as_mut()
                    .map(|c| std::mem::take(&mut c.witness.proofs))
                    .unwrap_or_default()
            ),
            "refuse" => {
                let (id, why) = (field::<Id>(v, "id")?, field::<String>(v, "error")?);
                self.restore_samples(id, None);
                self.session(|s| s.refuse(id, why))?;
                Value::Null
            }
            "join" => {
                self.join(v)?;
                Value::Null
            }
            "admitted" => self.admitted(field(v, "attempt")?)?,
            "cancel_room" => {
                let attempt = Some(field(v, "attempt")?);
                if self.joining == attempt
                    || (v["preview"] == true && self.preview_attempt == attempt)
                {
                    self.leave();
                }
                Value::Null
            }
            "offline" => {
                {
                    let mode = core.mode.lock();
                    if v["endShared"] == true {
                        let s = mode.session()?;
                        ensure!(s.status.lock().role != Actor::Solo, "No shared set");
                    } else {
                        mode.replaceable()?;
                    }
                }
                self.leave();
                Value::Null
            }
            "preview" | "manage" | "lead" | "react" => {
                // A tab never takes the clock: no listening socket, and
                // closing it would end the room for everyone.
                if cmd == "lead"
                    && matches!(v["change"]["action"].as_str(), Some("accept" | "host_here"))
                {
                    bail!(HOSTING)
                }
                let shelf = self.shelf.lock();
                self.session(|s| {
                    session::request(s, cmd, v, |id| shelf.automatic(&core.lib, id))
                })??;
                Value::Null
            }
            "sharing" => self.sharing.request(self.core.mode.lock().session()?, v)?,
            "pointer" => {
                if let Ok(point) = field(v, "point") {
                    self.session(|s| s.pointer(point))?;
                }
                Value::Null
            }
            // The page fetched the relay's list; the room crate says which
            // this build can join, as the desktop does.
            "public_rooms" => {
                let rooms: Vec<PublicRoom> = field(v, "rooms")?;
                let code: Option<String> = serde_json::from_value(v["code"].clone())?;
                let rooms = PublicRoom::checked(rooms, code.as_deref())?;
                let rooms: Vec<Value> = rooms
                    .iter()
                    .map(|r| {
                        let mut x = json!(r);
                        x["invite"] = json!(r.invite());
                        x["problem"] = json!(r.problem());
                        x
                    })
                    .collect();
                json!(rooms)
            }
            "privacy" => {
                let id: Id = field(v, "id").context("Playlists are not in the browser yet")?;
                core.lib.lookup(id)?;
                let private: bool = field(v, "private")?;
                let mut shelf = self.shelf.lock();
                if private {
                    shelf.private.insert(id);
                    shelf.unlocked.remove(&id);
                } else {
                    shelf.private.remove(&id);
                    if shelf.protected(&core.lib, id) {
                        shelf.unlocked.insert(id);
                    }
                }
                drop(shelf);
                self.changed();
                self.clear_previews();
                Value::Null
            }
            "previews" => {
                self.shelf.lock().previews_off = !field::<bool>(v, "enabled")?;
                self.changed();
                self.clear_previews();
                Value::Null
            }
            _ => bail!(LATER),
        })
    }

    /// Join a room by code, from the public list, or as a listener the host
    /// accepted (`promoted/…`). The room session starts at once; the page
    /// opens its sockets and asks `admitted` until the clock welcomes it.
    fn join(&mut self, v: &Value) -> Result<()> {
        let invite: String = field(v, "invite")?;
        let invite = invite.trim();
        ensure!(
            !invite.contains('/')
                || invite.starts_with("listen/")
                || invite.starts_with("promoted/"),
            "Ask for a room code from the latest version of Selecta."
        );
        {
            let mode = self.core.mode.lock();
            mode.room_switch(v)?;
            ensure!(
                mode.session()?.status.lock().role == Actor::Solo,
                "Leave the current room first"
            );
        }
        let s = Session::polled_room(
            self.core.lib.clone(),
            invite,
            v["name"].as_str().unwrap_or(""),
        )?;
        session::previews(&s, !self.shelf.lock().previews_off);
        s.live.lock().on_air = Some(self.play_tx.clone());
        // Device frames count on from the page's first quantum, so a check
        // can tell when each mixer second reached the speakers.
        self.output = Device::new(RATE);
        self.output.frame = self.device;
        let mut mode = self.core.mode.lock();
        self.core.enter(&mut mode, s);
        drop(mode);
        self.joining = Some(field(v, "attempt").unwrap_or(1));
        self.preview_attempt = self.joining.filter(|_| v["preview"] == true);
        Ok(())
    }

    fn admitted(&mut self, attempt: u64) -> Result<Value> {
        ensure!(self.joining == Some(attempt), "Cancelled");
        match self.session(session::admitted)? {
            Ok(true) => {
                self.joining = None;
                Ok(json!(true))
            }
            Ok(false) => Ok(json!(false)),
            Err(e) => {
                self.leave();
                Err(e)
            }
        }
    }

    /// Leave a room (its goodbye and closes wait in `outbox`) for practice.
    fn leave(&mut self) {
        let mut mode = self.core.mode.lock();
        if let Ok(s) = mode.session()
            && let Some(mut room) = s.net()
        {
            room.leave();
            while let Some(a) = room.action() {
                self.outbox.push_back(a);
            }
        }
        let offline = self.core.preferences.get().offline();
        let solo = Session::polled(self.core.lib.clone(), offline, Faults::default());
        solo.live.lock().on_air = Some(self.play_tx.clone());
        self.core.enter(&mut mode, solo);
        self.joining = None;
        self.preview_attempt = None;
    }

    fn clear_previews(&self) {
        let enabled = !self.shelf.lock().previews_off;
        let _ = self.session(|s| session::clear_previews(s, enabled));
    }

    /// One frame from a room socket of pair `conn`.
    pub fn net_receive(&mut self, conn: u32, lane: usize, data: &[u8], now: f64) {
        let _ = self.session(|s| s.net().map(|mut r| r.receive(conn, lane, data, now)));
    }
    /// That pair's socket closed with this code.
    pub fn net_closed(&mut self, conn: u32, code: u16) {
        let _ = self.session(|s| s.net().map(|mut r| r.closed(conn, code)));
    }
    /// The next thing the room asks of the page's sockets.
    pub fn net_action(&mut self) -> Option<Action> {
        self.outbox.pop_front().or_else(|| {
            self.session(|s| s.net().and_then(|mut r| r.action()))
                .ok()
                .flatten()
        })
    }

    /// Scanned files from the page join the library.
    fn add_rows(&mut self, v: &Value) -> Result<Value> {
        let rows: Vec<Entry> = field(v, "rows")?;
        let count = rows.len();
        let mut new = 0;
        let mut untagged = vec![];
        {
            let mut shelf = self.shelf.lock();
            let mut entries = self.core.lib.entries.write();
            for row in rows {
                let id = row.id;
                if let Some(old) = entries.get(&id).filter(|old| old.path != row.path) {
                    shelf.copies.entry(id).or_default().insert(old.path.clone());
                }
                if catalog::admit(&mut entries, row) {
                    new += 1;
                }
                if entries.get(&id).is_some_and(missing) {
                    untagged.push(id);
                }
            }
        }
        if v["analyze"] == true {
            self.grids.lock().enqueue(untagged);
        }
        self.changed();
        Ok(json!({"count": count, "new": new}))
    }

    /// A measured grid from the page's Worker, for the edit at the front of
    /// the queue. As on the desktop, a manual edit or a loaded deck wins.
    fn grid_done(&mut self, v: &Value) -> Result<Value> {
        let id: Id = field(v, "id")?;
        let epoch: u64 = field(v, "epoch")?;
        let measured: Option<rhythm::Analysis> = field(v, "analysis").unwrap_or(None);
        let mut q = self.grids.lock();
        if !q.current(id, epoch) {
            return Ok(Value::Null);
        }
        q.pending.pop_front();
        let on_deck = self.session(|s| s.planned().decks.iter().any(|d| d.id == id))?;
        let manual = self.shelf.lock().local.get(&id).is_some_and(|n| n.manual);
        let Some(a) = measured.filter(|a| a.recommended && !on_deck && !manual) else {
            return Ok(Value::Null);
        };
        {
            let mut entries = self.core.lib.entries.write();
            let Some(e) = entries.get_mut(&id).filter(|e| missing(e)) else {
                return Ok(Value::Null);
            };
            e.marks = a.grid_for(e.marks);
            e.tagged = true;
            e.has_grid = true;
        }
        q.found += 1;
        drop(q);
        self.changed();
        Ok(Value::Null)
    }

    /// The desktop's `cues` request, on the browser's notes. Nothing is
    /// imported from another library here.
    fn cues(&mut self, v: &Value) -> Result<()> {
        let i = field::<usize>(v, "side")?;
        let d = self.core.prepared(i)?;
        let jump = if matches!(v["action"].as_str(), Some("memory" | "adjacent")) {
            ensure!(
                d.id == field::<Id>(v, "id")? && d.rev == field::<u64>(v, "rev")?,
                "Track changed. Press again."
            );
            let mut shelf = self.shelf.lock();
            if v["action"] == "adjacent" {
                Some(catalog::adjacent(
                    &shelf.local,
                    std::iter::empty(),
                    i,
                    &d,
                    field(v, "forward")?,
                    field(v, "hot_only")?,
                )?)
            } else {
                catalog::memory_cue(&mut shelf.local, &d)?;
                None
            }
        } else {
            ensure!(
                d.id == field::<Id>(v, "id")? && d.rev == field::<u64>(v, "rev")?,
                "The track changed. Reopen its cues"
            );
            catalog::cue_edit(&mut self.shelf.lock().local, &[], i, &d, v)?
        };
        match jump {
            Some(m) => self.core.control(self, m)?,
            None => self.changed(),
        }
        Ok(())
    }

    /// The desktop's `analysis` for a loaded edit. The page's Worker measured
    /// the clip when it decoded it, so nothing heavy runs here.
    fn analysis(&mut self, v: &Value) -> Result<Value> {
        let id: Id = field(v, "id")?;
        let rev: u64 = field(v, "rev")?;
        let side: usize = field(v, "side")?;
        ensure!(side < DECKS, "Choose a deck");
        let (clip, marks, shared) = {
            let mode = self.core.mode.lock();
            let session = mode.session()?;
            let shared = {
                let status = session.status.lock();
                if !catalog::supplies_phrases(&status, side, id) {
                    return Ok(Value::Null);
                }
                status.role != Actor::Solo
            };
            let live = session.live.lock();
            let d = live.mix.board.decks[side];
            if d.id != id || d.rev != rev || !d.ready() {
                return Ok(Value::Null);
            }
            (live.mix.clips[side].clone(), d.marks, shared)
        };
        let Some(clip) = clip.filter(|c| c.id == id && !c.data.is_empty()) else {
            return Ok(Value::Null);
        };
        if let Some(request) = v.get("phrase_preview") {
            let inputs =
                catalog::PhraseInputs::new(self.shelf.lock().local.get(&id), std::iter::empty());
            return catalog::preview_phrases(&clip, request, inputs);
        }
        let draft = self.core.lib.measure(&clip);
        if shared {
            let basis = if marks.bar_offset != 0 || marks.phrase_offset != 0 {
                catalog::CueBasis::Phrases
            } else {
                catalog::CueBasis::Grid
            };
            let inputs =
                catalog::PhraseInputs::new(self.shelf.lock().local.get(&id), std::iter::empty());
            return Ok(catalog::analysis(&clip, marks, basis, draft, inputs));
        }
        let (changed, basis, inputs) = {
            let d = self.session(|s| s.planned().decks[side])?;
            if d.id != id || d.rev != rev {
                return Ok(Value::Null);
            }
            let shelf = self.shelf.lock();
            let local = shelf.local.get(&id);
            let mut entries = self.core.lib.entries.write();
            let Some(e) = entries.get_mut(&id) else {
                return Ok(Value::Null);
            };
            (
                catalog::adopt(draft.as_deref(), d.marks, marks, e, local, false),
                catalog::cue_basis(marks, e, local, false),
                catalog::PhraseInputs::new(local, std::iter::empty()),
            )
        };
        if changed {
            self.changed();
        }
        Ok(catalog::analysis(&clip, marks, basis, draft, inputs))
    }

    fn snapshot(&mut self, navigation: bool) -> Value {
        let core = &self.core;
        let (mut r, _) = core.view();
        r["pads"] = json!(*core.pads.lock());
        if self
            .session(|s| s.status.lock().role == Actor::Solo)
            .unwrap_or(false)
        {
            r["samples"] = self.sample_labels();
        }
        r["importing"] = self.importing.clone();
        if let Some(progress) = self.grids.lock().status() {
            r["grids"] = progress;
        }
        r["generation"] = json!(self.generation);
        // Use the same audible-start signal as desktop. Counts last for this tab.
        for id in self.play_rx.try_iter() {
            let count = self.play_counts.entry(id).or_default();
            *count += 1;
            self.recent.retain(|(key, _)| *key != id);
            self.recent.push_front((id, *count));
            self.recent.truncate(8);
        }
        r["recent"] = json!(self.recent);
        core.settings(&mut r);
        let speakers = core.preferences.get().speakers;
        r["audio"] = json!({
            "detail": "Browser output · 48 kHz",
            "running": true,
            "error": "",
            "separate": self.separate,
            "choice": {"main": "Browser output", "phones": "", "pair": 0},
            "local": {"mic": 0, "mic_low": 0., "mic_high": 0., "mic_level": 0., "booth": 0.,
                "speakers": speakers, "input": [0, 0, 0, 0], "line": [false, false, false, false]},
            "overloads": 0,
            "devices": [],
        });
        r["warning"] = core.take_warning();
        r["learning"] = Value::Null;
        if navigation {
            r["navigation"] = json!([]);
        }
        r
    }

    fn collection(&self) -> Value {
        let core = &self.core;
        let shelf = self.shelf.lock();
        json!({
            "songs": core.lib.list(),
            "demos": core.demo_ids,
            "practice": [],
            "links": shelf.links,
            "root": "",
            "qa": "",
            "generation": self.generation,
            "totals": self.play_counts,
            "catalog": {"local": shelf.local, "playlists": shelf.playlists, "jumps": shelf.jumps, "jumps2": shelf.jumps2,
                "private_tracks": shelf.hidden(&core.lib), "previews_off": shelf.previews_off},
            "discovery": {"installed": false, "files": [], "personal": false},
        })
    }

    /// Waveforms of clips this tab holds; a library row is decoded only
    /// when it is loaded.
    pub fn waveform(&self, id: Id) -> Result<Vec<u8>> {
        let held = self.core.lib.cached(id).is_some()
            || self.session(|s| s.live.lock().mix.clips.iter().flatten().any(|c| c.id == id))?;
        ensure!(held, "Load this track to see its waveform");
        self.core.waveform(id)
    }
    pub fn part_window(&self, v: Value) -> Result<Vec<u8>> {
        self.core.part_window(serde_json::from_value(v)?)
    }
    pub fn motion(&self) -> Value {
        json!(self.core.motion())
    }

    /// Room for a clip of `frames` arriving from the page; returns where to
    /// write the next slice.
    pub fn clip_begin(&mut self, frames: usize) -> Result<*mut f32> {
        ensure!((1..=MAX_FRAMES).contains(&frames), "Track too long");
        let data = self.incoming.insert(Vec::with_capacity(frames));
        Ok(data.as_mut_ptr().cast())
    }
    /// The page wrote `frames` more stereo frames; where the next go.
    pub fn clip_fill(&mut self, frames: usize) -> Result<*mut f32> {
        let data = self.incoming.as_mut().context("No clip arriving")?;
        ensure!(data.len() + frames <= data.capacity(), "Too much audio");
        // SAFETY: the page wrote `frames` stereo f32 frames (any bit pattern
        // is a valid f32) into the spare capacity `clip_begin`/`clip_fill`
        // pointed at, and nothing else touched the vector in between.
        unsafe { data.set_len(data.len() + frames) };
        Ok(data.as_mut_ptr().wrapping_add(data.len()).cast())
    }
    /// The whole clip arrived, with the peaks and measurement the Worker
    /// made. Drop clips no deck holds, then hand it to the waiting load.
    pub fn clip_end(&mut self, id: Id, peaks: &[u8], analysis: &[u8]) -> Result<()> {
        let data = self.incoming.take().context("No clip arriving")?;
        ensure!(data.len() == data.capacity(), "Audio incomplete");
        let peaks = peaks.as_chunks::<4>().0.to_vec();
        let clip = Clip::with_peaks(id, data, peaks)?;
        let lib = &self.core.lib;
        lib.release();
        lib.measured(id, serde_json::from_slice(analysis)?);
        self.restore_samples(id, Some(&clip));
        lib.remember(Arc::new(clip));
        self.pump(None);
        Ok(())
    }

    /// Saved state for the page to keep: 1 settings, 2 edited demo rows,
    /// 3 the catalogue.
    pub fn store(&mut self) -> Option<(i32, Vec<u8>)> {
        if let Some(s) = self.saved.0.lock().take() {
            self.speakers.set(s.speakers);
            return Some((1, serde_json::to_vec(&s).ok()?));
        }
        if std::mem::take(&mut self.edited) {
            let rows: Vec<Entry> = self
                .core
                .demo_ids
                .iter()
                .filter_map(|id| self.core.lib.lookup(*id).ok())
                .collect();
            return Some((2, serde_json::to_vec(&rows).ok()?));
        }
        if self.dirty.take() {
            // ponytail: the whole catalogue as one JSON value on the audio
            // thread; a few thousand rows is tens of milliseconds. Save rows
            // apart from notes, or from a Worker, when libraries get large.
            let mut shelf = self.shelf.lock();
            shelf.entries = self
                .core
                .lib
                .list()
                .into_iter()
                .filter(|e| !self.core.demo_ids.contains(&e.id))
                .collect();
            let bytes = serde_json::to_vec(&*shelf).ok();
            shelf.entries.clear();
            return Some((3, bytes?));
        }
        None
    }

    /// Three stereo blocks at 48 kHz: speakers, private cue, clean master.
    pub fn render(&mut self, frames: usize, now: f64) -> &[f32] {
        self.pump(Some(now));
        self.block.resize(frames, Output::default());
        self.audio.resize(frames * 6, 0.);
        let start = {
            let mode = self.core.mode.lock();
            match mode.session() {
                // In a room the output follows the room's clock.
                Ok(s) if s.net().is_some() => {
                    let mut live = s.live.lock();
                    let mut scratch = Witness::default();
                    let witness = match &mut self.capture {
                        Some(c) => &mut c.witness,
                        None => &mut scratch,
                    };
                    self.output.render_dj(&mut live, &mut self.block, witness);
                    drop(live);
                    drop(mode);
                    self.route_audio();
                    self.device += frames as u64;
                    return &self.audio;
                }
                Ok(s) => {
                    let mut live = s.live.lock();
                    let start = live.mix.frame;
                    live.render(&mut self.block);
                    Some((start, live.mix.frame))
                }
                Err(_) => None,
            }
        };
        let Some((start, end)) = start else {
            self.audio.fill(0.);
            return &self.audio;
        };
        if let Some(c) = &mut self.capture {
            c.start.get_or_insert(start);
            c.witness.note(start, end, &self.block, self.device);
            c.master.extend(self.block.iter().flat_map(|o| o.master));
        }
        self.route_audio();
        self.device += frames as u64;
        &self.audio
    }

    fn route_audio(&mut self) {
        let len = self.block.len() * 2;
        let (speakers, rest) = self.audio.split_at_mut(len);
        let (phones, clean) = rest.split_at_mut(len);
        for (i, o) in self.block.iter().enumerate() {
            let at = 2 * i;
            speakers[at..at + 2].copy_from_slice(&self.speakers.output(o.master));
            phones[at..at + 2].copy_from_slice(&o.phones);
            clean[at..at + 2].copy_from_slice(&o.master);
        }
    }

    /// Start recording events and the master for a check run.
    pub fn capture(&mut self) {
        let seq = self
            .session(|s| s.live.lock().mix.forecast().1)
            .unwrap_or_default();
        self.capture = Some(Capture {
            seq,
            ..Default::default()
        });
    }
    /// The recording so far: events and per-second digests as JSON, then
    /// the raw master (little-endian f32 pairs).
    pub fn captured(&mut self) -> Result<(Vec<u8>, Vec<u8>)> {
        let c = self.capture.take().context("Nothing captured")?;
        let json = serde_json::to_vec(
            &json!({"start": c.start, "events": c.events, "proofs": c.witness.proofs}),
        )?;
        let raw = c.master.iter().flat_map(|x| x.to_le_bytes()).collect();
        Ok((json, raw))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_private_file_stays_private_after_its_tags_change() -> Result<()> {
        let mut desk = Desk::open(b"", b"", b"", b"[]")?;
        let row = |n: u8, path: &str| Entry {
            id: Id([n; 32]),
            path: path.into(),
            title: "Tide".into(),
            artist: "".into(),
            key: "".into(),
            marks: Marks::default(),
            tagged: true,
            has_grid: true,
            meta: Default::default(),
        };
        let [old, new, other] = [1, 2, 3].map(|n| Id([n; 32]));
        let mark = |desk: &mut Desk, id: Id, on: bool| {
            desk.request(json!({"cmd":"privacy","id":id,"private":on}))
        };
        desk.add_rows(&json!({"rows":[row(1, "Music/a.wav"), row(3, "Music/b.wav")]}))?;
        mark(&mut desk, old, true)?;
        // The same file again, with other tags and so another hash.
        desk.add_rows(&json!({"rows":[row(2, "Music/a.wav")]}))?;
        let shown = |desk: &Desk| {
            let listed = desk.collection()["catalog"]["private_tracks"].clone();
            [old, new, other].map(|id| {
                let private = desk.private(id);
                assert_eq!(listed.as_array().unwrap().contains(&json!(id)), private);
                assert_eq!(desk.shelf.lock().automatic(&desk.core.lib, id), !private);
                private
            })
        };
        assert_eq!(shown(&desk), [true, true, false]);
        mark(&mut desk, new, false)?;
        assert_eq!(shown(&desk), [true, false, false]);
        mark(&mut desk, new, true)?;
        mark(&mut desk, old, false)?;
        assert_eq!(shown(&desk), [false, true, false]);
        // An identical copy in another folder, then an edit of the first
        // file. That version is copied and edited in turn.
        mark(&mut desk, other, true)?;
        let [edit, later] = [4, 5].map(|n| Id([n; 32]));
        desk.add_rows(&json!({"rows":[row(3, "Copy/b.wav")]}))?;
        desk.add_rows(&json!({"rows":[row(4, "Music/b.wav")]}))?;
        assert!(desk.private(edit));
        desk.add_rows(&json!({"rows":[row(4, "Third/b.wav")]}))?;
        desk.add_rows(&json!({"rows":[row(5, "Third/b.wav")]}))?;
        assert!(desk.private(later));
        mark(&mut desk, later, false)?;
        assert!(!desk.private(later) && desk.private(edit) && desk.private(other));
        Ok(())
    }

    #[test]
    fn private_cue_isolated_from_speakers_and_clean_master() {
        let mut desk = Desk::open(b"", b"", b"", b"[]").unwrap();
        assert_eq!(desk.render(2, 0.).len(), 12);
        desk.speakers = Speakers::new(RATE, 0.);
        desk.block[0].master = [0.5, -0.5];
        desk.block[1].phones = [-0.25, 0.25];
        desk.route_audio();
        assert_eq!(&desk.audio[..4], &[0.; 4]);
        assert_eq!(&desk.audio[4..8], &[0., 0., -0.25, 0.25]);
        assert_eq!(&desk.audio[8..], &[0.5, -0.5, 0., 0.]);
    }

    #[test]
    fn guest_preview_can_close_or_rejoin_during_playback() {
        let mut desk = Desk::open(b"", b"", b"", b"[]").unwrap();
        let invite = format!("listen/{}/{}", "ab".repeat(32), "cd".repeat(32));
        let join = |attempt, name: &str| json!({"cmd":"join","invite":invite,"attempt":attempt,"name":name,"preview":true});
        let cancel = |attempt| json!({"cmd":"cancel_room","attempt":attempt,"preview":true});
        desk.request(join(1, "Guest")).unwrap();
        desk.request(cancel(1)).unwrap();
        desk.request(join(2, "Guest")).unwrap();
        desk.request(cancel(1)).unwrap();
        assert_eq!(desk.joining, Some(2));
        {
            let mode = desk.core.mode.lock();
            let s = mode.session().unwrap();
            s.status.lock().role = Actor::Dj(1);
            s.live.lock().mix.board.decks[0].playing = true;
        }
        assert!(desk.request(json!({"cmd":"admitted","attempt":1})).is_err());
        assert_eq!(
            desk.request(json!({"cmd":"admitted","attempt":2})).unwrap(),
            true
        );
        assert!(desk.request(json!({"cmd":"offline"})).is_err());
        desk.request(cancel(2)).unwrap();
        desk.request(join(3, "Named")).unwrap();
        desk.request(cancel(2)).unwrap();
        assert_eq!(desk.joining, Some(3));
    }

    /// The browser's crate is the desktop's crate: same rows, same IDs,
    /// and the samples a deck decodes from the generated files.
    #[test]
    fn browser_demo_crate_matches_the_generated_files() {
        let dir = std::env::temp_dir().join(format!("selecta-web-crate-{}", std::process::id()));
        demo::generate(&dir).unwrap();
        let native = Library::default();
        let native_ids = native.demos(&dir).unwrap();
        for (n, id) in native_ids.into_iter().enumerate() {
            let (made_row, made) = study(n).unwrap();
            let mut row = native.lookup(id).unwrap();
            row.path = row.path.file_name().unwrap().into();
            assert_eq!(json!(made_row), json!(row));
            let decoded = native.load(id).unwrap();
            assert!(decoded.data == made.data && decoded.peaks == made.peaks);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn browser_select_applies_mute_only_when_requested() {
        let (mut row, _) = study(1).unwrap();
        row.path = "Music/Study.wav".into();
        for mute in [false, true] {
            let mut desk = Desk::open(b"", b"", b"", b"[]").unwrap();
            desk.request(json!({"cmd": "add_rows", "rows": [row], "analyze": true}))
                .unwrap();
            let mut change = json!({"op":"select","side":0,"id":row.id});
            if mute {
                change["mute_on_load"] = json!(true);
            }
            desk.request(json!({"cmd":"control", "change":change}))
                .unwrap();
            let board = desk.core.mode.lock().session().unwrap().planned();
            assert_eq!(board.decks[0].id, row.id);
            assert_eq!(board.decks[0].fader, if mute { 0. } else { 1. });
            assert!(!board.decks[0].playing);
        }
    }

    /// Own music in a tab: a row joins, its load waits for the clip the page
    /// decodes, hot cues and memory cues land in the saved catalogue, and the
    /// catalogue opens again after a reload.
    #[test]
    fn own_music_loads_from_a_handed_over_clip_and_keeps_its_cues() {
        let (mut row, clip) = study(1).unwrap();
        row.path = "Music/Study.wav".into();
        let id = row.id;
        let mut desk = Desk::open(b"", b"", b"", b"[]").unwrap();
        let added = desk
            .request(json!({"cmd": "add_rows", "rows": [row], "analyze": true}))
            .unwrap();
        assert_eq!(added["new"], 1);
        let marks = desk.core.lib.lookup(id).unwrap().marks;
        let select = Change::select(0, id, marks, 0);
        desk.request(json!({"cmd": "control", "change": select}))
            .unwrap();
        assert_eq!(desk.request(json!({"cmd": "wanted"})).unwrap(), json!([id]));
        let p = desk.clip_begin(clip.data.len()).unwrap();
        // SAFETY: as the page does: write the frames where clip_begin said.
        unsafe { std::ptr::copy_nonoverlapping(clip.data.as_ptr().cast(), p, clip.data.len() * 2) };
        desk.clip_fill(clip.data.len()).unwrap();
        desk.clip_end(id, clip.peaks.as_flattened(), b"null")
            .unwrap();
        for _ in 0..200 {
            desk.render(128, 0.);
        }
        let d = desk.core.mode.lock().session().unwrap().planned().decks[0];
        assert!(d.ready() && d.id == id);
        assert_eq!(desk.waveform(id).unwrap(), clip.peaks.as_flattened());
        desk.request(json!({"cmd": "bank", "side": 0, "bank": "hot"}))
            .unwrap();
        desk.request(
            json!({"cmd": "pad", "side": 0, "slot": 2, "id": id, "rev": d.rev, "bank": "hot"}),
        )
        .unwrap();
        desk.request(json!({"cmd": "cues", "side": 0, "id": id, "rev": d.rev, "action": "memory"}))
            .unwrap();
        let edits = json!([{"original":{"at":400,"kind":"drop"},
            "replacement":{"at":0,"kind":"drop","origin":"manual","bass_at":300}}]);
        let mut save = json!({"cmd":"cues","side":0,"id":id,"rev":d.rev + 1,
            "action":"phrases","phrases":edits});
        assert!(desk.request(save.clone()).is_err());
        save["rev"] = json!(d.rev);
        desk.request(save).unwrap();
        let mut revised = d.marks;
        revised.grid = 32.;
        let mut update = json!({"cmd":"edit","side":0,"id":id,"rev":d.rev,
            "marks":revised,"phrases":[{"original":{"at":d.length}}]});
        assert!(desk.request(update.clone()).is_err());
        assert_eq!(desk.core.lib.lookup(id).unwrap().marks, d.marks);
        assert_eq!(
            desk.session(|s| s.planned().decks[0].marks).unwrap(),
            d.marks
        );
        update["phrases"] = edits;
        update["phrases"][0]["replacement"]["at"] = json!(32);
        desk.request(update.clone()).unwrap();
        let mut saved = None;
        while let Some((kind, bytes)) = desk.store() {
            if kind == 3 {
                saved = Some(bytes);
            }
        }
        let saved = saved.unwrap();
        let again = Desk::open(b"", b"", &saved, b"[]").unwrap();
        let lib = again.collection();
        assert_eq!(lib["songs"][0]["id"], json!(id));
        assert_eq!(again.core.lib.lookup(id).unwrap().marks, revised);
        assert_eq!(
            lib["catalog"]["local"][id.to_string()]["phrases"],
            update["phrases"]
        );
        let cues = &lib["catalog"]["local"][id.to_string()]["cues"];
        assert_eq!(cues.as_array().unwrap().len(), 2);
        assert!(cues.as_array().unwrap().iter().any(|c| c["slot"] == 2));
        assert_eq!(desk.snapshot(false)["recent"], json!([]));
        desk.request(json!({"cmd":"control","change":Change::new(0,Op::Play,0.).on(&d)}))
            .unwrap();
        for _ in 0..200 {
            desk.render(128, 0.);
        }
        assert_eq!(desk.snapshot(false)["recent"], json!([[id, 1]]));
        assert_eq!(desk.collection()["totals"][id.to_string()], 1);
        let before = desk.core.prepared(0).unwrap();
        let mut previous = json!({"cmd":"cues","action":"adjacent","side":0,
            "id":id,"rev":before.rev + 1,"forward":false,"hot_only":true});
        assert!(
            desk.request(previous.clone())
                .unwrap_err()
                .to_string()
                .contains("Track changed")
        );
        previous["rev"] = json!(before.rev);
        desk.request(previous.clone()).unwrap();
        for _ in 0..100 {
            desk.render(128, 0.);
        }
        let after = desk.core.prepared(0).unwrap();
        assert!(after.pos < before.pos);
        previous["hot_only"] = json!(false);
        previous["rev"] = json!(after.rev);
        desk.request(previous).unwrap();
    }
}
