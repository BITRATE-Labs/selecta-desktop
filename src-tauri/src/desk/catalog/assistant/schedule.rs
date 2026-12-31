//! The model never chooses a native command, file or session. The panel
//! supplies the approved, revision-bound controls and source positions.
use super::*;
use selecta_engine::take::automation::{ClockDeck, MixPlan};

impl Desk {
    pub(super) fn assistant_clock(&self, member: &str, v: &Value) -> Result<Value> {
        let cancel = v["action"] == "cancel";
        ensure!(
            cancel
                || (v["action"] == "read"
                    && self.services.selecta_member().as_deref() == Some(member)),
            "The account changed"
        );
        let status = {
            let mode = self.mode.lock();
            let session = mode.session()?;
            let mut live = session.live.lock();
            if cancel {
                live.schedule.cancel();
            } else if let Some(revision) = v["renew"].as_u64() {
                let frame = live.mix.frame;
                live.schedule.renew(revision, frame);
            }
            live.schedule.status()
        };
        Ok(json!(status))
    }

    pub(in crate::desk) fn assistant_plan(&self, v: &Value) -> Result<Value> {
        ensure!(self.running(), "Open a working audio output first");
        let revision = field(v, "revision")?;
        let plan: MixPlan = serde_json::from_value(v.clone()).context("Check the mix plan")?;
        let named = std::iter::once(plan.reference)
            .chain(plan.launch.iter().copied())
            .chain(plan.steps.iter().map(|s| s.deck))
            .chain(plan.cues.iter().map(|c| c.deck));
        for ClockDeck { side, .. } in named {
            ensure!(
                side < DECKS && !self.line(side) && !self.checking(side) && !self.copying(side),
                "The mix needs available local decks"
            );
        }
        let starts = !plan.launch.is_empty();
        let status = {
            let mode = self.mode.lock();
            let session = mode.session()?;
            {
                let status = session.status.lock();
                ensure!(
                    status.role == Actor::Solo && status.group.is_none(),
                    "Schedule mixer moves on a solo desk"
                );
            }
            let mut live = session.live.lock();
            live.schedule_mix(revision, plan)?
        };
        if starts {
            Platform::pressed(self);
        }
        Ok(json!(status))
    }
}
