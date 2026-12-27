//! What to do when Selecta's own picture stops or breaks. Receivers keep the
//! last picture as long as the sender lives, so the sender goes last.
use std::time::Duration;

/// Everything counts from the start of the output.
#[derive(Clone, Copy, Default)]
pub(super) struct Seen {
    /// The last picture Windows delivered.
    pub arrived: Option<Duration>,
    /// Since when pictures arrive that cannot be handed over.
    pub refused: Option<Duration>,
    /// The graphics device is gone.
    pub lost: bool,
    /// The page, its browser or their graphics process is gone.
    pub gone: bool,
}
#[derive(Debug, PartialEq)]
pub(super) enum Step {
    Wait,
    Page,
    Sender,
}
/// A page that hangs may only be preparing a shader scene, for some seconds.
const QUIET: Duration = Duration::from_secs(10);
/// A page that never drew may still be loading on a busy computer.
const LOADING: Duration = Duration::from_secs(30);
const REFUSED: Duration = Duration::from_secs(2);
const AGAIN: Duration = Duration::from_secs(1);

#[derive(Default)]
pub(super) struct Watch {
    acted: Option<Duration>,
}
impl Watch {
    /// The page was replaced on request, and may load for as long as another.
    pub(super) fn renewed(&mut self, now: Duration) {
        self.acted = Some(now);
    }
    pub(super) fn step(&mut self, now: Duration, seen: Seen) -> Step {
        let acted = self.acted.unwrap_or_default();
        let waited = now.saturating_sub(acted);
        let since = |t: Duration| now.saturating_sub(t.max(acted));
        let fresh = self.acted.is_some() && waited < AGAIN;
        let step = if seen.lost && !fresh || seen.refused.is_some_and(|t| since(t) >= REFUSED) {
            Step::Sender
        } else if seen.gone && !fresh
            || match seen.arrived.filter(|t| *t >= acted) {
                Some(t) => since(t) >= QUIET,
                None => waited >= LOADING,
            }
        {
            Step::Page
        } else {
            return Step::Wait;
        };
        self.acted = Some(now);
        step
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const fn s(n: u64) -> Duration {
        Duration::from_secs(n)
    }
    fn at(n: u64) -> Seen {
        Seen {
            arrived: Some(s(n)),
            ..Seen::default()
        }
    }
    #[test]
    fn a_picture_that_stops_gets_time_to_come_back_before_a_new_page() {
        let mut w = Watch::default();
        for now in 100..110 {
            assert_eq!(w.step(s(now), at(100)), Step::Wait, "{now}");
        }
        assert_eq!(w.step(s(110), at(100)), Step::Page);
        // The new page has to load, and is not replaced while it does.
        for now in 111..140 {
            assert_eq!(w.step(s(now), at(100)), Step::Wait, "{now}");
        }
        assert_eq!(w.step(s(140), at(100)), Step::Page);
        assert_eq!(w.step(s(145), at(145)), Step::Wait);
        assert_eq!(w.step(s(154), at(145)), Step::Wait);
        assert_eq!(w.step(s(155), at(145)), Step::Page);
        w.renewed(s(200));
        assert_eq!(w.step(s(229), at(199)), Step::Wait);
        assert_eq!(w.step(s(230), at(199)), Step::Page);
    }
    #[test]
    fn a_first_page_may_load_slowly() {
        let mut w = Watch::default();
        assert_eq!(w.step(s(29), Seen::default()), Step::Wait);
        assert_eq!(w.step(s(30), Seen::default()), Step::Page);
    }
    #[test]
    fn a_dead_page_is_replaced_at_once_but_not_in_a_tight_loop() {
        let mut w = Watch::default();
        let gone = Seen {
            gone: true,
            ..at(5)
        };
        assert_eq!(w.step(s(5), gone), Step::Page);
        assert_eq!(w.step(Duration::from_millis(5500), gone), Step::Wait);
        assert_eq!(w.step(s(6), gone), Step::Page);
    }
    #[test]
    fn a_lost_device_or_a_refusing_sender_gets_a_new_sender() {
        let mut w = Watch::default();
        let lost = Seen {
            lost: true,
            gone: true,
            ..at(5)
        };
        assert_eq!(w.step(s(5), lost), Step::Sender);
        // Pictures arrive and none can be handed over.
        let mut w = Watch::default();
        let stuck = |now| Seen {
            refused: Some(s(5)),
            ..at(now)
        };
        assert_eq!(w.step(s(6), stuck(6)), Step::Wait);
        assert_eq!(w.step(s(7), stuck(7)), Step::Sender);
        assert_eq!(w.step(s(8), stuck(8)), Step::Wait);
        assert_eq!(w.step(s(9), stuck(9)), Step::Sender);
    }
}
