//! Fixed 6s output regions with source context on both sides. Regions are
//! independent so the next one can be anywhere on the track.
use super::*;
pub const CHUNK: usize = RATE as usize * 6;
pub const CONTEXT: usize = RATE as usize * 9 / 10;
pub const WINDOW: usize = CHUNK + 2 * CONTEXT;
pub const EDGE: usize = RATE as usize / 10;
pub const SAMPLES: usize = CHUNK + 2 * EDGE;
pub const BYTES: usize = SAMPLES * 8;
pub const MODEL_RATE: u32 = 44100;
pub const MODEL_FRAMES: usize = 343980;
pub const SCALE: f32 = 16384.;

/// Source needed to prepare one independent Studio region. Room scheduling
/// must include the same context as the local inference worker.
pub fn source_window(frames: usize, i: usize) -> Option<std::ops::Range<usize>> {
    if i >= frames.div_ceil(CHUNK) {
        return None;
    }
    let from = (i * CHUNK).saturating_sub(CONTEXT);
    let until = ((i + 1) * CHUNK + CONTEXT).min(frames);
    Some(from..until)
}

// Slots are written once by background threads. A callback never opens a
// cache file, waits for a job, or starts inference. A recorded move gates
// which contiguous set of slots is audible, even on a later replay.
use super::parts::Estimate;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
#[derive(Debug)]
struct Region {
    samples: Box<[[i16; 4]]>,
    fingerprint: Id,
}
#[derive(Default, Debug)]
pub(crate) struct Store(OnceLock<Box<[OnceLock<Region>]>>);
#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
pub struct Span {
    pub from: u16,
    pub until: u16,
}
impl Span {
    pub fn valid(self, n: usize) -> bool {
        self.from < self.until && self.until as usize <= n.div_ceil(CHUNK)
    }
    pub fn has(self, i: usize) -> bool {
        i >= self.from as usize && i < self.until as usize
    }
    pub fn regions(self) -> std::ops::Range<usize> {
        self.from as usize..self.until as usize
    }
    pub fn available(self, c: &Clip) -> bool {
        self.valid(c.frames()) && self.regions().all(|i| c.detail_ready(i))
    }
}
impl Clip {
    pub fn detail_len(&self) -> usize {
        self.frames().div_ceil(CHUNK)
    }
    fn detail_region(&self, i: usize) -> Option<&[[i16; 4]]> {
        Some(&self.detail.0.get()?.get(i)?.get()?.samples)
    }
    pub fn detail_fingerprint(&self, i: usize) -> Option<Id> {
        Some(self.detail.0.get()?.get(i)?.get()?.fingerprint)
    }
    pub fn detail_ready(&self, i: usize) -> bool {
        self.detail_region(i).is_some()
    }
    pub fn detail_ranges(&self) -> Vec<Span> {
        let mut spans = Vec::new();
        let mut at = 0;
        while at < self.detail_len() {
            if !self.detail_ready(at) {
                at += 1;
                continue;
            }
            let from = at;
            while self.detail_ready(at) {
                at += 1
            }
            spans.push(Span {
                from: from as u16,
                until: at as u16,
            });
        }
        spans
    }
    pub fn detail_publish(&self, i: usize, bytes: &[u8]) -> Result<()> {
        ensure!(
            i < self.detail_len() && bytes.len() == BYTES,
            "Invalid stem region"
        );
        let slots = self
            .detail
            .0
            .get_or_init(|| (0..self.detail_len()).map(|_| OnceLock::new()).collect());
        slots[i].get_or_init(|| Region {
            fingerprint: Id(Sha256::digest(bytes).into()),
            samples: bytes
                .as_chunks::<8>()
                .0
                .iter()
                .map(|v| std::array::from_fn(|j| i16::from_le_bytes([v[2 * j], v[2 * j + 1]])))
                .collect(),
        });
        Ok(())
    }
    fn detail_window(&self, i: usize) -> Option<std::ops::Range<usize>> {
        source_window(self.frames(), i)
    }
    pub fn detail_input_ready(&self, i: usize) -> bool {
        self.detail_window(i).is_some_and(|range| {
            !self.remote()
                || (range.start / PAGE..range.end.div_ceil(PAGE)).all(|p| self.page(p).is_some())
        })
    }
    pub fn detail_input(&self, i: usize) -> Result<Vec<u8>> {
        let range = self
            .detail_window(i)
            .ok_or_else(|| anyhow::anyhow!("Invalid stem region"))?;
        let mut out = vec![0; WINDOW * 8];
        let mut offset = CONTEXT.saturating_sub(i * CHUNK) * 8;
        // frame() counts playback misses and substitutes silence for missing pages.
        for p in range.start / PAGE..range.end.div_ceil(PAGE) {
            let page = self
                .page(p)
                .ok_or_else(|| anyhow::anyhow!("Stem input is not buffered"))?;
            let from = range.start.saturating_sub(p * PAGE);
            let until = (range.end - p * PAGE).min(page.len());
            for s in &page[from..until] {
                out[offset..offset + 4].copy_from_slice(&s[0].to_le_bytes());
                out[offset + 4..offset + 8].copy_from_slice(&s[1].to_le_bytes());
                offset += 8;
            }
        }
        Ok(out)
    }
    fn detailed(&self, region: usize, n: usize) -> Option<Estimate> {
        let v = *self.detail_region(region)?.get(n + EDGE - region * CHUNK)?;
        let [l, r, a, b] = v.map(|x| f32::from(x) / SCALE);
        Some(Estimate {
            drums: [l, r],
            vocal: [a, b],
        })
    }
    fn point(&self, span: Span, n: usize) -> Option<(Estimate, f32)> {
        let j = n / CHUNK;
        if !span.has(j) || n >= self.frames() {
            return None;
        }
        let here = self.detailed(j, n)?;
        let u = n % CHUNK;
        if u < EDGE && j > 0 {
            let t = u as f32 / EDGE as f32;
            if span.has(j - 1) {
                return Some((here.blend(self.detailed(j - 1, n)?, 0.5 * (1. - t)), 1.));
            }
            return Some((here, t));
        }
        if u >= CHUNK - EDGE && (j + 1) * CHUNK < self.frames() {
            let t = (CHUNK - u) as f32 / EDGE as f32;
            if span.has(j + 1) {
                return Some((here.blend(self.detailed(j + 1, n)?, 0.5 * (1. - t)), 1.));
            }
            return Some((here, t));
        }
        Some((here, 1.))
    }
    pub(super) fn prepared_parts(&self, span: Span, p: f64) -> Option<(Estimate, f32)> {
        if p < 0. || p >= self.frames() as f64 {
            return None;
        }
        let (a, w) = self.point(span, p as usize)?;
        let t = p.fract() as f32;
        if t == 0. {
            return Some((a, w));
        }
        let (b, v) = self.point(span, p as usize + 1).unwrap_or((a, w));
        Some((a.blend(b, t), w + t * (v - w)))
    }
}

/// On the blocking worker only. Measure the same source and the same
/// residual as the player. Do not infer a vocal by hiding the mid band.
#[derive(Deserialize)]
pub struct WaveRegion {
    pub id: Id,
    pub mask: u8,
    pub detail: Option<Span>,
    pub offset: usize,
    pub count: usize,
    pub gain: [f32; 3],
}
impl WaveRegion {
    pub fn measure(&self, c: &Clip) -> Result<Vec<u8>> {
        ensure!(
            self.id == c.id
                && self.mask <= 7
                && self.gain.iter().all(|v| (0.0..=2.0).contains(v))
                && self.detail.is_none_or(|s| s.valid(c.frames())),
            "Invalid part preview"
        );
        let stride = Clip::peak_stride(c.frames());
        ensure!(
            self.offset < c.frames().div_ceil(stride)
                && (1..=CHUNK.div_ceil(stride)).contains(&self.count),
            "Invalid waveform interval"
        );
        let first = self.offset * stride;
        let last = ((self.offset + self.count) * stride).min(c.frames());
        if c.remote() {
            // Do not consume, request or count a miss against any page
            // which the room hasn't delivered yet, including FFT context.
            let end = (last + 12288).min(c.frames()).div_ceil(PAGE);
            if (first.saturating_sub(12288) / PAGE..end).any(|n| c.page(n).is_none()) {
                return Ok(vec![]);
            }
        }
        let mut reader = parts::Reader::default();
        reader.detail = self.detail;
        let data = (first..last)
            .map(|n| {
                let raw = c.frame(n);
                let est = reader.sample(c, n as f64);
                if self.gain == [1.; 3] {
                    return est.select(raw, self.mask);
                }
                let mut s = [0.; 2];
                for (i, g) in self.gain.into_iter().enumerate() {
                    let v = est.select(raw, self.mask & (1 << i));
                    for k in 0..2 {
                        s[k] += v[k] * g;
                    }
                }
                s
            })
            .collect::<Vec<_>>();
        Ok(Clip::bands(&data, stride, &|| true)?
            .as_flattened()
            .to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn filled(x: i16) -> Vec<u8> {
        let [a, b] = x.to_le_bytes();
        [a, b, a, b, 0, 0, 0, 0].repeat(SAMPLES)
    }
    #[test]
    fn independent_pages_blend_at_their_seam_and_preserve_an_exact_residual() {
        let id = Id([12; 32]);
        let c = Clip::new(id, vec![[0.4, 0.25]; CHUNK * 3]);
        let mut reader = parts::Reader::default();
        let n = CHUNK + EDGE;
        let quick_head = reader.sample(&c, n as f64).drums;
        let quick_next = reader.sample(&c, 2. * CHUNK as f64).drums;
        c.detail_publish(1, &filled(4096)).unwrap();
        let middle = Span { from: 1, until: 2 };
        assert_eq!(c.detail_ranges(), vec![middle]);
        assert!(c.detail_publish(2, &[0; 9]).is_err());
        assert!(c.detail_publish(3, &filled(0)).is_err());
        assert_eq!(reader.sample(&c, n as f64).drums, quick_head);
        assert_ne!(quick_head, [0.25; 2]);
        reader.detail = Some(middle);
        assert_eq!(reader.sample(&c, n as f64).drums[0], 0.25);
        c.detail_publish(2, &filled(8192)).unwrap();
        // Preparing more after recording doesn't move a saved boundary.
        assert_eq!(reader.sample(&c, 2. * CHUNK as f64).drums, quick_next);
        reader.detail = Some(Span { from: 1, until: 3 });
        let split = reader.sample(&c, 2. * CHUNK as f64);
        assert!((split.drums[0] - 0.375).abs() < 1e-6);
        let dry = c.frame(n);
        let inst = split.select(dry, 4);
        let drums = split.select(dry, 1);
        let vocal = split.select(dry, 2);
        for k in 0..2 {
            assert!((inst[k] + drums[k] + vocal[k] - dry[k]).abs() < 1e-6)
        }
        let mut q = WaveRegion {
            id,
            mask: 2,
            detail: reader.detail,
            offset: n / Clip::peak_stride(c.frames()) + 1,
            count: 32,
            gain: [1.; 3],
        };
        assert!(q.measure(&c).unwrap().iter().all(|v| *v == 0));
        q.mask = 1;
        assert!(q.measure(&c).unwrap().chunks(4).all(|v| v[0] == 128));
    }
    #[test]
    fn room_input_requires_all_context_and_pads_only_track_edges() {
        let id = Id([40; 32]);
        let frames = CHUNK * 2 + 13;
        let c = Clip::paged(id, frames, vec![]).unwrap();
        let data = (0..frames)
            .map(|n| [n as f32 + 1., -(n as f32)])
            .collect::<Vec<_>>();
        let last = (CHUNK + CONTEXT - 1) / PAGE;
        for (i, page) in data.chunks(PAGE).enumerate() {
            if i != last {
                c.publish(i, page.into()).unwrap();
            }
        }
        assert!(!c.detail_input_ready(0));
        assert!(!c.detail_input_ready(1));
        assert!(c.detail_input_ready(2));
        assert!(c.detail_input(0).is_err());
        assert!(c.detail_input(1).is_err());
        assert!(c.detail_input(2).is_ok());
        assert_eq!(c.misses(), 0);
        c.publish(last, data[last * PAGE..(last + 1) * PAGE].into())
            .unwrap();
        for i in 0..3 {
            assert!(c.detail_input_ready(i));
            let input = c.detail_input(i).unwrap();
            assert_eq!(input.len(), WINDOW * 8);
            for (j, sample) in input.as_chunks::<8>().0.iter().enumerate() {
                let [l, r] = (i * CHUNK + j)
                    .checked_sub(CONTEXT)
                    .and_then(|n| data.get(n).copied())
                    .unwrap_or_default();
                assert_eq!(sample[..4], l.to_le_bytes());
                assert_eq!(sample[4..], r.to_le_bytes());
            }
        }
        assert!(!c.detail_input_ready(usize::MAX));
        assert!(c.detail_input(3).is_err());
        assert_eq!(c.misses(), 0);
    }
    #[test]
    fn room_stems_keep_the_first_published_output() {
        let c = Clip::paged(Id([41; 32]), CHUNK, vec![]).unwrap();
        let bytes = filled(-1234);
        assert_eq!(c.detail_fingerprint(0), None);
        c.detail_publish(0, &bytes).unwrap();
        c.detail_publish(0, &filled(100)).unwrap();
        assert_eq!(c.detail_region(0).unwrap()[0], [-1234, -1234, 0, 0]);
        assert_eq!(
            c.detail_fingerprint(0),
            Some(Id(Sha256::digest(&bytes).into()))
        );
        assert_eq!(c.detail_fingerprint(1), None);
    }
    #[test]
    fn remote_preview_never_reads_unprepared_audio() {
        let id = Id([39; 32]);
        let c = Clip::paged(id, CHUNK, vec![]).unwrap();
        let q = WaveRegion {
            id,
            mask: 1,
            detail: None,
            offset: 0,
            count: 10,
            gain: [1.; 3],
        };
        assert!(q.measure(&c).unwrap().is_empty());
        assert_eq!(c.misses(), 0);
    }
}
