//! The audience mic. Who has it is a move on the board. What they say is
//! ordered here with the moves, so nobody mixes a frame before they know what
//! the mic says in it. A gap is silence for all, and the music comes back up.
use super::*;

/// How long a piece waits here for the ones behind it: 40 ms of jitter.
const MARGIN: u64 = 1920;
/// Voice that is late again after this long, but within ten seconds, comes
/// over a slower or restless path, not after one stall. It gets a new delay.
const LATE: u64 = 4800;
const AGAIN: u64 = 10 * RATE as u64;
/// The mic closes after two seconds without a sound from its DJ.
const QUIET: u64 = 2 * RATE as u64;
/// Five minutes of voice for those who join later. With more of it since the
/// oldest loaded track, Auto gain can differ a little for them.
const KEEP: usize = 5 * 60 * RATE as usize / SPOKEN;

pub(in crate::stage) fn keep(spoken: &mut VecDeque<Spoken>, s: Spoken) {
    if spoken.len() == KEEP {
        spoken.pop_front();
    }
    spoken.push_back(s);
}
/// Nobody mixes anything from before `first` again.
pub(in crate::stage) fn prune(spoken: &mut VecDeque<Spoken>, first: u64) {
    while spoken.front().is_some_and(|s| s.end() <= first) {
        spoken.pop_front();
    }
}

#[derive(Default)]
pub(super) struct Air {
    pub spoken: VecDeque<Spoken>,
    /// From the speaker's mix, which is behind the room, to when it is heard.
    delay: Option<u64>,
    end: u64,
    late: Option<u64>,
    heard: u64,
}
impl Air {
    pub fn open(&mut self, now: u64) {
        self.delay = None;
        self.late = None;
        self.heard = now;
    }
}
impl Clock {
    pub(super) fn speak(&mut self, who: Actor, mut s: Spoken) {
        // What was on its way when the mic closed.
        if self.board.mic.is_none_or(|m| m.who != who) || s.at > self.now {
            return;
        }
        let (now, air) = (self.now, &mut self.air);
        air.heard = now;
        let fresh = now + MARGIN - s.at;
        let delay = *air.delay.get_or_insert(fresh);
        if s.at + delay < now.max(air.end) {
            let first = air.late.filter(|t| now - t < AGAIN).unwrap_or(now);
            air.late = Some(first);
            if now - first < LATE {
                return;
            }
            air.late = None;
            air.delay = Some(fresh.max(delay));
        }
        s.at += air.delay.unwrap_or_default();
        if s.at < air.end {
            return;
        }
        air.end = s.end();
        keep(&mut air.spoken, s.clone());
        self.broadcast(&Msg::Voice(s), true);
    }
    pub(super) fn leave_mic(&mut self, who: Actor) {
        if self.board.mic.is_some_and(|m| m.who == who) {
            let _ = self.commit(Actor::System, Change::new(0, Op::Mic, 0.));
        }
    }
    pub(super) fn quiet_mic(&mut self) {
        if let Some(mic) = self.board.mic
            && self.now >= self.air.heard + QUIET
        {
            self.leave_mic(mic.who);
            self.about(mic.who, "No sound from {}. The audience mic is off");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const DJ: Actor = Actor::Dj(1);
    const OTHER: Actor = Actor::Dj(2);

    struct Lab {
        c: Clock,
        sent: Arc<socket::Outbox>,
        coder: Coder,
    }
    fn lab() -> Lab {
        let mut c = Clock::new();
        c.now = 480_000;
        let (port, sent) = Port::queued(false, Build::default(), 0).unwrap();
        for who in [DJ, OTHER] {
            let person = Person {
                role: who,
                live: true,
                connected: true,
                access: Access::Member,
                ..Default::default()
            };
            c.participants.insert(
                who,
                Peer {
                    person,
                    ..Default::default()
                },
            );
        }
        c.settings.open_control = true;
        c.participants.get_mut(&OTHER).unwrap().ports.control = Some(port);
        Lab {
            c,
            sent,
            coder: Coder::default(),
        }
    }
    impl Lab {
        fn mic(&mut self, who: Actor, ticket: u64, value: f64) -> Result<()> {
            let m = Box::new(Change::new(0, Op::Mic, value));
            self.c.command(
                who,
                Msg::Action {
                    ticket,
                    m,
                    card: None,
                },
            )
        }
        fn say(&mut self, who: Actor, at: u64) {
            let s = Spoken::new(at, &[900; SPOKEN], &mut self.coder);
            self.c.command(who, Msg::Voice(s)).unwrap();
        }
        fn heard(&self) -> Vec<u64> {
            let at = |b: Bytes| match serde_json::from_slice(&b).unwrap() {
                Msg::Voice(s) => Some(s.at),
                _ => None,
            };
            self.sent.try_iter().filter_map(at).collect()
        }
    }

    #[test]
    fn a_page_fetches_the_voice_before_its_preroll_in_small_steps() -> Result<()> {
        let mut l = lab();
        let piece = SPOKEN as u64;
        for n in 0..70 {
            let s = Spoken::new(n * piece, &[900; SPOKEN], &mut l.coder);
            keep(&mut l.c.air.spoken, s);
        }
        let mut ask = |from| -> Result<Vec<u64>> {
            l.c.command(
                OTHER,
                Msg::PastVoice {
                    from,
                    until: 60 * piece,
                },
            )?;
            let bytes = l.sent.try_iter().next().context("no reply")?;
            let Msg::Spoken(part) = serde_json::from_slice(&bytes)? else {
                bail!("expected voice");
            };
            Ok(part.into_iter().map(|s| s.at).collect())
        };
        let first = ask(2 * piece + 1)?;
        assert_eq!(first.first(), Some(&(2 * piece)));
        assert!(first.len() <= 48);
        let rest = ask(first.last().unwrap() + piece)?;
        let want: Vec<_> = (2..60).map(|n| n * piece).collect();
        assert_eq!([first, rest].concat(), want);
        assert!(ask(60 * piece)?.is_empty());
        Ok(())
    }

    #[test]
    fn voice_keeps_its_place_through_jitter_a_stall_and_a_slower_path() -> Result<()> {
        let mut l = lab();
        l.say(DJ, 470_000);
        assert!(l.heard().is_empty(), "not on air");
        l.mic(DJ, 1, 2.)?;
        assert!(l.mic(OTHER, 1, 1.).is_err(), "one mic for the room");
        l.say(OTHER, 470_000);
        assert!(l.heard().is_empty());
        // Its mix is 10 000 frames behind the room. Every piece arrives when
        // it is spoken, some of them up to 38 ms later.
        let (start, piece) = (l.c.now, SPOKEN as u64);
        for i in 0..20 {
            l.c.now = start + i * piece + (i % 3) * 900;
            l.say(DJ, start - 10_000 + i * piece);
        }
        let first = start + MARGIN;
        let on_time = |n: std::ops::Range<u64>| n.map(|i| first + i * piece).collect::<Vec<_>>();
        assert_eq!(l.heard(), on_time(0..20));
        // The link stands still for 200 ms. What is late by then is lost, and
        // the rest is no later than before.
        l.c.now = start + 30 * piece;
        (20..40).for_each(|i| {
            l.c.now = l.c.now.max(start + i * piece);
            l.say(DJ, start - 10_000 + i * piece);
        });
        assert_eq!(l.heard(), on_time(28..40));
        // The path is 100 ms longer from here on: late again, so a new delay.
        for i in 40..60 {
            l.c.now = start + i * piece + 4800;
            l.say(DJ, start - 10_000 + i * piece);
        }
        let late = l.heard();
        assert_eq!(late.len(), 20);
        assert!(late.windows(2).all(|w| w[1] - w[0] == piece));
        assert_eq!(late[0], start + 40 * piece + 4800 + MARGIN);
        // Someone who joins now gets all of it.
        assert_eq!(l.c.air.spoken.len(), 20 + 12 + 20);
        Ok(())
    }

    /// Wi-Fi: every piece is up to 100 ms late, in no pattern, and in order.
    #[test]
    fn a_restless_path_gets_the_delay_it_needs() -> Result<()> {
        let mut l = lab();
        l.mic(DJ, 1, 1.)?;
        let (start, piece) = (l.c.now, SPOKEN as u64);
        let (mut heard, mut dice) = (vec![], 7u64);
        for i in 0..1000 {
            dice = dice.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            l.c.now = l.c.now.max(start + i * piece + (dice >> 33) % 4800);
            l.say(DJ, start - 10_000 + i * piece);
            heard.push(l.heard().len());
        }
        let lost = |n: std::ops::Range<usize>| n.len() - heard[n].iter().sum::<usize>();
        let (first, rest) = (lost(0..100), lost(100..1000));
        assert!(rest < 9, "{first} lost in 2 s, then {rest} in 18 s");
        Ok(())
    }

    #[test]
    fn a_mic_left_open_closes_without_its_dj() -> Result<()> {
        let mut l = lab();
        l.mic(DJ, 1, 1.)?;
        l.say(DJ, l.c.now - 9000);
        l.c.now += QUIET - 1;
        l.c.quiet_mic();
        assert!(l.c.board.mic.is_some());
        l.c.now += 1;
        l.c.quiet_mic();
        assert_eq!(l.c.board.mic, None);
        // A lost connection closes it at once.
        l.mic(DJ, 2, 2.)?;
        l.c.links.insert(7, DJ);
        l.c.disconnect(7, false);
        assert_eq!(l.c.board.mic, None);
        // Another DJ may turn it off. A listener may do nothing.
        l.mic(OTHER, 2, 1.)?;
        l.c.participants.get_mut(&DJ).unwrap().person.live = true;
        l.c.participants.get_mut(&DJ).unwrap().person.connected = true;
        l.mic(DJ, 3, 0.)?;
        assert_eq!(l.c.board.mic, None);
        l.c.participants.get_mut(&DJ).unwrap().person.access = Access::Listener;
        assert!(l.mic(DJ, 4, 1.).is_err());
        // Without a deck you can still let go of the mic, and nothing more.
        l.mic(OTHER, 3, 1.)?;
        l.c.settings.open_control = false;
        l.mic(OTHER, 4, 0.)?;
        assert_eq!(l.c.board.mic, None);
        l.mic(OTHER, 5, 0.)?;
        assert!(l.mic(OTHER, 6, 1.).is_err());
        Ok(())
    }
}
