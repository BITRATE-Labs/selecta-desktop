//! Choose optional seek windows for the room. A hint is a source frame, never
//! a command. The mixer can reject or adjust a gesture on the scratch board.
use super::*;
use selecta_room::stage::{BufferRegions, PendingPosition, landing_pages};

#[derive(Deserialize)]
pub struct Hints {
    pub side: usize,
    pub id: Id,
    pub rev: u64,
    pub positions: Vec<usize>,
    pub pending: Option<usize>,
    #[serde(default)]
    pub share: bool,
    first_drop: Option<[usize; 2]>,
    navigation: Option<Navigation>,
}

#[derive(Deserialize)]
struct Navigation {
    snap: Option<usize>,
    hover: Option<usize>,
    #[serde(default)]
    jumps: Vec<i16>,
}

impl Hints {
    pub fn read(input: &Value) -> Result<Self> {
        let hints: Self = serde_json::from_value(input.clone())?;
        ensure!(
            hints.side < DECKS
                && hints.positions.len() <= 8
                && hints.navigation.as_ref().is_none_or(|n| n.jumps.len() <= 8),
            "Invalid audio positions"
        );
        Ok(hints)
    }

    pub fn offer(&self, core: &Core, marker: impl Fn(&Deck, bool) -> Result<Change>) -> Result<()> {
        if !self.share {
            if let Some(nav) = &self.navigation {
                core.mode.lock().session()?.buffer_regions(
                    self.side,
                    self.id,
                    self.rev,
                    &[],
                    BufferRegions {
                        hover: nav.hover,
                        first_drop: None,
                    },
                );
            }
            return Ok(());
        }
        let side = self.side;
        let Some(nav) = &self.navigation else {
            core.mode
                .lock()
                .session()?
                .buffer_hints(side, self.id, self.rev, &self.positions);
            return Ok(());
        };
        // Do not hold the mode, status or mixer lock while looking up cues.
        let (status, board) = {
            let mode = core.mode.lock();
            let session = mode.session()?;
            (Arc::clone(&session.status), session.planned())
        };
        let d = &board.decks[side];
        if d.id != self.id || d.rev != self.rev || !d.ready() {
            return Ok(());
        }
        let (available, pending) = {
            let view = status.lock();
            let Some(load) = view.group.as_ref().and_then(|g| g.decks[side].as_ref()) else {
                return Ok(());
            };
            if load.source != view.role
                || load.card.id != self.id
                || load.cue_rev.is_some_and(|r| r != self.rev)
                || load.failed
                || load.prepared >= load.pages
            {
                return Ok(());
            }
            (load.available_ranges.clone(), load.pending_seek)
        };
        let positions = nav.windows(board, side, &available, pending, &self.positions, marker);
        let mode = core.mode.lock();
        let session = mode.session()?;
        if Arc::ptr_eq(&session.status, &status) {
            session.buffer_regions(
                side,
                self.id,
                self.rev,
                &positions,
                BufferRegions {
                    hover: nav.hover,
                    first_drop: self.first_drop,
                },
            );
        }
        Ok(())
    }
}

// Never skip a hole, including the end of a truncated last page.
fn covered(available: &[[usize; 2]], length: usize, at: usize) -> bool {
    let window = landing_pages(length, at);
    available
        .iter()
        .any(|&[start, end]| start <= window.start * PAGE && end >= (window.end * PAGE).min(length))
}

fn project(board: &mut Board, change: Change) -> Option<usize> {
    let side = change.side;
    let who = board.decks[side].owner?;
    board.apply(who, change).ok()?;
    Some(board.decks[side].pos as usize)
}

impl Navigation {
    fn windows(
        &self,
        mut board: Board,
        side: usize,
        available: &[[usize; 2]],
        pending: Option<PendingPosition>,
        landmarks: &[usize],
        marker: impl Fn(&Deck, bool) -> Result<Change>,
    ) -> Vec<usize> {
        let d = board.decks[side];
        let mut out = Vec::with_capacity(8);
        let mut offer = |at| {
            if out.len() < 8
                && at < d.length
                && !out.iter().any(|&other: &usize| other / PAGE == at / PAGE)
                && !covered(available, d.length, at)
            {
                out.push(at);
            }
        };
        // Preserve Live Load's first distinct fallback on a fresh deck.
        if d.starts == 0 && !d.playing && d.pos == d.marks.cue {
            let current = landing_pages(d.length, d.pos as usize);
            if let Some(&at) = landmarks
                .iter()
                .find(|&&at| !current.contains(&(at / PAGE)))
            {
                offer(at);
            }
        }
        if let Some(at) = self.snap {
            offer(at);
        }
        // A quick follow-up continues from the pending jump. An expired
        // wait on a playing deck starts from the audible playhead again.
        if let Some(to) = pending.filter(|p| !d.playing || p.automatic) {
            board.decks[side].pos = to.at;
        }
        for forward in [true, false] {
            if let Ok(m) = marker(&d, forward) {
                let mut scratch = board;
                if !matches!(m.op, Op::Jump | Op::BeatJump) {
                    scratch.decks[side] = d;
                }
                if let Some(at) = project(&mut scratch, m) {
                    offer(at);
                }
            }
        }
        let mut repeats = [None; 8];
        for (&beats, twice) in self.jumps.iter().zip(&mut repeats) {
            let mut scratch = board;
            let jump = Change::new(side, Op::BeatJump, f64::from(beats)).on(&d);
            if let Some(at) = project(&mut scratch, jump) {
                offer(at);
                *twice = project(&mut scratch, jump);
            }
        }
        for at in repeats
            .into_iter()
            .flatten()
            .chain(landmarks.iter().copied())
        {
            offer(at);
        }
        out
    }
}

#[cfg(test)]
mod tests;
