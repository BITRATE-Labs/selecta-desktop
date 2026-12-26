//! Capture after rendering, on the sample clock. Only the worker touches disk.
use super::*;
mod clock;
pub mod excerpt;
mod sparse;
use crate::mix::continuation::Pointer;
use anyhow::{Context, Result, anyhow, ensure};
pub use clock::{ClockWait, Playout, RoomClock};
use crossbeam_channel::Sender;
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
const REPLAY_VERSION: u32 = 7;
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
#[derive(Debug, Copy, Clone, Serialize, Deserialize)]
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

fn lines<T: DeserializeOwned + Send>(file: &Path, bytes: u64, version: u32) -> Result<Vec<T>> {
    lines_into(file, bytes, version, Vec::push)
}
/// `add` may join a row to the one before it, so that a long take from an
/// older version never has to fit in memory row by row.
fn lines_into<T: DeserializeOwned + Send>(
    file: &Path,
    bytes: u64,
    version: u32,
    add: fn(&mut Vec<T>, T),
) -> Result<Vec<T>> {
    use std::io::{Seek, SeekFrom};
    let len = File::open(file)?.metadata()?.len().min(bytes);
    let workers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(6)
        .min(len.div_ceil(2 << 20) as usize)
        .max(1);
    // Each reader owns rows whose first byte falls in its partition. Finish
    // the last row across a split, but never read past a recovery checkpoint.
    let read = |i: usize| -> Result<Vec<T>> {
        let start = len * i as u64 / workers as u64;
        let end = len * (i + 1) as u64 / workers as u64;
        let offset = start.saturating_sub(1);
        let mut input = File::open(file)?;
        input.seek(SeekFrom::Start(offset))?;
        let mut reader = BufReader::with_capacity(128 << 10, input.take(len - offset));
        let mut pos = offset;
        if start > 0 {
            pos += reader.skip_until(b'\n')? as u64;
        }
        let mut rows = Vec::new();
        let mut line = String::new();
        while pos < end {
            line.clear();
            let count = reader.read_line(&mut line)?;
            ensure!(count > 0, "Recording changed during replay load");
            pos += count as u64;
            let row = if version >= 6 {
                serde_json::from_str(&line)?
            } else {
                let mut row = serde_json::from_str(&line)?;
                expand_legacy_row(&mut row)?;
                serde_json::from_value(row)?
            };
            add(&mut rows, row);
        }
        Ok(rows)
    };
    if workers == 1 {
        return read(0);
    }
    std::thread::scope(|scope| {
        let parts: Vec<_> = (1..workers).map(|i| scope.spawn(move || read(i))).collect();
        let mut rows = read(0)?;
        for part in parts {
            for row in part.join().map_err(|_| anyhow!("Replay reader failed"))?? {
                add(&mut rows, row);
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
impl History {
    pub fn sample_cuts(&self) -> impl Iterator<Item = SampleCut> + '_ {
        self.events
            .iter()
            .flat_map(|e| e.board.sampler.cuts.iter().flatten().copied())
    }
    pub fn open(root: &Path) -> Result<Self> {
        let (info, limits, phrase_bytes, tail): (Info, _, _, _) =
            if root.join("take.json").is_file() {
                (
                    serde_json::from_slice(&fs::read(root.join("take.json"))?)?,
                    [u64::MAX; 4],
                    None,
                    None,
                )
            } else {
                let checkpoint: Checkpoint =
                    serde_json::from_slice(&fs::read(root.join("checkpoint.json"))?)?;
                (
                    checkpoint.info,
                    checkpoint.bytes,
                    checkpoint.phrase_bytes,
                    checkpoint.tail,
                )
            };
        ensure!(
            info.replay && matches!(info.version, 2..=REPLAY_VERSION),
            "No compatible replay"
        );
        let mut events: Vec<Event> = lines(&root.join("moves.jsonl"), limits[0], info.version)?;
        let joined = info.version >= 7;
        let mut rows: Vec<Row> = lines_into(
            &root.join("levels.jsonl"),
            limits[1],
            info.version,
            // Older versions wrote a row for every block, silent or not.
            if joined {
                Vec::push
            } else {
                |rows: &mut Vec<Row>, row| {
                    if !rows.last_mut().is_some_and(|last| last.absorb(&row)) {
                        rows.push(row)
                    }
                }
            },
        )?;
        rows.extend(tail);
        let mut screens: Vec<Screen> = lines(&root.join("display.jsonl"), limits[2], info.version)?;
        // Past the last checkpoint, or past a silent end that was left out.
        let trimmed = joined || limits[0] != u64::MAX;
        if trimmed {
            events.retain(|e| e.at <= info.frames);
            screens.retain(|s| s.at <= info.frames);
            rows.truncate(rows.partition_point(|r| r.at < info.frames));
            if let Some(last) = rows.last_mut() {
                last.n = last
                    .n
                    .min((info.frames - last.at).min(u32::MAX.into()) as u32);
            }
        }
        ensure!(
            !events.is_empty() && !rows.is_empty() && events[0].at == 0 && rows[0].at == 0,
            "Empty take"
        );
        ensure!(
            events.windows(2).all(|w| w[1].at >= w[0].at
                && (w[1].seq > w[0].seq
                    || (joined && w[1].change.op == Op::Resume && w[1].seq == w[0].seq))),
            "Event order"
        );
        ensure!(
            events.iter().all(|e| e.change.side < DECKS
                && e.board.sampler.valid()
                && e.board.output.valid()
                && e.board.tempo_master.is_none_or(|i| i < DECKS)
                && e.change.destination.is_none_or(|i| i < DECKS)
                && e.board.beat_fx.valid()
                && e.board.decks.iter().all(|d| d.leader < DECKS
                    && parts::valid(d.parts)
                    && d.detail.is_none_or(|s| s.valid(d.length)))
                && e.at <= info.frames),
            "Invalid event outside the take"
        );
        ensure!(
            screens.windows(2).all(|w| w[1].at >= w[0].at),
            "Screen order"
        );
        let pointer_file = root.join("readers.jsonl");
        let pointers: Vec<Pointer> = if pointer_file.is_file() {
            let mut saved: Vec<Pointer> = lines(&pointer_file, limits[3], info.version)?;
            if trimmed {
                saved.retain(|p| p.at() <= info.frames);
            }
            saved
        } else {
            vec![]
        };
        let mut previous = 0;
        for (i, p) in pointers.iter().enumerate() {
            ensure!(
                (previous..=info.frames).contains(&p.at()),
                "Invalid timing address"
            );
            p.validate(i)?;
            previous = p.at();
        }
        let mut entries = vec![];
        let mut prev: [Option<Passage>; DECKS] = std::array::from_fn(|_| None);
        let mut pos = 0;
        for row in &rows {
            ensure!(
                row.at == pos && row.n > 0,
                "Gap in captured levels at {pos}"
            );
            let e = before(info.version, &events, row)
                .checked_sub(1)
                .map(|i| &events[i])
                .filter(|e| e.seq == row.seq)
                .context("Missing event")?;
            for (i, last) in prev.iter_mut().enumerate() {
                let id = e.board.decks[i].id;
                let audible = row.levels.channels()[i] > 0. && e.board.master > 0.;
                if last.as_ref().is_some_and(|p| p.id != id || !audible) {
                    entries.push(last.take().unwrap())
                }
                if audible {
                    let p = last.get_or_insert(Passage {
                        side: i,
                        id,
                        start: row.at,
                        end: row.at,
                    });
                    p.end = row.at + row.n as u64;
                }
            }
            pos += row.n as u64;
        }
        ensure!(pos == info.frames, "Incomplete levels");
        entries.extend(prev.into_iter().flatten());
        entries.sort_by_key(|p| p.start);
        let read_extra = |name: &str| fs::read(root.join(name)).ok();
        let mut notes =
            read_extra("room.json").and_then(|b| serde_json::from_slice::<RoomNotes>(&b).ok());
        if let Some(bytes) = phrase_bytes {
            // A crash during close can leave a newer room.json. Only expose
            // the journal prefix committed alongside the rest of this replay.
            let mut phrases: Vec<PhraseSnapshot> = if bytes > 0 {
                lines(&root.join("phrases.jsonl"), bytes, info.version).unwrap_or_default()
            } else {
                Vec::new()
            };
            phrases.retain(|p| p.at <= info.frames && p.side < DECKS);
            if !phrases.is_empty() || notes.is_some() {
                notes.get_or_insert_default().phrases = phrases;
            }
        }
        if let Some(notes) = &mut notes {
            notes.align_phrases(&events);
        }
        let previews = read_extra("overviews.json")
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Ok(Self {
            notes,
            previews,
            info,
            events,
            rows,
            screens,
            entries,
            pointers,
        })
    }
    pub fn inspect(&self, t: u64) -> Inspection {
        let t = t.min(self.info.frames - 1);
        let row = self.rows[self.rows.partition_point(|r| r.at <= t) - 1];
        let last = self.events[before(self.info.version, &self.events, &row) - 1];
        let mut sound = last.board;
        sound.advance(row.at.saturating_sub(last.at));
        for i in 0..DECKS {
            sound.decks[i].pos = row.pos[i];
            sound.decks[i].playing = row.play[i];
            if !row.play[i] {
                sound.decks[i].holding = false
            }
        }
        sound.advance(t - row.at);
        let displayed = self
            .screens
            .partition_point(|s| s.at <= t)
            .checked_sub(1)
            .map(|p| self.screens[p]);
        Inspection {
            sound,
            displayed,
            row,
            last,
        }
    }
    pub fn export(&self, path: &Path) -> Result<()> {
        let mut f = BufWriter::new(File::create(path)?);
        write!(f, "frame_48000,seconds,frames,change_id")?;
        for name in NAMES {
            write!(
                f,
                ",Deck{name}_SHA256,Deck{name}_position,Deck{name}_play,Deck{name}_low,Deck{name}_mid,Deck{name}_high,Deck{name}_fader,Deck{name}_trim,Deck{name}_assign,Deck{name}_color"
            )?;
        }
        for (columns, field) in [
            ("color_fx,cross,master_gain", "peak_post"),
            ("master_peak,visible_frame", "on_air"),
            (
                "beat_fx,beat_target,beat_enabled,beat_length,beat_depth,sampler_level,sampler_mask,sampler_peak_post",
                "parts",
            ),
            ("fx_parts", "part_eq"),
        ] {
            write!(f, ",{columns}")?;
            for name in NAMES {
                write!(f, ",Deck{name}_{field}")?;
            }
        }
        writeln!(
            f,
            ",tempo_master,limiter_reduction_db,compressor_reduction_db,limiter_ceiling_dbfs,master_low_db,master_mid_db,master_high_db,compressor_enabled,threshold_db,ratio,attack_ms,release_ms,makeup_db,recovery_ms"
        )?;
        for r in &self.rows {
            let view = self.inspect(r.at);
            let b = view.sound;
            write!(f, "{},{:.8},{},{}", r.at, r.at as f64 / HZ, r.n, r.seq)?;
            for d in b.decks {
                write!(
                    f,
                    ",{},{:.3},{},{},{},{},{},{},{},{}",
                    d.id,
                    d.pos,
                    d.playing,
                    d.low,
                    d.mid,
                    d.high,
                    d.fader,
                    d.trim,
                    d.assign,
                    d.color
                )?;
            }
            write!(f, ",{},{},{}", b.fx.name(), b.cross, b.master)?;
            for peak in r.levels.channels() {
                write!(f, ",{peak}")?;
            }
            write!(
                f,
                ",{},{}",
                r.levels.master,
                view.displayed
                    .map_or_else(String::new, |s| s.at.to_string())
            )?;
            for peak in r.levels.channels() {
                write!(f, ",{}", b.master > 0. && peak > 0.)?;
            }
            let fx = b.beat_fx;
            write!(
                f,
                ",{},{},{},{},{},{},{},{}",
                fx.name(),
                fx.destination(),
                fx.on,
                fx.beats(),
                fx.depth,
                b.sampler.level,
                b.sampler.mask,
                r.levels.sampler
            )?;
            for d in b.decks {
                write!(f, ",{}", d.parts)?;
            }
            write!(f, ",{}", fx.parts)?;
            for d in b.decks {
                write!(f, ",{}", d.part_eq)?;
            }
            let m = b.output;
            writeln!(
                f,
                ",{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
                b.tempo_master.map_or("", |i| NAMES[i]),
                r.levels.limiting,
                r.levels.compression,
                if m.legacy { 0. } else { m.ceiling },
                m.eq.low,
                m.eq.mid,
                m.eq.high,
                m.compressor,
                m.threshold,
                m.ratio,
                m.attack_ms,
                m.release_ms,
                m.makeup,
                m.recovery_ms
            )?;
        }
        f.flush()?;
        if let Some(notes) = &self.notes {
            fs::write(
                path.with_extension("room.json"),
                serde_json::to_vec_pretty(notes)?,
            )?;
        }
        let mut moves = BufWriter::new(File::create(path.with_extension("actions.csv"))?);
        writeln!(
            moves,
            "frame_48000,seconds,change_id,who,side,control,value,SHA256,edit_revision,cue,drop,bpm,grid,quantized,color_fx,color,beat_fx,beat_target,beat_enabled,beat_length,beat_depth,sampler_level,sampler_mask,semitones,key_pad,fx_pad,touch,reverse,slip,parts,fx_parts,part_eq,paired_side,paired_SHA256,paired_revision,paired_parts,sample_SHA256,sample_in,sample_out,tempo_master,bar_offset,phrase_offset,input"
        )?;
        for e in &self.events {
            let c = e.change;
            let d = e.board.decks[c.side];
            let fx = e.board.beat_fx;
            write!(
                moves,
                "{},{:.8},{},{:?},{},{:?},{},{},{},{},{},{},{},{},{},{}",
                e.at,
                e.at as f64 / HZ,
                e.seq,
                e.who,
                NAMES[c.side],
                c.op,
                c.value,
                d.id,
                d.rev,
                d.marks.cue,
                d.marks.drop,
                d.marks.bpm,
                d.marks.grid,
                c.next_beat,
                e.board.fx.name(),
                d.color
            )?;
            writeln!(
                moves,
                ",{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
                fx.name(),
                fx.destination(),
                fx.on,
                fx.beats(),
                fx.depth,
                e.board.sampler.level,
                e.board.sampler.mask,
                d.semitones(),
                d.key_pad,
                d.pad_fx,
                d.jog.touch,
                d.jog.reverse,
                d.jog.slip,
                d.parts,
                fx.parts,
                d.part_eq,
                c.partner.map_or("", |_| NAMES[c.partner_side()]),
                c.partner
                    .map_or_else(String::new, |_| e.board.decks[c.partner_side()]
                        .id
                        .to_string()),
                c.partner
                    .map_or_else(String::new, |_| e.board.decks[c.partner_side()]
                        .rev
                        .to_string()),
                c.partner
                    .map_or_else(String::new, |_| e.board.decks[c.partner_side()]
                        .parts
                        .to_string()),
                c.cut.map_or_else(String::new, |cut| cut.source.to_string()),
                c.cut.map_or_else(String::new, |cut| cut.start.to_string()),
                c.cut.map_or_else(String::new, |cut| cut.end.to_string()),
                e.board.tempo_master.map_or("", |i| NAMES[i]),
                d.marks.bar_offset,
                d.marks.phrase_offset,
                c.input.label()
            )?;
        }
        moves.flush()?;
        let mut entries = BufWriter::new(File::create(path.with_extension("entries.csv"))?);
        writeln!(
            entries,
            "deck,SHA256,first_frame,end_exclusive,seconds,recorder"
        )?;
        for p in &self.entries {
            writeln!(
                entries,
                "{},{},{},{},{:.9},{:?}",
                NAMES[p.side],
                p.id,
                p.start,
                p.end,
                (p.end - p.start) as f64 / HZ,
                self.info.actor
            )?;
        }
        entries.flush()?;
        Ok(())
    }
}

mod recorder;
pub use recorder::Recorder;

/// Local-only listen request from the cue editor. A preview belongs to
/// one deck load and one click. It is never a transport event.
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
    File { ticket: u64, offset: u32 },
    Excerpt { ticket: u64, offset: u32 },
}

pub struct Audition {
    kind: ListenSource,
    source: Arc<Clip>,
    cut: SampleCut,
    at: u32,
    headphones: bool,
    stopped: bool,
}
impl Audition {
    pub fn new(source: Arc<Clip>, cut: SampleCut, headphones: bool) -> Result<Self> {
        cut.check(&source)?;
        Ok(Self {
            kind: ListenSource::Sample,
            source,
            cut,
            at: cut.start,
            headphones,
            stopped: false,
        })
    }
    pub fn position(&self) -> Option<u32> {
        if self.stopped || self.at >= self.cut.end {
            return None;
        }
        Some(match self.kind {
            ListenSource::File { offset, .. } | ListenSource::Excerpt { offset, .. } => {
                self.at + offset
            }
            _ => self.at,
        })
    }
    pub fn excerpt(audio: &FileExcerpt, ticket: u64, headphones: bool) -> Result<Self> {
        let mut preview = Self::file(audio.clip.clone(), ticket, 0, headphones)?;
        preview.kind = ListenSource::File {
            ticket,
            offset: audio.start(),
        };
        Ok(preview)
    }
    /// A bounded audition of a checked local edit, independent of any deck.
    pub fn file(source: Arc<Clip>, ticket: u64, start: u32, headphones: bool) -> Result<Self> {
        ensure!(ticket != 0, "Select the local recording again");
        let length =
            u32::try_from(source.data.len()).context("Recording is too long to preview")?;
        ensure!(start < length, "Choose a point inside this recording");
        let cut = SampleCut {
            source: source.id,
            start,
            end: start.saturating_add(FileExcerpt::LIMIT).min(length),
        };
        let mut preview = Self::new(source, cut, headphones)?;
        preview.kind = ListenSource::File { ticket, offset: 0 };
        Ok(preview)
    }
    pub fn file_ticket(&self) -> Option<u64> {
        if let ListenSource::File { ticket, .. } = self.kind {
            Some(ticket)
        } else {
            None
        }
    }
    pub fn is_sample(&self) -> bool {
        matches!(self.kind, ListenSource::Sample)
    }
    fn cue(&self) -> Option<CuePreview> {
        if let ListenSource::Cue(cue) = self.kind {
            Some(cue)
        } else {
            None
        }
    }
    pub fn cue_token(&self) -> Option<u64> {
        self.position()?;
        Some(self.cue()?.token)
    }
    fn listen(&mut self, out: &mut [Output], allow_stereo: bool, phones: f32, master: f32) {
        if !self.headphones && !allow_stereo {
            self.stopped = true;
        }
        if self.position().is_none() {
            return;
        }
        let gain = if self.headphones { phones } else { master };
        let frames = &self.source.data[self.at as usize..self.cut.end as usize];
        for (dst, src) in out.iter_mut().zip(frames) {
            let stereo = if self.headphones {
                &mut dst.phones
            } else {
                &mut dst.master
            };
            // Fade editor previews, preserving the exact edge of a sample cut.
            let edge = if !self.is_sample() {
                (self.at - self.cut.start)
                    .min(self.cut.end - 1 - self.at)
                    .min(192) as f32
                    / 192.
            } else {
                1.
            };
            for (x, y) in stereo.iter_mut().zip(src) {
                *x = (*x + *y * gain * 0.65 * edge).clamp(-1., 1.);
            }
            self.at += 1;
        }
    }
}

/// Post-master PCM. The mixer never waits for software consuming the output.
/// A stalled consumer drops its own 10 ms packet without delaying any sink.
pub struct MasterSend {
    tx: Sender<[Stereo; BLOCK]>,
    missed: Arc<std::sync::atomic::AtomicU64>,
    samples: [Stereo; BLOCK],
    used: usize,
}
impl MasterSend {
    pub fn new(tx: Sender<[Stereo; BLOCK]>, missed: Arc<std::sync::atomic::AtomicU64>) -> Self {
        Self {
            tx,
            missed,
            samples: [[0.; 2]; BLOCK],
            used: 0,
        }
    }
    fn write(&mut self, out: &[Output]) {
        for frame in out {
            self.samples[self.used] = frame.master;
            self.used += 1;
            if self.used == BLOCK {
                if self.tx.try_send(self.samples).is_err() {
                    self.missed
                        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
                self.used = 0;
            }
        }
    }
}

#[derive(Default)]
pub struct Live {
    /// Local device copy after monitor EQ, independent of Stage's master tap.
    pub monitor_spectrum: crate::spectrum::Tap,
    pub spectrum: crate::spectrum::Tap,
    pub master_send: Option<MasterSend>,
    /// Local editor preview sits after the recorder. A headphone preview
    /// never follows the master when the device disappears.
    pub audition: Option<Audition>,
    pub drop_preview: Option<Box<DropPreview>>,
    pub pending_drop: Option<u64>,
    pub drop_token: u64,
    /// Independent read-and-reset peak meter for a second display.
    pub monitor_levels: Levels,
    pub mix: Mixer,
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
impl Live {
    /// Whether this block can be heard on the master: a deck with its channel
    /// open, a sample pad, or a mic or line that was heard in the last block.
    fn reaches_master(&self) -> bool {
        let b = &self.mix.board;
        let deck = |i: usize| {
            let d = &b.decks[i];
            (d.playing || d.sounding()) && d.trim > 0. && b.channel_gain(i) > 0.
        };
        self.loud
            || b.master > 0.
                && ((0..DECKS).any(deck) || b.sampler.mask != 0 && b.sampler.level > 0.)
    }
    pub fn idle_for_preview(&self) -> bool {
        // A recording may stay open: a preview is added after it.
        self.clock.is_none()
            && self.mix.board.sampler.mask == 0
            && !self
                .mix
                .board
                .decks
                .iter()
                .any(|d| d.playing || d.sounding())
    }
    pub fn listen_to_cue(&mut self, p: CuePreview) -> Result<()> {
        ensure!(
            self.clock.is_none(),
            "Preview auto cues in offline practice"
        );
        ensure!(
            p.side < DECKS && p.token != 0 && (30.0..=360.).contains(&p.bpm),
            "Choose a valid cue"
        );
        let d = &self.mix.board.decks[p.side];
        ensure!(
            d.ready() && d.rev == p.rev && d.id == p.id && (p.at as usize) < d.length,
            "The deck changed. Choose the cue again"
        );
        ensure!(
            p.separate || self.idle_for_preview(),
            "Separate headphones are needed during a mix"
        );
        let clip = self.mix.clips[p.side]
            .as_ref()
            .filter(|c| c.id == p.id && c.data.len() == d.length)
            .context("Wait for the local track to load")?
            .clone();
        // Cursor playback reads the loaded clip directly. It has no pre-roll
        // or sampler duration limit and cannot change the deck transport.
        if p.from_cursor {
            self.audition = Some(Audition {
                kind: ListenSource::Cue(p),
                source: clip,
                cut: SampleCut {
                    source: p.id,
                    start: p.at,
                    end: u32::try_from(d.length).context("Track is too long to preview")?,
                },
                at: p.at,
                headphones: p.separate,
                stopped: false,
            });
            return Ok(());
        }
        // One bar before, three after. Include an audible bar even when
        // bass enters eight beats after the selected phrase.
        let bar = (beat(p.bpm) * 4.).round() as u32;
        let cut = SampleCut {
            source: p.id,
            start: p.at.saturating_sub(bar),
            end: p
                .at
                .saturating_add(bar * 3)
                .min(u32::try_from(d.length).unwrap_or(u32::MAX)),
        };
        let mut a = Audition::new(clip, cut, p.separate)?;
        a.kind = ListenSource::Cue(p);
        self.audition = Some(a);
        Ok(())
    }
    pub fn stop_cue_preview(&mut self, token: u64) -> Option<u32> {
        if self.audition.as_ref()?.cue()?.token != token {
            return None;
        }
        self.audition.take()?.position()
    }
    /// Commit controls due at a render boundary, including a stop at the
    /// exclusive end of a finite take. This never advances the sample clock.
    pub fn at_boundary(&mut self) {
        while let Some(mut e) = self.mix.due() {
            if let Some(r) = &mut self.recorder {
                e.at = self.mix.frame;
                e.board = self.mix.board;
                r.event(e);
            }
        }
    }
    pub fn render(&mut self, out: &mut [Output]) {
        self.render_local(out, LineFeed::default())
    }
    pub fn render_local(&mut self, mut out: &mut [Output], mut input: LineFeed<'_>) {
        if let Some(clock) = &mut self.clock
            && !clock.can_render(self.mix.frame, out.len())
        {
            clock.note_wait(&self.mix, out.len(), self.recorder.is_some());
            out.fill(Output::default());
            self.ramp.apply(out, true);
            self.spectrum.write(out);
            if let Some(send) = &mut self.master_send {
                send.write(out);
            }
            if let Some(r) = &mut self.recorder {
                r.hold(out.len())
            }
            return;
        }
        while !out.is_empty() {
            self.at_boundary();
            if self.armed.is_some()
                && self.recorder.is_none()
                && self.reaches_master()
                && let Some(mut rec) = self.armed.take()
            {
                rec.attach(&self.mix);
                self.recorder = Some(rec);
            }
            let n = self.mix.slice_len(out.len());
            if let Some(rec) = &mut self.recorder {
                rec.mark(&self.mix);
            }
            let mut row = Row::start(&self.mix, n);
            let held = std::array::from_fn::<_, DECKS, _>(|i| self.mix.board.decks[i].holding);
            let idle = self.audition.is_some()
                && self.idle_for_preview()
                && !self.mix.mic_wanted(&input)
                && !input.channels.iter().any(|enabled| *enabled);
            row.levels = self.mix.render_local(&mut out[..n], input);
            self.over.apply(&mut out[..n]);
            self.loud = row.levels.master > AUDIBLE;
            self.monitor_levels.merge(row.levels);
            self.spectrum.write(&out[..n]);
            if let Some(tx) = &self.on_air
                && self.mix.board.master > 0.
            {
                for (i, peak) in row.levels.channels().into_iter().enumerate() {
                    if peak <= 0. || !row.play[i] || input.replacing(i) {
                        continue;
                    }
                    let d = &self.mix.board.decks[i];
                    let event = (d.id, d.rev, d.starts);
                    if !held[i]
                        && d.starts > 0
                        && self.credited[i] != Some(event)
                        && tx.try_send(d.id).is_ok()
                    {
                        self.credited[i] = Some(event);
                    }
                }
            }
            if let Some(r) = &mut self.recorder {
                r.open_input =
                    input.mic && input.controls.mic != 0 || (0..DECKS).any(|i| input.replacing(i));
                r.block(row, &out[..n])
            }
            if self.clock.is_some() {
                self.ramp.apply(&mut out[..n], false);
            }
            if let Some(send) = &mut self.master_send {
                send.write(&out[..n]);
            }
            if let Some(audition) = &mut self.audition {
                if let Some(p) = audition.cue() {
                    let d = &self.mix.board.decks[p.side];
                    if d.id != p.id || d.rev != p.rev || !d.ready() || self.clock.is_some() {
                        audition.stopped = true;
                    }
                }
                audition.listen(
                    &mut out[..n],
                    idle && row.levels.master == 0.,
                    self.mix.phones.level,
                    self.mix.board.master,
                );
            }
            // Audition audio stays local, downstream of the recorder and master send.
            if let Some(preview) = &mut self.drop_preview {
                preview.render(&self.mix, &mut out[..n]);
            }
            out = &mut out[n..];
            input = input.offset(n);
        }
    }
}

/// An independent, offline renderer. It has no handle to a room, MIDI sender or live mixer.
pub struct Player {
    pub set_range: Option<std::ops::Range<u64>>,
    pub excerpt: Option<Audition>,
    pub spectrum: crate::spectrum::Tap,
    master: Option<Box<[Stereo]>>,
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
impl Player {
    pub fn new(history: Arc<History>, clips: HashMap<Id, Arc<Clip>>) -> Self {
        let mut p = Self {
            set_range: None,
            excerpt: None,
            spectrum: Default::default(),
            master: None,
            history,
            playing: false,
            cursor: 0,
            seeks: 0,
            clips,
            mix: Default::default(),
            next: 0,
            mark: 0,
        };
        p.mix.replay_version(p.history.info.version);
        for cut in p.history.sample_cuts() {
            if !p.mix.sample_ready(&cut)
                && let Some(clip) = p.clips.get(&cut.source)
            {
                let _ = p.mix.prepare_sample(cut, clip.clone());
            }
        }
        p.seek(0);
        p
    }
    /// Read the optional *local* master only when an edit cannot be reconstructed.
    /// Load and validate on the desktop worker, never in the audio callback.
    pub fn use_master(&mut self, path: &Path) -> Result<()> {
        ensure!(self.history.info.wav, "Master recording was disabled");
        let mut file = excerpt::RecordingAudio::from_path(path, self.history.info.frames)?;
        // Silence after the last saved piece is not worth memory.
        let frames = file.saved().max(1);
        let mut audio = Vec::new();
        audio.try_reserve_exact(frames as usize)?;
        file.scan(0, frames, |_, frame| {
            audio.push(frame);
            Ok(())
        })?;
        self.master = Some(audio.into_boxed_slice());
        Ok(())
    }
    pub fn from_master(&self) -> bool {
        self.master.is_some()
    }
    pub fn complete(&self) -> bool {
        self.from_master()
            || self
                .history
                .sample_cuts()
                .all(|c| self.mix.sample_ready(&c))
                && self.history.events.iter().all(|e| {
                    e.board.decks.iter().all(|d| {
                        !d.ready()
                            || self.clips.get(&d.id).is_some_and(|c| {
                                c.data.len() == d.length
                                    && d.detail.is_none_or(|s| {
                                        s.available_for(c, d.parts, e.board.beat_fx.parts)
                                    })
                            })
                    })
                })
    }
    pub fn source_clip(&self, id: Id) -> Option<Arc<Clip>> {
        self.clips.get(&id).cloned()
    }
    fn install(&mut self, e: Event) {
        let clips = e.board.decks.map(|d| {
            self.clips
                .get(&d.id)
                .filter(|c| {
                    c.data.len() == d.length
                        && d.detail
                            .is_none_or(|s| s.available_for(c, d.parts, e.board.beat_fx.parts))
                })
                .cloned()
        });
        self.mix.install(Prepared { event: e, clips });
    }
    pub fn seek(&mut self, t: u64) {
        self.seeks = self.seeks.wrapping_add(1);
        let t = t.min(self.history.info.frames - 1);
        if self.from_master() {
            self.cursor = t;
            return;
        }
        let current = self.history.inspect(t).sound;
        let warm = if current.beat_fx.on {
            color::WARM_FRAMES + beat_fx::HISTORY_FRAMES
        } else if current.decks.iter().any(|d| current.fx.active(d)) {
            color::WARM_FRAMES
        } else if current
            .decks
            .iter()
            .any(|d| d.playing && (d.lock || d.key_pad != 0 || d.key_shift != 0))
        {
            if self.history.info.version >= 5 {
                crate::mix::continuation::LOCK_WARM_FRAMES as u64
            } else {
                14400
            }
        } else {
            4800
        };
        let early = t.saturating_sub(warm);
        let row = self.history.inspect(early).row;
        // A silent row can last for hours. There is nothing in it to render.
        self.cursor = if row.idle() { early } else { row.at };
        self.mark = self
            .history
            .pointers
            .partition_point(|p| p.at() < self.cursor);
        let s = self.history.inspect(self.cursor);
        self.next = before(self.history.info.version, &self.history.events, &s.row);
        self.mix.reset();
        self.mix.frame = self.cursor;
        if self.cursor == 0 && matches!(self.history.pointers.first(), Some(Pointer::Initial(_))) {
            self.install(self.history.events[0]);
            self.mix.resume_pointer(&self.history.pointers[0]);
            self.next = 1;
            self.mark = 1;
        } else {
            self.install(Event {
                at: self.cursor,
                board: s.sound,
                ..s.last
            });
        }
        let mut scratch = [Output::default(); BLOCK];
        while self.cursor < t {
            let n = BLOCK.min((t - self.cursor) as usize);
            self.generate(&mut scratch[..n])
        }
    }
    fn generate(&mut self, mut out: &mut [Output]) {
        while !out.is_empty() {
            let mut limit = self.history.info.frames;
            if let Some(e) = self.history.events.get(self.next).copied() {
                if e.at <= self.cursor {
                    self.install(e);
                    self.next += 1;
                    continue;
                }
                limit = limit.min(e.at);
            }
            while let Some(p) = self.history.pointers.get(self.mark) {
                if p.at() > self.cursor {
                    limit = limit.min(p.at());
                    break;
                }
                self.mix.resume_pointer(p);
                self.mark += 1;
            }
            let n = out.len().min((limit - self.cursor) as usize);
            if n == 0 {
                self.playing = false;
                out.fill(Output::default());
                break;
            }
            self.mix.render(&mut out[..n]);
            self.cursor += n as u64;
            out = &mut out[n..];
        }
    }
    pub fn render(&mut self, out: &mut [Output]) {
        if let Some(a) = self.excerpt.as_mut().filter(|a| a.position().is_some()) {
            out.fill(Output::default());
            a.listen(out, true, 1., 1.);
            return;
        }
        // A seek outside the selected set still allows review of the original.
        let stop = self
            .set_range
            .as_ref()
            .map(|range| range.end)
            .filter(|&end| self.cursor < end)
            .unwrap_or(self.history.info.frames);
        let count = out.len().min(stop.saturating_sub(self.cursor) as usize);
        let (block, tail) = out.split_at_mut(count);
        tail.fill(Output::default());
        if self.playing
            && let Some(audio) = &self.master
        {
            let start = self.cursor as usize;
            let saved = audio.get(start..).unwrap_or_default().iter().copied();
            for (row, s) in block
                .iter_mut()
                .zip(saved.chain(std::iter::repeat([0.; 2])))
            {
                *row = Output {
                    master: s,
                    ..Output::default()
                };
            }
            self.cursor += count as u64;
        } else if self.playing {
            self.generate(block)
        } else {
            block.fill(Output::default())
        }
        if self.cursor >= stop {
            self.playing = false;
        }
        self.spectrum.write(out);
    }
    pub fn retry(&self) -> Result<Live> {
        let mut live = Live::default();
        let snap = self.history.inspect(self.cursor);
        for (i, d) in snap.sound.decks.iter().enumerate() {
            if d.ready() {
                let clip = self
                    .clips
                    .get(&d.id)
                    .context("Re-import the exact local edit to retry")?;
                ensure!(clip.data.len() == d.length, "Edit length mismatch");
                live.mix
                    .board
                    .apply(Actor::Solo, Change::select(i, d.id, d.marks, 1))?;
                let c = Change::new(i, Op::Ready, d.length as f64).on(&live.mix.board.decks[i]);
                live.mix.board.apply(Actor::System, c)?;
                live.mix.clips[i] = Some(clip.clone());
            }
        }
        ensure!(
            live.mix.clips.iter().any(Option::is_some),
            "Jump to a passage first"
        );
        Ok(live)
    }
}

#[test]
fn parallel_log_preserves_order_and_checkpoint_boundary() {
    let path = std::env::temp_dir().join(format!("selecta-log-{}.jsonl", std::process::id()));
    let mut log = String::new();
    for i in 0..600_000 {
        log.push_str(&format!("{i}\r\n"));
    }
    let limit = log.len() as u64;
    log.push_str("broken");
    fs::write(&path, log).unwrap();
    let values = lines::<usize>(&path, limit, 6).unwrap();
    assert!(values.into_iter().eq(0..600_000));
    assert!(lines::<usize>(&path, u64::MAX, 6).is_err());
    fs::remove_file(path).unwrap();
}
