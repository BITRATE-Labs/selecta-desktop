//! Merge page requests in playback order. A later need may turn a spare
//! page into a required one without moving it ahead of a live deck.
use super::*;
use selecta_engine::mix::Alignment;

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
                self.landing(key, slot, at);
            }
            // Keep the same preview budget. Extra pre-roll can wait until
            // both windows would be playable.
            for at in [slot.card.cue, slot.card.drop] {
                let first = media::around(slot.card.frames, at, media::LEAD, 0).start;
                for j in (first..slot.range(at).start).rev() {
                    self.add(key, j, false, true);
                }
            }
        }
    }

    fn landing(&mut self, key: Key, slot: &Slot, at: usize) {
        for page in touched(slot, at) {
            self.add(key, page, false, true);
        }
    }
}

// Ask for the touched page first. Finish the exact readiness window before
// spending a credit on extra audio behind it.
fn touched(slot: &Slot, at: usize) -> impl Iterator<Item = usize> {
    let required = slot.range(at);
    media::near(slot.card.frames, at, media::LEAD, false)
        .filter(move |page| required.contains(page))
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
                .flat_map(|p| touched(self.slot, p as usize)),
        );
    }

    fn lead(&self, requests: &mut Requests) {
        let n = self.slot.card.frames;
        requests.urgent(self.key, touched(self.slot, self.focus));
        if self.deck.looping() {
            requests.urgent(
                self.key,
                media::near(n, self.deck.loop_in as usize, 5, false),
            );
        }
    }

    fn entry(&self, requests: &mut Requests, clock: &Clock) {
        // Live Load gives analysis up to two seconds after Ready. A deck
        // parked any longer should go back to its ordinary pre-roll.
        let d = self.deck;
        if d.starts != 0
            || d.playing
            || d.holding
            || !d.jog.straight()
            || d.looping()
            || d.offered
            || (d.ready() && d.pos != d.marks.cue)
            || clock.waiting(self.side).is_some()
            || self
                .slot
                .ready_since
                .is_some_and(|t| clock.now.saturating_sub(t) > 2 * u64::from(RATE))
        {
            return;
        }
        // The clock can pair two upcoming drops before the UI has received
        // Ready. Otherwise prefer the supplier's first distinct landmark.
        let range = self.slot.range(self.focus);
        let entry = self.live_entry(clock).or_else(|| {
            clock.hints[self.side]
                .into_iter()
                .flatten()
                .find(|at| !range.contains(&(at / PAGE)))
        });
        if let Some(at) = entry {
            requests.landing(self.key, self.slot, at);
        }
    }

    fn live_entry(&self, clock: &Clock) -> Option<usize> {
        let d = self.deck;
        if self.slot.card.masked || d.owner != Some(self.slot.source) {
            return None;
        }
        let target = match &clock.cue_maps[self.side].1 {
            Some(points) if points.phrases.is_some() => points.primary_drop? as f64,
            _ => d.marks.drop,
        };
        if target <= 0. || target >= self.slot.card.frames as f64 {
            return None;
        }
        let leader = clock.board.clock_deck()?;
        let reference = &clock.board.decks[leader];
        if reference.looping()
            || reference.has_grid == Some(false)
            || clock.waiting(leader).is_some()
        {
            return None;
        }
        let point = Alignment {
            leader,
            id: reference.id,
            rev: reference.rev,
            at: clock.upcoming_drop(leader)?,
        };
        self.project_entry(clock, target, point)
    }

    // Ask the mixer on a copy. This includes half/double tempo and
    // phase correction without issuing a control or moving either deck.
    fn project_entry(&self, clock: &Clock, target: f64, point: Alignment) -> Option<usize> {
        let mut board = clock.board;
        let d = self.deck;
        let side = self.side;
        if !d.ready() {
            let mut ready = Change::new(side, Op::Ready, self.slot.card.frames as f64).on(d);
            ready.marks = d.first_grid(self.slot.spec.as_ref()?.grid);
            board.apply(Actor::System, ready).ok()?;
        }
        if board.decks[side].no_tempo || board.decks[side].has_grid == Some(false) {
            return None;
        }
        if !board.decks[side].sync || board.decks[side].leader != point.leader {
            let sync = Change::new(side, Op::Sync, (point.leader + 2) as f64).on(d);
            board.apply(self.slot.source, sync).ok()?;
        }
        let mut align = Change::new(side, Op::AlignPoint, target).on(d);
        align.align = Some(point);
        board.apply(self.slot.source, align).ok()?;
        Some(board.decks[side].pos as usize)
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

    fn cues<'a>(&self, clock: &'a Clock) -> impl Iterator<Item = usize> + 'a {
        let saved = clock.cue_maps[self.side].1.iter().flat_map(|c| &c.saved);
        let mut marks = predict::landmarks(
            self.deck.marks,
            self.slot.card.frames,
            clock.hints[self.side],
        );
        clock
            .active_regions(self.side, self.slot)
            .landings(marks.next())
            .chain(marks)
            .chain(saved.map(|cue| cue.0))
    }
}

impl Clock {
    // Match Live Load's upcoming drop window. A shared phrase list can
    // identify a later drop even after the first one has passed.
    fn upcoming_drop(&self, leader: usize) -> Option<f64> {
        use selecta_engine::phrases::{Kind, Origin};
        let d = &self.board.decks[leader];
        let beat = selecta_engine::beat(d.marks.bpm);
        let window = (d.pos + beat)..=(d.pos + 65. * beat);
        if let Some(rows) = self.cue_maps[leader]
            .1
            .as_ref()
            .and_then(|c| c.phrases.as_ref())
        {
            rows.iter()
                .filter(|p| p.kind == Kind::Drop && p.origin != Origin::Estimated)
                .map(|p| p.at)
                .filter(|&at| window.contains(&(at as f64)))
                .min()
                .map(|at| at as f64)
        } else {
            window.contains(&d.marks.drop).then_some(d.marks.drop)
        }
    }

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
        for d in active.clone().filter(|d| d.deck.sounding()) {
            d.reserve(&mut requests);
        }
        for d in active.clone() {
            d.entry(&mut requests, self);
        }
        for d in active.clone().filter(|d| !d.deck.sounding()) {
            d.reserve(&mut requests);
        }
        if warming {
            for d in active {
                d.history(&mut requests, all, self.now);
            }
        }
        requests.pads(self);
        // Give every deck its first prediction before spending a spare
        // credit on a second one. Rotate the first deck on each fill pass.
        let mut marks = decks.each_ref().map(|d| d.as_ref().map(|d| d.cues(self)));
        loop {
            let mut added = false;
            for i in 0..DECKS {
                let side = (self.rotation + i) % DECKS;
                if let Some(d) = &decks[side]
                    && let Some(at) = marks[side].as_mut().and_then(Iterator::next)
                {
                    requests.landing(d.key, d.slot, at);
                    added = true;
                }
            }
            if !added {
                break;
            }
        }
        requests.backfill(self);
        requests.previews(self);
        requests.pages
    }
}
