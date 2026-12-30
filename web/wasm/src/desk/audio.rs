//! Clips, device routing and capture on the audio thread.
use super::*;

impl Desk {
    /// Waveforms of clips this tab holds; a library row is decoded only
    /// when it is loaded.
    pub fn waveform(&self, id: Id) -> Result<Vec<u8>> {
        let own = self.core.lib.cached(id);
        let clip = own.or_else(|| self.core.clip(id));
        Ok(clip.context("Load this track to see its waveform")?.wave())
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
    pub fn clip_end(&mut self, id: Id, wave: &[u8], analysis: &[u8]) -> Result<()> {
        let data = self.incoming.take().context("No clip arriving")?;
        ensure!(data.len() == data.capacity(), "Audio incomplete");
        #[derive(serde::Deserialize)]
        struct Borrowed {
            borrowed: Entry,
            side: usize,
            analysis: Option<rhythm::Analysis>,
        }
        if let Ok(offer) = serde_json::from_slice::<Borrowed>(analysis) {
            ensure!(
                self.core.mode.lock().session()?.status.lock().role == Actor::Solo,
                "Friend playback is for solo decks"
            );
            let mut entry = offer.borrowed;
            let clip = Clip::with_wave(entry.id, data, wave)?;
            if let Some(marks) = offer
                .analysis
                .and_then(|a| self.core.lib.borrowed_grid(&entry, a))
            {
                entry.marks = marks;
                entry.has_grid = true;
            }
            self.core
                .lib
                .offer_borrowed(offer.side, entry, Arc::new(clip), id)?;
            return Ok(());
        }
        // A visit may have ended while the page was transferring slices.
        ensure!(
            self.core.lib.entries.read().contains_key(&id),
            "Track no longer available"
        );
        let clip = Clip::with_wave(id, data, wave)?;
        let lib = &self.core.lib;
        lib.release();
        lib.measured(id, serde_json::from_slice(analysis)?);
        self.restore_samples(id, Some(&clip));
        lib.remember(Arc::new(clip));
        self.pump(None);
        Ok(())
    }

    /// The browser owns the WAV decoder. Check its local route on the audio
    /// thread, including a room still being joined and a muted playing deck.
    pub fn preview_level(&self, phones: bool) -> f32 {
        if phones != self.separate {
            return -1.;
        }
        let mode = self.core.mode.lock();
        let Ok(s) = mode.session() else { return -1. };
        if phones {
            return s.live.lock().mix.phones.level;
        }
        {
            let status = s.status.lock();
            if self.joining.is_some()
                || s.net().is_some()
                || status.role != Actor::Solo
                || status.group.is_some()
            {
                return -1.;
            }
        }
        let live = s.live.lock();
        if live.idle_for_clip() {
            live.mix.board.master * self.core.preferences.get().speakers
        } else {
            -1.
        }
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

    pub(super) fn route_audio(&mut self) {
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
