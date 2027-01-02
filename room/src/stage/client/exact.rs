//! Every DJ in a room hears the same mix, sample for sample. A join long
//! into the set goes live on a settled copy (`Warm::skip`), which is only
//! close to it. The exact mix is made on a worker, from the room's moves, and
//! takes over once it has caught up with the live one. The worker races the
//! room, so it has normal priority: below that, a game or a stream that fills
//! the processor held it up for over a minute at a time.
//! A web page goes live on far less, with only the audio around each playhead
//! and the room's last moves, and has no worker. Once live it asks for the
//! older moves and voice. With those and all the audio pages, it mixes the
//! exact mix a little per audio callback.
use super::*;

/// Mixed per step on the worker. New moves and tracks reach it in between.
const CHUNK: u64 = 10 * RATE as u64;
/// Mixed per audio callback in a page, which must also mix what it plays:
/// three times as fast as the room plays.
const PAGE_CHUNK: u64 = 4 * 128;

fn whole(c: &Clip) -> bool {
    (0..c.frames().div_ceil(PAGE)).all(|i| c.page(i).is_some())
}

/// Start at the oldest track still in the room, as a fresh arrival would.
fn retained(mirror: &VecDeque<Move>, clips: &Clips, at: u64) -> rejoin::Warm {
    let loaded = |m: &Move| m.slots.iter().flatten().any(|k| clips.contains_key(k));
    let from = mirror
        .iter()
        .position(loaded)
        .unwrap_or_else(|| mirror.len().saturating_sub(1));
    rejoin::Warm::new(mirror.range(from..).cloned().collect(), at)
}

/// What a page still needs before it can begin the exact mix.
#[derive(Default)]
pub(super) struct Older {
    /// The exact mix from before a drop needs only the moves since.
    kept: Option<Box<Mixer>>,
    /// The clock and the move it was asked to go back from.
    asked: Option<(u64, u64)>,
    all: bool,
}
/// The voice between the start of a page's replay and the preroll it heard
/// when it joined. Only the replay gets these pieces.
struct PastVoice {
    from: u64,
    until: u64,
    asked: Option<u64>,
}
pub(super) struct Replay {
    pub pair: u64,
    /// The mix to begin with, until the join is live. In a page, the mix
    /// between two callbacks.
    pub first: Option<Box<rejoin::Warm>>,
    /// Moves since its last step began.
    pub moves: Vec<Move>,
    pub voice: Vec<Spoken>,
    past: Option<PastVoice>,
    /// Also the tracks the room has let go of since.
    pub clips: Clips,
    /// Tracks a page still downloads. It starts when it has them.
    missing: Vec<Key>,
    /// A desktop plays on what is around each playhead. Only the exact replay
    /// waits for earlier audio, and only for pages the room actually used.
    backfill: media::Backfill,
    since: f64,
}
impl Client {
    /// A desktop join: the mixer to go live with. If the exact mix is too far
    /// behind, that is a settled copy, and `replay` holds the exact one.
    pub(super) fn join(
        &mut self,
        pair: u64,
        history: Vec<Move>,
        t: u64,
        backfill: media::Backfill,
    ) -> Result<rejoin::Warm> {
        ensure!(backfill.len() <= DECKS, "Too many tracks in the replay");
        for (key, ranges) in &backfill {
            let clip = self.clips.get(key).context("Unknown track in the replay")?;
            let mut last = 0;
            for &[start, end] in ranges {
                ensure!(
                    last <= start && start < end && end <= clip.frames().div_ceil(PAGE),
                    "Invalid replay range"
                );
                last = end;
            }
        }
        let exact = self
            .keep()
            .and_then(|mix| resume(mix, &history, t))
            .unwrap_or_else(|| rejoin::Warm::new(history.clone(), t));
        if backfill.is_empty() && t <= exact.mix.frame + rejoin::SETTLE {
            return Ok(exact);
        }
        // While earlier audio is on its way, only what is around each
        // playhead is sure to be here.
        let preroll = if backfill.is_empty() {
            rejoin::SETTLE
        } else {
            PAGE as u64
        };
        self.replay = Some(Replay {
            pair,
            first: Some(Box::new(exact)),
            moves: vec![],
            voice: vec![],
            past: None,
            clips: self.clips.clone(),
            missing: vec![],
            backfill,
            since: self.now(),
        });
        let mut w = rejoin::Warm::new(history, t);
        w.skip(preroll, &self.clips)?;
        Ok(w)
    }
    /// Start once, when both the live mix and every older page are ready.
    /// A local copy can supply all the pages without a download.
    pub(super) fn start_replay(&mut self) {
        if self.syncing || self.polled {
            return;
        }
        let Some(r) = &mut self.replay else { return };
        if r.first.is_none() {
            return;
        }
        media::remaining(&mut r.backfill, |key, page| {
            r.clips[&key].page(page).is_some()
        });
        if r.backfill
            .iter()
            .any(|(key, _)| !self.clips.contains_key(key))
        {
            // The room released a track before its earlier audio arrived.
            // The mirror already includes every move since admission.
            r.backfill.retain(|(key, _)| self.clips.contains_key(key));
            r.clips = self.clips.clone();
            r.moves.clear();
            r.voice = self.transfer.spoken.iter().cloned().collect();
            let at = self.live.lock().mix.frame;
            r.first = Some(Box::new(retained(&self.transfer.mirror, &r.clips, at)));
        }
        if r.backfill.is_empty()
            && let Some(w) = r.first.take()
        {
            self.replayed(Ok(w));
        }
    }
    /// A page's join, on what it has now. See `Older` for the rest.
    pub(super) fn page_join(&mut self, history: Vec<Move>, t: u64) -> Result<rejoin::Warm> {
        self.older = Some(Older {
            kept: self.keep(),
            ..Older::default()
        });
        let mut w = rejoin::Warm::new(history, t);
        w.skip(PAGE as u64, &self.clips)?;
        Ok(w)
    }
    /// The room let go of a track. The exact mix may not have played it yet.
    pub(super) fn forgotten(&mut self, key: Key, clip: Arc<Clip>) {
        let Some(r) = &mut self.replay else { return };
        let part = r.missing.contains(&key) && !whole(&clip);
        r.clips.insert(key, clip);
        if part {
            // Begin again from the oldest track still here, as a DJ who joins
            // now would.
            self.replay = None;
            self.older = Some(Older {
                all: true,
                ..Older::default()
            });
        } else if self.polled && r.clips.len() > self.clips.len() + DECKS {
            // A computer that mixes no faster than the room plays never gets
            // there. The tracks of a whole night would fill the page's memory.
            crate::log("room: no exact mix, it stays too far behind".into());
            self.replay = None;
        }
    }
    /// Older moves a page asked for. None, or not the ones before its first,
    /// means the clock has no more.
    pub(super) fn older(&mut self, part: Vec<Move>) {
        let mirror = &mut self.transfer.mirror;
        let Some(o) = &mut self.older else { return };
        let first = mirror.front().map(|m| m.event.seq);
        if part.last().map(|m| m.event.seq + 1) == first {
            part.into_iter().rev().for_each(|m| mirror.push_front(m));
        } else {
            o.all = true;
        }
    }
    /// Put each reply straight into the replay in time order. The page never
    /// has to copy five minutes of speech into a mixer in a single callback.
    pub(super) fn past_voice(&mut self, part: Vec<Spoken>) {
        let Some(r) = &mut self.replay else { return };
        let (Some(past), Some(w)) = (&mut r.past, &mut r.first) else {
            return;
        };
        let from = past.from;
        for s in part {
            if s.end() > past.from && s.at < past.until {
                past.from = s.end();
                w.mix.hear(s);
            }
        }
        if past.from == from || past.from >= past.until {
            r.past = None;
        } else {
            past.asked = None;
        }
    }
    /// A page's share of the exact mix, once per audio callback.
    pub(super) fn replay_step(&mut self, link: &SessionLink) -> Result<()> {
        if self.syncing || self.stall.since.is_some() {
            return Ok(());
        }
        if self.older.is_some() {
            return self.begin(link);
        }
        if let Some(past) = self.replay.as_mut().and_then(|r| r.past.as_mut()) {
            if past.asked.replace(link.pair) != Some(link.pair) {
                link.control.send(&Msg::PastVoice {
                    from: past.from,
                    until: past.until,
                })?;
            }
            return Ok(());
        }
        if let Some(w) = self.replay.as_mut().and_then(|r| r.first.take()) {
            self.replayed(Ok(w));
        }
        Ok(())
    }
    /// Ask for older moves, or begin once they are here.
    fn begin(&mut self, link: &SessionLink) -> Result<()> {
        let mirror = &mut self.transfer.mirror;
        let (Some(o), Some(first)) = (&mut self.older, mirror.front().map(|m| m.event.seq)) else {
            return Ok(());
        };
        let t = self.live.lock().mix.frame;
        let w = if let Some(mix) = o.kept.take_if(|m| m.seq >= first) {
            resume(mix, mirror.make_contiguous(), t)
        } else if o.all {
            Some(retained(mirror, &self.clips, t))
        } else {
            if o.asked.replace((link.pair, first)) != Some((link.pair, first)) {
                link.control.send(&Msg::Older(first))?;
            }
            None
        };
        let Some(w) = w else { return Ok(()) };
        let played = |k: &&Key| mirror.iter().any(|m| m.slots.contains(&Some(**k)));
        let from = w.mix.frame;
        let until = self.transfer.spoken.front().map_or(t, |s| s.at);
        let mic =
            w.mix.board.mic.is_some() || w.history.iter().any(|m| m.event.board.mic.is_some());
        let past = (mic && from < until).then_some(PastVoice {
            from,
            until,
            asked: None,
        });
        self.older = None;
        self.replay = Some(Replay {
            pair: link.pair,
            first: Some(Box::new(w)),
            moves: vec![],
            voice: self.transfer.spoken.iter().cloned().collect(),
            past,
            clips: self.clips.clone(),
            missing: self.clips.keys().filter(played).copied().collect(),
            backfill: vec![],
            since: self.now(),
        });
        Ok(())
    }
    /// The exact mix this computer had when it lost the room.
    fn keep(&mut self) -> Option<Box<Mixer>> {
        // The clock has stopped. Keep showing the decks while the old
        // mixer catches up, but allocate its replacement outside the lock.
        let kept = self.kept.take();
        self.live.lock().exact.take()?;
        // The device may have played on past what the room confirmed.
        if let Some(mut sure) = kept {
            sure.clear_queue();
            return Some(sure);
        }
        let mut mix = Box::<Mixer>::default();
        {
            let mut l = self.live.lock();
            mix.frame = l.mix.frame;
            mix.seq = l.mix.seq;
            mix.board = l.mix.board;
            mix.phones = l.mix.phones;
            mix.clips = l.mix.clips.clone();
            std::mem::swap(&mut l.mix, &mut *mix);
        }
        mix.clear_queue();
        Some(mix)
    }
    /// The exact mix after a step: mix on, or take it over. Without it, the
    /// settled mix plays on.
    pub(super) fn replayed(&mut self, w: Result<Box<rejoin::Warm>>) {
        if let Err(e) = w.and_then(|w| self.replay_on(w)) {
            self.replay = None;
            crate::log(format!("room: no exact mix after this join: {e}"));
        }
    }
    fn replay_on(&mut self, mut w: Box<rejoin::Warm>) -> Result<()> {
        let r = self.replay.as_mut().context("no join to finish")?;
        w.history.extend(r.moves.drain(..));
        r.voice.drain(..).for_each(|s| w.mix.hear(s));
        r.clips
            .extend(self.clips.iter().map(|(k, c)| (*k, c.clone())));
        // What was played past the last confirmed frame is only a guess.
        w.target = match self.ahead.frame() {
            Some(at) => at,
            None => self.live.lock().mix.frame,
        };
        if self.polled {
            let clips = &r.clips;
            r.missing
                .retain(|k| clips.get(k).is_some_and(|c| !whole(c)));
            if !r.missing.is_empty() || w.target > w.mix.frame + PAGE_CHUNK {
                if r.missing.is_empty() {
                    w.step(PAGE_CHUNK, &r.clips)?;
                }
                r.first = Some(w);
                return Ok(());
            }
        } else if w.target > w.mix.frame + WARM_STEP {
            let (pair, clips, done) = (r.pair, r.clips.clone(), self.done.clone());
            thread::Builder::new()
                .name("room-exact".into())
                .spawn(move || {
                    let result = w.step(CHUNK, &clips).map(|_| w);
                    let _ = done.send(Done::Exact(pair, result));
                })?;
            return Ok(());
        }
        w.step(u64::MAX, &r.clips)?;
        let settled = if self.ahead.frame().is_some() {
            self.ahead.become_exact(w.mix)?
        } else {
            // What the device played during that step, and no more.
            let mut l = self.live.lock();
            l.at_boundary();
            w.target = l.mix.frame;
            w.step(u64::MAX, &r.clips)?;
            l.become_exact(w.mix)?
        };
        let since = r.since;
        self.replay = None;
        self.retire(settled);
        crate::log(format!(
            "room: exact mix {:.1} s after joining",
            (self.now() - since) / 1000.
        ));
        Ok(())
    }
}
/// A rejoin goes on from the exact mix it had, if the room still has every
/// move since.
fn resume(mix: Box<Mixer>, history: &[Move], t: u64) -> Option<rejoin::Warm> {
    let edits = |b: &Board| b.decks.map(|d| (d.id, d.rev, d.starts));
    let i = history.iter().position(|m| m.event.seq == mix.seq)?;
    let same = history[i].event.at <= mix.frame
        && mix.frame <= t
        && edits(&history[i].event.board) == edits(&mix.board)
        && history.get(i + 1).is_none_or(|m| m.event.at >= mix.frame);
    same.then(|| rejoin::Warm {
        mix: *mix,
        history: history[i + 1..].iter().cloned().collect(),
        target: t,
    })
}
