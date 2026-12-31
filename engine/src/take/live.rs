//! Live callbacks keep timing, master output and local previews separate.
use super::*;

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
            ListenSource::File { offset, .. } => self.at + offset,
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
        if let ListenSource::Cue(cue) | ListenSource::LibraryCue(cue) = self.kind {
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
    /// A saved recording has no business on the main output during a set.
    /// Auto record may be armed. This local monitor cannot trigger it.
    pub fn idle_for_clip(&self) -> bool {
        self.idle_for_preview()
            && self.recorder.is_none()
            && self.master_send.is_none()
            && self.stream_send.is_none()
            && self.mic_send.is_none()
            && self.mix.board.mic.is_none()
            && !self.loud
            && self
                .audition
                .as_ref()
                .is_none_or(|p| p.position().is_none())
            && self
                .drop_preview
                .as_ref()
                .is_none_or(|p| p.position().is_none())
            && self.pending_drop.is_none()
    }
    pub fn listen_to_cue(&mut self, p: CuePreview) -> Result<()> {
        ensure!(p.side < DECKS, "Choose a deck");
        let d = &self.mix.board.decks[p.side];
        ensure!(
            d.ready() && d.rev == p.rev && d.id == p.id && (p.at as usize) < d.length,
            "The deck changed. Choose the cue again"
        );
        let clip = self.mix.clips[p.side]
            .as_ref()
            .filter(|c| c.id == p.id && c.data.len() == d.length)
            .context("Wait for the local track to load")?
            .clone();
        self.preview_cue(p, clip, ListenSource::Cue(p))
    }
    pub fn listen_to_library_cue(&mut self, p: CuePreview, clip: Arc<Clip>) -> Result<()> {
        ensure!(p.rev == 0, "Reopen this file");
        self.preview_cue(p, clip, ListenSource::LibraryCue(p))
    }
    fn preview_cue(&mut self, p: CuePreview, clip: Arc<Clip>, kind: ListenSource) -> Result<()> {
        ensure!(
            self.clock.is_none(),
            "Preview auto cues in offline practice"
        );
        ensure!(
            clip.id == p.id
                && (p.at as usize) < clip.data.len()
                && p.token != 0
                && (30.0..=360.).contains(&p.bpm),
            "Choose a valid cue"
        );
        ensure!(
            p.separate || self.idle_for_preview(),
            "Separate headphones are needed during a mix"
        );
        let length = u32::try_from(clip.data.len()).context("Track is too long to preview")?;
        // Cursor playback reads the loaded clip directly. It has no pre-roll
        // or sampler duration limit and cannot change the deck transport.
        if p.from_cursor {
            self.audition = Some(Audition {
                kind,
                source: clip,
                cut: SampleCut {
                    source: p.id,
                    start: p.at,
                    end: length,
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
            end: p.at.saturating_add(bar * 3).min(length),
        };
        let mut a = Audition::new(clip, cut, p.separate)?;
        a.kind = kind;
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
            self.schedule.take_over(&e.change);
            if let Some(r) = &mut self.recorder {
                e.at = self.mix.frame;
                e.board = self.mix.heard_board();
                r.event(e);
            }
        }
        self.advance_schedule();
    }
    /// A piece of the room's voice, before the mix gets to it.
    pub fn hear(&mut self, s: Spoken) {
        if let Some(r) = &mut self.recorder {
            r.voice(&s);
        }
        self.mix.hear(s);
    }
    pub fn render(&mut self, out: &mut [Output]) {
        self.render_local(out, LineFeed::default())
    }
    pub fn render_local(&mut self, out: &mut [Output], input: LineFeed<'_>) {
        if self.clip.on_main()
            && (!self.idle_for_clip()
                || input.mic && (input.controls.mic != 0 || input.controls.mic_cue)
                || input.channels.contains(&true))
        {
            self.clip.cancel();
        }
        self.render_mix(out, input);
        // A queued play or a pad can start and finish inside this callback.
        if self.clip.on_main() && (!self.idle_for_clip() || out.iter().any(|f| f.master != [0.; 2]))
        {
            self.clip.cancel();
        }
        let level = if self.clip.on_phones() {
            self.mix.phones.level
        } else {
            self.mix.board.master
        };
        self.clip.mix(out, level);
    }

    fn send_mic(&mut self, out: &[Output], input: &LineFeed<'_>, on_air: Option<OnAir>) {
        if let Some(send) = &mut self.mic_send
            && input.mic
            && input.controls.mic != 0
            && on_air.is_some_and(|m| m.who == send.who)
        {
            send.write(self.mix.frame - out.len() as u64, out);
        }
    }

    fn send_master(&mut self, out: &[Output]) {
        if let Some(send) = &mut self.master_send {
            send.write(out);
        }
        if let Some(send) = &mut self.stream_send {
            send.write(out);
        }
    }

    fn wait_for_room(&mut self, out: &mut [Output]) -> bool {
        if let Some(clock) = &mut self.clock
            && !clock.can_render(self.mix.frame, out.len())
        {
            clock.note_wait(&self.mix, out.len(), self.recorder.is_some());
            self.stage_levels = Levels::default();
            out.fill(Output::default());
            self.ramp.apply(out, true);
            self.spectrum.write(out);
            self.send_master(out);
            if let Some(r) = &mut self.recorder {
                r.hold(out.len())
            }
            return true;
        }
        false
    }

    fn credit_plays(&mut self, row: &Row, held: [bool; DECKS], input: &LineFeed<'_>) {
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
    }

    fn mix_previews(&mut self, out: &mut [Output], idle: bool) {
        if let Some(audition) = &mut self.audition {
            if self.clock.is_some() && audition.cue().is_some() {
                audition.stopped = true;
            } else if let ListenSource::Cue(p) = audition.kind {
                let d = &self.mix.board.decks[p.side];
                if d.id != p.id || d.rev != p.rev || !d.ready() {
                    audition.stopped = true;
                }
            }
            audition.listen(out, idle, self.mix.phones.level, self.mix.board.master);
        }
        // Audition audio stays local, downstream of the recorder and master send.
        if let Some(preview) = &mut self.drop_preview {
            preview.render(&self.mix, out);
        }
    }

    fn render_slice(&mut self, out: &mut [Output], input: LineFeed<'_>) {
        if let Some(rec) = &mut self.recorder {
            rec.mark(&self.mix);
        }
        let mut row = Row::start(&self.mix, out.len());
        let held = std::array::from_fn::<_, DECKS, _>(|i| self.mix.board.decks[i].holding);
        let idle = self.audition.is_some()
            && self.idle_for_preview()
            && !self.mix.mic_wanted(&input)
            && !input.channels.iter().any(|enabled| *enabled);
        row.levels = self.mix.render_local(out, input);
        let on_air = self.mix.board.mic;
        self.send_mic(out, &input, on_air);
        self.over.apply(out);
        self.loud = row.levels.master > AUDIBLE;
        self.stage_levels = row.levels;
        self.monitor_levels.merge(row.levels);
        self.spectrum.write(out);
        self.credit_plays(&row, held, &input);
        if let Some(r) = &mut self.recorder {
            // A room can turn a mic off whose own switch is still on.
            r.open_input = on_air.is_some()
                || !self.mix.lockstep && input.mic && input.controls.mic != 0
                || (0..DECKS).any(|i| input.replacing(i));
            r.track_master(&self.mix.board, &row, input);
            r.block(row, out)
        }
        if self.clock.is_some() {
            self.ramp.apply(out, false);
        }
        self.send_master(out);
        self.mix_previews(out, idle && row.levels.master == 0.);
    }

    fn render_mix(&mut self, mut out: &mut [Output], mut input: LineFeed<'_>) {
        if self.wait_for_room(out) {
            return;
        }
        self.schedule.check_inputs(&input);
        while !out.is_empty() {
            self.at_boundary();
            if self.clip.on_main() && !self.idle_for_clip() {
                self.clip.cancel();
            }
            if self.armed.is_some()
                && self.recorder.is_none()
                && self.reaches_master()
                && let Some(mut rec) = self.armed.take()
            {
                rec.attach(&self.mix);
                self.recorder = Some(rec);
            }
            let n = self
                .mix
                .slice_len(self.schedule.limit(self.mix.frame, out.len()));
            self.render_slice(&mut out[..n], input);
            out = &mut out[n..];
            input = input.offset(n);
        }
    }
}
