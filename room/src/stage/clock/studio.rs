use super::*;
use detail::{CHUNK, Span};

impl Clock {
    fn common_studio(&self, side: usize, d: &Deck) -> Option<Span> {
        if !d.ready() {
            return None;
        }
        let shared = |i| {
            let mut expected = None;
            for p in self.participants.values().filter(|p| p.person.connected) {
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
    pub(super) fn refresh_studio(&mut self) -> Result<()> {
        for side in 0..DECKS {
            let d = self.board.decks[side];
            let detail = self.common_studio(side, &d);
            if d.detail != detail {
                let mut change = Change::new(side, Op::DetailedParts, 0.).on(&d);
                change.detail = detail;
                self.commit(Actor::System, change)?;
            }
        }
        Ok(())
    }
}
