//! Merge page requests in playback order. A later need may turn a spare
//! page into a required one without moving it ahead of a live deck.
use super::*;

#[derive(Default)]
struct Requests {
    pages: Vec<Need>,
    seen: HashMap<(Key, usize), usize>,
}

impl Requests {
    fn add(&mut self, key: Key, page: usize, urgent: bool, spare: bool) {
        let at = *self.seen.entry((key, page)).or_insert(self.pages.len());
        if let Some(known) = self.pages.get_mut(at) {
            known.spare &= spare;
        } else {
            self.pages.push(Need {
                key,
                page,
                urgent,
                spare,
            });
        }
    }

    fn urgent(&mut self, key: Key, pages: impl Iterator<Item = usize>) {
        for page in pages {
            self.add(key, page, true, false);
        }
    }

    fn pads(&mut self, clock: &Clock) {
        // A deck seek still wins. A pad needs every page before a strike.
        for pad in &clock.samples {
            let slot = &clock.cache[&pad.key];
            if slot.spec.is_some() {
                for j in 0..slot.pages.len() {
                    self.add(pad.key, j, false, false);
                }
            }
        }
    }

    fn backfill(&mut self, clock: &Clock) {
        // A window of older audio for each peer, after live playback and preroll.
        for peer in clock.participants.values() {
            let pages = peer.backfill.iter().flat_map(|(key, ranges)| {
                ranges
                    .iter()
                    .flat_map(move |&[from, to]| (from..to).map(move |j| (*key, j)))
            });
            for (key, j) in pages.take(media::DEPTH) {
                self.add(key, j, false, true);
            }
        }
    }

    fn previews(&mut self, clock: &Clock) {
        for (&key, slot) in clock.cache.iter().rev() {
            if slot.spec.is_none() || clock.pinned(key) {
                continue;
            }
            for at in [slot.card.cue, slot.card.drop] {
                for j in media::near(slot.card.frames, at, 4, false) {
                    self.add(key, j, false, true);
                }
            }
        }
    }
}

struct DeckPages<'a> {
    key: Key,
    slot: &'a Slot,
    deck: &'a Deck,
    side: usize,
    focus: usize,
}

impl DeckPages<'_> {
    fn playing(&self, requests: &mut Requests) {
        if self.deck.sounding() {
            requests.urgent(
                self.key,
                media::near(
                    self.slot.card.frames,
                    self.deck.pos as usize,
                    5,
                    self.deck.jog.reverse,
                ),
            );
        }
    }

    fn waiting(&self, requests: &mut Requests, clock: &Clock) {
        // Protect the exact move before any page further ahead. Slip returns by itself.
        let to = clock.waiting(self.side).and_then(|w| w.on(self.side));
        let places = [
            to.map(|d| d.pos),
            to.filter(|d| d.looping()).map(|d| d.loop_in),
            self.deck.jog.ghost,
        ];
        requests.urgent(
            self.key,
            places
                .into_iter()
                .flatten()
                .flat_map(|p| self.slot.range(p as usize)),
        );
    }

    fn lead(&self, requests: &mut Requests) {
        let n = self.slot.card.frames;
        requests.urgent(self.key, media::near(n, self.focus, media::LEAD, false));
        if self.deck.looping() {
            requests.urgent(
                self.key,
                media::near(n, self.deck.loop_in as usize, 5, false),
            );
        }
    }

    fn reserve(&self, requests: &mut Requests) {
        // These four seconds keep a playing deck going across a stalled link.
        let spare = !self.deck.sounding();
        for j in media::near(self.slot.card.frames, self.focus, 16, self.deck.jog.reverse) {
            requests.add(self.key, j, false, spare);
        }
    }

    fn history(&self, requests: &mut Requests, all: bool, now: u64) {
        for (j, &used) in self.slot.used.iter().enumerate() {
            if used && (all || self.slot.recent(j, now)) {
                requests.add(self.key, j, false, true);
            }
        }
    }

    fn cues(&self, requests: &mut Requests, clock: &Clock) {
        let saved = clock.cue_maps[self.side].1.iter().flat_map(|c| &c.saved);
        let marks = predict::landmarks(
            self.deck.marks,
            self.slot.card.frames,
            clock.hints[self.side],
        );
        for mark in marks.chain(saved.map(|cue| cue.0)) {
            for j in self.slot.range(mark) {
                requests.add(self.key, j, false, true);
            }
        }
    }
}

impl Clock {
    fn deck_pages(&self, side: usize) -> Option<DeckPages<'_>> {
        let key = self.tracks[side]?;
        let slot = &self.cache[&key];
        slot.spec.as_ref()?;
        Some(DeckPages {
            key,
            slot,
            deck: &self.board.decks[side],
            side,
            focus: self.focus(side),
        })
    }

    pub(super) fn priority(&self) -> Vec<Need> {
        let mut requests = Requests::default();
        let warming = self
            .participants
            .values()
            .any(|p| p.person.connected && !p.active());
        let all = self.participants.values().any(|p| {
            p.person.connected
                && !p.active()
                && p.ports
                    .control
                    .as_ref()
                    .is_none_or(|port| !port.skip && !port.backfill)
        });

        // Each pass must visit every deck before the next pass can spend a
        // credit. Resolve the selection and its focus only once per tick.
        let decks: [_; DECKS] = std::array::from_fn(|side| self.deck_pages(side));
        let active = decks.iter().flatten();
        for d in active.clone() {
            d.playing(&mut requests);
        }
        for d in active.clone() {
            d.waiting(&mut requests, self);
        }
        for d in active.clone() {
            d.lead(&mut requests);
        }
        for d in active.clone() {
            d.reserve(&mut requests);
        }
        for d in active {
            if warming {
                d.history(&mut requests, all, self.now);
            }
            d.cues(&mut requests, self);
        }
        requests.pads(self);
        requests.backfill(self);
        requests.previews(self);
        requests.pages
    }
}
