//! Spare transfer windows only. A moving pointer does not change the
//! eight landmark slots that may later be used for stem separation.
use super::*;

#[derive(Clone, Copy)]
struct Build {
    before: usize,
    start: usize,
    drop: usize,
    through: usize,
}

#[derive(Default, Clone, Copy)]
pub(in crate::stage::clock) struct Regions {
    source: Option<Actor>,
    hover: Option<[usize; 2]>,
    until: u64,
    build: Option<Build>,
    guest: Option<(Actor, u64, [usize; 2])>,
}

impl Regions {
    pub(in crate::stage::clock) fn new(
        who: Actor,
        d: &Deck,
        input: BufferRegions,
        now: u64,
    ) -> Self {
        let beat = (!d.no_tempo && (30.0..=360.).contains(&d.marks.bpm))
            .then(|| selecta_engine::beat(d.marks.bpm));
        let hover = input.hover.filter(|&at| at < d.length).map(|at| {
            let lead = (32. * beat.unwrap_or_default()).round() as usize;
            [at.saturating_sub(lead), at]
        });
        let build = input.first_drop.and_then(|[start, drop]| {
            let beat = beat?;
            // Allow a short hype section after a full phrase. A malformed
            // landmark should never promote an entire track.
            if d.has_grid == Some(false)
                || start >= drop
                || drop >= d.length
                || drop - start > (128. * beat).ceil() as usize
            {
                return None;
            }
            Some(Build {
                before: start.saturating_sub((4. * beat).round() as usize),
                start,
                drop,
                through: (drop + (8. * beat).round() as usize).min(d.length - 1),
            })
        });
        Self {
            source: Some(who),
            hover,
            until: now + 2 * u64::from(RATE),
            build,
            guest: None,
        }
    }

    // A DJ can operate a deck supplied by another person. Keep one short
    // pointer lease per deck, separate from the source's cues and build.
    pub(in crate::stage::clock) fn remember(
        &mut self,
        source: Actor,
        who: Actor,
        deck: &Deck,
        input: BufferRegions,
        now: u64,
    ) {
        let next = Self::new(source, deck, input, now);
        if self.source != Some(source) {
            *self = Self {
                source: Some(source),
                ..Default::default()
            };
        }
        if who == source {
            *self = Self {
                guest: self.guest,
                ..next
            };
        } else if let Some(range) = next.hover {
            self.guest = Some((who, next.until, range));
        } else if self.guest.is_some_and(|(actor, _, _)| actor == who) {
            self.guest = None;
        }
    }

    // Touch the exact hover and first navigation target first. Save the
    // longer, contiguous runs for the lazy background sweep.
    pub(super) fn landings(self, first: Option<usize>) -> impl Iterator<Item = usize> {
        [
            self.hover.map(|[_, at]| at),
            self.guest.map(|(_, _, [_, at])| at),
            first,
            self.hover
                .and_then(|[from, at]| (from != at).then_some(from)),
            self.guest
                .and_then(|(_, _, [from, at])| (from != at).then_some(from)),
            self.build.map(|b| b.start),
            self.build.map(|b| b.drop),
            self.build.map(|b| b.before),
            self.build.map(|b| b.through),
        ]
        .into_iter()
        .flatten()
    }

    pub(super) fn pages(self) -> impl Iterator<Item = usize> {
        self.hover
            .into_iter()
            .chain(self.guest.map(|(_, _, range)| range))
            .chain(self.build.map(|b| [b.before, b.through]))
            .flat_map(|[from, to]| from / PAGE..=to / PAGE)
    }
}

impl Clock {
    pub(super) fn active_regions(&self, side: usize, slot: &Slot) -> Regions {
        let mut regions = self.regions[side];
        if regions.source != Some(slot.source)
            || !self
                .participants
                .get(&slot.source)
                .is_some_and(|p| p.active() && p.person.access != Access::Listener)
        {
            return Regions::default();
        }
        if self.now >= regions.until {
            regions.hover = None;
        }
        regions.guest = regions
            .guest
            .filter(|&(who, until, _)| self.now < until && self.can_hover(who, side));
        regions
    }

    pub(in crate::stage::clock) fn can_hover(&self, who: Actor, side: usize) -> bool {
        self.participants.get(&who).is_some_and(|p| {
            p.person.live
                && p.person.connected
                && p.person.access != Access::Listener
                && (self.settings.controls_all(who) || self.board.decks[side].owner == Some(who))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_beats_define_the_hover_and_the_entire_opening_build() {
        let d = Deck {
            length: 640 * PAGE,
            marks: Marks {
                bpm: 120.,
                ..Default::default()
            },
            pitch: 0.1,
            ..Default::default()
        };
        let input = BufferRegions {
            hover: Some(560 * PAGE),
            first_drop: Some([128 * PAGE, 320 * PAGE]),
        };
        let regions = Regions::new(Actor::Dj(1), &d, input, 0);
        let landings: Vec<_> = regions
            .landings(Some(32 * PAGE))
            .map(|at| at / PAGE)
            .collect();
        assert_eq!(landings, [560, 32, 496, 128, 320, 120, 336]);
        let pages: Vec<_> = regions.pages().collect();
        assert_eq!(pages, (496..=560).chain(120..=336).collect::<Vec<_>>());
        let sweep: Vec<_> = spare_pages(d.length, 0, d.marks, [None; 8], regions).collect();
        let index = |p| sweep.iter().position(|&page| page == p).unwrap();
        assert!(index(20) < index(496), "complete live stem context first");
        assert!(index(496) < index(128) && index(336) < index(80));
    }

    #[test]
    fn short_intro_and_tail_are_clipped_and_unknown_bpm_keeps_the_exact_hover() {
        let mut d = Deck {
            length: 40 * PAGE + 1,
            marks: Marks {
                bpm: 120.,
                ..Default::default()
            },
            ..Default::default()
        };
        let input = BufferRegions {
            hover: Some(2 * PAGE),
            first_drop: Some([PAGE, 38 * PAGE]),
        };
        let regions = Regions::new(Actor::Dj(1), &d, input, 0);
        assert_eq!(
            regions.pages().collect::<Vec<_>>(),
            (0..=2).chain(0..=40).collect::<Vec<_>>()
        );
        d.no_tempo = true;
        let exact = Regions::new(Actor::Dj(1), &d, input, 0);
        assert_eq!(exact.landings(None).collect::<Vec<_>>(), [2 * PAGE]);
        let invalid = BufferRegions {
            hover: Some(usize::MAX),
            first_drop: Some([usize::MAX, 0]),
        };
        d.no_tempo = false;
        assert_eq!(
            Regions::new(Actor::Dj(1), &d, invalid, 0).pages().count(),
            0
        );
    }
}
