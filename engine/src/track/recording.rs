//! A local confirmation step for files whose release details already agree.
//! Never substitute these reduced measurements for the engine's SHA-256.
//! Only cache the result for the pair of exact edits, never the audio.
use super::*;

const STEP: usize = 4;
const CLOCK: usize = RATE as usize / STEP;
const BLOCK: usize = CLOCK / 10;
const LIMIT: usize = CLOCK * 60 * 20;
const DELAY: usize = CLOCK / 10;
type Pair = [i16; 2];

#[derive(Default)]
pub struct Signature {
    pcm: Vec<Pair>,
    sum: Stereo,
    count: usize,
    // A high-frequency change can disappear in a four-frame average.
    // Preserve full-band energy for each millisecond as a second check.
    power: Vec<Stereo>,
    squares: Stereo,
}

impl Signature {
    pub fn read(entry: &Entry, current: &dyn Fn() -> bool) -> Result<Self> {
        let mut s = Self::default();
        let decoded = decode_into(entry, convert::Convert::signature(&mut s), current)?;
        // The Opus container can declare its final padding after the last packet.
        s.pcm.truncate(decoded.frames / STEP);
        s.power.truncate(decoded.frames / 48);
        Ok(s)
    }

    pub(super) fn push(&mut self, data: &[Stereo]) -> Result<()> {
        ensure!(
            self.count + data.len() <= LIMIT * STEP,
            "Long recordings need a manual comparison"
        );
        for x in data {
            for (i, sample) in x.iter().enumerate() {
                self.sum[i] += sample;
                self.squares[i] += sample * sample;
            }
            self.count += 1;
            if self.count.is_multiple_of(STEP) {
                self.pcm.push(
                    self.sum
                        .map(|v| (v * (24576. / STEP as f32)).round() as i16),
                );
                self.sum = [0.; 2];
                if self.count.is_multiple_of(48) {
                    self.power.push(self.squares);
                    self.squares = [0.; 2];
                }
            }
        }
        Ok(())
    }

    /// Candidate time = reference time + returned frames on the 48 kHz clock.
    /// One fixed delay must explain the whole track, including both edges.
    pub fn alignment(&self, other: &Self, current: &dyn Fn() -> bool) -> Result<Option<i32>> {
        let n = self.pcm.len().min(other.pcm.len());
        if n < CLOCK * 3 || self.pcm.len().abs_diff(other.pcm.len()) > DELAY {
            return Ok(None);
        }
        // Search a small range for codec padding. Sample across the track
        // rather than trusting an intro or the most repetitive section.
        let step = ((n - 2 * DELAY) / 2048).max(1);
        let mut best = 0.;
        let mut lag = 0;
        for phase in 0..=2 * DELAY {
            if phase.is_multiple_of(32) {
                ensure!(current(), "Comparison paused");
            }
            let shift = if phase % 2 == 0 {
                -(phase as isize / 2)
            } else {
                phase.div_ceil(2) as isize
            };
            let (mut xy, mut xx, mut yy) = (0i64, 0i64, 0i64);
            for i in (DELAY..n - DELAY).step_by(step) {
                let a = self.pcm[i];
                let b = other.pcm[i.wrapping_add_signed(shift)];
                for c in 0..2 {
                    let x = i64::from(a[c]);
                    let y = i64::from(b[c]);
                    xy += x * y;
                    xx += x * x;
                    yy += y * y;
                }
            }
            if xy > 0 {
                let score = xy as f64 / (xx as f64 * yy as f64).sqrt();
                if score > best + 0.00001 {
                    best = score;
                    lag = shift;
                }
            }
        }
        if best < 0.965 {
            return Ok(None);
        }
        let a = (-lag).max(0) as usize;
        let b = lag.max(0) as usize;
        let len = (self.pcm.len() - a).min(other.pcm.len() - b);
        if !self.padding(a, len) || !other.padding(b, len) {
            return Ok(None);
        }
        let mut heard = 0;
        for i in (0..len).step_by(BLOCK) {
            if (i / BLOCK).is_multiple_of(40) {
                ensure!(current(), "Comparison paused");
            }
            // Overlap the last partial window so even a short tail matters.
            let i = i.min(len - BLOCK);
            let left = &self.pcm[a + i..a + i + BLOCK];
            let right = &other.pcm[b + i..b + i + BLOCK];
            let mut audible = false;
            for c in 0..2 {
                let (mut xy, mut xx, mut yy) = (0i64, 0i64, 0i64);
                for (m, n) in left.iter().zip(right) {
                    let x = i64::from(m[c]);
                    let y = i64::from(n[c]);
                    xy += x * y;
                    xx += x * x;
                    yy += y * y;
                }
                let x = self.energy(a + i, c);
                let y = other.energy(b + i, c);
                if x.max(y) > 0.002 && x.min(y) < 0.40 * x.max(y) {
                    return Ok(None);
                }
                if xx.max(yy) < 100 * BLOCK as i64 {
                    continue;
                }
                if xx.min(yy) == 0 || (xy as f64) < 0.94 * (xx as f64 * yy as f64).sqrt() {
                    return Ok(None);
                }
                audible = true;
            }
            heard += usize::from(audible);
        }
        Ok((heard >= 20).then_some((lag * STEP as isize) as i32))
    }

    fn energy(&self, from: usize, ch: usize) -> f32 {
        let start = from / 12;
        self.power[start..start + 100].iter().map(|x| x[ch]).sum()
    }
    fn padding(&self, start: usize, len: usize) -> bool {
        // Ignore sub-millisecond rounding at each edge. A kick, voice or
        // cut outside the common interval is never encoder silence.
        self.power[..start / 12]
            .iter()
            .chain(&self.power[(start + len).div_ceil(12).min(self.power.len())..])
            .all(|x| x[0].max(x[1]) < 0.003)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn phrase() -> Vec<Stereo> {
        (0..4 * RATE as usize)
            .map(|i| {
                let t = i as f64 / HZ;
                let chan = |k: f64| {
                    (0.3 * ((k + 384. * t * t) * t).sin()
                        + 0.24 * ((i % 4123) as f64 * 0.017).cos()) as f32
                };
                [chan(740.), chan(1280.)]
            })
            .collect()
    }
    fn measure(data: &[Stereo]) -> Signature {
        let mut s = Signature::default();
        for packet in data.chunks(511) {
            s.push(packet).unwrap()
        }
        s
    }

    #[test]
    fn one_lag_for_every_block_in_both_channels() -> Result<()> {
        let raw = phrase();
        let base = measure(&raw);
        let mut delayed = vec![[0.; 2]; 960];
        delayed.extend(raw.iter().map(|v| [v[0] * 0.95, v[1] * 0.95]));
        let shift = measure(&delayed);
        assert_eq!(base.alignment(&shift, &|| true)?, Some(960));
        assert_eq!(shift.alignment(&base, &|| true)?, Some(-960));
        assert!(base.alignment(&shift, &|| false).is_err());
        for mode in 0..6 {
            let mut changed = raw.clone();
            match mode {
                0 => changed[46_000..53_000].fill([0.; 2]),
                1 => changed[112_000..125_001].iter_mut().for_each(|v| v[1] = 0.),
                2 => changed.drain(5_120..25_120).for_each(drop),
                3 => changed[94_000..].rotate_left(160),
                4 => changed[64_000..88_000].reverse(),
                _ => changed.truncate(raw.len() - 960),
            }
            assert_eq!(
                base.alignment(&measure(&changed), &|| true)?,
                None,
                "edit {mode}"
            );
        }
        let quiet = measure(&vec![[0.; 2]; raw.len()]);
        assert_eq!(quiet.alignment(&quiet, &|| true)?, None);
        Ok(())
    }

    #[test]
    fn streaming_comparison_keeps_the_deck_clock_without_deck_pcm() -> Result<()> {
        let raw = phrase();
        for rate in [44100, 48000, 96000] {
            let mut full = convert::Convert::new(0..MAX_FRAMES);
            full.reserve(rate, raw.len())?;
            full.append(&raw)?;
            let full = full.finish()?;
            let mut s = Signature::default();
            let mut reduced = convert::Convert::signature(&mut s);
            reduced.reserve(rate, raw.len())?;
            for packet in raw.chunks(757) {
                reduced.append(packet)?;
            }
            let done = reduced.finish()?;
            assert_eq!(done.frames, full.frames);
            assert!(done.data.is_empty() && done.data.capacity() < 8192);
            let reference = measure(&full.data);
            assert_eq!(reference.pcm, s.pcm);
            assert_eq!(reference.power, s.power);
        }
        Ok(())
    }
}
