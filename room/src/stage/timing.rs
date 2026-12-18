//! A redundant clock report for a delayed control connection. A leader
//! commits every action before confirming a frame. The copy is useful
//! only to a listener who already has the entire corresponding sequence.
use super::socket::Bytes;

pub(super) const MINOR: u16 = 7;
const TAG: &[u8; 4] = b"STIM";
// Audio pages always contain a 13-byte header and a multiple of 4 bytes.
// They cannot collide even if a track happens to start with the same tag.
const SIZE: usize = 20;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(super) struct Report {
    pub through: u64,
    pub seq: u64,
}
impl Report {
    pub fn encode(self) -> Bytes {
        let mut data = [0u8; SIZE];
        data[..4].copy_from_slice(TAG);
        data[4..12].copy_from_slice(&self.through.to_le_bytes());
        data[12..].copy_from_slice(&self.seq.to_le_bytes());
        data.into()
    }

    pub fn read(bytes: &[u8]) -> Option<Self> {
        if bytes.len() != SIZE || !bytes.starts_with(TAG) {
            return None;
        }
        Some(Self {
            through: u64::from_le_bytes(bytes[4..12].try_into().ok()?),
            seq: u64::from_le_bytes(bytes[12..].try_into().ok()?),
        })
    }

    pub fn usable(self, last_primary: u64, confirmed: u64, received: u64) -> bool {
        // Never let a stalled control connection survive on copies alone.
        // Half a second is also the regular primary-clock timeout.
        received == self.seq
            && self.through > confirmed
            && self.through > last_primary
            && self.through - last_primary < u64::from(super::RATE) / 2
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_matching_sequence_can_confirm_a_new_interval() {
        let report = Report {
            through: 48_001,
            seq: 71,
        };
        assert_eq!(Report::read(&report.encode()), Some(report));
        assert!(report.usable(48_000, 48_000, 71));
        assert!(!report.usable(48_000, 48_000, 70), "missing a move");
        assert!(!report.usable(48_000, 48_000, 72), "old sequence");
        assert!(!report.usable(47_000, 48_001, 71), "duplicate");
        assert!(!report.usable(48_000, 48_100, 71), "late");
        assert!(!report.usable(24_001, 48_000, 71), "control link stale");
    }

    #[test]
    fn audio_and_truncated_reports_are_never_clocks() {
        let data = Report {
            through: u64::MAX,
            seq: u64::MAX,
        }
        .encode();
        for n in 0..data.len() {
            assert!(Report::read(&data[..n]).is_none());
        }
        assert!(Report::read(&[0; SIZE]).is_none());
        let key = u64::from(u32::from_le_bytes(*TAG));
        for sample in [0., 0.1234567] {
            let page = super::super::media::pack(key, 0, &[[sample; 2]]);
            assert!(page.starts_with(TAG));
            assert!(Report::read(&page).is_none());
        }
    }
}
