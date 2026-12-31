//! What the log says about each person's connection, and who had the audio a
//! deck waited for. People appear by role only: never a name, code or address.
use super::*;

const SECOND: u64 = RATE as u64;
const MINUTE: u64 = 60 * SECOND;
/// Look no further ahead than this for the audio a person holds.
const HORIZON: usize = 60 * RATE as usize / PAGE;
/// A page this old when a deck needs it is late, not merely on its way.
const LATE: u64 = SECOND;
/// Trouble this far apart counts twice. Closer together it is one stall.
const APART: u64 = 5 * SECOND;
/// After the clock stood still, every page looks old for a while.
const STALLED: u64 = 10 * SECOND;
/// The leader hears about a slow connection at most this often.
const QUIET: u64 = 5 * MINUTE;

fn secs(samples: u64) -> f64 {
    samples as f64 / HZ
}
pub(super) fn size(bytes: u64) -> String {
    if bytes < 1_000_000 {
        format!("{:.1} kB", bytes as f64 / 1e3)
    } else {
        format!("{:.1} MB", bytes as f64 / 1e6)
    }
}

/// Pages under way in one direction, from the request or send to the arrival.
#[derive(Default)]
pub(super) struct Flow {
    pages: HashMap<(Key, usize), (u64, usize)>,
    /// When the queue last became busy, how long it was busy before, and how
    /// often it became busy.
    since: u64,
    busy: u64,
    runs: u64,
    count: u64,
    bytes: u64,
    slowest: u64,
    /// For the whole session: pages and bytes.
    pub total: (u64, u64),
}
impl Flow {
    pub fn insert(&mut self, page: (Key, usize), now: u64) -> bool {
        if self.pages.contains_key(&page) {
            return false;
        }
        if self.pages.is_empty() {
            self.since = now;
            self.runs += 1;
        }
        self.pages.insert(page, (now, 0));
        true
    }
    pub fn size(&mut self, page: (Key, usize), bytes: usize) {
        if let Some(p) = self.pages.get_mut(&page) {
            p.1 = bytes;
        }
    }
    /// How long the page took, if it was expected.
    pub fn arrived(&mut self, page: (Key, usize), now: u64) -> Option<u64> {
        let (at, bytes) = self.pages.remove(&page)?;
        if self.pages.is_empty() {
            self.busy += now - self.since;
        }
        self.count += 1;
        self.bytes += bytes as u64;
        self.slowest = self.slowest.max(now - at);
        self.total.0 += 1;
        self.total.1 += bytes as u64;
        Some(now - at)
    }
    pub fn retain(&mut self, now: u64, keep: impl Fn(Key) -> bool) {
        let busy = !self.pages.is_empty();
        self.pages.retain(|(key, _), _| keep(*key));
        if busy && self.pages.is_empty() {
            self.busy += now - self.since;
        }
    }
    pub fn len(&self) -> usize {
        self.pages.len()
    }
    pub fn contains(&self, page: &(Key, usize)) -> bool {
        self.pages.contains_key(page)
    }
    pub fn iter(&self) -> impl Iterator<Item = &(Key, usize)> {
        self.pages.keys()
    }
    #[cfg(test)]
    pub fn drain(&mut self) -> impl Iterator<Item = (Key, usize)> {
        std::mem::take(&mut self.pages).into_keys()
    }
    fn oldest(&self, now: u64) -> Option<u64> {
        self.pages.values().map(|(at, _)| now - at).max()
    }
    pub fn restart(&mut self, now: u64) {
        self.since = now;
        (self.busy, self.runs) = (0, 0);
        (self.count, self.bytes, self.slowest) = (0, 0, 0);
    }
    /// Speed counts only the time when pages were queued: not the round trip
    /// before the first page of a run, which says nothing about the speed.
    pub fn text(&self, now: u64, trip: u64) -> String {
        let busy = self.busy
            + if self.pages.is_empty() {
                0
            } else {
                now - self.since
            };
        if busy == 0 && self.count == 0 {
            return "none".into();
        }
        let queued = busy.saturating_sub(self.runs * trip);
        let speed = if queued < SECOND / 2 {
            ", too little queued to tell the speed".into()
        } else {
            format!(
                " at {:.0} kB/s over {:.1} s queued",
                self.bytes as f64 / 1e3 / secs(queued),
                secs(queued)
            )
        };
        let mut text = format!(
            "{} pages, {}{speed}, slowest {:.2} s",
            self.count,
            size(self.bytes),
            secs(self.slowest)
        );
        if let Some(age) = self.oldest(now) {
            text += &format!(", {} waiting up to {:.1} s", self.len(), secs(age));
        }
        text
    }
}

#[derive(Default)]
pub(super) struct Health {
    minute: u64,
    /// Decks without the audio they need: since when, and the next line.
    waits: [Option<(Key, u64, u64)>; DECKS],
    /// Until when a gap in this deck belongs to the one already reported.
    gaps: [u64; DECKS],
    /// When this may be logged again, and how many were left out.
    held: HashMap<(&'static str, usize), (u64, u32)>,
    /// One slow person, or None for several at once: last time and count.
    slow: HashMap<Option<Actor>, (u64, u32)>,
    told: Option<u64>,
    stalled: Option<u64>,
    /// Shown a little later, or the notice about the deck would replace it.
    tell: Option<(u64, String)>,
}
struct Blame {
    text: String,
    /// The people whose connection holds a page that should have arrived.
    late: Vec<Actor>,
}

#[derive(Default)]
struct Missing {
    asked: bool,
    receivers: HashSet<Actor>,
    fresh: Option<(usize, u64, u64)>,
    text: Vec<String>,
    late: Vec<Actor>,
}

impl Missing {
    fn stuck(&mut self, key: Key, now: u64, role: &str, who: Actor, page: usize, flow: &Flow) {
        let Self { text, late, .. } = self;
        text.push(match flow.pages.get(&(key, page)) {
            Some((at, _)) => format!(
                "page {page} is stuck {} the {role} {who:?} for {:.1} s, {} waiting",
                if role == "supplier" {
                    "at"
                } else {
                    "on the way to"
                },
                secs(now - at),
                flow.len()
            ),
            None => format!(
                "page {page} has not been {} the {role} {who:?} yet, {} waiting",
                if role == "supplier" {
                    "requested from"
                } else {
                    "sent to"
                },
                flow.len()
            ),
        });
        if flow.oldest(now).is_some_and(|age| age >= LATE) && !late.contains(&who) {
            late.push(who);
        }
    }
}
impl Clock {
    /// Advance in real time. A jump means this computer or program froze.
    pub(super) fn tick(&mut self, at: u64) -> Result<()> {
        if at > self.now + SECOND / 2 {
            crate::log(format!(
                "room: the clock itself stood still for {:.1} s",
                secs(at - self.now)
            ));
            self.health.stalled = Some(at);
        }
        self.advance(at)
    }
    /// Seconds of audio from the playhead on, in the direction of travel.
    fn ahead(&self, side: usize, has: impl Fn(usize) -> bool) -> f64 {
        let d = &self.board.decks[side];
        let Some(key) = self.tracks[side] else {
            return 0.;
        };
        let (frames, first) = (self.cache[&key].card.frames, d.pos as usize / PAGE);
        if d.jog.reverse {
            let n = (0..=first).rev().take(HORIZON).take_while(|&j| has(j));
            n.last().map_or(0., |j| (d.pos - (j * PAGE) as f64) / HZ)
        } else {
            let n = (first..frames.div_ceil(PAGE)).take(HORIZON);
            let last = n.take_while(|&j| has(j)).last();
            last.map_or(0., |j| (((j + 1) * PAGE).min(frames) as f64 - d.pos) / HZ)
        }
    }
    /// The playing decks, and the one that just stopped.
    fn playing(&self, stopped: Option<usize>) -> impl Iterator<Item = (usize, Key)> {
        (0..DECKS)
            .filter(move |&i| self.board.decks[i].sounding() || stopped == Some(i))
            .filter_map(|i| Some((i, self.tracks[i]?)))
    }
    pub(super) fn person(&self, who: Actor, stopped: Option<usize>) -> String {
        let p = &self.participants[&who];
        let mut text = format!("room: {who:?} {:?}", p.person.access);
        match p.rtt_usual {
            Some(usual) => {
                text += &format!(", round trip {} ms (usual {usual})", p.person.rtt_ms);
                let quiet = self.now.saturating_sub(p.rtt_seen);
                if quiet > SECOND + PING {
                    text += &format!(", no answer for {:.1} s", secs(quiet));
                }
            }
            None => text += ", round trip unknown",
        }
        for (i, key) in self.playing(stopped) {
            let held = self.ahead(i, |j| self.cached_by(who, key, j));
            text += &format!(", holds {held:.1} s of deck {}", i + 1);
        }
        let trip = u64::from(p.rtt_usual.unwrap_or(0)) * SECOND / 1000;
        text + &format!(
            " | to them: {} | from them: {}",
            p.receiving.text(self.now, trip),
            p.issued.text(self.now, trip)
        )
    }
    fn people(&self, stopped: Option<usize>) {
        for (i, key) in self.playing(stopped) {
            let s = &self.cache[&key];
            crate::log(format!(
                "room: deck {} comes from {:?}, the clock holds {:.1} s",
                i + 1,
                s.source,
                self.ahead(i, |j| s.loaded(j))
            ));
        }
        for (&who, p) in &self.participants {
            if p.person.connected {
                crate::log(self.person(who, stopped));
            }
        }
    }
    /// Who has the pages that are missing here: their supplier, who has not
    /// sent them to the clock, or a receiver, who has not confirmed them. A
    /// page on its way to a receiver can be held up at either end.
    fn blame(&self, key: Key, pages: impl IntoIterator<Item = usize>) -> Blame {
        let s = &self.cache[&key];
        let mut missing = Missing::default();
        let supplier = self.participants.get(&s.source);
        let supplier = supplier.filter(|p| p.person.connected);
        if s.spec.is_some() {
            for j in pages {
                if self.all_have(key, j, false) {
                    continue;
                }
                if !s.loaded(j) {
                    if let Some(p) = supplier
                        && !missing.asked
                    {
                        missing.stuck(key, self.now, "supplier", s.source, j, &p.issued);
                    }
                    missing.asked = true;
                    continue;
                }
                self.check_receivers(key, j, &mut missing);
            }
        }
        self.describe_delay(key, supplier.is_some(), missing)
    }

    fn check_receivers(&self, key: Key, j: usize, missing: &mut Missing) {
        for (&who, p) in &self.participants {
            if p.active()
                && p.person.access != Access::Listener
                && !self.cached_by(who, key, j)
                && missing.receivers.insert(who)
            {
                missing.stuck(key, self.now, "receiver", who, j, &p.receiving);
                missing.fresh = missing.fresh.or(self.cache[&key]
                    .came
                    .get(&j)
                    .map(|&(at, took)| (j, at, took)));
            }
        }
    }

    fn describe_delay(&self, key: Key, online: bool, missing: Missing) -> Blame {
        let s = &self.cache[&key];
        let Missing {
            asked,
            fresh,
            mut text,
            mut late,
            ..
        } = missing;
        // A receiver can't have confirmed what the clock only just got.
        if let Some((page, at, took)) = fresh
            && self.now < at + LATE
        {
            text.push(format!(
                "page {page} reached the clock only {:.1} s ago, after {:.1} s at the supplier {:?}",
                secs(self.now - at),
                secs(took),
                s.source
            ));
            // A playing deck asks for a page little over a second ahead.
            if took >= LATE / 2 && online && !late.contains(&s.source) {
                late.push(s.source);
            }
        }
        if !online && (asked || s.spec.is_none()) {
            text.push(format!("the supplier {:?} is not connected", s.source));
        } else if s.spec.is_none() {
            text.push(format!(
                "the supplier {:?} is still preparing the track",
                s.source
            ));
        }
        if text.is_empty() {
            text.push("no audio is missing now".into());
        }
        if self.health.stalled.is_some_and(|t| self.now < t + STALLED) {
            text.push("the clock itself stood still just before".into());
            late.clear();
        }
        Blame {
            text: text.join("; "),
            late,
        }
    }
    /// A deck was paused, or a press refused, for missing audio. A held
    /// control can be refused at every move: one report a second says it all.
    pub(super) fn trouble(
        &mut self,
        what: &'static str,
        number: usize,
        deck: Option<usize>,
        key: Key,
        pages: impl IntoIterator<Item = usize>,
    ) {
        let held = self.health.held.entry((what, number)).or_default();
        if self.now < held.0 {
            held.1 += 1;
            return;
        }
        let more = std::mem::replace(held, (self.now + SECOND, 0)).1;
        let blame = self.blame(key, pages);
        crate::log(format!(
            "room: {what} {number}: {}{}",
            blame.text,
            if more > 0 {
                format!(" ({more} more since the last report)")
            } else {
                String::new()
            }
        ));
        self.people(deck);
        self.slow(&blame.late);
    }
    /// A playing deck went on without these DJs, who lack its next page. They
    /// are told once, not at every tick or late page.
    pub(super) fn gap(
        &mut self,
        side: usize,
        key: Key,
        pages: impl Iterator<Item = usize> + Clone,
    ) {
        let known = self.now < self.health.gaps[side];
        self.health.gaps[side] = self.now + 5 * SECOND;
        if known {
            return;
        }
        for (&who, p) in &self.participants {
            if p.active()
                && p.person.access != Access::Listener
                && pages.clone().any(|j| !self.cached_by(who, key, j))
            {
                p.send(&Msg::Notice(media::late(side)));
            }
        }
        self.trouble("gap in deck", side + 1, Some(side), key, pages);
    }
    /// Follow waiting decks, log everyone once a minute, tell the leader.
    pub(super) fn watch(&mut self) {
        for side in 0..DECKS {
            let d = &self.board.decks[side];
            let w = self.waiting(side).filter(|w| self.now < w.until);
            let at = match w.and_then(|w| w.on(side)) {
                Some(to) => Some(to.pos as usize),
                None => (!d.ready()).then(|| self.focus(side)),
            };
            let wait = self.tracks[side]
                .zip(at)
                .filter(|&(key, at)| !self.cache[&key].failed && !self.ready_at(key, at));
            let old = self.health.waits[side].filter(|w| wait.is_some_and(|(key, _)| key == w.0));
            if let (None, Some((_, since, _))) = (old, self.health.waits[side])
                && self.now >= since + SECOND
            {
                crate::log(format!(
                    "room: deck {} stopped waiting after {:.1} s",
                    side + 1,
                    secs(self.now - since)
                ));
            }
            self.health.waits[side] = wait.map(|(key, at)| {
                let (_, since, mut next) = old.unwrap_or((key, self.now, self.now + SECOND));
                if self.now >= next {
                    // After 1, 2, 4, 8… seconds: a wait can last all night.
                    next = self.now + (self.now - since);
                    let range = self.cache[&key].range(at);
                    let blame = self.blame(key, range);
                    crate::log(format!(
                        "room: deck {} has waited {:.1} s: {}",
                        side + 1,
                        secs(self.now - since),
                        blame.text
                    ));
                    if self.now >= since + APART {
                        self.slow(&blame.late);
                    }
                }
                (key, since, next)
            });
        }
        if self.now >= self.health.minute + MINUTE {
            self.health.minute = self.now;
            self.people(None);
            for p in self.participants.values_mut() {
                p.receiving.restart(self.now);
                p.issued.restart(self.now);
            }
        }
        if let Some((_, text)) = self.health.tell.take_if(|t| self.now >= t.0)
            && let Some(who) = self.in_charge()
        {
            self.participants[&who].send(&Msg::Update(text));
        }
    }
    /// Who hears about a slow connection: the leader, or else the owner.
    fn in_charge(&self) -> Option<Actor> {
        let owner = |(_, p): &(&Actor, &Peer)| p.person.access == Access::Owner;
        let leader = self.turn.timing.leader;
        leader
            .filter(|who| self.participants.contains_key(who))
            .or_else(|| self.participants.iter().find(owner).map(|(&who, _)| who))
    }
    /// Tell the leader once a connection has held up the room twice. A join
    /// fills every link for a while, so nothing counts during or just after.
    fn slow(&mut self, late: &[Actor]) {
        let settled = |who: &Actor| self.now >= self.participants[who].live_at + 30 * SECOND;
        let people = self.participants.values();
        if late.is_empty()
            || !late.iter().all(settled)
            || people.map(|p| &p.person).any(|p| p.connected && !p.live)
        {
            return;
        }
        let who = match late {
            [who] => Some(*who),
            _ => None,
        };
        let (last, count) = self.health.slow.entry(who).or_default();
        if *count > 0 && self.now < *last + APART {
            return;
        }
        if self.now > *last + 3 * MINUTE {
            *count = 0;
        }
        (*last, *count) = (self.now, *count + 1);
        if *count < 2 || self.health.told.is_some_and(|t| self.now < t + QUIET) {
            return;
        }
        self.health.told = Some(self.now);
        // The leader's computer runs the clock: its own link carries every
        // page too, so the message never says whose end is slow.
        let here = self.turn.timing.leader.is_some();
        let text = match who {
            Some(who) if self.in_charge() == Some(who) => format!(
                "Your {} can’t keep up with the room. Decks may pause.",
                if here { "computer" } else { "connection" }
            ),
            Some(who) => format!(
                "The connection between {} and {} can’t keep up. Decks may pause.",
                if here { "you" } else { "the room" },
                self.name(who)
            ),
            None => "Several connections can’t keep up with the room. Decks may pause.".into(),
        };
        crate::log(match who {
            Some(who) => format!("room: told the leader that the link to {who:?} can't keep up"),
            None => "room: told the leader that several links can't keep up".into(),
        });
        self.health.tell = Some((self.now + 2 * SECOND, text));
    }
}
