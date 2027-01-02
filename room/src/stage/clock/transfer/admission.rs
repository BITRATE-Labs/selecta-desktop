//! Admit a guest once the audio for its first replay is available.
use super::*;

impl Clock {
    pub(super) fn admit(&mut self) {
        let waiting: Vec<_> = self
            .participants
            .iter()
            .filter(|(_, p)| p.person.connected && !p.active())
            .map(|(&a, _)| a)
            .collect();
        for who in waiting {
            if self.missing_samples(who) {
                continue;
            }
            // Everyone joins around the playhead. A desktop is told which
            // earlier pages it still gets, for the exact replay.
            let port = self.participants[&who].ports.control.as_ref();
            let skip = port.is_some_and(|p| p.skip);
            let backfill = port.is_some_and(|p| p.backfill);
            if self.missing_decks(who, skip || backfill) {
                continue;
            }
            let missing = if backfill {
                self.older_audio(who)
            } else {
                vec![]
            };
            self.start_replay(who, skip, missing);
        }
    }

    fn missing_samples(&self, who: Actor) -> bool {
        self.samples.iter().any(|pad| {
            let s = &self.cache[&pad.key];
            !s.failed
                && s.used
                    .iter()
                    .enumerate()
                    .any(|(j, u)| *u && !self.cached_by(who, pad.key, j))
        })
    }

    fn missing_decks(&self, who: Actor, now: bool) -> bool {
        self.tracks.iter().enumerate().any(|(i, k)| {
            let Some(key) = *k else { return false };
            let deck = &self.board.decks[i];
            if !deck.ready() {
                return false;
            }
            let s = &self.cache[&key];
            // Audio nobody has any more keeps nobody out.
            let comes = !s.failed && self.participants.contains_key(&s.source);
            let preroll = !now
                && s.used
                    .iter()
                    .enumerate()
                    .any(|(j, u)| *u && !self.cached_by(who, key, j));
            // A loop goes round to its start before older audio arrives.
            let places = [Some(deck.pos), deck.looping().then_some(deck.loop_in)];
            preroll
                || places
                    .into_iter()
                    .flatten()
                    .flat_map(|at| s.range(at as usize))
                    .any(|j| (comes || s.loaded(j)) && !self.cached_by(who, key, j))
        })
    }

    fn older_audio(&self, who: Actor) -> media::Backfill {
        let mut missing = vec![];
        for (&key, slot) in &self.cache {
            if !self.tracks.contains(&Some(key)) {
                continue;
            }
            let ranges = bridge::ranges(
                slot.used
                    .iter()
                    .enumerate()
                    .map(|(j, used)| *used && !self.cached_by(who, key, j)),
            );
            if !ranges.is_empty() {
                missing.push((key, ranges));
            }
        }
        missing
    }

    fn start_replay(&mut self, who: Actor, skip: bool, missing: media::Backfill) {
        let p = self.participants.get_mut(&who).unwrap();
        p.joining = true;
        p.send(&Msg::First(self.now));
        // It replays from the last board before its preroll
        // (rejoin::Warm::skip with a page, as a browser guest skips).
        let before = |m: &Move| m.event.at + PAGE as u64 <= self.now;
        let from = if skip {
            self.journal.iter().rposition(before).unwrap_or(0)
        } else {
            0
        };
        // Stream batches from the journal. Joining a long set shouldn't
        // need a second list of every move or spoken packet.
        let mut tail = self.journal.range(from..);
        let moves = tail.len();
        let mut size = 0;
        while tail.len() > 0 {
            let batch = tail.by_ref().take(48).map(Move::instant_history).collect();
            if let Ok(bytes) = socket::pack(&Msg::History(batch)) {
                size += bytes.len() as u64;
                p.ports.bytes(&bytes);
            }
        }
        let since = if skip {
            self.now.saturating_sub(PAGE as u64)
        } else {
            0
        };
        let voice = &self.air.spoken;
        let mut spoken = voice.range(voice.partition_point(|s| s.end() <= since)..);
        while spoken.len() > 0 {
            p.send(&Msg::Spoken(spoken.by_ref().take(256).cloned().collect()));
        }
        if missing.is_empty() {
            p.send(&Msg::CatchUp(self.now));
        } else {
            p.send(&Msg::Settle(self.now, missing.clone()));
            p.backfill = missing;
        }
        crate::log(format!(
            "room: {who:?} admitted after {:.1} s with {} of {} moves, {}",
            (self.now - p.since) as f64 / HZ,
            moves,
            self.journal.len(),
            health::size(size)
        ));
    }
}
