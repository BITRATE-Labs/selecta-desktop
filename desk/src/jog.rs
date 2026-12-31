//! Physical jog calibration is local. The resulting distance in samples is
//! the only part a peer or a recording needs.
use anyhow::{Result, ensure};
use selecta_engine::mix::{GLIDE, MAX_GLIDE};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct JogSettings {
    pub ticks: u32,
    pub rim_gain: u16,
    pub platter_gain: u16,
    pub jog_dead_zone: u8,
}

impl Default for JogSettings {
    fn default() -> Self {
        Self {
            ticks: 3600,
            rim_gain: 100,
            platter_gain: 100,
            jog_dead_zone: 0,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JogChange {
    Ticks(u32),
    RimGain(u16),
    PlatterGain(u16),
    JogDeadZone(u8),
}

impl JogSettings {
    pub fn apply(mut self, change: JogChange) -> Result<Self> {
        match change {
            JogChange::Ticks(n) => self.ticks = n,
            JogChange::RimGain(n) => self.rim_gain = n,
            JogChange::PlatterGain(n) => self.platter_gain = n,
            JogChange::JogDeadZone(n) => self.jog_dead_zone = n,
        }
        ensure!(
            (120..=24000).contains(&self.ticks),
            "Use 120 to 24000 jog counts per turn"
        );
        ensure!(
            (10..=300).contains(&self.rim_gain) && (10..=300).contains(&self.platter_gain),
            "Use 10% to 300% jog sensitivity"
        );
        ensure!(
            self.jog_dead_zone <= 32,
            "Use 0 to 32 counts for the jog dead zone"
        );
        Ok(self)
    }
}

#[derive(Default, Deserialize, Serialize, Clone, Copy)]
pub struct Turn {
    side: Option<u8>,
    pub ticks: i32,
}
impl Turn {
    pub fn read(&mut self, msg: &[u8]) {
        if let [s @ 0xb0..=0xb3, 0x21..=0x23, v @ 0..=127] = msg {
            self.add(s & 3, i32::from(*v) - 64);
        }
    }
    pub fn add(&mut self, side: u8, delta: i32) {
        if delta != 0 && *self.side.get_or_insert(side) == side {
            self.ticks = self.ticks.saturating_add(delta)
        }
    }
}

// Subtract the dead zone only at the start of a turn, never from every
// packet. Slow, one-count adjustments still move after the initial travel.
#[derive(Default)]
pub struct TurnFilter {
    start: Option<Instant>,
    last: Option<Duration>,
    travel: f64,
    platter: bool,
    /// Seconds between two reports of this turn, once there were two.
    pace: Option<f64>,
}
/// A longer gap between two reports is a hand that rested.
const REST: Duration = Duration::from_millis(400);
impl TurnFilter {
    /// The frames a report of `ticks` moves the record, and how many frames
    /// that should take.
    pub fn motion(
        &mut self,
        now: Instant,
        settings: JogSettings,
        platter: bool,
        ticks: f64,
    ) -> Option<(f64, u16)> {
        let elapsed = now.saturating_duration_since(*self.start.get_or_insert(now));
        self.motion_at(elapsed, settings, platter, ticks)
    }

    // Use input time in the browser too, even if several messages reach
    // the audio worklet together.
    pub fn motion_at(
        &mut self,
        now: Duration,
        settings: JogSettings,
        platter: bool,
        ticks: f64,
    ) -> Option<(f64, u16)> {
        if !ticks.is_finite() || ticks == 0. {
            return None;
        }
        let margin = f64::from(settings.jog_dead_zone.min(32));
        if self.platter != platter
            || self
                .last
                .is_none_or(|last| now < last || now - last >= Duration::from_millis(125))
        {
            self.travel = 0.;
        }
        let gap = self
            .last
            .and_then(|last| now.checked_sub(last))
            .filter(|&gap| self.platter == platter && gap < REST);
        // Two reports can arrive together, so one short gap proves little.
        self.pace = gap.map(|gap| {
            let usual = self.pace.unwrap_or_default();
            gap.as_secs_f64().max(usual * 0.75)
        });
        self.last = Some(now);
        self.platter = platter;
        // Once moving, tiny reversals must remain responsive for scratching.
        let delta = if self.travel.abs() > margin || margin == 0. {
            ticks
        } else {
            self.travel += ticks;
            self.travel - self.travel.clamp(-margin, margin)
        };
        if delta == 0. || !delta.is_finite() {
            return None;
        }
        let gain = if platter {
            settings.platter_gain
        } else {
            settings.rim_gain
        };
        let hz = selecta_engine::HZ;
        let frames = delta * hz * 1.8 / f64::from(settings.ticks.clamp(120, 24000))
            * f64::from(gain.clamp(10, 300))
            / 100.;
        // Late reports and an uneven hand must not run the record dry.
        let glide = self.pace.map_or(4800., |gap| 600. + gap * 2. * hz);
        let glide = glide.clamp(f64::from(GLIDE), f64::from(MAX_GLIDE));
        Some((frames.clamp(-hz, hz), glide as u16))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_jog_controls_reject_invalid_settings() -> Result<()> {
        let s = JogSettings::default()
            .apply(JogChange::RimGain(25))?
            .apply(JogChange::PlatterGain(200))?;
        assert_eq!(s.ticks, 3600);
        assert!(s.apply(JogChange::Ticks(119)).is_err());
        assert!(s.apply(JogChange::RimGain(301)).is_err());
        assert!(s.apply(JogChange::PlatterGain(0)).is_err());
        assert!(s.apply(JogChange::JogDeadZone(33)).is_err());
        let now = Instant::now();
        let mut f = TurnFilter::default();
        assert_eq!(f.motion(now, s, true, 10.), Some((480., 4800)));
        assert_eq!(f.motion(now, s, false, -10.), Some((-60., 4800)));
        Ok(())
    }
    #[test]
    fn jog_noise_cancels_without_swallowing_a_slow_turn() {
        let s = JogSettings {
            jog_dead_zone: 2,
            ..Default::default()
        };
        let mut filter = TurnFilter::default();
        let mut turn = |at, platter, ticks| filter.motion(at, s, platter, ticks).map(|m| m.0);
        let now = Instant::now();
        for delta in [1., -1., 1., 1.] {
            assert_eq!(turn(now, true, delta), None);
        }
        assert_eq!(turn(now, true, 1.), Some(24.));
        assert_eq!(turn(now, true, -1.), Some(-24.));
        assert_eq!(turn(now, false, 1.), None);
        assert_eq!(turn(now, false, 5.), Some(96.));
        let next = now + Duration::from_millis(125);
        assert_eq!(turn(next, false, -2.), None);
        assert_eq!(turn(next, false, -1.), Some(-24.));
    }
    /// One report of `wheel` counts every `gap` ms, for two seconds under a hand
    /// that turns steadily. Returns the frames the record stood still after the
    /// first two reports, and how far it is from the counted distance at the end.
    fn turn_slowly(wheel: u32, gap: u64) -> Result<(u64, f64)> {
        use selecta_engine::{Actor, Board, Change, Deck, Id, Op};
        let mut b = Board::default();
        b.decks[0] = Deck {
            id: Id([1; 32]),
            length: 480_000,
            playing: true,
            pos: 240_000.,
            ..Deck::default()
        };
        let (hold, mut still, mut told) = (Change::new(0, Op::Touch, 1.), 0, 0.);
        b.apply(Actor::Solo, hold.on(&b.decks[0]))?;
        let (mut f, s) = (TurnFilter::default(), JogSettings::default());
        let s = s.apply(JogChange::Ticks(wheel))?;
        for ms in 0..2000 {
            if ms % gap == 0 {
                let at = Duration::from_millis(ms);
                let (turn, glide) = f.motion_at(at, s, true, 1.).unwrap_or_default();
                let mut m = Change::new(0, Op::Wheel, turn).on(&b.decks[0]);
                m.glide = Some(glide);
                b.apply(Actor::Solo, m)?;
                told += turn;
            }
            let before = b.decks[0].pos;
            b.advance(48);
            still += u64::from(ms > gap * 2 && before == b.decks[0].pos);
        }
        b.advance(19_200);
        Ok((still, b.decks[0].pos - 240_000. - told))
    }
    #[test]
    fn a_slow_turn_never_stops_between_two_reports_and_keeps_its_distance() -> Result<()> {
        for (wheel, gap) in [(720, 125), (720, 50), (720, 25), (3600, 40), (720, 300)] {
            let (still, missed) = turn_slowly(wheel, gap)?;
            assert_eq!(still, 0, "{wheel} counts, one every {gap} ms");
            assert!(missed.abs() < 0.001, "{missed}");
        }
        Ok(())
    }
}
