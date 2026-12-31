//! Keep the audio producer independent of disk scheduling. Allocate reusable
//! blocks before attach. Record every original callback boundary and partial
//! block, but charge the queue for the number of frames they actually use.
mod finish;
mod writer;

use super::*;
use crate::mix::continuation::Span;
use crossbeam_channel::{Receiver, TrySendError, bounded};
use std::{
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    thread::{self, JoinHandle},
    time::Duration,
};

const FRAMES: usize = 8 * BLOCK;
const ROWS: usize = 128;
const BATCHES: usize = 416;
const NOTES: usize = 8192;
// One gap a second for more than four hours.
const GAPS: usize = 16 * 1024;
const IO_BUFFER: usize = 128 * 1024;
const MINUTE: u64 = 60 * RATE as u64;
/// An automatic recording ends after this long with nothing playing.
const STILL: u64 = 5 * MINUTE;
/// It also ends after this long without a sound, whatever is playing.
const SILENT: u64 = 30 * MINUTE;
/// How much silence it keeps at the end.
const TAIL: u64 = 10 * RATE as u64;
/// A room dropout longer than this starts a new take.
const LONGEST_GAP: u64 = 60 * MINUTE;

#[derive(Default)]
struct Batch {
    first: u64,
    frames: usize,
    levels: Vec<Row>,
    master: Vec<Stereo>,
}
impl Batch {
    fn reserve(replay: bool, wav: bool) -> Self {
        Self {
            levels: Vec::with_capacity(if replay { ROWS } else { 0 }),
            master: Vec::with_capacity(if wav { FRAMES } else { 0 }),
            ..Default::default()
        }
    }
    fn clear(&mut self) {
        self.frames = 0;
        self.levels.clear();
        self.master.clear();
    }
}

#[allow(
    clippy::large_enum_variant,
    reason = "Keep change and screen events inline in the preallocated audio queue"
)]
enum Note {
    Change(Event),
    /// An explicit clip request. Only the disk worker touches the WAV header.
    Snapshot(Sender<u64>),
    Screen(Screen),
    Voice(Spoken),
    Audio(Batch),
    Readers(Pointer),
    Stall(Duration),
    /// The output has waited this long for the room, so silence may follow.
    Away(u64),
    /// Silence with no audio blocks: the time a room connection was lost.
    Gap(Row),
    /// The last note. Leave out everything from this frame on.
    End(u64),
}

/// WAV recordings have no replay journal. Keep only the track identities
/// and the intervals that reached Master. Allocate before the audio callback.
struct WavTracks {
    last: [Option<usize>; DECKS],
    rows: Vec<Passage>,
    overflow: bool,
}

impl WavTracks {
    fn new() -> Self {
        Self {
            last: [None; DECKS],
            rows: Vec::with_capacity(GAPS),
            overflow: false,
        }
    }
    fn observe(&mut self, at: u64, board: &Board, row: &Row, input: LineFeed<'_>) {
        if self.overflow || board.master <= 0. {
            return;
        }
        for (side, level) in row.levels.channels().into_iter().enumerate() {
            let deck = &board.decks[side];
            if level <= 0. || input.replacing(side) || !deck.ready() {
                continue;
            }
            let index = match self.last[side] {
                Some(i) if self.rows[i].id == deck.id && self.rows[i].end == at => i,
                _ => {
                    if self.rows.len() == GAPS {
                        self.overflow = true;
                        return;
                    }
                    let i = self.rows.len();
                    self.rows.push(Passage {
                        side,
                        id: deck.id,
                        start: at,
                        end: at,
                        bars: 0.,
                    });
                    self.last[side] = Some(i);
                    i
                }
            };
            self.rows[index].extend(board, row.n);
        }
    }
}

pub struct Recorder {
    tracks: Option<Box<WavTracks>>,
    pub automatic: bool,
    pub notes: RoomNotes,
    pub previews: HashMap<Id, Vec<[u8; 4]>>,
    pub origin: u64,
    pub replay: bool,
    pub wav: bool,
    pub failed: bool,
    pub root: PathBuf,
    initial: Option<[Vec<Span>; DECKS]>,
    next_mark: u64,
    tx: Sender<Note>,
    phrases: Sender<PhraseSnapshot>,
    recycled: Receiver<Batch>,
    batch: Batch,
    drained: Arc<AtomicU64>,
    peak_backlog: u64,
    peak_notes: usize,
    fault: Option<(&'static str, u64)>,
    worker: JoinHandle<Result<Info>>,
    holds: Vec<(u64, u64)>,
    recovered: Vec<(u64, u64)>,
    /// The recording up to here was mixed without being heard, since the
    /// last hold: a hold that goes on past it is still the same one.
    unheard: u64,
    written: u64,
    /// The room's voice is written up to here, in room frames.
    voiced: u64,
    /// A microphone or line input is open in the next block.
    pub(super) open_input: bool,
    /// Frames since anything played, and since the last sound. Time spent
    /// waiting for the room doesn't count: its music may be going on.
    still: u64,
    silent: u64,
    /// Where those began in the recording.
    still_at: u64,
    silent_at: u64,
    /// It has sound or a flag, so it is worth keeping.
    kept: bool,
    /// The DJ was told once that it is silent, or that space is short.
    pub told_silent: bool,
    pub told_space: bool,
    /// The last block was silent, so the reader marks wait.
    idle: bool,
    shown: Option<Screen>,
    started: Arc<AtomicU64>,
}

/// A screen that only shows the decks playing on from the last one, soon
/// after it, or that shows nothing new while nothing plays. Its levels are in
/// the level rows.
fn repeats(last: &Screen, s: &Screen) -> bool {
    if s.at < last.at {
        return false;
    }
    let mut b = last.board;
    let playing = b.decks.iter().any(|d| d.playing || d.sounding()) || b.sampler.mask != 0;
    let apart = s.sampled.saturating_sub(last.sampled);
    if playing {
        if s.at - last.at >= SCREEN_FRAMES || apart >= SCREEN_FRAMES {
            return false;
        }
        b.advance(apart);
    }
    // A jump lands elsewhere. Rounding stays far below 20 ms.
    for (d, now) in b.decks.iter_mut().zip(&s.board.decks) {
        if (d.pos - now.pos).abs() < if playing { 960. } else { 1e-3 } {
            d.pos = now.pos;
        }
    }
    b.beat_fx.elapsed = s.board.beat_fx.elapsed;
    b == s.board && last.phones == s.phones
}

impl Recorder {
    pub fn start(root: PathBuf, replay: bool, wav: bool, actor: Actor, m: &Mixer) -> Result<Self> {
        let mut r = Self::prepare(root, replay, wav, actor)?;
        r.attach(m);
        Ok(r)
    }
    pub fn prepare(root: PathBuf, replay: bool, wav: bool, actor: Actor) -> Result<Self> {
        Self::prepare_session(root, replay, wav, actor, false)
    }
    pub fn prepare_session(
        root: PathBuf,
        replay: bool,
        wav: bool,
        actor: Actor,
        automatic: bool,
    ) -> Result<Self> {
        ensure!(replay || wav, "Choose replay or master WAV");
        fs::create_dir(&root)?;
        let (tx, rx) = bounded::<Note>(NOTES);
        // Only the desk publishes edits. Never compete with the bounded
        // real-time audio queue or allocate for markers on the audio thread.
        let (phrases, pending) = crossbeam_channel::unbounded();
        let (reuse, recycled) = bounded(BATCHES);
        for _ in 1..BATCHES {
            // The pool is fully allocated off the audio thread.
            ensure!(
                reuse.try_send(Batch::reserve(replay, wav)).is_ok(),
                "Could not initialize recording buffers"
            );
        }
        let writer = writer::Writer::open(&root, replay, wav, actor, automatic, pending)?;
        let drained = writer.drained.clone();
        let started = writer.started.clone();
        let worker = thread::Builder::new()
            .name("take-writer".into())
            .spawn(move || writer.run(rx, reuse))?;
        Ok(Self {
            automatic,
            notes: RoomNotes::default(),
            previews: HashMap::new(),
            origin: 0,
            initial: replay.then(Pointer::initial),
            tracks: (!replay).then(|| Box::new(WavTracks::new())),
            next_mark: 0,
            replay,
            wav,
            failed: false,
            tx,
            phrases,
            recycled,
            batch: Batch::reserve(replay, wav),
            drained,
            peak_backlog: 0,
            peak_notes: 0,
            fault: None,
            worker,
            holds: Vec::with_capacity(GAPS),
            recovered: Vec::with_capacity(GAPS),
            unheard: 0,
            written: 0,
            voiced: 0,
            open_input: false,
            still: 0,
            silent: 0,
            still_at: 0,
            silent_at: 0,
            kept: false,
            told_silent: false,
            told_space: false,
            idle: false,
            shown: None,
            started,
            root,
        })
    }
    pub fn attach(&mut self, m: &Mixer) {
        self.origin = m.frame;
        self.notes.origin = m.frame;
        self.next_mark = m.frame;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
        let ms = now.map_or(0, |t| t.as_millis() as u64);
        self.started.store(ms, Ordering::Relaxed);
        if let Some(traces) = self.initial.take()
            && let Some(ptr) = m.initial_pointer(traces)
        {
            self.send(Note::Readers(ptr));
        }
        self.event(Event {
            at: m.frame,
            seq: m.seq,
            who: Actor::System,
            change: Change::new(0, Op::Resume, 0.),
            board: m.heard_board(),
        });
        m.waiting_voice().for_each(|s| self.voice(s));
    }
    /// A room's voice, so that the replay can speak too. After a dropout the
    /// room sends the end of what is here once more.
    pub(super) fn voice(&mut self, s: &Spoken) {
        if self.replay && s.at >= self.origin.max(self.voiced) {
            self.voiced = s.end();
            let at = s.at - self.origin;
            self.send(Note::Voice(Spoken { at, ..s.clone() }));
        }
    }
    /// The room connection came back with a new mixer. The time it was away
    /// stays on this recording's clock as silence, so its frames still line up
    /// with the other DJs' takes. False: the room's clock or its moves started
    /// over, or it is too far ahead, and this take must end here.
    pub fn resume(&mut self, old: &Mixer, new: &Mixer) -> bool {
        let at = self.origin + self.written;
        let Some(gap) = new.frame.checked_sub(at).filter(|n| *n <= LONGEST_GAP) else {
            return false;
        };
        if new.seq < old.seq {
            return false;
        }
        self.flush_batch();
        let mut board = old.heard_board();
        board.mic = None;
        for d in &mut board.decks {
            d.playing = false;
            d.holding = false;
            d.jog = Jog::default();
        }
        let level = board.sampler.level;
        board.sampler = Sampler::default();
        board.sampler.level = level;
        let event = |at, seq, board| Event {
            at,
            seq,
            who: Actor::System,
            change: Change::new(0, Op::Resume, 0.),
            board,
        };
        self.event(event(at, old.seq, board));
        if gap > 0 {
            let mut row = Row::start(old, gap as usize);
            row.at = self.written;
            row.play = [false; DECKS];
            self.send(Note::Gap(row));
            self.written += gap;
            self.unheard = 0;
        }
        self.event(event(new.frame, new.seq, new.heard_board()));
        new.waiting_voice().for_each(|s| self.voice(s));
        self.next_mark = new.frame;
        self.idle = false;
        !self.failed
    }
    /// An automatic recording with nothing left to record.
    pub fn over(&self) -> bool {
        self.automatic && !self.failed && (self.still >= STILL || self.silent >= SILENT)
    }
    /// When it began, in Unix milliseconds.
    pub fn started(&self) -> u64 {
        self.started.load(Ordering::Relaxed)
    }
    /// Frames since the last sound, without the time spent waiting for a room.
    pub fn silent_frames(&self) -> u64 {
        self.silent
    }
    /// The DJ marked this moment. Keep it, and this recording.
    pub fn flag(&mut self) -> u64 {
        self.kept = true;
        self.still_at = self.written;
        self.silent_at = self.written;
        self.written
    }
    /// Where an automatic recording ends: soon after the last thing in it, or
    /// nowhere if it never had a sound.
    fn end(&self) -> u64 {
        if !self.automatic || self.failed {
            return self.written;
        }
        if !self.kept {
            return 0;
        }
        let last = if self.silent >= SILENT {
            self.silent_at
        } else {
            self.still_at
        };
        self.written.min(last + TAIL)
    }
    /// Called by the desk on resolved changes, never from the audio callback.
    pub fn record_phrases(
        &mut self,
        side: usize,
        deck: &Deck,
        markers: Vec<phrases::PhraseMarker>,
        primary: Option<u64>,
    ) {
        if !self.replay
            || self
                .notes
                .phrases
                .iter()
                .rev()
                .find(|p| p.side == side)
                .is_some_and(|p| {
                    p.id == deck.id
                        && p.rev == deck.rev
                        && p.markers == markers
                        && p.primary == primary
                })
        {
            return;
        }
        let snapshot = PhraseSnapshot {
            at: self.accepted_frames(),
            side,
            id: deck.id,
            rev: deck.rev,
            markers,
            primary,
        };
        let _ = self.phrases.send(snapshot.clone());
        self.notes.phrases.push(snapshot);
    }
    /// Frames accepted by the recorder, including any still in the write queue.
    /// Transport can advance past this point after a recorder failure.
    pub fn accepted_frames(&self) -> u64 {
        self.written
    }
    /// Hand the exact last partial batch to the worker, without waiting for IO.
    /// An overly busy writer can refuse a clip without failing the recording.
    pub fn snapshot_wav(&mut self) -> Result<Receiver<u64>> {
        ensure!(
            self.wav && !self.failed && self.written > 0,
            "Wait for the stereo recording to start"
        );
        ensure!(
            self.tx.len() + 2 < NOTES && self.recycled.len() >= 2,
            "The recording is catching up. Try again shortly."
        );
        if self.batch.frames != 0 {
            let next = self
                .recycled
                .try_recv()
                .context("Waiting for a recording buffer")?;
            let ready = std::mem::replace(&mut self.batch, next);
            if let Err(e) = self.tx.try_send(Note::Audio(ready)) {
                if let Note::Audio(b) = e.into_inner() {
                    self.batch = b;
                }
                anyhow::bail!("The recording writer is busy");
            }
        }
        let (tx, rx) = bounded(1);
        ensure!(
            self.tx.try_send(Note::Snapshot(tx)).is_ok(),
            "The recording writer is busy"
        );
        Ok(rx)
    }
    pub fn backlog(&self) -> u64 {
        self.written
            .saturating_sub(self.drained.load(Ordering::Relaxed))
    }
    fn fail(&mut self, reason: &'static str) {
        self.fault.get_or_insert((reason, self.written));
        self.failed = true;
    }
    fn send(&mut self, note: Note) {
        if self.failed {
            return;
        }
        if let Err(error) = self.tx.try_send(note) {
            let why = match &error {
                TrySendError::Full(_) => "Control and display queue full",
                TrySendError::Disconnected(_) => "Recording worker ended",
            };
            // Retain the buffer for the last drain instead of freeing it
            // from a device callback.
            if let Note::Audio(pending) = error.into_inner() {
                self.batch = pending;
            }
            self.fail(why)
        } else {
            self.peak_notes = self.peak_notes.max(self.tx.len());
        }
    }
    pub fn event(&mut self, mut e: Event) {
        if self.replay {
            e.at = e.at.saturating_sub(self.origin);
            self.send(Note::Change(e))
        }
    }
    pub fn screen(&mut self, mut s: Screen) {
        if self.replay && s.at >= self.origin {
            s.at -= self.origin;
            s.sampled = s.sampled.saturating_sub(self.origin);
            if self.shown.is_some_and(|last| repeats(&last, &s)) {
                return;
            }
            self.shown = Some(s);
            self.send(Note::Screen(s))
        }
    }
    pub(super) fn mark(&mut self, m: &Mixer) {
        let b = &m.board;
        if self.idle && b.sampler.mask == 0 && !b.decks.iter().any(|d| d.playing || d.sounding()) {
            // Mark the first block that isn't silent.
            self.next_mark = m.frame;
        } else if self.replay && m.frame >= self.next_mark {
            self.next_mark = m.frame + 4800;
            if let Some(ptr) = m.pointer(m.frame - self.origin) {
                self.send(Note::Readers(ptr));
            }
        }
    }
    fn reserve_block(&mut self, row: &Row, n: usize) -> bool {
        if self.failed {
            return false;
        }
        if row.at.checked_sub(self.origin) != Some(self.written)
            || n == 0
            || n > BLOCK
            || row.n as usize != n
        {
            self.fail("Non-contiguous audio input");
            return false;
        }
        if self.batch.frames + n > FRAMES || self.batch.levels.len() == ROWS {
            return self.flush_batch();
        }
        true
    }

    pub(super) fn track_master(&mut self, board: &Board, row: &Row, input: LineFeed<'_>) {
        if let Some(tracks) = &mut self.tracks {
            tracks.observe(self.written, board, row, input);
        }
    }

    pub fn block(&mut self, mut row: Row, samples: &[Output]) {
        let n = samples.len();
        if !self.reserve_block(&row, n) {
            return;
        }
        let loud = row.levels.master > AUDIBLE;
        let active = loud || self.open_input || row.play.contains(&true);
        self.idle = row.idle();
        row.at = self.written;
        if self.batch.frames == 0 {
            self.batch.first = self.written;
        }
        if self.replay {
            self.batch.levels.push(row);
        }
        if self.wav {
            for frame in samples {
                self.batch.master.push(frame.master);
            }
        }
        self.batch.frames += n;
        self.written += n as u64;
        self.kept |= loud;
        if loud {
            (self.silent, self.silent_at) = (0, self.written);
        } else {
            self.silent += n as u64;
        }
        if active {
            (self.still, self.still_at) = (0, self.written);
        } else {
            self.still += n as u64;
        }
        self.peak_backlog = self.peak_backlog.max(self.backlog());
    }
    fn flush_batch(&mut self) -> bool {
        if self.batch.frames > 0 {
            let batch = std::mem::take(&mut self.batch);
            self.send(Note::Audio(batch));
            if self.failed {
                return false;
            }
            let Ok(free) = self.recycled.try_recv() else {
                self.fail("Recording buffer full");
                return false;
            };
            self.batch = free;
        }
        true
    }
    pub(super) fn hold(&mut self, n: usize) {
        if let Some((_, count)) = self.holds.last_mut()
            && self.unheard == self.written
        {
            *count += n as u64;
            // About once a second, for as long as a resume could need it.
            let second = u64::from(RATE);
            if self.wav && *count % second < n as u64 && *count <= LONGEST_GAP {
                let _ = self.tx.try_send(Note::Away(*count));
            }
        } else if self.holds.len() < self.holds.capacity() {
            self.holds.push((self.written, n as u64))
        } else {
            self.fail("Output interruption log full")
        }
        self.unheard = self.written;
    }
    pub(super) fn note_recovery(&mut self, n: usize) {
        if self.unheard == self.written {
            self.unheard += n as u64;
        }
        if let Some((frame, count)) = self.recovered.last_mut()
            && *frame + *count == self.written
        {
            *count += n as u64
        } else if self.recovered.len() < self.recovered.capacity() {
            self.recovered.push((self.written, n as u64))
        } else {
            self.fail("Output recovery log full")
        }
    }
    pub fn stall_writer(&mut self, d: Duration) {
        self.send(Note::Stall(d))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// A drive without sparse files gets the silence while it is silent, so
    /// the first sound after it has nothing to wait for.
    #[test]
    fn a_drive_that_stores_silence_gets_it_before_the_sound_returns() {
        sparse::STORED.store(true, Ordering::Relaxed);
        let block = |rec: &mut Recorder, mix: &mut Mixer, v: f32| {
            let out = [Output {
                master: [v; 2],
                ..Default::default()
            }; BLOCK];
            let mut row = Row::start(mix, BLOCK);
            row.levels.master = v;
            rec.block(row, &out);
            mix.frame += BLOCK as u64;
            while rec.backlog() > u64::from(RATE) {
                thread::yield_now();
            }
        };
        let second = RATE as usize / BLOCK;
        for automatic in [false, true] {
            let name = format!("selecta-stored-{automatic}-{}", std::process::id());
            let root = std::env::temp_dir().join(name);
            let _ = fs::remove_dir_all(&root);
            let mut mix = Mixer::default();
            let mut rec =
                Recorder::prepare_session(root.clone(), false, true, Actor::Dj(2), automatic)
                    .unwrap();
            rec.attach(&mix);
            let wav = root.join("master.wav");
            let reaches = |rec: &Recorder, frames: usize| {
                let until = std::time::Instant::now() + Duration::from_secs(20);
                while fs::metadata(&wav).unwrap().len() < frames as u64 * 8 {
                    assert!(std::time::Instant::now() < until && !rec.failed);
                    thread::sleep(Duration::from_millis(5));
                }
            };
            (0..second).for_each(|_| block(&mut rec, &mut mix, 0.5));
            // Rendered silence, then a dropout, are on the drive already.
            (0..20 * second).for_each(|_| block(&mut rec, &mut mix, 0.));
            reaches(&rec, 20 * RATE as usize);
            (0..30 * second).for_each(|_| rec.hold(BLOCK));
            reaches(&rec, 49 * RATE as usize);
            // Back a little earlier than what was prepared.
            let mut back = Mixer::default();
            back.frame = mix.frame + 29 * u64::from(RATE);
            assert!(rec.resume(&mix, &back));
            (0..second).for_each(|_| block(&mut rec, &mut back, 0.25));
            // Too much was prepared for this one, and is cut off again.
            (0..15 * second).for_each(|_| block(&mut rec, &mut back, 0.));
            (0..5 * second).for_each(|_| rec.hold(BLOCK));
            let frames = rec.close().unwrap().frames as usize;
            let rate = RATE as usize;
            assert_eq!(frames, if automatic { 61 } else { 66 } * rate);
            let mut file = hound::WavReader::open(&wav).unwrap();
            let left: Vec<f32> = file.samples().step_by(2).map(Result::unwrap).collect();
            assert_eq!(left.len(), frames);
            assert!(left[..rate].iter().all(|v| *v == 0.5));
            assert!(left[rate..50 * rate].iter().all(|v| *v == 0.));
            assert!(left[50 * rate..51 * rate].iter().all(|v| *v == 0.25));
            assert!(left[51 * rate..].iter().all(|v| *v == 0.));
            let header = fs::metadata(&wav).unwrap().len() - frames as u64 * 8;
            assert!(header < 100, "{header}");
            drop(file);
            fs::remove_dir_all(&root).unwrap();
        }
        sparse::STORED.store(false, Ordering::Relaxed);
    }
}
