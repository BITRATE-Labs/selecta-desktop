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
    grids::{self, Queue},
    jog::JogSettings,
    preferences::{Profile, Saved as Document, Store},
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
mod audio;
mod catalogue;
mod cloud;
mod commands;
mod drops;
mod dual;
mod markers;
mod rooms;
mod rows;
mod sampler;
mod sharing;
mod virtualdj;

pub const LATER: &str = "Not available in the browser yet";
/// Why a tab never keeps a room's time (web/PARITY.md, Hosting).
pub const HOSTING: &str = "Keeping the room's time needs Selecta for Windows.";

/// Changed settings wait here until the page saves them in IndexedDB.
#[derive(Clone, Default)]
struct Saved(Arc<Mutex<Option<Document>>>);
impl Store for Saved {
    fn changed(&self, now: &Document) {
        *self.0.lock() = Some(now.clone());
    }
}

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Mode {
    #[default]
    Instant,
    Catch,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Pickup {
    mode: Mode,
    overrides: std::collections::BTreeMap<String, Mode>,
    curves: std::collections::BTreeMap<String, [u8; 5]>,
}

/// Each visit has its own read permission. If an exact file was also
/// selected from Vault, it remains available after the desktop disconnects.
#[derive(Clone, Copy, PartialEq)]
enum Temporary {
    Desktop,
    Vault,
}

/// The browser's catalogue: the person's own rows, every track's cue
/// notes and the beat jump sizes. Saved in IndexedDB as one JSON value.
#[derive(Serialize, Deserialize)]
#[serde(default)]
struct Shelf {
    #[serde(skip)]
    cloud: cloud::Cloud,
    #[serde(skip)]
    virtualdj: virtualdj::Source,
    samples: [Option<sampler::Pad>; 16],
    entries: Vec<Entry>,
    /// Never save the names, edits or paths of a temporary selection.
    #[serde(skip)]
    temporary: HashMap<Id, Temporary>,
    /// A new playlist made entirely from temporary audio should leave no
    /// name behind. A pre-existing local playlist can still become empty.
    #[serde(skip)]
    temporary_lists: HashSet<String>,
    local: Local,
    track_tags: catalog::tags::TagLibrary,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    notes: HashMap<String, catalog::Notes>,
    playlists: Vec<selecta_room::playlists::List>,
    playlist_references: selecta_room::playlists::Labels,
    // Preserve old local edits when saving. Visits may still remove their rows.
    #[serde(rename = "links")]
    retired_pairs: Vec<RetiredPair>,
    jumps: [i16; 8],
    jumps2: [i16; 8],
    /// Tracks never sent to a room without asking, as on the desktop.
    private: HashSet<Id>,
    /// Unlocked although another version of the file is private.
    unlocked: HashSet<Id>,
    /// Other paths where a track's exact file was seen.
    copies: HashMap<Id, HashSet<PathBuf>>,
    /// Reverse lookup for privacy checks, rebuilt from the local catalogue.
    #[serde(skip)]
    versions: HashMap<PathBuf, Vec<Id>>,
    previews_off: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct RetiredPair {
    ids: [Id; 2],
    marks: [Marks; 2],
}

impl Default for Shelf {
    fn default() -> Self {
        Self {
            cloud: Default::default(),
            virtualdj: Default::default(),
            samples: Default::default(),
            entries: vec![],
            temporary: HashMap::new(),
            temporary_lists: HashSet::new(),
            local: Local::new(),
            track_tags: Default::default(),
            notes: HashMap::new(),
            playlists: vec![],
            playlist_references: Default::default(),
            retired_pairs: vec![],
            jumps: JUMPS[0],
            jumps2: JUMPS[1],
            private: HashSet::new(),
            unlocked: HashSet::new(),
            copies: HashMap::new(),
            versions: HashMap::new(),
            previews_off: false,
        }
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
    jog: JogSettings,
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
    phrase_lines: [catalog::PhraseLines; DECKS],
    /// The catalogue changed since the last save.
    dirty: Cell<bool>,
    grids: Mutex<Queue>,
    generation: u64,
    displayed: rows::Displayed,
    importing: Value,
    /// A clip arriving from the page, a slice per call between quanta.
    incoming: Option<Vec<Stereo>>,
    separate: bool,
    speakers: Speakers,
    listener_volume: Option<f32>,
    block: Vec<Output>,
    audio: Vec<f32>,
    device: u64,
    capture: Option<Capture>,
    /// A room's output follows its clock, as the desktop's renderer does.
    output: Device,
    /// The attempt a join is waiting on, until the room welcomes this DJ.
    sharing: sharing::BrowserCrates,
    joining: Option<u64>,
    /// Decks whose channel fader is on the browser's controller.
    faders: [bool; DECKS],
    /// The direct-link preview can be dismissed even after admission.
    preview_attempt: Option<u64>,
    /// Socket work of a room already left: its last frames and closes.
    outbox: VecDeque<Action>,
}

/// Browser audio and catalogue.
impl Platform for Desk {
    fn has_channel_fader(&self, side: usize) -> bool {
        self.faders[side]
    }
    fn running(&self) -> bool {
        true
    }
    fn private(&self, id: Id) -> bool {
        self.shelf.lock().protected(&self.core.lib, id)
    }
    fn sample(&self, s: &Session, m: &mut Change) -> Result<()> {
        self.resolve_sample(s, m)
    }
    fn jumps(&self) -> [[i16; 8]; 2] {
        let s = self.shelf.lock();
        [s.jumps, s.jumps2]
    }
    fn hot_cue(&self, i: usize, d: &Deck, pad: usize, shift: bool) -> Result<Option<Change>> {
        let jump = {
            let mut shelf = self.shelf.lock();
            let Shelf {
                local, virtualdj, ..
            } = &mut *shelf;
            catalog::hot_pad(local, virtualdj.cues(d.id), i, d, pad, shift)?
        };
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
            shelf.index_versions(&entries);
        }
        shelf.follow();
        let demo_edits = if edits.is_empty() {
            vec![]
        } else {
            serde_json::from_slice::<Vec<Entry>>(edits).unwrap_or_else(|e| {
                warning = format!("Could not read saved track edits. {e}");
                vec![]
            })
        };
        let mut value = if settings.is_empty() {
            Document::default()
        } else {
            Document::parse(settings).unwrap_or_else(|e| {
                warning = format!("Could not read deck preferences. {e}");
                Document::default()
            })
        };
        value.import::<Pickup>("pickup.", None);
        value.import::<JogSettings>("midi.", None);
        let saved = Saved::default();
        let preferences = Profile::new(value, Box::new(saved.clone()));
        preferences.section::<Pickup>("pickup.");
        let jog = preferences.section::<JogSettings>("midi.");
        let value = preferences.get();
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
            listener_volume: None,
            core,
            jog,
            saved,
            edited: false,
            demo_edits,
            shelf: Mutex::new(shelf),
            phrase_lines: Default::default(),
            dirty: Cell::new(false),
            grids: Mutex::default(),
            generation: 0,
            displayed: Default::default(),
            importing: json!({"active": false, "folder": false, "completed": 0, "total": 0, "cancel": false}),
            incoming: None,
            block: Vec::new(),
            audio: Vec::new(),
            device: 0,
            capture: None,
            output: Device::new(RATE),
            sharing: Default::default(),
            joining: None,
            faders: Default::default(),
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
            self.shelf.get_mut().index_row(&row);
            entries.insert(row.id, row);
        }
        drop(entries);
        self.displayed.invalidate();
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

    /// A temporary file and its edits belong to this visit. Keep the normal
    /// notification without rewriting the owner's local catalogue.
    fn row_changed(&mut self, id: Id) {
        self.displayed.changed(id);
        if self.shelf.get_mut().temporary.contains_key(&id) {
            self.generation += 1;
        } else {
            self.changed();
        }
    }
    fn timing_changed(&mut self, id: Id) {
        self.shelf.get_mut().cloud.edited(id);
        self.row_changed(id);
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

    fn snapshot(&mut self, navigation: bool) -> Value {
        let core = &self.core;
        let (mut r, _) = core.view();
        {
            let pads = core.pads.lock();
            r["pads"] = json!(*pads);
            // Web MIDI draws the lights from this snapshot on the page.
            r["pads"]["guidance"] = json!(pads.guidance);
        }
        if self
            .session(|s| s.status.lock().role == Actor::Solo)
            .unwrap_or(false)
        {
            r["samples"] = self.sample_labels();
        }
        r["importing"] = self.importing.clone();
        self.grids.lock().snapshot(&mut r);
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
            r["press"] = json!(core.press.lock().take());
        }
        r
    }
}

#[cfg(test)]
mod tests;
