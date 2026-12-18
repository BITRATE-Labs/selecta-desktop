//! Practice in the browser: the shared desk (`selecta-desk`) on the generated
//! demo crate, run by the page's AudioWorklet on the audio thread. Commands
//! arrive as the desktop's JSON requests; the mixer renders between them.
//! The session is polled, so nothing here starts a thread.
use anyhow::{Context, Result, bail, ensure};
use parking_lot::Mutex;
use selecta_desk::{
    Core, JUMPS, Platform, Speakers, edited, field,
    preferences::{Profile, Settings, Store},
};
use selecta_engine::{demo, spectrum, *};
use selecta_room::{Faults, Library, Session, stage::listen::Witness};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;

pub const LATER: &str = "Not available in the browser yet";

/// One stereo output and nothing else.
struct Browser;
impl Platform for Browser {
    fn running(&self) -> bool {
        true
    }
    fn sample(&self, _: &Session, _: &mut Change) -> Result<()> {
        bail!("Samples are not available in the browser yet")
    }
    fn jumps(&self) -> [[i16; 8]; 2] {
        JUMPS
    }
    fn hot_cue(&self, _: usize, _: &Deck, _: usize, _: bool) -> Result<Option<Change>> {
        bail!("Hot cues are not available in the browser yet")
    }
}

/// Changed settings wait here until the page saves them in IndexedDB.
#[derive(Clone, Default)]
struct Saved(Arc<Mutex<Option<Settings>>>);
impl Store for Saved {
    fn changed(&self, now: Settings) {
        *self.0.lock() = Some(now);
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
    core: Core,
    saved: Saved,
    edited: bool,
    speakers: Speakers,
    block: Vec<Output>,
    audio: Vec<f32>,
    device: u64,
    capture: Option<Capture>,
}

/// The demo crate as the desktop generates it: the same WAV bytes give the
/// same edit IDs, and the samples are what a deck decodes from them.
fn demo_crate(lib: &Library) -> Result<Vec<Id>> {
    let mut ids = vec![];
    for (n, title) in demo::TITLES.iter().enumerate() {
        let (wav, data) = demo::study(n)?;
        let id = Id(Sha256::digest(&wav).into());
        let row = demo_entry(n, title, id, wav.len(), data.len());
        drop(wav);
        lib.entries.write().insert(id, row);
        lib.remember(Arc::new(Clip::new(id, data)));
        ids.push(id);
    }
    Ok(ids)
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
    /// `settings` and `edits` are what the page saved last time, or empty.
    pub fn open(settings: &[u8], edits: &[u8]) -> Result<Self> {
        let lib = Library::default();
        let ids = demo_crate(&lib)?;
        let mut warning = String::new();
        if !edits.is_empty() {
            match serde_json::from_slice::<Vec<Entry>>(edits) {
                Ok(rows) => {
                    let mut entries = lib.entries.write();
                    for row in rows {
                        if let Some(e) = entries.get_mut(&row.id) {
                            *e = Entry {
                                path: e.path.clone(),
                                meta: e.meta.clone(),
                                ..row
                            };
                        }
                    }
                }
                Err(e) => warning = format!("Could not read saved track edits. {e}"),
            }
        }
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
        let core = Core::new(lib, session, preferences, ids, vec![], warning);
        Ok(Self {
            speakers: Speakers::new(RATE, value.speakers),
            core,
            saved,
            edited: false,
            block: Vec::new(),
            audio: Vec::new(),
            device: 0,
            capture: None,
        })
    }

    fn session<T>(&self, f: impl FnOnce(&Session) -> T) -> Result<T> {
        Ok(f(self.core.mode.lock().session()?))
    }

    /// Commit queued changes. A check run records each committed event.
    fn pump(&mut self) {
        let mode = self.core.mode.lock();
        let Ok(s) = mode.session() else { return };
        s.pump();
        if let Some(c) = &mut self.capture {
            for e in s.live.lock().mix.pending() {
                if e.seq > c.seq {
                    c.seq = e.seq;
                    c.events.push(e);
                }
            }
        }
    }

    /// The desktop's `request` command, for the commands practice uses.
    pub fn request(&mut self, v: Value) -> Result<Value> {
        let cmd = v["cmd"].as_str().context("Missing command")?.to_owned();
        let core = &self.core;
        let result = selecta_desk::input::from(selecta_desk::input::source(&v), || {
            Ok::<_, anyhow::Error>(match cmd.as_str() {
                "snapshot" => self.snapshot(v["navigation"] == true),
                "library" => self.collection(),
                "control" => {
                    core.control(&Browser, field(&v, "change")?)?;
                    Value::Null
                }
                "phones" => {
                    core.phones(v)?;
                    Value::Null
                }
                "shown" => {
                    core.shown(
                        field(&v, "token")?,
                        field(&v, "board")?,
                        field(&v, "phones")?,
                    );
                    Value::Null
                }
                "deck_setting" => {
                    core.preferences
                        .change(field(&v, "setting")?, field(&v, "on")?);
                    Value::Null
                }
                "edit" => {
                    let (id, marks) = core.regrid(&v)?;
                    let mut entries = core.lib.entries.write();
                    edited(entries.get_mut(&id).context("Missing file")?, marks, &v);
                    Value::from(true)
                }
                "bank" => {
                    core.bank(
                        field(&v, "side")?,
                        field(&v, "bank")?,
                        field(&v, "page").unwrap_or(0),
                    )?;
                    Value::Null
                }
                "pad" => {
                    core.pad(
                        &Browser,
                        field(&v, "side")?,
                        field(&v, "slot")?,
                        Some((
                            field(&v, "id")?,
                            field(&v, "rev")?,
                            field(&v, "bank")?,
                            field(&v, "page").unwrap_or(0),
                        )),
                        field(&v, "down").unwrap_or(true),
                        field(&v, "shift").unwrap_or(false),
                    )?;
                    Value::Null
                }
                "midi_view" => {
                    core.pad_view(&v)?;
                    Value::Null
                }
                "speakers" => {
                    let value = field::<f32>(&v, "value")?;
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
                _ => bail!(LATER),
            })
        });
        if cmd == "edit" && result.is_ok() {
            self.edited = true;
        }
        self.pump();
        result
    }

    fn snapshot(&self, navigation: bool) -> Value {
        let core = &self.core;
        let (mut r, _) = core.view();
        r["pads"] = json!(*core.pads.lock());
        r["importing"] =
            json!({"active": false, "folder": false, "completed": 0, "total": 0, "cancel": false});
        r["generation"] = json!(0);
        r["recent"] = json!([]);
        core.settings(&mut r);
        let speakers = core.preferences.get().speakers;
        r["audio"] = json!({
            "detail": "Browser output · 48 kHz",
            "running": true,
            "error": "",
            "separate": false,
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
        json!({
            "songs": core.lib.list(),
            "demos": core.demo_ids,
            "practice": [],
            "links": [],
            "root": "",
            "qa": "",
            "generation": 0,
            "totals": {},
            "discovery": {"installed": false, "files": [], "personal": false},
        })
    }

    pub fn waveform(&self, id: Id) -> Result<Vec<u8>> {
        self.core.waveform(id)
    }
    pub fn part_window(&self, v: Value) -> Result<Vec<u8>> {
        self.core.part_window(serde_json::from_value(v)?)
    }
    pub fn motion(&self) -> Value {
        json!(self.core.motion())
    }

    /// Saved state for the page to keep: settings, then edited demo rows.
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
        None
    }

    /// Interleaved stereo for the speakers, 48 kHz.
    pub fn render(&mut self, frames: usize) -> &[f32] {
        self.pump();
        self.block.resize(frames, Output::default());
        self.audio.resize(frames * 2, 0.);
        let start = {
            let mode = self.core.mode.lock();
            match mode.session() {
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
        for (out, o) in self
            .audio
            .as_chunks_mut::<2>()
            .0
            .iter_mut()
            .zip(&self.block)
        {
            *out = self.speakers.output(o.master);
        }
        self.device += frames as u64;
        &self.audio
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

    /// The browser's crate is the desktop's crate: same rows, same IDs,
    /// and the samples a deck decodes from the generated files.
    #[test]
    fn browser_demo_crate_matches_the_generated_files() {
        let dir = std::env::temp_dir().join(format!("selecta-web-crate-{}", std::process::id()));
        demo::generate(&dir).unwrap();
        let native = Library::default();
        let native_ids = native.demos(&dir).unwrap();
        let web = Library::default();
        assert_eq!(demo_crate(&web).unwrap(), native_ids);
        for id in native_ids {
            let mut row = native.lookup(id).unwrap();
            row.path = row.path.file_name().unwrap().into();
            assert_eq!(json!(web.lookup(id).unwrap()), json!(row));
            let decoded = native.load(id).unwrap();
            let made = web.cached(id).unwrap();
            assert!(decoded.data == made.data && decoded.peaks == made.peaks);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
