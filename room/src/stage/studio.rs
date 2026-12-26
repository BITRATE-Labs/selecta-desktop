//! A small window around the playhead keeps control traffic independent of
//! track length. A client reports only immutable results it can actually mix.
use super::*;
use detail::CHUNK;

#[derive(Debug, Copy, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StudioReport {
    pub(super) side: usize,
    pub(super) id: Id,
    pub(super) rev: u64,
    pub(super) first: usize,
    pub(super) regions: [Option<Id>; 6],
}
impl StudioReport {
    pub(super) fn matches(&self, d: &Deck) -> bool {
        d.ready() && self.rev == d.rev && self.id == d.id && self.first < d.length.div_ceil(CHUNK)
    }
    pub(super) fn at(&self, d: &Deck, i: usize) -> Option<Id> {
        if !self.matches(d) {
            return None;
        }
        *self.regions.get(i.checked_sub(self.first)?)?
    }
}
impl Session {
    pub fn studio_enabled(&self, side: usize, deck: &Deck, clip: &Clip, enabled: bool) {
        if side >= DECKS || !deck.ready() || clip.id != deck.id || clip.frames() != deck.length {
            return;
        }
        let at = (deck.pos as usize).min(deck.length - 1) / CHUNK;
        let first = at.saturating_sub(1);
        let regions = std::array::from_fn(|n| {
            if enabled {
                clip.detail_fingerprint(first + n)
            } else {
                None
            }
        });
        if let Some(mut status) = self.status.try_lock()
            && status.online
            && let Some(live) = self.live.try_lock()
        {
            // A reconnect can replace the clip without changing its track or revision.
            let current = &live.mix.board.decks[side];
            if current.id != deck.id
                || current.rev != deck.rev
                || !live.mix.clips[side]
                    .as_deref()
                    .is_some_and(|c| std::ptr::eq(c, clip))
            {
                return;
            }
            let slot = &mut status.studio[side];
            if regions.iter().all(Option::is_none) && slot.is_none() {
                return;
            }
            *slot = Some(StudioReport {
                side,
                id: deck.id,
                rev: deck.rev,
                first,
                regions,
            });
        }
    }
}

impl Move {
    // Historical Studio audio isn't a condition for joining. Preserve the
    // original sequence and timeline, warming with Instant until caught up.
    pub(super) fn instant_history(&self) -> Self {
        let mut row = self.clone();
        for d in &mut row.event.board.decks {
            d.detail = None;
        }
        if row.event.change.op == Op::DetailedParts {
            row.event.change.detail = None;
        }
        row
    }
}
