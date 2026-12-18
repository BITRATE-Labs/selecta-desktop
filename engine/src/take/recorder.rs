//! Keep the audio producer independent of disk scheduling. Allocate reusable
//! blocks before attach. Record every original callback boundary and partial
//! block, but charge the queue for the number of frames they actually use.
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
const IO_BUFFER: usize = 128 * 1024;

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
    Audio(Batch),
    Readers(Pointer),
    Stall(Duration),
}

pub struct Recorder {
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
    recycled: Receiver<Batch>,
    batch: Batch,
    drained: Arc<AtomicU64>,
    peak_backlog: u64,
    peak_notes: usize,
    fault: Option<(&'static str, u64)>,
    worker: JoinHandle<Result<Info>>,
    holds: Vec<(u64, u64)>,
    recovered: Vec<(u64, u64)>,
    written: u64,
}
fn line(file: &mut BufWriter<File>, value: &impl Serialize) -> Result<()> {
    serde_json::to_writer(&mut *file, value)?;
    file.write_all(b"\n")?;
    Ok(())
}
impl Recorder {
    pub fn start(root: PathBuf, replay: bool, wav: bool, actor: Actor, m: &Mixer) -> Result<Self> {
        let mut r = Self::prepare(root, replay, wav, actor)?;
        r.attach(m);
        Ok(r)
    }
    pub fn prepare(root: PathBuf, replay: bool, wav: bool, actor: Actor) -> Result<Self> {
        ensure!(replay || wav, "Choose replay or master WAV");
        fs::create_dir(&root)?;
        let (tx, rx) = bounded::<Note>(NOTES);
        let (reuse, recycled) = bounded(BATCHES);
        for _ in 1..BATCHES {
            // The pool is fully allocated off the audio thread.
            ensure!(
                reuse.try_send(Batch::reserve(replay, wav)).is_ok(),
                "Could not initialize recording buffers"
            );
        }
        let drained = Arc::new(AtomicU64::new(0));
        let progress = drained.clone();
        let mut files = if replay {
            let open = |name: &str| {
                File::create(root.join(name)).map(|f| BufWriter::with_capacity(IO_BUFFER, f))
            };
            Some((
                open("moves.jsonl")?,
                open("levels.jsonl")?,
                open("display.jsonl")?,
            ))
        } else {
            None
        };
        let mut master = if wav {
            Some(hound::WavWriter::new(
                BufWriter::with_capacity(IO_BUFFER, File::create(root.join("master.wav"))?),
                hound::WavSpec {
                    channels: 2,
                    sample_rate: RATE,
                    bits_per_sample: 32,
                    sample_format: hound::SampleFormat::Float,
                },
            )?)
        } else {
            None
        };
        let addresses = root.join("readers.jsonl");
        let worker = thread::Builder::new()
            .name("take-writer".into())
            .spawn(move || {
                let mut frames = 0;
                let mut readers = None;
                while let Ok(p) = rx.recv() {
                    match p {
                        Note::Readers(p) => {
                            if readers.is_none() {
                                readers = Some(BufWriter::with_capacity(
                                    IO_BUFFER,
                                    File::create(&addresses)?,
                                ));
                            }
                            if let Some(file) = &mut readers {
                                line(file, &p)?
                            }
                        }
                        Note::Change(e) => {
                            if let Some((f, _, _)) = &mut files {
                                line(f, &e)?
                            }
                        }
                        Note::Screen(s) => {
                            if let Some((_, _, f)) = &mut files {
                                line(f, &s)?
                            }
                        }
                        Note::Stall(d) => thread::sleep(d),
                        Note::Snapshot(reply) => {
                            if let Some(w) = &mut master {
                                w.flush()?;
                                let _ = reply.try_send(frames);
                            }
                        }
                        Note::Audio(mut batch) => {
                            ensure!(frames == batch.first, "Writer lost audio at {frames}");
                            if let Some((_, f, _)) = &mut files {
                                for r in &batch.levels {
                                    line(f, r)?;
                                }
                            }
                            if let Some(w) = &mut master {
                                for s in &batch.master {
                                    w.write_sample(s[0])?;
                                    w.write_sample(s[1])?;
                                }
                            }
                            frames += batch.frames as u64;
                            batch.clear();
                            progress.store(frames, Ordering::Relaxed);
                            // The producer may have shut down while we drain.
                            let _ = reuse.try_send(batch);
                        }
                    }
                }
                if let Some(mut r) = readers {
                    r.flush()?
                }
                if let Some(w) = master {
                    w.finalize()?
                }
                if let Some((mut a, mut b, mut c)) = files {
                    a.flush()?;
                    b.flush()?;
                    c.flush()?
                }
                Ok(Info {
                    version: super::REPLAY_VERSION,
                    frames,
                    replay,
                    wav,
                    actor,
                    room_frame: None,
                })
            })?;
        Ok(Self {
            notes: RoomNotes::default(),
            previews: HashMap::new(),
            origin: 0,
            initial: replay.then(Pointer::initial),
            next_mark: 0,
            replay,
            wav,
            failed: false,
            tx,
            recycled,
            batch: Batch::reserve(replay, wav),
            drained,
            peak_backlog: 0,
            peak_notes: 0,
            fault: None,
            worker,
            holds: Vec::with_capacity(1024),
            recovered: Vec::with_capacity(1024),
            written: 0,
            root,
        })
    }
    pub fn attach(&mut self, m: &Mixer) {
        self.origin = m.frame;
        self.notes.origin = m.frame;
        self.next_mark = m.frame;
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
            board: m.board,
        });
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
            self.send(Note::Screen(s))
        }
    }
    pub(super) fn mark(&mut self, m: &Mixer) {
        if self.replay && m.frame >= self.next_mark {
            self.next_mark = m.frame + 4800;
            if let Some(ptr) = m.pointer(m.frame - self.origin) {
                self.send(Note::Readers(ptr));
            }
        }
    }
    pub fn block(&mut self, mut row: Row, samples: &[Output]) {
        if self.failed {
            return;
        }
        let n = samples.len();
        if row.at.checked_sub(self.origin) != Some(self.written)
            || n == 0
            || n > BLOCK
            || row.n as usize != n
        {
            self.fail("Non-contiguous audio input");
            return;
        }
        if self.batch.frames + n > FRAMES || self.batch.levels.len() == ROWS {
            let batch = std::mem::take(&mut self.batch);
            self.send(Note::Audio(batch));
            if self.failed {
                return;
            }
            let Ok(free) = self.recycled.try_recv() else {
                self.fail("Recording buffer full");
                return;
            };
            self.batch = free;
        }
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
        self.peak_backlog = self.peak_backlog.max(self.backlog());
    }
    pub(super) fn hold(&mut self, n: usize) {
        if let Some((frame, count)) = self.holds.last_mut()
            && *frame == self.written
        {
            *count += n as u64
        } else if self.holds.len() < self.holds.capacity() {
            self.holds.push((self.written, n as u64))
        } else {
            self.fail("Output interruption log full")
        }
    }
    pub(super) fn note_recovery(&mut self, n: usize) {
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
    pub fn close(self) -> Result<Info> {
        // The last partial batch may wait only on close, after detaching
        // the recorder from the mixer. Always drain before finalizing.
        if self.batch.frames > 0 {
            let _ = self.tx.send(Note::Audio(self.batch));
        }
        drop(self.tx);
        let result = self
            .worker
            .join()
            .map_err(|_| anyhow!("Writer stopped unexpectedly"))
            .and_then(|v| v);
        let drained = self.drained.load(Ordering::Relaxed);
        let fault = match &result {
            Err(e) => Some((e.to_string(), drained)),
            _ if self.fault.is_some() => self.fault.map(|(reason, at)| (reason.to_string(), at)),
            Ok(info) if info.frames != self.written => {
                Some(("Audio frame count mismatch".to_owned(), drained))
            }
            _ => None,
        };
        if let Some((why, at)) = fault {
            let detail = serde_json::json!({
              "reason":why, "at":at, "written_frames":drained,
              "peak_pending_frames":self.peak_backlog, "peak_notes":self.peak_notes
            });
            // Disk-full failures can prevent even the diagnostic write.
            // Never publish take.json if there was a gap.
            let _ = fs::write(self.root.join("incomplete.json"), detail.to_string());
            return Err(anyhow!(
                "Recording incomplete at {:.1} seconds. {why}",
                at as f64 / HZ
            ));
        }
        let mut info = result?;
        if matches!(info.actor, Actor::Dj(_)) {
            info.room_frame = Some(self.origin);
        }
        if self.replay {
            fs::write(
                self.root.join("writer.json"),
                serde_json::to_vec_pretty(&serde_json::json!({
                    "frames": info.frames, "peak_pending_frames": self.peak_backlog,
                    "peak_notes":self.peak_notes, "batch_frames":FRAMES, "batches":BATCHES, "row_limit":ROWS,
                    "note_limit":NOTES
                }))?,
            )?;
        }
        ensure!(info.frames > 0, "No audio clock was running");
        if self.replay && !self.notes.people.is_empty() {
            fs::write(
                self.root.join("room.json"),
                serde_json::to_vec_pretty(&self.notes)?,
            )?;
            fs::write(
                self.root.join("overviews.json"),
                serde_json::to_vec(&self.previews)?,
            )?;
        }
        if !self.holds.is_empty() {
            fs::write(
                self.root.join("output-holds.json"),
                serde_json::to_vec(&self.holds)?,
            )?;
        }
        if !self.recovered.is_empty() {
            fs::write(
                self.root.join("output-recovery.json"),
                serde_json::to_vec(&self.recovered)?,
            )?;
        }
        fs::write(
            self.root.join("take.json"),
            serde_json::to_vec_pretty(&info)?,
        )?;
        Ok(info)
    }
}
