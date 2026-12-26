use super::*;

impl Clock {
    fn advance_to(&mut self, at: u64) {
        // Integrate between edits so a tempo change affects only future beats.
        // Freeze the marker at expiry. A late transfer must never move audio.
        for (i, aim) in self.aims.iter_mut().enumerate() {
            let Some(p) = &mut aim.pending else { continue };
            let d = self.board.decks[i];
            if d.sync && p.until > self.now {
                p.at += (at.min(p.until) - self.now) as f64 * self.board.base_speed(i);
            }
            if p.until > self.now && at >= p.until {
                self.load_changed = true;
            }
            if p.at >= d.length as f64 {
                aim.pending = None;
                self.load_changed = true;
            }
        }
        self.board.advance(at - self.now);
        self.now = at;
    }
    pub(super) fn advance(&mut self, at: u64) -> Result<()> {
        if at <= self.now {
            return Ok(());
        }
        while self
            .future
            .first_key_value()
            .is_some_and(|((t, _), _)| *t <= at)
        {
            let ((t, _), (who, m)) = self.future.pop_first().unwrap();
            self.advance_to(t);
            if let Err(e) = self.action(who, m, None, 0) {
                self.notice(who, e)
            }
        }
        self.advance_to(at);
        self.guard();
        Ok(())
    }
    pub(super) fn command(&mut self, who: Actor, msg: Msg) -> Result<()> {
        let holds = self.board.decks.iter().any(|d| d.owner == Some(who));
        let p = self
            .participants
            .get_mut(&who)
            .context("DJ left the room")?;
        let listener = p.person.access == Access::Listener;
        match msg {
            Msg::BufferHints {
                side,
                id,
                rev,
                positions,
            } => {
                if !listener
                    && p.active()
                    && let Some(deck) = self.board.decks.get(side)
                    && deck.id == id
                    && deck.rev == rev
                    && let Some(key) = self.tracks[side]
                    && self.cache.get(&key).is_some_and(|slot| slot.source == who)
                {
                    self.aims[side].hints = positions.map(|at| at.filter(|&n| n < deck.length));
                    self.dirty = true;
                }
                return Ok(());
            }
            Msg::Studio(report) => {
                let side = report.side;
                let d = self.board.decks.get(side).context("Invalid Studio deck")?;
                if p.person.connected && p.person.live && report.matches(d) {
                    p.studio[side] = Some(report);
                }
                return Ok(());
            }
            Msg::React(kind) => {
                self.react(who, kind);
                return Ok(());
            }
            Msg::Pointer(point) => {
                // Guests using the full desk can point before a deck is offered.
                // Pointer packets never enter the action or ownership paths.
                if p.person.live
                    && p.person.connected
                    && p.person.build.network.minor >= pointers::MINOR
                {
                    self.pointers.put(who, point);
                }
                return Ok(());
            }
            Msg::Pong(t) if t >= p.rtt_seen && t <= self.now => {
                p.rtt_seen = t;
                let ms = ((self.now - t) / 48).min(30_000) as u32;
                p.person.rtt_ms = ms;
                p.rtt_usual = Some(p.rtt_usual.map_or(ms, |usual| {
                    ms.min(usual + ms.saturating_sub(usual).div_ceil(8))
                }));
                return Ok(());
            }
            Msg::Live(_) if p.joining => {
                crate::log(format!(
                    "room: {who:?} live after {:.1} s with {} pages, {}",
                    (self.now - p.since) as f64 / HZ,
                    p.receiving.total.0 - p.before.0,
                    health::size(p.receiving.total.1 - p.before.1)
                ));
                p.live_at = self.now;
                p.joining = false;
                p.person.live = true;
                p.send(&Msg::Live(self.now));
                self.roster_changed = true;
                self.dirty = true;
                return Ok(());
            }
            Msg::Leave => {
                let pair = p.pair.unwrap();
                self.disconnect(pair, true);
                return Ok(());
            }
            Msg::Publish(spec) => return self.publish(who, spec),
            Msg::Have(key, page, digest) => return self.ack(who, key, page, digest),
            Msg::Decoded(key, audio) => {
                self.decoded(who, key, audio);
                return Ok(());
            }
            Msg::Failed(key, _) if self.cache.get(&key).is_some_and(|s| s.source == who) => {
                self.fail(
                    key,
                    "Track could not be prepared. Check the file and choose again".into(),
                );
                return Ok(());
            }
            _ => (),
        }
        ensure!(p.person.live, "Wait until your mix is in sync");
        if listener {
            // A listener can ask to play, and can play only a deck someone
            // deliberately passed to them.
            let allowed = match &msg {
                Msg::Manage(Manage::Request) => true,
                Msg::Action { m, .. } => self.board.decks.get(m.side).is_some_and(|d| {
                    d.owner == Some(who)
                        || (matches!(m.op, Op::Claim | Op::Decline)
                            && d.offered
                            && d.recipient == Some(who))
                }),
                Msg::Prime { .. } => holds,
                _ => false,
            };
            ensure!(allowed, "Listeners can’t change the mix. Ask to play first");
        }
        match msg {
            Msg::Library(to, body) => {
                ensure!(body.len() <= sharing::MAX_BYTES, "Library page too large");
                self.check_library_pair(who, to)?;
                self.participants[&to].send(&Msg::Library(who, body));
            }
            Msg::LibraryRequest(owner, side, id, rev) => {
                self.check_library_pair(who, owner)?;
                ensure!(
                    side < DECKS && self.board.decks[side].rev == rev,
                    "Deck changed"
                );
                let next = rev.checked_add(1).context("Selection counter exhausted")?;
                self.trial(who, Change::select(side, id, Marks::default(), next))?;
                self.participants.get_mut(&who).unwrap().library_requests[side] =
                    Some(LibraryRequest {
                        owner,
                        id,
                        rev,
                        until: self.now + 30 * RATE as u64,
                    });
                self.participants[&owner].send(&Msg::LibraryRequest(who, side, id, rev));
            }
            Msg::LibraryApproval {
                ticket,
                requester,
                side,
                card,
                marks,
                has_grid,
            } => {
                ensure!(ticket > p.ticket, "Expired approval");
                p.ticket = ticket;
                self.check_library_pair(who, requester)?;
                let pending = self
                    .participants
                    .get_mut(&requester)
                    .unwrap()
                    .library_requests
                    .get_mut(side)
                    .context("Invalid deck")?;
                let request = pending
                    .filter(|r| {
                        r.owner == who
                            && r.id == card.id
                            && r.until > self.now
                            && r.rev == self.board.decks[side].rev
                    })
                    .context("This DJ's request expired or changed")?;
                *pending = None;
                let mut m = Change::select(side, card.id, *marks, request.rev + 1);
                m.has_grid = Some(has_grid);
                self.load_from(requester, who, m, *card, ticket)?;
            }
            Msg::Manage(choice) => {
                ensure!(
                    !self.moving(),
                    "The clock is moving. Try again in a moment."
                );
                self.manage(who, choice)?
            }
            Msg::Lead(cmd) => self.lead(who, cmd)?,
            Msg::Bridge(event) => self.bridge(who, *event)?,
            Msg::Assign {
                ticket,
                index,
                previous,
                sample,
            } => {
                if ticket <= p.ticket {
                    return Ok(());
                }
                p.ticket = ticket;
                let result = self.assign_sample(who, ticket, index, previous, sample);
                self.participants[&who].send(&Msg::Received(ticket));
                result?;
            }
            Msg::Prime {
                ticket,
                card,
                reason,
            } => {
                if ticket <= p.ticket {
                    return Ok(());
                }
                p.ticket = ticket;
                let index = match reason {
                    Reason::Next => 0,
                    Reason::Hover => 1,
                    _ => bail!("Choose a preview source"),
                };
                if let Some(c) = &card
                    && p.hints[index]
                        .and_then(|k| self.cache.get(&k))
                        .is_some_and(|s| s.card.id == c.id)
                {
                    return Ok(());
                }
                p.hints[index] = None;
                self.prune();
                if let Some(c) = card {
                    if self
                        .tracks
                        .iter()
                        .flatten()
                        .any(|k| self.cache[k].card.id == c.id)
                    {
                        return Ok(());
                    }
                    let key = self.reserve(who, c, reason, ticket)?;
                    self.participants.get_mut(&who).unwrap().hints[index] = Some(key);
                    self.dirty = true;
                }
            }
            Msg::Action { ticket, m, card } => {
                let m = *m;
                if ticket <= p.ticket {
                    return Ok(());
                }
                p.ticket = ticket;
                ensure!(m.side < DECKS, "Invalid deck");
                if m.next_beat {
                    ensure!(
                        matches!(
                            m.op,
                            Op::Play | Op::Pause | Op::Fader | Op::ToggleFader | Op::Low
                        ),
                        "Only transport and mixer buttons can snap"
                    );
                    let delay = self.board.button_delay()?;
                    if delay > 0 {
                        // Validate at the press and again on the beat. Keep the
                        // original timing choice in the recording and export.
                        self.check_media(who, m)?;
                        if m.replaces_partner() {
                            self.interrupt("Decks changed. Try the handoff again.")
                        }
                        ensure!(self.future.len() < 1024, "Too many pending beat gestures");
                        self.order += 1;
                        self.future.insert((self.now + delay, self.order), (who, m));
                        return Ok(());
                    }
                }
                self.action(who, m, card.map(|c| *c), ticket)?
            }
            _ => bail!("Unexpected room operation"),
        }
        Ok(())
    }
    fn check_library_pair(&self, from: Actor, to: Actor) -> Result<()> {
        ensure!(
            from != to
                && [from, to].into_iter().all(|a| self
                    .participants
                    .get(&a)
                    .is_some_and(|p| p.person.can_share())),
            "Choose another connected DJ with library sharing"
        );
        Ok(())
    }

    fn load_from(
        &mut self,
        who: Actor,
        source: Actor,
        m: Change,
        card: Card,
        ticket: u64,
    ) -> Result<()> {
        let i = m.side;
        self.trial(who, m)?;
        self.interrupt("The track changed. Pass the clock once it’s ready.");
        let key = self.reserve(source, card, Reason::Load, ticket)?;
        self.tracks[i] = Some(key);
        self.cue_maps[i] = (Some(source), None);
        self.loaded_by[i] = self.participants[&who].person.name.clone();
        self.aims[i] = Aim::default();
        self.commit(who, m)?;
        self.prune();
        Ok(())
    }

    fn action(&mut self, who: Actor, m: Change, card: Option<Card>, ticket: u64) -> Result<()> {
        let i = m.side;
        ensure!(
            i < DECKS && !matches!(m.op, Op::Ready | Op::Resume | Op::Retry | Op::DetailedParts),
            "Reserved operation"
        );
        let m = m.resolve(&self.board);
        let d = self.board.decks[i];
        if m.op == Op::Select {
            let card = card
                .filter(|c| c.id == m.id)
                .context("Choose your local track")?;
            return self.load_from(who, who, m, card, ticket);
        }
        if m.op == Op::Unload {
            self.trial(who, m)?;
            self.interrupt("The track changed. Pass the clock once it’s ready.");
            self.tracks[i] = None;
            self.cue_maps[i] = Default::default();
            self.loaded_by[i] = Default::default();
            self.aims[i] = Aim::default();
            self.commit(who, m)?;
            self.prune();
            return Ok(());
        }
        if m.op == Op::Offer
            && let Some(a) = m.recipient
        {
            ensure!(
                a != who && self.participants.get(&a).is_some_and(|p| p.person.live),
                "Choose another connected DJ"
            );
        }
        if m.op.output_setting()
            || matches!(
                m.op,
                Op::Master
                    | Op::Cross
                    | Op::SelectFx
                    | Op::Sample
                    | Op::SampleLevel
                    | Op::BeatOn
                    | Op::BeatDepth
                    | Op::BeatSelect
                    | Op::BeatTarget
                    | Op::BeatTime
                    | Op::FxParts
            )
        {
            ensure!(
                self.may_edit_mixer(who),
                "Take a deck or ask the leader to adjust the shared mixer"
            )
        }
        // Only clients that can show a pending jump opt in. Older clients
        // still get a retry notice and must never jump unexpectedly.
        if m.op == Op::Seek
            && d.playing
            && m.partner.is_none()
            && !d.jog.moving()
            && !d.holding
            && let Some(timeout) = m.seek_timeout_ms
        {
            // Validate authority, exact edit and beat correction before
            // superseding a previous request. An invalid peer cannot cancel it.
            let after = self.trial(who, m)?.decks[i];
            let key = self.tracks[i].context("Choose a track first")?;
            self.aims[i].pending = None;
            self.load_changed = true;
            if !self.ready_at(key, after.pos as usize) {
                if self.unavailable(key, after.pos as usize) {
                    self.refused(i, after.pos as usize);
                }
                ensure!(
                    !self.unavailable(key, after.pos as usize),
                    "This part of the track is unavailable"
                );
                let ms = timeout.min(5000);
                self.aims[i].pending = Some(PendingSeek {
                    who,
                    input: m.input,
                    at: after.pos,
                    until: self.now + u64::from(ms) * u64::from(RATE) / 1000,
                });
                self.dirty = true;
                return Ok(());
            }
        }
        if m.op == Op::Seek && !d.playing && m.partner.is_none() && !d.jog.moving() {
            let key = self.tracks[i].context("Choose a track first")?;
            ensure!(
                m.rev == d.rev
                    && m.id == d.id
                    && (d.owner == Some(who) || self.shared_control(who)),
                "Deck or owner changed. Seek again"
            );
            let slot = &self.cache[&key];
            let limit = slot.spec.as_ref().map_or(MAX_FRAMES, |s| s.frames);
            ensure!(
                (0.0..limit as f64).contains(&m.value),
                "Position outside the track"
            );
            if self.unavailable(key, m.value as usize) {
                self.refused(i, m.value as usize);
            }
            ensure!(
                !self.unavailable(key, m.value as usize),
                "That part of the track is unavailable. Choose a buffered position or reload the track"
            );
            // A Play pressed at a previous position cannot arm a new seek.
            self.cancel_start(i);
            self.aims[i].pending = None;
            self.aims[i].seek = Some((who, m.value));
            self.dirty = true;
            self.load_changed = true;
            return Ok(());
        }
        if m.op == Op::Sample {
            self.check_sample(m)?;
        }
        self.check_media(who, m)?;
        self.commit(who, m)
    }
    fn cancel_start(&mut self, side: usize) {
        self.future.retain(|_, (_, c)| {
            c.op != Op::Play
                || (c.side != side && (c.partner.is_none() || c.partner_side() != side))
        });
    }
    pub(super) fn check_media(&mut self, who: Actor, m: Change) -> Result<()> {
        let i = m.side;
        let d = self.board.decks[i];
        if matches!(
            m.op,
            Op::Play
                | Op::CueOn
                | Op::Keyboard
                | Op::Split
                | Op::CopyDeck
                | Op::Scrub
                | Op::ScrubTo
                | Op::AlignPoint
        ) && (self.aims[i].seek.is_some() || !d.ready())
        {
            self.refused(i, self.focus(i));
            bail!("Preparing audio. Press again when ready")
        }
        let b = self.trial(who, m)?;
        // A transport gesture supersedes the old target even if its own
        // audio still needs work. Mixer adjustments must leave it alone.
        if self.aims[i].pending.is_some()
            && matches!(
                m.op,
                Op::Seek
                    | Op::Play
                    | Op::Pause
                    | Op::Touch
                    | Op::Scrub
                    | Op::ScrubTo
                    | Op::Wheel
                    | Op::Reverse
                    | Op::CueOn
                    | Op::ReturnCue
                    | Op::AlignPoint
                    | Op::Loop
                    | Op::LoopIn
                    | Op::LoopOut
                    | Op::ResizeLoop
                    | Op::CueLoop
                    | Op::Grid
                    | Op::Sync
                    | Op::TempoMaster
                    | Op::BeatJump
                    | Op::Jump
                    | Op::Nudge
            )
        {
            self.aims[i].pending = None;
            self.load_changed = true;
        }
        // A master scrub can also move its playing followers on release.
        for side in 0..DECKS {
            let after = b.decks[side];
            let before = self.board.decks[side];
            if after.ready()
                && (after.pos != before.pos
                    || after.loop_in != before.loop_in
                    || !before.sounding() && after.sounding()
                    || (m.replaces_partner() && side == m.partner_side()))
            {
                let replacement = m.replaces_partner() && side == m.partner_side();
                let key =
                    self.tracks[if replacement { i } else { side }].context("Load this deck")?;
                for target in [Some(after.pos), after.looping().then_some(after.loop_in)]
                    .into_iter()
                    .flatten()
                {
                    if target < after.length as f64 && !self.ready_at(key, target as usize) {
                        self.refused(if replacement { i } else { side }, target as usize);
                        ensure!(
                            !self.unavailable(key, target as usize),
                            "The supplier left before that beat arrived. Choose a buffered position"
                        );
                        self.aims[if replacement { i } else { side }].extra =
                            Some((target as usize, self.now + 480000));
                        self.dirty = true;
                        bail!(
                            "Deck {} is preparing that position. Press again when buffered",
                            side + 1
                        )
                    }
                }
            }
        }
        Ok(())
    }
    pub(super) fn may_edit_mixer(&self, who: Actor) -> bool {
        self.live(who)
            && self.access(who) != Access::Listener
            && (self.turn.timing.leader == Some(who)
                || self.settings.controls_all(who)
                || self.board.decks.iter().any(|d| d.owner == Some(who)))
    }
    pub(super) fn shared_control(&self, who: Actor) -> bool {
        self.settings.controls_all(who) && self.live(who) && self.access(who) != Access::Listener
    }
    fn trial(&self, who: Actor, m: Change) -> Result<Board> {
        let mut b = self.board;
        if self.shared_control(who) {
            b.apply_shared(who, m)?;
        } else {
            b.apply(who, m)?;
        }
        ensure!(!has_split_bass(&b) || self.participants.values().all(|p| !p.person.connected || p.person.build.network.minor>=FOUR_PART_MINOR),"Everyone in the room needs an update to split Bass from Other");
        Ok(b)
    }
    pub(super) fn commit(&mut self, who: Actor, m: Change) -> Result<()> {
        let b = self.trial(who, m)?;
        let i = m.side;
        if matches!(m.op, Op::Claim | Op::Release) {
            self.aims[i].seek = None;
        }
        if m.replaces_partner() {
            let j = m.partner_side();
            self.tracks[j] = self.tracks[i];
            self.loaded_by[j] = self.loaded_by[i].clone();
            self.cue_maps[j] = self.cue_maps[i].clone();
            self.aims[j] = Aim::default();
        }
        for side in 0..DECKS {
            let prior = self.board.decks[side];
            let next = b.decks[side];
            if next.rev != prior.rev
                || next.id != prior.id
                || next.owner != prior.owner
                || next.pos != prior.pos
                || next.playing != prior.playing
                || next.sync != prior.sync
                || next.leader != prior.leader
                || next.pass_id != prior.pass_id
                || next.holding != prior.holding
                || next.jog.moving()
                || next.loop_in != prior.loop_in
                || next.loop_out != prior.loop_out
            {
                self.aims[side].pending = None;
            }
            if next.rev != prior.rev || next.id != prior.id {
                for p in self.participants.values_mut() {
                    p.studio[side] = None;
                }
            }
            if let Some(owner) = next.owner
                && let Some(text) = b.sync_notice(&self.board, side)
            {
                self.notice(owner, text);
            }
            if next.rev != prior.rev
                || next.owner != prior.owner
                || (!prior.playing && (next.pos != prior.pos || next.jog.pointer))
            {
                self.cancel_start(side);
            }
        }
        self.seq += 1;
        self.board = b;
        let item = Move {
            event: Event {
                at: self.now,
                seq: self.seq,
                who,
                change: m,
                board: b,
            },
            slots: self.tracks,
        };
        self.broadcast(&Msg::Commit(Box::new(item.clone())), true);
        self.journal.push_back(item);
        if m.replaces_partner() {
            self.prune()
        }
        self.dirty = true;
        self.load_changed = true;
        Ok(())
    }
}
