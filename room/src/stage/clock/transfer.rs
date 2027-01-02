//! Audio storage is owned by a live selection or a small speculative cue
//! window. A client can only supply pages for an edit it explicitly chose.
use super::*;
mod admission;
mod delivery;
mod handoff;
mod priority;
mod regions;
mod waveform;
use handoff::Page;
pub(super) use regions::Regions;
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
    /// Room frame when the playing guard last needed each page. A seek or
    /// loop can put the preroll far from the current playhead.
    last_played: Vec<u64>,
    pub failed: bool,
    pub opened: u64,
    pub ready_since: Option<u64>,
    pub selected: bool,
    /// A second supplier took over halfway. No one decode is sure to match
    /// every page.
    mixed: bool,
    /// The supplier is itself fetching the audio from a linked computer.
    /// Its own deck needs the same protection against a gap as every guest.
    streaming: bool,
    /// Parts of the supplier's waveform, and whether it has none to send.
    wave: HashMap<usize, (Bytes, Id)>,
    no_wave: bool,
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
            last_played: vec![],
            failed: false,
            opened,
            ready_since: None,
            selected,
            mixed: false,
            streaming: false,
            wave: HashMap::new(),
            no_wave: false,
        }
    }
    pub(super) fn loaded(&self, i: usize) -> bool {
        self.pages.get(i).is_some_and(Option::is_some)
    }
    pub(super) fn range(&self, at: usize) -> std::ops::Range<usize> {
        landing_pages(self.card.frames, at)
    }
    fn recent(&self, page: usize, now: u64) -> bool {
        // Keep one extra page across the boundary between guard ticks.
        now.saturating_sub(self.last_played[page]) <= rejoin::SETTLE + PAGE as u64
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

// Spend spare credits on complete model inputs after protecting playback.
// Partial windows cannot produce stems. The final sweep covers every page.
fn spare_pages(
    frames: usize,
    focus: usize,
    marks: Marks,
    hints: predict::Hints,
    regions: Regions,
) -> impl Iterator<Item = usize> {
    let windows = std::iter::once(focus)
        .chain(predict::landmarks(marks, frames, hints))
        .filter_map(move |at| detail::source_window(frames, at / detail::CHUNK))
        .flat_map(|r| r.start / PAGE..r.end.div_ceil(PAGE));
    media::near(frames, focus, 16, false)
        .chain(windows)
        .chain(regions.pages())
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
/// How long the rest of a track waits for a DJ who compares a file of their
/// own. After that it comes over the wire until the answer is there.
pub(super) const CHECK: u64 = 15 * RATE as u64;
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
                p.waves.remove(&key);
                p.backfill.retain(|(k, _)| *k != key);
                p.checking.remove(&key);
                p.issued.retain(self.now, |k| k != key);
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
        let first = self.journal.front().map_or(0, |m| m.event.at);
        mic::prune(&mut self.air.spoken, first);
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
            // A warm public preview must never supply the label of a private
            // selection. A later, deliberate public load has its own label too.
            .find(|(_, s)| s.card.id == card.id && s.card.masked == card.masked && !s.failed)
        {
            if selected {
                for peer in self.participants.values_mut() {
                    peer.clear_hint(key);
                }
                s.selected = true;
                s.ready_since = None;
                if !self.participants.contains_key(&s.source) && s.resume_from(who) {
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
            // A replacement supplier will report what it has.
            self.participants[&who].send(&Msg::Prepare(known.clone()));
            return Ok(());
        }
        s.card.frames = spec.frames;
        s.pages = vec![None; spec.frames.div_ceil(PAGE)];
        s.used = vec![false; s.pages.len()];
        s.last_played = vec![0; s.pages.len()];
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
        let asked = self.participants[&who].issued.contains(&(key, page));
        ensure!(
            slot.source == who || asked,
            "Only the track supplier can send this block"
        );
        let spec = slot.spec.as_ref().context("No track description")?;
        if media::is_wave(&bytes) {
            let (part, wave) = media::wave(&bytes, spec)?;
            let p = self.participants.get_mut(&who).unwrap();
            p.issued.size((key, page), bytes.len());
            p.issued.arrived((key, page), self.now);
            if wave.is_empty() {
                slot.no_wave = true;
            } else {
                slot.wave.entry(part).or_insert((bytes, digest));
            }
            self.dirty = true;
            return Ok(());
        }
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
        // An upload can beat the first Have on the other socket. Keep that
        // page on the supplier's side too, without sending it back.
        if who == slot.source {
            let has = p
                .has
                .entry(key)
                .or_insert_with(|| vec![false; slot.pages.len()]);
            if let Some(bit) = has.get_mut(page) {
                *bit = true;
            }
        }
        slot.pages[page] = Some(Page::Packed(bytes, digest));
        slot.came.insert(page, (self.now, took));
        self.dirty = true;
        Ok(())
    }
    pub(super) fn ack(&mut self, who: Actor, key: Key, page: usize, digest: Id) -> Result<()> {
        let Some(slot) = self.cache.get_mut(&key) else {
            return Ok(());
        };
        ensure!(slot.spec.is_some(), "No track description");
        let p = self.participants.get_mut(&who).unwrap();
        if page == usize::MAX - 1 && digest == slot.card.id {
            if who == slot.source {
                slot.streaming = true;
            }
            p.has
                .entry(key)
                .or_insert_with(|| vec![false; slot.pages.len()]);
            return Ok(());
        }
        if page == usize::MAX && who == slot.source && digest == slot.card.id {
            slot.streaming = false;
            p.has.insert(key, vec![]);
            p.receiving.retain(self.now, |k| k != key);
            self.dirty = true;
            return Ok(());
        }
        if p.receiving.arrived((key, page), self.now).is_none() {
            return Ok(());
        }
        if let Some(part) = page.checked_sub(media::WAVE) {
            ensure!(
                slot.wave.get(&part).is_some_and(|(_, d)| *d == digest),
                "Received waveform hash mismatch"
            );
            *p.waves.entry(key).or_default() |= 1 << part;
            self.dirty = true;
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
                if to != who && p.person.connected {
                    p.send(&Msg::Decoded(key, audio));
                }
            }
            return;
        }
        let p = self.participants.get_mut(&who).unwrap();
        p.checking.remove(&key);
        if spec.audio != Some(audio) {
            return;
        }
        let n = slot.pages.len();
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
    /// Who can send the clock a page: the DJ who loaded the track or, once
    /// they are gone, any other with all of it. A DJ who loads it again after
    /// that has only some pages until their file is ready.
    fn supplier(&self, key: Key) -> Option<Actor> {
        let slot = &self.cache[&key];
        if slot.failed {
            return None;
        }
        let source = slot.source;
        let sends = |&a: &Actor| {
            self.participants.get(&a).is_some_and(|p| {
                let whole = |pages: &Vec<bool>| pages.iter().all(|v| *v);
                p.person.connected
                    && p.person.access != Access::Listener
                    && ((a == source && slot.streaming)
                        || p.has.get(&key).map_or(a == source, whole))
            })
        };
        let mut all = std::iter::once(&source).chain(self.participants.keys());
        all.find(|a| sends(a)).copied()
    }
    /// Pulls held on one linked computer must not block another deck when
    /// that link goes down. Keep the usual shared window for direct uploads
    /// and at most one extra window per linked track on the decks.
    fn outstanding(&self, who: Actor, key: Key) -> usize {
        self.participants[&who]
            .issued
            .iter()
            .filter(|(k, _)| {
                *k == key
                    || !self
                        .cache
                        .get(k)
                        .is_some_and(|s| s.streaming && s.source == who)
            })
            .count()
    }
    /// Pages to fetch from the supplier: all of them while they are alone, for
    /// whoever joins, else those another DJ still needs. What a DJ who checks
    /// their own copy needs only later does not count.
    fn missed(&self, key: Key, spare: bool) -> impl Fn(usize) -> bool + use<'_> {
        let slot = &self.cache[&key];
        move |i| {
            // While the file comes, only pull what is needed now. Fetching
            // a whole second copy as pages would crowd out the file.
            if slot.streaming {
                return !spare || slot.used[i];
            }
            // Check the common one-page request without building a list of
            // every guest's page map for each missing page.
            let mut alone = true;
            for (&who, peer) in &self.participants {
                if who == slot.source || !peer.person.connected {
                    continue;
                }
                alone = false;
                if !(spare && peer.checking(key, self.now)) && !peer.has(key, i) {
                    return true;
                }
            }
            alone
        }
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
    pub(super) fn all_have(&self, key: Key, i: usize, listeners: bool) -> bool {
        self.participants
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
    pub(super) fn unavailable(&self, key: Key, at: usize) -> bool {
        let s = &self.cache[&key];
        s.failed
            || (!self.participants.contains_key(&s.source)
                && self.supplier(key).is_none()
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
        let waits = self.waiting(i);
        let waiting_on = self
            .participants
            .iter()
            .filter(|(a, p)| {
                p.active()
                    && p.person.access != Access::Listener
                    && (slot.spec.is_none()
                        || slot.range(focus).any(|j| !self.cached_by(**a, key, j)))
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
        let joint = |j: usize| peers.iter().all(|bits| bits.get(j) == Some(&true));
        let (prepared, available_ranges) =
            media::coverage(slot.spec.as_ref().map_or(0, |s| s.frames), joint);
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
        let incomplete = self.supplier(key).is_none()
            && (slot.spec.is_none() || slot.pages.iter().any(Option::is_none));
        Some(Loading {
            pending_seek: waits.and_then(|w| {
                let at = w.on(i)?.pos;
                Some(PendingPosition {
                    who: w.who,
                    at,
                    automatic: self.now < w.until,
                    ready: self.ready_at(key, at as usize),
                })
            }),
            card: slot.card.clone(),
            loaded_by: self.loaded_by[i].clone(),
            cue_rev: Some(self.board.decks[i].rev),
            cue_source: self.cue_maps[i].0,
            deck_cues: self.cue_maps[i].1.clone(),
            focus,
            waiting: !self.board.decks[i].ready()
                || !self.board.decks[i].playing && waits.is_some_and(|w| self.now < w.until),
            waiting_on,
            studio_waiting: self.studio_waiting[i].clone(),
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
        let progress = Msg::Progress {
            decks: Box::new(decks),
            samples: self.room_pads(),
            transfers,
        };
        // Encode once, even with a large audience.
        if let Ok(bytes) = socket::pack(&progress) {
            for p in self.participants.values().filter(|p| p.person.connected) {
                p.ports.bytes(&bytes);
            }
        }
    }
    fn apply_ready(&mut self) {
        for side in 0..DECKS {
            let Some(key) = self.tracks[side] else {
                continue;
            };
            let slot = &self.cache[&key];
            if slot.failed || slot.spec.is_none() {
                continue;
            }
            let frames = slot.card.frames;
            let d = self.board.decks[side];
            let target = self.focus(side);
            if d.ready() || !self.ready_at(key, target) {
                continue;
            }
            let mut ready = Change::new(side, Op::Ready, frames as f64).on(&d);
            ready.marks = d.first_grid(slot.spec.as_ref().and_then(|s| s.grid));
            ready.match_gain = slot.spec.as_ref().and_then(|s| s.match_gain);
            if let Err(e) = self.commit(Actor::System, ready) {
                self.fail(key, e.to_string());
                continue;
            }
            self.cache.get_mut(&key).unwrap().ready_since = Some(self.now);
            self.load_changed = true;
        }
        self.press_early();
        for (who, e) in self.land() {
            self.notice(who, e)
        }
    }
    // Mark only the pages needed to reconstruct the signal. An arriving
    // participant can hear the current playhead before an entire song arrives.
    // A deck stops only before audio that has not reached the clock. A DJ who
    // is late with a page the clock has hears a gap, and the music goes on.
    pub(super) fn guard(&mut self) {
        for i in 0..DECKS {
            let d = self.board.decks[i];
            if !d.sounding() {
                continue;
            }
            let Some(key) = self.tracks[i] else { continue };
            let at = d.pos as usize;
            let frames = self.cache[&key].card.frames;
            let span = media::next(frames, at, self.board.speed(i));
            let mut missing = span.clone().filter(|&j| !self.all_have(key, j, false));
            let late = missing.clone().next().is_some();
            if missing.any(|j| !self.cache[&key].loaded(j)) {
                if let Some(owner) = d.owner {
                    let _ = self.commit(owner, Change::new(i, Op::Pause, 0.).on(&d));
                }
                self.broadcast(&Msg::Notice(media::paused(i)), false);
                self.trouble("paused deck", i + 1, Some(i), key, span);
                continue;
            }
            if late {
                self.gap(i, key, span.clone());
            }
            let s = self.cache.get_mut(&key).unwrap();
            for j in span {
                s.used[j] = true;
                s.last_played[j] = self.now;
            }
        }
    }
    pub(super) fn fail(&mut self, key: Key, why: String) {
        if let Some(s) = self.cache.get_mut(&key) {
            s.failed = true;
            for p in self.participants.values_mut() {
                p.issued.retain(self.now, |k| k != key);
            }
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

impl Peer {
    fn clear_hint(&mut self, key: Key) {
        for hint in &mut self.hints {
            if *hint == Some(key) {
                *hint = None;
            }
        }
    }
}

impl Slot {
    // Reuse cached pages when the previous supplier is gone. The rest
    // must come from the DJ loading the track now.
    fn resume_from(&mut self, who: Actor) -> bool {
        if self.spec.is_some() && self.pages.iter().all(Option::is_some) {
            return false;
        }
        self.source = who;
        self.streaming = false;
        if let Some(spec) = &mut self.spec {
            spec.audio = None;
            self.mixed = true;
        }
        true
    }
}
