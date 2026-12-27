//! Send live deck pages before spending a receiver's spare credits.
use super::*;

impl Clock {
    pub(in crate::stage::clock) fn distribute(&mut self) -> Result<()> {
        self.apply_ready();
        // A joining client has no local Studio result yet. Publish the
        // fallback before it receives history or any live commits.
        if self
            .participants
            .values()
            .any(|p| p.person.connected && !p.active())
        {
            self.refresh_studio()?;
        }
        self.admit();
        for (&who, peer) in &mut self.participants {
            media::remaining(&mut peer.backfill, |key, i| {
                peer.has.get(&key).is_some_and(|v| {
                    v.get(i) == Some(&true) || v.is_empty() && self.cache[&key].source == who
                })
            });
        }
        let period = spare_period(
            self.participants
                .values()
                .filter(|p| p.person.connected)
                .count(),
        );
        if !self.delivered() {
            for need in self.priority() {
                if self.cache[&need.key].loaded(need.page) {
                    self.send_page(need, period);
                } else {
                    self.pull_page(need);
                }
            }
        }
        if self.now >= self.background + FILL_INTERVAL {
            self.background = self.now;
            self.fill_spare(period);
        }
        Ok(())
    }

    // Skip building a priority list when every desk has the whole file.
    // Recheck the current membership and receipts on every pass. A handoff
    // can retain pages without upload times, so it takes the normal path.
    pub(super) fn delivered(&self) -> bool {
        self.cache.iter().all(|(&key, slot)| {
            let count = slot.pages.len();
            count != 0
                && slot.came.len() == count
                && self.participants.iter().all(|(&who, peer)| {
                    !peer.person.connected
                        || peer.has.get(&key).is_some_and(|has| {
                            (who == slot.source && has.is_empty())
                                || (has.len() == count && !has.contains(&false))
                        })
                })
        })
    }

    fn pull_page(&mut self, need: Need) {
        let Need {
            key,
            page,
            urgent,
            spare,
        } = need;
        if !self.missed(key, spare)(page) {
            return;
        }
        let Some(from) = self.supplier(key) else {
            return;
        };
        let outstanding = self.outstanding(from, key);
        let Some(p) = self.participants.get_mut(&from) else {
            return;
        };
        let window = if urgent || self.cache[&key].used[page] {
            media::DEPTH
        } else {
            p.window(spare, self.now)
        };
        if outstanding < window && p.issued.insert((key, page), self.now) {
            p.send(&Msg::Pull(key, page));
        }
    }

    fn send_page(&mut self, need: Need, period: u64) {
        let Need { key, page, .. } = need;
        let slot = &self.cache[&key];
        // A local page retained through a handoff needs packing only once
        // even if several guests need it on the same tick.
        let mut packed = None;
        for (&who, peer) in &mut self.participants {
            if !peer.wants_page(who, slot, need, self.now)
                || !peer.receiving.insert((key, page), self.now)
            {
                continue;
            }
            if let Some(port) = &peer.ports.bulk {
                let bytes = packed.get_or_insert_with(|| slot.bytes(key, page));
                peer.receiving.size((key, page), bytes.len());
                let _ = port.bytes(Packet::page(key, Arc::clone(bytes)));
                peer.next_spare = self.now + period;
            }
            peer.transfer = Some((key, page, Instant::now()));
        }
    }

    // Rotate across decks. Issue at most one background download each
    // interval per receiver, without waiting for the previous acknowledgement.
    pub(super) fn fill_spare(&mut self, period: u64) {
        self.rotation = (self.rotation + 1) % DECKS;
        for i in 0..DECKS {
            let side = (self.rotation + i) % DECKS;
            let Some(key) = self.tracks[side] else {
                continue;
            };
            let s = &self.cache[&key];
            if s.ready_since.is_none_or(|t| self.now < t + HZ as u64 / 2) {
                continue;
            }
            let focus = self.focus(side);
            let near = || {
                spare_pages(
                    s.card.frames,
                    focus,
                    self.board.decks[side].marks,
                    self.hints[side],
                )
            };
            if let Some((from, j)) = self.spare_pull(key, near) {
                let peer = self.participants.get_mut(&from).unwrap();
                peer.issued.insert((key, j), self.now);
                peer.send(&Msg::Pull(key, j));
            }
            for peer in self.participants.values_mut() {
                peer.send_spare(key, s, near, self.now, period);
            }
        }
    }

    fn spare_pull<I: Iterator<Item = usize>>(
        &self,
        key: Key,
        near: impl FnOnce() -> I,
    ) -> Option<(Actor, usize)> {
        let s = &self.cache[&key];
        if s.streaming || s.came.len() == s.pages.len() || s.pages.iter().all(Option::is_some) {
            return None;
        }
        let from = self.supplier(key)?;
        let peer = &self.participants[&from];
        if self.outstanding(from, key) >= peer.window(true, self.now) {
            return None;
        }
        let missed = self.missed(key, true);
        let j = near().find(|&j| !s.loaded(j) && missed(j) && !peer.issued.contains(&(key, j)))?;
        Some((from, j))
    }
}

impl Peer {
    fn wants_page(&self, who: Actor, slot: &Slot, need: Need, now: u64) -> bool {
        let Need {
            key,
            page,
            urgent,
            spare,
        } = need;
        if !self.person.connected
            || self.receiving.len() >= media::DEPTH
            || spare && self.checking(key, now)
        {
            return false;
        }
        let Some(has) = self.has.get(&key) else {
            return false;
        };
        if !urgent
            && (self.active() || !slot.used[page])
            && (now < self.next_spare || self.receiving.len() >= self.window(spare, now))
        {
            return false;
        }
        !(who == slot.source && has.is_empty()) && has.get(page) != Some(&true)
    }

    fn send_spare<I: Iterator<Item = usize>>(
        &mut self,
        key: Key,
        s: &Slot,
        near: impl FnOnce() -> I,
        now: u64,
        period: u64,
    ) {
        if !self.person.connected || self.checking(key, now) {
            return;
        }
        if self.receiving.len() >= self.window(true, now) || now < self.next_spare {
            return;
        }
        let Some(has) = self.has.get(&key) else {
            return;
        };
        if !has.contains(&false) {
            return;
        }
        if let Some(j) =
            near().find(|&j| !has[j] && s.loaded(j) && !self.receiving.contains(&(key, j)))
            && let Some(port) = &self.ports.bulk
        {
            self.receiving.insert((key, j), now);
            self.next_spare = now + period.max(FILL_INTERVAL);
            let bytes = s.bytes(key, j);
            self.receiving.size((key, j), bytes.len());
            let _ = port.bytes(Packet::page(key, bytes));
            self.transfer = Some((key, j, Instant::now()));
        }
    }
}
