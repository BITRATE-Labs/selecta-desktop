//! Pick a place for each DJ's physical channels. The normal deck claims,
//! offers and permissions still decide who can perform each move.
use super::*;

impl Clock {
    pub(super) fn split_decks(&mut self, enabled: bool, limits: Option<DeckLimits>) -> Result<()> {
        if let Some(limits) = limits {
            ensure!(
                matches!((limits.default, limits.max), (2, 2) | (2, 4) | (4, 4)),
                "Choose a deck default within the room limit"
            );
        }
        let limits = enabled.then_some(limits).flatten();
        if enabled == self.settings.split_decks.is_some() {
            // A changed policy affects subsequent requests, never withdraw
            // an existing assignment or move a playing deck.
            if self.settings.deck_limits != limits {
                self.settings.deck_limits = limits;
                self.roster_changed = true;
            }
            return Ok(());
        }
        self.settings.deck_limits = limits;
        if enabled {
            self.settings.split_decks = Some(BTreeMap::new());
        } else if let Some(slots) = self.settings.split_decks.take() {
            self.release_empty_assignments(slots)?;
        }
        self.roster_changed = true;
        Ok(())
    }

    fn release_empty_assignments(&mut self, slots: BTreeMap<Actor, Vec<usize>>) -> Result<()> {
        // A DJ can keep playing when the host changes the assignment policy.
        for (who, sides) in slots {
            for i in sides {
                let d = self.board.decks[i];
                if d.owner == Some(who) && !d.offered && d.id == Id::default() {
                    self.commit(who, Change::new(i, Op::Release, 0.).on(&d))?;
                }
            }
        }
        Ok(())
    }

    fn fill_channels(
        &self,
        who: Actor,
        preferred: &[usize],
        slots: &BTreeMap<Actor, Vec<usize>>,
        sides: &mut Vec<usize>,
    ) {
        let count = preferred.len();
        // Prefer decks already in use by this DJ when enabling mid-set.
        // Existing assignments keep their order on reconnect or expansion.
        let available = |i: usize| !slots.values().any(|v| v.contains(&i));
        let eligible = |d: &Deck, mine: bool| {
            if mine {
                d.owner == Some(who)
            } else {
                d.owner.is_none() && d.id == Id::default()
            }
        };
        for mine in [true, false] {
            for i in preferred.iter().copied().chain(0..DECKS) {
                if sides.len() == count {
                    break;
                }
                let d = self.board.decks[i];
                if !available(i) || sides.contains(&i) || d.offered {
                    continue;
                }
                if eligible(&d, mine) {
                    sides.push(i);
                }
            }
        }
    }

    pub(super) fn request_decks(&mut self, who: Actor, mut preferred: Vec<usize>) -> Result<()> {
        ensure!(
            matches!(preferred.len(), 2 | 4) && preferred.iter().all(|&i| i < DECKS),
            "Choose two or four deck channels"
        );
        if let Some(limits) = self.settings.deck_limits {
            preferred.truncate(limits.max);
        }
        let slots = self
            .settings
            .split_decks
            .as_ref()
            .context("Split decks is off")?;
        let mut sides = slots.get(&who).cloned().unwrap_or_default();
        let previous = sides.len();
        let count = preferred.len();
        if sides.len() >= count {
            return Ok(());
        }
        self.fill_channels(who, &preferred, slots, &mut sides);
        // Keep every available preference in its physical channel where
        // possible. Preserve the order of channels already in the room.
        for pos in previous..sides.len() {
            if let Some(offset) = sides[pos..].iter().position(|i| *i == preferred[pos]) {
                sides.swap(pos, pos + offset);
            }
        }
        if previous == sides.len() && slots.contains_key(&who) {
            return Ok(());
        }
        for &i in &sides {
            let d = self.board.decks[i];
            if d.owner.is_none() && d.id == Id::default() {
                self.commit(who, Change::new(i, Op::Claim, 0.).on(&d))?;
            }
        }
        self.settings
            .split_decks
            .as_mut()
            .unwrap()
            .insert(who, sides);
        self.roster_changed = true;
        Ok(())
    }
}
