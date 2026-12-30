//! Pad overrides are independent per hardware bank and page. A plain
//! binding from a generic controller still follows the deck's current mode.
use super::{Binding, Mapping};

pub(in crate::midi) type Bank = (u8, u8);

/// Only pad actions may be qualified. Reject malformed profile keys rather
/// than running the bare action with a missing or invalid mode.
pub(in crate::midi) fn split(target: &str) -> Option<(&str, Option<Bank>)> {
    let Some((base, suffix)) = target.split_once('@') else {
        return Some((target, None));
    };
    let &[mode @ b'0'..=b'7', b':', page @ b'0'..=b'1'] = suffix.as_bytes() else {
        return None;
    };
    Mapping::is_pad(base).then_some((base, Some((mode - b'0', page - b'0'))))
}

pub(in crate::midi) fn qualified(base: &str, (mode, page): Bank) -> String {
    format!("{base}@{mode}:{page}")
}

impl Mapping {
    // Older profiles stored the bank only in the MIDI note. Resolve it on
    // read so learning a different mode never consumes that assignment.
    pub(in crate::midi) fn pad_address<'a>(
        &self,
        name: &'a str,
        binding: &Binding,
    ) -> Option<(&'a str, Option<Bank>)> {
        let (base, bank) = split(name)?;
        let bank = if bank.is_none() && Self::is_pad(base) {
            self.pad_bank(&binding.key)
        } else {
            bank
        };
        Some((base, bank))
    }

    pub(super) fn stored_target(&self, name: &str, binding: &Binding) -> String {
        if let Some((base, Some(bank))) = self.pad_address(name, binding) {
            return qualified(base, bank);
        }
        name.to_owned()
    }

    pub(in crate::midi) fn bound(&self, target: &str, bank: Option<Bank>) -> bool {
        self.controls
            .get(target)
            .is_some_and(|b| bank.is_none_or(|p| self.pad_bank(&b.key).is_none_or(|v| v == p)))
            || bank.is_some_and(|p| self.controls.contains_key(&qualified(target, p)))
    }
}
