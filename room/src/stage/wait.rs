//! A move whose audio is not here yet. The room's clock waits this way for
//! every DJ, and a computer outside a room for a track that still arrives.
use super::*;
use selecta_engine::mix;

// Coalescing can skip several turns of the mouse. Bound the leg from the
// actual playhead before queuing or recording it. All mixers, including older
// room peers and replays, receive the same ordinary pointer target.
fn limit_paused_drag(m: &mut Change, board: &Board) {
    if m.op == Op::ScrubTo
        && let Some(deck) = board.decks.get(m.side)
        && !deck.playing
        && let Some(p) = m.pointer_move
        && !p.overview
        && (0.0..deck.length as f64).contains(&m.value)
    {
        let distance = 2.5 * f64::from(p.frames);
        m.value = m.value.clamp(deck.pos - distance, deck.pos + distance);
    }
}

/// What is left of a waiting press once this deck does something else. Its
/// start, pad or loop ends, and the other layer goes on.
pub(crate) fn off_deck(m: Change, side: usize) -> Option<Change> {
    let waits = matches!(m.op, Op::Play | Op::Loop) || m.hot_cue;
    let here = m.side == side || m.partner.is_some() && m.partner_side() == side;
    if waits && here {
        m.without(side)
    } else {
        Some(m)
    }
}

/// A start that was asked for never happens later than this.
const SOON: u64 = 2 * RATE as u64;

/// Presses on decks whose track is still loading, in the order they came.
#[derive(Default)]
pub(crate) struct Early(Vec<(Actor, Change, u64)>);
impl Early {
    /// Whether the deck is loading and the press needs no other answer now.
    pub fn keep(&mut self, board: &Board, who: Actor, m: Change, now: u64) -> bool {
        let d = &board.decks[m.side];
        if d.ready() || d.id == Id::default() || (m.id, m.rev) != (d.id, d.rev) {
            return false;
        }
        // There is no record to hold yet.
        if matches!(
            m.op,
            Op::Touch
                | Op::LetGo
                | Op::Wheel
                | Op::Scrub
                | Op::ScrubTo
                | Op::EndScrub
                | Op::Reverse
        ) {
            return true;
        }
        if m.op == Op::CueOff {
            self.0.retain(|e| e.1.side != m.side || e.1.op != Op::CueOn);
            return true;
        }
        let starts = matches!(m.op, Op::Play | Op::CueOn) || m.hot_cue;
        let stops = matches!(m.op, Op::Pause | Op::ReturnCue);
        let places = matches!(m.op, Op::Seek | Op::CueLoop | Op::Jump | Op::BeatJump);
        let setting = matches!(
            m.op,
            Op::Sync
                | Op::TempoMaster
                | Op::Lock
                | Op::TempoLock
                | Op::ResetPitch
                | Op::Range
                | Op::Pitch
                | Op::Slip
                | Op::Transpose
                | Op::Parts
                | Op::Loop
        );
        if !(starts || stops || places || setting) || m.partner.is_some() || self.0.len() >= 64 {
            return false;
        }
        let mine = |(by, old, _): &(Actor, Change, u64)| *by == who && old.side == m.side;
        // A second press on a button takes the first one back. Play has Pause
        // for that: a fader or an assistant can ask for a start twice.
        let again = matches!(m.op, Op::Sync | Op::TempoMaster | Op::Lock)
            && self
                .0
                .iter()
                .any(|e| mine(e) && e.1.op == m.op && e.1.value == m.value);
        if setting {
            self.0.retain(|e| !mine(e) || e.1.op != m.op);
        } else if matches!(m.op, Op::Play | Op::Pause) {
            self.stop(m.side);
        } else {
            self.place(&m);
        }
        if !stops && !again {
            let until = if starts { now + SOON } else { u64::MAX };
            // A loop counts from the chosen place. Its start may lead in to it.
            let play = |e: &(Actor, Change, u64)| e.1.side == m.side && e.1.op == Op::Play;
            let at = self.0.iter().position(play).filter(|_| m.op == Op::Loop);
            self.0.insert(at.unwrap_or(self.0.len()), (who, m, until));
        }
        true
    }
    /// The board for a press that turns something over: with the parts and the
    /// loop this deck will have once what waits for it has happened.
    pub fn ahead(&self, waits: &[Wait], mut board: Board, side: usize, now: u64) -> Board {
        let d = &mut board.decks[side];
        let live = |w: &&Wait| now < w.until;
        if !d.playing
            && let Some(to) = waits.iter().filter(live).find_map(|w| w.on(side))
        {
            (d.loop_in, d.loop_out) = (to.loop_in, to.loop_out);
        }
        for (_, m, _) in &self.0 {
            if (m.side, m.id, m.rev) != (side, d.id, d.rev) {
                continue;
            }
            match m.op {
                Op::Parts => d.parts = m.value as u8,
                Op::Loop => (d.loop_in, d.loop_out) = (0., m.value),
                Op::CueLoop => (d.loop_in, d.loop_out) = (0., 1.),
                Op::Jump | Op::BeatJump => d.loop_out = 0.,
                _ => {}
            }
        }
        board
    }
    /// This deck no longer starts by itself, whoever asked for it.
    pub fn stop(&mut self, side: usize) {
        self.0
            .retain(|(_, m, until)| m.side != side || *until == u64::MAX);
    }
    /// This deck goes to another place, without the loop or jump chosen
    /// before. A jump still counts from a saved loop or an earlier jump.
    pub fn place(&mut self, m: &Change) {
        self.stop(m.side);
        let jumps = matches!(m.op, Op::Jump | Op::BeatJump);
        self.0.retain(|(_, old, _)| {
            old.side != m.side
                || old.op != Op::Loop
                    && (jumps || !matches!(old.op, Op::CueLoop | Op::Jump | Op::BeatJump))
        });
    }
    /// This DJ is gone.
    pub fn forget(&mut self, board: &Board, who: Actor) {
        self.0
            .retain(|(by, m, _)| *by != who && board.decks[m.side].owner != Some(who));
    }
    /// What can happen now, and until when.
    pub fn due(&mut self, board: &Board, now: u64) -> Vec<(Actor, Change, u64)> {
        self.0.retain(|(_, m, until)| {
            let d = &board.decks[m.side];
            now < *until && (m.id, m.rev) == (d.id, d.rev)
        });
        let (due, rest) = std::mem::take(&mut self.0)
            .into_iter()
            .partition(|(_, m, _)| board.decks[m.side].ready());
        self.0 = rest;
        due
    }
}

/// What plays goes on until the move happens.
#[derive(Clone)]
pub(crate) struct Wait {
    pub who: Actor,
    m: Change,
    /// Its decks as if it had happened at the press.
    to: Vec<(usize, Deck)>,
    /// The places a start was asked for, before it led in or went on.
    chosen: [f64; DECKS],
    /// The press, or the beat it snaps to.
    from: u64,
    /// From here on it needs another press. It never happens late.
    pub until: u64,
}
impl Wait {
    pub fn on(&self, side: usize) -> Option<&Deck> {
        self.to.iter().find(|(i, _)| *i == side).map(|(_, d)| d)
    }
    /// Whether this deck sounds once the move happens.
    pub fn plays(&self, side: usize) -> bool {
        self.on(side).is_some_and(|d| d.playing)
    }
    pub fn sides(&self) -> impl Iterator<Item = usize> + '_ {
        self.to.iter().map(|(i, _)| *i)
    }
    /// This deck does something else. Returns whether anything still waits.
    pub fn leave(&mut self, side: usize) -> bool {
        if self.on(side).is_none() {
            return true;
        }
        let Some(rest) = self.m.without(side) else {
            return false;
        };
        self.m = rest;
        self.to.retain(|(i, _)| *i != side);
        true
    }
    /// The move as it happens now, with the place its decks have reached.
    fn landing(&self) -> Change {
        let mut m = self.m;
        let place = |(i, d): &(usize, Deck)| {
            let (range, mut pos) = (d.loop_in..d.loop_out, d.pos);
            // The way in to a loop is its end.
            if range.contains(&self.chosen[*i]) && !range.contains(&pos) {
                pos = d.loop_in + (pos - d.loop_in).rem_euclid(d.loop_out - d.loop_in);
            }
            mix::Place {
                pos,
                loop_in: d.loop_in,
                loop_out: d.loop_out,
            }
        };
        m.place = Some([place(&self.to[0]), place(&self.to[self.to.len() - 1])]);
        // Jumps that added up are one move to a place.
        if matches!(m.op, Op::Seek | Op::Jump | Op::BeatJump) && m.partner.is_none() {
            m.op = Op::Seek;
            m.value = self.to[0].1.pos;
        }
        m
    }
    fn released_cue(&self, m: &Change) -> bool {
        self.to[0].1.holding
            && (m.op == Op::CueOff
                || m.op == Op::Keyboard && (m.value == 0. || m.value == -self.m.value))
    }

    // Another jump goes on from the waiting place. On a stopped deck
    // Play, a loop and a copy do too.
    fn chain(&self, side: usize, deck: &mut Deck, m: &Change, now: u64) -> bool {
        let jumps = matches!(m.op, Op::Jump | Op::BeatJump);
        let stays = matches!(m.op, Op::Play | Op::Loop) || m.replaces_partner();
        // The rest of a turn that reached the end of the audio here.
        let turns = m.op == Op::Wheel && !m.rim_only && m.partner.is_none();
        if (jumps && (!deck.playing || now < self.until) || (stays || turns) && !deck.playing)
            && let Some(to) = self.on(side)
        {
            (deck.pos, deck.loop_in, deck.loop_out) = (to.pos, to.loop_in, to.loop_out);
            return true;
        }
        false
    }
}

fn needs_audio(before: &Deck, after: &Deck, replaced: bool) -> bool {
    after.ready()
        && (after.pos != before.pos
            || after.loop_in != before.loop_in
            || !before.sounding() && after.sounding()
            || replaced)
}

fn ends_wait(prior: &Deck, next: &Deck, moved: bool, replaces: bool) -> bool {
    next.rev != prior.rev
        || next.id != prior.id
        || next.owner != prior.owner
        || next.playing != prior.playing
        || next.pass_id != prior.pass_id
        || next.holding != prior.holding
        || moved
            && (replaces
                || next.pos != prior.pos
                || next.jog.moving() != prior.jog.moving()
                || next.loop_in != prior.loop_in
                || next.loop_out != prior.loop_out)
}

/// Decks whose moves can wait for their audio.
pub(crate) trait Waiting {
    fn waits(&self) -> &Vec<Wait>;
    fn waits_mut(&mut self) -> &mut Vec<Wait>;
    fn now(&self) -> u64;
    fn board(&self) -> &Board;
    fn try_on(&self, board: Board, who: Actor, m: Change) -> Result<Board>;
    fn happen(&mut self, who: Actor, m: Change) -> Result<()>;
    /// The length of a track that may still be on its way to this deck.
    fn coming(&self, side: usize) -> Option<usize>;
    /// Whether audio at this place of a deck's track is still missing.
    fn lacking(&mut self, side: usize, at: usize) -> Result<bool>;
    /// A place that a press or a wait did not reach.
    fn refused(&mut self, _side: usize, _at: usize) {}
    /// The waits are not what they were.
    fn changed(&mut self) {}
    /// A press took the place of what this deck was going to do.
    fn pressed(&mut self, _side: usize) {}

    fn waiting(&self, side: usize) -> Option<&Wait> {
        self.waits().iter().find(|w| w.on(side).is_some())
    }
    /// Where a deck needs its audio first.
    fn focus(&self, side: usize) -> usize {
        let d = &self.board().decks[side];
        let waits = self.waiting(side).and_then(|w| w.on(side));
        waits
            .filter(|_| !d.playing)
            .map_or(if d.ready() { d.pos } else { d.marks.cue }, |to| to.pos) as usize
    }
    /// Take the waiting places along to `at`, before the decks go there.
    /// Freeze the marker at expiry. A late transfer must never move audio.
    fn follow(&mut self, at: u64) -> Vec<(usize, usize)> {
        let (now, board) = (self.now(), *self.board());
        let mut late = vec![];
        for w in self.waits_mut() {
            let since = now.max(w.from);
            if since >= w.until || at <= since {
                continue;
            }
            // Without Sync or Quantize a chosen spot stays put. Everything
            // else keeps the beat it was pressed on.
            let chosen = matches!(w.m.op, Op::Seek | Op::CueLoop | Op::Play) && !w.m.next_beat;
            let span = (at.min(w.until) - since) as f64;
            for (i, d) in &mut w.to {
                if !d.holding && (d.sync || !chosen || d.keeps_beat(&w.m)) {
                    d.advance(span * board.base_speed(*i));
                }
            }
            if at >= w.until {
                late.push((w.m.side, w.to[0].1.pos as usize));
            }
        }
        late
    }
    /// The button still showed a stopped deck. Who may pause it may ask.
    fn plays_already(&self, who: Actor, m: Change) -> bool {
        let board = *self.board();
        let d = &board.decks[m.side];
        m.op == Op::Play
            && m.partner.is_none()
            && d.playing
            && !d.holding
            && self
                .try_on(board, who, Change { op: Op::Pause, ..m })
                .is_ok()
    }
    /// How long a press waits for its beat, from the place its deck goes to
    /// first.
    fn delay(&self, m: &Change) -> Result<u64> {
        let mut b = *self.board();
        if let Some(w) = self.waiting(m.side) {
            w.chain(m.side, &mut b.decks[m.side], m, self.now());
        }
        b.press_delay(m)
    }
    /// Whether the beat of an early press comes after its time.
    fn too_late(&self, m: &Change, until: u64) -> bool {
        self.now() + self.delay(m).unwrap_or(0) >= until
    }
    /// A press happens now if its audio is here, else as soon as it comes.
    fn press(&mut self, who: Actor, m: Change) -> Result<()> {
        let mut m = m.resolve(self.board());
        if self.plays_already(who, m) {
            return Ok(());
        }
        let i = m.side;
        m.place = None;
        // A preview let go while it waited stays silent, at its cue.
        if self.waiting(i).is_some_and(|w| w.released_cue(&m)) {
            m.op = Op::ReturnCue;
        }
        let partner = (m.partner.is_some() && !m.replaces_partner()).then(|| m.partner_side());
        let sides = std::iter::once(i).chain(partner);
        // The deck started before this DJ could hear it. Cue goes back, as on
        // any deck that plays. The assistant asked for a stopped deck.
        if m.op == Op::CueOn
            && m.input != InputSource::Unknown
            && sides.clone().any(|k| {
                let d = &self.board().decks[k];
                d.playing && !d.holding
            })
        {
            m.op = Op::ReturnCue;
        }
        let now = self.now();
        let mut from = *self.board();
        let mut chained = false;
        let mut chosen = from.decks.map(|d| d.pos);
        for k in sides.clone() {
            if let Some(w) = self.waiting(k)
                && w.chain(k, &mut from.decks[k], &m, now)
            {
                chained = true;
                let starts = now < w.until && w.plays(k);
                chosen[k] = if starts {
                    w.chosen[k]
                } else {
                    from.decks[k].pos
                };
            }
        }
        // Sync finds the beat by itself, except for a track played to its end.
        for k in sides.clone().filter(|_| m.op == Op::Play) {
            let d = from.decks[k];
            let ended = d.pos >= d.length as f64;
            if ended {
                chosen[k] = 0.;
            }
            if (ended || m.next_beat)
                && let Some((_, at)) = from.start(k, m.next_beat)?
            {
                from.decks[k].pos = at;
                chained = true;
            }
        }
        // The beat can be chosen while the track is still on its way.
        let coming = self
            .coming(i)
            .filter(|_| m.op == Op::Seek && !from.decks[i].ready());
        if let Some(frames) = coming {
            from.decks[i].length = frames;
        }
        limit_paused_drag(&mut m, &from);
        // A loop joins the start that waits. It does not take its place, and
        // counts from the one that was chosen.
        let starts = |k| self.waiting(k).is_some_and(|w| now < w.until && w.plays(k));
        let joining = |k: usize| m.op == Op::Loop && !from.decks[k].playing && starts(k);
        let joins = sides.clone().all(joining);
        if let Some(other) = m.partner
            && !joins
            && sides.clone().any(joining)
        {
            // Only one layer waits for its start. The other gets its loop now.
            self.try_on(from, who, m)?;
            let one = Change { partner: None, ..m };
            self.press(who, one)?;
            return self.press(
                who,
                Change {
                    side: m.partner_side(),
                    id: other.id,
                    rev: other.rev,
                    ..one
                },
            );
        }
        for k in sides.clone().filter(|_| joins) {
            from.decks[k].pos = chosen[k];
        }
        let mut b = self.try_on(from, who, m)?;
        let mut ready = !self.lacks(&b, m)? && coming.is_none();
        if m.op == Op::Wheel && m.partner.is_none() && !from.decks[i].playing && (chained || !ready)
        {
            // A turn on a stopped deck is a move to a place. It adds up.
            let d = &from.decks[i];
            let at = (d.pos + m.value).clamp(0., d.length as f64 - 1.);
            m = Change {
                input: m.input,
                ..Change::new(i, Op::Seek, at).on(d)
            };
            b = self.try_on(from, who, m)?;
            ready = !self.lacks(&b, m)?;
        }
        if joins {
            for (k, d) in self.waits_mut().iter_mut().flat_map(|w| &mut w.to) {
                if sides.clone().any(|side| side == *k) {
                    (d.loop_in, d.loop_out) = (b.decks[*k].loop_in, b.decks[*k].loop_out);
                }
            }
            self.changed();
            return Ok(());
        }
        if ready && !chained {
            return self.happen(who, m);
        }
        let w = Wait {
            who,
            m,
            to: sides.map(|k| (k, b.decks[k])).collect(),
            chosen: if m.op == Op::Play {
                chosen
            } else {
                b.decks.map(|d| d.pos)
            },
            from: now,
            until: u64::MAX,
        };
        if ready {
            return self.happen(who, w.landing());
        }
        self.queue_move(w, &b)
    }

    fn queue_move(&mut self, mut w: Wait, b: &Board) -> Result<()> {
        let m = w.m;
        if matches!(m.op, Op::Scrub | Op::ScrubTo | Op::Wheel) {
            self.refused(m.side, b.decks[m.side].pos as usize);
            // A hand asks again at once as long as it moves, and letting go
            // brings the last place.
            ensure!(
                m.pointer_move.is_some() || m.op == Op::Wheel,
                "Preparing audio. Press again when ready"
            );
            return Ok(());
        }
        let plays = |board: &Board, k: usize| board.decks[k].playing;
        if w.sides().any(|k| plays(self.board(), k) && !plays(b, k)) {
            // The sound stops at the press. Only the place waits.
            self.happen(w.who, Change { op: Op::Pause, ..m })?;
        }
        // A silent deck can take its time, and a hand let go must let go.
        let released = matches!(m.op, Op::Touch | Op::LetGo | Op::EndScrub | Op::Reverse)
            || m.op == Op::Loop && m.value <= 0.;
        if !released && w.sides().any(|k| plays(b, k)) {
            w.until = w.from + SOON;
        }
        for k in w.sides() {
            self.waits_mut().retain_mut(|w| w.leave(k));
            if m.op != Op::Loop {
                self.pressed(k);
            }
        }
        self.waits_mut().push(w);
        self.changed();
        Ok(())
    }
    /// Whether this move needs audio that someone does not have yet.
    fn lacks(&mut self, b: &Board, m: Change) -> Result<bool> {
        // A master scrub can also move its playing followers on release.
        for (side, after) in b.decks.iter().enumerate() {
            let before = &self.board().decks[side];
            let replaced = m.replaces_partner() && side == m.partner_side();
            if !needs_audio(before, after, replaced) {
                continue;
            }
            let from = if replaced { m.side } else { side };
            for at in [Some(after.pos), after.looping().then_some(after.loop_in)]
                .into_iter()
                .flatten()
                .filter(|&at| at < after.length as f64)
            {
                if self.lacking(from, at as usize)? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
    /// Each move whose audio has come happens now, on all its decks. Returns
    /// what went wrong, and for whom.
    fn land(&mut self) -> Vec<(Actor, anyhow::Error)> {
        let mut wrong = vec![];
        let mut n = 0;
        while let Some(w) = self.waits().get(n).cloned() {
            let i = w.m.side;
            let now = self.now();
            let outside = |(k, d): &(usize, Deck)| {
                let length = self.coming(*k);
                length.is_some_and(|length| d.pos >= length as f64)
            };
            let m = w.landing().resolve(self.board());
            let done = if w.to.iter().any(outside) {
                Err(anyhow!("Position outside the track"))
            } else if now < w.from || now >= w.until || !self.board().decks[i].ready() {
                Ok(false)
            } else {
                self.try_on(*self.board(), w.who, m)
                    .and_then(|b| self.lacks(&b, m))
                    .map(|lacks| !lacks)
            };
            if matches!(done, Ok(false)) {
                n += 1;
                continue;
            }
            self.waits_mut().remove(n);
            self.changed();
            if let Err(e) = done.and_then(|_| self.happen(w.who, m)) {
                wrong.push((w.who, e))
            }
        }
        wrong
    }
    /// End the waits of every deck that does something else on board `b`.
    fn replace(&mut self, m: Change, b: &Board) {
        // What was asked for with a hand on the record outlives the hand, and
        // a long way takes more than one grip.
        if m.op == Op::Touch && (m.value == 0. || !self.waits().iter().any(|w| w.plays(m.side))) {
            return;
        }
        // These end a wait even if they change nothing.
        let replaces = matches!(
            m.op,
            Op::Pause
                | Op::Seek
                | Op::Jump
                | Op::BeatJump
                | Op::CueLoop
                | Op::ReturnCue
                | Op::Touch
                | Op::Scrub
                | Op::ScrubTo
        );
        for side in (0..DECKS).filter(|_| m.op != Op::Ready) {
            let prior = &self.board().decks[side];
            let next = &b.decks[side];
            // A move of another deck may shift this one to its beat. The
            // waiting place finds the beat again when it lands.
            let moved = side == m.side || m.partner.is_some() && side == m.partner_side();
            if ends_wait(prior, next, moved, replaces) {
                self.waits_mut().retain_mut(|w| w.leave(side));
            }
        }
    }
}
