//! Convert on the loader thread. The mix, cues and transfers all use the same
//! 48 kHz frames. Keep only the resampling window and the last decoded packet.
use super::*;
use crate::rate::{Groups44100, Kernel};
use anyhow::Context;

mod pipeline;
#[cfg(test)]
mod profile;

const OUT: usize = RATE as usize;

use std::ops::Range;

// Read and check every packet, but keep only the frames the caller will use.
// A deck keeps the entire edit, a file preview keeps a short interval and a
// download check keeps none. All three use the same rounding and clock.
pub(super) struct Convert<'a> {
    execution: Execution,
    signature: Option<&'a mut recording::Signature>,
    keep: Range<usize>,
    limit: usize,
    data: Vec<Stereo>,
    read: usize,
    rate: usize,
    filter: Option<Filter>,
}

enum Execution {
    Inline,
    Deck,
    Pipelined(pipeline::Worker),
}

fn capacity(data: &mut Vec<Stereo>, keep: &Range<usize>, goal: usize) -> Result<()> {
    ensure!(
        goal <= MAX_FRAMES,
        "This player supports up to 90 minutes per track"
    );
    let goal = goal.min(keep.end).saturating_sub(keep.start);
    if goal > data.capacity() {
        // A codec without a length estimate grows in bounded increments.
        let target = goal
            .max(
                data.capacity()
                    .saturating_mul(2)
                    .min(data.capacity() + 8_000_000),
            )
            .min(keep.len());
        data.try_reserve_exact(target - data.len())
            .map_err(|_| anyhow!("Insufficient memory for the decoded track"))?;
    }
    Ok(())
}

impl<'a> Convert<'a> {
    pub fn signature(target: &'a mut recording::Signature) -> Self {
        Self {
            signature: Some(target),
            ..Self::new(0..MAX_FRAMES)
        }
    }
    pub fn start(&self) -> usize {
        self.keep.start
    }

    // Drain complete packets into the comparison without retaining a second
    // deck-sized PCM buffer. The filter phase remains absolute.
    fn collect(&mut self) -> Result<()> {
        if let Some(target) = &mut self.signature {
            target.push(&self.data)?;
            self.keep.start += self.data.len();
            self.data.clear();
        }
        Ok(())
    }
    pub fn new(keep: Range<usize>) -> Self {
        Self {
            execution: Execution::Inline,
            keep,
            limit: MAX_FRAMES,
            signature: None,
            data: Vec::new(),
            read: 0,
            rate: 0,
            filter: None,
        }
    }

    pub fn deck() -> Self {
        Self {
            execution: Execution::Deck,
            ..Self::new(0..MAX_FRAMES)
        }
    }

    pub fn bounded(limit: usize) -> Self {
        Self {
            limit,
            ..Self::new(0..limit)
        }
    }
    // Products of a frame count and a rate need 64 bits: usize is 32 in wasm.
    fn frames(&self, inputs: usize) -> usize {
        ((inputs as u64)
            .saturating_mul(OUT as u64)
            .saturating_add(self.rate as u64 / 2)
            / self.rate as u64) as usize
    }

    pub fn reserve(&mut self, rate: u32, expected: usize) -> Result<()> {
        ensure!((8000..=768000).contains(&rate), "Unsupported sample rate");
        if matches!(self.execution, Execution::Deck)
            && let Some(worker) = pipeline::Worker::for_deck(rate, expected)
        {
            self.execution = Execution::Pipelined(worker);
            return Ok(());
        }
        self.rate = rate as usize;
        if self.rate != OUT && !self.keep.is_empty() {
            self.filter = Some(Filter::new(self.rate));
        }
        let count = self.frames(expected);
        // Overlong files can still be loaded normally. Decline speculative
        // preparation before reserving memory, even with no length tag.
        ensure!(
            self.limit == MAX_FRAMES || count <= self.limit,
            "Beyond preload budget"
        );
        if count <= MAX_FRAMES && self.signature.is_none() {
            capacity(&mut self.data, &self.keep, count)?;
        }
        Ok(())
    }

    pub fn append(&mut self, block: &[Stereo]) -> Result<()> {
        if let Execution::Pipelined(worker) = &mut self.execution {
            return worker.append(block);
        }
        if block.is_empty() {
            return Ok(());
        }
        let end = self.read + block.len();
        let goal = self.frames(end);
        ensure!(
            self.limit == MAX_FRAMES || goal <= self.limit,
            "Beyond preload budget"
        );
        capacity(&mut self.data, &self.keep, goal)?;
        if self.data.len() == self.keep.len() {
            self.read = end;
            return Ok(());
        }
        if let Some(f) = &mut self.filter {
            if self.read == 0 {
                f.pending.resize(f.kernel.width / 2 - 1, block[0]);
            }
            f.pending.extend_from_slice(block);
            f.render(&mut self.data, &self.keep, goal);
        } else {
            // Keep native samples bit-identical.
            let lo = self.keep.start.saturating_sub(self.read).min(block.len());
            let hi = self.keep.end.saturating_sub(self.read).min(block.len());
            self.data.extend_from_slice(&block[lo..hi]);
        }
        self.read = end;
        self.collect()
    }

    pub fn finish(mut self) -> Result<Decoded> {
        if let Execution::Pipelined(worker) = self.execution {
            return worker.finish();
        }
        ensure!(self.read > 0, "Empty edit");
        let goal = self.frames(self.read);
        let retained = goal.min(self.keep.end).saturating_sub(self.keep.start);
        if let Some(f) = &mut self.filter
            && self.data.len() < retained
        {
            // Extend both edges by the nearest real value. Neither an encoder
            // delay nor a filter tail becomes part of the editable timeline.
            let last = *f.pending.last().context("Missing final audio packet")?;
            f.pending.resize(f.pending.len() + f.kernel.width / 2, last);
            f.render(&mut self.data, &self.keep, goal);
        }
        ensure!(
            goal > 0 && self.data.len() == retained,
            "Incomplete conversion"
        );
        self.collect()?;
        Ok(Decoded {
            mp3_trim: None,
            data: self.data,
            frames: goal,
            lost: 0,
        })
    }
}

// Integer time keeps the same phase at any packet boundary. A lookahead
// of half a window avoids moving the first kick or adding a tail.
struct Filter {
    rate: usize,
    kernel: Kernel,
    pending: Vec<Stereo>,
    groups: Option<Groups44100>,
    planes: Vec<f32>,
    first: usize,
}

impl Filter {
    fn new(rate: usize) -> Self {
        let (mut a, mut b) = (rate, OUT);
        while b > 0 {
            (a, b) = (b, a % b);
        }
        // 160 exact phases for 44.1 kHz. Interpolate between two phases
        // only for uncommon rates with a very long repeating pattern.
        let phases = (OUT / a).min(1024);
        let kernel = Kernel::new(rate as f64 / OUT as f64, phases);
        Self {
            rate,
            groups: Groups44100::new(rate, &kernel),
            kernel,
            pending: Vec::new(),
            planes: Vec::new(),
            first: 0,
        }
    }

    fn render(&mut self, out: &mut Vec<Stereo>, keep: &Range<usize>, goal: usize) {
        #[cfg(test)]
        let start = std::time::Instant::now();
        // The pending slice is padded on the left by radius - 1 samples.
        // Its index zero is the left edge of the window at input 'first'.
        // The first retained frame can be minutes into the original. Always
        // calculate its filter phase from the absolute output frame.
        let clock = |at: usize| at as u64 * self.rate as u64;
        let end = goal.min(keep.end);
        let groups = self.groups.as_ref().filter(|_| {
            end.saturating_sub(keep.start + out.len()) >= 4 && self.pending.len() >= 131
        });
        if groups.is_some() {
            // Split the packet and its overlap once. The four output lanes
            // read contiguous samples from each channel.
            self.planes.clear();
            for channel in 0..2 {
                self.planes.extend(self.pending.iter().map(|s| s[channel]));
            }
        }
        while keep.start + out.len() < end {
            let frame = keep.start + out.len();
            let clock = clock(frame);
            let offset = (clock / OUT as u64) as usize - self.first;
            if let Some(groups) = groups
                && frame.is_multiple_of(4)
                && end - frame >= 4
                && let Some(batch) = groups.at(&self.planes, offset, frame)
            {
                out.extend(batch);
                continue;
            }
            let Some(samples) = self.pending.get(offset..offset + self.kernel.width) else {
                break;
            };
            let phase = (clock % OUT as u64) as usize * self.kernel.phases;
            out.push(self.kernel.at(samples, phase as f64 / OUT as f64));
        }
        let next = (clock(keep.start + out.len()) / OUT as u64) as usize;
        let used = (next - self.first).min(self.pending.len());
        self.pending.drain(..used);
        self.first += used;
        #[cfg(test)]
        profile::RESAMPLE.set(profile::RESAMPLE.get() + start.elapsed());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::PI;

    // The original whole-file calculation, independent of packet boundaries
    // and any exact-phase shortcut. 44.1 kHz cycles through all 160 phases.
    fn reference(rate: u32, raw: &[Stereo]) -> Vec<Stereo> {
        if rate == RATE {
            return raw.to_vec();
        }
        let rate = rate as usize;
        let phases = (1..=1024)
            .find(|n| (n * rate).is_multiple_of(OUT))
            .unwrap_or(1024);
        let kernel = Kernel::new(rate as f64 / OUT as f64, phases);
        let mut padded = vec![raw[0]; kernel.width / 2 - 1];
        padded.extend_from_slice(raw);
        padded.resize(raw.len() + kernel.width, *raw.last().unwrap());
        let count = (raw.len() * OUT + rate / 2) / rate;
        (0..count)
            .map(|i| {
                let pos = i * rate;
                let j = pos / OUT;
                let phase = ((pos % OUT) * phases) as f64 / OUT as f64;
                kernel.at(&padded[j..j + kernel.width], phase)
            })
            .collect()
    }

    fn convert(rate: u32, raw: &[Stereo], size: usize) -> Result<Vec<Stereo>> {
        let mut c = Convert::new(0..MAX_FRAMES);
        c.reserve(rate, 0)?;
        for block in raw.chunks(size) {
            c.append(block)?;
            if let Some(f) = &c.filter {
                assert!(f.pending.len() < f.kernel.width);
            }
        }
        Ok(c.finish()?.data)
    }

    #[test]
    fn absolute_phase_survives_packet_cuts() -> Result<()> {
        let raw: Vec<_> = (0..4111)
            .map(|i| [(i as f32 * 0.5).sin(), (i as f32 * 0.79).cos()])
            .collect();
        for rate in [
            8000, 22050, 24000, 32000, 44100, 44117, 48000, 88200, 96000, 192000, 384000,
        ] {
            let reference = reference(rate, &raw);
            assert_eq!(
                reference.len(),
                (raw.len() as f64 * HZ / rate as f64).round() as usize
            );
            if rate == RATE {
                assert_eq!(raw, reference);
            }
            for size in [1, 3, 71, 480, 1024, 1152, 4096, raw.len()] {
                let data = convert(rate, &raw, size)?;
                assert_eq!(data.len(), reference.len());
                for (i, (x, y)) in data.iter().zip(&reference).enumerate() {
                    assert_eq!(
                        x.map(f32::to_bits),
                        y.map(f32::to_bits),
                        "{rate} / {size} / {i}"
                    );
                }
            }
        }
        Ok(())
    }

    #[test]
    fn excerpts_match_deck_samples_and_only_allocate_the_selected_interval() -> Result<()> {
        let raw: Vec<_> = (0..4111)
            .map(|i| [(i as f32 * 0.5).sin(), (i as f32 * 0.79).cos()])
            .collect();
        for rate in [8000, 44100, 44117, 48000, 96000, 192000, 384000] {
            let reference = reference(rate, &raw);
            let n = reference.len();
            for range in [0..0, 0..73, 183..211, n - 35..n + 9, n + 3..n + 20] {
                for size in [1, 317, 4096] {
                    let mut c = Convert::new(range.clone());
                    // Even a 90 minute length hint must never reserve a track
                    // of stereo PCM for checking a file or previewing a cut.
                    c.reserve(rate, 90 * 60 * rate as usize)?;
                    for block in raw.chunks(size) {
                        c.append(block)?;
                    }
                    let got = c.finish()?;
                    assert_eq!(got.frames, n);
                    assert!(got.data.capacity() <= range.len());
                    assert_eq!(
                        got.data,
                        &reference[range.start.min(n)..range.end.min(n)],
                        "{rate} / {size} / {range:?}"
                    );
                }
            }
        }
        Ok(())
    }

    #[test]
    fn high_notes_keep_level_and_ultrasound_cannot_fold_back() -> Result<()> {
        let sample_at =
            |i: usize, hz: f64, rate: f64| (2. * PI * hz * i as f64 / rate).sin() as f32;
        for (rate, tones) in [
            (22050, [500., 8500.]),
            (32000, [1000., 13000.]),
            (44100, [15000., 19000.]),
            (44117, [6000., 17000.]),
            (96000, [18000., 30000.]),
            (192000, [32000., 82000.]),
        ] {
            let raw: Vec<_> = (0..rate as usize / 5)
                .map(|i| tones.map(|hz| sample_at(i, hz, rate as f64)))
                .collect();
            let data = convert(rate, &raw, 317)?;
            for (i, sample) in data.iter().enumerate().take(data.len() - 256).skip(256) {
                for (ch, hz) in tones.into_iter().enumerate() {
                    let expected = if hz > HZ / 2. {
                        0.
                    } else {
                        sample_at(i, hz, HZ)
                    };
                    assert!(
                        (sample[ch] - expected).abs() < 0.001,
                        "{rate} / {hz} / {i} / {ch}"
                    );
                }
            }
        }
        Ok(())
    }

    #[test]
    fn edges_and_single_packet_clips_have_no_added_delay() -> Result<()> {
        for rate in [8000, 44100, 48000, 96000, 192000] {
            for len in [4, 16, 131, 240] {
                let values = convert(rate, &vec![[0.25, -0.5]; len], 1)?;
                assert!(
                    values
                        .iter()
                        .all(|v| (v[0] - 0.25).abs() < 1e-6 && (v[1] + 0.5).abs() < 1e-6)
                );
            }
            let mut impulse = vec![[0., 0.]; rate as usize / 50];
            impulse[rate as usize / 100] = [1., -1.];
            let data = convert(rate, &impulse, 18)?;
            let peak = data
                .iter()
                .enumerate()
                .max_by(|a, b| a.1[0].total_cmp(&b.1[0]))
                .unwrap();
            assert_eq!(peak.0, 480);
            assert_eq!(peak.1[0], -peak.1[1]);
        }
        Ok(())
    }
}
