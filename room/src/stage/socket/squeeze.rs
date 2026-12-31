//! Every move carries the whole board, over 4 kB of text that hardly changes
//! from one to the next. Packed against the messages before it on the same
//! socket, it takes about 100 bytes.
use super::*;
use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress, Status};

/// Marks a packed message. The others are JSON and never begin with it.
const PACKED: u8 = 1;
/// Shorter ones are sent as they are.
const LEAST: usize = 128;
/// The most one message may grow to.
const MOST: usize = 16 << 20;

pub(in crate::stage) struct Squeeze(Compress);
impl Squeeze {
    pub fn new() -> Self {
        Self(Compress::new(Compression::fast(), false))
    }
    pub fn pack(&mut self, data: &[u8]) -> Result<Option<Vec<u8>>> {
        if data.len() < LEAST {
            return Ok(None);
        }
        let mut out = Vec::with_capacity(data.len() / 4 + 64);
        out.push(PACKED);
        let from = self.0.total_in();
        loop {
            let done = (self.0.total_in() - from) as usize;
            self.0
                .compress_vec(&data[done..], &mut out, FlushCompress::Sync)?;
            // Room left over means nothing waits inside.
            if out.len() < out.capacity() {
                return Ok(Some(out));
            }
            out.reserve(out.len());
        }
    }
}
#[derive(Default)]
pub(in crate::stage) struct Unsqueeze(Option<Decompress>);
impl Unsqueeze {
    pub fn unpack(&mut self, data: Vec<u8>) -> Result<Vec<u8>> {
        let Some((&PACKED, packed)) = data.split_first() else {
            return Ok(data);
        };
        let z = self.0.get_or_insert_with(|| Decompress::new(false));
        let mut out = Vec::with_capacity(packed.len() * 8 + 256);
        let from = z.total_in();
        loop {
            let done = (z.total_in() - from) as usize;
            let status = z.decompress_vec(&packed[done..], &mut out, FlushDecompress::Sync)?;
            ensure!(status != Status::StreamEnd, "Invalid room message");
            if out.len() < out.capacity() {
                ensure!(
                    (z.total_in() - from) as usize == packed.len(),
                    "Invalid room message"
                );
                return Ok(out);
            }
            ensure!(out.len() < MOST, "Room message is too large");
            out.reserve(out.len());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_shrink_to_what_changed_and_come_back_whole() -> Result<()> {
        let (mut a, mut b) = (Squeeze::new(), Unsqueeze::default());
        let mut board = Board::default();
        let mut sizes = vec![];
        for i in 0..200u64 {
            board.decks[0].pos = i as f64 * 731.25;
            board.decks[1].fader = i as f32 / 200.;
            let m = serde_json::to_vec(&board)?;
            let packed = a.pack(&m)?.context("too short")?;
            sizes.push(packed.len());
            assert_eq!(b.unpack(packed)?, m);
            // Short ones pass between them untouched.
            assert!(a.pack(b"{\"Pulse\":1}")?.is_none());
            assert_eq!(b.unpack(b"{\"Pulse\":1}".to_vec())?, b"{\"Pulse\":1}");
            assert_eq!(b.unpack(vec![])?, [0; 0]);
        }
        let raw = serde_json::to_vec(&board)?.len();
        let mean = sizes[1..].iter().sum::<usize>() / 199;
        assert!(mean * 10 < raw, "{mean} of {raw} bytes");
        Ok(())
    }

    #[test]
    fn any_size_comes_back_and_a_broken_one_is_refused() -> Result<()> {
        let (mut a, mut b) = (Squeeze::new(), Unsqueeze::default());
        for n in [128, 129, 4096, 65_535, 65_536, 300_000, 1_900_000] {
            for step in [0u32, 1, 2_654_435_761] {
                let m: Vec<u8> = (0..n as u32)
                    .map(|i| (i.wrapping_mul(step) >> 24) as u8 | 32)
                    .collect();
                let packed = a.pack(&m)?.context("too short")?;
                assert!(b.unpack(packed)? == m, "{n} {step}");
            }
        }
        assert!(b.unpack(vec![PACKED, 255, 255, 255, 255]).is_err());
        let zeros = Squeeze::new().pack(&vec![0; MOST * 2])?.unwrap();
        assert!(Unsqueeze::default().unpack(zeros).is_err());
        Ok(())
    }
}
