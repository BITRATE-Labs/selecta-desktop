use super::*;

impl Clock {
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
            self.board.advance(t - self.now);
            self.now = t;
            if let Err(e) = self.action(who, m, None, 0) {
                self.notice(who, e)
            }
        }
        self.board.advance(at - self.now);
        self.now = at;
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
                if p.person.live
                    && (holds || !listener)
                    && p.person.connected
                    && p.person.build.network.minor >= pointers::MINOR
                {
                    self.pointers.put(who, point);
                }
                return Ok(());
            }
            Msg::Pong(t) if t >= p.rtt_seen && t <= self.now => {
                p.rtt_seen = t;
                p.person.rtt_ms = ((self.now - t) / 48).min(30_000) as u32;
                return Ok(());
            }
            Msg::Live(_) if p.joining => {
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
    fn action(&mut self, who: Actor, m: Change, card: Option<Card>, ticket: u64) -> Result<()> {
        let i = m.side;
        ensure!(
            i < DECKS && !matches!(m.op, Op::Ready | Op::Resume | Op::Retry | Op::DetailedParts),
            "Reserved operation"
        );
        let m = m.resolve(&self.board);
        let d = self.board.decks[i];
        if m.op == Op::Select {
            self.trial(who, m)?;
            self.interrupt("The track changed. Pass the clock once it’s ready.");
            let card = card
                .filter(|c| c.id == m.id)
                .context("Choose your local track")?;
            let key = self.reserve(who, card, Reason::Load, ticket)?;
            self.tracks[i] = Some(key);
            self.loaded_by[i] = self.participants[&who].person.name.clone();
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
                self.turn.timing.leader == Some(who)
                    || self.shared_control(who)
                    || self.board.decks.iter().any(|d| d.owner == Some(who)),
                "Take a deck or ask the leader to adjust the shared mixer"
            )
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
            ensure!(
                !self.unavailable(key, m.value as usize),
                "That part of the track is unavailable. Choose a buffered position or reload the track"
            );
            // A Play pressed at a previous position cannot arm a new seek.
            self.cancel_start(i);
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
    fn check_media(&mut self, who: Actor, m: Change) -> Result<()> {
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
        ) {
            ensure!(
                self.aims[i].seek.is_none() && d.ready(),
                "Preparing audio. Press again when ready"
            );
        }
        let b = self.trial(who, m)?;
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
    fn shared_control(&self, who: Actor) -> bool {
        self.settings.open_control && self.live(who) && self.access(who) != Access::Listener
    }
    fn trial(&self, who: Actor, m: Change) -> Result<Board> {
        let mut b = self.board;
        if self.shared_control(who) {
            b.apply_shared(who, m)?;
        } else {
            b.apply(who, m)?;
        }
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
            self.aims[j] = Aim::default();
        }
        for side in 0..DECKS {
            let prior = self.board.decks[side];
            let next = b.decks[side];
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
