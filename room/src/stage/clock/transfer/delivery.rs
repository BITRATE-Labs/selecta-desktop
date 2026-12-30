//! Send live deck pages before spending a receiver's spare credits.
use super::*;

/// Frames between background pages. Older audio needed for exact replay
/// gets a share of the room's existing bandwidth until the replay can run.
#[derive(Clone, Copy)]
struct Spacing {
    ordinary: u64,
    replay: u64,
}

impl Spacing {
    fn new(connected: usize, catching_up: usize) -> Self {
        let usual = spare_period(connected);
        if catching_up == 0 || catching_up == connected || usual <= FILL_INTERVAL {
            return Self {
                ordinary: usual,
                replay: usual,
            };
        }
        // Space ordinary pages one extra slot per replay. Divide the freed
        // page rate equally among late guests. Round the interval up so
        // ordinary_count / ordinary + replay_count / replay <= total / usual.
        let ordinary = spare_period(connected + catching_up);
        let saved = (connected - catching_up) as u64 * (ordinary - usual);
        let share = catching_up as u64 * ordinary;
        let replay = (usual * share).div_ceil(share + saved).max(FILL_INTERVAL);
        Self { ordinary, replay }
    }
}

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
        let spacing = self.update_backfill();
        if !self.delivered() {
            let mut drawn = false;
            for need in self.priority() {
                // What a deck needs to start or keep going comes first.
                if need.spare && !std::mem::replace(&mut drawn, true) {
                    self.send_waves(spacing.ordinary);
                }
                if self.cache[&need.key].loaded(need.page) {
                    self.send_page(need, spacing);
                } else {
                    self.pull_page(need);
                }
            }
            if !drawn {
                self.send_waves(spacing.ordinary);
            }
        }
        if self.now >= self.background + FILL_INTERVAL {
            self.background = self.now;
            self.fill_spare(spacing.ordinary);
        }
        Ok(())
    }

    fn update_backfill(&mut self) -> Spacing {
        let mut connected = 0;
        let mut catching_up = 0;
        for (&who, peer) in &mut self.participants {
            media::remaining(&mut peer.backfill, |key, i| {
                peer.has.get(&key).is_some_and(|v| {
                    v.get(i) == Some(&true) || v.is_empty() && self.cache[&key].source == who
                })
            });
            if peer.person.connected {
                connected += 1;
                catching_up += usize::from(!peer.backfill.is_empty());
            }
        }
        Spacing::new(connected, catching_up)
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

    fn send_page(&mut self, need: Need, spacing: Spacing) {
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
                let period = if peer.backfill.is_empty() {
                    spacing.ordinary
                } else {
                    spacing.replay
                };
                peer.next_spare = self.now + period;
            }
            peer.transfer = Some((key, page, Instant::now()));
        }
    }

    // A landing needs a handful of audio pages. Only expand a stable
    // prediction into a full stem input, which can cost over 30 pages.
    pub(super) fn stem_hints(&self, side: usize) -> predict::Hints {
        std::array::from_fn(|i| {
            self.hints[side][i]
                .filter(|_| self.now.saturating_sub(self.hint_since[side][i]) >= u64::from(RATE))
        })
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
            let stable = self.stem_hints(side);
            let regions = self.active_regions(side, s);
            let near = || {
                spare_pages(
                    s.card.frames,
                    focus,
                    self.board.decks[side].marks,
                    stable,
                    regions,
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

#[test]
fn replay_redistributes_the_existing_page_rate() {
    for total in 0..=40 {
        let usual = spare_period(total);
        for late in 0..=total {
            let Spacing { ordinary, replay } = Spacing::new(total, late);
            assert!(ordinary >= usual && ordinary <= spare_period(usize::MAX));
            assert!(replay >= usual.min(FILL_INTERVAL) && replay <= usual);
            if late == 0 || late == total || usual <= FILL_INTERVAL {
                assert_eq!((ordinary, replay), (usual, usual));
            }
            let pages = (total - late) as u64 * replay + late as u64 * ordinary;
            assert!(pages * usual <= total as u64 * ordinary * replay);
        }
    }
}
