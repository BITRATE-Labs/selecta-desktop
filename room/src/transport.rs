//! One desk press can address several edits. The clock expands it into
//! ordinary, independently recorded moves without advancing between them.
use super::*;
use serde::Deserialize;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub enum Transport {
    Play,
    Stop {
        sampler: bool,
    },
    Unload,
    SwapBass {
        on: usize,
        next_beat: bool,
    },
    // Auto Mix is local practice only.
    #[serde(skip)]
    Fade {
        before: [f64; 2],
        levels: [f64; 2],
    },
}

impl Transport {
    pub fn eligible(self, board: &Board, who: Actor, edit: (usize, Id, u64)) -> bool {
        let (side, id, rev) = edit;
        let Some(d) = board.decks.get(side) else {
            return false;
        };
        if id == Id::default() || (d.id, d.rev) != (id, rev) {
            return false;
        }
        // For bass, the room clock checks both decks against its sharing rules.
        if !matches!(self, Transport::SwapBass { .. }) && d.owner != Some(who) {
            return false;
        }
        self.ready(d, who)
    }

    fn ready(self, d: &Deck, who: Actor) -> bool {
        match self {
            Self::Play => d.ready() && !d.offered && !d.playing && !d.holding && !d.jog.moving(),
            Self::SwapBass { .. } => d.ready(),
            // A deck that still loads can have a start to take back.
            Self::Stop { .. } | Self::Unload => true,
            Self::Fade { .. } => who == Actor::Solo && d.ready() && !d.holding && !d.jog.moving(),
        }
    }

    pub fn paired(self) -> bool {
        matches!(self, Self::SwapBass { .. } | Self::Fade { .. })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DeckPress {
    pub action: Transport,
    pub decks: Vec<(usize, Id, u64)>,
    pub input: InputSource,
}

impl DeckPress {
    pub fn validate(&self) -> Result<()> {
        let mut seen = [false; DECKS];
        ensure!(self.decks.len() <= DECKS, "Invalid deck list");
        for &(side, _, _) in &self.decks {
            ensure!(side < DECKS && !seen[side], "Invalid deck list");
            seen[side] = true;
        }
        if self.action.paired() {
            ensure!(self.decks.len() == 2, "Choose two loaded decks");
        }
        if let Transport::SwapBass { on, .. } = self.action {
            ensure!(
                self.decks.iter().any(|d| d.0 == on),
                "Choose a deck for bass"
            );
        }
        if let Transport::Fade { before, levels } = self.action {
            ensure!(
                before
                    .into_iter()
                    .chain(levels)
                    .all(|x| (0.0..=1.0).contains(&x)),
                "Invalid fader level"
            );
        }
        Ok(())
    }

    fn change(&self, board: &Board, side: usize, op: Op) -> Change {
        let mut m = Change::new(side, op, 0.).on(&board.decks[side]);
        m.input = self.input;
        m
    }

    fn pair(&self, board: &Board, who: Actor) -> Result<Vec<Change>> {
        let mut moves = Vec::with_capacity(2);
        for (i, &edit) in self.decks.iter().enumerate() {
            let side = edit.0;
            ensure!(
                self.action.eligible(board, who, edit),
                "Deck changed. Check both tracks."
            );
            let mut m = self.change(board, side, Op::Low);
            match self.action {
                Transport::SwapBass { on, next_beat } => {
                    m.value = f64::from(u8::from(side == on));
                    m.next_beat = next_beat;
                }
                Transport::Fade { before, levels } => {
                    let d = &board.decks[side];
                    ensure!(
                        d.playing || (i == 0 && d.length as f64 - d.pos <= 2400.),
                        "Deck stopped"
                    );
                    ensure!(
                        (f64::from(d.fader) - before[i]).abs() <= 0.005,
                        "Fader moved"
                    );
                    m.op = Op::Fader;
                    m.value = levels[i];
                }
                _ => unreachable!(),
            }
            moves.push(m);
        }
        Ok(moves)
    }

    pub fn changes(&self, board: &Board, who: Actor) -> Result<Vec<Change>> {
        self.validate()?;
        if self.action.paired() {
            return self.pair(board, who);
        }
        let mut moves = Vec::with_capacity(2 * self.decks.len() + 1);
        if matches!(self.action, Transport::Stop { sampler: true }) {
            moves.push(self.change(board, 0, Op::Sample));
        }
        let mine = self
            .decks
            .iter()
            .filter(|&&edit| self.action.eligible(board, who, edit));
        let op = if self.action == Transport::Play {
            Op::Play
        } else {
            Op::Pause
        };
        for &(side, ..) in mine.clone() {
            if board.decks[side].ready() {
                moves.push(self.change(board, side, op));
            }
        }
        if self.action == Transport::Unload {
            for &(side, _, rev) in mine {
                let mut m = self.change(board, side, Op::Unload);
                m.replace_before = Some(rev);
                m.value = 1.;
                moves.push(m);
            }
        }
        Ok(moves)
    }
}

fn after_stop(
    board: &Board,
    previous: u64,
    e: &Event,
    stopped: &[bool; DECKS],
) -> Option<(Change, Board)> {
    let mut m = e.change;
    for side in (0..DECKS).filter(|&i| stopped[i] && e.change.op == Op::Play) {
        if side == m.side || m.partner.is_some() && side == m.partner_side() {
            m = m.without(side)?;
        }
    }
    let mut next = *board;
    next.advance(e.at - previous);
    // Eject can invalidate a pending control on that edit.
    next.apply(e.who, m).ok()?;
    if next
        .decks
        .iter()
        .zip(stopped)
        .any(|(d, &stop)| stop && (d.playing || d.jog.moving()))
    {
        return None;
    }
    Some((m, next))
}

impl Seat<'_> {
    pub(super) fn transport(&mut self, press: &DeckPress) -> Result<()> {
        if matches!(press.action, Transport::Stop { .. } | Transport::Unload) {
            self.ahead(|seat| seat.move_decks(press))
        } else {
            self.move_decks(press)
        }
    }

    /// A quantized move may already be in the solo render queue. Make room at
    /// this sample without changing its beat.
    pub(super) fn ahead(&mut self, act: impl FnOnce(&mut Self) -> Result<()>) -> Result<()> {
        if self.desk.faults.scripted || self.at <= self.mix.frame {
            return act(self);
        }
        let later = self.mix.take_future();
        self.at = self.mix.frame;
        self.board = self.mix.forecast().2;
        let result = act(self);
        let mut stopped = [false; DECKS];
        for (e, _) in &self.done {
            if matches!(e.change.op, Op::Pause | Op::Unload) {
                stopped[e.change.side] = true;
            }
        }

        let restored = self.restore_after_stop(later, &stopped);
        result.and(restored)
    }

    fn restore_after_stop(
        &mut self,
        later: impl IntoIterator<Item = Prepared>,
        stopped: &[bool; DECKS],
    ) -> Result<()> {
        // These moves have already been submitted. Only rebuild their
        // forecasts and clip sets, without sending another load or notice.
        let mut previous = self.at;
        let mut board = self.board;
        let mut failure = None;
        let mut seq = self.mix.accepted_sequence();
        for mut p in later {
            let e = &mut p.event;
            let Some((m, next)) = after_stop(&board, previous, e, stopped) else {
                continue;
            };
            for (clip, d) in p.clips.iter_mut().zip(&next.decks) {
                if !d.ready() {
                    *clip = None;
                }
            }
            e.seq = seq + 1;
            e.change = m;
            e.board = next;
            let at = e.at;
            if let Err(err) = self.mix.queue(p) {
                failure.get_or_insert(err);
                continue;
            }
            seq += 1;
            board = next;
            previous = at;
        }
        failure.map_or(Ok(()), Err)
    }

    fn move_decks(&mut self, press: &DeckPress) -> Result<()> {
        let moves = press.changes(&self.board, Actor::Solo)?;
        self.mix.check_queue_capacity(moves.len())?;
        if press.action.paired() {
            let mut trial = self.board;
            for m in &moves {
                trial.apply(Actor::Solo, *m)?;
            }
        }
        for m in moves {
            self.press(Actor::Solo, m)?;
        }
        Ok(())
    }
}

impl Session {
    pub fn transport(&self, press: DeckPress) -> Result<()> {
        press.validate()?;
        if let Some(group) = &self.group {
            ensure!(
                !matches!(press.action, Transport::Fade { .. }),
                "Auto Mix needs solo decks"
            );
            ensure!(
                self.status.lock().online,
                "Waiting for the room to catch up. Press again when live"
            );
            return group
                .try_send(stage::Local::Transport(press))
                .map_err(|_| anyhow!("Room input queue full"));
        }
        let role = self.status.lock().role;
        if role != Actor::Solo {
            // Legacy paired sessions have one request per wire ticket.
            return press
                .changes(&self.planned(), role)?
                .into_iter()
                .try_for_each(|m| self.request(m));
        }
        self.tx
            .try_send(Request::Transport(press))
            .map_err(|_| anyhow!("Input queue full"))
    }
}
