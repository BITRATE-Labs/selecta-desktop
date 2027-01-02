use super::*;
mod loads;

/// Older moves in one answer, about 40 KB. The room's timing waits behind them.
const OLDER: usize = 8;

impl Waiting for Clock {
    fn waits(&self) -> &Vec<Wait> {
        &self.waits
    }
    fn waits_mut(&mut self) -> &mut Vec<Wait> {
        &mut self.waits
    }
    fn now(&self) -> u64 {
        self.now
    }
    fn board(&self) -> &Board {
        &self.board
    }
    fn try_on(&self, board: Board, who: Actor, m: Change) -> Result<Board> {
        self.trial_on(board, who, m)
    }
    fn happen(&mut self, who: Actor, m: Change) -> Result<()> {
        self.commit(who, m)
    }
    fn coming(&self, side: usize) -> Option<usize> {
        let spec = self.tracks[side].and_then(|key| self.cache[&key].spec.as_ref());
        Some(spec.map_or(MAX_FRAMES, |s| s.frames))
    }
    fn lacking(&mut self, side: usize, at: usize) -> Result<bool> {
        let key = self.tracks[side].context("Load this deck")?;
        if self.ready_at(key, at) {
            return Ok(false);
        }
        if self.unavailable(key, at) {
            self.refused(side, at);
            bail!("The supplier left before that beat arrived. Choose a buffered position")
        }
        Ok(true)
    }
    fn refused(&mut self, side: usize, at: usize) {
        if let Some(key) = self.tracks[side] {
            let range = self.cache[&key].range(at);
            self.trouble("refused a move on deck", side + 1, Some(side), key, range);
        }
    }
    fn changed(&mut self) {
        self.load_changed = true;
        self.dirty = true;
    }
    fn pressed(&mut self, side: usize) {
        if !self.board.decks[side].playing {
            // A Play pressed at a previous position cannot arm a new one.
            self.cancel_start(side);
        }
    }
}
impl Clock {
    fn advance_to(&mut self, at: u64) {
        // Integrate between edits so a tempo change affects only future beats.
        let late = self.follow(at);
        self.board.advance(at - self.now);
        self.now = at;
        for (side, at) in late {
            self.refused(side, at);
            self.load_changed = true;
        }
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
            let ((t, order), (who, m)) = self.future.pop_first().unwrap();
            self.advance_to(t);
            let result = if self.paired_bass.remove(&order) {
                self.queued_bass(who, t, order, m)
            } else {
                self.action(who, m, None, 0)
            };
            if let Err(e) = result {
                self.notice(who, e)
            }
        }
        self.advance_to(at);
        self.guard();
        Ok(())
    }
    pub(super) fn command(&mut self, who: Actor, msg: Msg) -> Result<()> {
        let p = self
            .participants
            .get_mut(&who)
            .context("DJ left the room")?;
        match msg {
            Msg::Pong(t) if t >= p.rtt_seen && t <= self.now => {
                p.rtt_seen = t;
                let ms = ((self.now - t) / 48).min(30_000) as u32;
                p.person.rtt_ms = ms;
                p.rtt_usual = Some(p.rtt_usual.map_or(ms, |usual| {
                    ms.min(usual + ms.saturating_sub(usual).div_ceil(40))
                }));
                p.pace.answer(ms, self.now, p.receiving.total.1);
                if let Some(port) = &p.ports.bulk {
                    port.speed(p.pace.speed());
                }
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
                self.studio_joined = true;
                if p.person.access != Access::Listener {
                    // Deleted while this desk was out of reach.
                    for (id, by) in self.chat.iter().filter_map(|c| Some((c.id, c.deleted?))) {
                        p.send(&Msg::Annotated(by, Annotation::DeleteChat { id }));
                    }
                }
                self.roster_changed = true;
                self.dirty = true;
                return Ok(());
            }
            Msg::Leave => {
                let pair = p.pair.unwrap();
                self.disconnect(pair, true);
                return Ok(());
            }
            Msg::PastVoice { from, until } if p.person.live => {
                // Keep timing reports close behind the reply, as for moves.
                let voice = &self.air.spoken;
                let first = voice.partition_point(|s| s.end() <= from);
                let part = voice.range(first..).take_while(|s| s.at < until).take(48);
                p.send(&Msg::Spoken(part.cloned().collect()));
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
            Msg::BufferHints { .. }
            | Msg::Studio(_)
            | Msg::React(_)
            | Msg::ReactOn(..)
            | Msg::Annotate(_)
            | Msg::Pointer(_)
            | Msg::Voice(_) => return self.participant_update(who, msg),
            Msg::Older(_) | Msg::Decoded(..) | Msg::Checking(..) => {
                return self.library_reply(who, msg);
            }
            _ => {}
        }
        ensure!(p.person.live, "Wait until your mix is in sync");
        if p.person.access == Access::Listener {
            ensure!(
                self.allowed_listener_command(who, &msg),
                "Listeners can’t change the mix. Ask to play first"
            );
        }
        self.live_command(who, msg)
    }

    fn participant_update(&mut self, who: Actor, msg: Msg) -> Result<()> {
        let p = self.participants.get_mut(&who).unwrap();
        let listener = p.person.access == Access::Listener;
        match msg {
            Msg::BufferHints {
                side,
                id,
                rev,
                positions,
                regions,
            } => {
                if !listener && p.active() {
                    self.buffer_hints(who, side, id, rev, positions, regions);
                }
            }
            Msg::Studio(report) => {
                let side = report.side;
                let d = self.board.decks.get(side).context("Invalid Studio deck")?;
                if p.person.connected && p.person.live && report.matches(d) {
                    p.studio[side] = Some(report);
                }
            }
            Msg::React(kind) => self.react(who, kind, None),
            Msg::ReactOn(kind, deck) => self.react(who, kind, Some(deck)),
            Msg::Annotate(message) => self.annotate(who, message),
            Msg::Pointer(point) => {
                // Guests using the full desk can point before a deck is offered.
                // Pointer packets never enter the action or ownership paths.
                if self.settings.cursors_allowed() && p.person.live && p.person.connected {
                    self.pointers.put(who, point);
                }
            }
            Msg::Voice(s) => {
                self.speak(who, s);
            }
            _ => bail!("Unexpected room operation"),
        }
        Ok(())
    }

    fn buffer_hints(
        &mut self,
        who: Actor,
        side: usize,
        id: Id,
        rev: u64,
        positions: [Option<usize>; 8],
        regions: BufferRegions,
    ) {
        if let Some(deck) = self.board.decks.get(side)
            && deck.id == id
            && deck.rev == rev
            && let Some(key) = self.tracks[side]
            && let Some(source) = self.cache.get(&key).map(|slot| slot.source)
            && (source == who || self.can_hover(who, side))
        {
            // Hover can move independently of every saved cue. It changes
            // transfer order only and needs no new snapshot or studio job.
            self.regions[side].remember(source, who, deck, regions, self.now);
            if who != source {
                return;
            }
            let next = positions.map(|at| at.filter(|&n| n < deck.length));
            if next == self.hints[side] {
                return;
            }
            // A marker can move up the list as other windows finish.
            // Keep its age, but start over for a moving target.
            self.hint_since[side] = next.map(|at| {
                self.hints[side]
                    .iter()
                    .position(|&old| old == at)
                    .map_or(self.now, |i| self.hint_since[side][i])
            });
            self.hints[side] = next;
            self.dirty = true;
        }
    }

    fn library_reply(&mut self, who: Actor, msg: Msg) -> Result<()> {
        let p = self.participants.get_mut(&who).unwrap();
        match msg {
            Msg::Older(seq) => {
                let end = self.journal.partition_point(|m| m.event.seq < seq);
                let part = self.journal.range(end.saturating_sub(OLDER)..end);
                p.send(&Msg::History(part.map(Move::instant_history).collect()));
            }
            Msg::Decoded(key, audio) => {
                self.decoded(who, key, audio);
            }
            Msg::Checking(key, true) if self.cache.contains_key(&key) => {
                p.checking.insert(key, self.now + transfer::CHECK);
            }
            Msg::Checking(key, _) => {
                p.checking.remove(&key);
                self.dirty = true;
            }
            _ => bail!("Unexpected room operation"),
        }
        Ok(())
    }

    fn allowed_listener_command(&self, who: Actor, msg: &Msg) -> bool {
        // A listener can ask to play, and can play only a deck someone
        // deliberately passed to them.
        match msg {
            Msg::Manage(Manage::Request | Manage::Withdraw | Manage::Handle { .. }) => true,
            Msg::Action { m, .. } => self.board.decks.get(m.side).is_some_and(|d| {
                d.owner == Some(who)
                    || (matches!(m.op, Op::Claim | Op::Decline)
                        && d.offered
                        && d.recipient == Some(who))
            }),
            Msg::Prime { .. } => self.board.decks.iter().any(|d| d.owner == Some(who)),
            _ => false,
        }
    }

    fn live_command(&mut self, who: Actor, msg: Msg) -> Result<()> {
        match msg {
            Msg::Library(..)
            | Msg::LibraryRequest(..)
            | Msg::LibraryReplace(..)
            | Msg::LibraryApproval { .. } => {
                return self.library_command(who, msg);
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
                if !self.accept_ticket(who, ticket) {
                    return Ok(());
                }
                let result = self.assign_sample(who, ticket, index, previous, sample);
                self.participants[&who].send(&Msg::Received(ticket));
                result?;
            }
            Msg::Prime {
                ticket,
                card,
                reason,
            } => return self.preview(who, ticket, card, reason),
            Msg::Transport { ticket, press } => return self.request_transport(who, ticket, press),
            Msg::Action { ticket, m, card } => {
                return self.request_press(who, ticket, *m, card.map(|c| *c));
            }
            _ => bail!("Unexpected room operation"),
        }
        Ok(())
    }

    fn request_transport(&mut self, who: Actor, ticket: u64, press: DeckPress) -> Result<()> {
        if !self.accept_ticket(who, ticket) {
            return Ok(());
        }
        let moves = press.changes(&self.board, who)?;
        if matches!(press.action, Transport::Stop { .. } | Transport::Unload) {
            for &edit in &press.decks {
                if press.action.eligible(&self.board, who, edit) {
                    self.take_back(edit.0);
                }
            }
        }
        if press.action.paired() {
            ensure!(
                matches!(press.action, Transport::SwapBass { .. }),
                "Invalid room mixer action"
            );
            return self.bass_pair(who, moves[0], moves[1], true);
        }
        for m in moves {
            if let Err(e) = self.action(who, m, None, ticket) {
                self.notice(who, e);
            }
        }
        Ok(())
    }

    fn accept_ticket(&mut self, who: Actor, ticket: u64) -> bool {
        let peer = self.participants.get_mut(&who).unwrap();
        if ticket <= peer.ticket {
            return false;
        }
        peer.ticket = ticket;
        true
    }

    fn library_command(&mut self, who: Actor, msg: Msg) -> Result<()> {
        match msg {
            Msg::Library(to, body) => {
                ensure!(body.len() <= sharing::MAX_BYTES, "Library page too large");
                self.check_library_pair(who, to)?;
                self.participants[&to].send(&Msg::Library(who, body));
            }
            Msg::LibraryRequest(owner, side, id, rev, match_loudness) => {
                let request = LibraryRequest {
                    replace: None,
                    match_loudness,
                    owner,
                    id,
                    rev,
                    until: self.now + 30 * RATE as u64,
                };
                self.ask_for_track(who, side, request)?;
            }
            Msg::LibraryReplace(owner, side, id, replace, match_loudness) => {
                let request = LibraryRequest {
                    replace: Some(replace),
                    match_loudness,
                    owner,
                    id,
                    rev: replace.before,
                    until: self.now + 30 * RATE as u64,
                };
                self.ask_for_track(who, side, request)?;
            }
            Msg::LibraryApproval {
                ticket,
                requester,
                side,
                card,
                marks,
                has_grid,
                no_tempo,
            } => {
                ensure!(self.accept_ticket(who, ticket), "Expired approval");
                let request = self.requested(who, requester, side, card.id)?;
                let mut m = request.select(side, *marks);
                // The request cannot say, so the deck keeps its switches.
                let d = &self.board.decks[side];
                (m.load.sync, m.load.lock) = (d.sync, d.lock);
                m.has_grid = Some(has_grid);
                m.no_tempo = no_tempo;
                self.load_from(requester, who, m, *card, ticket)?;
            }
            _ => bail!("Unexpected room operation"),
        }
        Ok(())
    }
    fn requested(
        &mut self,
        who: Actor,
        requester: Actor,
        side: usize,
        id: Id,
    ) -> Result<LibraryRequest> {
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
                    && r.id == id
                    && r.until > self.now
                    && r.rev == self.board.decks[side].rev
            })
            .context("This DJ's request expired or changed")?;
        *pending = None;
        Ok(request)
    }

    fn preview(
        &mut self,
        who: Actor,
        ticket: u64,
        card: Option<Card>,
        reason: Reason,
    ) -> Result<()> {
        if !self.accept_ticket(who, ticket) {
            return Ok(());
        }
        let p = self.participants.get_mut(&who).unwrap();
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
        Ok(())
    }

    fn queued_bass(&mut self, who: Actor, at: u64, order: u64, first: Change) -> Result<()> {
        let key = (at, order.checked_add(1).context("Invalid beat order")?);
        let &(other, second) = self.future.get(&key).context("Missing bass control")?;
        ensure!(
            who == other
                && first.op == Op::Low
                && second.op == Op::Low
                && first.side < DECKS
                && second.side < DECKS
                && first.side != second.side,
            "Invalid bass controls"
        );
        self.future.remove(&key);
        self.bass_pair(who, first, second, false)
    }

    fn bass_pair(
        &mut self,
        who: Actor,
        first: Change,
        second: Change,
        schedule: bool,
    ) -> Result<()> {
        // Check both edits before cutting either channel. The two ordinary
        // commits keep the same room frame and replay on older clients.
        self.trial_on(self.trial(who, first)?, who, second)?;
        if schedule {
            let delay = self.board.press_delay(&first)?;
            if delay > 0 {
                ensure!(self.future.len() <= 1022, "Too many pending beat gestures");
                self.paired_bass.insert(self.order + 1);
                for m in [first, second] {
                    self.order += 1;
                    self.future.insert((self.now + delay, self.order), (who, m));
                }
                return Ok(());
            }
        }
        self.commit(who, first)?;
        self.commit(who, second)
    }

    fn request_press(
        &mut self,
        who: Actor,
        ticket: u64,
        m: Change,
        card: Option<Card>,
    ) -> Result<()> {
        if !self.accept_ticket(who, ticket) {
            return Ok(());
        }
        ensure!(m.side < DECKS, "Invalid deck");
        let ahead = self.early.ahead(&self.waits, self.board, m.side, self.now);
        let m = m.resolve(&ahead);
        let d = &self.board.decks[m.side];
        let theirs = (d.id, d.rev) == (m.id, m.rev)
            && (self.shared_control(who) || d.owner.is_none_or(|owner| owner == who));
        if theirs {
            if matches!(m.op, Op::Pause | Op::ReturnCue) {
                self.take_back(m.side);
                if m.partner.is_some() {
                    self.take_back(m.partner_side());
                }
            }
            // Also the place it is at already.
            if matches!(m.op, Op::Seek | Op::CueLoop) && !self.board.decks[m.side].playing {
                self.cancel_start(m.side);
            }
            // A chosen place is shown and fetched while the track loads.
            if m.op == Op::Seek {
                self.early.stop(m.side);
            } else if self.early.keep(&self.board, who, m, self.now) {
                return Ok(());
            }
        }
        self.pressed(who, ticket, m, card)
    }
    /// Whatever would still start this deck, now or on its beat, does not.
    fn take_back(&mut self, side: usize) {
        self.early.stop(side);
        self.cancel_start(side);
        if !self.board.decks[side].playing {
            self.waits.retain_mut(|w| !w.plays(side) || w.leave(side));
        }
        self.changed();
    }
    /// The track is ready: do what was pressed meanwhile.
    pub(super) fn press_early(&mut self) {
        for (who, m, until) in self.early.due(&self.board, self.now) {
            // Nor on a beat after that.
            if self.too_late(&m, until) {
                continue;
            }
            if let Err(e) = self.pressed(who, 0, m, None) {
                self.notice(who, e);
            }
            for w in self.waits.iter_mut().filter(|w| w.on(m.side).is_some()) {
                w.until = w.until.min(until);
            }
        }
    }
    fn pressed(&mut self, who: Actor, ticket: u64, m: Change, card: Option<Card>) -> Result<()> {
        if m.next_beat {
            ensure!(
                matches!(
                    m.op,
                    Op::Play | Op::Pause | Op::Fader | Op::ToggleFader | Op::Low
                ),
                "Only transport and mixer buttons can snap"
            );
        }
        let delay = self.delay(&m)?;
        if delay > 0 && !self.plays_already(who, m) {
            // Validate at the press and again on the beat. Keep the
            // original timing choice in the recording and export.
            self.trial(who, m)?;
            if m.replaces_partner() {
                self.interrupt("Decks changed. Try the handoff again.")
            }
            ensure!(self.future.len() < 1024, "Too many pending beat gestures");
            self.order += 1;
            self.future.insert((self.now + delay, self.order), (who, m));
            return Ok(());
        }
        self.action(who, m, card, ticket)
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
        let mut m = m;
        let controls = self.prepare_load(who, &mut m)?;
        let key = self.reserve(source, card, Reason::Load, ticket)?;
        self.interrupt("The track changed. Pass the clock once it’s ready.");
        for control in controls {
            self.commit(who, control)?;
        }
        self.tracks[i] = Some(key);
        self.cue_maps[i] = (Some(source), None);
        self.loaded_by[i] = self.participants[&who].person.name.clone();
        self.hints[i] = Default::default();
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
        if m.op == Op::Mic && m.value == 0. {
            // Your own you can always turn off, also without a deck.
            match self.board.mic {
                None => return Ok(()),
                Some(mic) if mic.who == who => return self.commit(who, m),
                _ => {}
            }
        }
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
            self.hints[i] = Default::default();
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
                    | Op::Mic
            )
        {
            ensure!(
                self.may_edit_mixer(who),
                "Take a deck or ask the leader to adjust the shared mixer"
            )
        }
        if m.op == Op::Mic && m.value != 0. {
            self.interrupt("The audience mic is on. Pass the clock after it.")
        }
        if m.op == Op::Sample {
            self.check_sample(m)?;
        }
        self.press(who, m)
    }
    fn cancel_start(&mut self, side: usize) {
        self.future.retain(|_, (_, c)| {
            if c.op != Op::Play && !c.hot_cue
                || (c.side != side && (c.partner.is_none() || c.partner_side() != side))
            {
                return true;
            }
            let Some(rest) = c.without(side) else {
                return false;
            };
            *c = rest;
            true
        });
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
    pub(super) fn trial(&self, who: Actor, m: Change) -> Result<Board> {
        self.trial_on(self.board, who, m)
    }
    fn trial_on(&self, mut b: Board, who: Actor, m: Change) -> Result<Board> {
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
        if m.replaces_partner() {
            let j = m.partner_side();
            self.tracks[j] = self.tracks[i];
            self.loaded_by[j] = self.loaded_by[i].clone();
            self.cue_maps[j] = self.cue_maps[i].clone();
            self.hints[j] = Default::default();
        }
        self.replace(m, &b);
        for side in 0..DECKS {
            let prior = self.board.decks[side];
            let next = b.decks[side];
            if next.rev != prior.rev || next.id != prior.id || next.owner != prior.owner {
                self.regions[side] = Default::default();
                self.early.stop(side);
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
                // A cue pressed before the stop would start it again.
                || (prior.playing && !next.playing && m.op != Op::CueOff)
                || (!prior.playing
                    && m.place.is_none()
                    && (next.pos != prior.pos || next.jog.pointer || next.holding))
            {
                self.cancel_start(side);
            }
        }
        self.seq += 1;
        if b.mic.map(|m| m.who) != self.board.mic.map(|m| m.who) {
            self.air.open(self.now);
        }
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
