//! What stays out of the Vault, and how much still fits.
use super::plan::Plan;
use super::*;
use crate::services::Usage;

impl Vault {
    /// Bytes left below the limit. `None` until the website has said.
    pub(super) fn left(&self) -> Option<u64> {
        let Usage {
            used_bytes,
            limit_bytes,
        } = self.usage?;
        Some(limit_bytes.saturating_sub(used_bytes))
    }
    /// Later batches of the same sync count on this. A new listing replaces it.
    pub(super) fn used(&mut self, bytes: u64) {
        if let Some(usage) = &mut self.usage {
            usage.used_bytes += bytes;
        }
    }
}
impl Desk {
    /// Why sync leaves a track out, or a person's own choice can't go.
    /// `sync` is the plan it follows. A track that goes takes its size from
    /// `left`, so a smaller one behind it can still fit.
    pub(super) fn left_out(
        &self,
        entry: &Entry,
        size: Option<u64>,
        alone: bool,
        sync: Option<&Plan>,
        left: &mut Option<u64>,
    ) -> Option<Value> {
        let skip = self.data.lock().catalog.vault_skips(entry, size, alone);
        let mut note = None;
        let mut reason = skip.or_else(|| {
            let plan = sync?;
            if plan.leaves_out(entry) {
                return Some("long");
            }
            note = self.vault.lock().refused.get(&entry.id).cloned();
            note.is_some().then_some("refused")
        });
        if let (None, Some(size), Some(room)) = (reason, size, left) {
            match room.checked_sub(size) {
                Some(rest) => *room = rest,
                None => reason = Some("full"),
            }
        }
        let name = entry.label();
        let mut out = json!({"id":entry.id,"name":name.trim_start_matches(" / "),"reason":reason?});
        if let Some(note) = note {
            out["note"] = json!(note);
        }
        Some(out)
    }
}
