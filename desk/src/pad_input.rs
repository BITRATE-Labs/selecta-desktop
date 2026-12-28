//! Window gestures use the same pad actions and revision checks on both hosts.
use super::*;

impl Core {
    pub fn pad_gesture(&self, host: &dyn Platform, v: &Value) -> Result<()> {
        let side: usize = field(v, "side")?;
        let slot: usize = field(v, "slot")?;
        let shown: (Id, u64, Bank, u8) = (
            field(v, "id")?,
            field(v, "rev")?,
            field(v, "bank")?,
            field(v, "page").unwrap_or(0),
        );
        let down = field(v, "down").unwrap_or(true);
        let shift = field(v, "shift").unwrap_or(false);
        if v["shortcut"] != true {
            return self.pad(host, side, slot, Some(shown), down, shift);
        }
        // These are dedicated, single-press controls. They never change the
        // bank under the hardware pads or release a held effect.
        let (_, _, bank, page) = shown;
        ensure!(side < DECKS && slot < 8 && down, "Unknown pad");
        ensure!(
            matches!(bank, Bank::Jump | Bank::Hot | Bank::Loop | Bank::Key),
            "Choose this mode on the performance pads."
        );
        let d = self.pad_deck(side, bank, page, Some(shown))?;
        let action = bank.action(host, side, &d, slot + usize::from(page) * 8, true, shift)?;
        self.deliver_pad(host, bank, action, true)?;
        Ok(())
    }

    pub(super) fn deliver_pad(
        &self,
        host: &dyn Platform,
        bank: Bank,
        action: Option<Change>,
        down: bool,
    ) -> Result<bool> {
        if let Some(m) = action {
            // Only an assigned sampler pad counts, and control knows those.
            if bank != Bank::Sampler && self.listener_touch(self.mode.lock().session()?, m, down) {
                return Ok(false);
            }
            self.control(host, m)?;
        }
        Ok(true)
    }
}
