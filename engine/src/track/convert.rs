//! Convert on the loader thread. The mix, cues and transfers all use the same
//! 48 kHz frames. Keep only the resampling window and the last decoded packet.
use super::*;
use crate::rate::Kernel;
use anyhow::Context;

const OUT: usize = RATE as usize;

use std::ops::Range;

// Read and check every packet, but keep only the frames the caller will use.
// A deck keeps the entire edit, a file preview keeps a short interval and a
// download check keeps none. All three use the same rounding and clock.
pub(super) struct Convert<'a> {
    signature: Option<&'a mut recording::Signature>,
    keep: Range<usize>,
    limit: usize,
    data: Vec<Stereo>,
    read: usize,
    rate: usize,
    filter: Option<Filter>,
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
            keep,
            limit: MAX_FRAMES,
            signature: None,
            data: Vec::new(),
            read: 0,
            rate: 0,
            filter: None,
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
        Self {
            rate,
            kernel: Kernel::new(rate as f64 / OUT as f64, phases),
            pending: Vec::new(),
            first: 0,
        }
    }

    fn render(&mut self, out: &mut Vec<Stereo>, keep: &Range<usize>, goal: usize) {
        // The pending slice is padded on the left by radius - 1 samples.
        // Its index zero is the left edge of the window at input 'first'.
        // The first retained frame can be minutes into the original. Always
        // calculate its filter phase from the absolute output frame.
        let clock = |at: usize| at as u64 * self.rate as u64;
        while keep.start + out.len() < goal.min(keep.end) {
            let clock = clock(keep.start + out.len());
            let offset = (clock / OUT as u64) as usize - self.first;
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
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::PI;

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
            let reference = convert(rate, &raw, raw.len())?;
            assert_eq!(
                reference.len(),
                (raw.len() as f64 * HZ / rate as f64).round() as usize
            );
            if rate == RATE {
                assert_eq!(raw, reference);
            }
            for size in [1, 3, 71, 480, 1024, 1152, 4096] {
                let data = convert(rate, &raw, size)?;
                assert_eq!(data.len(), reference.len());
                for (i, (x, y)) in data.iter().zip(&reference).enumerate() {
                    assert_eq!(x, y, "{rate} / {size} / {i}");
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
            let reference = convert(rate, &raw, 71)?;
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
