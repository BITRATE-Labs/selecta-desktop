//! Keep the previous track playing until the supplier, deck and entire
//! replacement have been checked. Peers replay ordinary moves on one frame.
use super::*;

impl LibraryRequest {
    pub(super) fn select(&self, side: usize, marks: Marks) -> Change {
        // The revision was checked for overflow when the request was accepted.
        let mut m = Change::select(side, self.id, marks, self.rev + 1);
        if let Some(replace) = self.replace {
            m.replace_before = Some(replace.before);
            m.mute_on_load = replace.mute;
            m.off_master_only = replace.off_master_only;
        }
        m
    }
}

impl Clock {
    pub(super) fn ask_for_track(
        &mut self,
        who: Actor,
        owner: Actor,
        side: usize,
        id: Id,
        rev: u64,
        replace: Option<LibraryReplacement>,
    ) -> Result<()> {
        self.check_library_pair(who, owner)?;
        ensure!(
            side < DECKS && self.board.decks[side].rev == rev,
            "Deck changed"
        );
        ensure!(rev < u64::MAX, "Selection counter exhausted");
        let request = LibraryRequest {
            owner,
            id,
            rev,
            replace,
            until: self.now + 30 * RATE as u64,
        };
        self.prepare_load(who, &mut request.select(side, Marks::default()))?;
        self.participants.get_mut(&who).unwrap().library_requests[side] = Some(request);
        // The supplier can approve the file, never the requester's mixer moves.
        self.participants[&owner].send(&Msg::LibraryRequest(who, side, id, rev));
        Ok(())
    }

    pub(super) fn prepare_load(&self, who: Actor, m: &mut Change) -> Result<Vec<Change>> {
        let mut controls = Vec::new();
        let mut board = self.board;
        if let Some(before) = m.replace_before.take() {
            let i = m.side;
            let d = board.decks.get(i).context("Invalid deck")?;
            ensure!(
                d.rev == before
                    && d.ready()
                    && d.playing
                    && !d.holding
                    && !d.offered
                    && !d.jog.moving()
                    && !m.empty_only
                    && m.smart_before.is_none(),
                "Deck changed. Choose the track again."
            );
            ensure!(
                !m.off_master_only || !board.on_master(i),
                "Deck is on Master. Choose the track again."
            );
            if d.fader != 0. {
                controls.push(Change::new(i, Op::Pause, 0.).on(d));
                if m.mute_on_load {
                    controls.push(Change::new(i, Op::Fader, 0.).on(d));
                }
            }
            m.off_master_only = false;
            m.mute_on_load = false;
            m.smart_before = Some(before);
            for &control in &controls {
                board = self.trial_on(board, who, control)?;
            }
        }
        self.trial_on(board, who, *m)?;
        Ok(controls)
    }
}
