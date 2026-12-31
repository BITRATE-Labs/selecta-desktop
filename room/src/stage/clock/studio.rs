use super::*;
use detail::{CHUNK, Span};

impl Clock {
    /// A listener hears Instant where they have no Studio, and holds nobody up.
    /// One who plays this deck or supplies its track does count, as their own
    /// file needs the section.
    fn counts_for_studio(&self, side: usize, who: Actor, p: &Peer) -> bool {
        p.person.connected
            && !(p.person.access == Access::Listener
                && self.board.decks[side].owner != Some(who)
                && self.tracks[side]
                    .and_then(|key| self.cache.get(&key))
                    .is_none_or(|s| s.source != who))
    }
    fn common_studio(&self, side: usize, d: &Deck) -> Option<Span> {
        if !d.ready() {
            return None;
        }
        let shared = |i| {
            let mut expected = None;
            for (&who, p) in &self.participants {
                if !self.counts_for_studio(side, who, p) {
                    continue;
                }
                if !p.person.live || p.joining {
                    return false;
                }
                let Some(hash) = p.studio[side].as_ref().and_then(|r| r.at(d, i)) else {
                    return false;
                };
                if expected.is_some_and(|h| h != hash) {
                    return false;
                }
                expected = Some(hash);
            }
            expected.is_some()
        };
        let at = (d.pos as usize).min(d.length - 1) / CHUNK;
        if !shared(at) {
            return None;
        }
        let mut from = at;
        let mut until = at + 1;
        while from > 0 && shared(from - 1) {
            from -= 1;
        }
        while until < d.length.div_ceil(CHUNK) && shared(until) {
            until += 1;
        }
        Some(Span {
            from: from.try_into().ok()?,
            until: until.try_into().ok()?,
        })
    }
    /// Everyone who keeps this deck on Instant while another DJ has Studio
    /// ready at the playhead.
    fn studio_missing(&self, side: usize, d: &Deck) -> Vec<Actor> {
        if !d.ready() {
            return vec![];
        }
        let at = (d.pos as usize).min(d.length - 1) / CHUNK;
        let (ready, missing): (Vec<_>, Vec<_>) = self
            .participants
            .iter()
            .filter(|&(&who, p)| self.counts_for_studio(side, who, p))
            .partition(|(_, p)| {
                let report = p.studio[side].as_ref();
                p.person.live && !p.joining && report.and_then(|r| r.at(d, at)).is_some()
            });
        if ready.is_empty() {
            return vec![];
        }
        missing.into_iter().map(|(&who, _)| who).collect()
    }
    pub(super) fn refresh_studio(&mut self) -> Result<()> {
        // Someone who just joined has replayed the set without Studio.
        let joined = std::mem::take(&mut self.studio_joined);
        for side in 0..DECKS {
            let d = self.board.decks[side];
            let missing = self.studio_missing(side, &d);
            if missing != self.studio_waiting[side] {
                self.studio_waiting[side] = missing;
                self.load_changed = true;
            }
            let detail = self.common_studio(side, &d);
            if d.detail != detail || joined && detail.is_some() {
                let mut change = Change::new(side, Op::DetailedParts, 0.).on(&d);
                change.detail = detail;
                self.commit(Actor::System, change)?;
            }
        }
        Ok(())
    }
}
