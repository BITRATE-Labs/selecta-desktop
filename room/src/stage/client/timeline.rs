//! The live mixer, clock confirmation and catch-up between messages.
use super::*;
impl Client {
    pub(super) fn speak(&mut self, link: &SessionLink, (at, voice): Speech) -> Result<()> {
        let s = Spoken::new(at, &voice, &mut self.coder);
        if self.transfer.barrier || !self.status.lock().online {
            return Ok(());
        }
        link.control.send(&Msg::Voice(s))
    }
    /// The room's audience mic, to every mix this computer makes.
    pub(super) fn hear(&mut self, s: Spoken) -> Result<()> {
        clock::keep(&mut self.transfer.spoken, s.clone());
        if let Some(r) = &mut self.replay {
            r.voice.push(s.clone());
        }
        if let Some((.., w)) = &mut self.warm {
            w.mix.hear(s);
        } else if !self.syncing {
            let mut l = self.live.lock();
            self.ahead.hear(&mut l, s)?;
        }
        Ok(())
    }
    /// Send each held continuous move once its control's interval is over,
    /// or all of them. Never one held across a drop: `linked` clears them.
    pub(super) fn settle(&mut self, link: &SessionLink, all: bool) {
        let now = self.now();
        let live = self.status.lock().online && !self.transfer.barrier;
        let mut due = vec![];
        self.settling.retain_mut(|s| {
            if !live {
                s.3 = None
            } else if (all || now - s.2 >= spacing(s.0))
                && let Some(m) = s.3.take()
            {
                due.push(m);
                s.2 = now;
            }
            s.3.is_some() || now - s.2 < spacing(s.0)
        });
        // A wheel that came back to where it was has not moved.
        for m in due
            .into_iter()
            .filter(|m| m.op != Op::Wheel || m.value != 0.)
        {
            if let Err(e) = self.action(link, Local::Change(Box::new(m), Delivery::Once)) {
                self.notice(e)
            }
        }
    }
    /// One message or audio page from the room, or the end of a socket.
    pub(super) fn input(
        &mut self,
        link: &mut SessionLink,
        net: &mut Receiver<Input>,
        m: Input,
    ) -> Result<()> {
        match m {
            Input::Json(n, m) if n == link.pair => match *m {
                Msg::Bridge(msg) => self.cross(link, net, *msg)?,
                m => self.message(link, m)?,
            },
            Input::Page(n, b, digest) if n == link.pair => self.receive_page(link, b, digest)?,
            Input::Download(n, audio) if n == link.pair => self.downloaded(link, audio)?,
            Input::End(n) if n == link.pair => bail!("Connection lost"),
            _ => {}
        }
        Ok(())
    }
    /// One bounded step of the join's warm-up, chasing the newest pulse. It
    /// goes live only once at that pulse, never at a frame already behind.
    pub(super) fn chase(&mut self, link: &SessionLink) -> Result<()> {
        let now = self.now();
        let Some((pair, since, slow, w)) = &mut self.warm else {
            return Ok(());
        };
        // A move can land after the newest pulse. Replay it too, or the
        // next one arrives out of order.
        let last = w.history.back().map_or(0, |m| m.event.at);
        w.target = w.target.max(self.buffer_at).max(last);
        if !*slow && now - *since > 15_000. {
            // This computer may mix slower than the room plays.
            *slow = true;
            crate::log(format!(
                "room: still catching up after {:.0} s, {:.1} s behind",
                (now - *since) / 1000.,
                w.target.saturating_sub(w.mix.frame) as f64 / f64::from(RATE)
            ));
        }
        if *slow {
            self.lag.1 = self.lag.1.max(w.target.saturating_sub(w.mix.frame));
        }
        if *pair == link.pair && w.step(WARM_STEP, &self.clips)? && w.target >= self.buffer_at {
            let (pair, since, _, w) = self.warm.take().unwrap();
            crate::log(format!(
                "room: caught up in {:.1} s",
                (self.now() - since) / 1000.
            ));
            self.complete(link, Done::Warm(pair, Ok(Box::new(w.mix))))?;
        }
        Ok(())
    }
    /// Mixing toward the room's time, for a join or after a stall.
    pub(super) fn busy(&self) -> bool {
        self.warm.is_some() || self.stall.since.is_some()
    }
    /// After a stalled link or sound device: mix what the room confirmed
    /// meanwhile, moves and recording included, in bounded steps while the
    /// device plays silence. Then the sound goes on at the room's time.
    pub(super) fn recover(&mut self) -> Result<()> {
        let now = self.now();
        let (stepped, counts, behind) = {
            let mut l = self.live.lock();
            let clock = l.clock.as_ref().unwrap();
            if !clock.running {
                return Ok(());
            }
            let behind = clock.through.saturating_sub(l.mix.frame + clock.target);
            let mut left = WARM_STEP;
            while left > 0 {
                let n = l.recover_confirmed_chunk() as u64;
                if n == 0 {
                    break;
                }
                left = left.saturating_sub(n);
                // Let the device acquire the mixer between small blocks.
                parking_lot::lock_api::MutexGuard::bump(&mut l);
            }
            let clock = l.clock.as_ref().unwrap();
            (left < WARM_STEP, [clock.held, clock.recovered], behind)
        };
        self.lag.1 = self.lag.1.max(behind);
        let s = &mut self.stall;
        s.since = stepped.then(|| s.since.unwrap_or(now));
        let stalled = counts != s.counts;
        s.counts = counts;
        if stalled {
            let from = s.seen.map_or(now, |(from, _)| from);
            s.seen = Some((from, now));
            s.behind = s.behind.max(behind);
            if now - from >= STALL_LOG_MS {
                s.report("not over yet");
            }
        } else if s.seen.is_some_and(|(_, to)| now - to >= 1000.) {
            s.report("recovered");
        }
        ensure!(
            s.since.is_none_or(|t| now - t < CATCH_UP_MS),
            InterruptionKind::OutputBehind
        );
        Ok(())
    }
    pub(super) fn periodic(&mut self) -> Result<()> {
        self.recover()?;
        if !self.syncing
            && let Some(old) = self.ahead.step(&self.live)?
        {
            self.retire(old);
        }
        if self.now() - self.last_progress >= 120. {
            self.last_progress = self.now();
            self.measure()?;
            self.start_replay();
        }
        Ok(())
    }
    pub(super) fn note_mix(&self) {
        let mut live = self.live.lock();
        let now = live.mix.frame;
        if let Some(rec) = &mut live.recorder
            && rec.replay
        {
            let status = self.status.lock();
            let group = status.group.as_ref().unwrap();
            group.remember(rec, now);
            for id in group.decks.iter().flatten().map(|d| d.card.id) {
                if let Some(spec) = self.specs.values().find(|s| s.id == id) {
                    rec.previews.entry(id).or_insert_with(|| spec.peaks.clone());
                }
            }
        }
    }
    /// How long the control socket has been silent, once that is a stall.
    pub(super) fn silent(&self) -> f64 {
        Some(self.now() - self.heard)
            .filter(|ms| *ms >= SILENT_MS)
            .unwrap_or(0.)
    }
    pub(super) fn measure(&mut self) -> Result<()> {
        let l = self.live.lock();
        let g = l.clock.as_ref().unwrap();
        let ahead = g.through.saturating_sub(l.mix.frame);
        let (running, gaps, held, ppm) = (g.running, g.gaps, g.held, (g.ratio() - 1.) * 1e6);
        let waits = g.waits;
        let during_play = g.during_play;
        let waiting_for_timing = g.waiting_for_timing();
        let recovered = g.recovered;
        drop(l);
        let mut s = self.status.lock();
        let v = s.group.as_mut().unwrap();
        // Browser rooms supply their own monotonic clock. std::time::Instant traps in WASM.
        v.expire_pointers(self.now());
        v.expire_annotations(self.now());
        v.gaps = gaps;
        v.waiting_for_timing = waiting_for_timing;
        v.waits.clear();
        v.waits
            .extend(waits.into_iter().take_while(|item| item.frames > 0));
        v.during_play = during_play;
        v.recovered = recovered;
        v.held = held;
        v.misses = self.clips.values().map(|c| c.misses()).sum();
        v.stalled_ms = (self.stalled + self.silent()) as u64;
        v.buffer_ms = ahead as f64 / 48.;
        if self.now() - self.lag.0 >= 1000. {
            v.behind_ms = self.lag.1 / 48;
            self.lag = (self.now(), 0);
        }
        v.correction = ppm;
        ensure!(
            !running || self.now() - self.last_pulse < PAUSED_MS,
            InterruptionKind::ClockPaused
        );
        Ok(())
    }
}
