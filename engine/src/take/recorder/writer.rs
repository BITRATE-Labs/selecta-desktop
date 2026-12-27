//! The disk worker owns every open file until the queue has drained.
//! One checkpoint describes a single committed prefix across all journals.
use super::*;

pub(super) struct Writer {
    directory: PathBuf,
    automatic: bool,
    info: Info,
    pub(super) started: Arc<AtomicU64>,
    pub(super) drained: Arc<AtomicU64>,
    next_checkpoint: u64,
    end: Option<u64>,
    files: Option<Replay>,
    master: Option<Master>,
    addresses: PathBuf,
    readers: Option<BufWriter<File>>,
    spoken: PathBuf,
    voice: Option<BufWriter<File>>,
    journal: PhraseJournal,
}

impl Writer {
    pub(super) fn open(
        root: &Path,
        replay: bool,
        wav: bool,
        actor: Actor,
        automatic: bool,
        pending: Receiver<PhraseSnapshot>,
    ) -> Result<Self> {
        let files = replay.then(|| Replay::open(root)).transpose()?;
        let master = wav
            .then(|| Master::new(root.to_owned(), automatic))
            .transpose()?;
        Ok(Self {
            directory: root.to_owned(),
            automatic,
            info: Info {
                version: REPLAY_VERSION,
                frames: 0,
                replay,
                wav,
                actor,
                room_frame: None,
                started: None,
            },
            started: Arc::new(AtomicU64::new(0)),
            drained: Arc::new(AtomicU64::new(0)),
            next_checkpoint: RATE as u64 * 2,
            end: None,
            files,
            master,
            addresses: root.join("readers.jsonl"),
            readers: None,
            spoken: root.join("voice.jsonl"),
            voice: None,
            journal: PhraseJournal {
                pending: Some(pending),
                bytes: 0,
            },
        })
    }

    pub(super) fn run(mut self, rx: Receiver<Note>, reuse: Sender<Batch>) -> Result<Info> {
        while let Ok(note) = rx.recv() {
            match note {
                Note::Readers(p) => append(&mut self.readers, &self.addresses, &p),
                Note::Voice(s) => append(&mut self.voice, &self.spoken, &s),
                Note::Change(e) => self.files.as_mut().map_or(Ok(()), |f| f.change(&e)),
                Note::Screen(s) => self
                    .files
                    .as_mut()
                    .map_or(Ok(()), |f| line(&mut f.display, &s)),
                Note::Stall(d) => {
                    thread::sleep(d);
                    Ok(())
                }
                Note::Snapshot(reply) => self.snapshot(reply),
                Note::Gap(row) => self.gap(row),
                Note::Away(n) => {
                    if let Some(w) = &mut self.master {
                        w.prepare(n)
                    }
                    Ok(())
                }
                Note::End(at) => {
                    self.end = Some(at);
                    Ok(())
                }
                Note::Audio(batch) => self.audio(batch, &reuse),
            }?;
        }
        self.finish()
    }

    fn snapshot(&mut self, reply: Sender<u64>) -> Result<()> {
        if let Some(w) = &mut self.master {
            w.wav.flush()?;
            let _ = reply.try_send(self.info.frames);
        }
        Ok(())
    }

    fn gap(&mut self, row: Row) -> Result<()> {
        let frames = self.info.frames;
        ensure!(frames == row.at, "Writer lost audio at {frames}");
        if let Some(f) = &mut self.files {
            f.level(row)?;
        }
        if let Some(w) = &mut self.master {
            w.silence(row.n.into())?;
        }
        self.info.frames += u64::from(row.n);
        self.drained.store(self.info.frames, Ordering::Relaxed);
        Ok(())
    }

    fn audio(&mut self, mut batch: Batch, reuse: &Sender<Batch>) -> Result<()> {
        let frames = self.info.frames;
        ensure!(frames == batch.first, "Writer lost audio at {frames}");
        if let Some(f) = &mut self.files {
            for r in &batch.levels {
                f.level(*r)?;
            }
        }
        if let Some(w) = &mut self.master {
            w.write(&batch.master)?;
        }
        self.info.frames += batch.frames as u64;
        if self.info.frames >= self.next_checkpoint {
            self.checkpoint()?;
            self.next_checkpoint = self.info.frames + RATE as u64 * 2;
        }
        batch.clear();
        self.drained.store(self.info.frames, Ordering::Relaxed);
        // The producer may have shut down while we drain.
        let _ = reuse.try_send(batch);
        Ok(())
    }

    fn started(&self) -> Option<u64> {
        Some(self.started.load(Ordering::Relaxed)).filter(|ms| *ms != 0)
    }

    fn checkpoint(&mut self) -> Result<()> {
        let mut bytes = [0; 4];
        let mut tail = None;
        if let Some(f) = &mut self.files {
            bytes = [
                flush_size(&mut f.moves)?,
                flush_size(&mut f.levels)?,
                flush_size(&mut f.display)?,
                0,
            ];
            tail = f.tail;
        }
        if let Some(file) = &mut self.readers {
            bytes[3] = flush_size(file)?;
        }
        let voice_bytes = self
            .voice
            .as_mut()
            .map(flush_size)
            .transpose()?
            .unwrap_or(0);
        if let Some(w) = &mut self.master {
            w.wav.flush()?;
        }
        let snapshot = Checkpoint {
            info: Info {
                started: self.started(),
                ..self.info.clone()
            },
            bytes,
            tail,
            phrase_bytes: Some(self.journal.checkpoint(&self.directory)),
            voice_bytes,
        };
        let tmp = self.directory.join("checkpoint.tmp");
        fs::write(&tmp, serde_json::to_vec(&snapshot)?)?;
        fs::rename(tmp, self.directory.join("checkpoint.json"))?;
        Ok(())
    }

    fn finish(mut self) -> Result<Info> {
        for mut f in [self.readers.take(), self.voice.take()]
            .into_iter()
            .flatten()
        {
            f.flush()?
        }
        let written = self.info.frames;
        let frames = self.end.unwrap_or(written);
        let mut parts = 1;
        if let Some(mut w) = self.master.take() {
            w.release(written - frames)?;
            parts = w.part;
            w.wav.finalize()?
        }
        if let Some(f) = self.files.take() {
            f.finish(frames)?;
        }
        if self.automatic && frames == 0 && !self.directory.join("take.json").exists() {
            self.remove_empty(parts);
        }
        self.info.frames = frames;
        self.info.started = self.started();
        Ok(self.info)
    }

    fn remove_empty(&self, parts: u32) {
        for name in [
            "master.wav",
            "moves.jsonl",
            "levels.jsonl",
            "display.jsonl",
            "readers.jsonl",
            "voice.jsonl",
            "phrases.jsonl",
            "checkpoint.json",
        ] {
            let _ = fs::remove_file(self.directory.join(name));
        }
        for part in 2..=parts {
            let _ = fs::remove_file(self.directory.join(format!("master-{part}.wav")));
        }
        let _ = fs::remove_dir(&self.directory);
    }
}

struct Replay {
    moves: BufWriter<File>,
    levels: BufWriter<File>,
    display: BufWriter<File>,
    // The level row still growing, until one that can't join it.
    tail: Option<Row>,
}
impl Replay {
    fn open(root: &Path) -> Result<Self> {
        let open = |name: &str| {
            File::create(root.join(name)).map(|f| BufWriter::with_capacity(IO_BUFFER, f))
        };
        Ok(Self {
            moves: open("moves.jsonl")?,
            levels: open("levels.jsonl")?,
            display: open("display.jsonl")?,
            tail: None,
        })
    }
    fn level(&mut self, row: Row) -> Result<()> {
        if !self.tail.as_mut().is_some_and(|last| last.absorb(&row))
            && let Some(last) = self.tail.replace(row)
        {
            line(&mut self.levels, &last)?
        }
        Ok(())
    }
    fn change(&mut self, e: &Event) -> Result<()> {
        line(&mut self.moves, e)?;
        // The same sequence can go on after a dropout.
        if e.change.op == Op::Resume
            && let Some(row) = self.tail.take()
        {
            line(&mut self.levels, &row)?
        }
        Ok(())
    }
    fn finish(mut self, frames: u64) -> Result<()> {
        if let Some(mut row) = self.tail.filter(|r| r.at < frames) {
            row.n = row.n.min((frames - row.at).min(u32::MAX.into()) as u32);
            line(&mut self.levels, &row)?;
        }
        self.moves.flush()?;
        self.levels.flush()?;
        self.display.flush()?;
        Ok(())
    }
}

/// The stereo WAV files. Automatic takes keep back trailing silence until
/// there is sound after it.
struct Master {
    wav: hound::WavWriter<BufWriter<sparse::Sparse>>,
    part: u32,
    directory: PathBuf,
    keep_back: bool,
    held: u64,
    /// Only on a drive that stores silence.
    ahead: Option<sparse::Ahead>,
}
type Wav = hound::WavWriter<BufWriter<sparse::Sparse>>;
impl Master {
    fn open(path: PathBuf) -> Result<(Wav, Option<sparse::Ahead>)> {
        let (file, ahead) = sparse::Sparse::new(File::create(path)?)?;
        let wav = hound::WavWriter::new(
            BufWriter::with_capacity(IO_BUFFER, file),
            hound::WavSpec {
                channels: 2,
                sample_rate: RATE,
                bits_per_sample: 32,
                sample_format: hound::SampleFormat::Float,
            },
        )?;
        Ok((wav, ahead))
    }
    fn new(directory: PathBuf, keep_back: bool) -> Result<Self> {
        let (wav, ahead) = Self::open(directory.join("master.wav"))?;
        Ok(Self {
            wav,
            ahead,
            part: 1,
            directory,
            keep_back,
            held: 0,
        })
    }
    fn write(&mut self, samples: &[Stereo]) -> Result<()> {
        let sound = if self.keep_back {
            samples.iter().rposition(|s| *s != [0.; 2]).map(|i| i + 1)
        } else {
            Some(samples.len())
        };
        if let Some(n) = sound {
            self.release(0)?;
            self.put(&samples[..n])?;
        }
        self.held += (samples.len() - sound.unwrap_or(0)) as u64;
        self.prepare(0);
        Ok(())
    }
    /// Let a drive that stores silence write what is kept back, and `more`
    /// frames after it, now rather than all at once when the sound returns.
    // ponytail: only up to the end of this file. Silence across the 4 GB
    // limit is written when the sound returns; open the next file early if
    // that ever fills the queue.
    fn prepare(&mut self, more: u64) {
        if let Some(ahead) = &mut self.ahead {
            let frames = u64::from(self.wav.duration()) + self.held + more;
            // Only a head start. A real fault shows when the sound is written.
            let _ = ahead.fill(frames.min(PIECE_FRAMES) * 8);
        }
    }
    fn silence(&mut self, n: u64) -> Result<()> {
        self.held += n;
        if !self.keep_back {
            self.release(0)?;
        }
        Ok(())
    }
    /// Write the silence kept back, except for the last `drop` frames.
    fn release(&mut self, drop: u64) -> Result<()> {
        let mut left = self.held.saturating_sub(drop);
        self.held = 0;
        while left > 0 {
            let n = left.min(FRAMES as u64);
            self.put(&[[0.; 2]; FRAMES][..n as usize])?;
            left -= n;
        }
        Ok(())
    }
    fn put(&mut self, samples: &[Stereo]) -> Result<()> {
        // Keep every RIFF header below its 32-bit byte limit.
        if u64::from(self.wav.duration()) + samples.len() as u64 > PIECE_FRAMES {
            self.part += 1;
            let path = self.directory.join(format!("master-{}.wav", self.part));
            let (wav, ahead) = Self::open(path)?;
            self.ahead = ahead;
            std::mem::replace(&mut self.wav, wav).finalize()?;
        }
        for s in samples {
            // Negative zero is silence too. Adding zero clears its sign bit.
            self.wav.write_sample(s[0] + 0.)?;
            self.wav.write_sample(s[1] + 0.)?;
        }
        Ok(())
    }
}
fn line(file: &mut BufWriter<File>, value: &impl Serialize) -> Result<()> {
    serde_json::to_writer(&mut *file, value)?;
    file.write_all(b"\n")?;
    Ok(())
}
/// To a file that most recordings never need.
fn append(file: &mut Option<BufWriter<File>>, path: &Path, value: &impl Serialize) -> Result<()> {
    let file = match file {
        Some(file) => file,
        None => file.insert(BufWriter::with_capacity(IO_BUFFER, File::create(path)?)),
    };
    line(file, value)
}
fn flush_size(file: &mut BufWriter<File>) -> Result<u64> {
    file.flush()?;
    Ok(file.get_ref().metadata()?.len())
}

// Keep checkpoints small even after a long set. Only the disk worker owns
// this temporary log. A failed metadata write must not stop the master WAV.
struct PhraseJournal {
    pending: Option<Receiver<PhraseSnapshot>>,
    bytes: u64,
}
impl PhraseJournal {
    fn checkpoint(&mut self, directory: &Path) -> u64 {
        if let Some(rx) = &self.pending
            && !rx.is_empty()
        {
            match Self::append(&directory.join("phrases.jsonl"), rx) {
                Ok(bytes) => self.bytes = bytes,
                // Never commit a prefix containing a partially written line.
                Err(_) => self.pending = None,
            }
        }
        self.bytes
    }
    fn append(path: &Path, rx: &Receiver<PhraseSnapshot>) -> Result<u64> {
        let mut file = BufWriter::new(File::options().create(true).append(true).open(path)?);
        for p in rx.try_iter().take(rx.len()) {
            line(&mut file, &p)?;
        }
        flush_size(&mut file)
    }
}
