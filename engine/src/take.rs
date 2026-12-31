//! Capture after rendering, on the sample clock. Only the worker touches disk.
use super::*;
pub mod automation;
mod clock;
pub mod excerpt;
mod export;
mod flac;
mod history;
mod live;
pub mod pack;
mod player;
mod recorder;
mod sparse;
mod stream;
use crate::mix::continuation::Pointer;
use anyhow::{Context, Result, anyhow, ensure};
pub use clock::{ClockWait, Playout, RoomClock};
use crossbeam_channel::Sender;
use flate2::{Compression, bufread::GzDecoder, write::GzEncoder};
pub use recorder::Recorder;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader, BufWriter, Read, Write},
    path::Path,
    sync::Arc,
};

/// From version 7 the writer joins level rows, writes nothing while nothing
/// plays, and leaves out screens that only show the decks playing on.
/// From version 8 Sync holds at any distance between two tempos.
/// Version 10 can have decks with a `match_gain`, which older apps ignore,
/// spreads slow wheel moves over their `glide` and fades a held record.
/// Version 11 compresses its logs, which older apps can't read.
const REPLAY_VERSION: u32 = COMPRESSED;
/// The first format with compressed logs.
pub const COMPRESSED: u32 = 11;
/// The most one WAV file holds, a little under 4 GiB.
const PIECE_FRAMES: u64 = (u32::MAX as u64 - 4096) / 8;
/// The longest a level row of sound lasts: 50 ms.
const ROW_FRAMES: u32 = 2400;
/// The longest a changing board goes without a screen: 250 ms.
pub const SCREEN_FRAMES: u64 = 12_000;
/// A master peak above this is sound (-100 dBFS).
const AUDIBLE: f32 = 1e-5;

#[derive(Debug, Copy, Clone, Serialize, Deserialize)]
pub struct Screen {
    pub at: u64,
    pub sampled: u64,
    pub board: Board,
    pub phones: Phones,
    pub levels: Levels,
}
#[derive(Default, Debug, Copy, Clone, Serialize, Deserialize)]
pub struct Row {
    pub at: u64,
    pub n: u32,
    pub seq: u64,
    pub pos: [f64; DECKS],
    pub play: [bool; DECKS],
    pub levels: Levels,
    pub phones: Phones,
}
impl Row {
    pub fn start(m: &Mixer, n: usize) -> Self {
        Self {
            at: m.frame,
            n: n as u32,
            seq: m.seq,
            pos: m.board.decks.map(|d| d.pos),
            play: m.board.decks.map(|d| d.playing),
            levels: Levels::default(),
            phones: m.phones,
        }
    }
    /// Nothing plays and every bus is exactly silent.
    pub fn idle(&self) -> bool {
        let l = &self.levels;
        !self.play.contains(&true)
            && l.channels() == [0.; DECKS]
            && l.pre_fader.is_none_or(|p| p == [0.; DECKS])
            && (l.master, l.phones, l.sampler) == (0., 0., 0.)
    }
    /// Take in the next row if this one can stand for both: any length of
    /// silence, or up to 50 ms of the same decks in the same state. False
    /// leaves both as they were.
    fn absorb(&mut self, next: &Self) -> bool {
        let Some(n) = self.n.checked_add(next.n) else {
            return false;
        };
        let audible = |r: &Self| r.levels.channels().map(|x| x > 0.);
        if next.at != self.at + u64::from(self.n)
            || (next.seq, next.play, next.phones) != (self.seq, self.play, self.phones)
            || audible(next) != audible(self)
        {
            return false;
        }
        // A playing deck moves on. After a loop wraps it is back near the start.
        let straight = (0..DECKS).all(|i| {
            let moved = next.pos[i] - self.pos[i];
            if self.play[i] {
                moved > 0.1 * f64::from(self.n)
            } else {
                moved == 0.
            }
        });
        let idle = self.idle();
        if !straight || idle != next.idle() || (!idle && n > ROW_FRAMES) {
            return false;
        }
        if idle {
            // Every peak is zero. What is left is where the meters settled.
            self.levels = next.levels;
        } else {
            self.levels.merge(next.levels);
        }
        self.n = n;
        true
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Info {
    pub version: u32,
    pub frames: u64,
    pub replay: bool,
    pub wav: bool,
    pub actor: Actor,
    /// Absolute start on the room timeline, including WAV-only captures.
    /// Older take files also deserialize. Their obsolete output field is ignored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub room_frame: Option<u64>,
    /// When the first frame was recorded, in Unix milliseconds. The folder is
    /// named when an automatic recording is armed, which can be hours before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started: Option<u64>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Passage {
    pub side: usize,
    pub id: Id,
    pub start: u64,
    pub end: u64,
    /// Sum elapsed musical time at the recorded deck tempo, including Sync.
    #[serde(default)]
    pub bars: f64,
}
impl Passage {
    fn extend(&mut self, board: &Board, frames: u32) {
        let bpm = board
            .tempo(self.side)
            .filter(|v| v.is_finite() && *v > 0.)
            .unwrap_or(120.);
        self.end += u64::from(frames);
        self.bars += f64::from(frames) * bpm / (240. * RATE as f64);
    }
}
#[derive(Serialize, Deserialize, Default)]
pub struct RoomNotes {
    #[serde(default)]
    pub origin: u64,
    pub people: Vec<Credit>,
    pub tracks: Vec<TrackLabel>,
    #[serde(default)]
    pub leaders: Vec<(u64, Option<Actor>)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub phrases: Vec<PhraseSnapshot>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct PhraseSnapshot {
    /// Time in the take. Marker and primary positions are source frames.
    pub at: u64,
    pub side: usize,
    pub id: Id,
    pub rev: u64,
    pub markers: Vec<phrases::PhraseMarker>,
    pub primary: Option<u64>,
}
impl RoomNotes {
    // Analysis can arrive after a load. Anchor only the first result for each
    // deck revision to its recorded load, leaving later edits at their own time.
    fn align_phrases(&mut self, events: &[Event]) {
        let mut first = HashMap::new();
        for (index, p) in self.phrases.iter().enumerate() {
            first.entry((p.side, p.id, p.rev)).or_insert(index);
        }
        for event in events {
            if first.is_empty() {
                break;
            }
            for (side, d) in event.board.decks.iter().enumerate() {
                if d.ready()
                    && let Some(index) = first.remove(&(side, d.id, d.rev))
                {
                    self.phrases[index].at = event.at;
                }
            }
        }
        self.phrases.sort_by_key(|p| p.at);
    }
}
#[derive(Serialize, Deserialize)]
pub struct Credit {
    pub role: Actor,
    pub name: String,
}
#[derive(Serialize, Deserialize)]
pub struct TrackLabel {
    pub id: Id,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub masked: bool,
    pub title: String,
    pub artist: String,
    pub key: String,
    pub frames: usize,
    pub cue: usize,
    pub drop: usize,
}
pub struct History {
    pub notes: Option<RoomNotes>,
    pub previews: HashMap<Id, Vec<[u8; 4]>>,
    pub info: Info,
    pub events: Vec<Event>,
    pub rows: Vec<Row>,
    pub screens: Vec<Screen>,
    pub entries: Vec<Passage>,
    pointers: Vec<Pointer>,
    voice: Vec<Spoken>,
}
#[derive(Clone, Copy, Serialize)]
pub struct Inspection {
    pub sound: Board,
    pub displayed: Option<Screen>,
    pub row: Row,
    pub last: Event,
}

#[derive(Serialize, Deserialize)]
struct Checkpoint {
    info: Info,
    bytes: [u64; 4],
    /// Absent on older takes. A zero length means no confirmed journal rows.
    #[serde(default)]
    phrase_bytes: Option<u64>,
    #[serde(default)]
    voice_bytes: u64,
    /// The level row still open at this point, not yet in the journal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tail: Option<Row>,
}

// Keep the wire protocol strict. Only old recordings may contain four strips,
// and their master, sampler and microphone occupied FX destinations 4 to 6.
fn expand_legacy_row(row: &mut serde_json::Value) -> Result<()> {
    use serde_json::{Value, json};
    for (path, fill) in [
        ("/pos", json!(0)),
        ("/play", json!(false)),
        ("/phones/cue", json!(false)),
        ("/levels/pre_fader", json!(0)),
        ("/levels/pre_rms", json!(0)),
        ("/Initial", json!([])),
        ("/At/heads", Value::Null),
    ] {
        if let Some(a) = row.pointer_mut(path).and_then(Value::as_array_mut)
            && a.len() == 4
        {
            a.resize(DECKS, fill);
        }
    }
    if let Some(decks) = row
        .pointer_mut("/board/decks")
        .and_then(Value::as_array_mut)
        && decks.len() == 4
    {
        for deck in &Board::default().decks[4..] {
            decks.push(serde_json::to_value(deck)?);
        }
    }
    if let Some(target) = row.pointer_mut("/board/beat_fx/target")
        && let Some(old @ 4..=6) = target.as_u64()
    {
        *target = json!(old + (DECKS - 4) as u64);
    }
    if row.pointer("/change/op").and_then(Value::as_str) == Some("beat_target")
        && let Some(target) = row.pointer_mut("/change/value")
        && let Some(old) = target.as_f64()
        && (4.0..=6.0).contains(&old)
    {
        *target = json!(old + (DECKS - 4) as f64);
    }
    Ok(())
}

type KeepReading<'a> = Option<&'a (dyn Fn() -> bool + Sync)>;

/// A log being written: rows of JSON, compressed as they come.
type Log = BufWriter<GzEncoder<File>>;
fn create_log(path: &Path) -> std::io::Result<Log> {
    let file = GzEncoder::new(File::create(path)?, Compression::default());
    Ok(BufWriter::with_capacity(128 << 10, file))
}
fn end_log(log: Log) -> std::io::Result<File> {
    log.into_inner().map_err(|e| e.into_error())?.finish()
}
fn packed_name(name: &str) -> String {
    format!("{name}.gz")
}
/// Up to a recovery checkpoint the stream is whole, but it has no end.
struct Committed<R>(R);
impl<R: Read> Read for Committed<R> {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        match self.0.read(out) {
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => Ok(0),
            other => other,
        }
    }
}
/// A log of a recording, as text. Older versions wrote it uncompressed.
/// `bytes` counts what is in the file.
pub fn open_log(root: &Path, name: &str, bytes: u64) -> std::io::Result<Box<dyn Read>> {
    match File::open(root.join(name)) {
        Ok(file) => return Ok(Box::new(file.take(bytes))),
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        Err(_) => {}
    }
    // Packing removes the text only once this one is in place, so look second.
    let file = BufReader::new(File::open(root.join(packed_name(name)))?);
    Ok(if bytes == u64::MAX {
        Box::new(GzDecoder::new(file))
    } else {
        Box::new(Committed(GzDecoder::new(file.take(bytes))))
    })
}
fn has_log(root: &Path, name: &str) -> bool {
    root.join(name).is_file() || root.join(packed_name(name)).is_file()
}

fn lines<T: DeserializeOwned + Send>(
    root: &Path,
    name: &str,
    bytes: u64,
    version: u32,
) -> Result<Vec<T>> {
    lines_into(root, name, bytes, version, Vec::push, None)
}
/// `add` may join a row to the one before it, so that a long take from an
/// older version never has to fit in memory row by row.
fn lines_into<T: DeserializeOwned + Send>(
    root: &Path,
    name: &str,
    bytes: u64,
    version: u32,
    add: fn(&mut Vec<T>, T),
    keep: KeepReading<'_>,
) -> Result<Vec<T>> {
    const PART: u64 = 1 << 20;
    let mut input = BufReader::with_capacity(128 << 10, open_log(root, name, bytes)?);
    // Whole rows, about a megabyte at a time. Empty at the end.
    let mut part = || -> Result<Vec<u8>> {
        // The listener may already have closed a multi-gigabyte set.
        ensure!(keep.is_none_or(|live| live()), "Recording closed");
        let mut text = Vec::with_capacity(PART as usize + (16 << 10));
        input.by_ref().take(PART).read_to_end(&mut text)?;
        input.read_until(b'\n', &mut text)?;
        Ok(text)
    };
    let parse = |text: &[u8]| -> Result<Vec<T>> {
        let mut rows = Vec::new();
        for line in text.trim_ascii_end().split(|b| *b == b'\n') {
            let row = if version >= 6 {
                serde_json::from_slice(line)?
            } else {
                let mut row = serde_json::from_slice(line)?;
                expand_legacy_row(&mut row)?;
                serde_json::from_value(row)?
            };
            add(&mut rows, row);
        }
        Ok(rows)
    };
    let first = part()?;
    if first.is_empty() {
        return Ok(Vec::new());
    }
    if (first.len() as u64) < PART {
        return parse(&first);
    }
    let workers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(if keep.is_some() { 2 } else { 5 });
    std::thread::scope(|scope| {
        let (send, parts) = crossbeam_channel::bounded::<(usize, Vec<u8>)>(workers);
        let readers: Vec<_> = (0..workers)
            .map(|_| {
                let parts = parts.clone();
                scope.spawn(move || {
                    let rows = parts.iter().map(|(i, text)| Ok((i, parse(&text)?)));
                    rows.collect::<Result<Vec<_>>>()
                })
            })
            .collect();
        drop(parts);
        let mut text = first;
        let mut count = 0;
        // Without a reader left, one of them has the error.
        while !text.is_empty() && send.send((count, text)).is_ok() {
            count += 1;
            text = part()?;
        }
        drop(send);
        let mut done = Vec::with_capacity(count);
        for reader in readers {
            done.extend(
                reader
                    .join()
                    .map_err(|_| anyhow!("Replay reader failed"))??,
            );
        }
        done.sort_unstable_by_key(|(i, _)| *i);
        let mut rows = Vec::new();
        for (_, part) in done {
            if rows.is_empty() {
                rows = part;
            } else {
                part.into_iter().for_each(|row| add(&mut rows, row));
            }
        }
        Ok(rows)
    })
}
/// How many events apply to this row. After a dropout two events can share
/// a sequence number, so their time decides. In older takes only the number
/// is certain.
fn before(version: u32, events: &[Event], row: &Row) -> usize {
    events.partition_point(|e| {
        if version >= 7 {
            e.at <= row.at
        } else {
            e.seq <= row.seq
        }
    })
}

/// Local-only listen request from the cue editor. A preview belongs to
/// one file or deck load and one click. It is never a transport event.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct CuePreview {
    pub side: usize,
    pub id: Id,
    pub rev: u64,
    pub at: u32,
    #[serde(default)]
    pub from_cursor: bool,
    pub bpm: f64,
    pub token: u64,
    pub separate: bool,
}

#[derive(Clone, Copy)]
enum ListenSource {
    Sample,
    Cue(CuePreview),
    LibraryCue(CuePreview),
    File { ticket: u64, offset: u32 },
}

pub struct Audition {
    kind: ListenSource,
    source: Arc<Clip>,
    cut: SampleCut,
    at: u32,
    headphones: bool,
    stopped: bool,
}

/// Post-master PCM. The mixer never waits for software consuming the output.
/// A stalled consumer drops its own 10 ms packet without delaying any sink.
pub struct MasterSend {
    tx: Sender<[Stereo; BLOCK]>,
    missed: Arc<std::sync::atomic::AtomicU64>,
    samples: [Stereo; BLOCK],
    used: usize,
}

#[derive(Default)]
pub struct Live {
    /// Local device copy after monitor EQ, independent of Stage's master tap.
    pub monitor_spectrum: crate::spectrum::Tap,
    pub spectrum: crate::spectrum::Tap,
    pub master_send: Option<MasterSend>,
    /// In a room: this DJ's mic, sent while the room has them on air.
    pub mic_send: Option<MicSend>,
    /// Separate queue so a slow stream cannot starve OBS or delay playback.
    pub stream_send: Option<Box<MasterSend>>,
    /// Local editor preview sits after the recorder. A headphone preview
    /// never follows the master when the device disappears.
    pub audition: Option<Audition>,
    pub clip: excerpt::ClipPlayer,
    pub drop_preview: Option<Box<DropPreview>>,
    pub pending_drop: Option<u64>,
    pub drop_token: u64,
    /// Independent read-and-reset peak meter for a second display.
    pub monitor_levels: Levels,
    /// The last rendered block, independent of the desk's peak resets.
    pub stage_levels: Levels,
    pub mix: Mixer,
    pub schedule: automation::MixSchedule,
    pub clock: Option<RoomClock>,
    pub recorder: Option<Recorder>,
    /// Prepared off the audio thread. No silence is written before playback.
    pub armed: Option<Recorder>,
    /// The last block had sound on the master.
    loud: bool,
    /// One count per actual transport start, once exposed on a non-muted bus.
    /// The consumer writes only to the local collection, off the audio thread.
    pub on_air: Option<Sender<Id>>,
    credited: [Option<(Id, u64, u32)>; DECKS],
    ramp: clock::Ramp,
    over: clock::Over,
    /// In a room: the frame from which this mix is the room's, sample for
    /// sample. None while a late join still plays its settled copy.
    pub exact: Option<u64>,
}

/// An independent, offline renderer. It has no handle to a room, MIDI sender or live mixer.
pub struct Player {
    pub set_range: Option<std::ops::Range<u64>>,
    pub clip: excerpt::ClipPlayer,
    /// Keep the local cue level when opening a recording.
    pub preview_phones: f32,
    pub spectrum: crate::spectrum::Tap,
    master: Option<stream::Stream>,
    output_interrupted: bool,
    pub history: Arc<History>,
    pub playing: bool,
    pub cursor: u64,
    /// Distinguish a jump from continuous playback, even at the same frame.
    pub seeks: u64,
    clips: HashMap<Id, Arc<Clip>>,
    mix: Mixer,
    next: usize,
    mark: usize,
}

#[test]
fn parallel_log_preserves_order_and_checkpoint_boundary() {
    let root = std::env::temp_dir().join(format!("selecta-log-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir(&root).unwrap();
    let mut text = String::new();
    for i in 0..600_000 {
        text.push_str(&format!("{i}\r\n"));
    }
    let limit = text.len() as u64;
    fs::write(root.join("old.jsonl"), text.clone() + "broken").unwrap();
    let mut log = create_log(&root.join("new.jsonl.gz")).unwrap();
    log.write_all(text.as_bytes()).unwrap();
    log.flush().unwrap();
    let packed = fs::metadata(root.join("new.jsonl.gz")).unwrap().len();
    log.write_all(b"broken").unwrap();
    end_log(log).unwrap();
    for (name, limit) in [("old.jsonl", limit), ("new.jsonl", packed)] {
        let values = lines::<usize>(&root, name, limit, 6).unwrap();
        assert!(values.into_iter().eq(0..600_000), "{name}");
        assert!(lines::<usize>(&root, name, u64::MAX, 6).is_err());
    }
    // A finished log that lost its end is damaged, not shorter.
    let whole = fs::read(root.join("new.jsonl.gz")).unwrap();
    fs::write(root.join("new.jsonl.gz"), &whole[..packed as usize]).unwrap();
    assert!(lines::<usize>(&root, "new.jsonl", u64::MAX, 6).is_err());
    fs::remove_dir_all(root).unwrap();
}
