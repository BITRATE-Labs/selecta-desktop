//! Receive linked-desk events and commit them alongside local controls.
use super::*;

impl Polled {
    pub(super) fn pump(&mut self) {
        self.finish_loads();
        let Self {
            worker,
            work,
            waiting,
            ..
        } = self;
        loop {
            let result = if let Ok(r) = worker.rx.try_recv() {
                worker.request(r)
            } else if let Ok((side, d, job)) = work.try_recv() {
                waiting.push((side, d, job));
                continue;
            } else {
                break;
            };
            if let Err(e) = result {
                worker.notice(e.to_string());
            }
        }
        if let Err(e) = worker.stream() {
            worker.notice(e.to_string());
        }
    }

    fn finish_loads(&mut self) {
        let Polled {
            worker,
            work,
            waiting,
            refused,
        } = self;
        while let Ok(job) = work.try_recv() {
            waiting.push(job);
        }
        let mut i = 0;
        while i < waiting.len() {
            let (_, d, job) = &waiting[i];
            let refusal = refused.iter().find(|(id, _)| *id == d.id);
            if job.current() && refusal.is_none() && worker.lib.cached(d.id).is_none() {
                i += 1;
                continue;
            }
            let (side, d, job) = waiting.swap_remove(i);
            let result = match refusal {
                Some((_, why)) if job.current() => Err(anyhow!("{why}")),
                _ => job.prepare(&worker.lib),
            };
            if let Err(e) = worker.complete((side, d, job, result)) {
                worker.notice(e.to_string());
            }
        }
        refused.clear();
    }
}

impl Coordinator {
    pub(super) fn run(&mut self) {
        self.status.lock().control_scheduled = scheduler::playback();
        let mut ping = Instant::now();
        let inbox = self
            .pipe
            .as_ref()
            .map(|p| p.inbox.clone())
            .unwrap_or_else(crossbeam_channel::never);
        while !self.stop.load(Ordering::Acquire) {
            let result = crossbeam_channel::select! {
                recv(self.rx)->x=>match x{Ok(r)=>self.request(r),Err(_)=>break},
                recv(inbox)->x=>match x{Ok(msg)=>self.incoming(msg),Err(_)=>break},
                recv(self.results)->x=>match x{Ok(outcome)=>self.complete(outcome),Err(_)=>break},
                default(Duration::from_millis(20))=>Ok(())
            };
            if let Err(e) = result.and_then(|()| self.stream()) {
                self.notice(e.to_string());
            }
            if self.role != Actor::Solo
                && self.online
                && ping.elapsed() >= Duration::from_millis(600)
            {
                let frame = self.live.lock().mix.frame;
                let _ = self.send(Wire::Clock(frame));
                ping = Instant::now();
            }
        }
    }
    pub(super) fn notice(&self, text: String) {
        if self.faults.scripted {
            eprintln!(
                "notice {:?} frame {}: {text}",
                self.role,
                self.live.lock().mix.frame
            );
        }
        let mut s = self.status.lock();
        s.notice += 1;
        s.message = text;
        s.blocked += 1;
    }
    fn send(&self, w: Wire) -> Result<()> {
        self.pipe
            .as_ref()
            .context("Offline")?
            .out
            .try_send(w)
            .map_err(|_| anyhow!("Connection queue full"))
    }
    pub(super) fn planned(&self) -> Board {
        self.live.lock().mix.forecast().2
    }
    fn request(&mut self, r: Request) -> Result<()> {
        ensure!(
            self.online,
            "Waiting for your friend to reconnect. Press again after reconnecting"
        );
        let (mut m, at, retry, _sample) = match r {
            Request::One {
                m,
                at,
                retry,
                _sample,
            } => (m, at, retry, _sample),
            Request::Transport(press) => {
                ensure!(
                    self.role == Actor::Solo,
                    "Only the room clock can move decks together"
                );
                if matches!(press.action, Transport::Stop { .. } | Transport::Unload) {
                    let board = self.planned();
                    for &edit in &press.decks {
                        if press.action.eligible(&board, self.role, edit) {
                            self.take_back(&board, edit.0);
                        }
                    }
                }
                let timed = matches!(
                    press.action,
                    Transport::SwapBass {
                        next_beat: true,
                        ..
                    }
                )
                .then(|| {
                    let mut m = Change::new(0, Op::Low, 0.);
                    m.next_beat = true;
                    m
                });
                return self.seated(timed.as_ref(), None, |seat| seat.transport(&press))?;
            }
        };
        if m.op == Op::Select {
            let board = self.planned();
            number_selection(&mut m, &mut self.issued, &board)?;
        }
        if self.role == Actor::Friend {
            self.ticket += 1;
            let send = || {
                self.send(Wire::Request {
                    ticket: self.ticket,
                    change: m,
                    at,
                })
            };
            send()?;
            if retry {
                send()?;
            }
            Ok(())
        } else {
            self.commit(self.role, m, at)
        }
    }
    pub(super) fn commit(&mut self, who: Actor, m: Change, target: Option<u64>) -> Result<()> {
        ensure!(
            m.side < DECKS
                && (!matches!(m.op, Op::Ready | Op::Retry | Op::Resume) || who == Actor::System),
            "Invalid control"
        );
        ensure!(
            self.faults.scripted || target.is_none(),
            "Scheduling disabled"
        );
        let board = self.planned();
        let now = self.live.lock().mix.frame;
        let m = m.resolve(&self.early.ahead(&self.waits, board, m.side, now));
        if who == Actor::Solo {
            self.leave_beat(&m)?;
            let board = self.planned();
            let d = &board.decks[m.side];
            if matches!(m.op, Op::Pause | Op::ReturnCue) && (d.id, d.rev) == (m.id, m.rev) {
                self.take_back(&board, m.side);
            }
            if m.op == Op::Seek && self.coming(m.side).is_some() {
                self.early.place(&m);
            } else if self.early.keep(&board, who, m, now) {
                return Ok(());
            }
        }
        ensure!(
            !m.next_beat
                || target.is_none() && matches!(m.op, Op::Play | Op::Pause | Op::Fader | Op::Low),
            "Only transport and mixer buttons can snap to the beat"
        );
        let timed = (target.is_none()
            && (m.next_beat || m.hot_cue || matches!(m.op, Op::Play | Op::Seek)))
        .then_some(&m);
        self.seated(timed, target, |seat| {
            if seat.desk.role == Actor::Solo && who != Actor::System {
                if continuous(&m) && !m.next_beat && m.op != Op::Pitch {
                    // No knob waits for the beat of a pad. Another tempo would
                    // move that beat.
                    seat.ahead(|seat| seat.press(who, m))
                } else {
                    seat.press(who, m)
                }
            } else {
                seat.happen(who, m)
            }
        })?
    }
    /// As in a room, a deck whose start waits for its beat does not start once
    /// it is sent elsewhere.
    fn leave_beat(&mut self, m: &Change) -> Result<()> {
        use Op::*;
        let leaves = matches!(
            m.op,
            Seek | Jump | BeatJump | CueLoop | CueOn | ReturnCue | Scrub | ScrubTo | Select
        ) || m.op == Keyboard && m.value > 0.;
        if !leaves || m.hot_cue {
            return Ok(());
        }
        let partner = m.partner.map(|p| (m.partner_side(), p.id, p.rev));
        let decks: Vec<_> = {
            let mix = &self.live.lock().mix;
            let waits = |side| {
                mix.pending().any(|e| {
                    let c = e.change;
                    let partner = c.partner.is_some() && c.partner_side() == side;
                    e.at > mix.frame && c.op == Play && (c.side == side || partner)
                })
            };
            std::iter::once((m.side, m.id, m.rev))
                .chain(partner)
                .filter_map(|(side, id, rev)| {
                    let d = &mix.board.decks[side];
                    let here = m.op == Select || (id, rev) == (d.id, d.rev);
                    (here && !d.playing && waits(side)).then_some((side, d.id, d.rev))
                })
                .collect()
        };
        if decks.is_empty() {
            return Ok(());
        }
        let press = DeckPress {
            action: Transport::Stop { sampler: false },
            decks,
            input: m.input,
        };
        self.seated(None, None, |seat| seat.transport(&press))?
    }
    /// Whatever would still start this deck does not.
    fn take_back(&mut self, board: &Board, side: usize) {
        self.early.stop(side);
        if !board.decks[side].playing {
            self.waits.retain_mut(|w| !w.plays(side) || w.leave(side));
        }
    }
    /// The decks now, or at the next beat. No sound goes on meanwhile.
    pub(super) fn seated<T>(
        &mut self,
        timed: Option<&Change>,
        target: Option<u64>,
        act: impl FnOnce(&mut Seat) -> T,
    ) -> Result<T> {
        let shared = self.live.clone();
        let mut live = shared.lock();
        let mix = &mut live.mix;
        let (base, _, mut board, _) = mix.forecast();
        let lead = if self.role == Actor::Solo || self.faults.scripted {
            0
        } else {
            // A quantized tap already waits for a grid line. Reserve about
            // one outbound leg for the commit instead of another full RTT.
            if timed.is_some_and(|m| m.next_beat) && board.decks.iter().any(|d| d.playing) {
                (self.lead / 2 + 240).min(self.lead)
            } else {
                self.lead
            }
        };
        let at = target.unwrap_or((mix.frame + lead).max(base));
        ensure!(
            at >= base,
            "Missed the scheduled beat by {} frames",
            base.saturating_sub(at)
        );
        board.advance(at - base);
        let since = std::mem::replace(&mut self.followed, at);
        let mut seat = Seat {
            desk: self,
            mix,
            at: since,
            board,
            done: vec![],
        };
        seat.follow(at);
        seat.at = at;
        if let Some(m) = timed {
            let wait = seat.delay(m)?;
            seat.at += wait;
            seat.board.advance(wait);
        }
        let result = act(&mut seat);
        let done = seat.done;
        drop(live);
        for (event, before) in done {
            self.happened(event, &before)?;
        }
        Ok(result)
    }
    fn happened(&mut self, event: Event, before: &Board) -> Result<()> {
        let (m, board) = (event.change, event.board);
        let side = m.side;
        self.notify_sync(before, &board);
        if m.replaces_partner() {
            let dest = m.partner_side();
            self.interest[dest] = Interest::default();
            self.local[dest] = self.local[side].clone();
            self.peer_len[dest] = Some(board.decks[side].length);
            self.status.lock().loading_error[dest] = None;
        }
        if self.role == Actor::Host && self.online {
            self.send(Wire::Commit(event))?;
        }
        if matches!(m.op, Op::Select | Op::Unload) {
            self.peer_len[side] = None;
            self.local[side] = None;
            self.begin(side, board.decks[side])?;
        }
        Ok(())
    }
    fn notify_sync(&self, before: &Board, after: &Board) {
        for (i, deck) in after.decks.iter().enumerate() {
            if deck.owner == Some(self.role)
                && let Some(text) = after.sync_notice(before, i)
            {
                self.notice(text);
            }
        }
    }
    fn load_error(&self, i: usize, d: Deck, message: String) {
        self.status.lock().loading_error[i] = Some((d.id, d.rev, message.clone()));
        self.notice(message);
    }
    fn begin(&mut self, i: usize, d: Deck) -> Result<()> {
        self.interest[i] = Interest::default();
        self.status.lock().loading_error[i] = None;
        if d.id == Id::default() {
            return Ok(());
        }
        if self.role == Actor::Solo
            && let Some(clip) = self.lib.take_borrowed(i, d.id)
        {
            return self.completed_side(i, d, Ok(clip));
        }
        if self.role == Actor::Solo
            && let Some(track) = self.lib.arriving(d.id)
        {
            // Ready once the audio around its start is here. See `stream`.
            self.local[i] = Some(track.clip.clone());
            return Ok(());
        }
        if self.lib.lookup(d.id).is_err() {
            if self.role != Actor::Solo {
                self.send(Wire::Ready {
                    side: i,
                    id: d.id,
                    rev: d.rev,
                    len: 0,
                })?;
            }
            // Ready(len=0) already told the other side that this copy is missing.
            // Keep the local explanation here even when a friend selected the edit.
            self.load_error(i,d,format!(
                "Deck {} needs the exact edit {} on this computer. Match the file, then load again",
                NAMES[i],
                &d.id.to_string()[..10]
            ));
            return Ok(());
        }
        if let Some(c) = self.lib.cached(d.id) {
            return self.completed_side(i, d, Ok(c));
        }
        self.jobs
            .try_send((i, d, self.interest[i].job(d.id)))
            .map_err(|_| anyhow!("Loading queue full. Select again"))
    }
    fn complete(&mut self, (i, d, job, res): Completed) -> Result<()> {
        // Two decks can have the same edit and revision. A cancelled worker
        // belongs only to the deck which requested it.
        let current = self.planned().decks[i];
        if job.current() && d.id == current.id && d.rev == current.rev && !current.ready() {
            return self.completed_side(i, d, res);
        }
        self.status.lock().stale += 1;
        Ok(())
    }
    fn completed_side(&mut self, i: usize, d: Deck, res: Result<Arc<Clip>>) -> Result<()> {
        let len = res.as_ref().map_or(0, |c| c.frames());
        if self.role == Actor::Friend || (self.role == Actor::Host && len == 0) {
            self.send(Wire::Ready {
                side: i,
                id: d.id,
                rev: d.rev,
                len,
            })?;
        }
        match res {
            Ok(clip) => self.local[i] = Some(clip),
            Err(error) => {
                let reason = crate::library::file_problem(&error)
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("Could not prepare this edit. {error}"));
                self.load_error(i, d, reason);
                return Ok(());
            }
        }
        self.ready(i)
    }
    pub(super) fn ready(&mut self, i: usize) -> Result<()> {
        if self.role == Actor::Friend || !self.online {
            return Ok(());
        }
        let d = self.planned().decks[i];
        if d.ready() {
            return Ok(());
        }
        if let Some(c) = &self.local[i]
            && d.id == c.id
        {
            let len = c.frames();
            if self.role == Actor::Host {
                let Some(other) = self.peer_len[i] else {
                    return Ok(());
                };
                if other != len {
                    self.load_error(
                        i,
                        d,
                        "Playable ranges differ. Both DJs need the same edit".into(),
                    );
                    self.send(Wire::Ready {
                        side: i,
                        id: d.id,
                        rev: d.rev,
                        len: 0,
                    })?;
                    return Ok(());
                }
            }
            let mut ready = Change::new(i, Op::Ready, len as f64).on(&d);
            ready.marks = d.first_grid(self.lib.first_grid(d.id));
            ready.match_gain = self.lib.match_gain(c);
            self.commit(Actor::System, ready, None)?;
            let now = self.live.lock().mix.frame;
            for (who, m, until) in self.early.due(&self.planned(), now) {
                if self.seated(None, None, |seat| seat.too_late(&m, until))? {
                    continue;
                }
                if let Err(e) = self.commit(who, m, None) {
                    self.notice(e.to_string());
                }
            }
        }
        Ok(())
    }
    fn online(&mut self) {
        self.online = true;
        let mut s = self.status.lock();
        s.online = true;
        if self.ever {
            s.reconnects += 1
        }
        self.ever = true;
    }
    fn incoming(&mut self, input: Incoming) -> Result<()> {
        let host = self.role == Actor::Host;
        match input {
            Incoming::Connected(class) if host => {
                self.status.lock().socket_scheduled = class;
                let (now, pending) = {
                    let m = &self.live.lock().mix;
                    (
                        Event {
                            at: m.frame,
                            seq: m.seq,
                            who: Actor::System,
                            change: Change::new(0, Op::Resume, 0.),
                            board: m.board,
                        },
                        m.pending().collect(),
                    )
                };
                self.send(Wire::State {
                    now,
                    pending,
                    ticket: self.ticket,
                })?;
                self.online();
                self.peer_len = [None; DECKS];
            }
            Incoming::Connected(class) => self.status.lock().socket_scheduled = class,
            Incoming::Lost => {
                self.online = false;
                self.status.lock().online = false;
            }
            Incoming::Fault(e) => bail!("Link interrupted. Retrying automatically ({e})"),
            Incoming::Packet(w) => return self.packet(*w),
        }
        Ok(())
    }

    fn packet(&mut self, packet: Wire) -> Result<()> {
        let host = self.role == Actor::Host;
        match packet {
            Wire::State {
                now,
                pending,
                ticket,
            } if !host => return self.peer_state(now, pending, ticket),
            Wire::Request { ticket, change, at } if host => {
                return self.peer_request(ticket, change, at);
            }
            Wire::Commit(e) if !host => self.receive(e)?,
            Wire::Ready { side, id, rev, len } => return self.peer_ready(side, id, rev, len),
            Wire::Clock(t) => {
                let frame = self.live.lock().mix.frame;
                self.send(Wire::Echo(t, frame, self.lead))?
            }
            Wire::Echo(t, there, peer_lead) => self.echo(t, there, peer_lead),
            Wire::Error(e) => self.notice(e),
            _ => bail!("Unexpected room packet"),
        }
        Ok(())
    }

    fn peer_state(&mut self, now: Event, pending: Vec<Event>, ticket: u64) -> Result<()> {
        self.ticket = self.ticket.max(ticket);
        let local = self.live.lock().mix.frame;
        self.offset = if self.faults.scripted {
            0
        } else {
            local as i64 - now.at as i64
        };
        let (_, seq, _, _) = self.live.lock().mix.forecast();
        if now.seq > seq {
            self.receive(now)?;
        }
        for e in pending {
            if e.seq > seq {
                self.receive(e)?;
            }
        }
        self.online();
        for (i, d) in self.planned().decks.into_iter().enumerate() {
            if d.id != Id::default() && !d.ready() {
                self.begin(i, d)?
            }
        }
        self.send(Wire::Clock(local))?;
        Ok(())
    }

    fn peer_request(&mut self, ticket: u64, change: Change, at: Option<u64>) -> Result<()> {
        if ticket <= self.ticket {
            self.status.lock().stale += 1;
            return Ok(());
        }
        self.ticket = ticket;
        if let Err(e) = self.commit(Actor::Friend, change, at) {
            self.send(Wire::Error(e.to_string()))?;
        }
        Ok(())
    }

    fn peer_ready(&mut self, side: usize, id: Id, rev: u64, len: usize) -> Result<()> {
        ensure!(side < DECKS, "Invalid deck");
        let d = self.planned().decks[side];
        if d.rev != rev || d.id != id || d.ready() {
            self.status.lock().stale += 1;
            return Ok(());
        }
        if len == 0 {
            self.load_error(
                side,
                d,
                format!(
                    "Deck {} blocked. The other computer needs the exact edit {} in its crate",
                    NAMES[side],
                    &id.to_string()[..10]
                ),
            );
            return Ok(());
        }
        if self.role == Actor::Host {
            self.peer_len[side] = Some(len);
            self.ready(side)?;
        }
        Ok(())
    }

    fn echo(&mut self, t: u64, there: u64, peer_lead: u64) {
        let host = self.role == Actor::Host;
        let here = self.live.lock().mix.frame;
        let rtt = here.saturating_sub(t);
        if !host && !self.faults.scripted && rtt < 24000 {
            let candidate = (here - rtt / 2) as i64 - there as i64;
            self.offset = (self.offset * 3 + candidate) / 4;
        }
        let mut s = self.status.lock();
        s.rtt_ms = rtt as f64 / 48.;
        self.lead = if host {
            self.window.observe(rtt, self.lead)
        } else {
            peer_lead.clamp(768, 14400)
        };
        s.lead_ms = self.lead as f64 / 48.;
        s.offset = self.offset;
    }

    fn receive(&mut self, mut e: Event) -> Result<()> {
        ensure!(e.change.side < DECKS, "Invalid deck");
        let (base, seq, board, mut clips) = self.live.lock().mix.forecast();
        if e.seq <= seq {
            self.status.lock().stale += 1;
            return Ok(());
        }
        if e.change.op != Op::Resume && e.seq != seq + 1 {
            self.status.lock().missed += 1;
            if let Some(pipe) = &self.pipe {
                pipe.cut.store(true, Ordering::Release);
            }
            bail!("Reconnecting")
        }
        e.at = e.at.saturating_add_signed(self.offset);
        if !self.faults.scripted && e.change.op != Op::Resume {
            e.at = aligned_frame(base, &board, &e);
        }
        if base > self.live.lock().mix.frame {
            e.at = e.at.max(base)
        }
        self.restore_clips(&e, &mut clips);
        let p = Prepared { event: e, clips };
        self.live.lock().mix.queue(p)?;
        self.notify_sync(&board, &e.board);
        self.status.lock().deltas += 1;
        for (i, d) in e.board.decks.iter().enumerate() {
            if d.rev != board.decks[i].rev && !d.ready() {
                self.local[i] = None;
                self.begin(i, *d)?;
            }
        }
        Ok(())
    }

    fn restore_clips(&mut self, e: &Event, clips: &mut [Option<Arc<Clip>>; DECKS]) {
        if e.change.replaces_partner() {
            let side = e.change.side;
            let dest = e.change.partner_side();
            clips[dest] = clips[side].clone();
            self.interest[dest] = Interest::default();
            self.local[dest] = clips[side].clone();
            self.status.lock().loading_error[dest] = None;
        }
        for (i, d) in e.board.decks.iter().enumerate() {
            if !d.ready() {
                clips[i] = None;
                continue;
            }
            if clips[i].as_ref().is_none_or(|c| c.id != d.id) {
                clips[i] = self.local[i]
                    .as_ref()
                    .filter(|c| c.id == d.id)
                    .cloned()
                    .or_else(|| self.lib.cached(d.id));
            }
        }
    }
}
