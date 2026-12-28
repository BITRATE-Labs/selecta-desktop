//! Overlap packet decoding with the 44.1 kHz filter on an explicit load.
//! Only one deck can borrow a helper, with three reusable input batches.
//! The mixer sees only a complete, validated clip.
use super::*;
use crossbeam_channel::{Receiver, Sender, bounded};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    thread,
};

const RATE_IN: u32 = 44_100;
const BATCH: usize = 16_384;
const BUFFERS: usize = 3;
static BUSY: AtomicBool = AtomicBool::new(false);

struct Permit;
impl Drop for Permit {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}

type Buffer = Vec<Stereo>;

pub(super) struct Worker {
    pending: Buffer,
    input: Sender<Buffer>,
    available: Receiver<Buffer>,
    result: Receiver<Result<Decoded>>,
}

impl Worker {
    pub(super) fn for_deck(rate: u32, expected: usize) -> Option<Self> {
        if cfg!(target_arch = "wasm32")
            || rate != RATE_IN
            || expected < RATE_IN as usize * 10
            || thread::available_parallelism().map_or(true, |n| n.get() < 4)
            || BUSY.swap(true, Ordering::Acquire)
        {
            return None;
        }
        Self::start(expected, Some(Permit)).ok()
    }

    fn start(expected: usize, permit: Option<Permit>) -> std::io::Result<Self> {
        let (input, packets) = bounded(BUFFERS);
        let (pool, available) = bounded(BUFFERS);
        let (done, result) = bounded(1);
        let buffer = || Vec::with_capacity(BATCH);
        for _ in 1..BUFFERS {
            pool.try_send(buffer()).unwrap();
        }
        thread::Builder::new()
            .name("deck-rate".into())
            .spawn(move || {
                let converted = convert(expected, packets, pool);
                drop(permit);
                let _ = done.send(converted);
            })?;
        Ok(Self {
            pending: buffer(),
            input,
            available,
            result,
        })
    }

    pub(super) fn append(&mut self, mut frames: &[Stereo]) -> Result<()> {
        while !frames.is_empty() {
            let count = frames.len().min(BATCH - self.pending.len());
            self.pending.extend_from_slice(&frames[..count]);
            frames = &frames[count..];
            if self.pending.len() == BATCH {
                if self.input.send(std::mem::take(&mut self.pending)).is_err() {
                    return Err(self.stopped());
                }
                self.pending = self.available.recv().map_err(|_| self.stopped())?;
            }
        }
        Ok(())
    }

    fn stopped(&self) -> anyhow::Error {
        self.result
            .recv()
            .ok()
            .and_then(Result::err)
            .unwrap_or_else(|| anyhow!("Track conversion stopped"))
    }

    pub(super) fn finish(self) -> Result<Decoded> {
        // Only an explicit end marker permits publishing the converted data.
        // Dropping a cancelled load disconnects both queues.
        if !self.pending.is_empty() {
            let _ = self.input.send(self.pending);
        }
        let _ = self.input.send(Vec::new());
        self.result.recv().context("Track conversion stopped")?
    }
}

fn convert(expected: usize, packets: Receiver<Buffer>, pool: Sender<Buffer>) -> Result<Decoded> {
    let mut output = Convert::bounded(MAX_FRAMES);
    output.reserve(RATE_IN, expected)?;
    for mut packet in packets {
        if packet.is_empty() {
            return output.finish();
        }
        output.append(&packet)?;
        packet.clear();
        if pool.send(packet).is_err() {
            break;
        }
    }
    bail!("Selection changed")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decoder_and_filter_agree_across_batch_boundaries() -> Result<()> {
        let frames: Vec<_> = (0..BATCH * 5 + 31)
            .map(|i| {
                [
                    ((i % 41) as f32 - 20.) * 0.04,
                    ((i % 149) as f32 - 74.) * 0.01,
                ]
            })
            .collect();
        let mut serial = Convert::bounded(MAX_FRAMES);
        serial.reserve(RATE_IN, frames.len())?;
        serial.append(&frames)?;
        let expected = serial.finish()?;
        for packet in [1152, BATCH, BATCH * 2 + 17] {
            let mut worker = Worker::start(frames.len(), None)?;
            for part in frames.chunks(packet) {
                worker.append(part)?;
            }
            let result = worker.finish()?;
            assert_eq!(result.frames, expected.frames);
            assert!(result.data == expected.data);
        }
        Ok(())
    }

    #[test]
    fn cancelled_load_never_publishes_partial_audio() -> Result<()> {
        let mut worker = Worker::start(BATCH * 7, None)?;
        worker.append(&vec![[0.5; 2]; BATCH * 3])?;
        let result = worker.result.clone();
        drop(worker);
        let aborted = result.recv_timeout(std::time::Duration::from_secs(5))?;
        assert!(aborted.is_err());
        Ok(())
    }
}
