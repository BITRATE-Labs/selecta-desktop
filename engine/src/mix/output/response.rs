//! Slow, feedback-driven level changes. Forecasts and the peak limiter
//! keep their own shorter response times for sudden transitions.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct GainResponse {
    /// Time to remove 1 dB for 1 dB of limiting beyond the target.
    pub attack_ms: f32,
    /// Rate of return while there is enough music to test the new gain.
    pub recovery_db_s: f32,
    /// Hold a reduction through a breakdown at most this long.
    pub hold_s: f32,
}

impl Default for GainResponse {
    fn default() -> Self {
        // Matches the fixed coefficients in earlier recordings.
        Self {
            attack_ms: 750.,
            recovery_db_s: 0.5,
            hold_s: 20.,
        }
    }
}

impl GainResponse {
    pub(super) fn valid(self) -> bool {
        (100. ..=3000.).contains(&self.attack_ms)
            && (0.1..=4.).contains(&self.recovery_db_s)
            && (0. ..=30.).contains(&self.hold_s)
    }
    pub(super) fn set(&mut self, op: Op, value: f64) -> Result<()> {
        let v = value as f32;
        match op {
            // One change on the room clock, including in recordings.
            Op::RiderResponse => {
                *self = match value {
                    0. => Self {
                        attack_ms: 1500.,
                        recovery_db_s: 0.3,
                        hold_s: 30.,
                    },
                    1. => Self::default(),
                    2. => Self {
                        attack_ms: 250.,
                        recovery_db_s: 2.,
                        hold_s: 5.,
                    },
                    _ => bail!("Unknown Auto gain response"),
                }
            }
            Op::RiderAttack => self.attack_ms = v.clamp(100., 3000.),
            Op::RiderRecovery => self.recovery_db_s = v.clamp(0.1, 4.),
            Op::RiderHold => self.hold_s = v.clamp(0., 30.),
            _ => bail!("Unknown output control"),
        }
        Ok(())
    }
}
