//! Physical jog calibration is local. The resulting distance in samples is
//! the only part a peer or a recording needs.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};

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
    start: Option<std::time::Instant>,
    last: Option<std::time::Duration>,
    travel: f64,
    platter: bool,
}
impl TurnFilter {
    pub fn motion(
        &mut self,
        now: std::time::Instant,
        settings: JogSettings,
        platter: bool,
        ticks: f64,
    ) -> Option<f64> {
        let elapsed = now.saturating_duration_since(*self.start.get_or_insert(now));
        self.motion_at(elapsed, settings, platter, ticks)
    }

    // Use input time in the browser too, even if several messages reach
    // the audio worklet together.
    pub fn motion_at(
        &mut self,
        now: std::time::Duration,
        settings: JogSettings,
        platter: bool,
        ticks: f64,
    ) -> Option<f64> {
        if !ticks.is_finite() || ticks == 0. {
            return None;
        }
        let margin = f64::from(settings.jog_dead_zone.min(32));
        if self.platter != platter
            || self.last.is_none_or(|last| {
                now < last || now - last >= std::time::Duration::from_millis(125)
            })
        {
            self.travel = 0.;
        }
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
        Some(frames.clamp(-hz, hz))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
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
        assert_eq!(f.motion(now, s, true, 10.), Some(480.));
        assert_eq!(f.motion(now, s, false, -10.), Some(-60.));
        Ok(())
    }
    #[test]
    fn jog_noise_cancels_without_swallowing_a_slow_turn() {
        let s = JogSettings {
            jog_dead_zone: 2,
            ..Default::default()
        };
        let mut f = TurnFilter::default();
        let now = Instant::now();
        for delta in [1., -1., 1., 1.] {
            assert_eq!(f.motion(now, s, true, delta), None);
        }
        assert_eq!(f.motion(now, s, true, 1.), Some(24.));
        assert_eq!(f.motion(now, s, true, -1.), Some(-24.));
        assert_eq!(f.motion(now, s, false, 1.), None);
        assert_eq!(f.motion(now, s, false, 5.), Some(96.));
        let next = now + Duration::from_millis(125);
        assert_eq!(f.motion(next, s, false, -2.), None);
        assert_eq!(f.motion(next, s, false, -1.), Some(-24.));
    }
}
