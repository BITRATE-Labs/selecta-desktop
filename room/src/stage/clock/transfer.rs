//! Audio storage is owned by a live selection or a small speculative cue
//! window. A client can only supply pages for an edit it explicitly chose.
use super::*;
mod handoff;
use handoff::Page;
#[cfg(test)]
mod tests;
pub(super) struct Slot {
    pub card: Card,
    pub source: Actor,
    pub spec: Option<Spec>,
    pages: Vec<Option<Page>>,
    /// When each page came from the supplier, and how long that took.
    pub(super) came: HashMap<usize, (u64, u64)>,
    backing: Option<Arc<Clip>>,
    pub(super) used: Vec<bool>,
    pub failed: bool,
    pub opened: u64,
    pub ready_since: Option<u64>,
    pub selected: bool,
    /// A second supplier took over halfway. No one decode is sure to match
    /// every page.
    mixed: bool,
}
impl Slot {
    pub fn new(card: Card, source: Actor, opened: u64, selected: bool) -> Self {
        Self {
            card,
            source,
            spec: None,
            pages: vec![],
            came: HashMap::new(),
            backing: None,
            used: vec![],
            failed: false,
            opened,
            ready_since: None,
            selected,
            mixed: false,
        }
    }
    pub(super) fn loaded(&self, i: usize) -> bool {
        self.pages.get(i).is_some_and(Option::is_some)
    }
    pub(super) fn range(&self, at: usize) -> std::ops::Range<usize> {
        media::around(self.card.frames, at, media::LOOKBACK, media::LEAD)
    }
}
#[derive(Clone, Copy)]
pub(super) struct Need {
    pub key: Key,
    pub page: usize,
    urgent: bool,
    /// The room does not wait for it: it may wait for late timing.
    spare: bool,
}

// Keep reporting accurate totals even when adversarially fragmented input
// exceeds the overview budget. Never join unbuffered holes to save space.
fn coverage(frames: usize, joint: impl Fn(usize) -> bool) -> (usize, Vec<[usize; 2]>) {
    let mut ranges = Vec::<[usize; 2]>::new();
    let mut count = 0;
    for i in 0..frames.div_ceil(PAGE) {
        if !joint(i) {
            continue;
        }
        count += 1;
        let end = ((i + 1) * PAGE).min(frames);
        if let Some(last) = ranges.last_mut()
            && last[1] == i * PAGE
        {
            last[1] = end;
        } else if ranges.len() < 64 {
            ranges.push([i * PAGE, end]);
        }
    }
    (count, ranges)
}

// Spend spare credits on complete model inputs after protecting playback.
// Partial windows cannot produce stems. The final sweep covers every page.
fn spare_pages(
    frames: usize,
    focus: usize,
    marks: Marks,
    hints: predict::Hints,
) -> impl Iterator<Item = usize> {
    let windows = std::iter::once(focus)
        .chain(predict::landmarks(marks, frames, hints))
        .filter_map(move |at| detail::source_window(frames, at / detail::CHUNK))
        .flat_map(|r| r.start / PAGE..r.end.div_ceil(PAGE));
    media::near(frames, focus, 16, false)
        .chain(windows)
        .chain(media::near(frames, focus, frames.div_ceil(PAGE), false))
}

// A distant page is useful only when it does not compete with the active
// decks. Spread spare transfers in a large room. At the maximum spacing
// each receiver still has room for 25 pages/s before urgent transfers.
fn spare_period(listeners: usize) -> u64 {
    // This threshold tracks the network budget and is independent of mixer width.
    listeners.saturating_sub(4).min(20) as u64 * 96
}
// Keep half the credits free for a jump, a loop or a different edit. Allow
// several different background pages on the wire during a round trip.
pub(super) const SPARE_WINDOW: usize = media::DEPTH / 2;
const FILL_INTERVAL: u64 = 720;
impl Clock {
    pub(super) fn prune(&mut self) {
        let keep: HashSet<Key> = self
            .tracks
            .into_iter()
            .flatten()
            .chain(self.samples.iter().map(|s| s.key))
            .chain(
                self.participants
                    .values()
                    .flat_map(|p| p.hints.into_iter().flatten()),
            )
            .collect();
        let removed: Vec<_> = self
            .cache
            .keys()
            .copied()
            .filter(|key| !keep.contains(key))
            .collect();
        for key in removed {
            self.cache.remove(&key);
            for p in self.participants.values_mut() {
                p.has.remove(&key);
                // An older app still sends the pages it was asked for. Until
                // they are here they fill its short queue, so they count.
                if p.person.build.network.minor >= OWN_COPY_MINOR {
                    p.issued.retain(self.now, |k| k != key);
                }
                p.receiving.retain(self.now, |k| k != key);
                if let Some(port) = &p.ports.bulk {
                    port.forget(key);
                }
                p.send(&Msg::Forget(key));
            }
        }
        let oldest = self
            .cache
            .iter()
            .filter(|(k, _)| self.pinned(**k))
            .map(|(_, s)| s.opened)
            .min()
            .unwrap_or(self.now);
        while self.journal.len() > 1 && self.journal[1].event.at < oldest {
            self.journal.pop_front();
        }
    }
    pub(super) fn reserve(
        &mut self,
        who: Actor,
        mut card: Card,
        reason: Reason,
        ticket: u64,
    ) -> Result<Key> {
        card.clean();
        ensure!(card.id != Id::default(), "Choose a local track");
        let selected = reason == Reason::Load;
        if let Some((&key, s)) = self
            .cache
            .iter_mut()
            .find(|(_, s)| s.card.id == card.id && !s.failed)
        {
            if selected {
                for p in self.participants.values_mut() {
                    for hint in &mut p.hints {
                        if *hint == Some(key) {
                            *hint = None;
                        }
                    }
                }
                s.selected = true;
                s.ready_since = None;
                if !self.participants.contains_key(&s.source)
                    && (s.spec.is_none() || s.pages.iter().any(Option::is_none))
                {
                    s.source = who;
                    if let Some(spec) = &mut s.spec {
                        spec.audio = None;
                        s.mixed = true;
                    }
                    self.participants[&who].send(&Msg::Produce {
                        ticket,
                        key,
                        id: s.card.id,
                    });
                }
            }
            return Ok(key);
        }
        if !selected && self.cache.values().filter(|s| !s.selected).count() >= 12 {
            bail!("The preview buffer is busy")
        }
        self.next_key += 1;
        let key = self.next_key;
        self.participants[&who].send(&Msg::Produce {
            ticket,
            key,
            id: card.id,
        });
        self.cache
            .insert(key, Slot::new(card, who, self.now, selected));
        Ok(key)
    }
    pub(super) fn publish(&mut self, who: Actor, spec: Spec) -> Result<()> {
        let Some(s) = self.cache.get_mut(&spec.key) else {
            return Ok(());
        };
        ensure!(
            s.source == who
                && s.card.id == spec.id
                && spec.peaks.len() <= 8192
                && (1..=MAX_FRAMES).contains(&spec.frames),
            "Unexpected audio description"
        );
        if self.samples.iter().any(|p| p.key == spec.key) {
            ensure!(s.card.frames == spec.frames, "Sample length changed");
        }
        if let Some(known) = &s.spec {
            ensure!(known.frames == spec.frames, "Prepared edit length changed");
            // A replacement supplier now has the full immutable clip.
            self.participants[&who].send(&Msg::Prepare(known.clone()));
            return Ok(());
        }
        s.card.frames = spec.frames;
        s.pages = vec![None; spec.frames.div_ceil(PAGE)];
        s.used = vec![false; s.pages.len()];
        s.spec = Some(spec.clone());
        self.dirty = true;
        self.load_changed = true;
        self.broadcast(&Msg::Prepare(spec), false);
        Ok(())
    }
    pub(super) fn upload(&mut self, who: Actor, bytes: Bytes, digest: Id) -> Result<()> {
        let (key, page) = media::inspect(&bytes)?;
        let Some(slot) = self.cache.get_mut(&key) else {
            if let Some(p) = self.participants.get_mut(&who) {
                p.issued.arrived((key, page), self.now);
            }
            return Ok(());
        };
        ensure!(
            slot.source == who,
            "Only the track supplier can send this block"
        );
        let spec = slot.spec.as_ref().context("No track description")?;
        media::valid(&bytes, spec)?;
        let p = self.participants.get_mut(&who).unwrap();
        p.issued.size((key, page), bytes.len());
        let took = p.issued.arrived((key, page), self.now);
        let Some(took) = took.filter(|_| !slot.loaded(page)) else {
            return Ok(());
        };
        if bytes[12] == 4 {
            ensure!(
                bytes[13..]
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .all(|x| f32::from_le_bytes(*x).is_finite()),
                "Invalid audio samples"
            )
        }
        slot.pages[page] = Some(Page::Packed(bytes, digest));
        slot.came.insert(page, (self.now, took));
        self.dirty = true;
        Ok(())
    }
    pub(super) fn ack(&mut self, who: Actor, key: Key, page: usize, digest: Id) -> Result<()> {
        let Some(slot) = self.cache.get(&key) else {
            return Ok(());
        };
        let p = self.participants.get_mut(&who).unwrap();
        if page == usize::MAX - 1 && digest == slot.card.id {
            p.has
                .entry(key)
                .or_insert_with(|| vec![false; slot.pages.len()]);
            return Ok(());
        }
        if page == usize::MAX && who == slot.source && digest == slot.card.id {
            p.has.insert(key, vec![]);
            p.receiving.retain(self.now, |k| k != key);
            return Ok(());
        }
        if p.receiving.arrived((key, page), self.now).is_none() {
            return Ok(());
        }
        ensure!(
            slot.pages
                .get(page)
                .and_then(|v| v.as_ref())
                .is_some_and(|page| page.digest() == Some(digest)),
            "Received page hash mismatch"
        );
        p.has
            .entry(key)
            .or_insert_with(|| vec![false; slot.pages.len()])[page] = true;
        self.dirty = true;
        Ok(())
    }
    /// From the supplier: the hash of the whole decode, for everyone who can
    /// use it. From anyone else: they decoded the same audio themselves. A
    /// wrong or old hash changes nothing, and the pages go on as before.
    pub(super) fn decoded(&mut self, who: Actor, key: Key, audio: Id) {
        let Some(slot) = self.cache.get_mut(&key) else {
            return;
        };
        let Some(spec) = &mut slot.spec else { return };
        if who == slot.source {
            if spec.audio.is_some() || slot.mixed {
                return;
            }
            spec.audio = Some(audio);
            for (&to, p) in &self.participants {
                if to != who && p.person.connected && p.person.build.network.minor >= OWN_COPY_MINOR
                {
                    p.send(&Msg::Decoded(key, audio));
                }
            }
            return;
        }
        if spec.audio != Some(audio) {
            return;
        }
        let n = slot.pages.len();
        let p = self.participants.get_mut(&who).unwrap();
        let before = p.has.insert(key, vec![true; n]).unwrap_or_default();
        // Pages under way still arrive and are confirmed as usual, so this
        // connection's credits stay right.
        let got = before.iter().filter(|v| **v).count();
        crate::log(format!(
            "room: {who:?} has its own copy of a track, {} of {n} pages need not be sent",
            n - got
        ));
        self.dirty = true;
        self.load_changed = true;
    }
    pub(super) fn cached_by(&self, who: Actor, key: Key, i: usize) -> bool {
        let slot = &self.cache[&key];
        if who == slot.source
            && self
                .participants
                .get(&who)
                .is_some_and(|p| p.person.connected && p.has.get(&key).is_some_and(Vec::is_empty))
        {
            return true;
        }
        self.participants[&who].has(key, i)
    }
    /// Every active participant has this page. Track pages leave listeners
    /// out: a listener never holds up a deck, it may miss a moment instead.
    fn all_have(&self, key: Key, i: usize, listeners: bool) -> bool {
        self.cache[&key].loaded(i)
            && self
                .participants
                .iter()
                .filter(|(_, p)| p.active() && (listeners || p.person.access != Access::Listener))
                .all(|(&a, _)| self.cached_by(a, key, i))
    }
    pub(super) fn sample_ready(&self, pad: &RoomPad) -> bool {
        self.cache.get(&pad.key).is_some_and(|s| {
            s.spec.is_some()
                && !s.failed
                && s.card.frames == pad.cut.frames() as usize
                && (0..s.pages.len()).all(|p| self.all_have(pad.key, p, true))
        })
    }
    pub(super) fn ready_at(&self, key: Key, at: usize) -> bool {
        let s = &self.cache[&key];
        s.spec.is_some() && at < s.card.frames && s.range(at).all(|i| self.all_have(key, i, false))
    }
    fn priority(&self) -> Vec<Need> {
        let mut need = Vec::<Need>::new();
        let mut seen = HashMap::new();
        let mut add = |key, page, urgent, spare| {
            let at = *seen.entry((key, page)).or_insert(need.len());
            if let Some(known) = need.get_mut(at) {
                known.spare &= spare;
            } else {
                need.push(Need {
                    key,
                    page,
                    urgent,
                    spare,
                })
            }
        };
        let warming = self
            .participants
            .values()
            .any(|p| p.person.connected && !p.active());
        // The playing guard and an explicit target preempt all background
        // transfers. Credits cap the number of old packets already in flight.
        for pass in 0..4 {
            for (i, key) in self.tracks.iter().enumerate() {
                let Some(key) = *key else { continue };
                let slot = &self.cache[&key];
                if slot.spec.is_none() {
                    continue;
                }
                let deck = self.board.decks[i];
                let at = self.focus(i);
                let seek = self.aims[i].extra.filter(|(_, until)| self.now < *until);
                let n = slot.card.frames;
                if pass == 0 && deck.sounding() {
                    for j in media::near(n, deck.pos as usize, 5, deck.jog.reverse) {
                        add(key, j, true, false)
                    }
                }
                if pass == 1 {
                    if let Some(pending) = self.aims[i].pending {
                        for j in media::near(n, pending.at as usize, 5, false) {
                            add(key, j, true, false)
                        }
                    }
                    for j in media::near(n, at, media::LEAD, false) {
                        add(key, j, true, false)
                    }
                    if let Some((pos, _)) = seek {
                        for j in media::near(n, pos, 5, false) {
                            add(key, j, true, false)
                        }
                    }
                    if deck.looping() {
                        for j in media::near(n, deck.loop_in as usize, 5, false) {
                            add(key, j, true, false)
                        }
                    }
                }
                if pass == 2 {
                    // The room pauses a playing deck when a DJ runs out of
                    // pages. These four seconds outlast a stalled link.
                    for j in media::near(n, at, 16, deck.jog.reverse) {
                        add(key, j, false, !deck.sounding())
                    }
                }
                if pass == 3 {
                    if warming {
                        for (j, _) in slot.used.iter().enumerate().filter(|(_, used)| **used) {
                            add(key, j, false, true)
                        }
                    }
                    for mark in predict::landmarks(deck.marks, n, self.aims[i].hints) {
                        for j in media::near(n, mark, media::LEAD, false) {
                            add(key, j, false, true)
                        }
                    }
                }
            }
        }
        // A deck seek still wins. A pad needs all of its pages before the
        // room will accept a strike, including after a late arrival.
        for pad in &self.samples {
            let slot = &self.cache[&pad.key];
            if slot.spec.is_some() {
                for j in 0..slot.pages.len() {
                    add(pad.key, j, false, false)
                }
            }
        }
        for (&key, slot) in self.cache.iter().rev() {
            if slot.spec.is_none() || self.pinned(key) {
                continue;
            }
            for at in [slot.card.cue, slot.card.drop] {
                for j in media::near(slot.card.frames, at, 4, false) {
                    add(key, j, false, true)
                }
            }
        }
        need
    }

    pub(super) fn distribute(&mut self) -> Result<()> {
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
        let wanted = self.priority();
        let period = spare_period(
            self.participants
                .values()
                .filter(|p| p.person.connected)
                .count(),
        );
        for Need {
            key,
            page,
            urgent,
            spare,
        } in wanted
        {
            let s = &self.cache[&key];
            if s.failed {
                continue;
            }
            if !s.loaded(page) {
                if let Some(p) = self.participants.get_mut(&s.source)
                    && p.person.connected
                    && p.issued.len()
                        < if urgent || s.used[page] {
                            media::DEPTH
                        } else {
                            p.window(spare, self.now)
                        }
                    && p.issued.insert((key, page), self.now)
                {
                    p.send(&Msg::Pull(key, page));
                }
                continue;
            };
            for (&who, peer) in &mut self.participants {
                if !peer.person.connected
                    || !peer.has.contains_key(&key)
                    || peer.receiving.len() >= media::DEPTH
                    || (!urgent
                        && (peer.active() || !s.used[page])
                        && (self.now < peer.next_spare
                            || peer.receiving.len() >= peer.window(spare, self.now)))
                    || who == s.source && peer.has.get(&key).is_some_and(Vec::is_empty)
                    || peer.has(key, page)
                    || !peer.receiving.insert((key, page), self.now)
                {
                    continue;
                }
                if let Some(port) = &peer.ports.bulk {
                    let bytes = s.bytes(key, page);
                    peer.receiving.size((key, page), bytes.len());
                    let _ = port.bytes(Packet::page(key, bytes));
                    peer.next_spare = self.now + period;
                }
                peer.transfer = Some((key, page, Instant::now()));
            }
        }
        if self.now >= self.background + FILL_INTERVAL {
            self.background = self.now;
            self.fill_spare(period);
        }
        Ok(())
    }
    // Rotate across decks. Issue at most one background download each
    // interval per receiver, without waiting for the previous acknowledgement.
    fn fill_spare(&mut self, period: u64) {
        self.rotation = (self.rotation + 1) % DECKS;
        for i in 0..DECKS {
            let side = (self.rotation + i) % DECKS;
            let Some(key) = self.tracks[side] else {
                continue;
            };
            let s = &self.cache[&key];
            if s.failed || s.ready_since.is_none_or(|t| self.now < t + HZ as u64 / 2) {
                continue;
            }
            let focus = self.focus(side);
            let near = || {
                spare_pages(
                    s.card.frames,
                    focus,
                    self.board.decks[side].marks,
                    self.aims[side].hints,
                )
            };
            for (&who, peer) in &mut self.participants {
                if !peer.person.connected {
                    continue;
                }
                if who == s.source
                    && peer.issued.len() < peer.window(true, self.now)
                    && s.pages.iter().any(Option::is_none)
                    && let Some(j) =
                        near().find(|&j| !s.loaded(j) && !peer.issued.contains(&(key, j)))
                {
                    peer.issued.insert((key, j), self.now);
                    peer.send(&Msg::Pull(key, j));
                }
                if peer.receiving.len() >= peer.window(true, self.now) || self.now < peer.next_spare
                {
                    continue;
                }
                let Some(has) = peer.has.get(&key) else {
                    continue;
                };
                if has.iter().all(|v| *v) {
                    continue;
                }
                if let Some(j) =
                    near().find(|&j| !has[j] && s.loaded(j) && !peer.receiving.contains(&(key, j)))
                    && let Some(port) = &peer.ports.bulk
                {
                    peer.receiving.insert((key, j), self.now);
                    peer.next_spare = self.now + period.max(FILL_INTERVAL);
                    let bytes = s.bytes(key, j);
                    peer.receiving.size((key, j), bytes.len());
                    let _ = port.bytes(Packet::page(key, bytes));
                    peer.transfer = Some((key, j, Instant::now()));
                }
            }
        }
    }
    pub(super) fn focus(&self, i: usize) -> usize {
        let d = self.board.decks[i];
        self.aims[i]
            .seek
            .map_or(if d.ready() { d.pos } else { d.marks.cue }, |(_, v)| v) as usize
    }
    pub(super) fn unavailable(&self, key: Key, at: usize) -> bool {
        let s = &self.cache[&key];
        s.failed
            || (!self.participants.contains_key(&s.source)
                && (s.spec.is_none() || s.range(at).any(|j| !s.loaded(j))))
    }
    pub(super) fn supplier_left(&mut self, who: Actor) {
        let mut failed = Vec::new();
        for (i, &key) in self.tracks.iter().enumerate() {
            let Some(key) = key else { continue };
            let s = &self.cache[&key];
            if s.source != who || s.failed {
                continue;
            }
            if !self.board.decks[i].ready() && self.unavailable(key, self.focus(i)) {
                failed.push(key);
            } else if let Some((actor, to)) = self.aims[i].seek
                && self.unavailable(key, to as usize)
            {
                self.aims[i].seek = None;
                self.notice(
                    actor,
                    "The supplier left before that beat arrived. Choose a buffered position.",
                )
            }
        }
        failed.sort_unstable();
        failed.dedup();
        for key in failed {
            self.fail(key, "The supplier left before the track arrived".into())
        }
    }
    fn loading(&self, i: usize) -> Option<Loading> {
        let key = self.tracks[i]?;
        let slot = self.cache.get(&key)?;
        let focus = self.focus(i);
        let waiting_on = self
            .participants
            .iter()
            .filter(|(a, p)| {
                p.active()
                    && p.person.access != Access::Listener
                    && (slot.spec.is_none()
                        || slot.range(focus).any(|j| {
                            !self.cached_by(**a, key, j) || (!slot.loaded(j) && **a == slot.source)
                        }))
            })
            .map(|(&a, _)| a)
            .collect();
        // Resolve the peer tables once per report. A long edit can
        // have thousands of pages, and this runs on the clock thread.
        let peers: Vec<_> = self
            .participants
            .iter()
            .filter(|(_, p)| p.active() && p.person.access != Access::Listener)
            .filter_map(|(&who, p)| {
                let bits = p.has.get(&key).map(Vec::as_slice);
                if who == slot.source && bits.is_some_and(|b| b.is_empty()) {
                    None
                } else {
                    Some(bits.unwrap_or_default())
                }
            })
            .collect();
        let joint =
            |j: usize| slot.loaded(j) && peers.iter().all(|bits| bits.get(j) == Some(&true));
        let (prepared, available_ranges) =
            coverage(slot.spec.as_ref().map_or(0, |s| s.frames), joint);
        let mut from = (focus / PAGE).min(slot.pages.len().saturating_sub(1));
        let mut end = from;
        if joint(from) {
            while from > 0 && joint(from - 1) {
                from -= 1
            }
            while end < slot.pages.len() && joint(end) {
                end += 1
            }
        }
        let incomplete = !self
            .participants
            .get(&slot.source)
            .is_some_and(|p| p.person.connected)
            && (slot.spec.is_none() || slot.pages.iter().any(Option::is_none));
        Some(Loading {
            pending_seek: self.aims[i].pending.map(|p| PendingPosition {
                who: p.who,
                at: p.at,
                automatic: self.now < p.until,
                ready: self.ready_at(key, p.at as usize),
            }),
            card: slot.card.clone(),
            loaded_by: self.loaded_by[i].clone(),
            cue_rev: Some(self.board.decks[i].rev),
            cue_source: self.cue_maps[i].0,
            deck_cues: self.cue_maps[i].1.clone(),
            focus,
            waiting: !self.board.decks[i].ready() || self.aims[i].seek.is_some(),
            waiting_on,
            incomplete,
            failed: slot.failed,
            prepared,
            available_ranges,
            pages: slot.pages.len(),
            source: slot.source,
            available: [from * PAGE, (end * PAGE).min(slot.card.frames)],
        })
    }
    pub(super) fn progress(&self) {
        let decks = std::array::from_fn(|i| self.loading(i));
        let transfers = self
            .participants
            .iter()
            .filter_map(|(&to, p)| {
                let (key, i, t) = p.transfer?;
                if t.elapsed() > Duration::from_millis(1300) {
                    return None;
                }
                let slot = self.cache.get(&key)?;
                Some(Transfer {
                    title: slot.card.title.clone(),
                    source: slot.source,
                    to,
                    from_frame: i * PAGE,
                    speculative: !self.pinned(key),
                })
            })
            .collect();
        let mut progress = Msg::Progress {
            decks: Box::new(decks),
            samples: self.room_pads(),
            transfers,
        };
        // Encode once per negotiated format, even with a large audience.
        let mut legacy = false;
        if let Ok(bytes) = socket::pack(&progress) {
            for p in self.participants.values().filter(|p| p.person.connected) {
                if p.person.build.network.minor >= PHRASE_MINOR {
                    p.ports.bytes(&bytes);
                } else {
                    legacy = true;
                }
            }
        }
        if legacy && let Msg::Progress { decks, .. } = &mut progress {
            for deck in decks.iter_mut().flatten() {
                deck.cue_rev = None;
                if let Some(points) = &mut deck.deck_cues {
                    points.downgrade();
                }
            }
            if let Ok(bytes) = socket::pack(&progress) {
                for p in self
                    .participants
                    .values()
                    .filter(|p| p.person.connected && p.person.build.network.minor < PHRASE_MINOR)
                {
                    p.ports.bytes(&bytes);
                }
            }
        }
    }
    fn apply_playing_seek(&mut self, i: usize, key: Key, p: PendingSeek) {
        let d = self.board.decks[i];
        if !d.playing
            || !self.live(p.who)
            || !d.ready()
            || d.holding
            || d.jog.moving()
            || (d.owner != Some(p.who) && !self.shared_control(p.who))
            || self.unavailable(key, p.at as usize)
        {
            self.aims[i].pending = None;
            self.load_changed = true;
            return;
        }
        if self.now >= p.until || !self.ready_at(key, p.at as usize) {
            return;
        }
        self.aims[i].pending = None;
        self.load_changed = true;
        let mut m = Change::new(i, Op::Seek, p.at).on(&d);
        m.input = p.input;
        // A seek can also shift a synced follower. Recheck the complete
        // resulting board, including every affected deck and active DJ.
        if let Err(e) = self
            .check_media(p.who, m)
            .and_then(|_| self.commit(p.who, m))
        {
            self.notice(p.who, e);
        }
    }
    fn apply_ready(&mut self) {
        for side in 0..DECKS {
            let Some(key) = self.tracks[side] else {
                continue;
            };
            if let Some(p) = self.aims[side].pending {
                self.apply_playing_seek(side, key, p);
            }
            let slot = &self.cache[&key];
            if slot.failed || slot.spec.is_none() {
                continue;
            }
            let frames = slot.card.frames;
            let d = self.board.decks[side];
            let target = self.focus(side);
            if self.aims[side].seek.is_some() && target >= frames {
                if let Some((a, _)) = self.aims[side].seek.take() {
                    self.notice(a, "Position outside the selected edit. Seek again")
                }
                self.load_changed = true;
                continue;
            }
            if (d.ready() && self.aims[side].seek.is_none()) || !self.ready_at(key, target) {
                continue;
            }
            if !d.ready() {
                if let Err(e) = self.commit(
                    Actor::System,
                    Change::new(side, Op::Ready, frames as f64).on(&d),
                ) {
                    self.fail(key, e.to_string());
                    continue;
                }
                self.cache.get_mut(&key).unwrap().ready_since = Some(self.now);
            }
            if let Some((who, at)) = self.aims[side].seek.take()
                && let Err(e) = self.commit(who, Change::new(side, Op::Seek, at).on(&d))
            {
                self.notice(who, e)
            }
            self.load_changed = true;
        }
    }
    // Mark only the pages needed to reconstruct the signal. An arriving
    // participant can hear the current playhead before an entire song arrives.
    pub(super) fn guard(&mut self) {
        for i in 0..DECKS {
            let d = self.board.decks[i];
            if !d.sounding() {
                continue;
            }
            let Some(key) = self.tracks[i] else { continue };
            let at = d.pos as usize;
            let frames = self.cache[&key].card.frames;
            let span = media::around(frames, at, 1, 1);
            let speed = self.board.speed(i);
            let distance = (speed.abs() * 960.).ceil() as usize;
            let end = at.saturating_add_signed(if speed < 0. {
                -(distance as isize)
            } else {
                distance as isize
            });
            let travel = media::around(frames, end, 1, 1);
            if span
                .clone()
                .chain(travel.clone())
                .any(|j| !self.all_have(key, j, false))
            {
                if let Some(owner) = d.owner {
                    let _ = self.commit(owner, Change::new(i, Op::Pause, 0.).on(&d));
                }
                self.broadcast(
                    &Msg::Notice(format!(
                        "Deck {} paused before unprepared audio. Press Play when buffered",
                        i + 1
                    )),
                    false,
                );
                self.trouble("paused deck", i + 1, Some(i), key, span.chain(travel));
                continue;
            }
            let s = self.cache.get_mut(&key).unwrap();
            for j in span.chain(travel) {
                s.used[j] = true
            }
        }
    }
    fn admit(&mut self) {
        let waiting: Vec<_> = self
            .participants
            .iter()
            .filter(|(_, p)| p.person.connected && !p.active())
            .map(|(&a, _)| a)
            .collect();
        for who in waiting {
            if self.samples.iter().any(|pad| {
                let s = &self.cache[&pad.key];
                !s.failed
                    && s.used
                        .iter()
                        .enumerate()
                        .any(|(j, u)| *u && !self.cached_by(who, pad.key, j))
            }) {
                continue;
            }
            // A guest that joins at "now" needs only the audio around each
            // playhead. Everyone else replays the set and needs all of it.
            let skip = self.participants[&who]
                .ports
                .control
                .as_ref()
                .is_some_and(|p| p.skip);
            if self.tracks.iter().enumerate().any(|(i, k)| {
                let Some(key) = k else { return false };
                let s = &self.cache[key];
                self.board.decks[i].ready()
                    && (!skip
                        && s.used
                            .iter()
                            .enumerate()
                            .any(|(j, u)| *u && !self.cached_by(who, *key, j))
                        || s.range(self.board.decks[i].pos as usize)
                            .any(|j| !self.cached_by(who, *key, j)))
            }) {
                continue;
            }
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
            let tail: Vec<_> = self.journal.range(from..).collect();
            let mut size = 0;
            for span in tail.chunks(48) {
                if let Ok(bytes) = socket::pack(&Msg::History(
                    span.iter().map(|m| m.instant_history()).collect(),
                )) {
                    size += bytes.len() as u64;
                    p.ports.bytes(&bytes);
                }
            }
            p.send(&Msg::CatchUp(self.now));
            crate::log(format!(
                "room: {who:?} admitted after {:.1} s with {} of {} moves, {}",
                (self.now - p.since) as f64 / HZ,
                tail.len(),
                self.journal.len(),
                health::size(size)
            ));
        }
    }
    pub(super) fn fail(&mut self, key: Key, why: String) {
        if let Some(s) = self.cache.get_mut(&key) {
            s.failed = true;
            self.notice(self.cache[&key].source, why);
            if self.tracks.contains(&Some(key)) {
                let edits = self
                    .tracks
                    .iter()
                    .enumerate()
                    .filter(|(_, k)| **k == Some(key))
                    .map(|(i, _)| {
                        let d = self.board.decks[i];
                        (i, d.id, d.rev)
                    })
                    .collect();
                self.broadcast(&Msg::Reject(edits), false);
                self.load_changed = true;
            }
        }
    }
}
