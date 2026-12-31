use super::*;
use sha2::{Digest, Sha256};
use socket::Bytes;
use std::ops::Range;
pub(super) const LOOKBACK: usize = 2;
pub(super) const LEAD: usize = 4;
pub(super) const DEPTH: usize = 6;
/// Played pages still on the way to a desktop's exact replay. The clock
/// tracks acknowledgements, the desktop checks its own immutable pages.
pub(super) type Backfill = Vec<(Key, bridge::Ranges)>;
pub(super) fn remaining(pages: &mut Backfill, has: impl Fn(Key, usize) -> bool) {
    pages.retain_mut(|(key, ranges)| {
        ranges.retain_mut(|[from, to]| {
            while *from < *to && has(*key, *from) {
                *from += 1;
            }
            *from < *to
        });
        !ranges.is_empty()
    });
}
/// Over the internet a page leaves in slices with a gap between them, so the
/// room's clock waits behind a slice and not behind whole pages. That is at
/// most 26 Mbit/s to each person: eight decks at normal speed. A slower line
/// still queues.
pub(super) const SLICE: usize = 8 << 10;
pub(super) const SLICE_GAP: Duration = Duration::from_micros(2500);

pub(super) fn digest(b: &[u8]) -> Id {
    Id(Sha256::digest(b).into())
}
pub(super) fn inspect(b: &[u8]) -> Result<(Key, usize)> {
    ensure!(
        b.len() >= 13 && b.len() <= PAGE * 8 + 13,
        "Invalid page size"
    );
    Ok((
        u64::from_le_bytes(b[..8].try_into()?),
        u32::from_le_bytes(b[8..12].try_into()?) as usize,
    ))
}
/// Parts of a waveform use page numbers from here on.
pub(super) const WAVE: usize = 1 << 24;
const WAVE_KIND: u8 = 6;
pub(super) fn is_wave(b: &[u8]) -> bool {
    b.get(12) == Some(&WAVE_KIND)
}
/// Without `part` when the supplier has no finished waveform.
pub(super) fn pack_wave(key: Key, page: usize, part: Option<Vec<u8>>) -> Bytes {
    let part = part.unwrap_or_default();
    let mut b = Vec::with_capacity(13 + part.len());
    b.extend(key.to_le_bytes());
    b.extend((page as u32).to_le_bytes());
    b.push(WAVE_KIND);
    b.extend(part);
    b.into()
}
/// The part's number, and what it holds.
pub(super) fn wave<'a>(b: &'a [u8], spec: &Spec) -> Result<(usize, &'a [u8])> {
    let (key, page) = inspect(b)?;
    let part = page.checked_sub(WAVE).context("Invalid waveform part")?;
    ensure!(
        is_wave(b) && spec.key == key && part < Clip::wave_parts(spec.frames),
        "Obsolete waveform part"
    );
    Ok((part, &b[13..]))
}
pub(super) fn overview(c: &Clip) -> Vec<[u8; 4]> {
    let stride = c.peaks.len().div_ceil(8192).max(1);
    c.peaks
        .chunks(stride)
        .map(|block| {
            // Peak holds transients. Each colour stores sqrt(RMS), so
            // average energy before packing, even for a short last block.
            let mut bins = [0; 4];
            bins[0] = block.iter().map(|x| x[0]).max().unwrap();
            for j in 1..4 {
                let sum: f64 = block.iter().map(|x| f64::from(x[j]).powi(4)).sum();
                bins[j] = (sum / block.len() as f64).sqrt().sqrt().round() as u8;
            }
            bins
        })
        .collect()
}
// The compact path is lossless, including the sign of a float zero. All
// other samples (resampling, MP3, 24-bit sources) travel as IEEE-754 bits.
pub(super) fn pack(key: Key, page: usize, data: &[Stereo]) -> Bytes {
    let int = data
        .iter()
        .flatten()
        .all(|&x| ((x * 32768.) as i16 as f32 / 32768.).to_bits() == x.to_bits());
    let mut b = Vec::with_capacity(13 + data.len() * if int { 4 } else { 8 });
    b.extend(key.to_le_bytes());
    b.extend((page as u32).to_le_bytes());
    b.push(if int { 2 } else { 4 });
    for x in data.iter().flatten() {
        if int {
            b.extend(((*x * 32768.) as i16).to_le_bytes())
        } else {
            b.extend(x.to_le_bytes())
        }
    }
    b.into()
}
pub(super) fn valid(b: &[u8], spec: &Spec) -> Result<usize> {
    let (key, i) = inspect(b)?;
    check_page(spec, key, i, page_frames(b)?)?;
    Ok(i)
}

fn page_frames(b: &[u8]) -> Result<usize> {
    let stride = usize::from(b[12]) * 2;
    let bytes = b.len() - 13;
    ensure!(
        matches!(stride, 4 | 8)
            && bytes > 0
            && bytes.is_multiple_of(stride)
            && bytes <= PAGE * stride,
        "Page length mismatch"
    );
    Ok(bytes / stride)
}

fn check_page(spec: &Spec, key: Key, page: usize, frames: usize) -> Result<()> {
    ensure!(
        spec.key == key && page < spec.frames.div_ceil(PAGE),
        "Obsolete page"
    );
    ensure!(
        frames == (spec.frames - page * PAGE).min(PAGE),
        "Page length mismatch"
    );
    Ok(())
}

/// The desktop audio socket can unpack the samples without waiting for
/// the control thread. Only the latter knows which track the page belongs to.
pub(super) struct Download {
    pub key: Key,
    pub page: usize,
    pub digest: Id,
    pub bytes: u64,
    pub samples: Box<[Stereo]>,
}
impl Download {
    pub fn read(b: &[u8], digest: Id) -> Result<Self> {
        let (key, page) = inspect(b)?;
        page_frames(b)?;
        Ok(Self {
            key,
            page,
            digest,
            bytes: b.len() as u64,
            samples: unpack(b)?,
        })
    }
    pub fn check(&self, spec: &Spec) -> Result<()> {
        check_page(spec, self.key, self.page, self.samples.len())
    }
}

pub(super) fn unpack(b: &[u8]) -> Result<Box<[Stereo]>> {
    let pcm = &b[13..];
    let samples: Vec<Stereo> = match b[12] {
        2 => pcm
            .as_chunks::<4>()
            .0
            .iter()
            .map(|p| {
                [
                    i16::from_le_bytes([p[0], p[1]]) as f32 / 32768.,
                    i16::from_le_bytes([p[2], p[3]]) as f32 / 32768.,
                ]
            })
            .collect(),
        4 => pcm
            .as_chunks::<8>()
            .0
            .iter()
            .map(|p| {
                [
                    f32::from_le_bytes(p[..4].try_into().unwrap()),
                    f32::from_le_bytes(p[4..].try_into().unwrap()),
                ]
            })
            .collect(),
        _ => bail!("Unknown sample representation"),
    };
    ensure!(
        samples.iter().flatten().all(|x| x.is_finite()),
        "Invalid audio samples"
    );
    Ok(samples.into_boxed_slice())
}
pub(super) fn around(frames: usize, at: usize, before: usize, after: usize) -> Range<usize> {
    let center = at.min(frames.saturating_sub(1)) / PAGE;
    center.saturating_sub(before)..(center + after + 1).min(frames.div_ceil(PAGE))
}
// Keep reporting accurate totals even when adversarially fragmented input
// exceeds the overview budget. Never join unbuffered holes to save space.
pub(super) fn coverage(frames: usize, joint: impl Fn(usize) -> bool) -> (usize, Vec<[usize; 2]>) {
    let mut ranges = Vec::<[usize; 2]>::new();
    let mut count = 0;
    for i in 0..frames.div_ceil(PAGE) {
        if !joint(i) {
            continue;
        }
        count += 1;
        let end = ((i + 1) * PAGE).min(frames);
        if let Some(last) = ranges.last_mut()
            && last[1] == i * PAGE
        {
            last[1] = end;
        } else if ranges.len() < 64 {
            ranges.push([i * PAGE, end]);
        }
    }
    (count, ranges)
}

/// What a sounding deck reads before the next look at it.
pub(super) fn next(frames: usize, at: usize, speed: f64) -> impl Iterator<Item = usize> + Clone {
    let distance = (speed.abs() * 960.).ceil() as isize;
    let end = at.saturating_add_signed(if speed < 0. { -distance } else { distance });
    around(frames, at, 1, 1).chain(around(frames, end, 1, 1))
}
pub(super) fn paused(side: usize) -> String {
    format!(
        "Deck {} paused before unprepared audio. Press Play when buffered",
        side + 1
    )
}
pub(super) fn late(side: usize) -> String {
    format!("Deck {} arrives late here. The room plays on", side + 1)
}
// Send the touched page first, the two shoulders next, then lean into
// playback. Never start a second sweep at zero on a seek to the middle.
pub(super) fn near(
    frames: usize,
    at: usize,
    reach: usize,
    backwards: bool,
) -> impl Iterator<Item = usize> {
    let n = frames.div_ceil(PAGE);
    let c = at.min(frames.saturating_sub(1)) / PAGE;
    std::iter::once(c)
        .chain((1..=reach).flat_map(move |i| {
            let back = c.wrapping_sub(i);
            let forward = c + i;
            if backwards {
                [back, forward]
            } else {
                [forward, back]
            }
        }))
        .filter(move |i| *i < n)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overview_preserves_peak_but_averages_band_energy() {
        let mut clip = Clip::new(Id([1; 32]), vec![[0., 0.]; 120]);
        clip.peaks = vec![[255, 255, 0, 90]; 8193];
        clip.peaks[1] = [0, 0, 255, 90];
        let bins = overview(&clip);
        assert_eq!(bins[0], [255, 214, 214, 90]);
        assert_eq!(bins.last().unwrap(), &[255, 255, 0, 90]);
    }
    #[test]
    fn halfway_seek_promotes_both_shoulders_before_the_intro() {
        let plan = near(PAGE * 400, 200 * PAGE, 5, false).collect::<Vec<_>>();
        assert_eq!(&plan[..5], &[200, 201, 199, 202, 198]);
        assert_eq!(
            near(PAGE * 3, 0, 5, false).collect::<Vec<_>>(),
            vec![0, 1, 2]
        );
        assert_eq!(
            near(PAGE * 3, PAGE * 3 - 1, 5, true).collect::<Vec<_>>(),
            vec![2, 1, 0]
        );
    }
    #[test]
    fn exact_roundtrip_and_page_boundaries() {
        for data in [
            vec![[-1., 0.], [0.5, -0.25]],
            vec![[0.000001, -0.], [-0.12345, 0.88888]],
        ] {
            let spec = Spec {
                key: 4,
                id: Id([4; 32]),
                frames: data.len(),
                peaks: vec![],
                audio: None,
                grid: None,
                match_gain: None,
            };
            let b = pack(4, 0, &data);
            assert_eq!(valid(&b, &spec).unwrap(), 0);
            assert!(valid(&b[..b.len() - 1], &spec).is_err());
            let got = Download::read(&b, digest(&b)).unwrap();
            got.check(&spec).unwrap();
            assert_eq!(got.bytes, b.len() as u64);
            for (a, b) in data.iter().flatten().zip(got.samples.iter().flatten()) {
                assert_eq!(a.to_bits(), b.to_bits())
            }
        }
        let clip = Clip::paged(Id([7; 32]), PAGE + 10, vec![]).unwrap();
        clip.publish(1, vec![[1.; 2]; 10].into()).unwrap();
        clip.publish(0, vec![[0.; 2]; PAGE].into()).unwrap();
        assert_eq!(clip.sample(PAGE as f64 - 0.5), [0.5; 2]);
        assert!(clip.publish(1, vec![[0.; 2]; 10].into()).is_err());
        assert_eq!(clip.misses(), 0)
    }

    #[test]
    fn a_download_is_bounded_before_the_track_is_known() {
        let page = pack(1, 0, &[[0.5; 2]; 2]);
        let invalid = |b: &[u8]| assert!(Download::read(b, digest(b)).is_err());
        invalid(&page[..12]);
        invalid(&page[..13]);
        invalid(&page[..page.len() - 1]);
        invalid(&pack(1, 0, &vec![[0.; 2]; PAGE + 1]));
        invalid(&pack(1, 0, &[[f32::NAN, 0.]]));
        let mut unknown = page.to_vec();
        unknown[12] = 0;
        invalid(&unknown);
    }
}
