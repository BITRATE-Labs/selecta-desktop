//! Reconstruct a replay from the recorded controls, state and audio sources.
use super::*;

impl Player {
    fn empty(history: Arc<History>, clips: HashMap<Id, Arc<Clip>>) -> Self {
        Self {
            set_range: None,
            clip: Default::default(),
            preview_phones: Phones::default().level,
            spectrum: Default::default(),
            master: None,
            output_interrupted: false,
            history,
            playing: false,
            cursor: 0,
            seeks: 0,
            clips,
            mix: Default::default(),
            next: 0,
            mark: 0,
        }
    }
    pub fn new(history: Arc<History>, clips: HashMap<Id, Arc<Clip>>) -> Self {
        let mut p = Self::empty(history, clips);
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
    /// Start from the stereo recording. The recorded controls and timeline
    /// remain available without decoding every original file in the set.
    pub fn recorded(history: Arc<History>, path: &Path, focus: u64) -> Result<Self> {
        let mut p = Self::empty(history, HashMap::new());
        p.cursor = focus.min(p.history.info.frames.saturating_sub(1));
        p.use_master(path)?;
        Ok(p)
    }

    /// Start listening without parsing the event logs. Only a complete
    /// master can take this route. Even a silent gap needs meter evidence.
    pub fn listen_first(root: &Path, favorite: Option<u64>) -> Result<Self> {
        let history = Arc::new(History::header(root)?);
        let focus = favorite.filter(|&t| t < history.info.frames).unwrap_or(0);
        Self::recorded(history, &root.join("master.wav"), focus)
    }

    /// Attaching controls must leave the current audio page, seek counter,
    /// selection and transport exactly where the listener has put them.
    pub fn attach_timeline(&mut self, history: Arc<History>) -> Result<()> {
        let (old, new) = (&self.history.info, &history.info);
        ensure!(
            self.from_master()
                && !self.history.has_timeline()
                && history.has_timeline()
                && new.wav
                && old.frames == new.frames
                && old.started == new.started
                && old.version == new.version
                && old.actor == new.actor,
            "The recording changed. Open it again."
        );
        self.history = history;
        Ok(())
    }

    pub fn use_master(&mut self, path: &Path) -> Result<()> {
        ensure!(self.history.info.wav, "Master recording was disabled");
        self.master = Some(stream::Stream::open(
            path,
            &self.history,
            u32::try_from(self.cursor)?,
        )?);
        Ok(())
    }
    pub fn buffering(&self) -> bool {
        self.playing && self.master.as_ref().is_some_and(|m| m.buffering)
    }
    pub fn playback_issue(&self) -> Option<&'static str> {
        self.master.as_ref().and_then(|m| m.issue).or_else(|| {
            self.output_interrupted.then_some(
                "Playback paused when the output disconnected. Check Audio and press Listen.",
            )
        })
    }
    /// Keep the reason after a device reconnects, until playback resumes.
    pub fn interrupt_output(&mut self) {
        self.output_interrupted |= self.playing;
        self.playing = false;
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
    /// With recorded audio, only the visible decks need original edits.
    pub fn displayed_edits(&self) -> [Option<Id>; DECKS] {
        let view = self.history.inspect(self.cursor);
        view.displayed
            .map_or(view.sound, |s| s.board)
            .decks
            .map(|d| d.ready().then_some(d.id))
    }
    /// Return displaced audio to the caller for disposal outside the player lock.
    pub fn show_edit(&mut self, clip: Arc<Clip>) -> Vec<Arc<Clip>> {
        if !self.from_master() {
            return vec![clip];
        }
        let visible = self.displayed_edits();
        let mut old = self
            .clips
            .extract_if(|id, _| !visible.contains(&Some(*id)))
            .map(|(_, c)| c)
            .collect::<Vec<_>>();
        if !visible.contains(&Some(clip.id)) {
            old.push(clip);
        } else if let Some(replaced) = self.clips.insert(clip.id, clip) {
            old.push(replaced);
        }
        old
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
        if let Some(master) = &mut self.master {
            master.seek(t as u32);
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
        let voice = &self.history.voice;
        for s in &voice[voice.partition_point(|s| s.end() <= self.cursor)..] {
            self.mix.hear(s.clone());
        }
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
        if self.playing {
            self.output_interrupted = false;
        }
        // A seek outside the selected set still allows review of the original.
        if self.playing && self.clip.on_main() {
            self.clip.cancel();
        }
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
            && let Some(audio) = &mut self.master
        {
            self.cursor += audio.render(self.cursor as u32, block) as u64;
            if audio.issue.is_some() {
                self.playing = false;
            }
        } else if self.playing {
            self.generate(block)
        } else {
            block.fill(Output::default())
        }
        if self.cursor >= stop {
            self.playing = false;
        }
        self.spectrum.write(out);
        for frame in out.iter_mut() {
            frame.booth = frame.master;
        }
        // No recorded cue bus. A local clip may use the physical headphones.
        for frame in out.iter_mut() {
            frame.phones = [0.; 2];
        }
        let level = if self.clip.on_phones() {
            self.preview_phones
        } else {
            1.
        };
        self.clip.mix(out, level);
    }
    pub fn retry(&self) -> Result<Live> {
        Self::retry_at(&self.history, self.cursor, &self.clips)
    }
    pub fn retry_at(
        history: &History,
        cursor: u64,
        clips: &HashMap<Id, Arc<Clip>>,
    ) -> Result<Live> {
        let mut live = Live::default();
        let snap = history.inspect(cursor);
        for (i, d) in snap.sound.decks.iter().enumerate() {
            if d.ready() {
                let clip = clips
                    .get(&d.id)
                    .context("Re-import the exact local edit to retry")?;
                ensure!(clip.data.len() == d.length, "Edit length mismatch");
                live.mix
                    .board
                    .apply(Actor::Solo, Change::select(i, d.id, d.marks, 1))?;
                let c = Change::new(i, Op::Ready, d.length as f64).on(&live.mix.board.decks[i]);
                live.mix.board.apply(Actor::System, c)?;
                live.mix.board.decks[i].match_gain = d.match_gain;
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
