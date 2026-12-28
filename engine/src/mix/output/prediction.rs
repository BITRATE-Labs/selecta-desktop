//! Forecasting lives in the existing gain controller. No separate audio stage.
use super::*;
use crate::mix::ahead::Outlook;

#[derive(Clone, Copy, Default, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Plan {
    // A zero ceiling leaves control entirely to the normal feedback loop.
    ceiling: f32,
    earned: f32,
    restore: f32,
}

impl Plan {
    pub(super) fn empty(&self) -> bool {
        *self == Self::default()
    }
    pub(super) fn valid(&self) -> bool {
        let hi = linear(RIDER_LIFT_DB);
        (self.ceiling == 0. || (0.75..=hi).contains(&self.ceiling))
            && [self.earned, self.restore]
                .into_iter()
                .all(|x| x == 0. || (1. ..=hi).contains(&x))
            && self.restore <= self.earned
    }
    fn revise(&mut self, gain: f32, recent: f32, next: Outlook, bus: &Block) {
        if gain > 1. {
            self.earned = self.earned.max(gain);
        }
        self.ceiling = approach(recent, next.sustained, bus);
        if self.ceiling > 0. && self.ceiling < 1. {
            self.earned = self.earned.max(1.);
        }
        // The quieter passage must reach the playhead and stay quiet.
        // The estimate cannot award new lift or undo a fade to silence.
        self.restore = if self.earned > 0.
            && next.quietest >= 0.0001
            && next.loudest < 0.125 * 0.125
            && (self.restore > 0. || recent > next.loudest * 2.)
        {
            self.earned
                .min((linear(-18.) / next.loudest.sqrt()).max(1.))
        } else {
            0.
        };
    }
    pub(super) fn advance(&self, base: f32) -> f32 {
        let requested = base.max(self.restore);
        if self.ceiling > 0. {
            requested.min(self.ceiling)
        } else {
            requested
        }
    }
    pub(super) fn retiring(&self, gain: f32) -> bool {
        self.ceiling > 0. && gain > self.ceiling
    }
    pub(super) fn returning(&self, gain: f32) -> bool {
        self.restore > gain
    }
}

// Half measured, half expected power. Only a sustained increase merits an
// early correction. Let the real detector arbitrate borderline peaks.
fn approach(recent: f32, future: f32, bus: &Block) -> f32 {
    if future <= recent * 2. {
        return 0.;
    }
    let blended = (recent + future) * 0.5;
    let makeup = if bus.params.compressor {
        bus.makeup
    } else {
        1.
    };
    let expected = (2. * future).sqrt() * bus.level * bus.headroom * makeup;
    if expected > bus.threshold {
        // Reserve half the estimated excess in dB. The compressor can
        // account for the rest. Never predict more than 2.5 dB of cut.
        (bus.threshold / expected).sqrt().max(0.75)
    } else {
        (linear(-18.) / blended.sqrt()).clamp(1., linear(RIDER_LIFT_DB))
    }
}
impl Processors {
    pub(in crate::mix) fn listening(&self, bus: &Block) -> bool {
        bus.params.rider
            && bus.params.limiter
            && !bus.params.legacy
            && bus.level > 0.
            && self.heard.program.steady == QUALIFY
    }
    pub(in crate::mix) fn plan(&mut self, next: Option<Outlook>, bus: &Block) {
        if let Some(next) = next {
            self.heard
                .plan
                .revise(self.rider.0, self.heard.program.average, next, bus);
        } else {
            self.forget_plan();
        }
    }
    pub(in crate::mix) fn forget_plan(&mut self) {
        self.heard.plan = Plan::default();
    }
}
