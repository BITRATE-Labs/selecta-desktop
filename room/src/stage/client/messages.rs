//! Apply room clock replies to the client. Only control messages may
//! advance the ordered timeline or authorize supplying a local track.
use super::*;

impl Client {
    pub(super) fn receive_page(
        &mut self,
        link: &SessionLink,
        b: socket::Bytes,
        digest: Id,
    ) -> Result<()> {
        if let Some(copy) = timing::Report::read(&b) {
            self.timing_copy(copy);
            return Ok(());
        }
        let (key, page) = media::inspect(&b)?;
        let Some(spec) = self.specs.get(&key) else {
            return Ok(());
        };
        if media::is_wave(&b) {
            let (part, bytes) = media::wave(&b, spec)?;
            self.clips[&key].publish_wave(part, bytes)?;
            self.status.lock().group.as_mut().unwrap().received += b.len() as u64;
            return link.control.send(&Msg::Have(key, page, digest));
        }
        self.downloaded(link, media::Download::read(&b, digest)?)
    }

    pub(super) fn downloaded(&mut self, link: &SessionLink, audio: media::Download) -> Result<()> {
        let media::Download {
            key,
            page,
            digest,
            bytes: size,
            ..
        } = audio;
        let Some(spec) = self.specs.get(&key) else {
            return Ok(());
        };
        audio.check(spec)?;
        let clip = &self.clips[&key];
        if let Some(sent) = clip.page(page) {
            ensure!(
                media::digest(&media::pack(key, page, sent)) == digest,
                "Changed page"
            )
        } else {
            clip.publish(page, audio.samples)?;
            // Browser rooms run without workers. A full queue also falls
            // back to measuring here so the picture always fills in.
            if !self
                .waveforms
                .as_ref()
                .is_some_and(|tx| tx.try_send((Arc::downgrade(clip), page)).is_ok())
            {
                clip.measure(page);
            }
            let (pages, bytes) = self.fetched.entry(key).or_default();
            (*pages, *bytes) = (*pages + 1, *bytes + size);
            if *pages == spec.frames.div_ceil(PAGE) {
                obtained(&self.fetched, key, "downloaded");
            }
        }
        self.status.lock().group.as_mut().unwrap().received += size;
        link.control.send(&Msg::Have(key, page, digest))
    }

    fn timing_copy(&mut self, copy: timing::Report) {
        // Only a paired leader can send copies. Never move the
        // ordered control cursor or apply a move from this socket.
        if self.playout == Playout::Internet
            && self.welcomed
            && !self.syncing
            && copy.through > self.buffer_at
        {
            let mut live = self.live.lock();
            let seq = live.mix.accepted_sequence();
            let heard = live.mix.heard_through();
            let clock = live.clock.as_mut().unwrap();
            if clock.running
                && copy.through <= heard
                && copy.usable(self.buffer_at, clock.through, seq)
            {
                let now = self.now();
                clock.confirm(copy.through, span(now - self.last_pulse));
                self.last_pulse = now;
                drop(live);
                let mut status = self.status.lock();
                let view = status.group.as_mut().unwrap();
                view.timing_bridge_frames =
                    view.timing_bridge_frames.max(copy.through - self.buffer_at);
            }
        }
    }

    pub(super) fn message(&mut self, link: &SessionLink, msg: Msg) -> Result<()> {
        match msg {
            Msg::Welcome(who, keys, playout) => return self.welcome(link, who, &keys, playout),
            Msg::Live(_) if self.welcomed && !self.syncing => {
                let mut s = self.status.lock();
                if self.connected {
                    s.reconnects += 1
                }
                self.connected = true;
                s.online = true;
                s.group.as_mut().unwrap().phase = "In sync".into();
            }
            Msg::Roster {
                people,
                voting,
                timing,
                first_seq,
                settings,
                requests,
            } => self.roster(people, voting, timing, first_seq, settings, requests),
            Msg::Ping(t) => return link.control.send(&Msg::Pong(t)),
            Msg::AskAs(scope) => {
                let id = roles::handle(scope);
                return link.control.send(&Msg::Manage(Manage::Handle { id }));
            }
            Msg::Pulse(t) => return self.pulse(link, t),
            Msg::Commit(m) => return self.commit_event(*m),
            Msg::First(_)
            | Msg::History(_)
            | Msg::Spoken(_)
            | Msg::Voice(_)
            | Msg::CatchUp(_)
            | Msg::Settle(..) => return self.history_message(link, msg),
            Msg::Received(_)
            | Msg::Produce { .. }
            | Msg::Reject(_)
            | Msg::Prepare(_)
            | Msg::Decoded(..)
            | Msg::Forget(_)
            | Msg::Pull(..)
            | Msg::Progress { .. } => return self.track_message(link, msg),
            _ => return self.room_update(msg),
        }
        Ok(())
    }
    fn welcome(
        &mut self,
        link: &SessionLink,
        who: Actor,
        keys: &[Key],
        playout: Playout,
    ) -> Result<()> {
        self.studio_sent = Default::default();
        self.status.lock().studio = Default::default();
        self.playout = playout;
        {
            let mut s = self.status.lock();
            s.lead_ms = playout.frames() as f64 / 48.;
            // Public codes have no version suffix. Use the actual
            // leader's authenticated version after connecting.
            let g = s.group.as_mut().unwrap();
            g.network = link.control.peer.network;
            g.annotations.clear();
        }
        if who != self.role {
            self.clips.clear();
            self.specs.clear();
            self.sources.clear();
            self.streams.clear();
            self.authorized.clear();
            self.own.clear();
            self.fetched.clear();
        }
        self.fetched.retain(|k, _| keys.contains(k));
        self.resend_own();
        self.authorized.retain(|k, _| keys.contains(k));
        self.clips.retain(|k, _| keys.contains(k));
        self.specs.retain(|k, _| keys.contains(k));
        self.sources.retain(|k, _| keys.contains(k));
        self.streams.retain(|k, _| keys.contains(k));
        self.status.lock().group.as_mut().unwrap().clips.clear();
        for (&key, c) in &self.sources {
            if !self.specs.contains_key(&key) {
                link.control.send(&Msg::Publish(self.spec(key, c)))?;
            }
        }
        self.role = who;
        self.status.lock().role = who;
        self.live.lock().mic_send = Some(MicSend::new(who, self.speech.0.clone()));
        self.welcomed = true;
        self.phase("Preparing decks", false);
        Ok(())
    }
    fn roster(
        &mut self,
        people: Vec<Person>,
        voting: bool,
        timing: Leadership,
        first_seq: u64,
        settings: Settings,
        requests: Vec<Actor>,
    ) {
        self.transfer.prune(first_seq);
        let mut s = self.status.lock();
        let rtt = people
            .iter()
            .find(|p| p.role == self.role)
            .map(|p| p.rtt_ms);
        if let Some(ms) = rtt {
            s.rtt_ms = ms as f64;
        }
        let g = s.group.as_mut().unwrap();
        g.pointers.retain(|entry| {
            settings.cursors_allowed()
                && people
                    .iter()
                    .any(|p| p.live && p.connected && p.role == entry.role)
        });
        let dj = |who| {
            people
                .iter()
                .any(|p| p.role == who && p.live && p.connected && p.access != Access::Listener)
        };
        if settings.annotations != Some(true) || !dj(self.role) {
            g.annotations.clear();
            g.chat.clear();
        } else if !settings.chat_and_pins {
            g.annotations
                .retain(|entry| entry.seen_ms.is_some() && dj(entry.role));
            g.chat.clear();
        }
        if !people
            .iter()
            .any(|p| p.role == self.role && p.access == Access::Owner)
        {
            g.nevers = None;
        }
        g.people = people;
        g.timing = timing;
        g.settings = settings;
        g.requests = requests;
        if !voting {
            g.ballot = None;
        }
        drop(s);
        // Changes of path, including a leadership switch, are
        // followed by device drift correction, never a deck seek.
        if self.playout == Playout::Internet
            && let Some(ms) = rtt.filter(|ms| *ms > 0 || !self.route.remote())
        {
            let mut live = self.live.lock();
            let clock = live.clock.as_mut().unwrap();
            let target = self.playout.frames() - self.playout.transit(ms.into());
            clock.target = (3 * clock.target + target) / 4;
        }
        self.note_mix();
    }
    fn room_update(&mut self, msg: Msg) -> Result<()> {
        match msg {
            Msg::Visits(entries) => {
                self.status.lock().group.as_mut().unwrap().visits = entries;
            }
            Msg::Library(from, body) => self.library_mail.lock().receive(from, body),
            Msg::LibraryRequest(from, side, id, ..) => {
                self.library_mail.lock().request(from, side, id)
            }
            Msg::Reacted(role, kind) | Msg::ReactedOn(role, kind, _) => {
                let deck = match msg {
                    Msg::ReactedOn(_, _, deck) => Some(deck),
                    _ => None,
                };
                let mut s = self.status.lock();
                let g = s.group.as_mut().unwrap();
                Reacted::push(&mut g.reactions, role, kind, deck);
            }
            Msg::Marks(layer) => {
                if let Some(group) = self.status.lock().group.as_mut() {
                    group.receive_marks(self.role, layer);
                }
            }
            Msg::Annotated(role, message) => {
                if let Some(group) = self.status.lock().group.as_mut() {
                    group.receive_annotation(self.now(), self.role, role, message);
                }
            }
            Msg::Said(role, message, text) => {
                if let Some(group) = self.status.lock().group.as_mut() {
                    group.receive_chat(self.role, role, message, text);
                }
            }
            Msg::Pointers(frame) => {
                if let Some(group) = self.status.lock().group.as_mut() {
                    group.receive_pointers(self.now(), self.role, frame);
                }
            }
            Msg::Nevers(list) => self.status.lock().group.as_mut().unwrap().nevers = Some(list),
            Msg::Notice(text) => self.notice(text),
            Msg::Ballot(b) => self.status.lock().group.as_mut().unwrap().ballot = Some(b),
            Msg::Update(text) => {
                let mut s = self.status.lock();
                s.notice += 1;
                s.named = s.notice;
                s.message = text;
            }
            Msg::Admission(ticket) => {
                self.route.refresh(ticket);
                self.status.lock().invite = self.route.invite();
            }
            Msg::Ended(reason) => {
                self.ended = Some(reason);
                bail!("{}", reason.text());
            }
            _ => bail!("Unexpected clock response"),
        }
        Ok(())
    }
    fn pulse(&mut self, link: &SessionLink, t: u64) -> Result<()> {
        let silent = self.silent();
        self.heard = self.now();
        if silent > 0. {
            self.stalled += silent;
            let mut s = self.status.lock();
            s.group.as_mut().unwrap().stalled_ms = self.stalled as u64;
        }
        self.report_studio(link)?;
        if self.omit_pulse.is_some_and(|omit| omit(t)) {
            return Ok(());
        }
        ensure!(t >= self.buffer_at, "Clock moved backwards");
        self.buffer_at = t;
        if !self.syncing {
            let mut live = self.live.lock();
            let clock = live.clock.as_mut().unwrap();
            // The control socket can resume with older reports.
            if t > clock.through {
                let now = self.now();
                clock.confirm(t, span(now - self.last_pulse));
                self.last_pulse = now;
            }
        } else {
            self.last_pulse = self.now();
        }
        Ok(())
    }
    fn report_studio(&mut self, link: &SessionLink) -> Result<()> {
        if self.connected && !self.syncing && !self.transfer.barrier && !self.polled {
            let reports = self.status.lock().studio;
            for (sent, report) in self.studio_sent.iter_mut().zip(reports) {
                if let Some(report) = report
                    && *sent != Some(report)
                {
                    link.control.send(&Msg::Studio(report))?;
                    *sent = Some(report);
                }
            }
        }
        Ok(())
    }

    fn track_message(&mut self, link: &SessionLink, msg: Msg) -> Result<()> {
        match msg {
            Msg::Progress {
                decks,
                transfers,
                samples,
            } => {
                ensure!(
                    samples.len() <= 16 && samples.iter().all(|s| s.index < 16 && s.cut.valid()),
                    "Invalid room pad"
                );
                let mut s = self.status.lock();
                let v = s.group.as_mut().unwrap();
                v.decks = *decks;
                v.samples = samples;
                v.transfers = transfers;
                drop(s);
                self.note_mix();
                self.own_copies(link)?;
            }
            Msg::Received(ticket) => {
                self.sample_offers.remove(&ticket);
            }
            Msg::Produce { ticket, key, id } => return self.produce(link, ticket, key, id),
            Msg::Reject(edits) => self.reject(edits),
            Msg::Prepare(spec) => return self.prepare_track(link, spec),
            Msg::Decoded(key, audio) => {
                if let Some(spec) = self.specs.get_mut(&key) {
                    spec.audio = Some(audio);
                }
                self.own_copies(link)?;
            }
            Msg::Forget(key) => self.forget_track(link, key),
            Msg::Pull(key, page) => return self.pull(link, key, page),
            _ => bail!("Unexpected clock response"),
        }
        Ok(())
    }

    fn produce(&mut self, link: &SessionLink, ticket: u64, key: Key, id: Id) -> Result<()> {
        if let Some(clip) = self.sample_offers.remove(&ticket) {
            ensure!(clip.id == id, "The requested sample changed");
            let spec = self.spec(key, &clip);
            self.sources.insert(key, clip);
            return link.control.send(&Msg::Publish(spec));
        }
        let (_, preview) = self
            .approved
            .remove(&ticket)
            .filter(|(local, _)| *local == id)
            .context("Only a local load or preview may share audio")?;
        // Only the explicit selection above may offer a partial
        // track. A preview must never start sharing a private copy.
        if !preview && let Some(track) = self.lib.arriving(id) {
            let spec = self.spec(key, &track.clip);
            // Taking over an edit must preserve every page that
            // reached this desk, including the clip in a live mixer.
            let clip = self
                .clips
                .get(&key)
                .filter(|c| c.id == id && c.frames() == track.clip.frames())
                .unwrap_or(&track.clip);
            self.sources.insert(key, clip.clone());
            self.streams.insert(key, supply::Stream::new(track));
            return link.control.send(&Msg::Publish(spec));
        }
        let interest = Interest::default();
        let job = interest.job(id);
        self.authorized.insert(
            key,
            LocalSource {
                _interest: interest,
                preview: preview.then(|| job.clone()),
                problem: None,
            },
        );
        let queue = if preview { &self.previews } else { &self.jobs };
        if queue.try_send((key, job)).is_err() {
            self.authorized.remove(&key);
            link.control.send(&Msg::Failed(key, String::new()))?
        }
        Ok(())
    }
    // A Reject can arrive after a new selection, or while the mixer is still
    // catching up. Match the approved source on the ordered control timeline.
    pub(super) fn local_problem(&self, i: usize, id: Id, rev: u64) -> Option<&'static str> {
        let selected = self.transfer.mirror.back()?;
        let d = selected.event.board.decks.get(i)?;
        if (d.id, d.rev) != (id, rev) {
            return None;
        }
        self.authorized.get(&selected.slots[i]?)?.problem
    }
    fn reject(&self, edits: Vec<(usize, Id, u64)>) {
        const UNAVAILABLE: &str = "Track unavailable. Try another copy or reload it.";
        let mut notice = UNAVAILABLE;
        let mut s = self.status.lock();
        for (i, id, rev) in edits {
            if let Some(slot) = s.loading_error.get_mut(i) {
                let local = self.local_problem(i, id, rev);
                notice = local.unwrap_or(notice);
                *slot = Some((id, rev, local.unwrap_or(UNAVAILABLE).into()));
            }
        }
        drop(s);
        self.notice(notice);
    }
    fn prepare_track(&mut self, link: &SessionLink, spec: Spec) -> Result<()> {
        let Spec {
            key, id, frames, ..
        } = spec;
        ensure!(
            (1..=MAX_FRAMES).contains(&frames) && spec.peaks.len() <= 8192,
            "Invalid track overview"
        );
        let (local, clip) = if let Some(c) = self.sources.get(&key) {
            ensure!(c.id == id && c.frames() == frames, "Selected edit changed");
            (!self.streams.contains_key(&key), c.clone())
        } else {
            // Rejoining with the same slot can reuse immutable pages.
            let known = self.clips.get(&key).cloned();
            let known = known.filter(|c| c.id == id && c.frames() == frames);
            let clip = match known {
                Some(clip) => clip,
                None => Arc::new(Clip::paged(id, frames, spec.peaks.clone())?),
            };
            (false, clip)
        };
        self.clips.insert(key, clip.clone());
        let mut status = self.status.lock();
        status.group.as_mut().unwrap().clips.insert(id, clip);
        drop(status);
        self.specs.insert(key, spec);
        link.control.bytes(have_all(key, local, id)?.into())?;
        self.own_copies(link)?;
        Ok(())
    }
    fn forget_track(&mut self, link: &SessionLink, key: Key) {
        link.bulk.forget(key);
        self.fetched.remove(&key);
        if let Some(clip) = self.clips.remove(&key) {
            self.forgotten(key, clip);
        }
        self.live.lock().mix.keep_samples(&[]);
        self.sources.remove(&key);
        self.streams.remove(&key);
        self.authorized.remove(&key);
        if let Some(spec) = self.specs.remove(&key) {
            let mut status = self.status.lock();
            let gone = status.group.as_mut().unwrap().clips.remove(&spec.id);
            // A whole track is freed here, so not under the lock.
            drop(status);
            drop(gone);
        }
    }

    fn history_message(&mut self, link: &SessionLink, msg: Msg) -> Result<()> {
        match msg {
            Msg::First(t) => {
                self.syncing = true;
                self.buffer_at = t;
                self.history.clear();
                self.transfer.spoken.clear();
                self.waiting.clear();
            }
            Msg::History(mut part) if self.syncing => self.history.append(&mut part),
            Msg::History(part) => self.older(part),
            Msg::Spoken(part) => return self.voice_history(part),
            Msg::Voice(s) => return self.hear(s),
            Msg::CatchUp(t) if self.syncing => return self.catch_up(link, t, vec![]),
            Msg::Settle(t, pages) if self.syncing && !self.polled => {
                return self.catch_up(link, t, pages);
            }
            _ => bail!("Unexpected clock response"),
        }
        Ok(())
    }

    fn voice_history(&mut self, part: Vec<Spoken>) -> Result<()> {
        if self.syncing {
            for s in part {
                self.hear(s)?;
            }
        } else {
            self.past_voice(part);
        }
        Ok(())
    }

    fn commit_event(&mut self, m: Move) -> Result<()> {
        let p = rejoin::prepare(&m, &self.clips);
        self.transfer.mirror.push_back(m.clone());
        if let Some(r) = &mut self.replay {
            r.moves.push(m.clone());
        }
        if m.event.change.op == Op::Select {
            self.selected(&m)?;
        }
        if self.syncing {
            p.validate()?;
            match &mut self.warm {
                Some((.., w)) => w.history.push_back(m),
                None => self.waiting.push_back(p),
            }
        } else {
            let mut l = self.live.lock();
            ensure!(
                l.mix.accepted_sequence() + 1 == p.event.seq && p.event.at >= l.mix.frame,
                InterruptionKind::ControlOrder
            );
            rejoin::bind(&mut l.mix, &p.event.board.sampler, &self.clips)?;
            l.mix.queue(p)?;
            drop(l);
            self.status.lock().deltas += 1;
        }
        Ok(())
    }
    fn selected(&mut self, m: &Move) -> Result<()> {
        let i = m.event.change.side;
        ensure!(i < DECKS, "Unknown room deck");
        self.status.lock().loading_error[i] = None;
        // A preview queued behind another long file gets first
        // priority when loaded. Reuse only the approved local job.
        if let Some(key) = m.slots[i]
            && let Some(source) = self.authorized.get_mut(&key)
            && let Some(job) = source.preview.take()
        {
            ensure!(
                job.id == m.event.change.id,
                "Selection no longer matches the preview"
            );
            // A full queue is harmless. The preview worker still
            // has its original request and each job can run once.
            let _ = self.jobs.try_send((key, job));
        }
        Ok(())
    }
    fn catch_up(&mut self, link: &SessionLink, t: u64, backfill: media::Backfill) -> Result<()> {
        let history = std::mem::take(&mut self.history);
        self.transfer.mirror = history.iter().cloned().collect();
        // Join at "now" in bounded steps between messages (`chase`).
        let mut w = if self.polled {
            self.page_join(history, t)?
        } else {
            self.join(link.pair, history, t, backfill)?
        };
        let exact = self.replay.as_mut().and_then(|r| r.first.as_mut());
        for mix in exact.map(|e| &mut e.mix).into_iter().chain([&mut w.mix]) {
            self.transfer
                .spoken
                .iter()
                .for_each(|s| mix.hear(s.clone()));
        }
        self.warm = Some((link.pair, self.now(), false, w));
        self.phase("Catching up", false);
        Ok(())
    }
}
