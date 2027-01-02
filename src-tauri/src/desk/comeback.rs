//! The decks come back after a crash, a restart or a window closed by mistake:
//! the same tracks at the same places, stopped, with their tempo and mixer.
use super::*;
use std::{io::Write, path::Path, time::Duration};

/// Not decks.json, which holds the settings. Windows ignores case.
const FILE: &str = "last-decks.json";
/// A set that ended longer ago is over.
const FRESH: u64 = 30 * 60 * 1000;

#[derive(Serialize, Deserialize)]
struct Kept {
    at: u64,
    board: Board,
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// The decks that Selecta left behind. Taken off the disk first, so a track
/// that brings Selecta down does not do it again at the next start.
pub(super) fn take(root: &Path) -> Option<Board> {
    let path = root.join(FILE);
    let bytes = fs::read(&path).ok()?;
    fs::remove_file(&path).ok()?;
    let kept: Kept = serde_json::from_slice(&bytes)
        .inspect_err(|e| crate::logs::line(&format!("decks: not read. {e}")))
        .ok()?;
    (now().abs_diff(kept.at) < FRESH).then_some(kept.board)
}

fn empty(board: &Board) -> bool {
    board.decks.iter().all(|d| d.id == Id::default())
}
fn keep(root: &Path, board: &Board) -> Result<()> {
    if empty(board) {
        let _ = fs::remove_file(root.join(FILE));
        return Ok(());
    }
    let mut file = tempfile::NamedTempFile::new_in(root)?;
    let kept = Kept {
        at: now(),
        board: *board,
    };
    file.write_all(&serde_json::to_vec(&kept)?)?;
    file.as_file().sync_all()?;
    file.persist(root.join(FILE))?;
    Ok(())
}

/// What a hand would do to a freshly loaded deck to get to `d`.
fn moves(i: usize, d: &Deck) -> Vec<Change> {
    // A tempo held outside the fader's range has to fit it again.
    let pitch = d
        .held_bpm
        .map_or(d.pitch, |bpm| (bpm / d.marks.bpm - 1.) * 100.);
    let range = d.range.max(pitch.abs());
    [
        (Op::Range, range),
        (Op::Pitch, pitch),
        (Op::Lock, f64::from(d.lock)),
        (Op::Trim, d.trim.into()),
        (Op::Low, d.low.into()),
        (Op::Mid, d.mid.into()),
        (Op::High, d.high.into()),
        (Op::Color, d.color.into()),
        (Op::Fader, d.fader.into()),
        (Op::Assign, d.assign.into()),
        (Op::Parts, d.parts.into()),
    ]
    .into_iter()
    .chain((d.key_shift != 0).then_some((Op::Transpose, d.key_shift.into())))
    .map(|(op, value)| Change::new(i, op, value))
    .collect()
}

impl Desk {
    /// Bring back what was left, then remember the decks from now on.
    pub(super) fn follow_decks(self: &Arc<Self>) -> Result<()> {
        // A room that opens at the start has to find the decks empty. The
        // window says when it is there.
        let room = !self.preferences.value("room.startup").is_null()
            && !self.startup_claimed.load(Ordering::Acquire)
            && !session::previous_clock(&self.root);
        let weak = Arc::downgrade(self);
        std::thread::Builder::new()
            .name("deck-memory".into())
            .spawn(move || {
                let begun = std::time::Instant::now();
                let (mut last, mut saved, mut filled) = (None, begun, begun);
                while let Some(desk) = weak.upgrade() {
                    if !room || begun.elapsed() > Duration::from_secs(30) {
                        desk.bring_back();
                    }
                    if crate::invite::left() {
                        return;
                    }
                    let board = desk.my_decks();
                    if board.as_ref().is_some_and(|b| !empty(b)) {
                        filled = std::time::Instant::now();
                    }
                    // Leaving a room for a restart empties the decks as well.
                    if desk.left_behind.lock().is_none()
                        && let Some(board) = board
                        && (!empty(&board) || filled.elapsed() > Duration::from_secs(15))
                        && (last != Some(board) || saved.elapsed() > Duration::from_secs(60))
                    {
                        if let Err(e) = keep(&desk.root, &board) {
                            crate::logs::changed("decks", &format!("decks: not kept. {e}"));
                        }
                        (last, saved) = (Some(board), std::time::Instant::now());
                    }
                    drop(desk);
                    std::thread::sleep(Duration::from_secs(1));
                }
            })?;
        Ok(())
    }

    /// The decks this DJ holds, or none while a recording is open.
    fn my_decks(&self) -> Option<Board> {
        let mode = self.mode.lock();
        let s = mode.session().ok()?;
        let role = s.status.lock().role;
        let mut board = s.live.lock().mix.board;
        for d in &mut board.decks {
            if role != Actor::Solo && d.owner != Some(role) {
                *d = Deck::default();
            }
        }
        Some(board)
    }

    pub(super) fn bring_back(&self) {
        let mut held = self.left_behind.lock();
        let Some(board) = *held else { return };
        let begun = std::time::Instant::now();
        let mut waiting: Vec<_> = (0..DECKS)
            .filter(|&i| {
                let d = &board.decks[i];
                let free = self.planned_id(i).is_some_and(|id| id == Id::default());
                free && d.ready()
                    && self.lib.lookup(d.id).is_ok()
                    && self.control(Change::select(i, d.id, d.marks, 0)).is_ok()
            })
            .collect();
        let count = waiting.len();
        let mut back = vec![];
        while !waiting.is_empty() && begun.elapsed() < Duration::from_secs(60) {
            waiting.retain(|&i| {
                let was = &board.decks[i];
                // The session may not have got to the load yet.
                if self
                    .planned_id(i)
                    .is_none_or(|id| id != was.id && id != Id::default())
                {
                    return false;
                }
                let Some(d) = self.deck_now(i).filter(|d| d.id == was.id && d.ready()) else {
                    return true;
                };
                // The DJ may have started it already.
                if d.starts == 0 {
                    self.set_deck(i, moves(i, was));
                    self.set_deck(i, vec![Change::new(i, Op::Seek, was.pos)]);
                    back.push(i);
                }
                false
            });
            std::thread::sleep(Duration::from_millis(10));
        }
        self.link_decks(&board, &back);
        *held = None;
        if count > 0 {
            crate::logs::line(&format!(
                "decks: {} of {count} back after {} ms",
                back.len(),
                begun.elapsed().as_millis()
            ));
        }
    }

    /// Sync and the mixer, once every deck it can follow is there.
    fn link_decks(&self, board: &Board, back: &[usize]) {
        if back.is_empty() {
            return;
        }
        let master = board.tempo_master.filter(|i| back.contains(i));
        if let Some(i) = master {
            self.set_deck(i, vec![Change::new(i, Op::TempoMaster, 1.)]);
        }
        for &i in back {
            let d = &board.decks[i];
            let source = if !d.sync {
                0.
            } else if Some(d.leader) == master {
                1.
            } else {
                d.leader as f64 + 2.
            };
            // Joining the beat moves a deck. Its place comes last.
            self.set_deck(
                i,
                vec![
                    Change::new(i, Op::Sync, source),
                    Change::new(i, Op::Seek, d.pos),
                ],
            );
        }
        self.set_deck(
            0,
            vec![
                Change::new(0, Op::Cross, board.cross.into()),
                Change::new(0, Op::SelectFx, board.fx.index().into()),
            ],
        );
    }

    fn planned_id(&self, i: usize) -> Option<Id> {
        Some(self.mode.lock().session().ok()?.planned().decks[i].id)
    }

    /// What sounds now. The desk refuses controls for a load still under way.
    fn deck_now(&self, i: usize) -> Option<Deck> {
        Some(self.mode.lock().session().ok()?.live.lock().mix.board.decks[i])
    }

    fn set_deck(&self, i: usize, changes: Vec<Change>) {
        let Some(d) = self.deck_now(i) else {
            return;
        };
        for m in changes {
            if let Err(e) = self.control(m.on(&d)) {
                crate::logs::line(&format!("decks: {:?} on {}. {e}", m.op, i + 1));
            }
        }
    }
}

#[cfg(test)]
mod tests;
